import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { WebSocketServer, type WebSocket } from 'ws';
import { and, desc, eq } from 'drizzle-orm';

import { db } from './src/db/index.ts';
import {
  aiConversations,
  aiTasks,
  exportJobs,
  mediaAssets,
  projects,
  scriptContradictions,
  scriptDocuments,
  scriptScenes,
  syncRecords,
  timelines,
} from './src/db/schema.ts';
import { getOrCreateUser, updateUserSettings } from './src/db/users.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  UPLOADS_DIR,
  computeAudioSyncOffset,
  createStarterAudioWav,
  createStarterVideoFromStill,
  detectSilenceSections,
  ensureStorageDirs,
  extractAudioEnvelopeAndWaveform,
  generateThumbnail,
  probeMediaFile,
} from './src/server/mediaEngine.ts';
import {
  cancelActiveRender,
  renderTimelineToFile,
  resolveDimensions,
} from './src/server/renderEngine.ts';
import { extractScriptText } from './src/server/scriptParser.ts';
import {
  analyzeUploadedMediaWithGemini,
  applyEditingStepsToTimeline,
  detectScriptContradictions,
  extractAndEmbedScriptScenes,
  generateMulticamSwitchPlanWithGemini,
  orchestrateStudioInstruction,
  queryScriptKnowledgeBase,
} from './src/server/gemini.ts';
import type {
  EditingPlanStep,
  MediaAiAnalysis,
  MediaAsset,
  MediaTranscriptSegment,
  ScriptScene,
  TimelineState,
} from './src/types/studio.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();
const server = http.createServer(app);

// WebSocket hub for live render and background task progress
const wss = new WebSocketServer({ server, path: '/ws' });
const wsClients = new Set<WebSocket>();

wss.on('connection', (ws) => {
  wsClients.add(ws);
  ws.on('close', () => wsClients.delete(ws));
});

