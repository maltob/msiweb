import React, { useState, useRef, useEffect } from 'react';
import { 
  Upload, 
  Trash2, 
  Key, 
  RefreshCw, 
  FolderPlus, 
  Folder,
  FolderOpen,
  Edit2,
  FileText,
  FileArchive,
  Shield,
  SlidersHorizontal,
  X
} from 'lucide-react';
import { MsiBuilderProject, PackageFile, FolderConfig } from '../../types/models';
import { PayloadRepository } from '../../storage/payloadRepository';
import { generateGuid, formatBytes } from '../../utils/guid';
import { AclPermissionSelector } from '../common/AclPermissionSelector';
import { getPresetById } from '../../utils/aclPresets';
import { GUID_REGEX } from '../../validation/schema';
import { inspectZipArchive, planZipExtraction, extractZipEntrySafely, ZipInspection } from '../../utils/zipImporter';

interface FilesTabProps {
  project: MsiBuilderProject;
  onChange: (updated: MsiBuilderProject) => void;
  onNotify?: (type: 'error' | 'warning' | 'info' | 'success', message: string) => void;
}

interface StagedFile {
  file: File;
  destinationDirectory: string;
}

async function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const entries: FileSystemEntry[] = [];
  let batch: FileSystemEntry[];
  do {
    batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    entries.push(...batch);
  } while (batch.length > 0);
  return entries;
}

async function traverseEntry(
  entry: FileSystemEntry,
  parentPath: string,
  files: StagedFile[],
  emptyDirs: string[]
): Promise<void> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
    files.push({ file, destinationDirectory: parentPath });
  } else if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const currentPath = parentPath ? `${parentPath}/${dirEntry.name}` : dirEntry.name;
    const children = await readAllDirectoryEntries(dirEntry.createReader());
    if (children.length === 0) {
      emptyDirs.push(currentPath);
    } else {
      for (const child of children) {
        await traverseEntry(child, currentPath, files, emptyDirs);
      }
    }
  }
}

