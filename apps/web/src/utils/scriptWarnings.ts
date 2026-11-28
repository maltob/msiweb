import { PackageFile } from '../types/models';

export type ScriptPhase = 'pre-install' | 'post-install';

/**
 * Extracts relative file paths that appear to reference files inside the app installation folder
 * (e.g. `[INSTALLDIR]scripts\setup.ps1`, `.\setup.bat`, or relative paths with separators/extensions).
 */
export function extractReferencedAppFiles(command: string): string[] {
  const refs = new Set<string>();
  const trimmed = command.trim();
  if (!trimmed) return [];

  // 1. Quoted strings containing [INSTALLDIR]...
  const quotedInstallDirRegex = /"[^"]*\[INSTALLDIR\]([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = quotedInstallDirRegex.exec(trimmed)) !== null) {
    const rel = normalizeRelativeAppPath(match[1]);
    if (rel) refs.add(rel);
  }

  // 2. Unquoted [INSTALLDIR]... tokens
  const unquotedInstallDirRegex = /\[INSTALLDIR\]([^\s"']+)/gi;
  while ((match = unquotedInstallDirRegex.exec(trimmed)) !== null) {
    const rel = normalizeRelativeAppPath(match[1]);
    if (rel) refs.add(rel);
  }

  // 3. Explicit relative app paths like .\setup.bat or ".\scripts\init.ps1"
  const dotSlashQuotedRegex = /"\.[\\/]([^"]+)"/g;
  while ((match = dotSlashQuotedRegex.exec(trimmed)) !== null) {
    const rel = normalizeRelativeAppPath(match[1]);
    if (rel) refs.add(rel);
  }

  const dotSlashUnquotedRegex = /(?:^|\s)\.[\\/]([^\s"']+)/g;
  while ((match = dotSlashUnquotedRegex.exec(trimmed)) !== null) {
    const rel = normalizeRelativeAppPath(match[1]);
    if (rel) refs.add(rel);
  }

  // 4. Relative paths with folder separators (e.g. scripts\setup.ps1 or bin/tool.exe)
  //    excluding URLs, UNC paths, drive paths (C:\...), and [PROPERTY] prefixes.
  const tokenRegex = /"([^"]+)"|(\S+)/g;
  while ((match = tokenRegex.exec(trimmed)) !== null) {
    const token = (match[1] ?? match[2] ?? '').trim();
    if (!token) continue;
    if (
      token.startsWith('-') ||
      token.startsWith('/') ||
      token.startsWith('%') ||
      token.startsWith('[') ||
      token.startsWith('\\') ||
      /^[a-zA-Z]:[\\/]/.test(token) ||
      /^[a-zA-Z]+:\/\//.test(token)
    ) {
      continue;
    }
    if (token.includes('\\') || token.includes('/')) {
      const rel = normalizeRelativeAppPath(token);
      if (rel) refs.add(rel);
    }
  }

  return Array.from(refs);
}

function normalizeRelativeAppPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\+/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '');
}

function buildAppFileSet(files: PackageFile[]): Set<string> {
  const set = new Set<string>();
  for (const f of files) {
    const cleanDir = normalizeRelativeAppPath(f.destination_directory);
    const full = cleanDir ? `${cleanDir}/${f.destination_name}` : f.destination_name;
    set.add(full.toLowerCase());
  }
  return set;
}

/**
 * Checks a pre-install or post-install script command against the app's payload files
 * and returns human-readable warnings when referenced app-folder files do not exist.
 */
export function findMissingScriptFileWarnings(
  command: string | undefined,
  files: PackageFile[],
  phase: ScriptPhase
): string[] {
  if (!command || !command.trim()) return [];

  const warnings: string[] = [];
  const label = phase === 'pre-install' ? 'Pre-install' : 'Post-install';
  const appFiles = buildAppFileSet(files);
  const refs = extractReferencedAppFiles(command);

  for (const rel of refs) {
    if (!appFiles.has(rel.toLowerCase())) {
      warnings.push(
        `${label} script references "${rel}" in the app folder, which does not exist in Files & Payload.`
      );
    }
  }

  if (phase === 'pre-install' && /\[INSTALLDIR\]/i.test(command)) {
    warnings.push(
      'Pre-install scripts run before files are copied to [INSTALLDIR]; referenced payload files will not be on disk yet during a fresh install.'
    );
  }

  return warnings;
}
