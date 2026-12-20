import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileSearch,
  Film,
  History,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AiConversationMessage,
  AiEditingSession,
  AiTaskRecord,
  EditingPlanStep,
  ExportJobRecord,
  MediaAsset,
  NavTab,
  TimelineDiffSummary,
  TimelineState,
} from '../types/studio.ts';
import { getAuthToken } from '../lib/firebase.ts';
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
  sessions: AiEditingSession[];
  tasks: AiTaskRecord[];
  pipelineStages: PipelineStageEvent[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshAi: () => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onTimelineExecuted: (timeline: TimelineState) => void;
  onRestoreTimeline: (snapshot: TimelineState) => Promise<void>;
  onExportQueued: (job: ExportJobRecord) => void;
  onDownloadExport: (jobId: number, format: 'mp4' | 'webm') => void;
  onClearPipeline: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenExport: () => void;
}

const PRESET_WORKFLOWS = [
  {
    label: 'Full Auto Edit + Captions',
    prompt:
      'Automatically edit all uploaded clips into one polished video, cut silent pauses, balance audio levels, add smooth transitions and subtitles, and render a 1080p MP4 export.',
  },
  {
    label: 'Viral 9:16 Highlight Reel',
    prompt:
      'Create a punchy 9:16 vertical social highlight reel under 30 seconds with smooth transitions, vibrant color balance, clear audio, and timed captions.',
  },
  {
    label: 'Multicam Podcast Sync',
    prompt:
      'Synchronize all camera footage using audio waveforms, use the main mic audio, switch camera angles automatically by speaker, remove silence, and add subtitles.',
  },
  {
    label: 'Script Continuity Audit',
    prompt:
      'Parse all uploaded scripts, index scenes in PostgreSQL, identify cross-episode character, prop, and timeline contradictions with evidence and suggested fixes.',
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

function isScriptFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.fountain') ||
    lower.endsWith('.pdf') ||
    lower.endsWith('.docx') ||
    lower.endsWith('.json')
  );
}

function safeParseXhrJson<T>(xhr: XMLHttpRequest): { ok: boolean; data: T | null; error?: string } {
  const raw = (xhr.responseText || '').trim();
  const contentType = (xhr.getResponseHeader('content-type') || '').toLowerCase();

  if (raw.startsWith('<!doctype') || raw.startsWith('<html') || contentType.includes('text/html')) {
    return {
      ok: false,
      data: null,
      error:
        'Received an HTML proxy page instead of JSON. Please check your connection, retry with a smaller clip, or refresh the page.',
    };
  }
  try {
    const parsed = (raw ? JSON.parse(raw) : {}) as T & { error?: string };
    if (xhr.status >= 200 && xhr.status < 300) {
      return { ok: true, data: parsed };
    }
    return { ok: false, data: parsed, error: parsed.error || `Request failed (${xhr.status})` };
  } catch {
    return {
      ok: false,
      data: null,
      error: `Unexpected server response (${xhr.status}). Retrying or refreshing may resolve this.`,
    };
  }
}