function broadcastEvent(event: Record<string, unknown>): void {
  const payload = JSON.stringify(event);
  for (const client of wsClients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Configure Multer disk storage
const uploadStorage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    await ensureStorageDirs();
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${ext}`);
  },
});

const uploadMiddleware = multer({
  storage: uploadStorage,
  limits: { fileSize: 250 * 1024 * 1024 },
});

function inferMediaType(mimeType: string, originalName: string): 'video' | 'audio' | 'image' | null {
  const lower = originalName.toLowerCase();
  if (
    mimeType.startsWith('video/') ||
    ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].some((e) => lower.endsWith(e))
  ) {
    return 'video';
  }
  if (
    mimeType.startsWith('audio/') ||
    ['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.flac'].some((e) => lower.endsWith(e))
  ) {
    return 'audio';
  }
  if (
    mimeType.startsWith('image/') ||
    ['.jpg', '.jpeg', '.png', '.webp'].some((e) => lower.endsWith(e))
  ) {
    return 'image';
  }
  return null;
}

function defaultTimelineState(projectId: number): TimelineState {
  return {
    projectId,
    name: 'Main Sequence',
    durationSec: 30,
    playheadSec: 0,
    zoomLevel: 1,
    version: 1,
    tracks: [
      { id: 'trk_v1', name: 'V1 · Main Video', trackType: 'video', orderIndex: 0, muted: false, locked: false, solo: false, cameraLabel: 'Cam A' },
      { id: 'trk_v2', name: 'V2 · Overlay / Cam B', trackType: 'video', orderIndex: 1, muted: false, locked: false, solo: false, cameraLabel: 'Cam B' },
      { id: 'trk_t1', name: 'T1 · Titles & Graphics', trackType: 'overlay', orderIndex: 2, muted: false, locked: false, solo: false, cameraLabel: '' },
      { id: 'trk_s1', name: 'S1 · Subtitles', trackType: 'subtitle', orderIndex: 3, muted: false, locked: false, solo: false, cameraLabel: '' },
      { id: 'trk_a1', name: 'A1 · Dialogue / Mic', trackType: 'audio', orderIndex: 4, muted: false, locked: false, solo: false, cameraLabel: '' },
      { id: 'trk_a2', name: 'A2 · Music / Ambience', trackType: 'audio', orderIndex: 5, muted: false, locked: false, solo: false, cameraLabel: '' },
    ],
    clips: [],
    markers: [],
    mainAudioAssetId: null,
    cameraSwitches: [],
  };
}

async function resolveCurrentUser(req: AuthRequest) {
  const uid = req.user!.uid;
  const email = req.user!.email ?? 'studio-user@example.com';
  const name = typeof req.user!.name === 'string' ? req.user!.name : '';
  const picture = typeof req.user!.picture === 'string' ? req.user!.picture : '';
  return getOrCreateUser(uid, email, name, picture);
}

async function verifyProjectOwner(projectId: number, userId: number) {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'ai-creative-studio' });
});

// Auth & User Profile
app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    res.json({ user });
  } catch (err) {
    console.error('Auth profile error:', err);
    res.status(500).json({ error: 'Failed to load user profile' });
  }
});

app.put('/api/auth/settings', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const { settings, displayName } = req.body as {
      settings: typeof user.settingsJson;
      displayName?: string;
    };
    const updated = await updateUserSettings(user.uid, settings, displayName);
    res.json({ user: updated });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Failed to save user settings' });
  }
});

// Projects CRUD
app.get('/api/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const userProjects = await db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, user.id))
      .orderBy(desc(projects.updatedAt));
    res.json({ projects: userProjects });
  } catch (err) {
    console.error('List projects error:', err);
    res.status(500).json({ error: 'Failed to load projects' });
  }
});

app.post('/api/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const { name, description, workspaceType, aspectRatio, resolution, fps } = req.body as {
      name: string;
      description?: string;
      workspaceType?: string;
      aspectRatio?: string;
      resolution?: string;
      fps?: number;
    };

    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Project name is required' });
      return;
    }

    const [created] = await db
      .insert(projects)
      .values({
        ownerId: user.id,
        name: name.trim(),
        description: description?.trim() || '',
        workspaceType: workspaceType || 'unified',
        aspectRatio: aspectRatio || user.settingsJson.defaultAspectRatio || '16:9',
        resolution: resolution || user.settingsJson.defaultResolution || '1080p',
        fps: fps || user.settingsJson.defaultFps || 30,
      })
      .returning();

    const initTimeline = defaultTimelineState(created.id);
    await db.insert(timelines).values({
      projectId: created.id,
      name: initTimeline.name,
      durationSec: initTimeline.durationSec,
      playheadSec: 0,
      zoomLevel: 1,
      stateJson: initTimeline as unknown as Record<string, unknown>,
      version: 1,
    });

    res.status(201).json({ project: created });
  } catch (err) {
    console.error('Create project error:', err);
    res.status(500).json({ error: 'Failed to create project' });
  }
});

app.put('/api/projects/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const { name, description, aspectRatio, resolution, fps, status } = req.body as Partial<typeof project>;
    const [updated] = await db
      .update(projects)
      .set({
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(aspectRatio !== undefined ? { aspectRatio } : {}),
        ...(resolution !== undefined ? { resolution } : {}),
        ...(fps !== undefined ? { fps } : {}),
        ...(status !== undefined ? { status } : {}),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    res.json({ project: updated });
  } catch (err) {
    console.error('Update project error:', err);
    res.status(500).json({ error: 'Failed to update project' });
  }
});

app.delete('/api/projects/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    await db.delete(projects).where(eq(projects.id, projectId));
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete project error:', err);
    res.status(500).json({ error: 'Failed to delete project' });
  }
});

// Starter Production Kit (generates real playable MP4s, WAV, and multi-episode scripts for instant testing)
app.post('/api/projects/:id/starter-kit', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    await ensureStorageDirs();
    const imagesDir = path.resolve(process.cwd(), 'src/assets/images');
    const files = await fsp.readdir(imagesDir).catch(() => []);
    const wideImg = files.find((f) => f.startsWith('sample_podcast_wide')) || files[0];
    const closeImg = files.find((f) => f.startsWith('sample_podcast_closeup')) || files[0];

    if (!wideImg || !closeImg) {
      res.status(500).json({ error: 'Studio sample stills missing on disk' });
      return;
    }

    const camAPath = path.join(UPLOADS_DIR, `starter_cam_a_${projectId}_${Date.now()}.mp4`);
    const camBPath = path.join(UPLOADS_DIR, `starter_cam_b_${projectId}_${Date.now()}.mp4`);
    const micPath = path.join(UPLOADS_DIR, `starter_ext_mic_${projectId}_${Date.now()}.wav`);

    await Promise.all([
      createStarterVideoFromStill(path.join(imagesDir, wideImg), camAPath, 12, 220, 'speech_a'),
      createStarterVideoFromStill(path.join(imagesDir, closeImg), camBPath, 12, 277, 'speech_b'),
      createStarterAudioWav(micPath, 12),
    ]);

    const starterFiles = [
      {
        filePath: camAPath,
        originalName: 'CamA_Studio_Wide.mp4',
        mimeType: 'video/mp4',
        mediaType: 'video' as const,
        cameraLabel: 'Cam A',
        folder: 'Multicam',
        transcript: [
          { startSec: 0.4, endSec: 3.8, speaker: 'Marcus', text: 'Welcome back to the editing suite. Today we are breaking down our sequence.' },
          { startSec: 4.4, endSec: 7.8, speaker: 'Elena', text: 'Notice how the continuity shift in Episode Two changes the whole reveal.' },
        ],
        summary: 'Wide two-shot studio interview angle with boom audio reference.',
      },
      {
        filePath: camBPath,
        originalName: 'CamB_Director_Close.mp4',
        mimeType: 'video/mp4',
        mediaType: 'video' as const,
        cameraLabel: 'Cam B',
        folder: 'Multicam',
        transcript: [
          { startSec: 2.0, endSec: 5.5, speaker: 'Marcus', text: 'When we cut to the close-up, the viewer catches the subtle reaction.' },
          { startSec: 8.1, endSec: 11.4, speaker: 'Marcus', text: 'Let us synchronize the external mic track before locking the cut.' },
        ],
        summary: 'Close-up director reaction angle with clean key lighting.',
      },
      {
        filePath: micPath,
        originalName: 'ExtMic_Broadcast_Master.wav',
        mimeType: 'audio/wav',
        mediaType: 'audio' as const,
        cameraLabel: 'Ext Mic',
        folder: 'Audio',
        transcript: [
          { startSec: 0.4, endSec: 3.8, speaker: 'Marcus', text: 'Welcome back to the editing suite. Today we are breaking down our sequence.' },
          { startSec: 4.4, endSec: 7.8, speaker: 'Elena', text: 'Notice how the continuity shift in Episode Two changes the whole reveal.' },
          { startSec: 8.1, endSec: 11.4, speaker: 'Marcus', text: 'Let us synchronize the external mic track before locking the cut.' },
        ],
        summary: 'Primary dual-speaker broadcast WAV master recording.',
      },
    ];

    const createdAssets = [];
    for (const sf of starterFiles) {
      const stat = await fsp.stat(sf.filePath);
      const probed = await probeMediaFile(sf.filePath);
      const thumbPath = await generateThumbnail(sf.filePath, sf.mediaType, `thumb_${projectId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      const { waveform } = await extractAudioEnvelopeAndWaveform(sf.filePath, 120);

      const [inserted] = await db
        .insert(mediaAssets)
        .values({
          projectId,
          userId: user.id,
          fileName: path.basename(sf.filePath),
          originalName: sf.originalName,
          folder: sf.folder,
          mimeType: sf.mimeType,
          mediaType: sf.mediaType,
          filePath: sf.filePath,
          thumbnailPath: thumbPath,
          waveformJson: waveform,
          fileSizeBytes: stat.size,
          durationSec: probed.durationSec,
          width: probed.width,
          height: probed.height,
          fps: probed.fps,
          hasAudio: probed.hasAudio,
          audioChannels: probed.audioChannels,
          sampleRate: probed.sampleRate,
          cameraLabel: sf.cameraLabel,
          aiAnalysisJson: {
            summary: sf.summary,
            visualTags: ['studio', 'interview', 'dialogue'],
            scenes: [{ startSec: 0, endSec: probed.durationSec, description: sf.summary }],
            silenceSections: [{ startSec: 3.9, endSec: 4.3 }],
            audioQuality: sf.mediaType === 'audio' ? 'Broadcast Master (44.1kHz PCM)' : 'Camera Scratch Audio',
            speakerSegments: sf.transcript.map((t) => ({ startSec: t.startSec, endSec: t.endSec, speaker: t.speaker })),
          },
          transcriptJson: sf.transcript,
          status: 'ready',
        })
        .returning();
      createdAssets.push(inserted);
    }

    // Seed two multi-episode script documents with realistic continuity issues
    const ep1Text = `EPISODE 1: THE GLASS ARCHIVE

SCENE 1 - INT. OBSERVATORY LAB - NIGHT (DAY 1, 11:15 PM)
DR. CLAIRE VANCE examines a cracked silver pocket watch on the steel desk. Her left wrist is wrapped in a fresh white bandage.
CLAIRE: The watch stopped at 10:42. Nobody leaves this wing before dawn.
DETECTIVE HALE enters holding a brass keycard.
HALE: The vault cipher is still locked inside Director Rowan's safe.

SCENE 2 - EXT. HARBOR PIER - MORNING (DAY 2, 7:30 AM)
HALE meets MARA at the ferry dock.
HALE: I haven't told Claire about the missing cipher yet. Keep it quiet until Friday.`;

    const ep2Text = `EPISODE 2: STATIC ON CHANNEL FOUR

SCENE 1 - INT. OBSERVATORY LAB - MORNING (DAY 2, 8:00 AM)
CLAIRE types rapidly with both uninjured hands, no bandage visible. The silver pocket watch is missing from the steel desk; a gold compass sits in its place.
CLAIRE: Since Hale already told me last night that the vault cipher was stolen, we have to move to Sector 9.
ROWAN: Impossible. The harbor ferry doesn't run on Tuesdays.`;

    const [doc1] = await db
      .insert(scriptDocuments)
      .values({
        projectId,
        userId: user.id,
        title: 'Episode 1 — The Glass Archive',
        fileName: 'Episode_01_The_Glass_Archive.txt',
        fileFormat: 'txt',
        episodeNumber: 1,
        seasonNumber: 1,
        rawText: ep1Text,
        status: 'indexed',
        sceneCount: 2,
      })
      .returning();

    const [doc2] = await db
      .insert(scriptDocuments)
      .values({
        projectId,
        userId: user.id,
        title: 'Episode 2 — Static on Channel Four',
        fileName: 'Episode_02_Static_Channel_Four.txt',
        fileFormat: 'txt',
        episodeNumber: 2,
        seasonNumber: 1,
        rawText: ep2Text,
        status: 'indexed',
        sceneCount: 1,
      })
      .returning();

    await db.insert(scriptScenes).values([
      {
        projectId,
        documentId: doc1.id,
        episodeNumber: 1,
        sceneNumber: '1',
        heading: 'INT. OBSERVATORY LAB - NIGHT',
        location: 'Observatory Lab',
        timeOfDay: 'NIGHT',
        timelineMarker: 'Day 1, 11:15 PM',
        charactersJson: ['Dr. Claire Vance', 'Detective Hale'],
        propsJson: ['Cracked silver pocket watch', 'White wrist bandage', 'Brass keycard'],
        dialogueText: 'CLAIRE: The watch stopped at 10:42. HALE: The vault cipher is still locked inside Director Rowan safe.',
        summary: 'Claire inspects the stopped silver watch with a bandaged left wrist while Hale notes the vault cipher is secure.',
        rawContent: ep1Text.split('SCENE 2')[0],
        embeddingJson: [],
      },
      {
        projectId,
        documentId: doc1.id,
        episodeNumber: 1,
        sceneNumber: '2',
        heading: 'EXT. HARBOR PIER - MORNING',
        location: 'Harbor Pier',
        timeOfDay: 'MORNING',
        timelineMarker: 'Day 2, 7:30 AM',
        charactersJson: ['Detective Hale', 'Mara'],
        propsJson: ['Ferry dock'],
        dialogueText: "HALE: I haven't told Claire about the missing cipher yet. Keep it quiet until Friday.",
        summary: 'Hale explicitly confirms Claire does not yet know the cipher is missing.',
        rawContent: 'SCENE 2' + ep1Text.split('SCENE 2')[1],
        embeddingJson: [],
      },
      {
        projectId,
        documentId: doc2.id,
        episodeNumber: 2,
        sceneNumber: '1',
        heading: 'INT. OBSERVATORY LAB - MORNING',
        location: 'Observatory Lab',
        timeOfDay: 'MORNING',
        timelineMarker: 'Day 2, 8:00 AM',
        charactersJson: ['Dr. Claire Vance', 'Director Rowan'],
        propsJson: ['Gold compass'],
        dialogueText: 'CLAIRE: Since Hale already told me last night that the vault cipher was stolen, we have to move to Sector 9.',
        summary: 'Claire has no wrist bandage, silver watch is replaced by gold compass, and she claims Hale told her last night.',
        rawContent: ep2Text,
        embeddingJson: [],
      },
    ]);

    res.json({ assets: createdAssets, scriptsAdded: 2 });
  } catch (err) {
    console.error('Starter kit error:', err);
    res.status(500).json({ error: 'Failed to create starter studio kit' });
  }
});

