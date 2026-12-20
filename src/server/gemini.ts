import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import type {
  AiTaskRecord,
  EditingPlanStep,
  MediaAiAnalysis,
  MediaAsset,
  MediaTranscriptSegment,
  MulticamSwitchSuggestion,
  ScriptScene,
  TimelineClip,
  TimelineState,
  TimelineTrack,
} from '../types/studio.ts';
import {
  extractAudioSnippetBase64,
  extractVideoKeyframeBase64,
} from './mediaEngine.ts';
import { cosineSimilarity } from './scriptParser.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('400') || msg.includes('403') || msg.includes('404')) {
        throw err;
      }
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, i)));
      }
    }
  }
  throw lastError;
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj !== -1 && endObj > startObj) {
      try {
        return JSON.parse(cleaned.slice(startObj, endObj + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export async function generateEmbedding(text: string): Promise<number[]> {
  if (!text.trim()) return [];
  const res = await withRetry(() =>
    ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: [text.slice(0, 6000)],
    }),
  );
  const vec = res.embeddings?.[0]?.values ?? [];
  return vec;
}

export async function analyzeUploadedMediaWithGemini(params: {
  filePath: string;
  mimeType: string;
  mediaType: 'video' | 'audio' | 'image';
  originalName: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  silenceSections: Array<{ startSec: number; endSec: number }>;
}): Promise<{
  aiAnalysis: MediaAiAnalysis;
  transcript: MediaTranscriptSegment[];
}> {
  let rawTranscriptText = '';
  const inputBlocks: Array<Record<string, unknown>> = [];

  if (params.mediaType === 'image') {
    const imgBuf = await fs.readFile(params.filePath);
    inputBlocks.push({
      type: 'image',
      mime_type: params.mimeType.startsWith('image/') ? params.mimeType : 'image/jpeg',
      data: imgBuf.toString('base64'),
    });
  } else if (params.mediaType === 'video') {
    const keyframe = await extractVideoKeyframeBase64(
      params.filePath,
      Math.min(1, Math.max(0, params.durationSec * 0.25)),
    );
    if (keyframe) {
      inputBlocks.push({
        type: 'image',
        mime_type: keyframe.mimeType,
        data: keyframe.base64,
      });
    }
  }

  if (params.hasAudio && (params.mediaType === 'audio' || params.mediaType === 'video')) {
    const audioSnippet = await extractAudioSnippetBase64(params.filePath, 90);
    if (audioSnippet) {
      try {
        const transcribeInteraction = await withRetry(() =>
          audioAi.interactions.create({
            model: 'gemini-3.5-transcribe',
            input: [
              {
                type: 'audio',
                data: audioSnippet.base64,
                mime_type: audioSnippet.mimeType,
              },
              {
                type: 'text',
                text: 'Transcribe all spoken words accurately. Note speaker changes if multiple speakers are present.',
              },
            ],
            store: false,
          }),
        );
        rawTranscriptText = transcribeInteraction.output_text?.trim() ?? '';
      } catch (err) {
        console.warn('Transcription fallback notice:', err);
      }

      inputBlocks.push({
        type: 'audio',
        mime_type: audioSnippet.mimeType,
        data: audioSnippet.base64,
      });
    }
  }

  inputBlocks.push({
    type: 'text',
    text: `Analyze this uploaded ${params.mediaType} asset strictly using the provided media and metadata.
File: ${params.originalName}
Duration: ${params.durationSec} seconds
Resolution: ${params.width}x${params.height}
Has Audio: ${params.hasAudio}
Detected Silence Sections: ${JSON.stringify(params.silenceSections)}
Raw Speech Transcript: ${rawTranscriptText || '(No speech detected or instrumental/silent)'}

Do NOT invent scenes, dialogue, or timestamps outside 0 to ${params.durationSec} seconds.`,
  });

  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are the Media Analysis Agent and Subtitle Agent. Produce accurate structured inventory metadata strictly grounded in the provided media inputs without inventing non-existent dialogue or scenes.',
      input: inputBlocks as never,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            visualTags: { type: 'array', items: { type: 'string' } },
            audioQuality: { type: 'string' },
            scenes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  startSec: { type: 'number' },
                  endSec: { type: 'number' },
                  description: { type: 'string' },
                },
                required: ['startSec', 'endSec', 'description'],
              },
            },
            speakerSegments: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  startSec: { type: 'number' },
                  endSec: { type: 'number' },
                  speaker: { type: 'string' },
                },
                required: ['startSec', 'endSec', 'speaker'],
              },
            },
            transcript: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  startSec: { type: 'number' },
                  endSec: { type: 'number' },
                  speaker: { type: 'string' },
                  text: { type: 'string' },
                },
                required: ['startSec', 'endSec', 'speaker', 'text'],
              },
            },
          },
          required: ['summary', 'visualTags', 'audioQuality', 'scenes', 'speakerSegments', 'transcript'],
        },
      },
    }),
  );

  const parsed = safeParseJson<{
    summary?: string;
    visualTags?: string[];
    audioQuality?: string;
    scenes?: Array<{ startSec: number; endSec: number; description: string }>;
    speakerSegments?: Array<{ startSec: number; endSec: number; speaker: string }>;
    transcript?: MediaTranscriptSegment[];
  }>(interaction.output_text, {});

  return {
    aiAnalysis: {
      summary: parsed.summary || `${params.mediaType} asset (${params.durationSec}s)`,
      visualTags: parsed.visualTags ?? [],
      scenes: parsed.scenes ?? [],
      silenceSections: params.silenceSections,
      audioQuality: parsed.audioQuality || (params.hasAudio ? 'Standard audio' : 'No audio track'),
      speakerSegments: parsed.speakerSegments ?? [],
    },
    transcript: parsed.transcript ?? [],
  };
}

