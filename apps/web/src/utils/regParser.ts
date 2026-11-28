import { RegistryHive, RegistryValueConfig } from '../types/models';

export const MAX_REG_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface RegParseResult {
  entries: RegistryValueConfig[];
  warnings: string[];
}

const SENSITIVE_KEY_PATTERNS: { pattern: RegExp; label: string; hklmOnly?: boolean }[] = [
  { pattern: /\\currentversion\\run(?:once|onceex)?(?:\\|$)/i, label: 'Auto-run startup key' },
  { pattern: /\\image file execution options(?:\\|$)/i, label: 'Image File Execution Options (debugger hijack target)' },
  { pattern: /\\windows\\appinit_dlls$/i, label: 'AppInit_DLLs injection key' },
  { pattern: /\\winlogon(?:\\|$)/i, label: 'Winlogon shell/startup key' },
  { pattern: /\\(?:currentcontrolset|controlset\d+)\\services(?:\\|$)/i, label: 'Windows Service registry key' },
  { pattern: /\\(?:currentcontrolset|controlset\d+)\\control(?:\\|$)/i, label: 'Windows System Control registry key' },
  { pattern: /^\\system(?:\\|$)/i, label: 'Windows SYSTEM hive registry key', hklmOnly: true },
  { pattern: /\\policies\\microsoft\\windows(?:\\|$)/i, label: 'Windows Group Policy override key' },
];

const HIVE_MAP: Record<string, RegistryHive> = {
  HKEY_LOCAL_MACHINE: 'HKLM',
  HKLM: 'HKLM',
  HKEY_CURRENT_USER: 'HKCU',
  HKCU: 'HKCU',
  HKEY_CLASSES_ROOT: 'HKCR',
  HKCR: 'HKCR',
  HKEY_USERS: 'HKU',
  HKU: 'HKU',
};

/**
 * Decodes a .reg file ArrayBuffer, handling UTF-16LE/BE BOMs (standard regedit.exe)
 * as well as UTF-8 / ANSI (REGEDIT4).
 */
export function decodeRegFileBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // Swap bytes to decode UTF-16BE cleanly
    const swapped = new Uint8Array(bytes.length - 2);
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      swapped[i - 2] = bytes[i + 1];
      swapped[i - 1] = bytes[i];
    }
    return new TextDecoder('utf-16le').decode(swapped);
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  // Heuristic: UTF-16LE without BOM has null bytes at odd indices in ASCII header
  if (bytes.length >= 4 && bytes[1] === 0x00 && bytes[3] === 0x00) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function unescapeRegString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === '\\' || next === '"') {
        out += next;
        i++;
        continue;
      }
    }
    out += raw[i];
  }
  return out;
}

function parseHexBytes(hexCsv: string): Uint8Array | null {
  const tokens = hexCsv
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const bytes = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    if (!/^[0-9a-fA-F]{1,2}$/.test(tokens[i])) {
      return null;
    }
    bytes[i] = parseInt(tokens[i], 16) & 0xff;
  }
  return bytes;
}

function decodeHexText(bytes: Uint8Array, isUtf16: boolean): string {
  const decoded = isUtf16
    ? new TextDecoder('utf-16le').decode(bytes)
    : new TextDecoder('utf-8').decode(bytes);
  return decoded.replace(/\0+$/, '');
}

function decodeHexMultiString(bytes: Uint8Array, isUtf16: boolean): string[] {
  const decoded = isUtf16
    ? new TextDecoder('utf-16le').decode(bytes)
    : new TextDecoder('utf-8').decode(bytes);
  // Split on null characters and strip trailing empty strings
  const parts = decoded.split('\0');
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

/**
 * Unfolds backslash line continuations (common in hex/hex(2)/hex(7) blocks).
 */
function unfoldRegLines(text: string): string[] {
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const unfolded: string[] = [];
  let buffer = '';

  for (const rawLine of rawLines) {
    const line = buffer ? rawLine.trimStart() : rawLine;
    const trimmedEnd = line.trimEnd();
    if (trimmedEnd.endsWith('\\') && buffer !== undefined) {
      // Only treat trailing backslash as continuation when inside a value assignment or already continuing
      const candidate = buffer + trimmedEnd.slice(0, -1);
      if (buffer.length > 0 || /^\s*(?:@|"[^"]*")\s*=/.test(line)) {
        buffer = candidate;
        continue;
      }
    }
    if (buffer) {
      unfolded.push(buffer + line);
      buffer = '';
    } else {
      unfolded.push(line);
    }
  }
  if (buffer) {
    unfolded.push(buffer);
  }
  return unfolded;
}

/**
 * Splits `"Name"=Value` or `@=Value` respecting escaped quotes in the value name.
 */
function splitAssignment(line: string): { name: string | undefined; rawValue: string } | null {
  const trimmed = line.trim();
  if (trimmed.startsWith('@=')) {
    return { name: undefined, rawValue: trimmed.slice(2).trim() };
  }
  if (!trimmed.startsWith('"')) {
    return null;
  }
  let i = 1;
  let name = '';
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      const next = trimmed[i + 1];
      if (next === '\\' || next === '"') {
        name += next;
        i += 2;
        continue;
      }
    }
    if (ch === '"') {
      i++;
      break;
    }
    name += ch;
    i++;
  }
  const rest = trimmed.slice(i).trimStart();
  if (!rest.startsWith('=')) {
    return null;
  }
  return { name, rawValue: rest.slice(1).trim() };
}

