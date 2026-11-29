import React, { useState } from 'react';
import { RefreshCw, ChevronDown, SlidersHorizontal, ArrowRight, Folder, ArrowUpCircle, Terminal, AlertTriangle } from 'lucide-react';
import { MsiBuilderProject, PackageConfig, ScriptRunOn } from '../../types/models';
import { generateGuid } from '../../utils/guid';
import { ARCHITECTURE_PROFILES } from '../../types/architectures';
import { AclPermissionSelector } from '../common/AclPermissionSelector';
import { formatInstallDestination } from '../../utils/installPath';
import { findMissingScriptFileWarnings } from '../../utils/scriptWarnings';

interface PackageInfoTabProps {
  project: MsiBuilderProject;
  onChange: (updated: MsiBuilderProject) => void;
  onNotify?: (type: 'error' | 'warning' | 'info' | 'success', message: string) => void;
  onNextStep?: () => void;
}

const STANDARD_INSTALL_ROOTS: { id: string; label: string; scope: 'perMachine' | 'perUser' }[] = [
  { id: 'ProgramFiles64Folder', label: 'ProgramFiles64Folder (64-bit Program Files)', scope: 'perMachine' },
  { id: 'ProgramFilesFolder', label: 'ProgramFilesFolder (32-bit Program Files)', scope: 'perMachine' },
  { id: 'CommonAppDataFolder', label: 'CommonAppDataFolder (C:\\ProgramData)', scope: 'perMachine' },
  { id: 'CommonFiles64Folder', label: 'CommonFiles64Folder (64-bit Common Files)', scope: 'perMachine' },
  { id: 'CommonFilesFolder', label: 'CommonFilesFolder (32-bit Common Files)', scope: 'perMachine' },
  { id: 'LocalAppDataFolder', label: 'LocalAppDataFolder (Per-User AppData\\Local)', scope: 'perUser' },
  { id: 'AppDataFolder', label: 'AppDataFolder (Per-User Roaming AppData)', scope: 'perUser' },
];

function computeDefaultOutputFileName(pkg: PackageConfig): string {
  const sanitizedName = pkg.product_name.replace(/[^a-zA-Z0-9_-]/g, '');
  const arch = pkg.architecture_id === 'amd64' ? 'x64' : 'x86';
  return `${sanitizedName || 'Package'}-${pkg.version || '1.0.0'}-${arch}.msi`;
}

