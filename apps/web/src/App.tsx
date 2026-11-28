import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X, FilePlus2, ArrowRight, FolderPlus } from 'lucide-react';
import { MsiBuilderProject, BuildResult, BuildProgress } from './types/models';
import { createDefaultProject } from './utils/defaultProject';
import { validateProject } from './validation/schema';
import { Header } from './components/Header';
import { Tabs, TabId } from './components/Tabs';
import { PackageInfoTab } from './components/tabs/PackageInfoTab';
import { FilesTab } from './components/tabs/FilesTab';
import { ShortcutsTab } from './components/tabs/ShortcutsTab';
import { RegistryTab } from './components/tabs/RegistryTab';
import { ServicesTab } from './components/tabs/ServicesTab';
import { ValidationModal } from './components/modals/ValidationModal';
import { BuildProgressModal } from './components/modals/BuildProgressModal';
import { PostBuildModal } from './components/modals/PostBuildModal';
import { StorageModal } from './components/modals/StorageModal';
import { ProjectArchive } from './storage/projectArchive';
import { WorkerBridge } from './worker/workerBridge';

const STORAGE_KEY = 'msi_builder_project_state_v1';

interface ToastState {
  type: 'error' | 'warning' | 'info' | 'success';
  message: string;
}

export const App: React.FC = () => {
  const [project, setProject] = useState<MsiBuilderProject>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch {}
    return createDefaultProject();
  });

  const [activeTab, setActiveTab] = useState<TabId>('package');
  const [showValidationModal, setShowValidationModal] = useState(false);
  const [showStorageModal, setShowStorageModal] = useState(false);
  const [showNewProjectConfirm, setShowNewProjectConfirm] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [isBuilding, setIsBuilding] = useState(false);
  const [buildProgress, setBuildProgress] = useState<BuildProgress | null>(null);
  const [buildResult, setBuildResult] = useState<BuildResult | null>(null);
  const [msiBlob, setMsiBlob] = useState<Blob | null>(null);

  const importInputRef = useRef<HTMLInputElement>(null);
  const workerBridgeRef = useRef<WorkerBridge | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((type: ToastState['type'], message: string) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast({ type, message });
    if (type !== 'error') {
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, 5000);
    }
  }, []);

  // Auto-save project changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch (e) {
      console.warn('Failed saving project to localStorage:', e);
    }
  }, [project]);

  // Reactive validation report
  const validationReport = useMemo(() => validateProject(project), [project]);

  // Tab counts
  const counts = useMemo(
    () => ({
      files: project.files.length + (project.folders?.length || 0),
      shortcuts: project.shortcuts.length,
      registry: project.registry.length,
      services: project.services.length,
    }),
    [project]
  );

  // Build MSI action
  const handleBuild = async () => {
    if (!validationReport.is_valid) {
      setShowValidationModal(true);
      return;
    }

    setIsBuilding(true);
    setBuildProgress({
      step: 'validating',
      current: 5,
      total: 100,
      message: 'Starting build in dedicated Web Worker...',
    });

    const bridge = new WorkerBridge();
    workerBridgeRef.current = bridge;

    try {
      const response = await bridge.build(project, (progress) => {
        setBuildProgress(progress);
      });

      setBuildResult(response.result);
      setMsiBlob(response.blob);
    } catch (err: any) {
      console.error('Build failed:', err);
      notify('error', `Build Failed: ${err.message || String(err)}`);
    } finally {
      setIsBuilding(false);
      setBuildProgress(null);
      workerBridgeRef.current = null;
    }
  };

  const handleCancelBuild = () => {
    if (workerBridgeRef.current) {
      workerBridgeRef.current.terminate();
      workerBridgeRef.current = null;
    }
    setIsBuilding(false);
    setBuildProgress(null);
  };

  // Export .msibuilder
  const handleExport = async () => {
    try {
      const blob = await ProjectArchive.exportArchive(project);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.package.product_name.replace(/[^a-zA-Z0-9_-]/g, '') || 'project'}.msibuilder`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      notify('success', 'Exported .msibuilder archive.');
    } catch (err: any) {
      notify('error', `Export failed: ${err.message}`);
    }
  };

  // Import .msibuilder
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const imported = await ProjectArchive.importArchive(file);
      setProject(imported);
      notify('success', `Imported "${imported.name}" with ${imported.files.length} payloads.`);
    } catch (err: any) {
      notify('error', `Import failed: ${err.message}`);
    } finally {
      if (importInputRef.current) {
        importInputRef.current.value = '';
      }
    }
  };

  const handleConfirmNewProject = () => {
    setProject(createDefaultProject());
    setActiveTab('package');
    setBuildResult(null);
    setMsiBlob(null);
    setShowNewProjectConfirm(false);
    notify('info', 'Started a fresh MSI project.');
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Hidden file input for .msibuilder import */}
      <input
        ref={importInputRef}
        type="file"
        accept=".msibuilder,.zip"
        className="hidden"
        onChange={handleImportFile}
      />

      {/* Global Header */}
      <Header
        project={project}
        validationReport={validationReport}
        isBuilding={isBuilding}
        onValidate={() => setShowValidationModal(true)}
        onBuild={handleBuild}
        onExport={handleExport}
        onImport={() => importInputRef.current?.click()}
        onOpenStorage={() => setShowStorageModal(true)}
        onNewProject={() => setShowNewProjectConfirm(true)}
      />

      {/* Tab Navigation */}
      <Tabs
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        counts={counts}
        isPerUser={project.package.install_context === 'perUser'}
      />

      {/* Toast Notification Banner */}
      {toast && (
        <div className="max-w-5xl w-full mx-auto px-6 pt-4">
          <div
            role="status"
            className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl border text-xs shadow-lg ${
              toast.type === 'error'
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                : toast.type === 'warning'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                : toast.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-slate-800/80 border-slate-700 text-slate-200'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {toast.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              ) : toast.type === 'warning' ? (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              ) : toast.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-4 h-4 text-brand-400 shrink-0 mt-0.5" />
              )}
              <span className="whitespace-pre-line">{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="text-slate-400 hover:text-slate-200 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Onboarding Hint when no files/folders yet */}
      {project.files.length === 0 && (project.folders?.length || 0) === 0 && activeTab !== 'files' && (
        <div className="max-w-4xl w-full mx-auto px-6 pt-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-brand-500/10 border border-brand-500/25 text-xs text-slate-200">
            <div className="flex items-center gap-2.5">
              <FolderPlus className="w-4 h-4 text-brand-400 shrink-0" />
              <span>
                <strong>Ready to package?</strong> Add at least one application file or empty folder in <strong>Files &amp; Payload</strong> to enable <strong>Build MSI</strong>.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('files')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-400 text-slate-950 font-semibold transition shrink-0 self-start sm:self-auto"
            >
              <span>Go to Files &amp; Payload</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Tab Views */}
      <main className="flex-1 px-6 pb-12 overflow-y-auto">
        {activeTab === 'package' && (
          <PackageInfoTab
            project={project}
            onChange={setProject}
            onNotify={notify}
            onNextStep={() => setActiveTab('files')}
          />
        )}
        {activeTab === 'files' && (
          <FilesTab project={project} onChange={setProject} onNotify={notify} />
        )}
        {activeTab === 'shortcuts' && (
          <ShortcutsTab project={project} onChange={setProject} />
        )}
        {activeTab === 'registry' && (
          <RegistryTab project={project} onChange={setProject} />
        )}
        {activeTab === 'services' && (
          <ServicesTab project={project} onChange={setProject} />
        )}
      </main>

      {/* Modals */}
      {showValidationModal && (
        <ValidationModal
          report={validationReport}
          onClose={() => setShowValidationModal(false)}
        />
      )}

      {isBuilding && (
        <BuildProgressModal
          progress={buildProgress}
          onCancel={handleCancelBuild}
        />
      )}

      {/* Post-Build Modal (only shown after a build completes) */}
      {buildResult && msiBlob && (
        <PostBuildModal
          buildResult={buildResult}
          project={project}
          msiBlob={msiBlob}
          onClose={() => {
            setBuildResult(null);
            setMsiBlob(null);
          }}
        />
      )}

      {showStorageModal && (
        <StorageModal
          project={project}
          onClose={() => setShowStorageModal(false)}
        />
      )}

      {showNewProjectConfirm && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm New Project"
        >
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2.5 text-slate-100">
              <FilePlus2 className="w-5 h-5 text-brand-400" />
              <h3 className="text-base font-semibold">Start New MSI Project?</h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              This will reset the current workspace configuration (files, folders, shortcuts, registry, and services) to a fresh project. Export a <code className="text-slate-300">.msibuilder</code> archive first if you want to keep your current setup.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowNewProjectConfirm(false)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmNewProject}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 hover:bg-brand-500 text-white transition"
              >
                Start New Project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
