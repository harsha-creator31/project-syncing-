import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onIdTokenChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  ArrowLeft,
  Bot,
  Clapperboard,
  Download,
  FileSearch,
  Film,
  FolderKanban,
  Home,
  Layers,
  Menu,
  Settings,
  Wand2,
  X,
} from 'lucide-react';
import {
  auth,
  authFetch,
  handleRedirectResult,
  isInAppBrowser,
  logOut,
  signInWithGoogle,
} from './lib/firebase.ts';
import type {
  AiConversationMessage,
  AiEditingSession,
  AiTaskRecord,
  ExportJobRecord,
  MediaAsset,
  NavTab,
  ProjectRecord,
  ScriptContradiction,
  ScriptDocument,
  ScriptScene,
  StudioUser,
  SyncRecord,
  TimelineClip,
  TimelineState,
  UserSettings,
} from './types/studio.ts';
import { exportDownloadUrl } from './utils/format.ts';
import { DashboardView } from './components/DashboardView.tsx';
import { MediaLibraryView } from './components/MediaLibraryView.tsx';
import { VideoStudioView } from './components/VideoStudioView.tsx';
import { MulticamView } from './components/MulticamView.tsx';
import { ScriptIntelligenceView } from './components/ScriptIntelligenceView.tsx';
import {
  AiStudioAssistantView,
  type PipelineStageEvent,
} from './components/AiStudioAssistantView.tsx';
import {
  ExportsView,
  SettingsView,
} from './components/ExportsAndProjectsView.tsx';
import { ProjectManagerEntryView } from './components/ProjectManagerEntryView.tsx';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'projects', label: 'Project Manager', icon: FolderKanban },
  { id: 'dashboard', label: 'Dashboard', icon: Home },
  { id: 'media-library', label: 'Media Library', icon: Clapperboard },
  { id: 'ai-editor', label: 'AI Auto Editor', icon: Wand2 },
  { id: 'video-studio', label: 'Video Studio', icon: Film },
  { id: 'multicam', label: 'Multicam Editor', icon: Layers },
  { id: 'script-intel', label: 'Script Intelligence', icon: FileSearch },
  { id: 'ai-assistant', label: 'AI Assistant', icon: Bot },
  { id: 'exports', label: 'Export History', icon: Download },
  { id: 'settings', label: 'Account & Settings', icon: Settings },
];

