import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Lock,
  Mic,
  Pause,
  Play,
  SkipBack,
  Sparkles,
  Volume2,
  Waves,
  X,
} from 'lucide-react';
import type {
  MediaAsset,
  MulticamSwitchSuggestion,
  SyncRecord,
  TimelineClip,
  TimelineState,
} from '../types/studio.ts';
import { formatTimecode, mediaStreamUrl } from '../utils/format.ts';

interface MulticamViewProps {
  projectId: number;
  token: string;
  assets: MediaAsset[];
  timeline: TimelineState;
  syncRecords: SyncRecord[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshSync: () => Promise<void>;
  onUpdateTimeline: (next: TimelineState, pushUndo?: boolean) => void;
  onOpenExport: () => void;
}

export const MulticamView: React.FC<MulticamViewProps> = ({
  projectId,
  token,
  assets,
  timeline,
  syncRecords,
  authFetch,
  onRefreshSync,
  onUpdateTimeline,
  onOpenExport,
}) => {
  const videoAssets = useMemo(() => assets.filter((a) => a.mediaType === 'video'), [assets]);
  const audioCapable = useMemo(
    () => assets.filter((a) => a.hasAudio || a.mediaType === 'audio'),
    [assets],
  );

  const [referenceId, setReferenceId] = useState<number>(
    audioCapable.find((a) => a.mediaType === 'audio')?.id ?? audioCapable[0]?.id ?? 0,
  );
  const [syncing, setSyncing] = useState(false);
  const [switchingAi, setSwitchingAi] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [activeCamId, setActiveCamId] = useState<number>(videoAssets[0]?.id ?? 0);

  const videoRefs = useRef<Map<number, HTMLVideoElement>>(new Map());
  const audioRef = useRef<HTMLAudioElement>(null);

  const syncMap = useMemo(() => {
    const m = new Map<number, SyncRecord>();
    syncRecords.forEach((s) => m.set(s.targetAssetId, s));
    return m;
  }, [syncRecords]);

  const maxDuration = useMemo(() => {
    const d = videoAssets.reduce((m, a) => {
      const offset = Math.max(0, syncMap.get(a.id)?.offsetSec ?? 0);
      return Math.max(m, offset + (a.durationSec || 10));
    }, 10);
    return Math.max(5, d);
  }, [videoAssets, syncMap]);

  const mainAudioAsset = useMemo(
    () =>
      assets.find((a) => a.id === timeline.mainAudioAssetId) ||
      assets.find((a) => a.mediaType === 'audio') ||
      null,
    [assets, timeline.mainAudioAssetId],
  );

  // Determine which camera is active at playhead from cameraSwitches
  const currentSwitch = useMemo(
    () =>
      (timeline.cameraSwitches ?? []).find(
        (sw) =>
          sw.status !== 'rejected' &&
          playhead >= sw.startSec &&
          playhead <= sw.endSec,
      ),
    [timeline.cameraSwitches, playhead],
  );

  const displayProgramCamId = currentSwitch?.assetId ?? (activeCamId || videoAssets[0]?.id);
  const displayProgramAsset = videoAssets.find((v) => v.id === displayProgramCamId) ?? videoAssets[0];

  // Playback loop
  useEffect(() => {
    if (!isPlaying) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setPlayhead((p) => {
        const next = p + dt;
        if (next >= maxDuration) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, maxDuration]);

  // Keep all synced camera video elements and master audio in lockstep
  useEffect(() => {
    for (const cam of videoAssets) {
      const el = videoRefs.current.get(cam.id);
      if (!el) continue;
      const offset = syncMap.get(cam.id)?.offsetSec ?? 0;
      const targetTime = Math.max(0, playhead - offset);
      if (Math.abs(el.currentTime - targetTime) > 0.35) {
        el.currentTime = targetTime;
      }
      el.muted = mainAudioAsset ? cam.id !== mainAudioAsset.id : cam.id !== displayProgramCamId;
      if (isPlaying && el.paused && targetTime < (cam.durationSec || 60)) {
        void el.play().catch(() => {});
      } else if (!isPlaying && !el.paused) {
        el.pause();
      }
    }

    const aud = audioRef.current;
    if (aud && mainAudioAsset?.mediaType === 'audio') {
      const offset = syncMap.get(mainAudioAsset.id)?.offsetSec ?? 0;
      const targetTime = Math.max(0, playhead - offset);
      if (Math.abs(aud.currentTime - targetTime) > 0.35) {
        aud.currentTime = targetTime;
      }
      if (isPlaying && aud.paused) {
        void aud.play().catch(() => {});
      } else if (!isPlaying && !aud.paused) {
        aud.pause();
      }
    }
  }, [playhead, isPlaying, videoAssets, syncMap, mainAudioAsset, displayProgramCamId]);

  const handleRunAutoSync = async () => {
    setSyncError('');
    setSyncing(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/multicam/sync`, {
        method: 'POST',
        body: JSON.stringify({ referenceAssetId: referenceId || undefined }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Sync failed');
      await onRefreshSync();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleManualOffset = async (syncId: number, offsetSec: number) => {
    await authFetch(`/api/projects/${projectId}/multicam/sync/${syncId}`, {
      method: 'PUT',
      body: JSON.stringify({ offsetSec }),
    });
    await onRefreshSync();
  };

  const handleAiCameraSwitch = async () => {
    setSyncError('');
    setSwitchingAi(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/multicam/auto-switch`, {
        method: 'POST',
        body: JSON.stringify({
          instruction: 'Switch camera angles naturally based on active speaker and dialogue continuity.',
        }),
      });
      const data = (await res.json()) as { switches?: MulticamSwitchSuggestion[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'AI camera switching failed');
      onUpdateTimeline({ ...timeline, cameraSwitches: data.switches ?? [] }, true);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'AI camera switching failed');
    } finally {
      setSwitchingAi(false);
    }
  };

  const handleSelectMainAudio = (assetId: number) => {
    onUpdateTimeline({ ...timeline, mainAudioAssetId: assetId }, true);
  };

  const updateSwitchStatus = (
    switchId: string,
    status: MulticamSwitchSuggestion['status'],
  ) => {
    const nextSwitches = (timeline.cameraSwitches ?? []).map((sw) =>
      sw.id === switchId ? { ...sw, status } : sw,
    );
    onUpdateTimeline({ ...timeline, cameraSwitches: nextSwitches }, true);
  };

  const recordManualAngleCut = (cam: MediaAsset) => {
    setActiveCamId(cam.id);
    const existing = [...(timeline.cameraSwitches ?? [])];
    const last = existing[existing.length - 1];
    const cutTime = Math.round(playhead * 100) / 100;
    if (last && cutTime > last.startSec + 0.2) {
      last.endSec = cutTime;
    }
    existing.push({
      id: `sw_manual_${Date.now()}`,
      startSec: cutTime,
      endSec: maxDuration,
      assetId: cam.id,
      cameraLabel: cam.cameraLabel || cam.originalName,
      speaker: 'Manual Cut',
      reason: 'Director manual camera angle switch',
      status: 'locked',
    });
    onUpdateTimeline({ ...timeline, cameraSwitches: existing }, true);
  };

  const applyMulticamToProgramTimeline = () => {
    const activeSwitches = (timeline.cameraSwitches ?? []).filter(
      (sw) => sw.status !== 'rejected',
    );
    if (activeSwitches.length === 0 && videoAssets.length === 0) return;

    const tracks = [...timeline.tracks];
    let pgmTrack = tracks.find((t) => t.name.startsWith('PGM'));
    if (!pgmTrack) {
      pgmTrack = {
        id: `trk_pgm_${Date.now()}`,
        name: 'PGM · Multicam Cut',
        trackType: 'video',
        orderIndex: 0,
        muted: false,
        locked: false,
        solo: false,
        cameraLabel: 'Program',
      };
      tracks.unshift(pgmTrack);
    }

    const newPgmClips: TimelineClip[] = activeSwitches.map((sw, idx) => {
      const asset = assets.find((a) => a.id === sw.assetId) || videoAssets[0];
      const offset = syncMap.get(asset.id)?.offsetSec ?? 0;
      const srcIn = Math.max(0, sw.startSec - offset);
      const srcOut = Math.min(asset.durationSec || sw.endSec, sw.endSec - offset);
      return {
        id: `pgm_${Date.now()}_${idx}`,
        trackId: pgmTrack!.id,
        assetId: asset.id,
        clipType: 'video',
        label: `${sw.cameraLabel} · ${sw.speaker}`,
        startSec: sw.startSec,
        endSec: sw.endSec,
        sourceInSec: srcIn,
        sourceOutSec: Math.max(srcIn + 0.2, srcOut),
        speed: 1,
        volume: mainAudioAsset && mainAudioAsset.id !== asset.id ? 0 : 1,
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
        cameraAngle: sw.cameraLabel,
      };
    });

    // Also place master external audio track if selected
    let audioClips: TimelineClip[] = [];
    if (mainAudioAsset) {
      let aTrack = tracks.find((t) => t.trackType === 'audio');
      if (!aTrack) {
        aTrack = {
          id: `trk_a_master_${Date.now()}`,
          name: 'A1 · Master Mic',
          trackType: 'audio',
          orderIndex: tracks.length,
          muted: false,
          locked: false,
          solo: false,
          cameraLabel: 'Ext Mic',
        };
        tracks.push(aTrack);
      }
      const offset = Math.max(0, syncMap.get(mainAudioAsset.id)?.offsetSec ?? 0);
      audioClips = [
        {
          id: `aud_master_${Date.now()}`,
          trackId: aTrack.id,
          assetId: mainAudioAsset.id,
          clipType: mainAudioAsset.mediaType === 'audio' ? 'audio' : 'video',
          label: `Master Audio · ${mainAudioAsset.originalName}`,
          startSec: offset,
          endSec: offset + (mainAudioAsset.durationSec || maxDuration),
          sourceInSec: 0,
          sourceOutSec: mainAudioAsset.durationSec || maxDuration,
          speed: 1,
          volume: 1,
          fadeInSec: 0.2,
          fadeOutSec: 0.3,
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
          cameraAngle: '',
        },
      ];
    }

    const otherClips = timeline.clips.filter(
      (c) => c.trackId !== pgmTrack!.id && !c.id.startsWith('aud_master_'),
    );
    const mergedClips = [...newPgmClips, ...audioClips, ...otherClips];
    const totalDur = Math.max(1, mergedClips.reduce((m, c) => Math.max(m, c.endSec), 0));

    onUpdateTimeline({ ...timeline, tracks, clips: mergedClips, durationSec: totalDur }, true);
  };

  return (
    <div className="space-y-6">
      {/* Header & Top Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9]">Multicam Sync & Angle Switcher</h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Align unlimited camera angles via audio waveform correlation, select external microphone audio, and build speaker-driven camera cuts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={handleRunAutoSync}
            disabled={syncing || audioCapable.length < 2}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] disabled:opacity-40 cursor-pointer"
          >
            <Waves className="w-3.5 h-3.5 text-amber-400" />
            {syncing ? 'Correlating Audio...' : 'Auto-Sync Audio'}
          </button>
          <button
            onClick={handleAiCameraSwitch}
            disabled={switchingAi || videoAssets.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-amber-300 disabled:opacity-40 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {switchingAi ? 'Analyzing Speakers...' : 'AI Camera Switching'}
          </button>
          <button
            onClick={applyMulticamToProgramTimeline}
            disabled={videoAssets.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-emerald-300 disabled:opacity-40 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            Commit Cut to Timeline
          </button>
          <button
            onClick={onOpenExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Multicam
          </button>
        </div>
      </div>

      {syncError && (
        <div className="px-4 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
          {syncError}
        </div>
      )}

      {videoAssets.length === 0 ? (
        <div className="p-10 rounded-xl bg-[#11141B] border border-[#232836] text-center text-sm text-[#94A3B8]">
          Upload two or more camera angles (plus optional external mic WAV/MP3) in Media Library, or load the Sample Studio Kit on the Dashboard.
        </div>
      ) : (
        <>
          {/* Multi-Camera Grid + Program Monitor */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Camera Feeds Bank */}
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3 content-start">
              {videoAssets.map((cam, idx) => {
                const isActive = displayProgramCamId === cam.id;
                const sync = syncMap.get(cam.id);
                return (
                  <div
                    key={cam.id}
                    onClick={() => recordManualAngleCut(cam)}
                    className={`rounded-xl bg-[#11141B] border overflow-hidden cursor-pointer transition-colors ${
                      isActive
                        ? 'border-amber-500 ring-1 ring-amber-500/40'
                        : 'border-[#232836] hover:border-[#343C50]'
                    }`}
                  >
                    <div className="aspect-video bg-black relative">
                      <video
                        ref={(el) => {
                          if (el) videoRefs.current.set(cam.id, el);
                          else videoRefs.current.delete(cam.id);
                        }}
                        src={mediaStreamUrl(cam.id, token)}
                        playsInline
                        className="w-full h-full object-contain"
                      />
                      <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 text-[11px] font-mono text-[#F1F5F9]">
                        {cam.cameraLabel || `Cam ${idx + 1}`}
                      </div>
                      {isActive && (
                        <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-amber-500 text-[#0B0D11] text-[10px] font-semibold">
                          LIVE ANGLE
                        </div>
                      )}
                    </div>
                    <div className="px-3 py-2 flex items-center justify-between text-[11px] text-[#94A3B8]">
                      <span className="truncate">{cam.originalName}</span>
                      <span className="font-mono tabular-nums shrink-0">
                        {sync ? `${sync.offsetSec >= 0 ? '+' : ''}${sync.offsetSec.toFixed(2)}s` : 'Unsynced'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Program Output Monitor */}
            <div className="lg:col-span-5 rounded-xl bg-[#11141B] border border-[#232836] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#F1F5F9]">Program Output</span>
                <span className="font-mono text-amber-400 tabular-nums">
                  {displayProgramAsset?.cameraLabel || displayProgramAsset?.originalName}
                </span>
              </div>

              <div className="aspect-video bg-black rounded-lg overflow-hidden border border-[#1E2330] flex items-center justify-center">
                {displayProgramAsset && (
                  <video
                    key={displayProgramAsset.id}
                    src={mediaStreamUrl(displayProgramAsset.id, token)}
                    muted
                    playsInline
                    ref={(el) => {
                      if (el) {
                        const offset = syncMap.get(displayProgramAsset.id)?.offsetSec ?? 0;
                        const t = Math.max(0, playhead - offset);
                        if (Math.abs(el.currentTime - t) > 0.35) el.currentTime = t;
                        if (isPlaying && el.paused) void el.play().catch(() => {});
                        else if (!isPlaying && !el.paused) el.pause();
                      }
                    }}
                    className="w-full h-full object-contain"
                  />
                )}
              </div>

              {mainAudioAsset?.mediaType === 'audio' && (
                <audio ref={audioRef} src={mediaStreamUrl(mainAudioAsset.id, token)} className="hidden" />
              )}

              {/* Scrubber & Transport */}
              <div className="space-y-2">
                <input
                  type="range"
                  min={0}
                  max={maxDuration}
                  step={0.05}
                  value={playhead}
                  onChange={(e) => setPlayhead(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-amber-400 tabular-nums">
                    {formatTimecode(playhead)} / {formatTimecode(maxDuration)}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setIsPlaying(false);
                        setPlayhead(0);
                      }}
                      className="p-2 rounded-lg bg-[#161A23] hover:bg-[#1E2432] text-[#CBD5E1] cursor-pointer"
                    >
                      <SkipBack className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setIsPlaying((p) => !p)}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer"
                    >
                      {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      {isPlaying ? 'Pause' : 'Play All'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Audio Sync & External Mic Controls + AI Camera Cut Sheet */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Audio Synchronization & External Mic Selection */}
            <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2330] pb-3">
                <h2 className="text-sm font-semibold text-[#F1F5F9]">Audio Sync & Master Mic</h2>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-[#94A3B8]">Sync Reference:</span>
                  <select
                    value={referenceId}
                    onChange={(e) => setReferenceId(Number(e.target.value))}
                    className="px-2.5 py-1 rounded bg-[#0B0D11] border border-[#232836] text-[#E6EAF0] text-xs"
                  >
                    {audioCapable.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.cameraLabel || a.originalName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-3">
                {audioCapable.map((asset) => {
                  const sync = syncMap.get(asset.id);
                  const isMainAudio = mainAudioAsset?.id === asset.id;
                  return (
                    <div
                      key={asset.id}
                      className="p-3 rounded-lg bg-[#0D1016] border border-[#1E2330] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-[#E6EAF0] truncate">
                            {asset.cameraLabel ? `${asset.cameraLabel} · ` : ''}
                            {asset.originalName}
                          </p>
                          <p className="text-[11px] font-mono text-[#64748B] tabular-nums">
                            {sync
                              ? `Offset ${sync.offsetSec >= 0 ? '+' : ''}${sync.offsetSec.toFixed(2)}s · Confidence ${Math.round(sync.confidence * 100)}% (${sync.method})`
                              : 'Not synchronized yet'}
                          </p>
                        </div>
                        <button
                          onClick={() => handleSelectMainAudio(asset.id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium shrink-0 cursor-pointer ${
                            isMainAudio
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-[#191E29] text-[#94A3B8] hover:text-[#E6EAF0]'
                          }`}
                        >
                          {asset.mediaType === 'audio' ? <Mic className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                          {isMainAudio ? 'Main Audio' : 'Use Audio'}
                        </button>
                      </div>

                      {/* Waveform Preview + Manual Offset Fine-Tuning */}
                      {asset.waveformJson?.length > 0 && (
                        <div className="flex items-end gap-px h-6 opacity-70">
                          {asset.waveformJson.slice(0, 80).map((v, i) => (
                            <span
                              key={i}
                              className="flex-1 bg-amber-400/60"
                              style={{ height: `${Math.max(10, v * 100)}%` }}
                            />
                          ))}
                        </div>
                      )}

                      {sync && (
                        <div className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
                          <span>Manual trim:</span>
                          <input
                            type="range"
                            min={-5}
                            max={5}
                            step={0.05}
                            value={sync.offsetSec}
                            onChange={(e) => handleManualOffset(sync.id, Number(e.target.value))}
                            className="flex-1 accent-amber-500"
                          />
                          <span className="font-mono tabular-nums w-14 text-right">
                            {sync.offsetSec.toFixed(2)}s
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Editable AI Camera Switching Cut Sheet */}
            <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#1E2330] pb-3">
                <h2 className="text-sm font-semibold text-[#F1F5F9]">Camera Switching Sequence</h2>
                <span className="text-xs font-mono text-[#64748B] tabular-nums">
                  {timeline.cameraSwitches?.length ?? 0} cuts
                </span>
              </div>

              {!timeline.cameraSwitches || timeline.cameraSwitches.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#94A3B8]">
                  Click "AI Camera Switching" above to analyze speakers and suggest editorial cuts, or click any camera feed during playback to record manual cuts.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
                  {timeline.cameraSwitches.map((sw) => (
                    <div
                      key={sw.id}
                      onClick={() => setPlayhead(sw.startSec)}
                      className={`p-3 rounded-lg border transition-colors cursor-pointer ${
                        sw.status === 'rejected'
                          ? 'bg-[#0D1016] border-[#1E2330] opacity-50'
                          : sw.status === 'locked'
                            ? 'bg-amber-500/10 border-amber-500/40'
                            : 'bg-[#0D1016] border-[#232836] hover:border-[#343C50]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-xs text-amber-400 tabular-nums shrink-0">
                            {sw.startSec.toFixed(1)}s – {sw.endSec.toFixed(1)}s
                          </span>
                          <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                            {sw.cameraLabel} ({sw.speaker})
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => updateSwitchStatus(sw.id, 'accepted')}
                            className={`p-1 rounded cursor-pointer ${
                              sw.status === 'accepted' ? 'bg-emerald-500/20 text-emerald-300' : 'text-[#64748B] hover:text-emerald-300'
                            }`}
                            title="Accept cut"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => updateSwitchStatus(sw.id, 'locked')}
                            className={`p-1 rounded cursor-pointer ${
                              sw.status === 'locked' ? 'bg-amber-500/20 text-amber-300' : 'text-[#64748B] hover:text-amber-300'
                            }`}
                            title="Lock camera angle"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => updateSwitchStatus(sw.id, 'rejected')}
                            className={`p-1 rounded cursor-pointer ${
                              sw.status === 'rejected' ? 'bg-red-500/20 text-red-300' : 'text-[#64748B] hover:text-red-300'
                            }`}
                            title="Reject cut"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-[#94A3B8] mt-1">{sw.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