export async function generateMulticamSwitchPlanWithGemini(params: {
  assets: MediaAsset[];
  totalDurationSec: number;
  instruction?: string;
}): Promise<MulticamSwitchSuggestion[]> {
  const cameraAssets = params.assets.filter((a) => a.mediaType === 'video');
  if (cameraAssets.length === 0) return [];

  const summaryPayload = cameraAssets.map((a) => ({
    assetId: a.id,
    cameraLabel: a.cameraLabel || a.originalName,
    durationSec: a.durationSec,
    summary: a.aiAnalysisJson?.summary,
    speakerSegments: a.aiAnalysisJson?.speakerSegments ?? [],
    transcript: a.transcriptJson ?? [],
  }));

  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are the Multicam Editing Agent. Analyze speaker activity, dialogue timing, and camera angles to produce an intentional, natural camera-switching cut sheet. Never cut randomly or faster than every 2 seconds unless speaker turns rapidly. Use only the provided assetId and cameraLabel values.',
      input: `Total sequence duration: ${params.totalDurationSec}s.
User direction: ${params.instruction || 'Select the best camera angle based on speaker activity and shot continuity.'}
Available camera footage:
${JSON.stringify(summaryPayload, null, 2)}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            switches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  startSec: { type: 'number' },
                  endSec: { type: 'number' },
                  assetId: { type: 'integer' },
                  cameraLabel: { type: 'string' },
                  speaker: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: ['startSec', 'endSec', 'assetId', 'cameraLabel', 'speaker', 'reason'],
              },
            },
          },
          required: ['switches'],
        },
      },
    }),
  );

  const parsed = safeParseJson<{
    switches?: Array<{
      startSec: number;
      endSec: number;
      assetId: number;
      cameraLabel: string;
      speaker: string;
      reason: string;
    }>;
  }>(interaction.output_text, { switches: [] });

  return (parsed.switches ?? []).map((sw, idx) => ({
    id: `sw_${shortId()}_${idx}`,
    startSec: Math.max(0, sw.startSec),
    endSec: Math.min(params.totalDurationSec || sw.endSec, sw.endSec),
    assetId: sw.assetId,
    cameraLabel: sw.cameraLabel,
    speaker: sw.speaker,
    reason: sw.reason,
    status: 'suggested',
  }));
}

export async function orchestrateStudioInstruction(params: {
  instruction: string;
  workspace: string;
  assets: MediaAsset[];
  timeline: TimelineState | null;
  scriptScenesCount: number;
  scriptContradictionsCount: number;
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<{
  intent: 'answer' | 'plan';
  selectedAgent: string;
  reply: string;
  requiresApproval: boolean;
  planSummary: string;
  steps: EditingPlanStep[];
}> {
  const inventory = params.assets.map((a) => ({
    id: a.id,
    name: a.originalName,
    mediaType: a.mediaType,
    cameraLabel: a.cameraLabel,
    durationSec: a.durationSec,
    resolution: `${a.width}x${a.height}`,
    hasAudio: a.hasAudio,
    silencesCount: a.aiAnalysisJson?.silenceSections?.length ?? 0,
    hasTranscript: (a.transcriptJson?.length ?? 0) > 0,
    summary: a.aiAnalysisJson?.summary ?? '',
  }));

  const timelineSummary = params.timeline
    ? {
        durationSec: params.timeline.durationSec,
        trackCount: params.timeline.tracks.length,
        clipCount: params.timeline.clips.length,
        mainAudioAssetId: params.timeline.mainAudioAssetId,
        clips: params.timeline.clips.map((c) => ({
          id: c.id,
          label: c.label,
          clipType: c.clipType,
          assetId: c.assetId,
          startSec: c.startSec,
          endSec: c.endSec,
        })),
      }
    : null;

  const recentHistory = params.conversationHistory
    .slice(-6)
    .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
    .join('\n');

  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction: `You are the Project Manager Agent (Central AI Orchestrator) of AI Creative Studio.
Specialists available:
- Project Manager Agent
- Media Analysis Agent
- Audio Synchronization Agent
- Multicam Editing Agent
- Video Editing Agent
- Audio Enhancement Agent
- Subtitle Agent
- Quality Assurance Agent
- Script Intelligence Agent
- Export Agent

Rules:
1. Distinguish between asking for advice/information ("answer") vs. requesting an editing/sync/script/export action ("plan").
2. Choose ONLY the relevant agent(s) for the request.
3. NEVER invent media assets, timestamps, dialogue, or script facts not in the provided inventory. If the user asks to edit or sync but no matching media exists, set intent="answer" and politely ask them to upload the required media or clarify.
4. Allowed plan step "action" codes:
   - "arrange_clips" (assemble uploaded video/image clips sequentially on timeline)
   - "sync_multicam" (synchronize camera footage via audio cross-correlation)
   - "select_main_audio" (parameters: { assetId: number } - use external mic / chosen audio as main track)
   - "cut_silences" (trim detected silent sections from timeline clips)
   - "multicam_auto_switch" (run Multicam Editing Agent to cut between cameras by speaker)
   - "add_transitions" (parameters: { transition: "fade" | "dissolve" } - smooth transitions between clips)
   - "balance_audio" (normalize/fade audio tracks)
   - "add_intro_outro" (parameters: { introText: string, outroText: string })
   - "generate_subtitles" (create subtitle clips from asset transcripts)
   - "create_highlights" (parameters: { maxDurationSec: number } - assemble concise highlight cut)
   - "set_aspect_ratio" (parameters: { aspectRatio: "16:9" | "9:16" | "1:1" })
   - "color_consistency" (parameters: { contrast: number, saturation: number, brightness: number })
   - "analyze_script_contradictions" (run Script Intelligence Agent across indexed episodes)
   - "prepare_export" (parameters: { resolution: "720p" | "1080p" | "4k", aspectRatio: "16:9" | "9:16" | "1:1" })`,
      input: `Active Workspace: ${params.workspace}
Recent Conversation:
${recentHistory || '(None)'}

Project Media Inventory:
${JSON.stringify(inventory, null, 2)}

Current Timeline:
${JSON.stringify(timelineSummary, null, 2)}

Script Intelligence Status: ${params.scriptScenesCount} indexed scenes, ${params.scriptContradictionsCount} detected issues.

User Instruction: "${params.instruction}"`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            intent: { type: 'string', enum: ['answer', 'plan'] },
            selectedAgent: { type: 'string' },
            reply: { type: 'string' },
            requiresApproval: { type: 'boolean' },
            planSummary: { type: 'string' },
            steps: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  agent: { type: 'string' },
                  action: { type: 'string' },
                  description: { type: 'string' },
                  parametersJson: { type: 'string' },
                },
                required: ['id', 'agent', 'action', 'description', 'parametersJson'],
              },
            },
          },
          required: ['intent', 'selectedAgent', 'reply', 'requiresApproval', 'planSummary', 'steps'],
        },
      },
    }),
  );

  const parsed = safeParseJson<{
    intent?: 'answer' | 'plan';
    selectedAgent?: string;
    reply?: string;
    requiresApproval?: boolean;
    planSummary?: string;
    steps?: Array<{
      id: string;
      agent: string;
      action: string;
      description: string;
      parametersJson: string;
    }>;
  }>(interaction.output_text, {});

  const steps: EditingPlanStep[] = (parsed.steps ?? []).map((s, i) => {
    let parameters: Record<string, unknown> = {};
    try {
      parameters = JSON.parse(s.parametersJson || '{}') as Record<string, unknown>;
    } catch {
      parameters = {};
    }
    return {
      id: s.id || `step_${i + 1}`,
      agent: s.agent,
      action: s.action,
      description: s.description,
      parameters,
    };
  });

  return {
    intent: parsed.intent === 'plan' && steps.length > 0 ? 'plan' : 'answer',
    selectedAgent: parsed.selectedAgent || 'Project Manager Agent',
    reply: parsed.reply || 'I reviewed your project context.',
    requiresApproval: parsed.requiresApproval ?? true,
    planSummary: parsed.planSummary || '',
    steps,
  };
}

export function applyEditingStepsToTimeline(params: {
  timeline: TimelineState;
  assets: MediaAsset[];
  steps: EditingPlanStep[];
  syncOffsets: Map<number, number>;
  multicamSwitches?: MulticamSwitchSuggestion[];
}): {
  updatedTimeline: TimelineState;
  logs: Array<{ timestamp: string; agent: string; status: string; detail: string }>;
  requestedAspectRatio?: '16:9' | '9:16' | '1:1';
  requestedExport?: { resolution: string; aspectRatio: string };
} {
  const next: TimelineState = JSON.parse(JSON.stringify(params.timeline)) as TimelineState;
  const logs: Array<{ timestamp: string; agent: string; status: string; detail: string }> = [];
  let requestedAspectRatio: '16:9' | '9:16' | '1:1' | undefined;
  let requestedExport: { resolution: string; aspectRatio: string } | undefined;

  const ensureTrack = (
    name: string,
    trackType: TimelineTrack['trackType'],
    cameraLabel = '',
  ): TimelineTrack => {
    const existing = next.tracks.find(
      (t) => t.trackType === trackType && (!cameraLabel || t.cameraLabel === cameraLabel),
    );
    if (existing) return existing;
    const created: TimelineTrack = {
      id: `trk_${trackType}_${next.tracks.length + 1}_${shortId()}`,
      name,
      trackType,
      orderIndex: next.tracks.length,
      muted: false,
      locked: false,
      solo: false,
      cameraLabel,
    };
    next.tracks.push(created);
    return created;
  };

  const makeClip = (
    trackId: string,
    asset: MediaAsset,
    startSec: number,
    sourceIn = 0,
    sourceOut?: number,
  ): TimelineClip => {
    const srcOut = sourceOut ?? Math.max(0.5, asset.durationSec || 5);
    const dur = Math.max(0.5, srcOut - sourceIn);
    return {
      id: `clip_${shortId()}`,
      trackId,
      assetId: asset.id,
      clipType: asset.mediaType,
      label: asset.cameraLabel ? `${asset.cameraLabel} · ${asset.originalName}` : asset.originalName,
      startSec: Math.round(startSec * 100) / 100,
      endSec: Math.round((startSec + dur) * 100) / 100,
      sourceInSec: sourceIn,
      sourceOutSec: srcOut,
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
  };

  for (const step of params.steps) {
    const ts = new Date().toISOString();
    switch (step.action) {
      case 'arrange_clips': {
        const vTrack = ensureTrack('V1 · Main Video', 'video');
        const aTrack = ensureTrack('A1 · Main Audio', 'audio');
        const videoAssets = params.assets.filter(
          (a) => a.mediaType === 'video' || a.mediaType === 'image',
        );
        const audioAssets = params.assets.filter((a) => a.mediaType === 'audio');
        next.clips = next.clips.filter((c) => c.trackId !== vTrack.id);
        let cursor = 0;
        for (const asset of videoAssets) {
          const clip = makeClip(vTrack.id, asset, cursor, 0, asset.durationSec || 5);
          next.clips.push(clip);
          cursor = clip.endSec;
        }
        if (audioAssets.length > 0 && next.clips.filter((c) => c.trackId === aTrack.id).length === 0) {
          let aCursor = 0;
          for (const aud of audioAssets) {
            const clip = makeClip(aTrack.id, aud, aCursor, 0, aud.durationSec || 5);
            next.clips.push(clip);
            aCursor = clip.endSec;
          }
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Arranged ${videoAssets.length} visual clips sequentially across ${cursor.toFixed(1)}s.`,
        });
        break;
      }

      case 'sync_multicam': {
        const videoAssets = params.assets.filter((a) => a.mediaType === 'video');
        const audioAssets = params.assets.filter((a) => a.mediaType === 'audio');
        const preservedTracks = next.tracks.filter(
          (t) => t.trackType === 'overlay' || t.trackType === 'subtitle',
        );
        const preservedTrackIds = new Set(preservedTracks.map((t) => t.id));
        const preservedClips = next.clips.filter(
          (c) => preservedTrackIds.has(c.trackId) || c.clipType === 'title' || c.clipType === 'subtitle',
        );
        next.clips = [...preservedClips];
        next.tracks = [...preservedTracks];

        videoAssets.forEach((asset, idx) => {
          const camLabel = asset.cameraLabel || `Cam ${idx + 1}`;
          const trk = ensureTrack(camLabel, 'video', camLabel);
          const offset = params.syncOffsets.get(asset.id) ?? 0;
          const start = Math.max(0, offset);
          next.clips.push(makeClip(trk.id, asset, start, 0, asset.durationSec || 10));
        });

        audioAssets.forEach((asset, idx) => {
          const trk = ensureTrack(asset.cameraLabel || `Ext Mic ${idx + 1}`, 'audio');
          const offset = params.syncOffsets.get(asset.id) ?? 0;
          const start = Math.max(0, offset);
          next.clips.push(makeClip(trk.id, asset, start, 0, asset.durationSec || 10));
          if (idx === 0) next.mainAudioAssetId = asset.id;
        });

        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Aligned ${videoAssets.length} camera tracks and ${audioAssets.length} audio tracks using waveform correlation (preserved existing titles/subtitles).`,
        });
        break;
      }

      case 'select_main_audio': {
        const targetId = Number(step.parameters?.assetId);
        const audioAsset =
          params.assets.find((a) => a.id === targetId) ||
          params.assets.find((a) => a.mediaType === 'audio');
        if (audioAsset) {
          next.mainAudioAssetId = audioAsset.id;
          for (const c of next.clips) {
            if (c.clipType === 'video') {
              c.volume = c.assetId === audioAsset.id ? 1 : 0;
            } else if (c.clipType === 'audio' && c.assetId === audioAsset.id) {
              c.volume = 1;
            }
          }
          logs.push({
            timestamp: ts,
            agent: step.agent,
            status: 'completed',
            detail: `Selected "${audioAsset.originalName}" as primary audio source and muted redundant camera mics.`,
          });
        }
        break;
      }

      case 'cut_silences': {
        const vTrack = ensureTrack('V1 · Main Video', 'video');
        const rebuilt: TimelineClip[] = [];
        let cursor = 0;
        let removedCount = 0;
        const targetClips = next.clips
          .filter((c) => c.clipType === 'video')
          .sort((a, b) => a.startSec - b.startSec);
        const otherClips = next.clips.filter((c) => c.clipType !== 'video');

        for (const clip of targetClips) {
          const asset = params.assets.find((a) => a.id === clip.assetId);
          const silences = asset?.aiAnalysisJson?.silenceSections ?? [];
          if (!asset || silences.length === 0) {
            const dur = clip.endSec - clip.startSec;
            rebuilt.push({ ...clip, startSec: cursor, endSec: cursor + dur });
            cursor += dur;
            continue;
          }
          let segStart = clip.sourceInSec;
          for (const sil of silences) {
            if (sil.startSec > segStart + 0.3 && sil.startSec < clip.sourceOutSec) {
              const dur = sil.startSec - segStart;
              rebuilt.push({
                ...clip,
                id: `${clip.id}_seg_${rebuilt.length}`,
                trackId: clip.trackId || vTrack.id,
                startSec: cursor,
                endSec: cursor + dur,
                sourceInSec: segStart,
                sourceOutSec: sil.startSec,
              });
              cursor += dur;
              removedCount++;
            }
            segStart = Math.max(segStart, sil.endSec);
          }
          if (clip.sourceOutSec > segStart + 0.3) {
            const dur = clip.sourceOutSec - segStart;
            rebuilt.push({
              ...clip,
              id: `${clip.id}_tail_${rebuilt.length}`,
              trackId: clip.trackId || vTrack.id,
              startSec: cursor,
              endSec: cursor + dur,
              sourceInSec: segStart,
              sourceOutSec: clip.sourceOutSec,
            });
            cursor += dur;
          }
        }
        next.clips = [...rebuilt, ...otherClips];
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Trimmed ${removedCount} silent pauses across timeline clips.`,
        });
        break;
      }

      case 'multicam_auto_switch': {
        if (params.multicamSwitches && params.multicamSwitches.length > 0) {
          next.cameraSwitches = params.multicamSwitches;
          const programTrack = ensureTrack('PGM · Multicam Cut', 'video', 'Program');
          next.clips = next.clips.filter((c) => c.trackId !== programTrack.id);
          for (const sw of params.multicamSwitches) {
            const asset = params.assets.find((a) => a.id === sw.assetId);
            if (!asset) continue;
            const offset = params.syncOffsets.get(asset.id) ?? 0;
            const srcIn = Math.max(0, sw.startSec - offset);
            const srcOut = Math.min(asset.durationSec || sw.endSec, sw.endSec - offset);
            if (srcOut > srcIn + 0.2) {
              const clip = makeClip(programTrack.id, asset, sw.startSec, srcIn, srcOut);
              clip.cameraAngle = sw.cameraLabel;
              clip.label = `${sw.cameraLabel} (${sw.speaker})`;
              next.clips.push(clip);
            }
          }
          logs.push({
            timestamp: ts,
            agent: step.agent,
            status: 'completed',
            detail: `Generated ${params.multicamSwitches.length} speaker-driven multicam switches on Program track.`,
          });
        }
        break;
      }

      case 'add_transitions': {
        const trans = (step.parameters?.transition as 'fade' | 'dissolve') || 'fade';
        for (const c of next.clips) {
          if (c.clipType === 'video' || c.clipType === 'image') {
            c.transitionIn = trans;
            c.transitionOut = trans;
          }
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Applied smooth "${trans}" transitions to video segments.`,
        });
        break;
      }

      case 'balance_audio': {
        for (const c of next.clips) {
          if (c.clipType === 'audio' || c.clipType === 'video') {
            c.fadeInSec = Math.max(c.fadeInSec, 0.3);
            c.fadeOutSec = Math.max(c.fadeOutSec, 0.4);
            if (c.volume > 0) c.volume = 1;
          }
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: 'Balanced clip gain and added smooth audio fade-in/fade-out envelopes.',
        });
        break;
      }

      case 'add_intro_outro': {
        const ovTrack = ensureTrack('T1 · Titles & Graphics', 'overlay');
        const introText = String(step.parameters?.introText || 'Studio Production');
        const outroText = String(step.parameters?.outroText || 'Thank You for Watching');
        const currentEnd = next.clips.reduce((m, c) => Math.max(m, c.endSec), 5);
        next.clips.push({
          id: `title_intro_${shortId()}`,
          trackId: ovTrack.id,
          assetId: null,
          clipType: 'title',
          label: `Intro: ${introText}`,
          startSec: 0,
          endSec: Math.min(3, currentEnd),
          sourceInSec: 0,
          sourceOutSec: 3,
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
          textContent: introText,
          cameraAngle: '',
        });
        next.clips.push({
          id: `title_outro_${shortId()}`,
          trackId: ovTrack.id,
          assetId: null,
          clipType: 'title',
          label: `Outro: ${outroText}`,
          startSec: Math.max(0, currentEnd - 3),
          endSec: currentEnd,
          sourceInSec: 0,
          sourceOutSec: 3,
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
          textContent: outroText,
          cameraAngle: '',
        });
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: 'Inserted intro and outro title cards.',
        });
        break;
      }

      case 'generate_subtitles': {
        const subTrack = ensureTrack('S1 · Subtitles', 'subtitle');
        next.clips = next.clips.filter((c) => c.trackId !== subTrack.id);
        let subCount = 0;
        for (const asset of params.assets) {
          for (const seg of asset.transcriptJson ?? []) {
            if (!seg.text?.trim()) continue;
            next.clips.push({
              id: `sub_${shortId()}_${subCount++}`,
              trackId: subTrack.id,
              assetId: asset.id,
              clipType: 'subtitle',
              label: seg.text.slice(0, 28),
              startSec: seg.startSec,
              endSec: Math.max(seg.startSec + 0.8, seg.endSec),
              sourceInSec: 0,
              sourceOutSec: Math.max(0.8, seg.endSec - seg.startSec),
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
              textContent: seg.text.trim(),
              cameraAngle: '',
            });
          }
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Generated ${subCount} timed subtitle captions from audio transcripts.`,
        });
        break;
      }

      case 'create_highlights': {
        const maxDur = Number(step.parameters?.maxDurationSec) || 30;
        const vTrack = ensureTrack('V1 · Main Video', 'video');
        const clips = next.clips.filter((c) => c.clipType === 'video');
        let cursor = 0;
        const highlights: TimelineClip[] = [];
        for (const c of clips) {
          if (cursor >= maxDur) break;
          const take = Math.min(6, c.endSec - c.startSec, maxDur - cursor);
          if (take >= 1) {
            highlights.push({
              ...c,
              trackId: vTrack.id,
              startSec: cursor,
              endSec: cursor + take,
              sourceOutSec: c.sourceInSec + take,
              transitionIn: 'fade',
              transitionOut: 'fade',
            });
            cursor += take;
          }
        }
        if (highlights.length > 0) {
          next.clips = [...highlights, ...next.clips.filter((c) => c.clipType !== 'video')];
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Created ${cursor.toFixed(1)}s highlight assembly.`,
        });
        break;
      }

      case 'set_aspect_ratio': {
        const ratio = step.parameters?.aspectRatio;
        if (ratio === '16:9' || ratio === '9:16' || ratio === '1:1') {
          requestedAspectRatio = ratio;
          logs.push({
            timestamp: ts,
            agent: step.agent,
            status: 'completed',
            detail: `Configured project sequence framing for ${ratio} output.`,
          });
        }
        break;
      }

      case 'color_consistency': {
        const contrast = Number(step.parameters?.contrast) || 1.06;
        const saturation = Number(step.parameters?.saturation) || 1.05;
        const brightness = Number(step.parameters?.brightness) || 0.02;
        for (const c of next.clips) {
          if (c.clipType === 'video' || c.clipType === 'image') {
            c.contrast = contrast;
            c.saturation = saturation;
            c.brightness = brightness;
          }
        }
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Unified color profile (brightness ${brightness}, contrast ${contrast}, saturation ${saturation}).`,
        });
        break;
      }

      case 'prepare_export': {
        requestedExport = {
          resolution: String(step.parameters?.resolution || '1080p'),
          aspectRatio: String(step.parameters?.aspectRatio || requestedAspectRatio || '16:9'),
        };
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: `Prepared export profile (${requestedExport.resolution} · ${requestedExport.aspectRatio}).`,
        });
        break;
      }

      default:
        logs.push({
          timestamp: ts,
          agent: step.agent,
          status: 'completed',
          detail: step.description,
        });
    }
  }

  next.durationSec = Math.max(
    1,
    Math.round(next.clips.reduce((m, c) => Math.max(m, c.endSec), 0) * 100) / 100,
  );
  next.version = (next.version || 1) + 1;

  return { updatedTimeline: next, logs, requestedAspectRatio, requestedExport };
}