export const AiStudioAssistantView: React.FC<AiStudioAssistantViewProps> = ({
  projectId,
  mode,
  token,
  assets,
  exportsList,
  messages,
  sessions,
  tasks,
  pipelineStages,
  authFetch,
  onRefreshAi,
  onDeleteSession,
  onTimelineExecuted,
  onRestoreTimeline,
  onExportQueued,
  onDownloadExport,
  onClearPipeline,
  onNavigate,
  onOpenExport,
}) => {
  const isEditingMode = mode === 'ai-editor';

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileSessionsOpen, setMobileSessionsOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    return `edit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  });
  const [artifactTab, setArtifactTab] = useState<'preview' | 'agents' | 'work'>('preview');

  const [input, setInput] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [autonomousMode, setAutonomousMode] = useState(true);
  const [autoExport, setAutoExport] = useState(true);
  const [exportFormat, setExportFormat] = useState<'mp4' | 'webm'>('mp4');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [aspectRatio, setAspectRatio] = useState<'auto' | '16:9' | '9:16' | '1:1'>('auto');

  const [running, setRunning] = useState(false);
  const [uploadStatusText, setUploadStatusText] = useState('');
  const [uploadPct, setUploadPct] = useState(0);
  const [activeTaskId, setActiveTaskId] = useState<number | null>(null);
  const [livePolledLogs, setLivePolledLogs] = useState<
    Array<{ timestamp: string; agent: string; status: string; detail: string }>
  >([]);
  const [executingId, setExecutingId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [lastExportJobId, setLastExportJobId] = useState<number | null>(null);
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<number, boolean>>({});
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const [editableStepsByTask, setEditableStepsByTask] = useState<Record<number, EditingPlanStep[]>>({});
  const [workOnlyReply, setWorkOnlyReply] = useState<{ agent: string; content: string } | null>(null);

  // Sync activeSessionId when switching projects if current session has no messages yet and sessions exist
  useEffect(() => {
    if (isEditingMode && sessions.length > 0) {
      const exists = sessions.some((s) => s.sessionId === activeSessionId);
      const isFreshBlank = messages.some((m) => m.metadataJson?.sessionId === activeSessionId);
      if (!exists && !isFreshBlank && !running) {
        setActiveSessionId(sessions[0].sessionId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, sessions.length]);

  const sessionMessages = useMemo(() => {
    if (!isEditingMode) return [];
    return messages.filter((m) => {
      const sid = m.metadataJson?.sessionId || `default_${projectId}`;
      return sid === activeSessionId;
    });
  }, [isEditingMode, messages, activeSessionId, projectId]);

  const filteredSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) => s.title.toLowerCase().includes(q) || s.preview.toLowerCase().includes(q),
    );
  }, [sessions, sessionSearch]);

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
    // Merge HTTP-polled logs so stage indicators stay live even if WebSocket disconnects
    for (const l of livePolledLogs) {
      const matchedName = PIPELINE_ORDER.find(
        (p) => p.toLowerCase().includes(l.agent.toLowerCase()) || l.agent.toLowerCase().includes(p.split(' ')[0].toLowerCase()),
      );
      if (matchedName && !map.has(matchedName)) {
        map.set(matchedName, {
          agent: matchedName,
          status: l.status === 'failed' ? 'warning' : l.status === 'running' ? 'running' : 'completed',
          detail: l.detail,
          stepIndex: 0,
          totalSteps: 7,
          timestamp: l.timestamp,
        });
      }
    }
    return map;
  }, [pipelineStages, livePolledLogs]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [sessionMessages.length, running]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPollingTask = useCallback(
    (taskId: number) => {
      stopPolling();
      setActiveTaskId(taskId);
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const res = await authFetch(`/api/projects/${projectId}/ai/task/${taskId}`);
          if (!res.ok) return;
          const d = (await res.json()) as {
            task: AiTaskRecord;
            exportJob?: ExportJobRecord | null;
            timeline?: TimelineState | null;
          };
          if (d.task?.logsJson) setLivePolledLogs(d.task.logsJson);
          if (d.exportJob) {
            setLastExportJobId(d.exportJob.id);
            onExportQueued(d.exportJob);
          }
          if (d.task?.status === 'completed') {
            stopPolling();
            if (d.timeline) onTimelineExecuted(d.timeline);
            setRunning(false);
            setUploadStatusText('');
            setSuccessMsg(
              d.exportJob
                ? 'Autonomous edit complete and saved to PostgreSQL. Preview is rendering live in the Artifact panel.'
                : 'Autonomous edit complete and saved to PostgreSQL.',
            );
            setArtifactTab('preview');
            await onRefreshAi();
          } else if (d.task?.status === 'failed') {
            stopPolling();
            setRunning(false);
            setUploadStatusText('');
            const errText =
              typeof d.task.resultJson?.error === 'string'
                ? d.task.resultJson.error
                : 'AI editing pipeline encountered an error.';
            setErrorMsg(errText);
            await onRefreshAi();
          }
        } catch {
          // Keep polling quietly on transient network hiccup
        }
      }, 1600);
    },
    [authFetch, projectId, stopPolling, onExportQueued, onTimelineExecuted, onRefreshAi],
  );

  const startNewChat = () => {
    setActiveSessionId(`edit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    setMobileSessionsOpen(false);
    setErrorMsg('');
    setSuccessMsg('');
    setWorkOnlyReply(null);
  };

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

  // Reliable per-file upload to dedicated media/script endpoints BEFORE calling lightweight JSON AI trigger
  const uploadSingleFile = async (file: File, freshToken: string, index: number, total: number): Promise<void> => {
    const scriptUpload = isScriptFile(file.name);
    const endpoint = scriptUpload
      ? `/api/projects/${projectId}/scripts/upload`
      : `/api/projects/${projectId}/media/upload`;

    const formData = new FormData();
    if (scriptUpload) {
      formData.append('files', file);
      formData.append('episodeNumber', '1');
    } else {
      formData.append('files', file);
      formData.append('folder', 'Auto Producer');
    }

    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint);
      if (freshToken) xhr.setRequestHeader('Authorization', `Bearer ${freshToken}`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const filePct = ev.loaded / ev.total;
          const overall = Math.round(((index + filePct) / total) * 100);
          setUploadPct(overall);
          setUploadStatusText(`Uploading ${index + 1}/${total}: ${file.name} (${Math.round(filePct * 100)}%)`);
        }
      };
      xhr.onload = () => {
        const parsed = safeParseXhrJson<{ error?: string }>(xhr);
        if (parsed.ok) resolve();
        else reject(new Error(parsed.error || `Failed to upload ${file.name}`));
      };
      xhr.onerror = () => reject(new Error(`Network error while uploading ${file.name}. Please retry.`));
      xhr.send(formData);
    });
  };

  const runAutonomousProduction = async (promptOverride?: string) => {
    const instruction = (promptOverride ?? input).trim();
    if (!instruction && attachedFiles.length === 0) {
      setErrorMsg('Attach video, audio, image, or script files — or type an editing instruction.');
      return;
    }

    const effectivePrompt =
      instruction ||
      'Automatically analyze all uploaded clips, cut silences, balance audio, add smooth transitions and subtitles, check scripts if attached, and render the best MP4 export.';

    const attachedNames = attachedFiles.map((f) => f.name);
    const existingSession = sessions.find((s) => s.sessionId === activeSessionId);
    const sessionTitle = existingSession?.title || effectivePrompt.slice(0, 48);

    setErrorMsg('');
    setSuccessMsg('');
    setWorkOnlyReply(null);
    setRunning(true);
    setUploadPct(0);
    setLivePolledLogs([]);
    onClearPipeline();
    setArtifactTab('agents');

    try {
      const freshToken = await getAuthToken().catch(() => token);

      // Step 1: Upload files cleanly via dedicated endpoints (zero large-body timeout risk!)
      if (attachedFiles.length > 0) {
        for (let i = 0; i < attachedFiles.length; i++) {
          await uploadSingleFile(attachedFiles[i], freshToken, i, attachedFiles.length);
        }
        setUploadPct(100);
        setUploadStatusText('Uploads saved to PostgreSQL. Launching AI editing agents...');
        setAttachedFiles([]);
      }

      // Step 2: Ultra-fast lightweight JSON trigger (returns 202 Accepted in < 50ms)
      const startRes = await authFetch(`/api/projects/${projectId}/ai/start-edit`, {
        method: 'POST',
        body: JSON.stringify({
          instruction: effectivePrompt,
          autoExport,
          format: exportFormat,
          resolution,
          aspectRatio,
          workspace: isEditingMode ? 'ai-editor' : 'ai-assistant',
          sessionId: isEditingMode ? activeSessionId : undefined,
          sessionTitle: isEditingMode ? sessionTitle : undefined,
          attachedFileNames: attachedNames,
        }),
      });

      const rawText = await startRes.text();
      if (rawText.trim().startsWith('<!doctype') || rawText.trim().startsWith('<html')) {
        throw new Error('Server proxy returned HTML instead of JSON. Please refresh and try again.');
      }
      const data = (rawText ? JSON.parse(rawText) : {}) as {
        accepted?: boolean;
        taskId?: number;
        sessionId?: string;
        error?: string;
      };
      if (!startRes.ok || !data.taskId) {
        throw new Error(data.error || `Failed to start AI editing (${startRes.status})`);
      }

      if (!promptOverride) setInput('');
      setUploadStatusText('AI agents running live...');
      await onRefreshAi();
      startPollingTask(data.taskId);
    } catch (err) {
      stopPolling();
      setRunning(false);
      setUploadStatusText('');
      setErrorMsg(err instanceof Error ? err.message : 'Autonomous AI editing failed');
    }
  };

  const submitPlanOnlyInstruction = async (text?: string) => {
    const prompt = (text ?? input).trim();
    if (!prompt) return;
    if (!text) setInput('');
    setErrorMsg('');
    setSuccessMsg('');
    setWorkOnlyReply(null);
    setRunning(true);
    try {
      const existingSession = sessions.find((s) => s.sessionId === activeSessionId);
      const res = await authFetch(`/api/projects/${projectId}/ai/instruct`, {
        method: 'POST',
        body: JSON.stringify({
          instruction: prompt,
          workspace: isEditingMode ? 'ai-editor' : 'ai-assistant',
          sessionId: isEditingMode ? activeSessionId : undefined,
          sessionTitle: isEditingMode ? existingSession?.title || prompt.slice(0, 48) : undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        replyText?: string;
        agentUsed?: string;
        savedToChatHistory?: boolean;
      };
      if (!res.ok) throw new Error(data.error || 'Instruction failed');
      if (!isEditingMode && data.replyText) {
        setWorkOnlyReply({ agent: data.agentUsed || 'Assistant', content: data.replyText });
      }
      await onRefreshAi();
      setArtifactTab('work');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI request failed');
    } finally {
      setRunning(false);
    }
  };

  const handlePrimarySubmit = async (promptOverride?: string) => {
    if (running) return;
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

  const renderSessionList = () => (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-[#252932] space-y-2.5">
        <button
          onClick={startNewChat}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0E0F13] text-xs font-semibold cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          New Edit Chat
        </button>
        <input
          type="text"
          value={sessionSearch}
          onChange={(e) => setSessionSearch(e.target.value)}
          placeholder="Search edit chats..."
          className="w-full px-2.5 py-1.5 rounded-lg bg-[#111216] border border-[#2A2E38] text-xs text-[#E6E8EE] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500"
        />
        <p className="text-[10px] text-[#7B8291] leading-snug">
          Chat history is saved only for AI Editing. Other tabs save project work directly.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filteredSessions.length === 0 ? (
          <p className="text-[11px] text-[#6B7280] text-center py-6 px-2">
            Your AI editing threads will be saved here automatically.
          </p>
        ) : (
          filteredSessions.map((s) => {
            const active = s.sessionId === activeSessionId;
            const confirming = confirmDeleteSessionId === s.sessionId;
            return (
              <div
                key={s.sessionId}
                onClick={() => {
                  setActiveSessionId(s.sessionId);
                  setMobileSessionsOpen(false);
                }}
                className={`group rounded-lg p-2.5 cursor-pointer transition-colors border ${
                  active
                    ? 'bg-amber-500/12 border-amber-500/40 text-[#F4F6FA]'
                    : 'bg-transparent border-transparent hover:bg-[#1E2129] text-[#B4BAC6]'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex items-start gap-2 min-w-0">
                    <MessageSquare className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${active ? 'text-amber-400' : 'text-[#6B7280]'}`} />
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">{s.title}</p>
                      <p className="text-[10px] text-[#7B8291] mt-0.5 tabular-nums">
                        {s.messageCount} msg{s.messageCount === 1 ? '' : 's'}
                      </p>
                    </div>
                  </div>
                  {confirming ? (
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={async () => {
                          await onDeleteSession(s.sessionId);
                          setConfirmDeleteSessionId(null);
                          if (s.sessionId === activeSessionId) startNewChat();
                        }}
                        className="px-1.5 py-0.5 rounded bg-red-600 text-[10px] text-white cursor-pointer"
                      >
                        Del
                      </button>
                      <button
                        onClick={() => setConfirmDeleteSessionId(null)}
                        className="p-0.5 text-[#9AA2B1] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteSessionId(s.sessionId);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded text-[#6B7280] hover:text-red-400 cursor-pointer shrink-0"
                      title="Delete chat thread"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const renderTimelineDiffCard = (diff: TimelineDiffSummary) => (
    <div className="mt-2.5 p-3 rounded-xl bg-[#111318] border border-[#2A2E38] space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-amber-400 font-medium">
          Timeline v{diff.prevVersion} → v{diff.nextVersion} · {diff.aspectRatio}
        </span>
        {diff.previousTimelineSnapshot && (
          <button
            onClick={() => void onRestoreTimeline(diff.previousTimelineSnapshot!)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#222630] hover:bg-[#2E3341] text-[#E6E8EE] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3 text-amber-400" />
            Undo to v{diff.prevVersion}
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums">
        <div className="p-2 rounded bg-[#181A20]">
          <p className="text-[#7B8291] text-[10px]">Clips</p>
          <p className="text-[#F4F6FA]">
            {diff.prevClipCount} → <span className="text-emerald-400">{diff.nextClipCount}</span>
          </p>
        </div>
        <div className="p-2 rounded bg-[#181A20]">
          <p className="text-[#7B8291] text-[10px]">Duration</p>
          <p className="text-[#F4F6FA]">
            {diff.prevDurationSec}s → <span className="text-emerald-400">{diff.nextDurationSec}s</span>
          </p>
        </div>
        <div className="p-2 rounded bg-[#181A20]">
          <p className="text-[#7B8291] text-[10px]">Captions</p>
          <p className="text-amber-300">{diff.captionsAdded ?? 0}</p>
        </div>
      </div>
    </div>
  );

  // Non-editing Assistant Mode: Work-Only Command Console (no chat history clutter stored)
  if (!isEditingMode) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-[#F4F6FA]">
              Workspace Command Console
            </h1>
            <p className="text-xs sm:text-sm text-[#8E95A4] mt-1">
              Execute script audits, multicam syncs, and project tasks directly. Project work is saved to PostgreSQL — chat history is stored exclusively inside AI Auto Editor.
            </p>
          </div>
          <button
            onClick={() => onNavigate('ai-editor')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0E0F13] text-xs font-semibold cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Open AI Editing Chats
          </button>
        </div>

        <section className="rounded-2xl bg-[#16181D] border border-[#2A2D35] p-5 space-y-4">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            rows={3}
            placeholder="Example: Audit all uploaded script episodes for continuity contradictions and index the fixes..."
            className="w-full px-4 py-3 rounded-xl bg-[#0F1014] border border-[#2A2D35] text-sm text-[#F4F6FA] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500 resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {PRESET_WORKFLOWS.slice(2).map((p) => (
                <button
                  key={p.label}
                  onClick={() => setInput(p.prompt)}
                  className="px-3 py-1.5 rounded-lg bg-[#20232B] hover:bg-[#2A2E38] border border-[#2E323D] text-xs text-[#D1D5DB] cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button
              onClick={() => void submitPlanOnlyInstruction()}
              disabled={running || !input.trim()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0E0F13] text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              Run Work Command
            </button>
          </div>
          {errorMsg && (
            <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{errorMsg}</p>
          )}
          {workOnlyReply && (
            <div className="p-4 rounded-xl bg-[#0F1014] border border-[#2A2D35] text-xs text-[#E6E8EE] space-y-1">
              <p className="font-mono text-amber-400 text-[11px]">{workOnlyReply.agent} (Work Saved — No Chat Stored)</p>
              <p className="whitespace-pre-wrap leading-relaxed">{workOnlyReply.content}</p>
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[#F4F6FA]">Saved Project Work Logs ({tasks.length})</h2>
          {tasks.length === 0 ? (
            <div className="p-8 rounded-xl bg-[#16181D] border border-[#2A2D35] text-center text-xs text-[#8E95A4]">
              Saved work tasks, timeline builds, and script audits will appear here.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {tasks.map((task) => {
                const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
                return (
                  <div key={task.id} className="rounded-xl bg-[#16181D] border border-[#2A2D35] p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-mono text-amber-400">{task.agentName} · {task.status.toUpperCase()}</p>
                        <p className="text-sm font-medium text-[#F4F6FA] mt-0.5">{task.planJson?.summary || task.instruction}</p>
                      </div>
                      {task.status !== 'completed' && steps.length > 0 && (
                        <button
                          onClick={() => void executePlan(task)}
                          disabled={executingId === task.id}
                          className="px-3 py-1.5 rounded-lg bg-amber-500 text-[#0E0F13] text-xs font-semibold cursor-pointer"
                        >
                          {executingId === task.id ? 'Running...' : 'Execute'}
                        </button>
                      )}
                    </div>
                    {task.logsJson?.slice(-3).map((l, idx) => (
                      <p key={idx} className="text-[11px] text-[#A1A8B6] flex items-start gap-1.5">
                        <Check className="w-3 h-3 text-emerald-400 mt-0.5 shrink-0" />
                        <span>{l.agent}: {l.detail}</span>
                      </p>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  // Claude-Style 3-Column AI Video Editing Studio (Chat History Stored ONLY Here)
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
      }}
      className={`rounded-2xl border bg-[#121317] overflow-hidden flex flex-col lg:flex-row min-h-[calc(100vh-9.5rem)] transition-colors ${
        isDragging ? 'border-amber-400 ring-2 ring-amber-500/30' : 'border-[#2A2D35]'
      }`}
    >
      {/* Left Rail: Persistent AI Editing Chat History */}
      {sidebarOpen && (
        <aside className="hidden lg:flex lg:w-60 xl:w-64 flex-col bg-[#16181D] border-r border-[#252932] shrink-0">
          {renderSessionList()}
        </aside>
      )}

      {/* Mobile Chat History Drawer */}
      {mobileSessionsOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/70 flex"
          onClick={() => setMobileSessionsOpen(false)}
        >
          <aside
            className="w-72 max-w-[85vw] h-full bg-[#16181D] border-r border-[#252932]"
            onClick={(e) => e.stopPropagation()}
          >
            {renderSessionList()}
          </aside>
        </div>
      )}

      {/* Center Column: Claude-Style Conversational Video Director */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Compact Top Studio Header */}
        <header className="px-4 py-2.5 bg-[#181A20] border-b border-[#252932] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setSidebarOpen((v) => !v)}
              className="hidden lg:inline-flex p-1.5 rounded-md hover:bg-[#252932] text-[#9AA2B1] cursor-pointer"
              title={sidebarOpen ? 'Hide chat history' : 'Show chat history'}
            >
              {sidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
            </button>
            <button
              onClick={() => setMobileSessionsOpen(true)}
              className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#222630] text-xs text-[#E6E8EE] cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-amber-400" />
              Chats ({sessions.length})
            </button>
            <Bot className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-xs sm:text-sm font-semibold text-[#F4F6FA] truncate">
              AI Auto-Editor Director
            </span>
            <span className="hidden sm:inline text-[11px] text-[#7B8291] font-mono">
              · {assets.length} clip{assets.length === 1 ? '' : 's'} in DB
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => onNavigate('video-studio')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#222630] hover:bg-[#2D3240] text-[11px] text-[#E6E8EE] cursor-pointer"
            >
              <Film className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden sm:inline">Timeline</span>
            </button>
            <button
              onClick={() => onNavigate('script-intel')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#222630] hover:bg-[#2D3240] text-[11px] text-[#E6E8EE] cursor-pointer"
            >
              <FileSearch className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden sm:inline">Scripts</span>
            </button>
          </div>
        </header>

        {/* Scrollable Conversation Feed */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5 max-h-[56vh] lg:max-h-[calc(100vh-20rem)]">
          {sessionMessages.length === 0 && !running ? (
            <div className="max-w-xl mx-auto py-8 sm:py-12 text-center space-y-6">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
                <Wand2 className="w-6 h-6 text-amber-400" />
              </div>
              <div className="space-y-2">
                <h2 className="text-lg sm:text-xl font-semibold text-[#F4F6FA] tracking-tight">
                  Direct your edit with a single prompt
                </h2>
                <p className="text-xs sm:text-sm text-[#8E95A4] leading-relaxed">
                  Drop raw video, audio, or scripts below. Connected AI agents analyze, cut silences, sync cameras, grade color, add subtitles, and render your MP4 live. Every AI editing chat thread is saved automatically to PostgreSQL.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                {PRESET_WORKFLOWS.map((preset) => (
                  <button
                    key={preset.label}
                    onClick={() => void handlePrimarySubmit(preset.prompt)}
                    className="p-3.5 rounded-xl bg-[#181A20] hover:bg-[#20232C] border border-[#2A2E38] hover:border-amber-500/50 transition-colors cursor-pointer space-y-1"
                  >
                    <p className="text-xs font-semibold text-[#F4F6FA]">{preset.label}</p>
                    <p className="text-[11px] text-[#8E95A4] line-clamp-2">{preset.prompt}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            sessionMessages.map((m) => {
              const isUser = m.role === 'user';
              const trace = m.metadataJson?.agentTrace ?? [];
              const diff = m.metadataJson?.timelineDiff;
              const followUps = m.metadataJson?.followUps ?? [];
              const attachedNames = m.metadataJson?.attachedFileNames ?? [];
              const isTraceOpen = Boolean(expandedTraceIds[m.id]);

              return (
                <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed ${
                      isUser
                        ? 'bg-[#252832] border border-[#353947] text-[#F4F6FA]'
                        : 'bg-[#17191F] border border-[#262A34] text-[#E6E8EE] w-full'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[11px] font-mono text-amber-400">
                        {isUser ? 'You' : m.agentUsed}
                      </span>
                      <span className="text-[10px] text-[#6B7280] flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" />
                        {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>

                    {attachedNames.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {attachedNames.map((name, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141519] border border-[#2E323D] text-[10px] text-[#CBD5E1]"
                          >
                            <Paperclip className="w-2.5 h-2.5 text-amber-400" />
                            {name}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Expandable Claude-Style Agent Thinking & Tool Trace */}
                    {!isUser && trace.length > 0 && (
                      <div className="mb-2.5">
                        <button
                          onClick={() =>
                            setExpandedTraceIds((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#111318] hover:bg-[#1E2129] border border-[#2A2E38] text-[11px] text-[#A1A8B6] cursor-pointer"
                        >
                          {isTraceOpen ? (
                            <ChevronDown className="w-3 h-3 text-amber-400" />
                          ) : (
                            <ChevronRight className="w-3 h-3 text-amber-400" />
                          )}
                          <span>
                            Agent Trace · {trace.length} verified step{trace.length === 1 ? '' : 's'}
                            {m.metadataJson?.ragMatches ? ` · ${m.metadataJson.ragMatches} RAG hits` : ''}
                          </span>
                        </button>
                        {isTraceOpen && (
                          <div className="mt-2 p-2.5 rounded-lg bg-[#0E1014] border border-[#232730] space-y-1.5">
                            {trace.map((step, i) => (
                              <div key={i} className="text-[11px] text-[#B4BAC6] flex items-start gap-2">
                                <CheckCircle2 className="w-3 h-3 text-emerald-400 mt-0.5 shrink-0" />
                                <span>
                                  <span className="font-mono text-[#F4F6FA]">{step.agent}:</span> {step.detail}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <p className="whitespace-pre-wrap">{m.content}</p>

                    {!isUser && diff && renderTimelineDiffCard(diff)}

                    {/* One-click Follow-up Edit Chips */}
                    {!isUser && followUps.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-[#252932] flex flex-wrap gap-1.5">
                        {followUps.map((chip) => (
                          <button
                            key={chip}
                            onClick={() => void handlePrimarySubmit(chip)}
                            disabled={running}
                            className="px-2.5 py-1 rounded-md bg-[#20232C] hover:bg-amber-500/20 border border-[#303440] hover:border-amber-500/40 text-[11px] text-[#D1D5DB] hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {running && (
            <div className="flex justify-start">
              <div className="rounded-2xl px-4 py-3 bg-[#17191F] border border-amber-500/40 text-xs text-[#E6E8EE] flex items-center gap-3">
                <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
                <div>
                  <p className="font-medium text-[#F4F6FA]">
                    {uploadStatusText || 'Connected AI agents are editing your video...'}
                  </p>
                  {activeTaskId && (
                    <p className="text-[10px] font-mono text-[#8E95A4] mt-0.5">
                      Task #{activeTaskId} · Live PostgreSQL sync active
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Sticky Bottom Claude-Style Composer */}
        <div className="p-3 sm:p-4 bg-[#16181D] border-t border-[#252932] space-y-2.5">
          {errorMsg && (
            <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button onClick={() => setErrorMsg('')} className="text-red-300 hover:text-white cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {successMsg && (
            <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                {successMsg}
              </span>
              <button onClick={() => setSuccessMsg('')} className="text-emerald-300 hover:text-white cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
              {attachedFiles.map((file, idx) => (
                <div
                  key={`${file.name}_${idx}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#20232C] border border-[#303440] text-[11px] text-[#E6E8EE]"
                >
                  <Paperclip className="w-3 h-3 text-amber-400 shrink-0" />
                  <span className="max-w-[160px] truncate">{file.name}</span>
                  <span className="text-[10px] font-mono text-[#8E95A4]">{formatBytes(file.size)}</span>
                  <button
                    onClick={() => removeAttachedFile(idx)}
                    className="text-[#8E95A4] hover:text-red-400 cursor-pointer"
                    aria-label={`Remove ${file.name}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {running && attachedFiles.length === 0 && uploadPct > 0 && uploadPct < 100 && (
            <div className="h-1.5 bg-[#252932] rounded-full overflow-hidden">
              <div className="h-full bg-amber-500 transition-all" style={{ width: `${uploadPct}%` }} />
            </div>
          )}

          <div className="rounded-xl bg-[#0F1014] border border-[#2C3039] focus-within:border-amber-500 p-2 space-y-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handlePrimarySubmit();
                }
              }}
              rows={2}
              placeholder="Tell AI how to edit your video, or drop clips here... (Enter to send)"
              className="w-full px-2 py-1 bg-transparent text-xs sm:text-sm text-[#F4F6FA] placeholder:text-[#6B7280] focus:outline-none resize-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#1E2129]">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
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
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1D2028] hover:bg-[#272B35] text-[#E6E8EE] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                  Attach
                </button>

                <label className="inline-flex items-center gap-1.5 text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autonomousMode}
                    onChange={(e) => setAutonomousMode(e.target.checked)}
                    className="accent-amber-500 w-3.5 h-3.5"
                  />
                  Auto-Edit
                </label>

                {autonomousMode && (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-[#CBD5E1] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoExport}
                        onChange={(e) => setAutoExport(e.target.checked)}
                        className="accent-amber-500 w-3.5 h-3.5"
                      />
                      Auto-Export
                    </label>
                    <select
                      value={aspectRatio}
                      onChange={(e) => setAspectRatio(e.target.value as 'auto' | '16:9' | '9:16' | '1:1')}
                      className="px-2 py-1 rounded bg-[#181A20] border border-[#2C3039] text-[11px] text-[#E6E8EE]"
                    >
                      <option value="auto">Auto Ratio</option>
                      <option value="16:9">16:9</option>
                      <option value="9:16">9:16</option>
                      <option value="1:1">1:1</option>
                    </select>
                    <select
                      value={resolution}
                      onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '4k')}
                      className="px-2 py-1 rounded bg-[#181A20] border border-[#2C3039] text-[11px] text-[#E6E8EE]"
                    >
                      <option value="720p">720p</option>
                      <option value="1080p">1080p</option>
                      <option value="4k">4K</option>
                    </select>
                    <select
                      value={exportFormat}
                      onChange={(e) => setExportFormat(e.target.value as 'mp4' | 'webm')}
                      className="px-2 py-1 rounded bg-[#181A20] border border-[#2C3039] text-[11px] text-[#E6E8EE]"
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
                disabled={running || (!input.trim() && attachedFiles.length === 0)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0E0F13] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {running ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {uploadPct > 0 && uploadPct < 100 ? `${uploadPct}%` : 'Working'}
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    {autonomousMode || attachedFiles.length > 0 ? 'Run Edit' : 'Plan'}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Right Column: Live Artifact & Preview Panel (Claude Artifacts for Video) */}
      <aside className="lg:w-[340px] xl:w-[390px] bg-[#16181D] border-t lg:border-t-0 lg:border-l border-[#252932] flex flex-col shrink-0">
        <div className="px-2 py-2 border-b border-[#252932] grid grid-cols-3 gap-1">
          {(
            [
              ['preview', 'Preview'],
              ['agents', 'Agents'],
              ['work', 'Saved Work'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setArtifactTab(key)}
              className={`py-1.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                artifactTab === key
                  ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                  : 'text-[#8E95A4] hover:text-[#F4F6FA] hover:bg-[#1E2129] border border-transparent'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {artifactTab === 'preview' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F4F6FA]">Live Video Artifact</span>
                <button
                  onClick={onOpenExport}
                  className="text-[11px] text-amber-400 hover:text-amber-300 cursor-pointer"
                >
                  All Exports
                </button>
              </div>

              {!trackedExport ? (
                <div className="aspect-video rounded-xl bg-[#0F1014] border border-dashed border-[#2E323D] flex flex-col items-center justify-center gap-2 p-5 text-center">
                  <Play className="w-6 h-6 text-[#5B6270]" />
                  <p className="text-xs text-[#8E95A4]">
                    Your edited MP4 video renders and plays inline right here automatically.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {trackedExport.status === 'completed' && token && (
                    <video
                      key={trackedExport.id}
                      src={exportStreamUrl(trackedExport.id, token)}
                      controls
                      playsInline
                      className="w-full rounded-xl bg-black border border-[#2A2E38]"
                    />
                  )}
                  {(trackedExport.status === 'queued' || trackedExport.status === 'rendering') && (
                    <div className="aspect-video rounded-xl bg-[#0F1014] border border-[#2A2E38] flex flex-col items-center justify-center gap-3 p-5">
                      <Loader2 className="w-6 h-6 text-amber-400 animate-spin" />
                      <div className="w-full h-1.5 bg-[#252932] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-amber-500 transition-all duration-300"
                          style={{ width: `${trackedExport.progress}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-[#9AA2B1]">
                        Rendering {trackedExport.format.toUpperCase()} ({trackedExport.progress}%)...
                      </p>
                    </div>
                  )}
                  {trackedExport.status === 'failed' && (
                    <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                      {trackedExport.errorMessage || 'Render failed. Open Deliver to retry.'}
                    </p>
                  )}

                  <div className="p-3 rounded-lg bg-[#111318] border border-[#252932] space-y-2">
                    <p className="text-xs font-medium text-[#F4F6FA] truncate">{trackedExport.title}</p>
                    <p className="text-[10px] font-mono text-[#8E95A4] tabular-nums">
                      {trackedExport.format.toUpperCase()} · {trackedExport.width}×{trackedExport.height} · {trackedExport.status.toUpperCase()}
                      {trackedExport.status === 'completed'
                        ? ` · ${formatDurationShort(trackedExport.durationSec)} · ${formatBytes(trackedExport.outputSizeBytes)}`
                        : ''}
                    </p>
                    {trackedExport.status === 'completed' && (
                      <div className="flex gap-2">
                        <button
                          onClick={() => onDownloadExport(trackedExport.id, trackedExport.format)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0E0F13] text-xs font-semibold cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                        <button
                          onClick={() => onNavigate('video-studio')}
                          className="px-3 py-2 rounded-lg bg-[#222630] hover:bg-[#2E3341] text-xs text-[#E6E8EE] cursor-pointer"
                        >
                          Edit
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {artifactTab === 'agents' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold text-[#F4F6FA]">7 Connected AI Agents</span>
                {running && <span className="text-[10px] font-mono text-amber-400">Live</span>}
              </div>
              {PIPELINE_ORDER.map((agentName, idx) => {
                const ev = stageByAgent.get(agentName);
                const status = ev?.status ?? (running ? 'pending' : 'idle');
                return (
                  <div
                    key={agentName}
                    className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2.5 ${
                      status === 'running'
                        ? 'border-amber-500/50 bg-amber-500/10'
                        : status === 'completed'
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : 'border-[#252932] bg-[#111318]'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">
                      {status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />
                      ) : status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <span className="w-3.5 h-3.5 inline-flex items-center justify-center rounded-full border border-[#3B404E] text-[9px] font-mono text-[#6B7280]">
                          {idx + 1}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[#F4F6FA]">{agentName}</p>
                      <p className="text-[10px] text-[#8E95A4] mt-0.5">
                        {ev?.detail || (running ? 'Queued...' : 'Ready')}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {artifactTab === 'work' && (
            <div className="space-y-3">
              <span className="text-xs font-semibold text-[#F4F6FA]">Saved PostgreSQL Work ({tasks.length})</span>
              {tasks.length === 0 ? (
                <p className="text-xs text-[#7B8291] py-6 text-center">
                  Completed edits, plans, and logs appear here.
                </p>
              ) : (
                tasks.slice(0, 12).map((task) => {
                  const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
                  const diff = (task.resultJson as { timelineDiff?: TimelineDiffSummary } | undefined)?.timelineDiff;
                  return (
                    <div key={task.id} className="p-3 rounded-lg bg-[#111318] border border-[#252932] space-y-2 text-[11px]">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] text-amber-400">
                            #{task.id} · {task.status.toUpperCase()}
                          </p>
                          <p className="text-[#F4F6FA] font-medium truncate">
                            {task.planJson?.summary || task.instruction}
                          </p>
                        </div>
                        {task.status === 'planned' && steps.length > 0 && (
                          <button
                            onClick={() => void executePlan(task)}
                            disabled={executingId === task.id}
                            className="px-2 py-1 rounded bg-amber-500 text-[#0E0F13] text-[10px] font-semibold cursor-pointer shrink-0"
                          >
                            Run
                          </button>
                        )}
                      </div>
                      {diff?.previousTimelineSnapshot && (
                        <button
                          onClick={() => void onRestoreTimeline(diff.previousTimelineSnapshot!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#20232C] hover:bg-[#2B2F3B] text-[10px] text-[#E6E8EE] cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3 text-amber-400" />
                          Restore v{diff.prevVersion}
                        </button>
                      )}
                      {task.status === 'planned' && steps.slice(0, 4).map((st) => (
                        <div key={st.id} className="flex items-start justify-between gap-1 text-[10px] text-[#9AA2B1]">
                          <span className="truncate">{st.description}</span>
                          <button
                            onClick={() => removePlanStep(task, st.id)}
                            className="text-[#6B7280] hover:text-red-400 cursor-pointer shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
