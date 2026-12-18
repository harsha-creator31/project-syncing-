import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Copy,
  Download,
  Film,
  Lock,
  Magnet,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  SkipBack,
  Sliders,
  Sparkles,
  Subtitles,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import type {
  MediaAsset,
  ProjectRecord,
  TimelineClip,
  TimelineState,
  TimelineTrack,
} from '../types/studio.ts';
import { formatTimecode, mediaStreamUrl, mediaThumbUrl } from '../utils/format.ts';

interface VideoStudioViewProps {
  project: ProjectRecord;
  token: string;
  assets: MediaAsset[];
  timeline: TimelineState;
  saveStatus: 'saved' | 'saving' | 'unsaved';
  canUndo: boolean;
  canRedo: boolean;
  onUpdateTimeline: (next: TimelineState, pushUndo?: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSaveNow: () => void;
  onOpenExport: () => void;
  onOpenAiAssistant: () => void;
  onChangeAspectRatio: (ratio: '16:9' | '9:16' | '1:1') => void;
}

export const VideoStudioView: React.FC<VideoStudioViewProps> = ({
  project,
  token,
  assets,
  timeline,
  saveStatus,
  canUndo,
  canRedo,
  onUpdateTimeline,
  onUndo,
  onRedo,
  onSaveNow,
  onOpenExport,
  onOpenAiAssistant,
  onChangeAspectRatio,
}) => {
  const [leftTab, setLeftTab] = useState<'media' | 'titles' | 'transitions' | 'color'>('media');
  const [selectedClipId, setSelectedClipId] = useState<string | null>(
    timeline.clips[0]?.id ?? null,
  );
  const [clipboardClip, setClipboardClip] = useState<TimelineClip | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(timeline.playheadSec || 0);
  const [snapping, setSnapping] = useState(true);
  const [zoom, setZoom] = useState(timeline.zoomLevel || 1);

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);

  // Dragging state for moving or trimming clips
  const dragStateRef = useRef<{
    mode: 'move' | 'trim-left' | 'trim-right';
    clipId: string;
    startX: number;
    origStart: number;
    origEnd: number;
    origSrcIn: number;
    origSrcOut: number;
  } | null>(null);

  const pxPerSec = 42 * zoom;
  const totalDuration = Math.max(
    15,
    timeline.durationSec || 0,
    timeline.clips.reduce((m, c) => Math.max(m, c.endSec + 2), 15),
  );

  const assetMap = useMemo(() => {
    const m = new Map<number, MediaAsset>();
    assets.forEach((a) => m.set(a.id, a));
    return m;
  }, [assets]);

  const selectedClip = useMemo(
    () => timeline.clips.find((c) => c.id === selectedClipId) ?? null,
    [timeline.clips, selectedClipId],
  );

  const tracksById = useMemo(() => {
    const m = new Map<string, TimelineTrack>();
    timeline.tracks.forEach((t) => m.set(t.id, t));
    return m;
  }, [timeline.tracks]);

  // Active clips at playhead
  const activeVisualClip = useMemo(() => {
    return timeline.clips
      .filter((c) => {
        const t = tracksById.get(c.trackId);
        if (t?.muted) return false;
        return (
          (c.clipType === 'video' || c.clipType === 'image') &&
          playhead >= c.startSec &&
          playhead <= c.endSec
        );
      })
      .sort((a, b) => {
        const ta = tracksById.get(a.trackId)?.orderIndex ?? 0;
        const tb = tracksById.get(b.trackId)?.orderIndex ?? 0;
        return tb - ta;
      })[0];
  }, [timeline.clips, tracksById, playhead]);

  const activeTitleClips = useMemo(
    () =>
      timeline.clips.filter(
        (c) => c.clipType === 'title' && playhead >= c.startSec && playhead <= c.endSec,
      ),
    [timeline.clips, playhead],
  );

  const activeSubtitleClips = useMemo(
    () =>
      timeline.clips.filter(
        (c) => c.clipType === 'subtitle' && playhead >= c.startSec && playhead <= c.endSec,
      ),
    [timeline.clips, playhead],
  );

  const activeAudioClip = useMemo(() => {
    return timeline.clips.find((c) => {
      const t = tracksById.get(c.trackId);
      if (t?.muted) return false;
      return c.clipType === 'audio' && playhead >= c.startSec && playhead <= c.endSec;
    });
  }, [timeline.clips, tracksById, playhead]);

  const activeVisualAsset = activeVisualClip?.assetId
    ? assetMap.get(activeVisualClip.assetId) ?? null
    : null;
  const activeAudioAsset = activeAudioClip?.assetId
    ? assetMap.get(activeAudioClip.assetId) ?? null
    : null;

