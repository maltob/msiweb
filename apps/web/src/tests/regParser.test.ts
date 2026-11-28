import { describe, it, expect } from 'vitest';
import { MAX_REG_FILE_BYTES, decodeRegFileBuffer, parseRegFile } from '../utils/regParser';

describe('regParser', () => {
  it('decodes UTF-16LE BOM buffer', () => {
    const text = 'Windows Registry Editor Version 5.00\r\n[HKEY_CURRENT_USER\\Software\\Acme]\r\n"Name"="Hello"\r\n';
    const buf = new Uint8Array(2 + text.length * 2);
    buf[0] = 0xff;
    buf[1] = 0xfe;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      buf[2 + i * 2] = code & 0xff;
      buf[2 + i * 2 + 1] = (code >> 8) & 0xff;
    }

    const decoded = decodeRegFileBuffer(buf.buffer);
    expect(decoded).toContain('Windows Registry Editor Version 5.00');
    const parsed = parseRegFile(decoded);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({
      hive: 'HKCU',
      key: 'Software\\Acme',
      name: 'Name',
      type: 'string',
      value: 'Hello',
    });
  });

  it('parses all supported MSI registry types and multi-line continuations', () => {
    const reg = [
      'Windows Registry Editor Version 5.00',
      '',
      '; Comment line',
      '[HKEY_LOCAL_MACHINE\\Software\\Acme\\App]',
      '@="Default Value"',
      '"Quoted"="C:\\\\Program Files\\\\\\"Acme\\"\\\\app.exe"',
      '"Count"=dword:0000002a',
      '"Blob"=hex:01,ab,ff',
      '; REG_EXPAND_SZ for "%AppData%\\Acme"',
      '"Expand"=hex(2):25,00,41,00,70,00,70,00,44,00,61,00,74,00,61,00,25,00,\\',
      '  5c,00,41,00,63,00,6d,00,65,00,00,00',
      '; REG_MULTI_SZ for ["one", "two"]',
      '"List"=hex(7):6f,00,6e,00,65,00,00,00,74,00,77,00,6f,00,00,00,00,00',
    ].join('\r\n');

    const { entries, warnings } = parseRegFile(reg);
    expect(warnings).toHaveLength(0);
    expect(entries).toHaveLength(6);

    expect(entries[0]).toMatchObject({ hive: 'HKLM', name: undefined, type: 'string', value: 'Default Value' });
    expect(entries[1]).toMatchObject({ name: 'Quoted', type: 'string', value: 'C:\\Program Files\\"Acme"\\app.exe' });
    expect(entries[2]).toMatchObject({ name: 'Count', type: 'dword', value: 42 });
    expect(entries[3]).toMatchObject({ name: 'Blob', type: 'binary', value: '01ABFF' });
    expect(entries[4]).toMatchObject({ name: 'Expand', type: 'expandString', value: '%AppData%\\Acme' });
    expect(entries[5]).toMatchObject({ name: 'List', type: 'multiString', value: ['one', 'two'] });
  });

  it('skips delete directives and unsupported hives with warnings', () => {
    const reg = [
      'Windows Registry Editor Version 5.00',
      '[-HKEY_LOCAL_MACHINE\\Software\\OldKey]',
      '[HKEY_CURRENT_CONFIG\\System]',
      '"Ignored"=dword:00000001',
      '[HKEY_CURRENT_USER\\Software\\Keep]',
      '"DeleteMe"=-',
      '"KeepMe"="ok"',
    ].join('\n');

    const { entries, warnings } = parseRegFile(reg);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ hive: 'HKCU', key: 'Software\\Keep', name: 'KeepMe', value: 'ok' });
    expect(warnings.length).toBe(3);
  });

  it('exports MAX_REG_FILE_BYTES as 10 MiB', () => {
    expect(MAX_REG_FILE_BYTES).toBe(10 * 1024 * 1024);
  });

  it('rejects malformed dword and hex values with warnings', () => {
    const reg = [
      'Windows Registry Editor Version 5.00',
      '[HKEY_CURRENT_USER\\Software\\Acme]',
      '"BadDword"=dword:12zz',
      '"BadHex"=hex:01,zz',
      '"GoodDword"=dword:0000000a',
    ].join('\n');

    const { entries, warnings } = parseRegFile(reg);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ name: 'GoodDword', type: 'dword', value: 10 });
    expect(warnings.some((w) => /invalid dword/i.test(w))).toBe(true);
    expect(warnings.some((w) => /invalid hex/i.test(w))).toBe(true);
  });

  it('emits security notice for sensitive keys and MSI bracket warning for formatted strings', () => {
    const reg = [
      'Windows Registry Editor Version 5.00',
      '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]',
      '"MyApp"="[INSTALLDIR]app.exe"',
    ].join('\n');

    const { entries, warnings } = parseRegFile(reg);
    expect(entries).toHaveLength(1);
    expect(warnings.some((w) => w.includes('Security notice'))).toBe(true);
    expect(warnings.some((w) => w.includes('MSI properties'))).toBe(true);
  });

  it('emits security notice for HKLM SYSTEM and CurrentControlSet\\Control keys', () => {
    const reg = [
      'Windows Registry Editor Version 5.00',
      '[HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\AppReadiness]',
      '"DllName"=hex(2):25,00,53,00,79,00,73,00,74,00,65,00,6d,00,52,00,6f,00,6f,00,74,00,25,00,00,00',
      '[HKEY_LOCAL_MACHINE\\SYSTEM\\Setup]',
      '"CmdLine"=""',
    ].join('\n');

    const { entries, warnings } = parseRegFile(reg);
    expect(entries).toHaveLength(2);
    expect(warnings.some((w) => w.includes('Windows System Control registry key'))).toBe(true);
    expect(warnings.some((w) => w.includes('Windows SYSTEM hive registry key'))).toBe(true);
  });
});