export function parseRegFile(text: string): RegParseResult {
  const entries: RegistryValueConfig[] = [];
  const warnings: string[] = [];
  const lines = unfoldRegLines(text);

  const isVersion5 = !lines.some((l) => l.trim().toUpperCase() === 'REGEDIT4');
  let currentHive: RegistryHive | null = null;
  let currentKey = '';
  let skipSection = false;
  let idx = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (
      line === 'Windows Registry Editor Version 5.00' ||
      line.toUpperCase() === 'REGEDIT4'
    ) {
      continue;
    }

    // Section header: [HIVE\Sub\Key] or [-HIVE\Sub\Key]
    if (line.startsWith('[') && line.endsWith(']')) {
      const inner = line.slice(1, -1).trim();
      if (inner.startsWith('-')) {
        warnings.push(`Skipped key deletion directive: [${inner}]`);
        currentHive = null;
        currentKey = '';
        skipSection = true;
        continue;
      }

      const slashIdx = inner.indexOf('\\');
      const rawHive = (slashIdx === -1 ? inner : inner.slice(0, slashIdx)).toUpperCase();
      const keyPath = slashIdx === -1 ? '' : inner.slice(slashIdx + 1);
      const mappedHive = HIVE_MAP[rawHive];

      if (!mappedHive) {
        warnings.push(`Skipped unsupported registry hive '${rawHive}' in [${inner}]`);
        currentHive = null;
        currentKey = '';
        skipSection = true;
        continue;
      }

      currentHive = mappedHive;
      currentKey = keyPath;
      skipSection = false;
      for (const s of SENSITIVE_KEY_PATTERNS) {
        if (s.hklmOnly && mappedHive !== 'HKLM') continue;
        if (s.pattern.test(`\\${keyPath}`)) {
          warnings.push(`Security notice: ${s.label} targeted at ${mappedHive}\\${keyPath}`);
          break;
        }
      }
      continue;
    }

    if (skipSection || !currentHive || !currentKey) {
      continue;
    }

    const assigned = splitAssignment(line);
    if (!assigned) {
      continue;
    }

    const { name, rawValue } = assigned;
    const displayName = name || '(Default)';

    if (rawValue === '-') {
      warnings.push(`Skipped value deletion directive for '${displayName}' in ${currentHive}\\${currentKey}`);
      continue;
    }

    const id = `reg_imp_${Date.now()}_${++idx}_${Math.random().toString(36).slice(2, 6)}`;

    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      const strVal = unescapeRegString(rawValue.slice(1, -1));
      if (/\[[^\]\s]+\]/.test(strVal)) {
        warnings.push(
          `Note: '${displayName}' contains '[...]' brackets, which Windows Installer evaluates as MSI properties in Registry.Value.`
        );
      }
      entries.push({
        id,
        hive: currentHive,
        key: currentKey,
        name,
        type: 'string',
        value: strVal,
        registry_view: 'inherit',
      });
      continue;
    }

    const lower = rawValue.toLowerCase();
    if (lower.startsWith('dword:')) {
      const hex = rawValue.slice(6).trim();
      if (!/^[0-9a-fA-F]{1,8}$/.test(hex)) {
        warnings.push(`Invalid DWORD '${rawValue}' for '${displayName}'`);
        continue;
      }
      const num = Number.parseInt(hex, 16);
      entries.push({
        id,
        hive: currentHive,
        key: currentKey,
        name,
        type: 'dword',
        value: num,
        registry_view: 'inherit',
      });
      continue;
    }

    if (lower.startsWith('hex:')) {
      const bytes = parseHexBytes(rawValue.slice(4));
      if (!bytes) {
        warnings.push(`Invalid hex bytes for '${displayName}' in ${currentHive}\\${currentKey}`);
        continue;
      }
      const hexStr = Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
        .join('');
      entries.push({
        id,
        hive: currentHive,
        key: currentKey,
        name,
        type: 'binary',
        value: hexStr,
        registry_view: 'inherit',
      });
      continue;
    }

    const hexTypedMatch = /^hex\(([0-9a-f]+)\):(.*)$/i.exec(rawValue);
    if (hexTypedMatch) {
      const regType = hexTypedMatch[1].toLowerCase();
      const bytes = parseHexBytes(hexTypedMatch[2]);
      if (!bytes) {
        warnings.push(`Invalid hex(${regType}) bytes for '${displayName}' in ${currentHive}\\${currentKey}`);
        continue;
      }

      if (regType === '2') {
        const expVal = decodeHexText(bytes, isVersion5);
        if (/\[[^\]\s]+\]/.test(expVal)) {
          warnings.push(
            `Note: '${displayName}' contains '[...]' brackets, which Windows Installer evaluates as MSI properties in Registry.Value.`
          );
        }
        entries.push({
          id,
          hive: currentHive,
          key: currentKey,
          name,
          type: 'expandString',
          value: expVal,
          registry_view: 'inherit',
        });
      } else if (regType === '7') {
        entries.push({
          id,
          hive: currentHive,
          key: currentKey,
          name,
          type: 'multiString',
          value: decodeHexMultiString(bytes, isVersion5),
          registry_view: 'inherit',
        });
      } else if (regType === '3') {
        const hexStr = Array.from(bytes)
          .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
          .join('');
        entries.push({
          id,
          hive: currentHive,
          key: currentKey,
          name,
          type: 'binary',
          value: hexStr,
          registry_view: 'inherit',
        });
      } else {
        warnings.push(`Skipped unsupported registry type hex(${regType}) for '${displayName}'`);
      }
      continue;
    }

    warnings.push(`Could not parse value '${displayName}' in ${currentHive}\\${currentKey}`);
  }

  return { entries, warnings };
}
