import React from 'react';
import { Files } from 'lucide-react';
import { 
  MsiPackageManifestIcon, 
  WindowsShortcutIcon, 
  WindowsRegistryIcon, 
  WindowsServiceIcon 
} from './icons/CustomIcons';

export type TabId = 'package' | 'files' | 'shortcuts' | 'registry' | 'services';

interface TabsProps {
  activeTab: TabId;
  onChangeTab: (tab: TabId) => void;
  counts: {
    files: number;
    shortcuts: number;
    registry: number;
    services: number;
  };
  isPerUser?: boolean;
}

export const Tabs: React.FC<TabsProps> = ({ activeTab, onChangeTab, counts, isPerUser }) => {
  const tabItems: { id: TabId; label: string; icon: React.ReactNode; count?: number }[] = [
    {
      id: 'package',
      label: 'Package Info',
      icon: <MsiPackageManifestIcon className="w-4 h-4" />,
    },
    {
      id: 'files',
      label: 'Files & Payload',
      icon: <Files className="w-4 h-4" />,
      count: counts.files,
    },
    {
      id: 'shortcuts',
      label: 'Shortcuts',
      icon: <WindowsShortcutIcon className="w-4 h-4" />,
      count: counts.shortcuts,
    },
    {
      id: 'registry',
      label: 'Registry',
      icon: <WindowsRegistryIcon className="w-4 h-4" />,
      count: counts.registry,
    },
    {
      id: 'services',
      label: 'Services',
      icon: <WindowsServiceIcon className="w-4 h-4" />,
      count: counts.services,
    },
  ];

  return (
    <nav
      className="flex space-x-1 border-b border-slate-800 bg-slate-900/50 px-6 pt-2"
      role="tablist"
      aria-label="MSI Package Configuration Sections"
    >
      {tabItems.map((tab) => {
        const isMachineRequired = tab.id === 'services' && isPerUser;
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onChangeTab(tab.id)}
            title={isMachineRequired ? 'Windows Services require Per-Machine install scope (click to configure)' : undefined}
            className={`flex items-center space-x-2 px-4 py-2.5 text-sm font-medium border-b-2 transition relative ${
              isActive
                ? 'border-brand-500 text-brand-400 bg-slate-800/40'
                : isMachineRequired
                ? 'border-transparent text-slate-500 hover:text-slate-300 hover:border-slate-700'
                : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            <span className={isActive ? 'text-brand-400' : 'text-slate-500'}>
              {tab.icon}
            </span>
            <span>{tab.label}</span>
            {isMachineRequired && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20">
                Per-Machine
              </span>
            )}
            {typeof tab.count === 'number' && tab.count > 0 && (
              <span
                className={`ml-1.5 px-2 py-0.5 text-xs font-semibold rounded-full ${
                  isActive
                    ? 'bg-brand-500/20 text-brand-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
};
