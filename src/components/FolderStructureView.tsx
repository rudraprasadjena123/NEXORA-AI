import { useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen } from 'lucide-react';
import { FOLDER_TREE, type FileNode } from '../data/folderAndRoadmapData';

interface TreeItemProps {
  node: FileNode;
  depth: number;
  selectedPath: string;
  onSelect: (node: FileNode) => void;
  expanded: Record<string, boolean>;
  onToggle: (path: string) => void;
}

function TreeItem({ node, depth, selectedPath, onSelect, expanded, onToggle }: TreeItemProps) {
  const isOpen = !!expanded[node.path];
  const isSelected = selectedPath === node.path;
  const hasChildren = !!node.children?.length;

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          onSelect(node);
          if (hasChildren) onToggle(node.path);
        }}
        style={{ paddingLeft: `${12 + depth * 16}px` }}
        className={`w-full flex items-center gap-2 pr-3 py-2 text-left text-xs transition-colors cursor-pointer ${
          isSelected
            ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-medium'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
        }`}
      >
        {hasChildren ? (
          isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-400" />
          )
        ) : (
          <span className="w-3.5 shrink-0" />
        )}
        {node.type === 'dir' ? (
          isOpen ? (
            <FolderOpen className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          ) : (
            <Folder className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          )
        ) : (
          <FileCode2 className="w-4 h-4 shrink-0 text-slate-400" />
        )}
        <span className="font-mono truncate">{node.name}</span>
      </button>

      {hasChildren && isOpen && (
        <div>
          {node.children!.map((child) => (
            <TreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
              expanded={expanded}
              onToggle={onToggle}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function FolderStructureView() {
  const [selected, setSelected] = useState<FileNode>(FOLDER_TREE[0]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    'nexora-backend/': true,
    'nexora-backend/src/main/java/ai/nexora/': true,
    'nexora-backend/src/main/java/ai/nexora/ai/': true,
    'nexora-frontend/': true,
  });

  const handleToggle = (path: string) => {
    setExpanded((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1.5">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 1 Deliverable · Repository Blueprint
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Mono-Repo Folder Structure
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Clean separation between the Spring Boot 3 layered backend, React TypeScript frontend, Flyway migrations, automated tests, and deployment config.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 py-2 overflow-hidden">
          <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
            nexora-ai/
          </div>
          <div className="py-1">
            {FOLDER_TREE.map((node) => (
              <TreeItem
                key={node.path}
                node={node}
                depth={0}
                selectedPath={selected.path}
                onSelect={setSelected}
                expanded={expanded}
                onToggle={handleToggle}
              />
            ))}
          </div>
        </div>

        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-3">
            <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
              Selected {selected.type === 'dir' ? 'Directory' : 'File'}
            </div>
            <div className="font-mono text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-50 break-all">
              {selected.path}
            </div>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {selected.description}
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Backend Architectural Rules
            </h2>
            <ul className="space-y-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <li>Controllers stay thin: validation, service invocation, and DTO response mapping only.</li>
              <li>JPA entities never leave the service/mapper boundary; APIs return Java record DTOs.</li>
              <li>All provider SDK/HTTP code lives exclusively inside <span className="font-mono text-slate-800 dark:text-slate-200">ai/provider/</span> behind the <span className="font-mono text-slate-800 dark:text-slate-200">AIProvider</span> interface.</li>
              <li>Database schema changes are strictly versioned via Flyway migrations—never <span className="font-mono text-slate-800 dark:text-slate-200">ddl-auto=update</span> in production.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
