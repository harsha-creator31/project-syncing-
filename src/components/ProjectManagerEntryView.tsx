import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Film,
  FolderOpen,
  FolderPlus,
  Pencil,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type { NavTab, ProjectRecord } from '../types/studio.ts';
import { mediaThumbUrl } from '../utils/format.ts';

interface ProjectManagerEntryViewProps {
  projects: ProjectRecord[];
  activeProjectId: number | null;
  token: string;
  dbConnected: boolean;
  onSelectProject: (id: number) => void;
  onOpenProject: (id: number, targetTab: NavTab) => void;
  onCreateProject: (payload: {
    name: string;
    description: string;
    aspectRatio: string;
    resolution: string;
    fps: number;
  }) => Promise<void>;
  onRenameProject: (id: number, name: string) => Promise<void>;
  onDuplicateProject: (id: number) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
  onLoadStarterKitForProject: (id: number) => Promise<void>;
}

function formatSavedTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return 'Saved';
  }
}

export const ProjectManagerEntryView: React.FC<ProjectManagerEntryViewProps> = ({
  projects,
  activeProjectId,
  token,
  dbConnected,
  onSelectProject,
  onOpenProject,
  onCreateProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onLoadStarterKitForProject,
}) => {
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'video' | 'script'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<'recent' | 'name'>('recent');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newRatio, setNewRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [newRes, setNewRes] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [newFps, setNewFps] = useState(30);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const selectedProject =
    projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (libraryFilter === 'video' && (p.mediaCount ?? 0) === 0 && p.workspaceType === 'script') {
        return false;
      }
      if (libraryFilter === 'script' && (p.scriptCount ?? 0) === 0 && p.workspaceType !== 'script') {
        return false;
      }
      if (q && !p.name.toLowerCase().includes(q) && !(p.description || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    return sortMode === 'name'
      ? [...list].sort((a, b) => a.name.localeCompare(b.name))
      : [...list].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
  }, [projects, libraryFilter, searchQuery, sortMode]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreateError('');
    setCreating(true);
    try {
      await onCreateProject({
        name: newName.trim(),
        description: newDesc.trim(),
        aspectRatio: newRatio,
        resolution: newRes,
        fps: newFps,
      });
      setNewName('');
      setNewDesc('');
      setShowCreateModal(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create project');
    } finally {
      setCreating(false);
    }
  };

  const commitRename = async (id: number) => {
    if (!renameText.trim()) {
      setRenamingId(null);
      return;
    }
    setBusyId(id);
    try {
      await onRenameProject(id, renameText.trim());
    } finally {
      setBusyId(null);
      setRenamingId(null);
    }
  };

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#141519] text-[#E6E8EE] rounded-2xl border border-[#2A2D35] overflow-hidden flex flex-col">
      {/* DaVinci-style Project Manager Header */}
      <header className="px-4 sm:px-6 py-3.5 bg-[#1B1D22] border-b border-[#2A2D35] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#252830] border border-[#343842] flex items-center justify-center shrink-0">
            <Film className="w-4 h-4 text-amber-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-semibold text-[#F4F6FA] tracking-tight truncate">
              Project Manager
            </h1>
            <p className="text-[11px] text-[#8E95A4] flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  dbConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>
                PostgreSQL Project Library · {projects.length} saved project{projects.length === 1 ? '' : 's'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#7B8291] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search projects..."
              className="pl-8 pr-3 py-1.5 rounded-md bg-[#121317] border border-[#2C3039] text-xs text-[#F1F5F9] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500 w-40 sm:w-52"
            />
          </div>
          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as 'recent' | 'name')}
            className="px-2.5 py-1.5 rounded-md bg-[#121317] border border-[#2C3039] text-xs text-[#D1D5DB]"
          >
            <option value="recent">Sort: Recent</option>
            <option value="name">Sort: Name</option>
          </select>
          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0F1013] text-xs font-semibold cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            New Project
          </button>
        </div>
      </header>

      {/* Main Split: Left Library Database Tree | Right Project Tiles */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-[460px]">
        {/* Left: Project Libraries */}
        <aside className="lg:col-span-3 xl:col-span-2 bg-[#181A1F] border-b lg:border-b-0 lg:border-r border-[#2A2D35] p-3 space-y-4">
          <div className="space-y-1">
            <p className="px-2 text-[10px] uppercase tracking-wider font-semibold text-[#7B8291]">
              Project Database
            </p>
            <div className="px-2.5 py-2 rounded-lg bg-[#22252C] border border-[#323640] flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#F4F6FA] truncate">Cloud SQL DB</p>
                <p className="text-[10px] text-[#8E95A4] truncate">Auto-Save Enabled</p>
              </div>
            </div>
          </div>

          <div className="space-y-0.5">
            <p className="px-2 mb-1 text-[10px] uppercase tracking-wider font-semibold text-[#7B8291]">
              Folders
            </p>
            {(
              [
                ['all', 'All Projects', projects.length],
                ['video', 'With Media Clips', projects.filter((p) => (p.mediaCount ?? 0) > 0).length],
                ['script', 'With Scripts', projects.filter((p) => (p.scriptCount ?? 0) > 0).length],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                onClick={() => setLibraryFilter(key)}
                className={`w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between cursor-pointer transition-colors ${
                  libraryFilter === key
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'text-[#A1A8B6] hover:bg-[#22252C] hover:text-[#F4F6FA]'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
                <span className="font-mono text-[10px] opacity-75">{count}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Right: DaVinci-style Project Tile Grid */}
        <div className="lg:col-span-9 xl:col-span-10 p-4 sm:p-6 bg-[#141519] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {/* Quick New Project Tile */}
            <button
              onClick={() => setShowCreateModal(true)}
              className="group min-h-[195px] rounded-xl border border-dashed border-[#343842] hover:border-amber-500/70 bg-[#1A1C21] hover:bg-[#1E2128] flex flex-col items-center justify-center gap-2.5 p-5 transition-colors cursor-pointer"
            >
              <div className="w-11 h-11 rounded-full bg-[#252830] group-hover:bg-amber-500/20 flex items-center justify-center transition-colors">
                <FolderPlus className="w-5 h-5 text-[#9AA2B1] group-hover:text-amber-400" />
              </div>
              <span className="text-xs font-medium text-[#D1D5DB] group-hover:text-[#F4F6FA]">
                Create New Project
              </span>
              <span className="text-[11px] text-[#7B8291]">Saved directly to PostgreSQL</span>
            </button>

            {filteredProjects.map((proj) => {
              const isSelected = selectedProject?.id === proj.id;
              const isRenaming = renamingId === proj.id;
              const isConfirmDelete = confirmDeleteId === proj.id;

              return (
                <div
                  key={proj.id}
                  onClick={() => onSelectProject(proj.id)}
                  onDoubleClick={() => onOpenProject(proj.id, 'ai-editor')}
                  className={`rounded-xl bg-[#1C1E24] border overflow-hidden flex flex-col transition-all cursor-pointer ${
                    isSelected
                      ? 'border-amber-500 ring-1 ring-amber-500/40'
                      : 'border-[#2B2F39] hover:border-[#424756]'
                  }`}
                >
                  {/* Visual Timeline Preview Frame */}
                  <div className="aspect-video bg-[#111216] relative overflow-hidden flex items-center justify-center">
                    {proj.thumbnailAssetId && token ? (
                      <img
                        src={mediaThumbUrl(proj.thumbnailAssetId, token)}
                        alt={proj.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-2 text-[#5B6270]">
                        <div className="w-14 h-9 rounded border border-dashed border-[#343842] flex items-center justify-center text-[10px] font-mono">
                          {proj.aspectRatio}
                        </div>
                        <span className="text-[10px] font-mono">{proj.resolution} · {proj.fps} fps</span>
                      </div>
                    )}

                    {/* Quick Open Hover/Touch Overlay Buttons */}
                    <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/80 via-black/40 to-transparent flex items-center justify-between gap-1.5">
                      <span className="text-[10px] font-mono text-[#E6E8EE] tabular-nums">
                        {proj.mediaCount ?? 0} clips · {proj.scriptCount ?? 0} scripts
                      </span>
                      <span className="text-[10px] font-mono text-amber-300 tabular-nums">
                        {proj.exportCount ?? 0} exports
                      </span>
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="p-3 space-y-2.5 flex-1 flex flex-col justify-between">
                    <div>
                      {isRenaming ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <input
                            autoFocus
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename(proj.id);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            className="flex-1 min-w-0 px-2 py-1 rounded bg-[#121317] border border-amber-500 text-xs text-[#F4F6FA]"
                          />
                          <button
                            onClick={() => void commitRename(proj.id)}
                            className="p-1 text-emerald-400 hover:bg-[#252830] rounded cursor-pointer"
                            aria-label="Save name"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => setRenamingId(null)}
                            className="p-1 text-[#9AA2B1] hover:bg-[#252830] rounded cursor-pointer"
                            aria-label="Cancel rename"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm font-medium text-[#F4F6FA] truncate">{proj.name}</p>
                      )}
                      <p className="text-[11px] text-[#8E95A4] font-mono mt-0.5 tabular-nums">
                        {proj.resolution} · {proj.fps} fps · {formatSavedTime(proj.updatedAt)}
                      </p>
                    </div>

                    {isConfirmDelete ? (
                      <div
                        className="flex items-center justify-between gap-2 pt-2 border-t border-[#2A2D35]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-[11px] text-red-300">Delete project?</span>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 rounded bg-[#252830] text-[11px] text-[#D1D5DB] cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={async () => {
                              setBusyId(proj.id);
                              try {
                                await onDeleteProject(proj.id);
                              } finally {
                                setBusyId(null);
                                setConfirmDeleteId(null);
                              }
                            }}
                            disabled={busyId === proj.id}
                            className="px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-[11px] text-white font-medium cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="flex items-center justify-between gap-1.5 pt-2 border-t border-[#2A2D35]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          onClick={() => onOpenProject(proj.id, 'ai-editor')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-[11px] font-medium cursor-pointer"
                        >
                          <Wand2 className="w-3 h-3" />
                          Auto AI
                        </button>
                        <button
                          onClick={() => onOpenProject(proj.id, 'video-studio')}
                          className="px-2.5 py-1.5 rounded bg-[#252830] hover:bg-[#313540] text-[#E6E8EE] text-[11px] font-medium cursor-pointer"
                        >
                          Open
                        </button>
                        <div className="flex items-center gap-0.5 ml-auto">
                          <button
                            onClick={() => {
                              setRenamingId(proj.id);
                              setRenameText(proj.name);
                            }}
                            className="p-1.5 rounded text-[#8E95A4] hover:text-[#F4F6FA] hover:bg-[#252830] cursor-pointer"
                            title="Rename project"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            onClick={async () => {
                              setBusyId(proj.id);
                              try {
                                await onDuplicateProject(proj.id);
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            disabled={busyId === proj.id}
                            className="p-1.5 rounded text-[#8E95A4] hover:text-[#F4F6FA] hover:bg-[#252830] cursor-pointer"
                            title="Duplicate project"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(proj.id)}
                            className="p-1.5 rounded text-[#8E95A4] hover:text-red-400 hover:bg-[#252830] cursor-pointer"
                            title="Delete project"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* DaVinci-style Bottom Action Footer */}
      <footer className="px-4 sm:px-6 py-3 bg-[#1B1D22] border-t border-[#2A2D35] flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[#8E95A4] truncate">
          {selectedProject ? (
            <>
              Selected: <span className="text-[#F4F6FA] font-medium">{selectedProject.name}</span>{' '}
              <span className="font-mono text-[11px]">
                ({selectedProject.resolution} · {selectedProject.aspectRatio} · {selectedProject.fps} fps)
              </span>
            </>
          ) : (
            'Create or select a project to start editing'
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedProject && (
            <>
              <button
                onClick={() => void onLoadStarterKitForProject(selectedProject.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#252830] hover:bg-[#313540] border border-[#363B47] text-xs text-[#D1D5DB] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Load Sample Kit
              </button>
              <button
                onClick={() => onOpenProject(selectedProject.id, 'ai-editor')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#252830] hover:bg-[#313540] border border-amber-500/40 text-xs font-medium text-amber-300 cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5" />
                Open AI Auto-Producer
              </button>
              <button
                onClick={() => onOpenProject(selectedProject.id, 'video-studio')}
                className="px-4 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0F1013] text-xs font-semibold cursor-pointer"
              >
                Open Studio
              </button>
            </>
          )}
        </div>
      </footer>

      {/* Create Project Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreateSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#1C1E24] border border-[#323640] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#F4F6FA]">Create New Project</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-[#8E95A4] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createError && (
              <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                {createError}
              </p>
            )}

            <div>
              <label className="block text-xs text-[#9AA2B1] mb-1">Project Name</label>
              <input
                type="text"
                autoFocus
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Documentary Cut v1 / Podcast Ep 04"
                className="w-full px-3 py-2 rounded-lg bg-[#121317] border border-[#2C3039] text-sm text-[#F4F6FA] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs text-[#9AA2B1] mb-1">Notes / Prompt Goal (optional)</label>
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="e.g. Multicam podcast with subtitles"
                className="w-full px-3 py-2 rounded-lg bg-[#121317] border border-[#2C3039] text-sm text-[#F4F6FA] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs text-[#9AA2B1] mb-1">Aspect</label>
                <select
                  value={newRatio}
                  onChange={(e) => setNewRatio(e.target.value as '16:9' | '9:16' | '1:1')}
                  className="w-full px-2 py-2 rounded-lg bg-[#121317] border border-[#2C3039] text-xs text-[#F4F6FA]"
                >
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                  <option value="1:1">1:1</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#9AA2B1] mb-1">Resolution</label>
                <select
                  value={newRes}
                  onChange={(e) => setNewRes(e.target.value as '720p' | '1080p' | '4k')}
                  className="w-full px-2 py-2 rounded-lg bg-[#121317] border border-[#2C3039] text-xs text-[#F4F6FA]"
                >
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                  <option value="4k">4K</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#9AA2B1] mb-1">Frame Rate</label>
                <select
                  value={newFps}
                  onChange={(e) => setNewFps(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-lg bg-[#121317] border border-[#2C3039] text-xs text-[#F4F6FA]"
                >
                  <option value={24}>24 fps</option>
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-lg bg-[#252830] text-xs text-[#D1D5DB] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0F1013] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {creating ? 'Creating...' : 'Create Project'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
