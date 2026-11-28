import JSZip from 'jszip';

export interface ZipSecurityLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxSingleFileBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipSecurityLimits = {
  maxEntries: 25_000,
  maxTotalUncompressedBytes: 4 * 1024 * 1024 * 1024, // 4 GiB
  maxSingleFileBytes: 2 * 1024 * 1024 * 1024, // 2 GiB
  maxCompressionRatio: 200, // Blocks extreme DEFLATE zero-bombs when compressed >= 64 KiB
};

export interface ZipInspection {
  fileName: string;
  zip: JSZip;
  totalFiles: number;
  totalDirs: number;
  declaredUncompressedBytes: number;
  singleRootFolder: string | null;
  sampleTopPaths: string[];
  warnings: string[];
}

export interface NormalizedZipEntry {
  zipObject: JSZip.JSZipObject;
  destinationDirectory: string;
  destinationName: string;
}

export interface PlannedZipExtraction {
  files: NormalizedZipEntry[];
  emptyDirectories: string[];
  warnings: string[];
}

const WINDOWS_INVALID_SEGMENT_CHARS = /[<>:"|?*\x00-\x1f]/;

export function sanitizeZipPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return null;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  for (const seg of segments) {
    if (seg === '.' || seg === '..' || WINDOWS_INVALID_SEGMENT_CHARS.test(seg)) {
      return null;
    }
  }

  // Skip macOS metadata artifacts
  if (segments[0] === '__MACOSX' || segments[segments.length - 1] === '.DS_Store') {
    return null;
  }

  return segments.join('/');
}

function isUnixSymlink(entry: JSZip.JSZipObject): boolean {
  const perms = (entry as any).unixPermissions;
  if (typeof perms !== 'number') return false;
  return (perms & 0o170000) === 0o120000;
}

function getHeaderSizes(entry: JSZip.JSZipObject): { compressed: number; uncompressed: number } {
  const data = (entry as any)._data;
  return {
    compressed: typeof data?.compressedSize === 'number' ? data.compressedSize : 0,
    uncompressed: typeof data?.uncompressedSize === 'number' ? data.uncompressedSize : 0,
  };
}

/**
 * Loads and inspects a .zip archive without extracting file bytes yet.
 * Enforces entry count, declared size, compression ratio, and symlink/path checks.
 */
export async function inspectZipArchive(
  file: File | Blob,
  fileName = 'archive.zip',
  limits: ZipSecurityLimits = DEFAULT_ZIP_LIMITS
): Promise<ZipInspection> {
  const zip = await JSZip.loadAsync(file);
  const allEntries = Object.values(zip.files);

  if (allEntries.length > limits.maxEntries) {
    throw new Error(
      `Archive "${fileName}" contains ${allEntries.length.toLocaleString()} entries, exceeding the safety limit of ${limits.maxEntries.toLocaleString()}.`
    );
  }

  const filePaths: string[] = [];
  const dirPaths: string[] = [];
  const topLevelNames = new Set<string>();
  const warnings: string[] = [];
  let hasRootLevelFile = false;
  let declaredUncompressedBytes = 0;

  for (const entry of allEntries) {
    if (isUnixSymlink(entry)) {
      warnings.push(`Skipped symbolic link entry: ${entry.name}`);
      continue;
    }

    const clean = sanitizeZipPath(entry.name);
    if (!clean) {
      // Only warn on suspicious non-macOS paths
      const trimmed = entry.name.replace(/\\+/g, '/');
      if (!trimmed.startsWith('__MACOSX') && !trimmed.endsWith('.DS_Store')) {
        warnings.push(`Skipped unsafe or invalid path: ${entry.name}`);
      }
      continue;
    }

    const parts = clean.split('/');
    if (entry.dir) {
      dirPaths.push(clean);
      topLevelNames.add(parts[0]);
    } else {
      const { compressed, uncompressed } = getHeaderSizes(entry);
      if (uncompressed > limits.maxSingleFileBytes) {
        throw new Error(
          `File "${clean}" reports an uncompressed size exceeding the per-file limit (${Math.round(limits.maxSingleFileBytes / (1024 * 1024))} MiB).`
        );
      }
      if (compressed >= 64 * 1024 && uncompressed / compressed > limits.maxCompressionRatio) {
        throw new Error(
          `Archive rejected: "${clean}" has a suspicious compression ratio (${Math.round(uncompressed / compressed)}:1), indicating a possible zip bomb.`
        );
      }
      declaredUncompressedBytes += uncompressed;
      if (declaredUncompressedBytes > limits.maxTotalUncompressedBytes) {
        throw new Error(
          `Archive "${fileName}" exceeds the maximum total uncompressed size limit (${Math.round(limits.maxTotalUncompressedBytes / (1024 * 1024 * 1024))} GiB).`
        );
      }

      filePaths.push(clean);
      if (parts.length === 1) {
        hasRootLevelFile = true;
      } else {
        topLevelNames.add(parts[0]);
      }
    }
  }

  const singleRootFolder =
    !hasRootLevelFile && topLevelNames.size === 1
      ? Array.from(topLevelNames)[0]
      : null;

  return {
    fileName,
    zip,
    totalFiles: filePaths.length,
    totalDirs: dirPaths.length,
    declaredUncompressedBytes,
    singleRootFolder,
    sampleTopPaths: filePaths.slice(0, 3),
    warnings,
  };
}