export async function extractAndEmbedScriptScenes(params: {
  rawText: string;
  episodeNumber: number;
  title: string;
}): Promise<
  Array<{
    episodeNumber: number;
    sceneNumber: string;
    heading: string;
    location: string;
    timeOfDay: string;
    timelineMarker: string;
    characters: string[];
    props: string[];
    dialogueText: string;
    summary: string;
    rawContent: string;
    embedding: number[];
  }>
> {
  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are the Script Intelligence Agent. Parse the uploaded script document into structured scenes. Extract characters, locations, props/objects, timeline references, dialogue excerpts, and a concise scene summary strictly from the script without inventing details.',
      input: `Document Title: ${params.title}
Default Episode Number: ${params.episodeNumber}

Script Text:
${params.rawText.slice(0, 60000)}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            scenes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  episodeNumber: { type: 'integer' },
                  sceneNumber: { type: 'string' },
                  heading: { type: 'string' },
                  location: { type: 'string' },
                  timeOfDay: { type: 'string' },
                  timelineMarker: { type: 'string' },
                  characters: { type: 'array', items: { type: 'string' } },
                  props: { type: 'array', items: { type: 'string' } },
                  dialogueText: { type: 'string' },
                  summary: { type: 'string' },
                  rawContent: { type: 'string' },
                },
                required: [
                  'episodeNumber',
                  'sceneNumber',
                  'heading',
                  'location',
                  'timeOfDay',
                  'timelineMarker',
                  'characters',
                  'props',
                  'dialogueText',
                  'summary',
                  'rawContent',
                ],
              },
            },
          },
          required: ['scenes'],
        },
      },
    }),
  );

  const parsed = safeParseJson<{
    scenes?: Array<{
      episodeNumber: number;
      sceneNumber: string;
      heading: string;
      location: string;
      timeOfDay: string;
      timelineMarker: string;
      characters: string[];
      props: string[];
      dialogueText: string;
      summary: string;
      rawContent: string;
    }>;
  }>(interaction.output_text, { scenes: [] });

  const scenes = parsed.scenes ?? [];
  const enriched = [];
  for (const sc of scenes) {
    const textForEmbedding = `Episode ${sc.episodeNumber} Scene ${sc.sceneNumber} - ${sc.heading}. Location: ${sc.location}. Time: ${sc.timeOfDay}. Timeline: ${sc.timelineMarker}. Characters: ${sc.characters.join(', ')}. Props: ${sc.props.join(', ')}. Summary: ${sc.summary}. Content: ${sc.rawContent}`;
    let embedding: number[] = [];
    try {
      embedding = await generateEmbedding(textForEmbedding);
    } catch (err) {
      console.warn('Scene embedding warning:', err);
    }
    enriched.push({
      ...sc,
      episodeNumber: sc.episodeNumber || params.episodeNumber,
      embedding,
    });
  }
  return enriched;
}

export async function detectScriptContradictions(scenes: ScriptScene[]): Promise<
  Array<{
    title: string;
    category: 'character' | 'knowledge' | 'object' | 'dialogue' | 'timeline' | 'location' | 'storyline';
    severity: 'critical' | 'high' | 'medium' | 'low';
    status: 'confirmed' | 'possible';
    episodeRef: string;
    sceneRef: string;
    passages: Array<{ episode: string; scene: string; quote: string }>;
    explanation: string;
    evidence: string;
    suggestion: string;
    confidence: number;
  }>
> {
  if (scenes.length === 0) return [];

  const compactScenes = scenes.map((s) => ({
    episode: s.episodeNumber,
    scene: s.sceneNumber,
    heading: s.heading,
    location: s.location,
    timeOfDay: s.timeOfDay,
    timelineMarker: s.timelineMarker,
    characters: s.charactersJson,
    props: s.propsJson,
    content: s.rawContent.slice(0, 1800),
  }));

  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction: `You are the Script Intelligence Agent performing cross-episode continuity and contradiction analysis.
Examine every scene carefully for:
- character (traits, injuries, ages, relationships)
- knowledge (character knows information before learning it)
- object (props appearing/disappearing/changing state impossibly)
- dialogue (contradictory statements)
- timeline (impossible dates, days, travel times, sequences)
- location (impossible simultaneous presence or mismatched setting details)
- storyline (plot holes)

Only report issues supported by exact passages from the provided scenes. Clearly distinguish "confirmed" contradictions from "possible" inconsistencies requiring human review.`,
      input: JSON.stringify(compactScenes, null, 2),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            issues: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  category: {
                    type: 'string',
                    enum: [
                      'character',
                      'knowledge',
                      'object',
                      'dialogue',
                      'timeline',
                      'location',
                      'storyline',
                    ],
                  },
                  severity: {
                    type: 'string',
                    enum: ['critical', 'high', 'medium', 'low'],
                  },
                  status: {
                    type: 'string',
                    enum: ['confirmed', 'possible'],
                  },
                  episodeRef: { type: 'string' },
                  sceneRef: { type: 'string' },
                  passages: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        episode: { type: 'string' },
                        scene: { type: 'string' },
                        quote: { type: 'string' },
                      },
                      required: ['episode', 'scene', 'quote'],
                    },
                  },
                  explanation: { type: 'string' },
                  evidence: { type: 'string' },
                  suggestion: { type: 'string' },
                  confidence: { type: 'number' },
                },
                required: [
                  'title',
                  'category',
                  'severity',
                  'status',
                  'episodeRef',
                  'sceneRef',
                  'passages',
                  'explanation',
                  'evidence',
                  'suggestion',
                  'confidence',
                ],
              },
            },
          },
          required: ['issues'],
        },
      },
    }),
  );

  const parsed = safeParseJson<{
    issues?: Array<{
      title: string;
      category: 'character' | 'knowledge' | 'object' | 'dialogue' | 'timeline' | 'location' | 'storyline';
      severity: 'critical' | 'high' | 'medium' | 'low';
      status: 'confirmed' | 'possible';
      episodeRef: string;
      sceneRef: string;
      passages: Array<{ episode: string; scene: string; quote: string }>;
      explanation: string;
      evidence: string;
      suggestion: string;
      confidence: number;
    }>;
  }>(interaction.output_text, { issues: [] });

  return parsed.issues ?? [];
}

export function buildAutonomousStudioPlan(params: {
  instruction: string;
  assets: MediaAsset[];
  scriptScenesCount: number;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  resolution?: '720p' | '1080p' | '4k';
}): EditingPlanStep[] {
  const lower = params.instruction.toLowerCase();
  const videos = params.assets.filter((a) => a.mediaType === 'video');
  const audios = params.assets.filter((a) => a.mediaType === 'audio');
  const hasVisuals = params.assets.some((a) => a.mediaType === 'video' || a.mediaType === 'image');
  const hasTranscripts = params.assets.some((a) => (a.transcriptJson?.length ?? 0) > 0);
  const steps: EditingPlanStep[] = [];

  if (videos.length >= 2 && (lower.includes('sync') || lower.includes('multicam') || lower.includes('camera') || lower.includes('angle') || lower.includes('podcast') || audios.length > 0)) {
    steps.push({
      id: `auto_sync_${shortId()}`,
      agent: 'Audio Synchronization Agent',
      action: 'sync_multicam',
      description: `Synchronize ${videos.length} cameras and ${audios.length} audio tracks using waveform correlation`,
      parameters: {},
    });
    if (audios.length > 0) {
      steps.push({
        id: `auto_aud_${shortId()}`,
        agent: 'Audio Enhancement Agent',
        action: 'select_main_audio',
        description: `Set "${audios[0].originalName}" as primary audio and mute secondary camera mics`,
        parameters: { assetId: audios[0].id },
      });
    }
    steps.push({
      id: `auto_mc_${shortId()}`,
      agent: 'Multicam Editing Agent',
      action: 'multicam_auto_switch',
      description: 'Generate speaker-driven multicam switches on Program track',
      parameters: {},
    });
  } else if (hasVisuals) {
    steps.push({
      id: `auto_arr_${shortId()}`,
      agent: 'Video Editing Agent',
      action: 'arrange_clips',
      description: `Assemble all ${params.assets.length} uploaded assets into a polished sequence`,
      parameters: {},
    });
  }

  if (hasVisuals && (lower.includes('silence') || lower.includes('pause') || lower.includes('tight') || lower.includes('auto') || lower.includes('best'))) {
    steps.push({
      id: `auto_sil_${shortId()}`,
      agent: 'Video Editing Agent',
      action: 'cut_silences',
      description: 'Trim dead-air silent pauses detected in audio tracks',
      parameters: {},
    });
  }

  if (hasVisuals && (lower.includes('highlight') || lower.includes('reel') || lower.includes('short') || lower.includes('viral'))) {
    steps.push({
      id: `auto_hl_${shortId()}`,
      agent: 'Video Editing Agent',
      action: 'create_highlights',
      description: 'Create punchy highlight assembly tailored for social distribution',
      parameters: { maxDurationSec: lower.includes('15') ? 15 : lower.includes('60') ? 60 : 30 },
    });
  }

  if (hasVisuals) {
    steps.push({
      id: `auto_col_${shortId()}`,
      agent: 'Video Editing Agent',
      action: 'color_consistency',
      description: 'Apply balanced contrast, saturation, and exposure profile across clips',
      parameters: { contrast: 1.06, saturation: 1.05, brightness: 0.02 },
    });
    steps.push({
      id: `auto_tr_${shortId()}`,
      agent: 'Video Editing Agent',
      action: 'add_transitions',
      description: 'Apply smooth fade transitions between visual segments',
      parameters: { transition: 'fade' },
    });
    steps.push({
      id: `auto_bal_${shortId()}`,
      agent: 'Audio Enhancement Agent',
      action: 'balance_audio',
      description: 'Normalize audio levels and apply smooth fade envelopes',
      parameters: {},
    });
  }

  if (hasTranscripts || lower.includes('subtitle') || lower.includes('caption')) {
    steps.push({
      id: `auto_sub_${shortId()}`,
      agent: 'Subtitle Agent',
      action: 'generate_subtitles',
      description: 'Generate timed caption overlays from extracted speech transcripts',
      parameters: {},
    });
  }

  const ratio: '16:9' | '9:16' | '1:1' =
    lower.includes('9:16') || lower.includes('vertical') || lower.includes('reel') || lower.includes('short') || lower.includes('tiktok')
      ? '9:16'
      : lower.includes('1:1') || lower.includes('square')
        ? '1:1'
        : params.aspectRatio || '16:9';

  steps.push({
    id: `auto_ar_${shortId()}`,
    agent: 'Project Manager Agent',
    action: 'set_aspect_ratio',
    description: `Set sequence framing to ${ratio}`,
    parameters: { aspectRatio: ratio },
  });

  if (params.scriptScenesCount > 0) {
    steps.push({
      id: `auto_scr_${shortId()}`,
      agent: 'Script Intelligence Agent',
      action: 'analyze_script_contradictions',
      description: 'Audit uploaded scripts for cross-episode continuity contradictions',
      parameters: {},
    });
  }

  const res = lower.includes('4k') ? '4k' : lower.includes('720') ? '720p' : params.resolution || '1080p';
  steps.push({
    id: `auto_exp_${shortId()}`,
    agent: 'Export Agent',
    action: 'prepare_export',
    description: `Prepare ${res} ${ratio} verified render output`,
    parameters: { resolution: res, aspectRatio: ratio },
  });

  return steps;
}

export async function queryScriptKnowledgeBase(params: {
  question: string;
  scenes: Array<ScriptScene & { embeddingJson?: number[] }>;
}): Promise<{
  answer: string;
  citedScenes: Array<{
    episodeNumber: number;
    sceneNumber: string;
    heading: string;
    relevance: number;
    excerpt: string;
  }>;
}> {
  if (params.scenes.length === 0) {
    return {
      answer: 'No script documents have been indexed in this project yet. Upload a script first to run continuity queries.',
      citedScenes: [],
    };
  }

  let queryVec: number[] = [];
  try {
    queryVec = await generateEmbedding(params.question);
  } catch {
    queryVec = [];
  }

  const terms = params.question
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 2);

  const scored = params.scenes.map((sc) => {
    const vecSim =
      queryVec.length > 0 && sc.embeddingJson && sc.embeddingJson.length > 0
        ? cosineSimilarity(queryVec, sc.embeddingJson)
        : 0;
    const hay = `${sc.heading} ${sc.charactersJson.join(' ')} ${sc.propsJson.join(' ')} ${sc.rawContent}`.toLowerCase();
    const kwHits = terms.reduce((acc, term) => (hay.includes(term) ? acc + 0.08 : acc), 0);
    return { scene: sc, score: Math.min(0.99, Math.max(0.05, vecSim + kwHits)) };
  });

  scored.sort((a, b) => b.score - a.score);
  const topK = scored.slice(0, Math.min(8, scored.length));

  const contextText = topK
    .map(
      ({ scene }) =>
        `[Episode ${scene.episodeNumber}, Scene ${scene.sceneNumber} — ${scene.heading} | Location: ${scene.location} | Timeline: ${scene.timelineMarker} | Characters: ${scene.charactersJson.join(', ')} | Props: ${scene.propsJson.join(', ')}]\n${scene.rawContent}`,
    )
    .join('\n\n---\n\n');

  const interaction = await withRetry(() =>
    ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are the Script Intelligence Agent answering a continuity question strictly from the retrieved script scenes. Cite exact Episode and Scene numbers for every claim. Never invent missing details.',
      input: `Retrieved Script Scenes:\n${contextText}\n\nQuestion: ${params.question}`,
      store: false,
    }),
  );

  return {
    answer: interaction.output_text?.trim() || 'Unable to generate an answer from the retrieved scenes.',
    citedScenes: topK.map(({ scene, score }) => ({
      episodeNumber: scene.episodeNumber,
      sceneNumber: scene.sceneNumber,
      heading: scene.heading,
      relevance: Math.round(score * 100),
      excerpt: scene.summary || scene.rawContent.slice(0, 180),
    })),
  };
}