export const PackageInfoTab: React.FC<PackageInfoTabProps> = ({ project, onChange, onNotify, onNextStep }) => {
  const pkg = project.package;
  const [confirmUpgradeCode, setConfirmUpgradeCode] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const updatePackage = (patch: Partial<PackageConfig>) => {
    const updatedPkg = { ...pkg, ...patch };

    // Auto-update output file name only if it has not been manually customized
    if (patch.output_file_name === undefined) {
      const prevDefault = computeDefaultOutputFileName(pkg);
      if (!pkg.output_file_name || pkg.output_file_name === prevDefault) {
        updatedPkg.output_file_name = computeDefaultOutputFileName(updatedPkg);
      }
    }

    onChange({
      ...project,
      package: updatedPkg,
      updated_at: new Date().toISOString(),
    });
  };

  const handleScopeChange = (scope: 'perUser' | 'perMachine') => {
    if (scope === 'perUser' && project.services.length > 0) {
      const msg =
        'Cannot switch to Per-User installation while Windows Services are configured. Remove services in the Services tab first.';
      if (onNotify) {
        onNotify('warning', msg);
      } else {
        alert(msg);
      }
      return;
    }

    const defaultRoot =
      scope === 'perUser'
        ? 'LocalAppDataFolder'
        : pkg.architecture_id === 'amd64'
        ? 'ProgramFiles64Folder'
        : 'ProgramFilesFolder';
    updatePackage({
      install_context: scope,
      install_root: defaultRoot,
    });
  };

  const handleArchChange = (arch: 'amd64' | 'x86') => {
    const defaultRoot =
      pkg.install_context === 'perUser'
        ? 'LocalAppDataFolder'
        : arch === 'amd64'
        ? 'ProgramFiles64Folder'
        : 'ProgramFilesFolder';
    updatePackage({
      architecture_id: arch,
      install_root: defaultRoot,
    });
  };

  const handlePrepareUpgrade = () => {
    const parts = pkg.version.trim().split('.').map((p) => parseInt(p, 10));
    let nextVersion = '1.1.0';
    if (parts.length >= 2 && parts.every((n) => !Number.isNaN(n))) {
      const major = Math.min(255, parts[0]);
      const minor = parts[1] < 255 ? parts[1] + 1 : 0;
      const nextMajor = parts[1] < 255 ? major : Math.min(255, major + 1);
      nextVersion = `${nextMajor}.${minor}.0`;
    }
    updatePackage({
      version: nextVersion,
      product_code: generateGuid(),
    });
    onNotify?.(
      'success',
      `Prepared v${nextVersion} with a new ProductCode (UpgradeCode preserved for major upgrade).`
    );
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8 py-6">
      {/* General Identity */}
      <section className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
          <span>General Identity</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Product Name <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              value={pkg.product_name}
              onChange={(e) => updatePackage({ product_name: e.target.value })}
              placeholder="e.g. Acme Studio"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 transition"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Manufacturer / Vendor <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              value={pkg.manufacturer}
              onChange={(e) => updatePackage({ manufacturer: e.target.value })}
              placeholder="e.g. Acme Corporation"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 transition"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-300">
                Version <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={handlePrepareUpgrade}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300 transition"
                title="Increment version and generate a new ProductCode while keeping UpgradeCode"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>Prepare New Release</span>
              </button>
            </div>
            <input
              type="text"
              value={pkg.version}
              onChange={(e) => updatePackage({ version: e.target.value })}
              placeholder="1.0.0"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 font-mono transition"
            />
            <p className="text-xs text-slate-500 mt-1">Format: major.minor.build (e.g. 1.0.0)</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Description
            </label>
            <input
              type="text"
              value={pkg.description || ''}
              onChange={(e) => updatePackage({ description: e.target.value })}
              placeholder="Package description"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 transition"
            />
          </div>
        </div>
      </section>

      {/* Target Platform & Architecture */}
      <section className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Target Platform & Architecture</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Target Architecture
            </label>
            <select
              value={pkg.architecture_id}
              onChange={(e) => handleArchChange(e.target.value as 'amd64' | 'x86')}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 transition"
            >
              {Object.values(ARCHITECTURE_PROFILES).map((arch) => (
                <option key={arch.id} value={arch.id}>
                  {arch.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Installation Scope
            </label>
            <div className="flex gap-4 mt-2">
              <label className="flex items-center space-x-2 text-sm text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="install_context"
                  value="perUser"
                  checked={pkg.install_context === 'perUser'}
                  onChange={() => handleScopeChange('perUser')}
                  className="text-brand-500 focus:ring-brand-500"
                />
                <span>Per-User (LocalAppData, no UAC prompt)</span>
              </label>
              <label className="flex items-center space-x-2 text-sm text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="install_context"
                  value="perMachine"
                  checked={pkg.install_context === 'perMachine'}
                  onChange={() => handleScopeChange('perMachine')}
                  className="text-brand-500 focus:ring-brand-500"
                />
                <span>Per-Machine (Program Files, requires elevation)</span>
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Installation Root Folder
            </label>
            <select
              value={pkg.install_root}
              onChange={(e) => updatePackage({ install_root: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500 transition"
            >
              {!STANDARD_INSTALL_ROOTS.some((r) => r.id === pkg.install_root) && (
                <option value={pkg.install_root}>{pkg.install_root} (Custom)</option>
              )}
              {STANDARD_INSTALL_ROOTS.map((r) => {
                const disabledForScope = r.scope !== pkg.install_context;
                return (
                  <option key={r.id} value={r.id} disabled={disabledForScope}>
                    {r.label}{disabledForScope ? ` (${r.scope === 'perMachine' ? 'Per-Machine only' : 'Per-User only'})` : ''}
                  </option>
                );
              })}
            </select>
            <p className="text-xs text-slate-500 mt-1">Windows Installer standard directory property</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Installation Subdirectory <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              value={pkg.install_subdirectory}
              onChange={(e) => updatePackage({ install_subdirectory: e.target.value })}
              placeholder="e.g. AcmeApp"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-brand-500 transition"
            />
          </div>

          <div className="md:col-span-2 bg-slate-950/80 border border-slate-800 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-xs text-slate-400 flex items-center gap-1.5 shrink-0">
              <Folder className="w-3.5 h-3.5 text-brand-400" />
              <span>Installs to:</span>
            </span>
            <code className="text-xs font-mono text-emerald-300 break-all select-all">
              {formatInstallDestination(pkg)}
            </code>
          </div>
        </div>
      </section>

      {/* Collapsible Advanced Installer Settings */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((s) => !s)}
          aria-expanded={showAdvanced}
          className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-slate-800/40 transition"
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-slate-400" />
            <div>
              <div className="text-sm font-semibold text-slate-200 flex items-center gap-2">
                <span>Advanced Installer Settings</span>
                {pkg.permission_preset && pkg.permission_preset !== 'none' && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    Custom ACL Active
                  </span>
                )}
                {(pkg.pre_install_script?.command?.trim() || pkg.post_install_script?.command?.trim()) && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20">
                    Scripts Active
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                ProductCode &amp; UpgradeCode GUIDs, folder ACL permissions, pre/post-install scripts, Add/Remove Programs flags, and output filename
              </p>
            </div>
          </div>
          <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
        </button>

        {showAdvanced && (
          <div className="border-t border-slate-800 p-6 space-y-6">
            <div>
              <AclPermissionSelector
                target="folder"
                preset={pkg.permission_preset}
                sddl={pkg.permission_sddl}
                label="Root Installation Directory Permissions (ACL)"
                onChange={(preset, sddl) => updatePackage({ permission_preset: preset, permission_sddl: sddl })}
              />
            </div>

            {/* Pre-Install & Post-Install Scripts */}
            <section className="bg-slate-950/60 border border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-slate-400" />
                  <h2 className="text-base font-semibold text-slate-100">Pre-Install &amp; Post-Install Scripts</h2>
                </div>
                <span className="text-[11px] text-slate-400">Runs on fresh install (<code className="font-mono">NOT Installed</code>)</span>
              </div>

              <p className="text-xs text-slate-400">
                Execute a command before files are copied (Pre-Install) or after installation completes (Post-Install).
                Use <code className="font-mono text-slate-300">[INSTALLDIR]</code> to reference files in your app folder.
              </p>

              {(
                [
                  {
                    key: 'pre_install_script' as const,
                    phase: 'pre-install' as const,
                    label: 'Pre-Install Script Command',
                    placeholder: 'e.g. cmd.exe /c "sc stop MyLegacyService"',
                    helper: 'Runs right after InstallInitialize, before existing files are removed or new files are copied.',
                  },
                  {
                    key: 'post_install_script' as const,
                    phase: 'post-install' as const,
                    label: 'Post-Install Script Command',
                    placeholder: 'e.g. powershell.exe -ExecutionPolicy Bypass -File "[INSTALLDIR]scripts\\post-install.ps1"',
                    helper: 'Runs after files, shortcuts, registry entries, and services are installed (working directory: [INSTALLDIR]).',
                  },
                ] as const
              ).map(({ key, phase, label, placeholder, helper }) => {
                const script = pkg[key] || {
                  command: '',
                  ignore_exit_code: false,
                  run_on: 'install_and_upgrade' as ScriptRunOn,
                };
                const runOn: ScriptRunOn = script.run_on || 'install_and_upgrade';
                const scriptWarnings = findMissingScriptFileWarnings(script.command, project.files, phase);

                return (
                  <div key={key} className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-xs font-medium text-slate-300">{label}</label>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-slate-400">Run on:</span>
                        <select
                          value={runOn}
                          onChange={(e) =>
                            updatePackage({
                              [key]: {
                                command: script.command,
                                ignore_exit_code: script.ignore_exit_code,
                                run_on: e.target.value as ScriptRunOn,
                              },
                            })
                          }
                          className="bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-brand-500 transition"
                        >
                          <option value="install_and_upgrade">Install &amp; Major Upgrade (NOT Installed)</option>
                          <option value="fresh_install_only">Fresh Install Only (NOT Installed AND NOT UPGRADEFOUND)</option>
                          <option value="always_except_uninstall">Install, Upgrade &amp; Repair (NOT REMOVE=&quot;ALL&quot;)</option>
                          <option value="uninstall_only">Uninstall Only (REMOVE=&quot;ALL&quot;)</option>
                        </select>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={script.command}
                      onChange={(e) =>
                        updatePackage({
                          [key]: {
                            command: e.target.value,
                            ignore_exit_code: script.ignore_exit_code,
                            run_on: runOn,
                          },
                        })
                      }
                      placeholder={placeholder}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500 transition"
                    />
                    <p className="text-[11px] text-slate-500">{helper}</p>

                    <label className="flex items-center space-x-2.5 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={script.ignore_exit_code}
                        onChange={(e) =>
                          updatePackage({
                            [key]: {
                              command: script.command,
                              ignore_exit_code: e.target.checked,
                              run_on: runOn,
                            },
                          })
                        }
                        className="w-3.5 h-3.5 rounded text-brand-500 focus:ring-brand-500 bg-slate-950 border-slate-800"
                      />
                      <span>Ignore exit code (continue installation even if command returns non-zero)</span>
                    </label>

                    {scriptWarnings.length > 0 && (
                      <div className="p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-200 text-xs space-y-1">
                        {scriptWarnings.map((w, idx) => (
                          <div key={idx} className="flex items-start gap-2">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>

            {/* Package Codes & Major Upgrade Strategy */}
            <section className="bg-slate-950/60 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-100">Package Codes & Upgrade Management</h2>
          <span className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
            Major Upgrade Enabled
          </span>
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-300 flex items-center gap-1">
                <span>ProductCode (GUID)</span>
                <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={() => updatePackage({ product_code: generateGuid() })}
                className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Generate New</span>
              </button>
            </div>
            <input
              type="text"
              value={pkg.product_code}
              onChange={(e) => updatePackage({ product_code: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500 transition"
            />
            <p className="text-xs text-slate-500 mt-1">
              Uniquely identifies this version release. Must change for every new major upgrade release.
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-300 flex items-center gap-1">
                <span>UpgradeCode (GUID)</span>
                <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={() => setConfirmUpgradeCode(true)}
                className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Generate New</span>
              </button>
            </div>
            {confirmUpgradeCode && (
              <div className="mb-2 p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>
                  Regenerating UpgradeCode creates a separate product family and breaks major upgrades from existing installs.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmUpgradeCode(false)}
                    className="px-2.5 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      updatePackage({ upgrade_code: generateGuid() });
                      setConfirmUpgradeCode(false);
                    }}
                    className="px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 transition"
                  >
                    Regenerate
                  </button>
                </div>
              </div>
            )}
            <input
              type="text"
              value={pkg.upgrade_code}
              onChange={(e) => updatePackage({ upgrade_code: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500 transition"
            />
            <p className="text-xs text-slate-500 mt-1">
              Must remain identical across all related product versions to link major upgrades and prevent downgrades.
            </p>
          </div>
        </div>
      </section>

      {/* Windows Installer / ARP Settings */}
      <section className="bg-slate-950/60 border border-slate-800 rounded-xl p-5 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Add/Remove Programs (ARP) & Controls</h2>

        <div className="space-y-3">
          <label className="flex items-center space-x-3 text-sm text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={pkg.arp_entry}
              onChange={(e) => updatePackage({ arp_entry: e.target.checked })}
              className="w-4 h-4 rounded text-brand-500 focus:ring-brand-500 bg-slate-950 border-slate-800"
            />
            <span>Register package in Windows Add/Remove Programs (Installed Apps)</span>
          </label>

          <label className="flex items-center space-x-3 text-sm text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={pkg.allow_uninstall}
              onChange={(e) => updatePackage({ allow_uninstall: e.target.checked })}
              className="w-4 h-4 rounded text-brand-500 focus:ring-brand-500 bg-slate-950 border-slate-800"
            />
            <span>Allow Uninstall from Settings & Control Panel</span>
          </label>

          <label className="flex items-center space-x-3 text-sm text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={pkg.allow_repair}
              onChange={(e) => updatePackage({ allow_repair: e.target.checked })}
              className="w-4 h-4 rounded text-brand-500 focus:ring-brand-500 bg-slate-950 border-slate-800"
            />
            <span>Allow Repair mode</span>
          </label>
        </div>

        <div className="pt-2">
          <label className="block text-xs font-medium text-slate-300 mb-1">
            Output File Name
          </label>
          <input
            type="text"
            value={pkg.output_file_name || ''}
            onChange={(e) => updatePackage({ output_file_name: e.target.value })}
            placeholder="Package.msi"
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500 transition"
          />
        </div>
      </section>
          </div>
        )}
      </div>

      {onNextStep && (
        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={onNextStep}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-400 active:scale-95 text-slate-950 text-sm font-bold shadow-lg shadow-brand-500/20 transition"
          >
            <span>Next: Add Files &amp; Folders</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