// Media Assets Routes
app.get('/api/projects/:id/media', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const assets = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.projectId, projectId))
      .orderBy(desc(mediaAssets.createdAt));

    res.json({ assets });
  } catch (err) {
    console.error('List media error:', err);
    res.status(500).json({ error: 'Failed to load media library' });
  }
});

app.post(
  '/api/projects/:id/media/upload',
  requireAuth,
  uploadMiddleware.array('files', 20),
  async (req: AuthRequest, res) => {
    try {
      const user = await resolveCurrentUser(req);
      const projectId = Number(req.params.id);
      const project = await verifyProjectOwner(projectId, user.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No files uploaded' });
        return;
      }

      const folder = typeof req.body.folder === 'string' && req.body.folder.trim() ? req.body.folder.trim() : 'Root';
      const defaultCameraLabel = typeof req.body.cameraLabel === 'string' ? req.body.cameraLabel.trim() : '';

      const createdAssets = [];
      for (const file of files) {
        const mediaType = inferMediaType(file.mimetype, file.originalname);
        if (!mediaType) {
          await fsp.unlink(file.path).catch(() => {});
          continue;
        }

        const probed = await probeMediaFile(file.path).catch(() => ({
          durationSec: mediaType === 'image' ? 5 : 0,
          width: 0,
          height: 0,
          fps: 30,
          hasAudio: mediaType === 'audio',
          audioChannels: mediaType === 'audio' ? 2 : 0,
          sampleRate: 44100,
        }));

        const thumbPath = await generateThumbnail(
          file.path,
          mediaType,
          `thumb_${projectId}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        );

        const { waveform } =
          mediaType === 'audio' || probed.hasAudio
            ? await extractAudioEnvelopeAndWaveform(file.path, 120)
            : { waveform: [] };

        const silences =
          mediaType === 'audio' || probed.hasAudio
            ? await detectSilenceSections(file.path)
            : [];

        let aiAnalysis: MediaAiAnalysis = {
          summary: `${mediaType} file (${probed.durationSec}s)`,
          visualTags: [mediaType],
          scenes: [],
          silenceSections: silences,
          audioQuality: probed.hasAudio ? 'Standard audio' : 'No audio stream',
          speakerSegments: [],
        };
        let transcript: MediaTranscriptSegment[] = [];

        try {
          const analyzed = await analyzeUploadedMediaWithGemini({
            filePath: file.path,
            mimeType: file.mimetype,
            mediaType,
            originalName: file.originalname,
            durationSec: probed.durationSec || (mediaType === 'image' ? 5 : 0),
            width: probed.width,
            height: probed.height,
            hasAudio: probed.hasAudio,
            silenceSections: silences,
          });
          aiAnalysis = analyzed.aiAnalysis;
          transcript = analyzed.transcript;
        } catch (aiErr) {
          console.warn('AI media analysis warning (asset still saved):', aiErr);
        }

        const [inserted] = await db
          .insert(mediaAssets)
          .values({
            projectId,
            userId: user.id,
            fileName: file.filename,
            originalName: file.originalname,
            folder,
            mimeType: file.mimetype,
            mediaType,
            filePath: file.path,
            thumbnailPath: thumbPath,
            waveformJson: waveform,
            fileSizeBytes: file.size,
            durationSec: mediaType === 'image' ? 5 : probed.durationSec,
            width: probed.width,
            height: probed.height,
            fps: probed.fps,
            hasAudio: probed.hasAudio,
            audioChannels: probed.audioChannels,
            sampleRate: probed.sampleRate,
            cameraLabel: defaultCameraLabel,
            aiAnalysisJson: aiAnalysis,
            transcriptJson: transcript,
            status: 'ready',
          })
          .returning();

        createdAssets.push(inserted);
      }

      res.status(201).json({ assets: createdAssets });
    } catch (err) {
      console.error('Upload media error:', err);
      res.status(500).json({ error: 'Media upload failed' });
    }
  },
);

app.patch('/api/media/:assetId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const assetId = Number(req.params.assetId);
    const existingRows = await db
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.userId, user.id)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Media asset not found' });
      return;
    }

    const { cameraLabel, folder, aiAnalysisJson, transcriptJson } = req.body as Partial<typeof existing>;
    const [updated] = await db
      .update(mediaAssets)
      .set({
        ...(cameraLabel !== undefined ? { cameraLabel } : {}),
        ...(folder !== undefined ? { folder } : {}),
        ...(aiAnalysisJson !== undefined ? { aiAnalysisJson } : {}),
        ...(transcriptJson !== undefined ? { transcriptJson } : {}),
      })
      .where(eq(mediaAssets.id, assetId))
      .returning();

    res.json({ asset: updated });
  } catch (err) {
    console.error('Update media error:', err);
    res.status(500).json({ error: 'Failed to update media metadata' });
  }
});

app.delete('/api/media/:assetId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const assetId = Number(req.params.assetId);
    const existingRows = await db
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.userId, user.id)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Media asset not found' });
      return;
    }
    await db.delete(mediaAssets).where(eq(mediaAssets.id, assetId));
    await fsp.unlink(existing.filePath).catch(() => {});
    if (existing.thumbnailPath) {
      await fsp.unlink(existing.thumbnailPath).catch(() => {});
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete media error:', err);
    res.status(500).json({ error: 'Failed to delete media asset' });
  }
});

// Stream video/audio/image with HTTP Range support
app.get('/api/media/:assetId/stream', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const assetId = Number(req.params.assetId);
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.userId, user.id)))
      .limit(1);
    const asset = rows[0];
    if (!asset || !fs.existsSync(asset.filePath)) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }

    const stat = await fsp.stat(asset.filePath);
    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': asset.mimeType,
      });
      fs.createReadStream(asset.filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': stat.size,
        'Content-Type': asset.mimeType,
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(asset.filePath).pipe(res);
    }
  } catch (err) {
    console.error('Stream media error:', err);
    res.status(500).json({ error: 'Failed to stream media' });
  }
});

app.get('/api/media/:assetId/thumbnail', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const assetId = Number(req.params.assetId);
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.userId, user.id)))
      .limit(1);
    const asset = rows[0];
    if (!asset || !asset.thumbnailPath || !fs.existsSync(asset.thumbnailPath)) {
      res.status(404).json({ error: 'Thumbnail not found' });
      return;
    }
    res.sendFile(asset.thumbnailPath);
  } catch (err) {
    console.error('Thumbnail error:', err);
    res.status(500).json({ error: 'Failed to load thumbnail' });
  }
});

// Timeline & Multicam Sync Routes
app.get('/api/projects/:id/timeline', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    let rows = await db
      .select()
      .from(timelines)
      .where(eq(timelines.projectId, projectId))
      .limit(1);

    if (rows.length === 0) {
      const init = defaultTimelineState(projectId);
      const inserted = await db
        .insert(timelines)
        .values({
          projectId,
          name: init.name,
          durationSec: init.durationSec,
          playheadSec: 0,
          zoomLevel: 1,
          stateJson: init as unknown as Record<string, unknown>,
          version: 1,
        })
        .returning();
      rows = inserted;
    }

    const tl = rows[0];
    const syncs = await db
      .select()
      .from(syncRecords)
      .where(eq(syncRecords.projectId, projectId))
      .orderBy(desc(syncRecords.createdAt));

    const timelineState = {
      ...(defaultTimelineState(projectId)),
      ...(tl.stateJson as unknown as TimelineState),
      id: tl.id,
      projectId,
      version: tl.version,
    };

    res.json({ timeline: timelineState, syncRecords: syncs });
  } catch (err) {
    console.error('Get timeline error:', err);
    res.status(500).json({ error: 'Failed to load timeline' });
  }
});

app.put('/api/projects/:id/timeline', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const timelineData = req.body.timeline as TimelineState;
    if (!timelineData) {
      res.status(400).json({ error: 'Timeline payload is required' });
      return;
    }

    const existing = await db
      .select()
      .from(timelines)
      .where(eq(timelines.projectId, projectId))
      .limit(1);

    const nextVersion = (existing[0]?.version ?? 0) + 1;
    const savedState = { ...timelineData, projectId, version: nextVersion };

    if (existing.length > 0) {
      await db
        .update(timelines)
        .set({
          name: timelineData.name || 'Main Sequence',
          durationSec: timelineData.durationSec || 0,
          playheadSec: timelineData.playheadSec || 0,
          zoomLevel: timelineData.zoomLevel || 1,
          stateJson: savedState as unknown as Record<string, unknown>,
          version: nextVersion,
          updatedAt: new Date(),
        })
        .where(eq(timelines.id, existing[0].id));
    } else {
      await db.insert(timelines).values({
        projectId,
        name: timelineData.name || 'Main Sequence',
        durationSec: timelineData.durationSec || 0,
        playheadSec: timelineData.playheadSec || 0,
        zoomLevel: timelineData.zoomLevel || 1,
        stateJson: savedState as unknown as Record<string, unknown>,
        version: 1,
      });
    }

    await db
      .update(projects)
      .set({ updatedAt: new Date() })
      .where(eq(projects.id, projectId));

    res.json({ timeline: savedState });
  } catch (err) {
    console.error('Save timeline error:', err);
    res.status(500).json({ error: 'Failed to save timeline' });
  }
});

// Multicam Audio Synchronization
app.post('/api/projects/:id/multicam/sync', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const assets = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.projectId, projectId));

    const audioCapable = assets.filter((a) => a.hasAudio || a.mediaType === 'audio');
    if (audioCapable.length < 2) {
      res.status(400).json({ error: 'At least two audio or video-with-audio assets are required to synchronize.' });
      return;
    }

    const { referenceAssetId } = req.body as { referenceAssetId?: number };
    const refAsset =
      audioCapable.find((a) => a.id === referenceAssetId) ||
      audioCapable.find((a) => a.mediaType === 'audio') ||
      audioCapable[0];

    await db.delete(syncRecords).where(eq(syncRecords.projectId, projectId));

    const results = [];
    for (const target of audioCapable) {
      if (target.id === refAsset.id) {
        const [rec] = await db
          .insert(syncRecords)
          .values({
            projectId,
            referenceAssetId: refAsset.id,
            targetAssetId: target.id,
            offsetSec: 0,
            confidence: 1,
            method: 'waveform_correlation',
            isManualOverride: false,
          })
          .returning();
        results.push(rec);
        continue;
      }

      const { offsetSec, confidence } = await computeAudioSyncOffset(refAsset.filePath, target.filePath);
      const [rec] = await db
        .insert(syncRecords)
        .values({
          projectId,
          referenceAssetId: refAsset.id,
          targetAssetId: target.id,
          offsetSec,
          confidence,
          method: 'waveform_correlation',
          isManualOverride: false,
        })
        .returning();
      results.push(rec);
    }

    res.json({ syncRecords: results, referenceAssetId: refAsset.id });
  } catch (err) {
    console.error('Multicam sync error:', err);
    res.status(500).json({ error: 'Failed to synchronize audio tracks' });
  }
});

app.put('/api/projects/:id/multicam/sync/:syncId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const syncId = Number(req.params.syncId);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const { offsetSec } = req.body as { offsetSec: number };
    const [updated] = await db
      .update(syncRecords)
      .set({
        offsetSec: Number(offsetSec) || 0,
        method: 'manual',
        isManualOverride: true,
      })
      .where(and(eq(syncRecords.id, syncId), eq(syncRecords.projectId, projectId)))
      .returning();

    res.json({ syncRecord: updated });
  } catch (err) {
    console.error('Manual sync update error:', err);
    res.status(500).json({ error: 'Failed to update sync offset' });
  }
});

app.post('/api/projects/:id/multicam/auto-switch', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const assets = (await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.projectId, projectId))) as unknown as MediaAsset[];

    const videoAssets = assets.filter((a) => a.mediaType === 'video');
    if (videoAssets.length === 0) {
      res.status(400).json({ error: 'Upload video camera angles first to generate camera cuts.' });
      return;
    }

    const maxDur = videoAssets.reduce((m, a) => Math.max(m, a.durationSec || 10), 10);
    const switches = await generateMulticamSwitchPlanWithGemini({
      assets,
      totalDurationSec: maxDur,
      instruction: typeof req.body.instruction === 'string' ? req.body.instruction : undefined,
    });

    res.json({ switches });
  } catch (err) {
    console.error('Auto camera switch error:', err);
    const msg = err instanceof Error ? err.message : 'Failed to generate multicam switch sequence';
    res.status(500).json({ error: msg });
  }
});

// Script Intelligence Routes (Workspace B)
app.get('/api/projects/:id/scripts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const [docs, scenes, contradictions] = await Promise.all([
      db
        .select()
        .from(scriptDocuments)
        .where(eq(scriptDocuments.projectId, projectId))
        .orderBy(scriptDocuments.episodeNumber),
      db
        .select({
          id: scriptScenes.id,
          projectId: scriptScenes.projectId,
          documentId: scriptScenes.documentId,
          episodeNumber: scriptScenes.episodeNumber,
          sceneNumber: scriptScenes.sceneNumber,
          heading: scriptScenes.heading,
          location: scriptScenes.location,
          timeOfDay: scriptScenes.timeOfDay,
          timelineMarker: scriptScenes.timelineMarker,
          charactersJson: scriptScenes.charactersJson,
          propsJson: scriptScenes.propsJson,
          dialogueText: scriptScenes.dialogueText,
          summary: scriptScenes.summary,
          rawContent: scriptScenes.rawContent,
          createdAt: scriptScenes.createdAt,
        })
        .from(scriptScenes)
        .where(eq(scriptScenes.projectId, projectId))
        .orderBy(scriptScenes.episodeNumber, scriptScenes.id),
      db
        .select()
        .from(scriptContradictions)
        .where(eq(scriptContradictions.projectId, projectId))
        .orderBy(desc(scriptContradictions.createdAt)),
    ]);

    res.json({ documents: docs, scenes, contradictions });
  } catch (err) {
    console.error('List scripts error:', err);
    res.status(500).json({ error: 'Failed to load script intelligence data' });
  }
});

app.post(
  '/api/projects/:id/scripts/upload',
  requireAuth,
  uploadMiddleware.array('files', 10),
  async (req: AuthRequest, res) => {
    try {
      const user = await resolveCurrentUser(req);
      const projectId = Number(req.params.id);
      const project = await verifyProjectOwner(projectId, user.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) ?? [];
      const baseEpisode = Number(req.body.episodeNumber) || 1;
      const seasonNumber = Number(req.body.seasonNumber) || 1;

      if (files.length === 0) {
        res.status(400).json({ error: 'No script files uploaded' });
        return;
      }

      const createdDocs = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const { text, format } = await extractScriptText(file.path, file.originalname);
        await fsp.unlink(file.path).catch(() => {});

        const episodeNumber = files.length > 1 ? baseEpisode + i : baseEpisode;
        const title = file.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');

        const [doc] = await db
          .insert(scriptDocuments)
          .values({
            projectId,
            userId: user.id,
            title,
            fileName: file.originalname,
            fileFormat: format,
            episodeNumber,
            seasonNumber,
            rawText: text,
            status: 'processing',
            sceneCount: 0,
          })
          .returning();

        const scenes = await extractAndEmbedScriptScenes({
          rawText: text,
          episodeNumber,
          title,
        });

        if (scenes.length > 0) {
          await db.insert(scriptScenes).values(
            scenes.map((sc) => ({
              projectId,
              documentId: doc.id,
              episodeNumber: sc.episodeNumber,
              sceneNumber: sc.sceneNumber,
              heading: sc.heading,
              location: sc.location,
              timeOfDay: sc.timeOfDay,
              timelineMarker: sc.timelineMarker,
              charactersJson: sc.characters,
              propsJson: sc.props,
              dialogueText: sc.dialogueText,
              summary: sc.summary,
              rawContent: sc.rawContent,
              embeddingJson: sc.embedding,
            })),
          );
        }

        const [updatedDoc] = await db
          .update(scriptDocuments)
          .set({ status: 'indexed', sceneCount: scenes.length })
          .where(eq(scriptDocuments.id, doc.id))
          .returning();

        createdDocs.push(updatedDoc);
      }

      res.status(201).json({ documents: createdDocs });
    } catch (err) {
      console.error('Upload script error:', err);
      const msg = err instanceof Error ? err.message : 'Failed to parse and index script document';
      res.status(500).json({ error: msg });
    }
  },
);

app.post('/api/projects/:id/scripts/analyze', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const scenes = (await db
      .select()
      .from(scriptScenes)
      .where(eq(scriptScenes.projectId, projectId))
      .orderBy(scriptScenes.episodeNumber, scriptScenes.id)) as unknown as ScriptScene[];

    if (scenes.length === 0) {
      res.status(400).json({ error: 'Upload and index at least one script before running contradiction analysis.' });
      return;
    }

    const issues = await detectScriptContradictions(scenes);
    await db.delete(scriptContradictions).where(eq(scriptContradictions.projectId, projectId));

    const inserted =
      issues.length > 0
        ? await db
            .insert(scriptContradictions)
            .values(
              issues.map((issue) => ({
                projectId,
                title: issue.title,
                category: issue.category,
                severity: issue.severity,
                status: issue.status,
                episodeRef: issue.episodeRef,
                sceneRef: issue.sceneRef,
                passagesJson: issue.passages,
                explanation: issue.explanation,
                evidence: issue.evidence,
                suggestion: issue.suggestion,
                confidence: issue.confidence,
              })),
            )
            .returning()
        : [];

    res.json({ contradictions: inserted });
  } catch (err) {
    console.error('Script contradiction analysis error:', err);
    const msg = err instanceof Error ? err.message : 'Contradiction analysis failed';
    res.status(500).json({ error: msg });
  }
});

app.patch('/api/scripts/contradictions/:issueId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const issueId = Number(req.params.issueId);
    const { status } = req.body as { status: 'confirmed' | 'possible' | 'resolved' | 'dismissed' };

    const existing = await db
      .select()
      .from(scriptContradictions)
      .where(eq(scriptContradictions.id, issueId))
      .limit(1);

    if (!existing[0]) {
      res.status(404).json({ error: 'Issue not found' });
      return;
    }

    const project = await verifyProjectOwner(existing[0].projectId, user.id);
    if (!project) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const [updated] = await db
      .update(scriptContradictions)
      .set({ status })
      .where(eq(scriptContradictions.id, issueId))
      .returning();

    res.json({ contradiction: updated });
  } catch (err) {
    console.error('Update contradiction error:', err);
    res.status(500).json({ error: 'Failed to update issue status' });
  }
});

app.post('/api/projects/:id/scripts/query', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const { question } = req.body as { question: string };
    if (!question?.trim()) {
      res.status(400).json({ error: 'Question is required' });
      return;
    }

    const scenes = (await db
      .select()
      .from(scriptScenes)
      .where(eq(scriptScenes.projectId, projectId))) as unknown as Array<
      ScriptScene & { embeddingJson?: number[] }
    >;

    const result = await queryScriptKnowledgeBase({ question: question.trim(), scenes });
    res.json(result);
  } catch (err) {
    console.error('Script RAG query error:', err);
    const msg = err instanceof Error ? err.message : 'Script query failed';
    res.status(500).json({ error: msg });
  }
});

app.delete('/api/scripts/documents/:docId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const docId = Number(req.params.docId);
    const existing = await db
      .select()
      .from(scriptDocuments)
      .where(and(eq(scriptDocuments.id, docId), eq(scriptDocuments.userId, user.id)))
      .limit(1);
    if (!existing[0]) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    await db.delete(scriptDocuments).where(eq(scriptDocuments.id, docId));
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete script document error:', err);
    res.status(500).json({ error: 'Failed to delete script document' });
  }
});

// Unified AI Multi-Agent Assistant Routes
app.get('/api/projects/:id/ai/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const [messages, tasks] = await Promise.all([
      db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.projectId, projectId))
        .orderBy(aiConversations.createdAt),
      db
        .select()
        .from(aiTasks)
        .where(eq(aiTasks.projectId, projectId))
        .orderBy(desc(aiTasks.createdAt)),
    ]);

    res.json({ messages, tasks });
  } catch (err) {
    console.error('Load AI history error:', err);
    res.status(500).json({ error: 'Failed to load AI assistant history' });
  }
});

app.post('/api/projects/:id/ai/instruct', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const { instruction, workspace } = req.body as { instruction: string; workspace?: string };
    if (!instruction?.trim()) {
      res.status(400).json({ error: 'Instruction is required' });
      return;
    }

    const [assets, tlRows, scenes, issues, history] = await Promise.all([
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
      db.select({ id: scriptScenes.id }).from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
      db.select({ id: scriptContradictions.id }).from(scriptContradictions).where(eq(scriptContradictions.projectId, projectId)),
      db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.projectId, projectId))
        .orderBy(aiConversations.createdAt),
    ]);

    await db.insert(aiConversations).values({
      projectId,
      userId: user.id,
      role: 'user',
      workspace: workspace || 'assistant',
      content: instruction.trim(),
      agentUsed: 'User',
    });

    const timeline = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : null;

    const orchestrated = await orchestrateStudioInstruction({
      instruction: instruction.trim(),
      workspace: workspace || 'assistant',
      assets: assets as unknown as MediaAsset[],
      timeline,
      scriptScenesCount: scenes.length,
      scriptContradictionsCount: issues.length,
      conversationHistory: history.map((h) => ({
        role: h.role as 'user' | 'assistant',
        content: h.content,
      })),
    });

    let taskRecord = null;
    if (orchestrated.intent === 'plan' && orchestrated.steps.length > 0) {
      const [createdTask] = await db
        .insert(aiTasks)
        .values({
          projectId,
          userId: user.id,
          agentName: orchestrated.selectedAgent,
          workspace: workspace || 'video',
          instruction: instruction.trim(),
          planJson: {
            summary: orchestrated.planSummary,
            requiresApproval: orchestrated.requiresApproval,
            steps: orchestrated.steps,
          },
          logsJson: [
            {
              timestamp: new Date().toISOString(),
              agent: orchestrated.selectedAgent,
              status: 'planned',
              detail: `Created ${orchestrated.steps.length}-step plan awaiting user approval.`,
            },
          ],
          status: 'planned',
        })
        .returning();
      taskRecord = createdTask;
    }

    const [assistantMsg] = await db
      .insert(aiConversations)
      .values({
        projectId,
        userId: user.id,
        role: 'assistant',
        workspace: workspace || 'assistant',
        content: orchestrated.reply,
        agentUsed: orchestrated.selectedAgent,
        planId: taskRecord?.id ?? null,
        metadataJson: taskRecord ? { hasPlan: true, planSummary: orchestrated.planSummary } : {},
      })
      .returning();

    res.json({
      message: assistantMsg,
      task: taskRecord,
    });
  } catch (err) {
    console.error('AI instruct error:', err);
    const msg = err instanceof Error ? err.message : 'AI assistant request failed';
    res.status(500).json({ error: msg });
  }
});

app.post('/api/ai/tasks/:taskId/execute', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const taskId = Number(req.params.taskId);
    const taskRows = await db
      .select()
      .from(aiTasks)
      .where(and(eq(aiTasks.id, taskId), eq(aiTasks.userId, user.id)))
      .limit(1);
    const task = taskRows[0];
    if (!task || !task.projectId) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }

    const projectId = task.projectId;
    const planSteps = ((req.body.steps as EditingPlanStep[]) ||
      (task.planJson?.steps as EditingPlanStep[]) ||
      []) as EditingPlanStep[];

    await db
      .update(aiTasks)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(aiTasks.id, taskId));

    const [assets, tlRows, syncs, scenes] = await Promise.all([
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
      db.select().from(syncRecords).where(eq(syncRecords.projectId, projectId)),
      db.select().from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
    ]);

    const typedAssets = assets as unknown as MediaAsset[];
    const logs = [...(task.logsJson ?? [])];

    // If sync_multicam is part of plan, execute real audio waveform correlation first
    const syncOffsets = new Map<number, number>();
    for (const s of syncs) {
      syncOffsets.set(s.targetAssetId, s.offsetSec);
    }

    if (planSteps.some((s) => s.action === 'sync_multicam')) {
      const audioCapable = typedAssets.filter((a) => a.hasAudio || a.mediaType === 'audio');
      if (audioCapable.length >= 2) {
        const ref = audioCapable.find((a) => a.mediaType === 'audio') || audioCapable[0];
        await db.delete(syncRecords).where(eq(syncRecords.projectId, projectId));
        for (const tgt of audioCapable) {
          const { offsetSec, confidence } =
            tgt.id === ref.id
              ? { offsetSec: 0, confidence: 1 }
              : await computeAudioSyncOffset(ref.filePath, tgt.filePath);
          syncOffsets.set(tgt.id, offsetSec);
          await db.insert(syncRecords).values({
            projectId,
            referenceAssetId: ref.id,
            targetAssetId: tgt.id,
            offsetSec,
            confidence,
            method: 'waveform_correlation',
            isManualOverride: false,
          });
        }
      }
    }

    let multicamSwitches = undefined;
    if (planSteps.some((s) => s.action === 'multicam_auto_switch')) {
      const maxDur = typedAssets.reduce((m, a) => Math.max(m, a.durationSec || 10), 10);
      multicamSwitches = await generateMulticamSwitchPlanWithGemini({
        assets: typedAssets,
        totalDurationSec: maxDur,
        instruction: task.instruction,
      });
    }

    if (planSteps.some((s) => s.action === 'analyze_script_contradictions') && scenes.length > 0) {
      const issues = await detectScriptContradictions(scenes as unknown as ScriptScene[]);
      await db.delete(scriptContradictions).where(eq(scriptContradictions.projectId, projectId));
      if (issues.length > 0) {
        await db.insert(scriptContradictions).values(
          issues.map((issue) => ({
            projectId,
            title: issue.title,
            category: issue.category,
            severity: issue.severity,
            status: issue.status,
            episodeRef: issue.episodeRef,
            sceneRef: issue.sceneRef,
            passagesJson: issue.passages,
            explanation: issue.explanation,
            evidence: issue.evidence,
            suggestion: issue.suggestion,
            confidence: issue.confidence,
          })),
        );
      }
      logs.push({
        timestamp: new Date().toISOString(),
        agent: 'Script Intelligence Agent',
        status: 'completed',
        detail: `Analyzed ${scenes.length} scenes and logged ${issues.length} continuity findings.`,
      });
    }

    const baseTimeline: TimelineState = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : defaultTimelineState(projectId);

    const applied = applyEditingStepsToTimeline({
      timeline: baseTimeline,
      assets: typedAssets,
      steps: planSteps,
      syncOffsets,
      multicamSwitches,
    });

    const allLogs = [...logs, ...applied.logs];

    if (tlRows[0]) {
      await db
        .update(timelines)
        .set({
          durationSec: applied.updatedTimeline.durationSec,
          stateJson: applied.updatedTimeline as unknown as Record<string, unknown>,
          version: applied.updatedTimeline.version,
          updatedAt: new Date(),
        })
        .where(eq(timelines.id, tlRows[0].id));
    }

    if (applied.requestedAspectRatio) {
      await db
        .update(projects)
        .set({ aspectRatio: applied.requestedAspectRatio, updatedAt: new Date() })
        .where(eq(projects.id, projectId));
    }

    const [completedTask] = await db
      .update(aiTasks)
      .set({
        status: 'completed',
        logsJson: allLogs,
        resultJson: {
          timelineVersion: applied.updatedTimeline.version,
          clipCount: applied.updatedTimeline.clips.length,
          requestedExport: applied.requestedExport ?? null,
        },
        updatedAt: new Date(),
      })
      .where(eq(aiTasks.id, taskId))
      .returning();

    broadcastEvent({ type: 'task_completed', projectId, taskId });

    res.json({
      task: completedTask,
      timeline: applied.updatedTimeline,
      requestedExport: applied.requestedExport,
    });
  } catch (err) {
    console.error('Execute AI task error:', err);
    const msg = err instanceof Error ? err.message : 'Failed to execute editing plan';
    res.status(500).json({ error: msg });
  }
});

// Exports & Rendering Routes
app.get('/api/exports', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobs = await db
      .select()
      .from(exportJobs)
      .where(eq(exportJobs.userId, user.id))
      .orderBy(desc(exportJobs.createdAt));
    res.json({ exports: jobs });
  } catch (err) {
    console.error('List all exports error:', err);
    res.status(500).json({ error: 'Failed to load export history' });
  }
});

app.get('/api/projects/:id/exports', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const jobs = await db
      .select()
      .from(exportJobs)
      .where(eq(exportJobs.projectId, projectId))
      .orderBy(desc(exportJobs.createdAt));
    res.json({ exports: jobs });
  } catch (err) {
    console.error('List project exports error:', err);
    res.status(500).json({ error: 'Failed to load exports' });
  }
});

async function startRenderJob(jobId: number, projectId: number) {
  try {
    const [jobRows, tlRows, assets] = await Promise.all([
      db.select().from(exportJobs).where(eq(exportJobs.id, jobId)).limit(1),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
    ]);

    const job = jobRows[0];
    if (!job || job.status === 'cancelled') return;

    await db
      .update(exportJobs)
      .set({ status: 'rendering', progress: 5 })
      .where(eq(exportJobs.id, jobId));

    broadcastEvent({ type: 'export_progress', jobId, projectId, status: 'rendering', progress: 5 });

    const timeline = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : defaultTimelineState(projectId);

    const rendered = await renderTimelineToFile({
      jobId,
      timeline,
      assets: assets as unknown as MediaAsset[],
      format: (job.format as 'mp4' | 'webm') || 'mp4',
      width: job.width,
      height: job.height,
      fps: job.fps,
      audioCodec: (job.audioCodec as 'aac' | 'mp3') || 'aac',
      quality: (job.quality as 'draft' | 'standard' | 'high') || 'standard',
      onProgress: (pct) => {
        void db
          .update(exportJobs)
          .set({ progress: pct })
          .where(eq(exportJobs.id, jobId));
        broadcastEvent({ type: 'export_progress', jobId, projectId, status: 'rendering', progress: pct });
      },
    });

    await db
      .update(exportJobs)
      .set({
        status: 'completed',
        progress: 100,
        outputPath: rendered.outputPath,
        outputSizeBytes: rendered.outputSizeBytes,
        durationSec: rendered.durationSec,
        qaReportJson: rendered.qaReport,
        completedAt: new Date(),
      })
      .where(eq(exportJobs.id, jobId));

    broadcastEvent({
      type: 'export_completed',
      jobId,
      projectId,
      status: 'completed',
      progress: 100,
    });
  } catch (err) {
    const current = await db
      .select({ status: exportJobs.status })
      .from(exportJobs)
      .where(eq(exportJobs.id, jobId))
      .limit(1);

    if (current[0]?.status === 'cancelled') return;

    const msg = err instanceof Error ? err.message : 'FFmpeg render failed';
    await db
      .update(exportJobs)
      .set({ status: 'failed', errorMessage: msg })
      .where(eq(exportJobs.id, jobId));

    broadcastEvent({ type: 'export_failed', jobId, projectId, status: 'failed', errorMessage: msg });
  }
}

app.post('/api/projects/:id/exports', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = Number(req.params.id);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const {
      title,
      format = 'mp4',
      resolution = '1080p',
      aspectRatio = project.aspectRatio || '16:9',
      customWidth,
      customHeight,
      fps = project.fps || 30,
      audioCodec = 'aac',
      quality = 'standard',
    } = req.body as {
      title?: string;
      format?: 'mp4' | 'webm';
      resolution?: string;
      aspectRatio?: string;
      customWidth?: number;
      customHeight?: number;
      fps?: number;
      audioCodec?: 'aac' | 'mp3';
      quality?: 'draft' | 'standard' | 'high';
    };

    const dims = resolveDimensions(resolution, aspectRatio, customWidth, customHeight);
    const tlRows = await db
      .select({ id: timelines.id })
      .from(timelines)
      .where(eq(timelines.projectId, projectId))
      .limit(1);

    const [job] = await db
      .insert(exportJobs)
      .values({
        projectId,
        timelineId: tlRows[0]?.id ?? null,
        userId: user.id,
        title: title?.trim() || `${project.name} (${resolution})`,
        format,
        resolution,
        aspectRatio,
        width: dims.width,
        height: dims.height,
        fps: Number(fps) || 30,
        audioCodec,
        quality,
        status: 'queued',
        progress: 0,
      })
      .returning();

    void startRenderJob(job.id, projectId);
    res.status(201).json({ exportJob: job });
  } catch (err) {
    console.error('Start export error:', err);
    res.status(500).json({ error: 'Failed to start render job' });
  }
});

app.post('/api/exports/:jobId/cancel', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobId = Number(req.params.jobId);
    const rows = await db
      .select()
      .from(exportJobs)
      .where(and(eq(exportJobs.id, jobId), eq(exportJobs.userId, user.id)))
      .limit(1);
    if (!rows[0]) {
      res.status(404).json({ error: 'Export job not found' });
      return;
    }

    cancelActiveRender(jobId);
    const [updated] = await db
      .update(exportJobs)
      .set({ status: 'cancelled' })
      .where(eq(exportJobs.id, jobId))
      .returning();

    res.json({ exportJob: updated });
  } catch (err) {
    console.error('Cancel export error:', err);
    res.status(500).json({ error: 'Failed to cancel render' });
  }
});

app.post('/api/exports/:jobId/retry', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobId = Number(req.params.jobId);
    const rows = await db
      .select()
      .from(exportJobs)
      .where(and(eq(exportJobs.id, jobId), eq(exportJobs.userId, user.id)))
      .limit(1);
    const job = rows[0];
    if (!job) {
      res.status(404).json({ error: 'Export job not found' });
      return;
    }

    const [updated] = await db
      .update(exportJobs)
      .set({ status: 'queued', progress: 0, errorMessage: '' })
      .where(eq(exportJobs.id, jobId))
      .returning();

    void startRenderJob(job.id, job.projectId);
    res.json({ exportJob: updated });
  } catch (err) {
    console.error('Retry export error:', err);
    res.status(500).json({ error: 'Failed to retry export' });
  }
});

app.get('/api/exports/:jobId/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobId = Number(req.params.jobId);
    const rows = await db
      .select()
      .from(exportJobs)
      .where(and(eq(exportJobs.id, jobId), eq(exportJobs.userId, user.id)))
      .limit(1);
    const job = rows[0];
    if (!job || job.status !== 'completed' || !job.outputPath || !fs.existsSync(job.outputPath)) {
      res.status(404).json({ error: 'Rendered export file not found' });
      return;
    }

    const safeName = `${job.title.replace(/[^a-z0-9_-]/gi, '_')}.${job.format}`;
    res.download(job.outputPath, safeName);
  } catch (err) {
    console.error('Download export error:', err);
    res.status(500).json({ error: 'Failed to download rendered video' });
  }
});

// Vite dev middleware or static dist serving
async function startServer() {
  await ensureStorageDirs();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Creative Studio server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