  // Playback animation loop
  useEffect(() => {
    if (!isPlaying) return;
    let lastTs = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      setPlayhead((prev) => {
        const next = prev + dt;
        const maxEnd = Math.max(5, timeline.clips.reduce((m, c) => Math.max(m, c.endSec), 5));
        if (next >= maxEnd) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, timeline.clips]);

  // Sync HTML5 video/audio elements with playhead
  useEffect(() => {
    const vid = videoRef.current;
    if (vid && activeVisualClip && activeVisualAsset?.mediaType === 'video') {
      const targetMediaTime =
        activeVisualClip.sourceInSec +
        (playhead - activeVisualClip.startSec) * (activeVisualClip.speed || 1);
      if (Math.abs(vid.currentTime - targetMediaTime) > 0.35) {
        vid.currentTime = Math.max(0, targetMediaTime);
      }
      vid.playbackRate = Math.max(0.25, Math.min(4, activeVisualClip.speed || 1));
      vid.volume = Math.max(0, Math.min(1, activeVisualClip.volume ?? 1));
      if (isPlaying && vid.paused) {
        void vid.play().catch(() => {});
      } else if (!isPlaying && !vid.paused) {
        vid.pause();
      }
    } else if (vid && !vid.paused) {
      vid.pause();
    }

    const aud = audioRef.current;
    if (aud && activeAudioClip && activeAudioAsset) {
      const targetAudTime =
        activeAudioClip.sourceInSec +
        (playhead - activeAudioClip.startSec) * (activeAudioClip.speed || 1);
      if (Math.abs(aud.currentTime - targetAudTime) > 0.35) {
        aud.currentTime = Math.max(0, targetAudTime);
      }
      aud.volume = Math.max(0, Math.min(1, activeAudioClip.volume ?? 1));
      if (isPlaying && aud.paused) {
        void aud.play().catch(() => {});
      } else if (!isPlaying && !aud.paused) {
        aud.pause();
      }
    } else if (aud && !aud.paused) {
      aud.pause();
    }
  }, [playhead, isPlaying, activeVisualClip, activeVisualAsset, activeAudioClip, activeAudioAsset]);

  // Mouse handlers for dragging & trimming clips
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dx = e.clientX - st.startX;
      const dt = dx / pxPerSec;

      const updatedClips = timeline.clips.map((c) => {
        if (c.id !== st.clipId) return c;
        const dur = st.origEnd - st.origStart;

        if (st.mode === 'move') {
          let newStart = Math.max(0, st.origStart + dt);
          if (snapping) {
            if (Math.abs(newStart - playhead) < 0.25) newStart = playhead;
            for (const other of timeline.clips) {
              if (other.id === c.id) continue;
              if (Math.abs(newStart - other.endSec) < 0.25) newStart = other.endSec;
              if (Math.abs(newStart + dur - other.startSec) < 0.25) newStart = Math.max(0, other.startSec - dur);
            }
          }
          newStart = Math.round(newStart * 100) / 100;
          return { ...c, startSec: newStart, endSec: Math.round((newStart + dur) * 100) / 100 };
        }

        if (st.mode === 'trim-left') {
          const maxShift = dur - 0.3;
          const shift = Math.min(maxShift, Math.max(-st.origStart, dt));
          return {
            ...c,
            startSec: Math.round((st.origStart + shift) * 100) / 100,
            sourceInSec: Math.max(0, Math.round((st.origSrcIn + shift) * 100) / 100),
          };
        }

        // trim-right
        const newEnd = Math.max(st.origStart + 0.3, st.origEnd + dt);
        const deltaEnd = newEnd - st.origEnd;
        return {
          ...c,
          endSec: Math.round(newEnd * 100) / 100,
          sourceOutSec: Math.max(st.origSrcIn + 0.3, Math.round((st.origSrcOut + deltaEnd) * 100) / 100),
        };
      });

      const maxDur = Math.max(1, updatedClips.reduce((m, c) => Math.max(m, c.endSec), 0));
      onUpdateTimeline({ ...timeline, clips: updatedClips, durationSec: maxDur }, false);
    };

    const onUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        onUpdateTimeline({ ...timeline }, true);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [pxPerSec, snapping, playhead, timeline, onUpdateTimeline]);

  const splitAtPlayhead = useCallback(() => {
    const target = selectedClip || timeline.clips.find((c) => playhead > c.startSec + 0.15 && playhead < c.endSec - 0.15);
    if (!target || playhead <= target.startSec + 0.15 || playhead >= target.endSec - 0.15) return;

    const splitOffset = (playhead - target.startSec) * (target.speed || 1);
    const leftClip: TimelineClip = {
      ...target,
      endSec: Math.round(playhead * 100) / 100,
      sourceOutSec: Math.round((target.sourceInSec + splitOffset) * 100) / 100,
    };
    const rightClip: TimelineClip = {
      ...target,
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      startSec: Math.round(playhead * 100) / 100,
      sourceInSec: Math.round((target.sourceInSec + splitOffset) * 100) / 100,
    };

    const nextClips = timeline.clips.flatMap((c) => (c.id === target.id ? [leftClip, rightClip] : [c]));
    onUpdateTimeline({ ...timeline, clips: nextClips }, true);
    setSelectedClipId(rightClip.id);
  }, [selectedClip, timeline, playhead, onUpdateTimeline]);

