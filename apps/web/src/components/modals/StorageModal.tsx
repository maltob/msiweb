import React, { useState, useEffect } from 'react';
import { X, HardDrive, Trash2, RefreshCw, PackageCheck } from 'lucide-react';
import { PayloadRepository } from '../../storage/payloadRepository';
import { formatBytes } from '../../utils/guid';
import { MsiBuilderProject } from '../../types/models';

interface StorageModalProps {
  project: MsiBuilderProject;
  onClose: () => void;
}

export const StorageModal: React.FC<StorageModalProps> = ({ project, onClose }) => {
  const [usage, setUsage] = useState<number>(0);
  const [quota, setQuota] = useState<number>(0);
  const [buildsStats, setBuildsStats] = useState<{ count: number; bytes: number }>({ count: 0, bytes: 0 });
  const [loading, setLoading] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadQuota = async () => {
    const [q, b] = await Promise.all([
      PayloadRepository.getStorageUsage(),
      PayloadRepository.getBuildsStats().catch(() => ({ count: 0, bytes: 0 })),
    ]);
    setUsage(q.usage);
    setQuota(q.quota);
    setBuildsStats(b);
  };

  useEffect(() => {
    loadQuota();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCleanOrphans = async () => {
    setLoading(true);
    setConfirmPurge(false);
    setStatusMessage('Scanning and purging unreferenced payload files in OPFS...');
    try {
      const referencedHashes = new Set(project.files.map((f) => f.source_ref));
      const removedCount = await PayloadRepository.cleanOrphans(referencedHashes);
      await loadQuota();
      setStatusMessage(`Cleaned up ${removedCount} unreferenced payload ${removedCount === 1 ? 'file' : 'files'}.`);
    } catch (err: any) {
      setStatusMessage(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleClearBuilds = async () => {
    setLoading(true);
    setConfirmPurge(false);
    setStatusMessage('Clearing cached MSI build artifacts from OPFS...');
    try {
      const removedCount = await PayloadRepository.clearBuilds();
      await loadQuota();
      setStatusMessage(`Removed ${removedCount} cached build ${removedCount === 1 ? 'artifact' : 'artifacts'}.`);
    } catch (err: any) {
      setStatusMessage(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handlePurgeAll = async () => {
    setLoading(true);
    setConfirmPurge(false);
    setStatusMessage('Purging all OPFS storage...');
    try {
      await PayloadRepository.purgeAll();
      await loadQuota();
      setStatusMessage('All OPFS payloads and build artifacts purged.');
    } catch (err: any) {
      setStatusMessage(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const percentUsed = quota > 0 ? ((usage / quota) * 100).toFixed(1) : '0';
  const activePayloadsBytes = project.files.reduce((sum, f) => sum + f.size, 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Browser Storage Manager"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg p-6 space-y-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center space-x-2">
            <HardDrive className="w-5 h-5 text-brand-400" />
            <h3 className="text-base font-semibold text-slate-100">
              Browser Storage (OPFS) Manager
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close storage manager"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex justify-between text-xs text-slate-300">
              <span>Origin Private File System (OPFS)</span>
              <span className="font-mono text-emerald-400">
                {formatBytes(usage)} / {formatBytes(quota)} ({percentUsed}%)
              </span>
            </div>
            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-brand-500 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, parseFloat(percentUsed))}%` }}
              />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
              <div className="bg-slate-900/80 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[11px] text-slate-400">Referenced Payloads</div>
                <div className="font-mono text-slate-200 font-semibold mt-0.5">
                  {formatBytes(activePayloadsBytes)} ({project.files.length} files)
                </div>
              </div>
              <div className="bg-slate-900/80 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[11px] text-slate-400">Cached Build Artifacts</div>
                <div className="font-mono text-slate-200 font-semibold mt-0.5">
                  {formatBytes(buildsStats.bytes)} ({buildsStats.count} builds)
                </div>
              </div>
            </div>

            <p className="text-[11px] text-slate-500">
              OPFS keeps all payload chunks directly in browser-managed local disk storage, preventing JavaScript memory heap crashes even when compiling large multi-megabyte cabinets.
            </p>
          </div>

          {statusMessage && (
            <div className="p-3 bg-slate-800/80 rounded-lg text-xs text-slate-200">
              {statusMessage}
            </div>
          )}

          {confirmPurge ? (
            <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-xl space-y-2.5">
              <p className="text-xs text-rose-200">
                Purge <strong>all</strong> OPFS payloads and cached builds? Files not exported to a <code className="font-mono">.msibuilder</code> archive will need to be re-added.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setConfirmPurge(false)}
                  className="px-3 py-1.5 text-xs rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition"
                >
                  Cancel
                </button>
                <button
                  onClick={handlePurgeAll}
                  disabled={loading}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-500 text-white transition"
                >
                  Confirm Purge All
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                onClick={handleCleanOrphans}
                disabled={loading}
                className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Clean Orphans</span>
              </button>

              <button
                onClick={handleClearBuilds}
                disabled={loading || buildsStats.count === 0}
                className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40 transition"
              >
                <PackageCheck className="w-3.5 h-3.5" />
                <span>Clear Builds</span>
              </button>

              <button
                onClick={() => setConfirmPurge(true)}
                disabled={loading}
                className="flex items-center justify-center space-x-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-300 hover:bg-rose-500/20 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Purge All</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex justify-end pt-2 border-t border-slate-800">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs text-slate-400 hover:text-slate-200 transition"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
