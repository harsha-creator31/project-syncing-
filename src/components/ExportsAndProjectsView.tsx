import React, { useState } from 'react';
import {
  Check,
  Download,
  FolderPlus,
  LogOut,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ExportJobRecord,
  NavTab,
  ProjectRecord,
  StudioUser,
  UserSettings,
} from '../types/studio.ts';
import { exportStreamUrl, formatBytes, formatDurationShort } from '../utils/format.ts';

interface ProjectsViewProps {
  projects: ProjectRecord[];
  activeProjectId: number | null;
  onSelectProject: (id: number) => void;
  onNavigate: (tab: NavTab) => void;
  onCreateProject: (payload: {
    name: string;
    description: string;
    aspectRatio: string;
    resolution: string;
    fps: number;
  }) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  activeProjectId,
  onSelectProject,
  onNavigate,
  onCreateProject,
  onDeleteProject,
}) => {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [fps, setFps] = useState(30);
  const [creating, setCreating] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await onCreateProject({ name, description: desc, aspectRatio, resolution, fps });
      setName('');
      setDesc('');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#F1F5F9]">Projects</h1>
        <p className="text-xs text-[#94A3B8] mt-1">
          Each project unifies your media assets, editing timelines, multicam syncs, script continuity documents, and render exports.
        </p>
      </div>

      <form
        onSubmit={handleCreate}
        className="p-5 rounded-xl bg-[#11141B] border border-[#232836] grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-4">
          <label className="block text-xs text-[#94A3B8] mb-1">Project Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Season 1 Finale / Podcast Ep 12"
            required
            className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0] focus:outline-none focus:border-amber-500"
          />
        </div>
        <div className="md:col-span-3">
          <label className="block text-xs text-[#94A3B8] mb-1">Description</label>
          <input
            type="text"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Optional production notes"
            className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0] focus:outline-none focus:border-amber-500"
          />
        </div>
        <div className="md:col-span-1">
          <label className="block text-xs text-[#94A3B8] mb-1">Ratio</label>
          <select
            value={aspectRatio}
            onChange={(e) => setAspectRatio(e.target.value as '16:9' | '9:16' | '1:1')}
            className="w-full px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
          </select>
        </div>
        <div className="md:col-span-1">
          <label className="block text-xs text-[#94A3B8] mb-1">Res</label>
          <select
            value={resolution}
            onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '4k')}
            className="w-full px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
          >
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
            <option value="4k">4K</option>
          </select>
        </div>
        <div className="md:col-span-1">
          <label className="block text-xs text-[#94A3B8] mb-1">FPS</label>
          <select
            value={fps}
            onChange={(e) => setFps(Number(e.target.value))}
            className="w-full px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
          >
            <option value={24}>24</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={creating}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
          >
            <FolderPlus className="w-4 h-4" />
            Create
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {projects.map((p) => {
          const isCurrent = p.id === activeProjectId;
          return (
            <div
              key={p.id}
              className={`p-5 rounded-xl bg-[#11141B] border flex flex-col justify-between gap-4 ${
                isCurrent ? 'border-amber-500/60' : 'border-[#232836]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-base font-semibold text-[#F1F5F9]">{p.name}</h3>
                  <button
                    onClick={() => void onDeleteProject(p.id)}
                    className="p-1.5 rounded text-[#64748B] hover:text-red-400 cursor-pointer"
                    title="Delete project"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                {p.description && <p className="text-xs text-[#94A3B8] mt-1">{p.description}</p>}
                <p className="text-xs font-mono text-[#64748B] mt-2 tabular-nums">
                  {p.resolution} · {p.aspectRatio} · {p.fps} fps
                </p>
              </div>
              <div className="flex flex-wrap gap-2 pt-3 border-t border-[#1E2330]">
                <button
                  onClick={() => {
                    onSelectProject(p.id);
                    onNavigate('video-studio');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#191E29] hover:bg-[#232A3B] text-xs font-medium text-[#E6EAF0] cursor-pointer"
                >
                  Video Studio
                </button>
                <button
                  onClick={() => {
                    onSelectProject(p.id);
                    onNavigate('script-intel');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#191E29] hover:bg-[#232A3B] text-xs font-medium text-[#E6EAF0] cursor-pointer"
                >
                  Script Intel
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface ExportsViewProps {
  project: ProjectRecord | null;
  token: string;
  exportsList: ExportJobRecord[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshExports: () => Promise<void>;
  onDownloadExport: (jobId: number, format?: 'mp4' | 'webm') => void;
}

export const ExportsView: React.FC<ExportsViewProps> = ({
  project,
  token,
  exportsList,
  authFetch,
  onRefreshExports,
  onDownloadExport,
}) => {
  const [title, setTitle] = useState(project ? `${project.name} Master` : 'Studio Render');
  const [format, setFormat] = useState<'mp4' | 'webm'>('mp4');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k' | 'custom'>('1080p');
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1' | 'custom'>(
    (project?.aspectRatio as '16:9' | '9:16' | '1:1') || '16:9',
  );
  const [customWidth, setCustomWidth] = useState(1920);
  const [customHeight, setCustomHeight] = useState(1080);
  const [fps, setFps] = useState(project?.fps || 30);
  const [audioCodec, setAudioCodec] = useState<'aac' | 'mp3'>('aac');
  const [quality, setQuality] = useState<'draft' | 'standard' | 'high'>('standard');
  const [starting, setStarting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [previewJobId, setPreviewJobId] = useState<number | null>(null);

  React.useEffect(() => {
    if (project) {
      setTitle(`${project.name} Master`);
      setAspectRatio((project.aspectRatio as '16:9' | '9:16' | '1:1') || '16:9');
      setFps(project.fps || 30);
    }
  }, [project?.id, project?.name, project?.aspectRatio, project?.fps]);

  const handleStartExport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project) return;
    setStarting(true);
    setExportError('');
    try {
      const res = await authFetch(`/api/projects/${project.id}/exports`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          format,
          resolution,
          aspectRatio,
          customWidth,
          customHeight,
          fps,
          audioCodec,
          quality,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || 'Failed to start render export');
      }
      await onRefreshExports();
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Failed to start export');
    } finally {
      setStarting(false);
    }
  };

  const handleCancel = async (jobId: number) => {
    await authFetch(`/api/exports/${jobId}/cancel`, { method: 'POST' });
    await onRefreshExports();
  };

  const handleRetry = async (jobId: number) => {
    await authFetch(`/api/exports/${jobId}/retry`, { method: 'POST' });
    await onRefreshExports();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#F1F5F9]">Rendering & Export History</h1>
        <p className="text-xs text-[#94A3B8] mt-1">
          Render your actual editing timeline with FFmpeg, run Quality Assurance checks, and download verified MP4 or WebM files.
        </p>
      </div>

      {project && (
        <form
          onSubmit={handleStartExport}
          className="p-5 rounded-xl bg-[#11141B] border border-[#232836] space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="lg:col-span-2">
              <label className="block text-xs text-[#94A3B8] mb-1">Export Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Resolution</label>
              <select
                value={resolution}
                onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '4k' | 'custom')}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
              >
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
                <option value="4k">4K UHD</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Aspect Ratio</label>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as '16:9' | '9:16' | '1:1' | 'custom')}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
              >
                <option value="16:9">16:9 Landscape</option>
                <option value="9:16">9:16 Vertical</option>
                <option value="1:1">1:1 Square</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Format / FPS</label>
              <div className="flex gap-1.5">
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as 'mp4' | 'webm')}
                  className="flex-1 px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="mp4">MP4</option>
                  <option value="webm">WebM</option>
                </select>
                <select
                  value={fps}
                  onChange={(e) => setFps(Number(e.target.value))}
                  className="flex-1 px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value={24}>24</option>
                  <option value={30}>30</option>
                  <option value={60}>60</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Audio / Quality</label>
              <div className="flex gap-1.5">
                <select
                  value={audioCodec}
                  onChange={(e) => setAudioCodec(e.target.value as 'aac' | 'mp3')}
                  className="flex-1 px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="aac">AAC</option>
                  <option value="mp3">MP3</option>
                </select>
                <select
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as 'draft' | 'standard' | 'high')}
                  className="flex-1 px-2 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="draft">Draft</option>
                  <option value="standard">Standard</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>
          </div>

          {resolution === 'custom' && (
            <div className="flex items-center gap-3 text-xs">
              <span className="text-[#94A3B8]">Custom Dimensions:</span>
              <input
                type="number"
                value={customWidth}
                onChange={(e) => setCustomWidth(Number(e.target.value))}
                className="w-24 px-2.5 py-1.5 rounded bg-[#0B0D11] border border-[#232836] text-[#E6EAF0] font-mono"
              />
              <span>×</span>
              <input
                type="number"
                value={customHeight}
                onChange={(e) => setCustomHeight(Number(e.target.value))}
                className="w-24 px-2.5 py-1.5 rounded bg-[#0B0D11] border border-[#232836] text-[#E6EAF0] font-mono"
              />
            </div>
          )}

          {exportError && (
            <div className="px-3.5 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              {exportError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={starting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              {starting ? 'Starting FFmpeg Render...' : 'Start Render Export'}
            </button>
          </div>
        </form>
      )}

      {/* Export Jobs History */}
      <div className="rounded-xl bg-[#11141B] border border-[#232836] divide-y divide-[#1E2330]">
        {exportsList.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#94A3B8]">
            No export renders started yet. Configure your output settings above and start a render.
          </div>
        ) : (
          exportsList.map((job) => (
            <div key={job.id} className="p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex items-center gap-3">
                  <p className="text-sm font-semibold text-[#F1F5F9] truncate">{job.title}</p>
                  <span
                    className={`text-xs font-mono uppercase ${
                      job.status === 'completed'
                        ? 'text-emerald-400'
                        : job.status === 'failed'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {job.status}
                  </span>
                </div>
                <p className="text-xs font-mono text-[#64748B] tabular-nums">
                  {job.format.toUpperCase()} · {job.width}×{job.height} ({job.aspectRatio}) · {job.fps} fps · {job.audioCodec.toUpperCase()} · {job.quality}
                  {job.status === 'completed' ? ` · ${formatDurationShort(job.durationSec)} · ${formatBytes(job.outputSizeBytes)}` : ''}
                </p>

                {(job.status === 'rendering' || job.status === 'queued') && (
                  <div className="flex items-center gap-3 max-w-md pt-1">
                    <div className="flex-1 h-1.5 bg-[#1D2230] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all"
                        style={{ width: `${job.progress}%` }}
                      />
                    </div>
                    <span className="text-xs font-mono text-amber-400 tabular-nums">{job.progress}%</span>
                  </div>
                )}

                {job.status === 'failed' && job.errorMessage && (
                  <p className="text-xs text-red-400">{job.errorMessage}</p>
                )}

                {job.status === 'completed' && job.qaReportJson?.blackFrameCheck && (
                  <p className="text-[11px] text-[#94A3B8]">
                    QA Verification: {job.qaReportJson.blackFrameCheck} · Audio: {job.qaReportJson.audioPeakCheck}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {(job.status === 'rendering' || job.status === 'queued') && (
                  <button
                    onClick={() => void handleCancel(job.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#191E29] hover:bg-red-500/20 text-xs text-red-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancel
                  </button>
                )}
                {(job.status === 'failed' || job.status === 'cancelled') && (
                  <button
                    onClick={() => void handleRetry(job.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#191E29] hover:bg-[#232A3B] text-xs text-amber-300 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                )}
                {job.status === 'completed' && (
                  <>
                    <button
                      onClick={() => setPreviewJobId((cur) => (cur === job.id ? null : job.id))}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] text-xs font-medium text-[#E6EAF0] cursor-pointer"
                    >
                      {previewJobId === job.id ? 'Hide Preview' : 'Preview'}
                    </button>
                    <button
                      onClick={() => onDownloadExport(job.id, job.format)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download {job.format.toUpperCase()}
                    </button>
                  </>
                )}
              </div>
              {job.status === 'completed' && previewJobId === job.id && token && (
                <div className="w-full pt-3">
                  <video
                    src={exportStreamUrl(job.id, token)}
                    controls
                    playsInline
                    className="w-full max-w-2xl rounded-xl bg-black max-h-[360px]"
                  />
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

interface SettingsViewProps {
  user: StudioUser;
  onSaveSettings: (settings: UserSettings, displayName: string) => Promise<void>;
  onSignOut: () => void;
  onDeleteAccount: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  onSaveSettings,
  onSignOut,
  onDeleteAccount,
}) => {
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [settings, setSettings] = useState<UserSettings>(user.settingsJson);
  const [savedToast, setSavedToast] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveSettings(settings, displayName);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2500);
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#F1F5F9]">Account & Studio Preferences</h1>
        <p className="text-xs text-[#94A3B8] mt-1">
          Manage your profile, default timeline export settings, autosave, and configurable AI model preferences.
        </p>
      </div>

      <div className="p-5 rounded-xl bg-[#11141B] border border-[#232836] flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <img
            src={user.photoUrl || '/src/assets/images/avatar_studio_user_1797582245029.jpg'}
            alt={user.displayName || user.email}
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-full object-cover border border-[#2B3345]"
          />
          <div>
            <p className="text-sm font-semibold text-[#F1F5F9]">{user.displayName || 'Studio Creator'}</p>
            <p className="text-xs text-[#94A3B8]">{user.email}</p>
          </div>
        </div>
        <button
          onClick={onSignOut}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-5 rounded-xl bg-[#11141B] border border-[#232836] space-y-4"
      >
        <div>
          <label className="block text-xs text-[#94A3B8] mb-1">Display Name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">Default Resolution</label>
            <select
              value={settings.defaultResolution}
              onChange={(e) =>
                setSettings({ ...settings, defaultResolution: e.target.value as '720p' | '1080p' | '4k' })
              }
              className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
            >
              <option value="720p">720p</option>
              <option value="1080p">1080p</option>
              <option value="4k">4K</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">Default Aspect Ratio</label>
            <select
              value={settings.defaultAspectRatio}
              onChange={(e) =>
                setSettings({ ...settings, defaultAspectRatio: e.target.value as '16:9' | '9:16' | '1:1' })
              }
              className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
            >
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">Default Frame Rate</label>
            <select
              value={settings.defaultFps}
              onChange={(e) => setSettings({ ...settings, defaultFps: Number(e.target.value) })}
              className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
            >
              <option value={24}>24 fps</option>
              <option value={30}>30 fps</option>
              <option value={60}>60 fps</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs text-[#94A3B8] mb-1">Configurable AI Provider Model</label>
          <select
            value={settings.llmProvider}
            onChange={(e) => setSettings({ ...settings, llmProvider: e.target.value })}
            className="w-full px-2.5 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
          >
            <option value="gemini-4-hydrogen">Gemini Flash (Balanced Speed & Multimodal)</option>
            <option value="gemini-3.5-flash-lite">Gemini Flash Lite (Ultra-Low Latency)</option>
          </select>
        </div>

        <label className="flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
          <input
            type="checkbox"
            checked={settings.autosaveEnabled}
            onChange={(e) => setSettings({ ...settings, autosaveEnabled: e.target.checked })}
            className="accent-amber-500"
          />
          Enable automatic timeline cloud autosave
        </label>

        <div className="flex items-center gap-3 pt-2">
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
          >
            Save Preferences
          </button>
          {savedToast && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
              <Check className="w-3.5 h-3.5" />
              Preferences saved
            </span>
          )}
        </div>
      </form>

      <section className="p-5 rounded-xl bg-[#11141B] border border-red-500/30 space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Privacy & Data Deletion</h2>
          <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">
            This app stores your Google sign-in email, display name, profile photo URL, and the projects, uploaded clips, scripts, exports, and AI editing chats you create here. Deleting your app data permanently removes all of those records and files from the app database and signs you out.
          </p>
          <p className="text-[11px] text-[#64748B] mt-1.5 leading-relaxed">
            To also remove app access from your Google Account itself, visit your Google Account security settings under Third-party apps &amp; services.
          </p>
        </div>

        {deleteError && (
          <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
            {deleteError}
          </p>
        )}

        {!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs font-medium text-red-300 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete All My App Data &amp; Sign Out
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-red-300 mr-1">Permanently delete everything in this app?</span>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              disabled={deleting}
              className="px-3 py-1.5 rounded-lg bg-[#191E29] text-xs text-[#CBD5E1] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={async () => {
                setDeleteError('');
                setDeleting(true);
                try {
                  await onDeleteAccount();
                } catch (err) {
                  setDeleteError(err instanceof Error ? err.message : 'Failed to delete data');
                  setDeleting(false);
                }
              }}
              className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
            >
              {deleting ? 'Deleting...' : 'Confirm Permanent Delete'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