  const deleteSelectedClip = useCallback(
    (ripple = false) => {
      if (!selectedClip) return;
      const gap = selectedClip.endSec - selectedClip.startSec;
      let nextClips = timeline.clips.filter((c) => c.id !== selectedClip.id);
      if (ripple) {
        nextClips = nextClips.map((c) => {
          if (c.trackId === selectedClip.trackId && c.startSec >= selectedClip.endSec) {
            return {
              ...c,
              startSec: Math.max(0, Math.round((c.startSec - gap) * 100) / 100),
              endSec: Math.max(0.2, Math.round((c.endSec - gap) * 100) / 100),
            };
          }
          return c;
        });
      }
      const maxDur = Math.max(1, nextClips.reduce((m, c) => Math.max(m, c.endSec), 0));
      onUpdateTimeline({ ...timeline, clips: nextClips, durationSec: maxDur }, true);
      setSelectedClipId(nextClips[0]?.id ?? null);
    },
    [selectedClip, timeline, onUpdateTimeline],
  );

  const pasteClipboardClip = useCallback(() => {
    if (!clipboardClip) return;
    const dur = clipboardClip.endSec - clipboardClip.startSec;
    const pasted: TimelineClip = {
      ...clipboardClip,
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      startSec: Math.round(playhead * 100) / 100,
      endSec: Math.round((playhead + dur) * 100) / 100,
    };
    const nextClips = [...timeline.clips, pasted];
    const maxDur = Math.max(1, nextClips.reduce((m, c) => Math.max(m, c.endSec), 0));
    onUpdateTimeline({ ...timeline, clips: nextClips, durationSec: maxDur }, true);
    setSelectedClipId(pasted.id);
  }, [clipboardClip, playhead, timeline, onUpdateTimeline]);

  // Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        onRedo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selectedClip) {
        setClipboardClip(selectedClip);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        pasteClipboardClip();
      } else if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelectedClip(e.shiftKey);
      } else if (e.key === 'ArrowLeft') {
        setPlayhead((p) => Math.max(0, p - 0.5));
      } else if (e.key === 'ArrowRight') {
        setPlayhead((p) => p + 0.5);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onUndo, onRedo, selectedClip, pasteClipboardClip, splitAtPlayhead, deleteSelectedClip]);

  const addAssetToTimeline = (asset: MediaAsset, targetTrackId?: string) => {
    const preferredType = asset.mediaType === 'audio' ? 'audio' : 'video';
    const track =
      (targetTrackId && tracksById.get(targetTrackId)) ||
      timeline.tracks.find((t) => t.trackType === preferredType) ||
      timeline.tracks[0];
    if (!track) return;

    const trackClips = timeline.clips.filter((c) => c.trackId === track.id);
    const start = trackClips.reduce((m, c) => Math.max(m, c.endSec), 0);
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
    onUpdateTimeline({ ...timeline, clips: nextClips, durationSec: maxDur }, true);
    setSelectedClipId(clip.id);
  };

  const addTitleOrSubtitle = (kind: 'title' | 'subtitle', defaultText: string) => {
    const track =
      timeline.tracks.find((t) => t.trackType === (kind === 'title' ? 'overlay' : 'subtitle')) ||
      timeline.tracks[0];
    if (!track) return;
    const clip: TimelineClip = {
      id: `${kind}_${Date.now()}`,
      trackId: track.id,
      assetId: null,
      clipType: kind,
      label: defaultText,
      startSec: Math.round(playhead * 100) / 100,
      endSec: Math.round((playhead + 3.5) * 100) / 100,
      sourceInSec: 0,
      sourceOutSec: 3.5,
      speed: 1,
      volume: 0,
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
      transitionIn: 'fade',
      transitionOut: 'fade',
      textContent: defaultText,
      cameraAngle: '',
    };
    const nextClips = [...timeline.clips, clip];
    const maxDur = Math.max(1, nextClips.reduce((m, c) => Math.max(m, c.endSec), 0));
    onUpdateTimeline({ ...timeline, clips: nextClips, durationSec: maxDur }, true);
    setSelectedClipId(clip.id);
  };

  const autoGenerateSubtitlesFromTranscripts = () => {
    const subTrack = timeline.tracks.find((t) => t.trackType === 'subtitle') || timeline.tracks[0];
    if (!subTrack) return;
    const created: TimelineClip[] = [];
    for (const c of timeline.clips) {
      if (!c.assetId || c.clipType === 'subtitle') continue;
      const asset = assetMap.get(c.assetId);
      if (!asset?.transcriptJson?.length) continue;
      for (const seg of asset.transcriptJson) {
        if (seg.endSec < c.sourceInSec || seg.startSec > c.sourceOutSec) continue;
        const start = c.startSec + Math.max(0, seg.startSec - c.sourceInSec);
        const end = c.startSec + Math.min(c.sourceOutSec - c.sourceInSec, seg.endSec - c.sourceInSec);
        if (end > start + 0.3) {
          created.push({
            id: `sub_${Date.now()}_${created.length}`,
            trackId: subTrack.id,
            assetId: asset.id,
            clipType: 'subtitle',
            label: seg.text.slice(0, 26),
            startSec: Math.round(start * 100) / 100,
            endSec: Math.round(end * 100) / 100,
            sourceInSec: 0,
            sourceOutSec: end - start,
            speed: 1,
            volume: 0,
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
            textContent: seg.text,
            cameraAngle: '',
          });
        }
      }
    }
    if (created.length > 0) {
      onUpdateTimeline({ ...timeline, clips: [...timeline.clips, ...created] }, true);
    }
  };

  const updateClipProp = (patch: Partial<TimelineClip>, pushUndo = false) => {
    if (!selectedClip) return;
    const nextClips = timeline.clips.map((c) => (c.id === selectedClip.id ? { ...c, ...patch } : c));
    onUpdateTimeline({ ...timeline, clips: nextClips }, pushUndo);
  };

  const toggleTrackFlag = (trackId: string, flag: 'muted' | 'locked' | 'solo') => {
    const nextTracks = timeline.tracks.map((t) =>
      t.id === trackId ? { ...t, [flag]: !t[flag] } : t,
    );
    onUpdateTimeline({ ...timeline, tracks: nextTracks }, true);
  };

  const addTrack = (trackType: 'video' | 'audio') => {
    const count = timeline.tracks.filter((t) => t.trackType === trackType).length + 1;
    const newTrack: TimelineTrack = {
      id: `trk_${trackType}_${Date.now()}`,
      name: `${trackType === 'video' ? 'V' : 'A'}${count} · Track ${count}`,
      trackType,
      orderIndex: timeline.tracks.length,
      muted: false,
      locked: false,
      solo: false,
      cameraLabel: '',
    };
    onUpdateTimeline({ ...timeline, tracks: [...timeline.tracks, newTrack] }, true);
  };

  const addMarkerAtPlayhead = () => {
    const marker = {
      id: `mrk_${Date.now()}`,
      timeSec: Math.round(playhead * 100) / 100,
      label: `Marker ${timeline.markers.length + 1}`,
      kind: 'note' as const,
    };
    onUpdateTimeline({ ...timeline, markers: [...timeline.markers, marker] }, true);
  };

  const handleRulerSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left + e.currentTarget.scrollLeft;
    const sec = Math.max(0, x / pxPerSec);
    setPlayhead(Math.round(sec * 100) / 100);
  };

  const aspectClass =
    project.aspectRatio === '9:16'
      ? 'aspect-[9/16] max-h-[340px]'
      : project.aspectRatio === '1:1'
        ? 'aspect-square max-h-[340px]'
        : 'aspect-video w-full max-w-[640px]';

  return (
    <div className="flex flex-col gap-3 min-h-[calc(100vh-110px)]">
      {/* Studio Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[#11141B] border border-[#232836]">
        <div className="flex items-center gap-4 min-w-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#F1F5F9] truncate">{project.name}</p>
            <p className="text-[11px] text-[#64748B] font-mono tabular-nums">
              {saveStatus === 'saving'
                ? 'Saving timeline...'
                : saveStatus === 'unsaved'
                  ? 'Unsaved changes'
                  : `Saved · v${timeline.version}`}
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-1 p-0.5 rounded-lg bg-[#0B0D11] border border-[#232836]">
            {(['16:9', '9:16', '1:1'] as const).map((ratio) => (
              <button
                key={ratio}
                onClick={() => onChangeAspectRatio(ratio)}
                className={`px-2 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                  project.aspectRatio === ratio
                    ? 'bg-[#232836] text-amber-300'
                    : 'text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                {ratio}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onUndo}
            disabled={!canUndo}
            className="p-2 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] disabled:opacity-35 cursor-pointer"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            onClick={onRedo}
            disabled={!canRedo}
            className="p-2 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] disabled:opacity-35 cursor-pointer"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            onClick={onSaveNow}
            className="px-3 py-1.5 rounded-lg bg-[#161A23] hover:bg-[#1E2432] border border-[#262C3B] text-xs font-medium text-[#E6EAF0] cursor-pointer whitespace-nowrap"
          >
            Save
          </button>
          <button
            onClick={onOpenAiAssistant}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1A202C] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-amber-300 cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI Edit
          </button>
          <button
            onClick={onOpenExport}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
        </div>
      </div>

      {/* Main 3-Column Workstation: Left Bin | Center Preview | Right Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* LEFT PANEL: Media, Transitions, Titles, Color */}
        <aside className="lg:col-span-3 rounded-xl bg-[#11141B] border border-[#232836] flex flex-col overflow-hidden max-h-[420px]">
          <div className="grid grid-cols-4 border-b border-[#1E2330] text-[11px] font-medium">
            {([
              ['media', 'Media'],
              ['titles', 'Titles'],
              ['transitions', 'FX'],
              ['color', 'Color'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setLeftTab(key)}
                className={`py-2.5 text-center transition-colors cursor-pointer ${
                  leftTab === key
                    ? 'bg-[#161A23] text-amber-400 border-b-2 border-amber-400'
                    : 'text-[#94A3B8] hover:text-[#E6EAF0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-3 overflow-y-auto flex-1 space-y-2.5">
            {leftTab === 'media' && (
              <>
                {assets.length === 0 ? (
                  <p className="text-xs text-[#64748B] p-3 text-center">
                    No media uploaded yet. Upload files in Media Library or load the Sample Studio Kit.
                  </p>
                ) : (
                  assets.map((asset) => (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData('text/asset-id', String(asset.id))}
                      className="flex items-center gap-2.5 p-2 rounded-lg bg-[#0D1016] border border-[#1E2330] hover:border-[#343C50] transition-colors"
                    >
                      <div className="w-14 h-9 rounded bg-[#161A23] overflow-hidden shrink-0 flex items-center justify-center">
                        {asset.mediaType !== 'audio' && asset.thumbnailPath ? (
                          <img
                            src={mediaThumbUrl(asset.id, token)}
                            alt={asset.originalName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : asset.mediaType === 'audio' ? (
                          <Music className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Film className="w-4 h-4 text-[#64748B]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-[#E6EAF0] truncate">
                          {asset.originalName}
                        </p>
                        <p className="text-[10px] font-mono text-[#64748B]">
                          {asset.durationSec.toFixed(1)}s {asset.cameraLabel ? `· ${asset.cameraLabel}` : ''}
                        </p>
                      </div>
                      <button
                        onClick={() => addAssetToTimeline(asset)}
                        className="p-1.5 rounded bg-[#1A202C] hover:bg-amber-500 hover:text-[#0B0D11] text-[#CBD5E1] cursor-pointer shrink-0"
                        title="Insert onto timeline"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </>
            )}

            {leftTab === 'titles' && (
              <div className="space-y-2">
                <button
                  onClick={() => addTitleOrSubtitle('title', 'Main Production Title')}
                  className="w-full flex items-center gap-2 p-2.5 rounded-lg bg-[#0D1016] hover:bg-[#161A23] border border-[#1E2330] text-xs text-[#E6EAF0] cursor-pointer"
                >
                  <Type className="w-4 h-4 text-amber-400" />
                  Insert Center Title Card
                </button>
                <button
                  onClick={() => addTitleOrSubtitle('subtitle', 'Speaker caption line')}
                  className="w-full flex items-center gap-2 p-2.5 rounded-lg bg-[#0D1016] hover:bg-[#161A23] border border-[#1E2330] text-xs text-[#E6EAF0] cursor-pointer"
                >
                  <Subtitles className="w-4 h-4 text-amber-400" />
                  Insert Manual Subtitle
                </button>
                <button
                  onClick={autoGenerateSubtitlesFromTranscripts}
                  className="w-full flex items-center gap-2 p-2.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs text-amber-300 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  Auto-Generate Subtitles from Speech
                </button>
              </div>
            )}

            {leftTab === 'transitions' && (
              <div className="space-y-2">
                <p className="text-[11px] text-[#94A3B8]">
                  Select a clip on the timeline and click a transition to apply:
                </p>
                {(['none', 'fade', 'dissolve'] as const).map((tr) => (
                  <button
                    key={tr}
                    disabled={!selectedClip}
                    onClick={() => updateClipProp({ transitionIn: tr, transitionOut: tr }, true)}
                    className="w-full text-left px-3 py-2 rounded-lg bg-[#0D1016] hover:bg-[#161A23] border border-[#1E2330] text-xs text-[#E6EAF0] capitalize disabled:opacity-40 cursor-pointer"
                  >
                    Transition: {tr} (In & Out)
                  </button>
                ))}
              </div>
            )}

            {leftTab === 'color' && (
              <div className="space-y-2">
                <p className="text-[11px] text-[#94A3B8]">
                  Apply instant visual grading to selected clip:
                </p>
                {[
                  { name: 'Neutral Rec.709', brightness: 0, contrast: 1, saturation: 1 },
                  { name: 'Warm Cinema', brightness: 0.03, contrast: 1.12, saturation: 1.15 },
                  { name: 'Crisp Documentary', brightness: 0.02, contrast: 1.08, saturation: 0.95 },
                  { name: 'Monochrome Noir', brightness: -0.02, contrast: 1.25, saturation: 0 },
                ].map((preset) => (
                  <button
                    key={preset.name}
                    disabled={!selectedClip}
                    onClick={() =>
                      updateClipProp(
                        {
                          brightness: preset.brightness,
                          contrast: preset.contrast,
                          saturation: preset.saturation,
                        },
                        true,
                      )
                    }
                    className="w-full text-left px-3 py-2 rounded-lg bg-[#0D1016] hover:bg-[#161A23] border border-[#1E2330] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* CENTER PANEL: Live Composite Preview Monitor */}
        <section className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] p-4 flex flex-col justify-between gap-3">
          <div className="flex-1 flex items-center justify-center bg-[#07090C] rounded-lg border border-[#1A1F2B] p-3 min-h-[260px]">
            <div className={`relative bg-black overflow-hidden flex items-center justify-center ${aspectClass}`}>
              {activeVisualClip && activeVisualAsset ? (
                activeVisualAsset.mediaType === 'video' ? (
                  <video
                    ref={videoRef}
                    src={mediaStreamUrl(activeVisualAsset.id, token)}
                    playsInline
                    className="w-full h-full object-contain transition-transform duration-75"
                    style={{
                      opacity: activeVisualClip.opacity,
                      transform: `translate(${activeVisualClip.posX}px, ${activeVisualClip.posY}px) scale(${activeVisualClip.scale}) rotate(${activeVisualClip.rotation}deg)`,
                      filter: `brightness(${1 + activeVisualClip.brightness}) contrast(${activeVisualClip.contrast}) saturate(${activeVisualClip.saturation})`,
                    }}
                  />
                ) : (
                  <img
                    src={mediaStreamUrl(activeVisualAsset.id, token)}
                    alt={activeVisualAsset.originalName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                    style={{
                      opacity: activeVisualClip.opacity,
                      transform: `translate(${activeVisualClip.posX}px, ${activeVisualClip.posY}px) scale(${activeVisualClip.scale}) rotate(${activeVisualClip.rotation}deg)`,
                      filter: `brightness(${1 + activeVisualClip.brightness}) contrast(${activeVisualClip.contrast}) saturate(${activeVisualClip.saturation})`,
                    }}
                  />
                )
              ) : (
                <div className="text-center px-6">
                  <Film className="w-8 h-8 text-[#333C52] mx-auto mb-2" />
                  <p className="text-xs text-[#64748B]">
                    {timeline.clips.length === 0
                      ? 'Add video, audio, or title clips to the timeline below'
                      : 'Playhead positioned in empty gap'}
                  </p>
                </div>
              )}

              {/* Active Title Overlay */}
              {activeTitleClips.map((t) => (
                <div
                  key={t.id}
                  className="absolute inset-0 flex items-center justify-center pointer-events-none px-4"
                >
                  <div className="px-4 py-2 rounded bg-black/65 text-white font-display text-lg sm:text-xl font-semibold text-center">
                    {t.textContent}
                  </div>
                </div>
              ))}

              {/* Active Subtitle Overlay */}
              {activeSubtitleClips.map((s) => (
                <div
                  key={s.id}
                  className="absolute bottom-4 inset-x-4 flex justify-center pointer-events-none"
                >
                  <div className="px-3 py-1 rounded bg-black/80 text-white text-xs sm:text-sm text-center max-w-[90%]">
                    {s.textContent}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {activeAudioAsset && (
            <audio ref={audioRef} src={mediaStreamUrl(activeAudioAsset.id, token)} className="hidden" />
          )}

          {/* Transport Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="font-mono text-xs text-amber-400 tabular-nums">
              {formatTimecode(playhead)} <span className="text-[#64748B]">/ {formatTimecode(totalDuration)}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setIsPlaying(false);
                  setPlayhead(0);
                }}
                className="p-2 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] cursor-pointer"
                title="Jump to start"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                onClick={() => setIsPlaying((p) => !p)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <button
                onClick={addMarkerAtPlayhead}
                className="p-2 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] cursor-pointer"
                title="Add marker at playhead"
              >
                <BookmarkPlus className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-[#64748B] hidden sm:block">
              Space Play · S Split · Del Remove
            </p>
          </div>
        </section>

        {/* RIGHT PANEL: Clip Properties Inspector */}
        <aside className="lg:col-span-3 rounded-xl bg-[#11141B] border border-[#232836] p-4 overflow-y-auto max-h-[420px] space-y-4">
          <div className="flex items-center justify-between border-b border-[#1E2330] pb-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              <span>Clip Properties</span>
            </div>
            {selectedClip && (
              <button
                onClick={() =>
                  updateClipProp(
                    {
                      scale: 1,
                      posX: 0,
                      posY: 0,
                      rotation: 0,
                      opacity: 1,
                      speed: 1,
                      volume: 1,
                      brightness: 0,
                      contrast: 1,
                      saturation: 1,
                    },
                    true,
                  )
                }
                className="text-[11px] text-[#94A3B8] hover:text-amber-400 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          {!selectedClip ? (
            <p className="text-xs text-[#64748B]">
              Select any clip on the timeline to adjust position, scale, rotation, speed, audio gain, or color.
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div>
                <p className="font-medium text-[#E6EAF0] truncate">{selectedClip.label}</p>
                <p className="text-[11px] font-mono text-[#64748B] tabular-nums">
                  {selectedClip.startSec.toFixed(2)}s → {selectedClip.endSec.toFixed(2)}s
                </p>
              </div>

              {(selectedClip.clipType === 'title' || selectedClip.clipType === 'subtitle') && (
                <div>
                  <label className="block text-[#94A3B8] mb-1">Text Content</label>
                  <textarea
                    rows={2}
                    value={selectedClip.textContent}
                    onChange={(e) =>
                      updateClipProp({ textContent: e.target.value, label: e.target.value.slice(0, 28) })
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#0B0D11] border border-[#232836] text-[#E6EAF0]"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#94A3B8] mb-1">Pos X ({selectedClip.posX}px)</label>
                  <input
                    type="range"
                    min={-400}
                    max={400}
                    value={selectedClip.posX}
                    onChange={(e) => updateClipProp({ posX: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Pos Y ({selectedClip.posY}px)</label>
                  <input
                    type="range"
                    min={-400}
                    max={400}
                    value={selectedClip.posY}
                    onChange={(e) => updateClipProp({ posY: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#94A3B8] mb-1">Scale ({selectedClip.scale.toFixed(2)}x)</label>
                  <input
                    type="range"
                    min={0.25}
                    max={2.5}
                    step={0.05}
                    value={selectedClip.scale}
                    onChange={(e) => updateClipProp({ scale: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Rotate ({selectedClip.rotation}°)</label>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={1}
                    value={selectedClip.rotation}
                    onChange={(e) => updateClipProp({ rotation: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#94A3B8] mb-1">Opacity ({Math.round(selectedClip.opacity * 100)}%)</label>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedClip.opacity}
                    onChange={(e) => updateClipProp({ opacity: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Speed ({selectedClip.speed}x)</label>
                  <input
                    type="range"
                    min={0.25}
                    max={3}
                    step={0.25}
                    value={selectedClip.speed}
                    onChange={(e) => updateClipProp({ speed: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-[#1E2330] space-y-2">
                <p className="font-medium text-[#CBD5E1]">Audio Mix</p>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Volume ({Math.round(selectedClip.volume * 100)}%)</label>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={selectedClip.volume}
                    onChange={(e) => updateClipProp({ volume: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[#94A3B8] mb-1">Fade In ({selectedClip.fadeInSec}s)</label>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      value={selectedClip.fadeInSec}
                      onChange={(e) => updateClipProp({ fadeInSec: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[#94A3B8] mb-1">Fade Out ({selectedClip.fadeOutSec}s)</label>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      value={selectedClip.fadeOutSec}
                      onChange={(e) => updateClipProp({ fadeOutSec: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-[#1E2330] space-y-2">
                <p className="font-medium text-[#CBD5E1]">Color Correction</p>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Brightness ({selectedClip.brightness.toFixed(2)})</label>
                  <input
                    type="range"
                    min={-0.5}
                    max={0.5}
                    step={0.02}
                    value={selectedClip.brightness}
                    onChange={(e) => updateClipProp({ brightness: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Contrast ({selectedClip.contrast.toFixed(2)})</label>
                  <input
                    type="range"
                    min={0.5}
                    max={1.8}
                    step={0.02}
                    value={selectedClip.contrast}
                    onChange={(e) => updateClipProp({ contrast: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-[#94A3B8] mb-1">Saturation ({selectedClip.saturation.toFixed(2)})</label>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={selectedClip.saturation}
                    onChange={(e) => updateClipProp({ saturation: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* BOTTOM PANEL: Multi-Track Nonlinear Editing Timeline */}
      <section className="rounded-xl bg-[#11141B] border border-[#232836] flex flex-col overflow-hidden">
        {/* Timeline Action Toolbar */}
        <div className="px-4 py-2 border-b border-[#1E2330] flex flex-wrap items-center justify-between gap-3 bg-[#131720]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={splitAtPlayhead}
              disabled={!selectedClip}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#191E29] hover:bg-[#232A3B] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
              title="Split selected clip at playhead (S)"
            >
              <Scissors className="w-3.5 h-3.5 text-amber-400" />
              Split
            </button>
            <button
              onClick={() => deleteSelectedClip(false)}
              disabled={!selectedClip}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#191E29] hover:bg-[#232A3B] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
            <button
              onClick={() => deleteSelectedClip(true)}
              disabled={!selectedClip}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#191E29] hover:bg-[#232A3B] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
            >
              Ripple Delete
            </button>
            <button
              onClick={() => selectedClip && setClipboardClip(selectedClip)}
              disabled={!selectedClip}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#191E29] hover:bg-[#232A3B] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy
            </button>
            <button
              onClick={pasteClipboardClip}
              disabled={!clipboardClip}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#191E29] hover:bg-[#232A3B] text-xs text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
            >
              Paste
            </button>
            <button
              onClick={() => setSnapping((s) => !s)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs cursor-pointer ${
                snapping
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'bg-[#191E29] text-[#94A3B8]'
              }`}
            >
              <Magnet className="w-3.5 h-3.5" />
              Snap
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => addTrack('video')}
              className="text-[11px] px-2 py-1 rounded bg-[#191E29] hover:bg-[#232A3B] text-[#CBD5E1] cursor-pointer"
            >
              + Video Track
            </button>
            <button
              onClick={() => addTrack('audio')}
              className="text-[11px] px-2 py-1 rounded bg-[#191E29] hover:bg-[#232A3B] text-[#CBD5E1] cursor-pointer"
            >
              + Audio Track
            </button>
            <div className="flex items-center gap-1.5">
              <ZoomIn className="w-3.5 h-3.5 text-[#64748B]" />
              <input
                type="range"
                min={0.5}
                max={3.5}
                step={0.25}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-20 accent-amber-500"
              />
            </div>
          </div>
        </div>

        {/* Scrollable Track Grid */}
        <div className="flex overflow-x-auto relative max-h-[300px] overflow-y-auto">
          {/* Fixed Track Headers */}
          <div className="w-44 shrink-0 bg-[#0D1016] border-r border-[#1E2330] sticky left-0 z-20">
            <div className="h-7 border-b border-[#1E2330] px-3 flex items-center text-[10px] font-mono text-[#64748B]">
              TRACKS
            </div>
            {timeline.tracks.map((track) => (
              <div
                key={track.id}
                className="h-14 border-b border-[#1A1F2B] px-3 flex items-center justify-between gap-2"
              >
                <span className="text-xs font-medium text-[#CBD5E1] truncate">{track.name}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => toggleTrackFlag(track.id, 'muted')}
                    className={`p-1 rounded cursor-pointer ${
                      track.muted ? 'text-red-400 bg-red-500/15' : 'text-[#64748B] hover:text-[#CBD5E1]'
                    }`}
                    title="Mute track"
                  >
                    {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                  </button>
                  <button
                    onClick={() => toggleTrackFlag(track.id, 'locked')}
                    className={`p-1 rounded cursor-pointer ${
                      track.locked ? 'text-amber-400 bg-amber-500/15' : 'text-[#64748B] hover:text-[#CBD5E1]'
                    }`}
                    title="Lock track"
                  >
                    {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Timeline Canvas */}
          <div
            ref={rulerRef}
            className="flex-1 relative select-none"
            style={{ minWidth: `${Math.ceil(totalDuration * pxPerSec)}px` }}
          >
            {/* Time Ruler & Markers */}
            <div
              onClick={handleRulerSeek}
              className="h-7 border-b border-[#1E2330] bg-[#0F131A] relative cursor-pointer"
            >
              {Array.from({ length: Math.ceil(totalDuration) + 1 }).map((_, sec) => (
                <div
                  key={sec}
                  className="absolute top-0 bottom-0 border-l border-[#232836] pl-1 text-[10px] font-mono text-[#64748B]"
                  style={{ left: `${sec * pxPerSec}px` }}
                >
                  {sec % 2 === 0 ? `${sec}s` : ''}
                </div>
              ))}
              {timeline.markers.map((m) => (
                <div
                  key={m.id}
                  title={m.label}
                  className="absolute top-0 w-2 h-2 bg-amber-400 rotate-45 -translate-x-1"
                  style={{ left: `${m.timeSec * pxPerSec}px` }}
                />
              ))}
            </div>

            {/* Playhead Needle */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-amber-400 z-30 pointer-events-none"
              style={{ left: `${playhead * pxPerSec}px` }}
            >
              <div className="w-2.5 h-2.5 bg-amber-400 -translate-x-1 rotate-45" />
            </div>

            {/* Tracks & Clips */}
            {timeline.tracks.map((track) => {
              const trackClips = timeline.clips.filter((c) => c.trackId === track.id);
              return (
                <div
                  key={track.id}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const assetId = Number(e.dataTransfer.getData('text/asset-id'));
                    const asset = assetMap.get(assetId);
                    if (asset && !track.locked) addAssetToTimeline(asset, track.id);
                  }}
                  className={`h-14 border-b border-[#1A1F2B] relative ${
                    track.locked ? 'opacity-60 bg-[#0C0F14]' : 'bg-[#0A0C10]'
                  }`}
                >
                  {trackClips.map((clip) => {
                    const left = clip.startSec * pxPerSec;
                    const width = Math.max(24, (clip.endSec - clip.startSec) * pxPerSec);
                    const isSel = selectedClipId === clip.id;
                    const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
                    const clipBg =
                      clip.clipType === 'audio'
                        ? 'bg-[#122620] border-emerald-500/40'
                        : clip.clipType === 'title'
                          ? 'bg-[#261E14] border-amber-500/40'
                          : clip.clipType === 'subtitle'
                            ? 'bg-[#1D1B2B] border-indigo-400/40'
                            : 'bg-[#182234] border-sky-500/40';

                    return (
                      <div
                        key={clip.id}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setSelectedClipId(clip.id);
                          if (track.locked) return;
                          dragStateRef.current = {
                            mode: 'move',
                            clipId: clip.id,
                            startX: e.clientX,
                            origStart: clip.startSec,
                            origEnd: clip.endSec,
                            origSrcIn: clip.sourceInSec,
                            origSrcOut: clip.sourceOutSec,
                          };
                        }}
                        style={{ left: `${left}px`, width: `${width}px` }}
                        className={`absolute top-1.5 bottom-1.5 rounded border overflow-hidden cursor-grab active:cursor-grabbing ${clipBg} ${
                          isSel ? 'ring-2 ring-amber-400' : ''
                        }`}
                      >
                        {/* Waveform or Thumbnail strip */}
                        {asset?.waveformJson?.length ? (
                          <div className="absolute inset-0 flex items-end gap-px opacity-45 px-1 pointer-events-none">
                            {asset.waveformJson.slice(0, 60).map((peak, i) => (
                              <span
                                key={i}
                                className="flex-1 bg-emerald-300"
                                style={{ height: `${Math.max(12, peak * 90)}%` }}
                              />
                            ))}
                          </div>
                        ) : null}

                        <div className="relative z-10 px-2 py-0.5 flex items-center justify-between gap-1 text-[11px] font-medium text-[#F1F5F9] truncate">
                          <span className="truncate">{clip.label}</span>
                        </div>

                        {/* Trim Handles */}
                        {!track.locked && (
                          <>
                            <div
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                setSelectedClipId(clip.id);
                                dragStateRef.current = {
                                  mode: 'trim-left',
                                  clipId: clip.id,
                                  startX: e.clientX,
                                  origStart: clip.startSec,
                                  origEnd: clip.endSec,
                                  origSrcIn: clip.sourceInSec,
                                  origSrcOut: clip.sourceOutSec,
                                };
                              }}
                              className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-amber-400/80 z-20"
                            />
                            <div
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                setSelectedClipId(clip.id);
                                dragStateRef.current = {
                                  mode: 'trim-right',
                                  clipId: clip.id,
                                  startX: e.clientX,
                                  origStart: clip.startSec,
                                  origEnd: clip.endSec,
                                  origSrcIn: clip.sourceInSec,
                                  origSrcOut: clip.sourceOutSec,
                                };
                              }}
                              className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-amber-400/80 z-20"
                            />
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
};