const DAVINCI_DOCK_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'media-library', label: 'Media', icon: Clapperboard },
  { id: 'ai-editor', label: 'Auto AI', icon: Wand2 },
  { id: 'video-studio', label: 'Edit', icon: Film },
  { id: 'multicam', label: 'Multicam', icon: Layers },
  { id: 'script-intel', label: 'Scripts', icon: FileSearch },
  { id: 'exports', label: 'Deliver', icon: Download },
];

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [idToken, setIdToken] = useState('');
  const [studioUser, setStudioUser] = useState<StudioUser | null>(null);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash.replace('#', '') : '';
    return NAV_ITEMS.some((i) => i.id === hash) ? (hash as NavTab) : 'projects';
  });
  const [tabHistory, setTabHistory] = useState<NavTab[]>([]);
  const tabHistoryRef = useRef<NavTab[]>([]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [dbConnected, setDbConnected] = useState(false);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);

  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [timeline, setTimeline] = useState<TimelineState | null>(null);
  const [undoStack, setUndoStack] = useState<TimelineState[]>([]);
  const [redoStack, setRedoStack] = useState<TimelineState[]>([]);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved'>('saved');

  const [syncRecords, setSyncRecords] = useState<SyncRecord[]>([]);
  const [scriptDocs, setScriptDocs] = useState<ScriptDocument[]>([]);
  const [scriptScenes, setScriptScenes] = useState<ScriptScene[]>([]);
  const [contradictions, setContradictions] = useState<ScriptContradiction[]>([]);
  const [aiMessages, setAiMessages] = useState<AiConversationMessage[]>([]);
  const [aiSessions, setAiSessions] = useState<AiEditingSession[]>([]);
  const [aiTasks, setAiTasks] = useState<AiTaskRecord[]>([]);
  const [pipelineStages, setPipelineStages] = useState<PipelineStageEvent[]>([]);
  const [exportsList, setExportsList] = useState<ExportJobRecord[]>([]);
  const [starterLoading, setStarterLoading] = useState(false);
  const [dataError, setDataError] = useState('');

  const autosaveTimerRef = useRef<number | null>(null);
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    tabHistoryRef.current = tabHistory;
  }, [tabHistory]);

  // Global drag-and-drop safety guard: never let the browser navigate full-screen
  // to a dropped local file if the user misses an upload dropzone by a few pixels.
  useEffect(() => {
    const preventNavigation = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener('dragover', preventNavigation, false);
    window.addEventListener('drop', preventNavigation, false);
    return () => {
      window.removeEventListener('dragover', preventNavigation, false);
      window.removeEventListener('drop', preventNavigation, false);
    };
  }, []);

  // Probe PostgreSQL health so the DaVinci Project Manager shows live DB status
  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((r) => r.json())
      .then((d: { ok?: boolean; database?: string }) => {
        if (active) setDbConnected(Boolean(d.ok && d.database === 'connected'));
      })
      .catch(() => {
        if (active) setDbConnected(false);
      });
    return () => {
      active = false;
    };
  }, [fbUser]);

  // Navigate with browser history support so phone/browser Back button stays inside the app
  const navigateTo = useCallback((nextTab: NavTab, options?: { replace?: boolean }) => {
    setMobileNavOpen(false);
    setActiveTab((prev) => {
      if (prev === nextTab) return prev;
      if (!options?.replace) {
        setTabHistory((h) => [...h.slice(-19), prev]);
        try {
          window.history.pushState({ appGuard: true, tab: nextTab }, '', `#${nextTab}`);
        } catch {
          // ignore restricted history environments
        }
      } else {
        try {
          window.history.replaceState({ appGuard: true, tab: nextTab }, '', `#${nextTab}`);
        } catch {
          // ignore
        }
      }
      return nextTab;
    });
  }, []);

  const goBack = useCallback(() => {
    setMobileNavOpen(false);
    setTabHistory((prev) => {
      if (prev.length > 0) {
        const target = prev[prev.length - 1];
        setActiveTab(target);
        try {
          window.history.pushState({ appGuard: true, tab: target }, '', `#${target}`);
        } catch {
          // ignore
        }
        return prev.slice(0, -1);
      }
      setActiveTab('projects');
      try {
        window.history.pushState({ appGuard: true, tab: 'projects' }, '', '#projects');
      } catch {
        // ignore
      }
      return [];
    });
  }, []);

  // Persistent SPA history sentinel: pressing Back on phone/browser steps back inside
  // the app or returns to Project Manager instead of closing the website.
  useEffect(() => {
    try {
      window.history.replaceState({ appRoot: true, tab: 'projects' }, '', '#projects');
      window.history.pushState({ appGuard: true, tab: activeTab }, '', `#${activeTab}`);
    } catch {
      // ignore
    }
    const handlePopState = (ev: PopStateEvent) => {
      const state = ev.state as { appRoot?: boolean; appGuard?: boolean; tab?: string } | null;
      if (state?.appRoot || !state) {
        const prevHist = tabHistoryRef.current;
        if (prevHist.length > 0) {
          const target = prevHist[prevHist.length - 1];
          setTabHistory(prevHist.slice(0, -1));
          setActiveTab(target);
          setMobileNavOpen(false);
          try {
            window.history.pushState({ appGuard: true, tab: target }, '', `#${target}`);
          } catch {
            // ignore
          }
          return;
        }
        setActiveTab('projects');
        setMobileNavOpen(false);
        try {
          window.history.pushState({ appGuard: true, tab: 'projects' }, '', '#projects');
        } catch {
          // ignore
        }
        return;
      }
      const candidate = state.tab || window.location.hash.replace('#', '') || 'projects';
      if (NAV_ITEMS.some((i) => i.id === candidate)) {
        setActiveTab(candidate as NavTab);
        setMobileNavOpen(false);
      } else {
        setActiveTab('projects');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle mobile redirect sign-in completion & keep Firebase ID token fresh
  useEffect(() => {
    let active = true;
    void handleRedirectResult().catch((err) => {
      if (active) {
        setAuthError(err instanceof Error ? err.message : 'Mobile sign-in redirect failed');
      }
    });

    const unsub = onIdTokenChanged(auth, async (user) => {
      if (!active) return;
      setFbUser(user);
      if (user) {
        try {
          const tok = await user.getIdToken();
          if (active) setIdToken(tok);
          const meRes = await authFetch('/api/auth/me');
          if (meRes.ok) {
            const data = (await meRes.json()) as { user: StudioUser };
            if (active) setStudioUser(data.user);
          } else {
            const errBody = (await meRes.json().catch(() => ({}))) as { error?: string };
            if (active) setDataError(errBody.error || 'Could not load profile from database.');
          }
        } catch (err) {
          console.error('Session bootstrap error:', err);
          if (active) {
            setDataError(err instanceof Error ? err.message : 'Database connection error.');
          }
        }
      } else {
        setIdToken('');
        setStudioUser(null);
      }
      if (active) setAuthLoading(false);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const loadProjects = useCallback(async () => {
    if (!fbUser) return;
    const res = await authFetch('/api/projects');
    if (!res.ok) {
      setDbConnected(false);
      return;
    }
    const data = (await res.json()) as { projects: ProjectRecord[]; database?: string };
    if (data.database === 'postgresql-connected') setDbConnected(true);
    let list = data.projects;
    if (list.length === 0) {
      const createdRes = await authFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Studio Production 01',
          description: 'Unified Video Editing & Script Continuity workspace',
          workspaceType: 'unified',
        }),
      });
      if (createdRes.ok) {
        const created = (await createdRes.json()) as { project: ProjectRecord };
        list = [created.project];
      }
    }
    setProjects(list);
    setActiveProjectId((prev) => (prev && list.some((p) => p.id === prev) ? prev : list[0]?.id ?? null));
  }, [fbUser]);

  const loadProjectData = useCallback(
    async (projectId: number) => {
      if (!fbUser) return;
      const [mediaRes, tlRes, scriptRes, aiRes, expRes] = await Promise.all([
        authFetch(`/api/projects/${projectId}/media`),
        authFetch(`/api/projects/${projectId}/timeline`),
        authFetch(`/api/projects/${projectId}/scripts`),
        authFetch(`/api/projects/${projectId}/ai/history`),
        authFetch(`/api/projects/${projectId}/exports`),
      ]);

      if (mediaRes.ok) {
        const d = (await mediaRes.json()) as { assets: MediaAsset[] };
        setAssets(d.assets);
      }
      if (tlRes.ok) {
        const d = (await tlRes.json()) as { timeline: TimelineState; syncRecords: SyncRecord[] };
        setTimeline(d.timeline);
        setSyncRecords(d.syncRecords);
        setUndoStack([]);
        setRedoStack([]);
        setSaveStatus('saved');
      }
      if (scriptRes.ok) {
        const d = (await scriptRes.json()) as {
          documents: ScriptDocument[];
          scenes: ScriptScene[];
          contradictions: ScriptContradiction[];
        };
        setScriptDocs(d.documents);
        setScriptScenes(d.scenes);
        setContradictions(d.contradictions);
      }
      if (aiRes.ok) {
        const d = (await aiRes.json()) as {
          messages: AiConversationMessage[];
          sessions?: AiEditingSession[];
          tasks: AiTaskRecord[];
        };
        setAiMessages(d.messages);
        setAiSessions(d.sessions ?? []);
        setAiTasks(d.tasks);
      }
      if (expRes.ok) {
        const d = (await expRes.json()) as { exports: ExportJobRecord[] };
        setExportsList(d.exports);
      }
    },
    [fbUser],
  );

  useEffect(() => {
    if (fbUser) {
      void loadProjects();
    }
  }, [fbUser, loadProjects]);

  useEffect(() => {
    if (fbUser && activeProjectId) {
      void loadProjectData(activeProjectId);
    }
  }, [fbUser, activeProjectId, loadProjectData]);

  // WebSocket live export progress & multi-agent pipeline listener
  useEffect(() => {
    if (!fbUser) return;
    let ws: WebSocket | null = null;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      ws.onerror = () => {
        // HTTP polling fallback handles live updates smoothly if WS drops
      };
      ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          type: string;
          jobId?: number;
          projectId?: number;
          progress?: number;
          status?: ExportJobRecord['status'];
          errorMessage?: string;
          agent?: string;
          detail?: string;
          stepIndex?: number;
          totalSteps?: number;
          timestamp?: string;
        };
        if (
          msg.type === 'agent_pipeline_step' &&
          msg.projectId === activeProjectId &&
          msg.agent
        ) {
          const stepEvent: PipelineStageEvent = {
            agent: msg.agent,
            status: (msg.status as unknown as PipelineStageEvent['status']) || 'running',
            detail: msg.detail || '',
            stepIndex: msg.stepIndex ?? 0,
            totalSteps: msg.totalSteps ?? 7,
            timestamp: msg.timestamp || new Date().toISOString(),
          };
          setPipelineStages((prev) => {
            const filtered = prev.filter((s) => s.agent !== stepEvent.agent);
            return [...filtered, stepEvent];
          });
        }
        if (
          (msg.type === 'task_completed' || msg.type === 'task_failed') &&
          msg.projectId === activeProjectId
        ) {
          void Promise.all([loadProjectData(activeProjectId), loadProjects()]);
        }
        if (
          (msg.type === 'export_progress' ||
            msg.type === 'export_completed' ||
            msg.type === 'export_failed') &&
          msg.jobId
        ) {
          setExportsList((prev) =>
            prev.map((j) =>
              j.id === msg.jobId
                ? {
                    ...j,
                    status: msg.status ?? j.status,
                    progress: msg.progress ?? j.progress,
                    errorMessage: msg.errorMessage ?? j.errorMessage,
                  }
                : j,
            ),
          );
          if ((msg.type === 'export_completed' || msg.type === 'export_failed') && activeProjectId) {
            void authFetch(`/api/projects/${activeProjectId}/exports`).then(async (r) => {
              if (r.ok) {
                const d = (await r.json()) as { exports: ExportJobRecord[] };
                setExportsList(d.exports);
              }
            });
          }
        }
      } catch {
        // ignore malformed ws message
      }
      };
    } catch {
      // WebSocket unavailable; HTTP polling fallback keeps UI live
    }
    return () => {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [fbUser, activeProjectId, loadProjectData, loadProjects]);

  const persistTimeline = useCallback(
    async (tl: TimelineState) => {
      if (!activeProjectId) return;
      setSaveStatus('saving');
      try {
        const res = await authFetch(`/api/projects/${activeProjectId}/timeline`, {
          method: 'PUT',
          body: JSON.stringify({ timeline: tl }),
        });
        if (res.ok) {
          setSaveStatus('saved');
        }
      } catch {
        setSaveStatus('unsaved');
      }
    },
    [activeProjectId],
  );

  const handleUpdateTimeline = useCallback(
    (next: TimelineState, pushUndo = true) => {
      if (pushUndo && timeline) {
        setUndoStack((prev) => [...prev.slice(-24), timeline]);
        setRedoStack([]);
      }
      setTimeline(next);
      setSaveStatus('unsaved');

      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      if (studioUser?.settingsJson?.autosaveEnabled !== false) {
        autosaveTimerRef.current = window.setTimeout(() => {
          void persistTimeline(next);
        }, 900);
      }
    },
    [timeline, persistTimeline, studioUser?.settingsJson?.autosaveEnabled],
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0 || !timeline) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, timeline]);
    setTimeline(prev);
    void persistTimeline(prev);
  }, [undoStack, timeline, persistTimeline]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0 || !timeline) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, timeline]);
    setTimeline(next);
    void persistTimeline(next);
  }, [redoStack, timeline, persistTimeline]);

  const handleAddAssetToTimeline = (asset: MediaAsset) => {
    if (!timeline) return;
    const prefType = asset.mediaType === 'audio' ? 'audio' : 'video';
    const track =
      timeline.tracks.find((t) => t.trackType === prefType) || timeline.tracks[0];
    if (!track) return;
    const start = timeline.clips
      .filter((c) => c.trackId === track.id)
      .reduce((m, c) => Math.max(m, c.endSec), 0);
    const dur = Math.max(1, asset.durationSec || 5);
    const clip: TimelineClip = {
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      trackId: track.id,
      assetId: asset.id,
      clipType: asset.mediaType,
      label: asset.cameraLabel ? `${asset.cameraLabel} · ${asset.originalName}` : asset.originalName,
      startSec: Math.round(start * 100) / 100,
      endSec: Math.round((start + dur) * 100) / 100,
      sourceInSec: 0,
      sourceOutSec: dur,
      speed: 1,
      volume: 1,
      fadeInSec: 0,
      fadeOutSec: 0,
      opacity: 1,
      scale: 1,
      posX: 0,
      posY: 0,
      rotation: 0,
      brightness: 0,
      contrast: 1,
      saturation: 1,
      transitionIn: 'none',
      transitionOut: 'none',
      textContent: '',
      cameraAngle: asset.cameraLabel || '',
    };
    const nextClips = [...timeline.clips, clip];
    const maxDur = Math.max(1, nextClips.reduce((m, c) => Math.max(m, c.endSec), 0));
    handleUpdateTimeline({ ...timeline, clips: nextClips, durationSec: maxDur }, true);
    navigateTo('video-studio');
  };

  const handleLoadStarterKit = async (projectIdOverride?: number) => {
    const targetId = projectIdOverride ?? activeProjectId;
    if (!targetId) return;
    setActiveProjectId(targetId);
    setStarterLoading(true);
    try {
      const res = await authFetch(`/api/projects/${targetId}/starter-kit`, {
        method: 'POST',
      });
      if (res.ok) {
        await Promise.all([loadProjectData(targetId), loadProjects()]);
        if (projectIdOverride) navigateTo('ai-editor');
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setDataError(d.error || 'Failed to generate starter studio kit');
      }
    } finally {
      setStarterLoading(false);
    }
  };

  const handleDownloadExport = async (jobId: number, format: 'mp4' | 'webm' = 'mp4') => {
    const freshToken = auth.currentUser ? await auth.currentUser.getIdToken() : idToken;
    const link = document.createElement('a');
    link.href = exportDownloadUrl(jobId, freshToken);
    link.download = `export_${jobId}.${format}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleGoogleSignIn = async (preferRedirect = false) => {
    setAuthError('');
    setSigningIn(true);
    try {
      const res = await signInWithGoogle({ preferRedirect });
      if (res === 'redirecting') {
        // Browser will navigate away to Google sign-in
        return;
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#0B0D11] flex items-center justify-center text-sm text-[#94A3B8]">
        Loading AI Creative Studio...
      </div>
    );
  }

  if (!fbUser) {
    const inAppBrowser = isInAppBrowser();
    return (
      <div className="min-h-screen bg-[#0B0D11] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-4xl w-full grid grid-cols-1 md:grid-cols-12 rounded-2xl overflow-hidden border border-[#232836] bg-[#11141B]">
          <div className="md:col-span-6 p-6 sm:p-10 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <p className="text-xs font-medium text-amber-400">AI Creative Studio</p>
              <h1 className="text-2xl sm:text-3xl font-semibold text-[#F1F5F9] tracking-tight text-balance">
                Video Editing & Script Intelligence
              </h1>
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                Sign in with your Google account to create projects, upload clips or scripts with a single prompt, and let connected AI agents automatically edit, audit, and render MP4 exports.
              </p>
            </div>

            <div className="space-y-3">
              {inAppBrowser && (
                <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                  You appear to be using an in-app browser. If Google blocks sign-in, open this URL in Chrome or Safari.
                </p>
              )}
              {authError && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                  {authError}
                </p>
              )}
              <button
                onClick={() => void handleGoogleSignIn(false)}
                disabled={signingIn}
                className="w-full py-3 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
              >
                {signingIn ? 'Opening Google Sign-In...' : 'Sign in with Google'}
              </button>
              <button
                onClick={() => void handleGoogleSignIn(true)}
                disabled={signingIn}
                className="w-full py-2.5 px-5 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-[#E6EAF0] text-xs font-medium transition-colors cursor-pointer disabled:opacity-60"
              >
                Mobile Redirect Sign-In (Recommended if popup fails)
              </button>
            </div>
          </div>

          <div className="md:col-span-6 min-h-[200px] sm:min-h-[240px] relative bg-[#07090C]">
            <img
              src="/src/assets/images/studio_suite_banner_1797582243997.jpg"
              alt="AI Creative Studio workstation"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0D11] text-[#E6EAF0] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 bg-[#0E1117] border-r border-[#1E2330] z-40">
        <div className="h-14 px-5 flex items-center border-b border-[#1E2330]">
          <span className="font-display font-semibold text-base text-[#F1F5F9] whitespace-nowrap">
            AI Creative Studio
          </span>
        </div>

        {/* Active Project Selector */}
        <div className="px-3 py-3 border-b border-[#1E2330]">
          <label className="block text-[11px] text-[#64748B] px-1 mb-1">Active Project</label>
          <select
            value={activeProjectId ?? ''}
            onChange={(e) => setActiveProjectId(Number(e.target.value))}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#161A23] border border-[#232836] text-xs text-[#E6EAF0] truncate"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                onClick={() => navigateTo(id)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#161A23]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#1E2330] flex items-center gap-2.5">
          <img
            src={studioUser?.photoUrl || '/src/assets/images/avatar_studio_user_1797582245029.jpg'}
            alt={studioUser?.displayName || fbUser.email || 'User'}
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-full object-cover border border-[#2B3345] shrink-0"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#E6EAF0] truncate">
              {studioUser?.displayName || fbUser.displayName || 'Creator'}
            </p>
            <p className="text-[11px] text-[#64748B] truncate">{fbUser.email}</p>
          </div>
        </div>
      </aside>

      {/* Mobile Top Bar with Back Button */}
      <header className="lg:hidden sticky top-0 z-40 h-14 px-3 bg-[#141519] border-b border-[#2A2D35] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {activeTab !== 'projects' && (
            <button
              onClick={goBack}
              className="p-2 rounded-lg bg-[#1C1E24] text-[#E6EAF0] hover:text-amber-300 cursor-pointer shrink-0"
              aria-label="Go back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => navigateTo('projects')}
            className="font-display font-semibold text-sm text-[#F1F5F9] whitespace-nowrap truncate cursor-pointer"
          >
            AI Creative Studio
          </button>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <select
            value={activeProjectId ?? ''}
            onChange={(e) => setActiveProjectId(Number(e.target.value))}
            className="max-w-[120px] px-2 py-1.5 rounded bg-[#161A23] border border-[#232836] text-xs text-[#E6EAF0]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            onClick={() => setMobileNavOpen((o) => !o)}
            className="p-2 rounded-lg bg-[#161A23] text-[#E6EAF0] cursor-pointer"
            aria-label="Toggle navigation"
          >
            {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="lg:hidden fixed inset-x-0 top-14 bottom-16 bg-[#0E1117] z-50 p-4 overflow-y-auto space-y-1">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => navigateTo(id)}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium cursor-pointer ${
                activeTab === id
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'text-[#94A3B8] hover:bg-[#161A23]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 lg:pl-60 min-w-0 pb-20">
        <div className="p-4 sm:p-6 max-w-[1600px] mx-auto space-y-4">
          {/* Consistent Back / Projects bar on every workspace sub-page */}
          {activeTab !== 'projects' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23262E]">
              <div className="flex items-center gap-2">
                <button
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1C1E24] hover:bg-[#252830] border border-[#2F333E] text-xs font-medium text-[#E6EAF0] cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5 text-amber-400" />
                  Back
                </button>
                <button
                  onClick={() => navigateTo('projects')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141519] hover:bg-[#1C1E24] border border-[#262932] text-xs text-[#9AA2B1] hover:text-[#F1F5F9] cursor-pointer"
                >
                  <FolderKanban className="w-3.5 h-3.5" />
                  Projects
                </button>
              </div>
              <span className="text-xs text-[#7B8291]">
                {activeProject ? `${activeProject.name} · ` : ''}
                {NAV_ITEMS.find((i) => i.id === activeTab)?.label}
              </span>
            </div>
          )}

          {dataError && (
            <div className="px-4 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center justify-between gap-3">
              <span>{dataError}</span>
              <button
                onClick={() => {
                  setDataError('');
                  void loadProjects();
                  if (activeProjectId) void loadProjectData(activeProjectId);
                }}
                className="px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-200 font-medium cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {activeTab === 'dashboard' && (
            <DashboardView
              projects={projects}
              activeProject={activeProject}
              assets={assets}
              exportsList={exportsList}
              scriptDocs={scriptDocs}
              contradictions={contradictions}
              aiTasks={aiTasks}
              starterLoading={starterLoading}
              onSelectProject={(id) => setActiveProjectId(id)}
              onCreateProject={() => navigateTo('projects')}
              onNavigate={(tab) => navigateTo(tab)}
              onLoadStarterKit={handleLoadStarterKit}
              onDownloadExport={handleDownloadExport}
            />
          )}

          {activeTab === 'media-library' && activeProjectId && (
            <MediaLibraryView
              projectId={activeProjectId}
              token={idToken}
              assets={assets}
              onRefresh={async () => {
                const res = await authFetch(`/api/projects/${activeProjectId}/media`);
                if (res.ok) {
                  const d = (await res.json()) as { assets: MediaAsset[] };
                  setAssets(d.assets);
                }
                void loadProjects();
              }}
              onAddClipToTimeline={handleAddAssetToTimeline}
              authFetch={authFetch}
            />
          )}

          {activeTab === 'video-studio' && activeProject && timeline && (
            <VideoStudioView
              project={activeProject}
              token={idToken}
              assets={assets}
              timeline={timeline}
              saveStatus={saveStatus}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUpdateTimeline={handleUpdateTimeline}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSaveNow={() => void persistTimeline(timeline)}
              onOpenExport={() => navigateTo('exports')}
              onOpenAiAssistant={() => navigateTo('ai-editor')}
              onChangeAspectRatio={async (ratio) => {
                const res = await authFetch(`/api/projects/${activeProject.id}`, {
                  method: 'PUT',
                  body: JSON.stringify({ aspectRatio: ratio }),
                });
                if (res.ok) {
                  setProjects((prev) =>
                    prev.map((p) => (p.id === activeProject.id ? { ...p, aspectRatio: ratio } : p)),
                  );
                }
              }}
            />
          )}

          {activeTab === 'multicam' && activeProjectId && timeline && (
            <MulticamView
              projectId={activeProjectId}
              token={idToken}
              assets={assets}
              timeline={timeline}
              syncRecords={syncRecords}
              authFetch={authFetch}
              onRefreshSync={async () => {
                const res = await authFetch(`/api/projects/${activeProjectId}/timeline`);
                if (res.ok) {
                  const d = (await res.json()) as { syncRecords: SyncRecord[] };
                  setSyncRecords(d.syncRecords);
                }
              }}
              onUpdateTimeline={handleUpdateTimeline}
              onOpenExport={() => navigateTo('exports')}
            />
          )}

          {(activeTab === 'ai-editor' || activeTab === 'ai-assistant') && activeProjectId && (
            <AiStudioAssistantView
              projectId={activeProjectId}
              mode={activeTab}
              token={idToken}
              assets={assets}
              exportsList={exportsList}
              messages={aiMessages}
              sessions={aiSessions}
              tasks={aiTasks}
              pipelineStages={pipelineStages}
              authFetch={authFetch}
              onRefreshAi={async () => {
                await Promise.all([loadProjectData(activeProjectId), loadProjects()]);
              }}
              onDeleteSession={async (sessionId) => {
                const res = await authFetch(
                  `/api/projects/${activeProjectId}/ai/sessions/${encodeURIComponent(sessionId)}`,
                  { method: 'DELETE' },
                );
                if (res.ok) {
                  await loadProjectData(activeProjectId);
                }
              }}
              onTimelineExecuted={(tl) => setTimeline(tl)}
              onRestoreTimeline={async (snapshot) => {
                setTimeline(snapshot);
                await persistTimeline(snapshot);
                await loadProjects();
              }}
              onExportQueued={(job) => {
                setExportsList((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                void loadProjects();
              }}
              onDownloadExport={handleDownloadExport}
              onClearPipeline={() => setPipelineStages([])}
              onNavigate={(tab) => navigateTo(tab)}
              onOpenExport={() => navigateTo('exports')}
            />
          )}

          {activeTab === 'script-intel' && activeProjectId && (
            <ScriptIntelligenceView
              projectId={activeProjectId}
              token={idToken}
              documents={scriptDocs}
              scenes={scriptScenes}
              contradictions={contradictions}
              authFetch={authFetch}
              onRefresh={async () => {
                const res = await authFetch(`/api/projects/${activeProjectId}/scripts`);
                if (res.ok) {
                  const d = (await res.json()) as {
                    documents: ScriptDocument[];
                    scenes: ScriptScene[];
                    contradictions: ScriptContradiction[];
                  };
                  setScriptDocs(d.documents);
                  setScriptScenes(d.scenes);
                  setContradictions(d.contradictions);
                }
                void loadProjects();
              }}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectManagerEntryView
              projects={projects}
              activeProjectId={activeProjectId}
              token={idToken}
              dbConnected={dbConnected}
              onSelectProject={(id) => setActiveProjectId(id)}
              onOpenProject={(id, targetTab) => {
                setActiveProjectId(id);
                navigateTo(targetTab);
              }}
              onCreateProject={async (payload) => {
                const res = await authFetch('/api/projects', {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                if (!res.ok) {
                  const err = (await res.json().catch(() => ({}))) as { error?: string };
                  throw new Error(err.error || 'Failed to create project');
                }
                const d = (await res.json()) as { project: ProjectRecord };
                await loadProjects();
                setActiveProjectId(d.project.id);
              }}
              onRenameProject={async (id, name) => {
                const res = await authFetch(`/api/projects/${id}`, {
                  method: 'PUT',
                  body: JSON.stringify({ name }),
                });
                if (res.ok) await loadProjects();
              }}
              onDuplicateProject={async (id) => {
                const res = await authFetch(`/api/projects/${id}/duplicate`, {
                  method: 'POST',
                });
                if (res.ok) {
                  const d = (await res.json()) as { project: ProjectRecord };
                  await loadProjects();
                  setActiveProjectId(d.project.id);
                }
              }}
              onDeleteProject={async (id) => {
                await authFetch(`/api/projects/${id}`, { method: 'DELETE' });
                await loadProjects();
              }}
              onLoadStarterKitForProject={handleLoadStarterKit}
            />
          )}

          {activeTab === 'exports' && (
            <ExportsView
              project={activeProject}
              token={idToken}
              exportsList={exportsList}
              authFetch={authFetch}
              onRefreshExports={async () => {
                if (!activeProjectId) return;
                const res = await authFetch(`/api/projects/${activeProjectId}/exports`);
                if (res.ok) {
                  const d = (await res.json()) as { exports: ExportJobRecord[] };
                  setExportsList(d.exports);
                }
                void loadProjects();
              }}
              onDownloadExport={handleDownloadExport}
            />
          )}

          {activeTab === 'settings' && studioUser && (
            <SettingsView
              user={studioUser}
              onSaveSettings={async (settings: UserSettings, displayName: string) => {
                const res = await authFetch('/api/auth/settings', {
                  method: 'PUT',
                  body: JSON.stringify({ settings, displayName }),
                });
                if (res.ok) {
                  const d = (await res.json()) as { user: StudioUser };
                  setStudioUser(d.user);
                }
              }}
              onSignOut={() => void logOut()}
              onDeleteAccount={async () => {
                const res = await authFetch('/api/auth/account', { method: 'DELETE' });
                if (!res.ok) {
                  const err = (await res.json().catch(() => ({}))) as { error?: string };
                  throw new Error(err.error || 'Could not delete account data');
                }
                setProjects([]);
                setActiveProjectId(null);
                setAssets([]);
                setTimeline(null);
                setScriptDocs([]);
                setScriptScenes([]);
                setContradictions([]);
                setAiMessages([]);
                setAiSessions([]);
                setAiTasks([]);
                setExportsList([]);
                setStudioUser(null);
                await logOut();
              }}
            />
          )}
        </div>
      </main>

      {/* DaVinci Resolve–style Bottom Page Switcher Dock (Desktop + Mobile) */}
      <nav className="fixed bottom-0 inset-x-0 lg:left-60 z-40 h-14 bg-[#141519]/95 backdrop-blur border-t border-[#2A2D35] flex items-center justify-center px-1 sm:px-4">
        <div className="flex items-center justify-between sm:justify-center gap-0.5 sm:gap-1.5 w-full max-w-3xl">
          {DAVINCI_DOCK_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                onClick={() => navigateTo(id)}
                className={`flex-1 sm:flex-none flex flex-col items-center justify-center gap-0.5 px-1.5 sm:px-4 py-1.5 rounded-lg text-[10px] sm:text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                    : 'text-[#8E95A4] hover:text-[#F1F5F9] hover:bg-[#1E2027] border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