/**
 * Plans normalized destination directories, filenames, and empty directories
 * for extracting a previously inspected zip archive.
 */
export function planZipExtraction(
  inspection: ZipInspection,
  options: { stripSingleRoot: boolean; targetSubdirectory?: string }
): PlannedZipExtraction {
  const prefixToStrip =
    options.stripSingleRoot && inspection.singleRootFolder
      ? `${inspection.singleRootFolder}/`
      : null;

  let targetBase = '';
  if (options.targetSubdirectory && options.targetSubdirectory.trim()) {
    const sanitizedBase = sanitizeZipPath(options.targetSubdirectory);
    if (!sanitizedBase) {
      throw new Error('Target Subdirectory contains invalid path characters or traversal segments.');
    }
    targetBase = sanitizedBase;
  }

  const files: NormalizedZipEntry[] = [];
  const declaredDirs = new Set<string>();
  const nonEmptyDirs = new Set<string>();
  const seenFilePaths = new Set<string>();
  const warnings = [...inspection.warnings];

  const applyPrefixAndBase = (cleanPath: string): string | null => {
    let rel = cleanPath;
    if (prefixToStrip) {
      if (rel === inspection.singleRootFolder) {
        return null;
      }
      if (rel.startsWith(prefixToStrip)) {
        rel = rel.slice(prefixToStrip.length);
      }
    }
    if (!rel) return null;
    return targetBase ? `${targetBase}/${rel}` : rel;
  };

  for (const entry of Object.values(inspection.zip.files)) {
    if (isUnixSymlink(entry)) continue;
    const clean = sanitizeZipPath(entry.name);
    if (!clean) continue;

    const mapped = applyPrefixAndBase(clean);
    if (!mapped) continue;

    if (entry.dir) {
      declaredDirs.add(mapped);
    } else {
      const lowerKey = mapped.toLowerCase();
      if (seenFilePaths.has(lowerKey)) {
        warnings.push(`Skipped duplicate case-insensitive path: ${mapped}`);
        continue;
      }
      seenFilePaths.add(lowerKey);

      const lastSlash = mapped.lastIndexOf('/');
      const destinationDirectory = lastSlash === -1 ? '' : mapped.slice(0, lastSlash);
      const destinationName = lastSlash === -1 ? mapped : mapped.slice(lastSlash + 1);

      if (destinationDirectory) {
        const parts = destinationDirectory.split('/');
        let accum = '';
        for (const p of parts) {
          accum = accum ? `${accum}/${p}` : p;
          nonEmptyDirs.add(accum);
        }
      }

      files.push({
        zipObject: entry,
        destinationDirectory,
        destinationName,
      });
    }
  }

  const emptyDirectories = Array.from(declaredDirs).filter((dir) => !nonEmptyDirs.has(dir));
  return { files, emptyDirectories, warnings };
}

/**
 * Streams a single JSZip entry into a Blob while enforcing real-time decompressed
 * byte limits (protecting against spoofed zip headers / zip bombs).
 */
export async function extractZipEntrySafely(
  entry: JSZip.JSZipObject,
  state: { totalBytesRead: number },
  limits: ZipSecurityLimits = DEFAULT_ZIP_LIMITS
): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  let fileBytes = 0;

  await new Promise<void>((resolve, reject) => {
    const stream = (entry as any).internalStream('uint8array');
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        stream.pause();
      } catch {}
      reject(err);
    };

    stream
      .on('data', (chunk: Uint8Array) => {
        if (settled) return;
        fileBytes += chunk.byteLength;
        state.totalBytesRead += chunk.byteLength;

        if (fileBytes > limits.maxSingleFileBytes) {
          fail(new Error(`Zip extraction aborted: "${entry.name}" exceeded per-file size limit.`));
          return;
        }
        if (state.totalBytesRead > limits.maxTotalUncompressedBytes) {
          fail(new Error('Zip extraction aborted: total uncompressed size exceeded safety limit (possible zip bomb).'));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (err: Error) => fail(err))
      .on('end', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      })
      .resume();
  });

  return new Blob(chunks as BlobPart[]);
}