export const FilesTab: React.FC<FilesTabProps> = ({ project, onChange, onNotify }) => {
  const [isDragging, setIsDragging] = useState(false);
  const [ingestionStatus, setIngestionStatus] = useState<string | null>(null);
  const [ingestionProgress, setIngestionProgress] = useState<number>(0);
  const [selectedFileForAcl, setSelectedFileForAcl] = useState<PackageFile | null>(null);
  const [showAdvancedColumns, setShowAdvancedColumns] = useState(false);
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [folderPathInput, setFolderPathInput] = useState('');
  const [folderPreset, setFolderPreset] = useState<string | undefined>(undefined);
  const [folderSddl, setFolderSddl] = useState<string | undefined>(undefined);
  const [zipInspection, setZipInspection] = useState<ZipInspection | null>(null);
  const [stripZipRoot, setStripZipRoot] = useState(true);
  const [zipTargetSubdir, setZipTargetSubdir] = useState('');
  const [isExtractingZip, setIsExtractingZip] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedFileForAcl) setSelectedFileForAcl(null);
        if (isFolderModalOpen) {
          setIsFolderModalOpen(false);
          setEditingFolderId(null);
        }
        if (zipInspection && !isExtractingZip) {
          setZipInspection(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedFileForAcl, isFolderModalOpen, zipInspection, isExtractingZip]);

  const ingestStaged = async (staged: StagedFile[], emptyDirPaths: string[] = []) => {
    if (staged.length === 0 && emptyDirPaths.length === 0) return;

    setIngestionProgress(0);
    const newPackageFiles: PackageFile[] = [];

    for (let i = 0; i < staged.length; i++) {
      const { file, destinationDirectory } = staged[i];
      setIngestionStatus(`Ingesting ${file.name} into OPFS storage...`);

      try {
        const ingested = await PayloadRepository.ingestFile(
          file,
          file.name,
          (processed, total) => {
            const overall = ((i + (total > 0 ? processed / total : 1)) / staged.length) * 100;
            setIngestionProgress(Math.min(99, Math.round(overall)));
          }
        );

        const fileId = `fil_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const compId = `cmp_${fileId}`;

        newPackageFiles.push({
          id: fileId,
          component_id: compId,
          component_guid: generateGuid(),
          source_ref: ingested.sha256,
          source_display_name: file.name,
          relative_source_path: file.webkitRelativePath || undefined,
          destination_directory: destinationDirectory,
          destination_name: file.name,
          size: file.size,
          last_modified: file.lastModified,
          architecture_id: undefined,
          key_path: true,
        });
      } catch (err: any) {
        console.error(`Failed to ingest ${file.name}:`, err);
        const msg = `Failed to ingest ${file.name}: ${err.message}`;
        if (onNotify) onNotify('error', msg);
        else alert(msg);
      }
    }

    const existingFolderPaths = new Set(
      (project.folders || []).map((f) => f.path.trim().replace(/^\/+|\/+$/g, '').toLowerCase())
    );
    const newFolders: FolderConfig[] = [];
    for (const dirPath of emptyDirPaths) {
      const clean = dirPath.trim().replace(/^\/+|\/+$/g, '');
      if (clean && !existingFolderPaths.has(clean.toLowerCase())) {
        existingFolderPaths.add(clean.toLowerCase());
        const fldId = `fld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        newFolders.push({
          id: fldId,
          path: clean,
          component_id: `cmp_${fldId}`,
          component_guid: generateGuid(),
        });
      }
    }

    setIngestionProgress(100);
    setIngestionStatus(null);

    onChange({
      ...project,
      files: [...project.files, ...newPackageFiles],
      folders: [...(project.folders || []), ...newFolders],
      updated_at: new Date().toISOString(),
    });
  };

  const handleFiles = async (fileList: FileList | File[], preserveRelativePath = false) => {
    const filesArray = Array.from(fileList);
    if (filesArray.length === 0) return;

    const staged: StagedFile[] = filesArray.map((file) => {
      let destDir = '';
      if (preserveRelativePath && file.webkitRelativePath) {
        const parts = file.webkitRelativePath.replace(/\\+/g, '/').split('/');
        if (parts.length > 1) {
          // Drop the filename itself; keep folder path
          destDir = parts.slice(0, -1).join('/');
        }
      }
      return { file, destinationDirectory: destDir };
    });

    await ingestStaged(staged);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);

    const items = e.dataTransfer.items;
    if (items && items.length > 0 && typeof items[0].webkitGetAsEntry === 'function') {
      const staged: StagedFile[] = [];
      const emptyDirs: string[] = [];
      const entries: FileSystemEntry[] = [];
      for (let i = 0; i < items.length; i++) {
        const entry = items[i].webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length > 0) {
        for (const entry of entries) {
          await traverseEntry(entry, '', staged, emptyDirs);
        }
        await ingestStaged(staged, emptyDirs);
        return;
      }
    }

    if (e.dataTransfer.files) {
      await handleFiles(e.dataTransfer.files);
    }
  };

  const removeFile = async (fileId: string) => {
    const fileToRemove = project.files.find((f) => f.id === fileId);
    const updatedFiles = project.files.filter((f) => f.id !== fileId);

    // Also remove any shortcuts or services targeting this file
    const updatedShortcuts = project.shortcuts.filter((s) => s.target_file_id !== fileId);
    const updatedServices = project.services.filter((s) => s.executable_file_id !== fileId);

    onChange({
      ...project,
      files: updatedFiles,
      shortcuts: updatedShortcuts,
      services: updatedServices,
      updated_at: new Date().toISOString(),
    });

    // Clean up OPFS payload if no longer referenced
    if (fileToRemove) {
      const remainingRefs = new Set(updatedFiles.map((f) => f.source_ref));
      if (!remainingRefs.has(fileToRemove.source_ref)) {
        await PayloadRepository.removeFile(fileToRemove.source_ref);
      }
    }
  };

  const updateFile = (fileId: string, patch: Partial<PackageFile>) => {
    const updatedFiles = project.files.map((f) =>
      f.id === fileId ? { ...f, ...patch } : f
    );
    onChange({
      ...project,
      files: updatedFiles,
      updated_at: new Date().toISOString(),
    });
  };

  const openAddFolder = () => {
    setEditingFolderId(null);
    setFolderPathInput('');
    setFolderPreset(undefined);
    setFolderSddl(undefined);
    setIsFolderModalOpen(true);
  };

  const openEditFolder = (fld: FolderConfig) => {
    setEditingFolderId(fld.id);
    setFolderPathInput(fld.path);
    setFolderPreset(fld.permission_preset);
    setFolderSddl(fld.permission_sddl);
    setIsFolderModalOpen(true);
  };

  const handleSaveFolder = () => {
    const cleanPath = folderPathInput.trim().replace(/^\/+|\/+$/g, '').replace(/\\+/g, '/');
    if (!cleanPath) return;

    const currentFolders = project.folders || [];
    let updatedFolders: FolderConfig[];

    if (editingFolderId) {
      updatedFolders = currentFolders.map((f) =>
        f.id === editingFolderId
          ? {
              ...f,
              path: cleanPath,
              permission_preset: folderPreset,
              permission_sddl: folderSddl,
            }
          : f
      );
    } else {
      const newId = `fld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const newFolder: FolderConfig = {
        id: newId,
        path: cleanPath,
        component_id: `cmp_${newId}`,
        component_guid: generateGuid(),
        permission_preset: folderPreset,
        permission_sddl: folderSddl,
      };
      updatedFolders = [...currentFolders, newFolder];
    }

    onChange({
      ...project,
      folders: updatedFolders,
      updated_at: new Date().toISOString(),
    });

    setIsFolderModalOpen(false);
    setEditingFolderId(null);
    setFolderPathInput('');
    setFolderPreset(undefined);
    setFolderSddl(undefined);
  };

  const removeFolder = (folderId: string) => {
    const updatedFolders = (project.folders || []).filter((f) => f.id !== folderId);
    onChange({
      ...project,
      folders: updatedFolders,
      updated_at: new Date().toISOString(),
    });
  };

  const handleZipSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const inspection = await inspectZipArchive(file, file.name);
      if (inspection.totalFiles === 0 && inspection.totalDirs === 0) {
        onNotify?.('warning', `No files or folders found inside "${file.name}".`);
        return;
      }
      setStripZipRoot(Boolean(inspection.singleRootFolder));
      setZipTargetSubdir('');
      setZipInspection(inspection);
    } catch (err: any) {
      onNotify?.('error', `Failed to read "${file.name}": ${err?.message || String(err)}`);
    }
  };

  const handleConfirmZipImport = async () => {
    if (!zipInspection) return;
    setIsExtractingZip(true);

    try {
      const plan = planZipExtraction(zipInspection, {
        stripSingleRoot: stripZipRoot,
        targetSubdirectory: zipTargetSubdir,
      });
      const archiveName = zipInspection.fileName;
      setZipInspection(null);

      setIngestionProgress(0);
      const newPackageFiles: PackageFile[] = [];
      const extractState = { totalBytesRead: 0 };

      for (let i = 0; i < plan.files.length; i++) {
        const item = plan.files[i];
        setIngestionStatus(
          `Extracting ${i + 1}/${plan.files.length}: ${item.destinationName}...`
        );

        const blob = await extractZipEntrySafely(item.zipObject, extractState);
        const ingested = await PayloadRepository.ingestFile(
          blob,
          item.destinationName,
          (processed, total) => {
            const overall =
              ((i + (total > 0 ? processed / total : 1)) / Math.max(1, plan.files.length)) * 100;
            setIngestionProgress(Math.min(99, Math.round(overall)));
          }
        );

        const fileId = `fil_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        newPackageFiles.push({
          id: fileId,
          component_id: `cmp_${fileId}`,
          component_guid: generateGuid(),
          source_ref: ingested.sha256,
          source_display_name: item.destinationName,
          relative_source_path: item.destinationDirectory
            ? `${item.destinationDirectory}/${item.destinationName}`
            : item.destinationName,
          destination_directory: item.destinationDirectory,
          destination_name: item.destinationName,
          size: blob.size,
          architecture_id: undefined,
          key_path: true,
        });
      }

      const existingFolderPaths = new Set(
        (project.folders || []).map((f) => f.path.trim().replace(/^\/+|\/+$/g, '').toLowerCase())
      );
      const newFolders: FolderConfig[] = [];
      for (const dirPath of plan.emptyDirectories) {
        const clean = dirPath.trim().replace(/^\/+|\/+$/g, '');
        if (clean && !existingFolderPaths.has(clean.toLowerCase())) {
          existingFolderPaths.add(clean.toLowerCase());
          const fldId = `fld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          newFolders.push({
            id: fldId,
            path: clean,
            component_id: `cmp_${fldId}`,
            component_guid: generateGuid(),
          });
        }
      }

      setIngestionProgress(100);
      setIngestionStatus(null);

      onChange({
        ...project,
        files: [...project.files, ...newPackageFiles],
        folders: [...(project.folders || []), ...newFolders],
        updated_at: new Date().toISOString(),
      });

      const warnSuffix =
        plan.warnings.length > 0
          ? `\nSkipped ${plan.warnings.length} unsafe/duplicate ${plan.warnings.length === 1 ? 'entry' : 'entries'}.`
          : '';
      onNotify?.(
        plan.warnings.length > 0 ? 'warning' : 'success',
        `Imported ${newPackageFiles.length} ${newPackageFiles.length === 1 ? 'file' : 'files'}${
          newFolders.length > 0 ? ` and ${newFolders.length} empty ${newFolders.length === 1 ? 'folder' : 'folders'}` : ''
        } from "${archiveName}".${warnSuffix}`
      );
    } catch (err: any) {
      setIngestionStatus(null);
      onNotify?.('error', `Failed importing zip archive: ${err?.message || String(err)}`);
    } finally {
      setIsExtractingZip(false);
    }
  };

  const totalPayloadSize = project.files.reduce((acc, f) => acc + f.size, 0);

  return (
    <div className="max-w-5xl mx-auto space-y-6 py-6">
      {/* Drag & Drop Ingestion Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition flex flex-col items-center justify-center gap-3 ${
          isDragging
            ? 'border-brand-500 bg-brand-500/10'
            : 'border-slate-800 hover:border-slate-700 bg-slate-900/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              handleFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          // @ts-ignore - webkitdirectory is supported in Chromium/Firefox/Safari
          webkitdirectory=""
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              handleFiles(e.target.files, true);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip"
          className="hidden"
          onChange={handleZipSelected}
        />

        <div className="w-12 h-12 rounded-full bg-slate-800 flex items-center justify-center text-slate-300">
          <Upload className="w-6 h-6 text-brand-400" />
        </div>

        <div>
          <p className="text-sm font-semibold text-slate-200">
            Click to browse or drag and drop payload files or folders here
          </p>
          <p className="text-xs text-slate-400 mt-1">
            Files stream directly into your browser's private OPFS storage; dropped folder structures are preserved automatically.
          </p>
        </div>

        {ingestionStatus && (
          <div className="w-full max-w-md mt-2 space-y-2">
            <div className="flex justify-between text-xs text-slate-300">
              <span>{ingestionStatus}</span>
              <span>{ingestionProgress}%</span>
            </div>
            <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-brand-500 transition-all duration-200"
                style={{ width: `${ingestionProgress}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Files Header & Metrics */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-900 border border-slate-800 rounded-xl px-5 py-3">
        <div className="flex items-center space-x-4">
          <span className="text-sm font-semibold text-slate-200">
            Payload Manifest ({project.files.length} {project.files.length === 1 ? 'file' : 'files'})
          </span>
          <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 font-mono">
            {formatBytes(totalPayloadSize)} total
          </span>
          {project.files.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAdvancedColumns((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-lg border transition ${
                showAdvancedColumns
                  ? 'bg-brand-500/15 text-brand-300 border-brand-500/30'
                  : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
              title="Show or hide MSI KeyPath and Component GUID columns"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>{showAdvancedColumns ? 'Hide MSI Columns' : 'MSI Columns'}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openAddFolder}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-lg transition"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>Add Empty Folder</span>
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium text-cyan-400 hover:text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 rounded-lg transition"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Import Folder</span>
          </button>
          <button
            type="button"
            onClick={() => zipInputRef.current?.click()}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium text-purple-300 hover:text-purple-200 bg-purple-500/10 hover:bg-purple-500/20 border border-purple-500/30 rounded-lg transition"
            title="Extract a .zip directory archive (e.g. eclipse.zip) directly into your MSI payload"
          >
            <FileArchive className="w-3.5 h-3.5" />
            <span>Import .zip</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium text-brand-400 hover:text-brand-300 bg-brand-500/10 hover:bg-brand-500/20 border border-brand-500/30 rounded-lg transition"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Add More Files</span>
          </button>
        </div>
      </div>

      {/* Payload Table */}
      {project.files.length === 0 ? (
        <div className="text-center py-16 bg-slate-900/30 border border-slate-800/80 rounded-xl">
          <FileText className="w-10 h-10 text-slate-600 mx-auto mb-3" />
          <p className="text-sm font-medium text-slate-400">No payload files added yet</p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            Drag application binaries, libraries, configurations, or assets above to embed them into your MSI.
          </p>
        </div>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-slate-300">
              <thead className="bg-slate-950/80 text-xs font-semibold text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Destination Name</th>
                  <th className="px-4 py-3">Subdirectory</th>
                  <th className="px-4 py-3">Size</th>
                  <th className="px-4 py-3">Permissions</th>
                  {showAdvancedColumns && (
                    <>
                      <th className="px-4 py-3">KeyPath</th>
                      <th className="px-4 py-3">Component GUID</th>
                    </>
                  )}
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-normal">
                {project.files.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-850/50 transition">
                    <td className="px-4 py-3">
                      <div className="space-y-1">
                        <input
                          type="text"
                          value={file.destination_name}
                          onChange={(e) => updateFile(file.id, { destination_name: e.target.value })}
                          className={`bg-slate-950 border rounded px-2.5 py-1 text-xs text-slate-100 font-mono w-52 focus:outline-none ${
                            !file.destination_name.trim() || /[\\/]/.test(file.destination_name)
                              ? 'border-rose-500/70 focus:border-rose-500'
                              : 'border-slate-800 focus:border-brand-500'
                          }`}
                          title={
                            !file.destination_name.trim() || /[\\/]/.test(file.destination_name)
                              ? 'Filename must be non-empty and cannot contain slashes'
                              : 'Installed file name'
                          }
                        />
                        {file.source_display_name !== file.destination_name && (
                          <div className="text-[10px] text-slate-500 font-mono truncate max-w-[200px]" title={`Source: ${file.source_display_name}`}>
                            Orig: {file.source_display_name}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="text"
                        value={file.destination_directory}
                        onChange={(e) => updateFile(file.id, { destination_directory: e.target.value })}
                        placeholder="(root: INSTALLDIR)"
                        className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-100 font-mono w-40 focus:outline-none focus:border-brand-500"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">
                      {formatBytes(file.size)}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setSelectedFileForAcl(file)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition border ${
                          file.permission_preset && file.permission_preset !== 'none'
                            ? 'bg-brand-500/10 text-brand-400 border-brand-500/30 hover:bg-brand-500/20'
                            : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200 hover:bg-slate-800'
                        }`}
                        title="Configure file ACL permissions"
                      >
                        <Shield className="w-3.5 h-3.5" />
                        <span>{getPresetById(file.permission_preset)?.badge || 'Inherited'}</span>
                      </button>
                    </td>
                    {showAdvancedColumns && (
                      <>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => updateFile(file.id, { key_path: !file.key_path })}
                            className={`p-1 rounded transition ${
                              file.key_path
                                ? 'text-brand-400 bg-brand-500/10'
                                : 'text-slate-600 hover:text-slate-400'
                            }`}
                            title={file.key_path ? 'Component KeyPath: Yes' : 'Component KeyPath: No'}
                          >
                            <Key className="w-4 h-4" />
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center space-x-1">
                            <input
                              type="text"
                              value={file.component_guid}
                              onChange={(e) => updateFile(file.id, { component_guid: e.target.value })}
                              className={`bg-slate-950 border rounded px-2 py-1 text-[11px] font-mono text-slate-300 w-52 focus:outline-none ${
                                GUID_REGEX.test(file.component_guid)
                                  ? 'border-slate-800 focus:border-brand-500'
                                  : 'border-rose-500/70 focus:border-rose-500'
                              }`}
                              title={
                                GUID_REGEX.test(file.component_guid)
                                  ? 'Component GUID'
                                  : 'Invalid GUID format — expected {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}'
                              }
                            />
                            <button
                              type="button"
                              onClick={() => updateFile(file.id, { component_guid: generateGuid() })}
                              className="p-1 text-slate-400 hover:text-slate-200"
                              title="Generate new component GUID"
                            >
                              <RefreshCw className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                      </>
                    )}
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => removeFile(file.id)}
                        className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded transition"
                        title="Remove file"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Explicit & Empty Folders Section */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-5 py-3.5 bg-slate-950/60 border-b border-slate-800">
          <div className="flex items-center space-x-3">
            <Folder className="w-4 h-4 text-emerald-400" />
            <div>
              <h4 className="text-sm font-semibold text-slate-200">
                Explicit Folders & Empty Directories ({(project.folders || []).length})
              </h4>
              <p className="text-xs text-slate-400">
                Folders configured here are guaranteed to be created by Windows Installer (even if empty) and cleanly uninstalled.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openAddFolder}
            className="flex items-center space-x-1 px-3 py-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-lg transition shrink-0"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>New Folder</span>
          </button>
        </div>

        {(project.folders || []).length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No explicit folders defined. Folders are automatically deduced from file paths, or click <strong className="text-emerald-400">New Folder</strong> to author empty directories like <code className="text-slate-400 bg-slate-950 px-1 py-0.5 rounded">logs</code>, <code className="text-slate-400 bg-slate-950 px-1 py-0.5 rounded">cache</code>, or custom security ACLs.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-slate-300">
              <thead className="bg-slate-950/80 text-xs font-semibold text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Folder Path</th>
                  <th className="px-4 py-3">Files Inside</th>
                  <th className="px-4 py-3">Security Permissions (ACL)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-normal">
                {(project.folders || []).map((folder) => {
                  const clean = folder.path.trim().replace(/^\/+|\/+$/g, '').replace(/\\+/g, '/').toLowerCase();
                  const matchingFilesCount = project.files.filter((f) => {
                    const fileDir = f.destination_directory.trim().replace(/^\/+|\/+$/g, '').replace(/\\+/g, '/').toLowerCase();
                    return fileDir === clean || fileDir.startsWith(clean + '/');
                  }).length;
                  const preset = getPresetById(folder.permission_preset);

                  return (
                    <tr key={folder.id} className="hover:bg-slate-850/50 transition">
                      <td className="px-4 py-3">
                        <div className="flex items-center space-x-2">
                          <Folder className="w-4 h-4 text-emerald-400 shrink-0" />
                          <div>
                            <span className="font-mono text-xs text-slate-100 font-semibold">{folder.path}</span>
                            <div className="text-[10px] text-slate-500 font-mono">
                              INSTALLDIR\{folder.path.replace(/\//g, '\\')}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {matchingFilesCount === 0 ? (
                          <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[11px]">
                            Empty directory
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs">
                            {matchingFilesCount} {matchingFilesCount === 1 ? 'file' : 'files'} inside
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {preset ? (
                          <button
                            type="button"
                            onClick={() => openEditFolder(folder)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20 transition"
                            title={preset.description}
                          >
                            <Shield className="w-3 h-3 text-emerald-400" />
                            <span>{preset.name}</span>
                          </button>
                        ) : folder.permission_sddl ? (
                          <button
                            type="button"
                            onClick={() => openEditFolder(folder)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-500/10 text-cyan-400 border border-cyan-500/30 hover:bg-cyan-500/20 transition"
                            title={folder.permission_sddl}
                          >
                            <Shield className="w-3 h-3 text-cyan-400" />
                            <span>Custom SDDL</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openEditFolder(folder)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-slate-500 hover:text-slate-300 hover:bg-slate-800 transition"
                          >
                            <span>Default (Inherited)</span>
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end space-x-1">
                          <button
                            type="button"
                            onClick={() => openEditFolder(folder)}
                            className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded transition"
                            title="Edit folder / permissions"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeFolder(folder.id)}
                            className="p-1 text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded transition"
                            title="Delete folder"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Folder Modal */}
      {isFolderModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editingFolderId ? 'Edit Explicit Folder' : 'Add Explicit Folder'}
        >
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-xl p-6 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <FolderPlus className="w-5 h-5 text-emerald-400" />
                  <span>{editingFolderId ? 'Edit Explicit Folder' : 'Add Explicit Folder (Empty or Populated)'}</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Windows Installer will explicitly create this folder via CreateFolder and remove it on uninstall via RemoveFolders.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsFolderModalOpen(false);
                  setEditingFolderId(null);
                }}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Subdirectory Path <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={folderPathInput}
                  onChange={(e) => setFolderPathInput(e.target.value)}
                  placeholder="e.g. logs, cache, plugins, data/temp"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-brand-500"
                />
                <p className="text-[11px] text-slate-500 mt-1.5 font-mono">
                  Full install path: <span className="text-slate-300">INSTALLDIR\{folderPathInput.trim().replace(/^\/+|\/+$/g, '').replace(/\//g, '\\') || '...'}</span>
                </p>
              </div>

              <AclPermissionSelector
                target="folder"
                preset={folderPreset}
                sddl={folderSddl}
                label="Folder Security Permissions (ACL)"
                onChange={(preset, sddl) => {
                  setFolderPreset(preset);
                  setFolderSddl(sddl);
                }}
              />
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsFolderModalOpen(false);
                  setEditingFolderId(null);
                }}
                className="px-4 py-2 border border-slate-800 hover:bg-slate-800 text-slate-300 rounded-lg text-sm font-medium transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveFolder}
                disabled={!folderPathInput.trim()}
                className="px-4 py-2 bg-brand-600 hover:bg-brand-500 disabled:opacity-50 text-white rounded-lg text-sm font-medium transition shadow-sm"
              >
                {editingFolderId ? 'Save Changes' : 'Create Folder'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import .zip Modal */}
      {zipInspection && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Import Zip Archive"
        >
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <FileArchive className="w-5 h-5 text-purple-400" />
                  <span>Import Directory from .zip</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1 font-mono">
                  {zipInspection.fileName} • {zipInspection.totalFiles} {zipInspection.totalFiles === 1 ? 'file' : 'files'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !isExtractingZip && setZipInspection(null)}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
                aria-label="Close zip import modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              {zipInspection.singleRootFolder && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/70 border border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stripZipRoot}
                    onChange={(e) => setStripZipRoot(e.target.checked)}
                    className="mt-0.5 rounded text-brand-500 bg-slate-950 border-slate-700"
                  />
                  <div className="text-xs">
                    <div className="font-medium text-slate-200">
                      Strip top-level folder <code className="text-purple-300 font-mono">{zipInspection.singleRootFolder}/</code>
                    </div>
                    <p className="text-slate-400 mt-0.5">
                      Recommended when the zip wraps everything in one folder (e.g. <code className="font-mono">eclipse/eclipse.exe</code> installs directly to <code className="font-mono">INSTALLDIR\eclipse.exe</code>).
                    </p>
                  </div>
                </label>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Target Subdirectory (Optional)
                </label>
                <input
                  type="text"
                  value={zipTargetSubdir}
                  onChange={(e) => setZipTargetSubdir(e.target.value)}
                  placeholder="(Leave blank for installation root)"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-brand-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setZipInspection(null)}
                disabled={isExtractingZip}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-800 text-slate-300 hover:bg-slate-800 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmZipImport}
                disabled={isExtractingZip}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-brand-500 hover:bg-brand-400 text-slate-950 transition"
              >
                {isExtractingZip ? 'Extracting...' : `Import ${zipInspection.totalFiles} Files`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* File ACL Permissions Modal */}
      {selectedFileForAcl && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="File Permissions"
        >
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <Shield className="w-5 h-5 text-brand-400" />
                  <span>File Permissions</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1 font-mono">
                  {selectedFileForAcl.destination_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFileForAcl(null)}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <AclPermissionSelector
              target="file"
              preset={selectedFileForAcl.permission_preset}
              sddl={selectedFileForAcl.permission_sddl}
              label={`Security Permissions for ${selectedFileForAcl.destination_name}`}
              collapsible={false}
              onChange={(preset, sddl) => {
                updateFile(selectedFileForAcl.id, {
                  permission_preset: preset,
                  permission_sddl: sddl,
                });
                setSelectedFileForAcl((prev) =>
                  prev ? { ...prev, permission_preset: preset, permission_sddl: sddl } : null
                );
              }}
            />

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setSelectedFileForAcl(null)}
                className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white rounded-lg text-sm font-medium transition shadow-sm"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
