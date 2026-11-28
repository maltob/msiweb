import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { DEFAULT_ZIP_LIMITS, extractZipEntrySafely, inspectZipArchive, planZipExtraction } from '../utils/zipImporter';

describe('zipImporter', () => {
  it('detects single root folder (like eclipse.zip) and strips it when requested', async () => {
    const zip = new JSZip();
    zip.folder('eclipse');
    zip.file('eclipse/eclipse.exe', 'exe-bytes');
    zip.file('eclipse/plugins/core.jar', 'jar-bytes');
    zip.folder('eclipse/dropins'); // empty folder inside eclipse
    zip.file('__MACOSX/._eclipse.exe', 'junk');
    zip.file('eclipse/.DS_Store', 'junk');

    const blob = await zip.generateAsync({ type: 'blob' });
    const inspection = await inspectZipArchive(blob, 'eclipse.zip');

    expect(inspection.singleRootFolder).toBe('eclipse');
    expect(inspection.totalFiles).toBe(2);

    const stripped = planZipExtraction(inspection, { stripSingleRoot: true });
    expect(stripped.files.map((f) => `${f.destinationDirectory}/${f.destinationName}`)).toEqual([
      '/eclipse.exe',
      'plugins/core.jar',
    ]);
    expect(stripped.emptyDirectories).toEqual(['dropins']);

    const unstripped = planZipExtraction(inspection, { stripSingleRoot: false, targetSubdirectory: 'ide' });
    expect(unstripped.files.map((f) => `${f.destinationDirectory}/${f.destinationName}`)).toEqual([
      'ide/eclipse/eclipse.exe',
      'ide/eclipse/plugins/core.jar',
    ]);
    expect(unstripped.emptyDirectories).toEqual(['ide/eclipse/dropins']);
  });

  it('handles zip archives without a single top-level folder and skips unsafe paths', async () => {
    const zip = new JSZip();
    zip.file('app.exe', 'bin');
    zip.file('config/settings.json', '{}');
    zip.file('C:/evil.txt', 'bad');

    const blob = await zip.generateAsync({ type: 'blob' });
    const inspection = await inspectZipArchive(blob, 'app.zip');

    expect(inspection.singleRootFolder).toBeNull();
    expect(inspection.totalFiles).toBe(2);

    const plan = planZipExtraction(inspection, { stripSingleRoot: true });
    expect(plan.files.map((f) => [f.destinationDirectory, f.destinationName])).toEqual([
      ['', 'app.exe'],
      ['config', 'settings.json'],
    ]);
  });

  it('rejects archives exceeding maxEntries or maxSingleFileBytes during inspection', async () => {
    const zip = new JSZip();
    zip.file('a.txt', '1');
    zip.file('b.txt', '2');
    zip.file('c.txt', '3');
    zip.file('d.txt', '4');

    const blob = await zip.generateAsync({ type: 'blob' });
    await expect(
      inspectZipArchive(blob, 'too-many.zip', { ...DEFAULT_ZIP_LIMITS, maxEntries: 3 }),
    ).rejects.toThrow(/entries/i);

    const bigZip = new JSZip();
    bigZip.file('big.bin', 'x'.repeat(200));
    const bigBlob = await bigZip.generateAsync({ type: 'blob' });
    await expect(
      inspectZipArchive(bigBlob, 'big.zip', { ...DEFAULT_ZIP_LIMITS, maxSingleFileBytes: 100 }),
    ).rejects.toThrow(/per-file limit/i);
  });

  it('aborts extractZipEntrySafely when decompressed bytes exceed limits', async () => {
    const zip = new JSZip();
    zip.file('payload.txt', 'A'.repeat(200));
    const blob = await zip.generateAsync({ type: 'blob' });
    const loaded = await JSZip.loadAsync(blob);
    const entry = loaded.file('payload.txt')!;

    await expect(
      extractZipEntrySafely(entry, { totalBytesRead: 0 }, { ...DEFAULT_ZIP_LIMITS, maxSingleFileBytes: 100 }),
    ).rejects.toThrow(/exceeded/i);

    await expect(
      extractZipEntrySafely(entry, { totalBytesRead: 120 }, { ...DEFAULT_ZIP_LIMITS, maxTotalUncompressedBytes: 150 }),
    ).rejects.toThrow(/exceeded/i);
  });

  it('skips Unix symlinks, Windows-invalid filenames, case-insensitive duplicates, and rejects traversal targetSubdirectory', async () => {
    const zip = new JSZip();
    zip.file('link.txt', '/etc/passwd', { unixPermissions: 0o120777 });
    zip.file('bad<file>.txt', 'nope');
    zip.file('App.txt', 'first');
    zip.file('app.txt', 'duplicate');

    const blob = await zip.generateAsync({ type: 'blob', platform: 'UNIX' });
    const inspection = await inspectZipArchive(blob, 'mixed.zip');
    const plan = planZipExtraction(inspection, { stripSingleRoot: false });

    expect(plan.files.map((f) => f.destinationName)).toEqual(['App.txt']);
    expect(plan.warnings.length).toBeGreaterThanOrEqual(3);

    expect(() =>
      planZipExtraction(inspection, { stripSingleRoot: false, targetSubdirectory: '../escape' }),
    ).toThrow(/target subdirectory/i);
  });
});
