import React, { useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  Download,
  FileSearch,
  Film,
  Loader2,
  Paperclip,
  Play,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AiConversationMessage,
  AiTaskRecord,
  EditingPlanStep,
  ExportJobRecord,
  MediaAsset,
  NavTab,
  TimelineState,
} from '../types/studio.ts';
import { exportStreamUrl, formatBytes, formatDurationShort } from '../utils/format.ts';

export interface PipelineStageEvent {
  agent: string;
  status: 'running' | 'completed' | 'skipped' | 'warning';
  detail: string;
  stepIndex: number;
  totalSteps: number;
  timestamp: string;
}

interface AiStudioAssistantViewProps {
  projectId: number;
  mode: 'ai-editor' | 'ai-assistant';
  token: string;
  assets: MediaAsset[];
  exportsList: ExportJobRecord[];
  messages: AiConversationMessage[];
  tasks: AiTaskRecord[];
  pipelineStages: PipelineStageEvent[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshAi: () => Promise<void>;
  onTimelineExecuted: (timeline: TimelineState) => void;
  onExportQueued: (job: ExportJobRecord) => void;
  onDownloadExport: (jobId: number, format: 'mp4' | 'webm') => void;
  onClearPipeline: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenExport: () => void;
}

const PRESET_WORKFLOWS = [
  {
    label: 'Full Auto Edit + Subtitles',
    prompt:
      'Automatically edit all uploaded clips into one polished video, cut silent pauses, balance audio levels, add smooth transitions and subtitles, and render a 1080p MP4 export.',
  },
  {
    label: 'Multicam Podcast Sync',
    prompt:
      'Synchronize all camera footage using audio waveforms, use the external microphone as main audio, switch camera angles automatically by speaker, remove silence, add subtitles, and prepare final export.',
  },
  {
    label: 'Vertical 9:16 Highlight Reel',
    prompt:
      'Create a punchy 9:16 vertical social highlight reel under 30 seconds with smooth transitions, color consistency, balanced audio, and timed captions.',
  },
  {
    label: 'Script Continuity Audit',
    prompt:
      'Parse all uploaded scripts, index scenes in PostgreSQL, identify cross-episode character, prop, knowledge, and timeline contradictions with exact evidence and correction suggestions.',
  },
];

const PIPELINE_ORDER = [
  'Media Analysis Agent',
  'Project Manager Agent',
  'Audio Synchronization Agent',
  'Multicam Editing Agent',
  'Video Editing, Audio & Subtitle Agents',
  'Script Intelligence Agent',
  'Export & Quality Assurance Agent',
];

export const AiStudioAssistantView: React.FC<AiStudioAssistantViewProps> = ({
  projectId,
  mode,
  token,
  assets,
  exportsList,
  messages,
  tasks,
  pipelineStages,
  authFetch,
  onRefreshAi,
  onTimelineExecuted,
  onExportQueued,
  onDownloadExport,
  onClearPipeline,
  onNavigate,
  onOpenExport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [input, setInput] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [autonomousMode, setAutonomousMode] = useState(true);
  const [autoExport, setAutoExport] = useState(true);
  const [exportFormat, setExportFormat] = useState<'mp4' | 'webm'>('mp4');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [aspectRatio, setAspectRatio] = useState<'auto' | '16:9' | '9:16' | '1:1'>('auto');

  const [running, setRunning] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [executingId, setExecutingId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [lastExportJobId, setLastExportJobId] = useState<number | null>(null);
  const [editableStepsByTask, setEditableStepsByTask] = useState<Record<number, EditingPlanStep[]>>({});

  const trackedExport = useMemo(() => {
    if (lastExportJobId) {
      return exportsList.find((j) => j.id === lastExportJobId) ?? null;
    }
    return exportsList[0] ?? null;
  }, [exportsList, lastExportJobId]);

  const stageByAgent = useMemo(() => {
    const map = new Map<string, PipelineStageEvent>();
    for (const s of pipelineStages) {
      map.set(s.agent, s);
    }
    return map;
  }, [pipelineStages]);

  const addFiles = (incoming: FileList | File[]) => {
    const next = Array.from(incoming);
    setAttachedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}_${f.size}`));
      const merged = [...prev];
      for (const f of next) {
        const key = `${f.name}_${f.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(f);
        }
      }
      return merged.slice(0, 30);
    });
  };

  const removeAttachedFile = (idx: number) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const runAutonomousProduction = async (promptOverride?: string) => {
    const instruction = (promptOverride ?? input).trim();
    if (!instruction && attachedFiles.length === 0) {
      setErrorMsg('Attach video/audio/script files or write an instruction to start.');
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');
    setRunning(true);
    setUploadPct(0);
    onClearPipeline();

    try {
      const formData = new FormData();
      formData.append(
        'instruction',
        instruction ||
          'Automatically analyze all uploaded clips, synchronize multi-camera audio, cut silences, add smooth transitions and subtitles, check script continuity, and render the best export.',
      );
      formData.append('autoExport', autoExport ? 'true' : 'false');
      formData.append('format', exportFormat);
      formData.append('resolution', resolution);
      if (aspectRatio !== 'auto') {
        formData.append('aspectRatio', aspectRatio);
      }
      for (const file of attachedFiles) {
        formData.append('files', file);
      }

      const data = await new Promise<{
        timeline?: TimelineState;
        exportJob?: ExportJobRecord | null;
        contradictionsFound?: number;
        uploadedMediaCount?: number;
        uploadedScriptCount?: number;
        error?: string;
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/projects/${projectId}/ai/auto-produce`);
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            setUploadPct(Math.round((ev.loaded / ev.total) * 100));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as {
              error?: string;
              timeline?: TimelineState;
              exportJob?: ExportJobRecord | null;
              contradictionsFound?: number;
              uploadedMediaCount?: number;
              uploadedScriptCount?: number;
            };
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || `Request failed (${xhr.status})`));
            }
          } catch {
            reject(new Error(`Server error (${xhr.status})`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error during upload. Please check connection and retry.'));
        xhr.send(formData);
      });

      if (data.timeline) onTimelineExecuted(data.timeline);
      if (data.exportJob) {
        setLastExportJobId(data.exportJob.id);
        onExportQueued(data.exportJob);
      }
      setAttachedFiles([]);
      if (!promptOverride) setInput('');
      setUploadPct(100);
      setSuccessMsg(
        data.exportJob
          ? 'All AI agents finished and saved to the database. Final video export is rendering live below.'
          : 'All AI agents finished and saved your updated timeline and script analysis to the database.',
      );
      await onRefreshAi();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Autonomous AI production failed');
    } finally {
      setRunning(false);
    }
  };

  const submitPlanOnlyInstruction = async (text?: string) => {
    const prompt = (text ?? input).trim();
    if (!prompt) return;
    if (!text) setInput('');
    setErrorMsg('');
    setSuccessMsg('');
    setRunning(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/ai/instruct`, {
        method: 'POST',
        body: JSON.stringify({
          instruction: prompt,
          workspace: mode === 'ai-editor' ? 'video' : 'assistant',
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Instruction failed');
      await onRefreshAi();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI request failed');
    } finally {
      setRunning(false);
    }
  };

  const handlePrimarySubmit = async (promptOverride?: string) => {
    if (autonomousMode || attachedFiles.length > 0) {
      await runAutonomousProduction(promptOverride);
    } else {
      await submitPlanOnlyInstruction(promptOverride);
    }
  };

  const executePlan = async (task: AiTaskRecord) => {
    setErrorMsg('');
    setExecutingId(task.id);
    try {
      const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
      const res = await authFetch(`/api/ai/tasks/${task.id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ steps }),
      });
      const data = (await res.json()) as {
        timeline?: TimelineState;
        requestedExport?: { resolution: string; aspectRatio: string } | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Plan execution failed');
      if (data.timeline) onTimelineExecuted(data.timeline);
      await onRefreshAi();
      if (data.requestedExport) onOpenExport();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setExecutingId(null);
    }
  };

  const removePlanStep = (task: AiTaskRecord, stepId: string) => {
    const base = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
    setEditableStepsByTask((prev) => ({
      ...prev,
      [task.id]: base.filter((s) => s.id !== stepId),
    }));
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#F1F5F9]">
            {mode === 'ai-editor' ? 'AI Auto-Producer Studio' : 'Unified Multi-Agent Assistant'}
          </h1>
          <p className="text-xs sm:text-sm text-[#94A3B8] mt-1">
            Drop your clips or scripts, type what you want, and let the connected AI agents analyze, sync, edit, audit, save to PostgreSQL, and render automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onNavigate('video-studio')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] cursor-pointer"
          >
            <Film className="w-3.5 h-3.5 text-amber-400" />
            Timeline
          </button>
          <button
            onClick={() => onNavigate('script-intel')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] cursor-pointer"
          >
            <FileSearch className="w-3.5 h-3.5 text-amber-400" />
            Scripts
          </button>
        </div>
      </div>

      {/* All-in-One Upload + Prompt Command Center */}
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files?.length) {
            addFiles(e.dataTransfer.files);
          }
        }}
        className={`rounded-2xl border bg-[#11141B] p-4 sm:p-6 space-y-5 transition-colors ${
          isDragging ? 'border-amber-400 bg-amber-500/5' : 'border-[#232836]'
        }`}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Prompt + Presets */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#F1F5F9]">
                1. Tell the AI what to create or fix
              </label>
              <span className="text-[11px] text-[#64748B]">
                {assets.length} clip(s) already in project DB
              </span>
            </div>

            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              rows={4}
              placeholder="Example: Sync both camera angles with the external mic, cut pauses, add clean subtitles, check my uploaded scripts for continuity mistakes, and render a 1080p MP4..."
              className="w-full px-4 py-3 rounded-xl bg-[#0B0D11] border border-[#232836] text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:outline-none focus:border-amber-500 resize-none"
            />

            <div className="flex flex-wrap gap-2">
              {PRESET_WORKFLOWS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setInput(preset.prompt)}
                  className="px-3 py-1.5 rounded-lg bg-[#161A23] hover:bg-[#1F2533] border border-[#262C3B] text-xs text-[#CBD5E1] transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Right: Direct File Upload Dropzone */}
          <div className="lg:col-span-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-[#F1F5F9]">
                2. Attach clips or scripts (optional)
              </label>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                Browse files
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*,image/*,.txt,.md,.pdf,.docx,.json,.fountain"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 min-h-[120px] rounded-xl border border-dashed border-[#2B3345] hover:border-amber-500/70 bg-[#0B0D11] px-4 py-4 flex flex-col items-center justify-center text-center gap-2 transition-colors cursor-pointer"
            >
              <Upload className="w-5 h-5 text-amber-400" />
              <p className="text-xs font-medium text-[#E6EAF0]">
                Tap or drop videos, audio, images, or scripts
              </p>
              <p className="text-[11px] text-[#64748B]">
                MP4, MOV, WebM, MP3, WAV, JPG, PNG, PDF, DOCX, TXT, JSON · Up to 30 files / 500 MB each
              </p>
            </button>

            {attachedFiles.length > 0 && (
              <div className="max-h-28 overflow-y-auto space-y-1.5 pr-1">
                {attachedFiles.map((file, idx) => (
                  <div
                    key={`${file.name}_${idx}`}
                    className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#161A23] border border-[#232836] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Paperclip className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="truncate text-[#E6EAF0]">{file.name}</span>
                      <span className="text-[11px] text-[#64748B] shrink-0 font-mono">
                        {formatBytes(file.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeAttachedFile(idx)}
                      className="text-[#64748B] hover:text-red-400 cursor-pointer shrink-0"
                      aria-label={`Remove ${file.name}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Automation Controls & Run Button */}
        <div className="pt-4 border-t border-[#1E2330] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-2 text-[#E6EAF0] cursor-pointer">
              <input
                type="checkbox"
                checked={autonomousMode}
                onChange={(e) => setAutonomousMode(e.target.checked)}
                className="accent-amber-500 w-4 h-4"
              />
              <span>Auto-Run All Agents</span>
            </label>

            {autonomousMode && (
              <>
                <label className="inline-flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoExport}
                    onChange={(e) => setAutoExport(e.target.checked)}
                    className="accent-amber-500 w-4 h-4"
                  />
                  <span>Auto-Export Video</span>
                </label>

                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as 'auto' | '16:9' | '9:16' | '1:1')}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="auto">Auto Ratio</option>
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Vertical</option>
                  <option value="1:1">1:1 Square</option>
                </select>

                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '4k')}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                  <option value="4k">4K</option>
                </select>

                <select
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value as 'mp4' | 'webm')}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0]"
                >
                  <option value="mp4">MP4</option>
                  <option value="webm">WebM</option>
                </select>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handlePrimarySubmit()}
            disabled={running}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
          >
            {running ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {attachedFiles.length > 0 && uploadPct < 100
                  ? `Uploading ${uploadPct}%...`
                  : 'Agents Working...'}
              </>
            ) : autonomousMode || attachedFiles.length > 0 ? (
              <>
                <Wand2 className="w-4 h-4" />
                Run AI Auto-Producer
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                Generate Plan
              </>
            )}
          </button>
        </div>

        {errorMsg && (
          <div className="px-4 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="px-4 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
      </section>

      {/* Live Multi-Agent Pipeline & Output Preview */}
      {(running || pipelineStages.length > 0 || trackedExport) && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Live Connected Agent Pipeline */}
          <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Connected AI Agent Pipeline</h2>
              {running && <span className="text-[11px] font-mono text-amber-400">Live</span>}
            </div>

            <div className="space-y-2">
              {PIPELINE_ORDER.map((agentName, idx) => {
                const ev = stageByAgent.get(agentName);
                const status = ev?.status ?? (running ? 'pending' : 'idle');
                return (
                  <div
                    key={agentName}
                    className={`p-3 rounded-lg border flex items-start gap-3 text-xs ${
                      status === 'running'
                        ? 'border-amber-500/50 bg-amber-500/10'
                        : status === 'completed'
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : status === 'warning'
                            ? 'border-amber-500/30 bg-[#161A23]'
                            : 'border-[#1E2330] bg-[#0D1016]'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">
                      {status === 'running' ? (
                        <Loader2 className="w-4 h-4 text-amber-400 animate-spin" />
                      ) : status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <span className="w-4 h-4 inline-flex items-center justify-center rounded-full border border-[#334155] text-[10px] font-mono text-[#64748B]">
                          {idx + 1}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[#F1F5F9]">{agentName}</p>
                      <p className="text-[11px] text-[#94A3B8] mt-0.5">
                        {ev?.detail || (status === 'pending' ? 'Queued in pipeline...' : 'Waiting to run')}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Instant Output Preview & Download */}
          <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] p-4 sm:p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Latest Auto-Produced Output</h2>
              <button
                onClick={onOpenExport}
                className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                All Exports
              </button>
            </div>

            {!trackedExport ? (
              <div className="flex-1 min-h-[180px] rounded-xl bg-[#0B0D11] border border-[#1E2330] flex items-center justify-center text-xs text-[#64748B] text-center p-6">
                Run Auto-Producer with Auto-Export enabled to preview and download your rendered video directly here.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#F1F5F9] truncate">{trackedExport.title}</p>
                    <p className="text-[11px] font-mono text-[#94A3B8] tabular-nums mt-0.5">
                      {trackedExport.format.toUpperCase()} · {trackedExport.width}×{trackedExport.height} ·{' '}
                      {trackedExport.status.toUpperCase()}
                      {trackedExport.status === 'completed'
                        ? ` · ${formatDurationShort(trackedExport.durationSec)} · ${formatBytes(trackedExport.outputSizeBytes)}`
                        : ` · ${trackedExport.progress}%`}
                    </p>
                  </div>
                  {trackedExport.status === 'completed' && (
                    <button
                      onClick={() => onDownloadExport(trackedExport.id, trackedExport.format)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  )}
                </div>

                {(trackedExport.status === 'queued' || trackedExport.status === 'rendering') && (
                  <div className="space-y-1.5 py-6">
                    <div className="h-2 bg-[#1D2230] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all duration-300"
                        style={{ width: `${trackedExport.progress}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-[#94A3B8]">
                      FFmpeg is rendering your final output ({trackedExport.progress}%)...
                    </p>
                  </div>
                )}

                {trackedExport.status === 'failed' && (
                  <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                    {trackedExport.errorMessage || 'Render failed. Open Export History to retry.'}
                  </p>
                )}

                {trackedExport.status === 'completed' && token && (
                  <video
                    key={trackedExport.id}
                    src={exportStreamUrl(trackedExport.id, token)}
                    controls
                    playsInline
                    className="w-full rounded-xl bg-black max-h-[300px]"
                  />
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* History & Manual Review Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Conversation History */}
        <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] flex flex-col max-h-[460px]">
          <div className="px-4 py-3 border-b border-[#1E2330] flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Bot className="w-4 h-4 text-amber-400" />
            <span>Database-Backed Agent Console</span>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 ? (
              <div className="text-center py-10 text-xs text-[#64748B]">
                All prompts and agent decisions are saved automatically to PostgreSQL.
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-3.5 rounded-xl text-xs sm:text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-[#191E29] border border-[#2B3345] text-[#F1F5F9] ml-6'
                      : 'bg-[#0D1016] border border-[#1E2330] text-[#E6EAF0] mr-4'
                  }`}
                >
                  <p className="text-[11px] font-mono text-amber-400 mb-1">
                    {m.role === 'user' ? 'You' : m.agentUsed}
                  </p>
                  <p className="whitespace-pre-wrap">{m.content}</p>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Editable Plans & Verification Logs */}
        <div className="lg:col-span-6 space-y-4 max-h-[460px] overflow-y-auto pr-1">
          {tasks.length === 0 ? (
            <div className="p-8 rounded-xl bg-[#11141B] border border-[#232836] text-center text-xs text-[#94A3B8]">
              Executed multi-agent runs and editable review plans appear here with verification logs.
            </div>
          ) : (
            tasks.map((task) => {
              const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
              const isCompleted = task.status === 'completed';
              return (
                <div
                  key={task.id}
                  className="rounded-xl bg-[#11141B] border border-[#232836] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3 border-b border-[#1E2330] pb-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-mono text-amber-400">
                        {task.agentName} · {task.status.toUpperCase()}
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] mt-0.5">
                        {task.planJson?.summary || task.instruction}
                      </p>
                    </div>
                    {!isCompleted && steps.length > 0 && (
                      <button
                        onClick={() => void executePlan(task)}
                        disabled={executingId === task.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {executingId === task.id ? 'Running...' : 'Execute'}
                      </button>
                    )}
                    {isCompleted && (
                      <button
                        onClick={() => onNavigate('video-studio')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#191E29] text-xs text-[#E6EAF0] cursor-pointer shrink-0"
                      >
                        <Play className="w-3 h-3 text-amber-400" />
                        Open
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {steps.slice(0, 8).map((step, i) => (
                      <div
                        key={step.id}
                        className="p-2 rounded-lg bg-[#0D1016] border border-[#1E2330] flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-[11px] text-amber-400">
                            {i + 1}. {step.agent}
                          </p>
                          <p className="text-[#CBD5E1] mt-0.5">{step.description}</p>
                        </div>
                        {!isCompleted && (
                          <button
                            onClick={() => removePlanStep(task, step.id)}
                            className="p-1 text-[#64748B] hover:text-red-400 cursor-pointer shrink-0"
                            title="Remove step"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {task.logsJson?.length > 0 && (
                    <div className="pt-2 border-t border-[#1E2330] space-y-1">
                      <p className="text-[11px] font-semibold text-[#94A3B8]">Verified Execution Log</p>
                      {task.logsJson.map((log, idx) => (
                        <div key={idx} className="text-[11px] text-[#CBD5E1] flex items-start gap-1.5">
                          <Check className="w-3 h-3 text-emerald-400 mt-0.5 shrink-0" />
                          <span>
                            <span className="font-mono text-[#94A3B8]">{log.agent}:</span> {log.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
