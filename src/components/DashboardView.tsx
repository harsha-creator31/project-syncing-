import React from 'react';
import {
  Clapperboard,
  Download,
  FileSearch,
  Film,
  FolderPlus,
  Layers,
  Play,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  AiTaskRecord,
  ExportJobRecord,
  MediaAsset,
  NavTab,
  ProjectRecord,
  ScriptContradiction,
  ScriptDocument,
} from '../types/studio.ts';
import { formatBytes, formatDurationShort } from '../utils/format.ts';

interface DashboardViewProps {
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  assets: MediaAsset[];
  exportsList: ExportJobRecord[];
  scriptDocs: ScriptDocument[];
  contradictions: ScriptContradiction[];
  aiTasks: AiTaskRecord[];
  starterLoading: boolean;
  onSelectProject: (id: number) => void;
  onCreateProject: () => void;
  onNavigate: (tab: NavTab) => void;
  onLoadStarterKit: () => void;
  onDownloadExport: (jobId: number, format?: 'mp4' | 'webm') => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  projects,
  activeProject,
  assets,
  exportsList,
  scriptDocs,
  contradictions,
  aiTasks,
  starterLoading,
  onSelectProject,
  onCreateProject,
  onNavigate,
  onLoadStarterKit,
  onDownloadExport,
}) => {
  const activeJobs = exportsList.filter((e) => e.status === 'rendering' || e.status === 'queued');
  const recentExports = exportsList.filter((e) => e.status === 'completed').slice(0, 4);

  return (
    <div className="space-y-8">
      {/* Studio Hero Workspace Banner */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch border border-[#232836] bg-[#11141B] rounded-xl overflow-hidden">
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-3">
            <p className="text-xs font-medium text-amber-400 tracking-wide">
              Unified Post-Production & Narrative Continuity
            </p>
            <h1 className="text-2xl sm:text-3xl font-semibold text-[#F1F5F9] tracking-tight text-balance">
              {activeProject
                ? `Active Production: ${activeProject.name}`
                : 'AI Creative Studio — Video Editing & Script Intelligence'}
            </h1>
            <p className="text-sm text-[#94A3B8] max-w-2xl leading-relaxed">
              Synchronize multi-camera footage by audio waveform, edit on a frame-accurate timeline with Gemini multi-agent assistance, render real MP4 exports via FFmpeg, and audit multi-episode scripts for continuity contradictions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={onCreateProject}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-4 h-4" />
              New Project
            </button>
            {activeProject && (
              <>
                <button
                  onClick={() => onNavigate('ai-editor')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Wand2 className="w-4 h-4" />
                  AI Auto-Producer (Upload + Prompt)
                </button>
                <button
                  onClick={() => onNavigate('video-studio')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#1A202C] hover:bg-[#232A3B] text-[#E6EAF0] border border-[#2B3345] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 text-amber-400" />
                  Continue Editing
                </button>
                <button
                  onClick={() => onNavigate('media-library')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#1A202C] hover:bg-[#232A3B] text-[#E6EAF0] border border-[#2B3345] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-[#94A3B8]" />
                  Upload Media
                </button>
                <button
                  onClick={onLoadStarterKit}
                  disabled={starterLoading}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] border border-[#262C3B] text-sm font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  {starterLoading ? 'Generating Sample Media...' : 'Load Sample Studio Kit'}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 relative min-h-[220px] bg-[#0D1016]">
          <img
            src="/src/assets/images/studio_suite_banner_1797582243997.jpg"
            alt="Post-production editing suite"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#11141B] via-[#11141B]/30 to-transparent lg:bg-gradient-to-r lg:from-[#11141B] lg:via-[#11141B]/20 lg:to-transparent" />
        </div>
      </section>

      {/* Studio Metrics Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-[#11141B] border border-[#232836]">
          <p className="text-xs text-[#94A3B8]">Media Inventory</p>
          <p className="mt-1.5 text-2xl font-semibold text-[#F1F5F9] tabular-nums">{assets.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {assets.filter((a) => a.mediaType === 'video').length} video · {assets.filter((a) => a.mediaType === 'audio').length} audio
          </p>
        </div>
        <div className="p-5 rounded-xl bg-[#11141B] border border-[#232836]">
          <p className="text-xs text-[#94A3B8]">Script Intelligence</p>
          <p className="mt-1.5 text-2xl font-semibold text-[#F1F5F9] tabular-nums">{scriptDocs.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {contradictions.length} continuity issues flagged
          </p>
        </div>
        <div className="p-5 rounded-xl bg-[#11141B] border border-[#232836]">
          <p className="text-xs text-[#94A3B8]">Render Jobs</p>
          <p className="mt-1.5 text-2xl font-semibold text-[#F1F5F9] tabular-nums">{exportsList.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {activeJobs.length} processing · {recentExports.length} ready
          </p>
        </div>
        <div className="p-5 rounded-xl bg-[#11141B] border border-[#232836]">
          <p className="text-xs text-[#94A3B8]">AI Agent Runs</p>
          <p className="mt-1.5 text-2xl font-semibold text-[#F1F5F9] tabular-nums">{aiTasks.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {aiTasks.filter((t) => t.status === 'completed').length} completed plans
          </p>
        </div>
      </section>

      {/* Two Workspaces Overview */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl bg-[#11141B] border border-[#232836] flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-amber-400 text-xs font-medium">
              <Clapperboard className="w-4 h-4" />
              <span>Workspace A · Multimedia Post-Production</span>
            </div>
            <h2 className="text-lg font-semibold text-[#F1F5F9]">Video Studio & Multicam Sync</h2>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Edit single-camera clips or align unlimited camera angles via waveform correlation, run speaker-driven camera switching, and export verified MP4 masters.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 pt-2 border-t border-[#1E2330]">
            <button
              onClick={() => onNavigate('video-studio')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232938] text-xs font-medium text-[#E6EAF0] transition-colors cursor-pointer"
            >
              <Film className="w-3.5 h-3.5 text-amber-400" />
              Open Video Studio
            </button>
            <button
              onClick={() => onNavigate('multicam')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232938] text-xs font-medium text-[#E6EAF0] transition-colors cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-amber-400" />
              Open Multicam Editor
            </button>
            <button
              onClick={() => onNavigate('ai-editor')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232938] text-xs font-medium text-[#E6EAF0] transition-colors cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5 text-amber-400" />
              AI Auto Editor
            </button>
          </div>
        </div>

        <div className="p-6 rounded-xl bg-[#11141B] border border-[#232836] flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-amber-400 text-xs font-medium">
              <FileSearch className="w-4 h-4" />
              <span>Workspace B · Narrative Continuity</span>
            </div>
            <h2 className="text-lg font-semibold text-[#F1F5F9]">Script Continuity Intelligence</h2>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Ingest TXT, PDF, DOCX, or JSON scripts, index scenes with vector embeddings, detect cross-episode contradictions, and query continuity evidence.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 pt-2 border-t border-[#1E2330]">
            <button
              onClick={() => onNavigate('script-intel')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232938] text-xs font-medium text-[#E6EAF0] transition-colors cursor-pointer"
            >
              <FileSearch className="w-3.5 h-3.5 text-amber-400" />
              Open Script Intelligence
            </button>
          </div>
        </div>
      </section>

      {/* Recent Projects & Exports Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl bg-[#11141B] border border-[#232836] overflow-hidden">
          <div className="px-6 py-4 border-b border-[#1E2330] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Recent Projects</h2>
            <button
              onClick={() => onNavigate('projects')}
              className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              View all
            </button>
          </div>
          {projects.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#94A3B8]">
              No projects created yet. Create a project to begin editing or analyzing scripts.
            </div>
          ) : (
            <div className="divide-y divide-[#1E2330]">
              {projects.slice(0, 5).map((proj) => {
                const isSelected = activeProject?.id === proj.id;
                return (
                  <div
                    key={proj.id}
                    className="px-6 py-3.5 flex items-center justify-between gap-4 hover:bg-[#161A23] transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#E6EAF0] truncate">
                        {proj.name}
                      </p>
                      <p className="text-xs text-[#64748B] mt-0.5 font-mono tabular-nums">
                        {proj.resolution} · {proj.aspectRatio} · {proj.fps} fps
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        onSelectProject(proj.id);
                        onNavigate('video-studio');
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isSelected
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          : 'bg-[#191E29] hover:bg-[#232A3B] text-[#CBD5E1]'
                      }`}
                    >
                      {isSelected ? 'Active · Open' : 'Open Studio'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-xl bg-[#11141B] border border-[#232836] overflow-hidden">
          <div className="px-6 py-4 border-b border-[#1E2330] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Recent Exports & Tasks</h2>
            <button
              onClick={() => onNavigate('exports')}
              className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              Export History
            </button>
          </div>
          {exportsList.length === 0 && aiTasks.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#94A3B8]">
              No renders or AI tasks executed yet in this project.
            </div>
          ) : (
            <div className="divide-y divide-[#1E2330]">
              {exportsList.slice(0, 3).map((job) => (
                <div key={job.id} className="px-6 py-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#E6EAF0] truncate">{job.title}</p>
                    <p className="text-xs text-[#64748B] font-mono tabular-nums mt-0.5">
                      {job.format.toUpperCase()} · {job.resolution} · {job.status}
                      {job.status === 'completed' ? ` · ${formatDurationShort(job.durationSec)} · ${formatBytes(job.outputSizeBytes)}` : ''}
                      {job.status === 'rendering' ? ` · ${job.progress}%` : ''}
                    </p>
                  </div>
                  {job.status === 'completed' && (
                    <button
                      onClick={() => onDownloadExport(job.id, job.format)}
                      className="p-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] text-amber-400 transition-colors cursor-pointer shrink-0"
                      title="Download rendered file"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
              {aiTasks.slice(0, 3).map((task) => (
                <div key={task.id} className="px-6 py-3.5">
                  <p className="text-xs font-medium text-amber-400">{task.agentName}</p>
                  <p className="text-sm text-[#E6EAF0] truncate mt-0.5">{task.instruction}</p>
                  <p className="text-xs text-[#64748B] mt-0.5 capitalize">Status: {task.status}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
