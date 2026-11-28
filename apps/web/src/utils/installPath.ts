import { PackageConfig } from '../types/models';

export function resolvePreviewRoot(installContext: string, installRoot: string): string {
  if (installContext === 'perUser') {
    return installRoot === 'AppDataFolder' ? '%APPDATA%' : '%LOCALAPPDATA%';
  }
  switch (installRoot) {
    case 'ProgramFiles64Folder':
      return 'C:\\Program Files';
    case 'ProgramFilesFolder':
      return 'C:\\Program Files (x86)';
    case 'CommonAppDataFolder':
      return 'C:\\ProgramData';
    case 'CommonFiles64Folder':
      return 'C:\\Program Files\\Common Files';
    case 'CommonFilesFolder':
      return 'C:\\Program Files (x86)\\Common Files';
    default:
      return 'C:\\Program Files';
  }
}

export function formatInstallDestination(pkg: PackageConfig): string {
  const root = resolvePreviewRoot(pkg.install_context, pkg.install_root);
  const mfg = pkg.manufacturer.trim() || 'Company';
  const sub = pkg.install_subdirectory.trim() || 'App';
  return `${root}\\${mfg}\\${sub}\\`;
}
