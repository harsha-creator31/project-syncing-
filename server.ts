import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { WebSocketServer, type WebSocket } from 'ws';
import { and, desc, eq, sql } from 'drizzle-orm';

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
  users,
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
  buildAutonomousStudioPlan,
  detectScriptContradictions,
  extractAndEmbedScriptScenes,
  generateEmbedding,
  generateMulticamSwitchPlanWithGemini,
  orchestrateStudioInstruction,
  queryScriptKnowledgeBase,
} from './src/server/gemini.ts';
import { retrieveHybridRagContext, runWithConcurrency } from './src/server/rag.ts';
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

// WebSocket hub for live render and background task progress (noServer avoids killing other upgrade paths)
const wss = new WebSocketServer({ noServer: true });
const wsClients = new Set<WebSocket>();

server.on('upgrade', (req, socket, head) => {
  const urlPath = (req.url || '').split('?')[0];
  if (urlPath === '/ws') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  }
});

wss.on('connection', (ws) => {
  wsClients.add(ws);
  ws.on('close', () => wsClients.delete(ws));
  ws.on('error', () => wsClients.delete(ws));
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
  limits: { fileSize: 500 * 1024 * 1024, files: 30 },
});

function inferScriptFormat(originalName: string): string | null {
  const lower = originalName.toLowerCase();
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.fountain')) return 'txt';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

function parsePositiveId(value: unknown): number | null {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function streamFileWithRange(
  req: express.Request,
  res: express.Response,
  filePath: string,
  mimeType: string,
  statSize: number,
): void {
  const range = req.headers.range;
  if (range && range.startsWith('bytes=')) {
    const parts = range.replace(/bytes=/, '').split('-');
    const parsedStart = parts[0] ? parseInt(parts[0], 10) : 0;
    const parsedEnd = parts[1] ? parseInt(parts[1], 10) : statSize - 1;
    const start = Math.max(0, Number.isFinite(parsedStart) ? parsedStart : 0);
    const end = Math.min(statSize - 1, Number.isFinite(parsedEnd) ? parsedEnd : statSize - 1);
    if (start >= statSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${statSize}` });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${statSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mimeType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': statSize,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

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

// Health check with live PostgreSQL database probe
app.get('/api/health', async (_req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    res.json({ ok: true, service: 'ai-creative-studio', database: 'connected' });
  } catch (err) {
    console.error('Database health check failed:', err);
    res.status(503).json({ ok: false, service: 'ai-creative-studio', database: 'disconnected' });
  }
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

// Permanently delete the signed-in user's app account, database records, and stored files
app.delete('/api/auth/account', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);

    const [userAssets, userExports] = await Promise.all([
      db
        .select({ filePath: mediaAssets.filePath, thumbnailPath: mediaAssets.thumbnailPath })
        .from(mediaAssets)
        .where(eq(mediaAssets.userId, user.id)),
      db
        .select({ id: exportJobs.id, outputPath: exportJobs.outputPath })
        .from(exportJobs)
        .where(eq(exportJobs.userId, user.id)),
    ]);

    for (const exp of userExports) {
      cancelActiveRender(exp.id);
      if (exp.outputPath) {
        await fsp.unlink(exp.outputPath).catch(() => {});
      }
    }

    for (const asset of userAssets) {
      if (asset.filePath) {
        await fsp.unlink(asset.filePath).catch(() => {});
      }
      if (asset.thumbnailPath) {
        await fsp.unlink(asset.thumbnailPath).catch(() => {});
      }
    }

    await db.delete(users).where(eq(users.id, user.id));

    res.json({
      deleted: true,
      removedFiles: userAssets.length + userExports.length,
    });
  } catch (err) {
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Failed to delete account data' });
  }
});

// Projects CRUD with live PostgreSQL counts for DaVinci-style Project Manager
app.get('/api/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const userProjects = await db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, user.id))
      .orderBy(desc(projects.updatedAt));

    const [allMedia, allScripts, allExports, allTasks] = await Promise.all([
      db
        .select({
          id: mediaAssets.id,
          projectId: mediaAssets.projectId,
          mediaType: mediaAssets.mediaType,
          thumbnailPath: mediaAssets.thumbnailPath,
        })
        .from(mediaAssets)
        .where(eq(mediaAssets.userId, user.id)),
      db
        .select({ id: scriptDocuments.id, projectId: scriptDocuments.projectId })
        .from(scriptDocuments)
        .where(eq(scriptDocuments.userId, user.id)),
      db
        .select({ id: exportJobs.id, projectId: exportJobs.projectId })
        .from(exportJobs)
        .where(eq(exportJobs.userId, user.id)),
      db
        .select({ id: aiTasks.id, projectId: aiTasks.projectId })
        .from(aiTasks)
        .where(eq(aiTasks.userId, user.id)),
    ]);

    const enriched = userProjects.map((p) => {
      const projMedia = allMedia.filter((m) => m.projectId === p.id);
      const thumbAsset = projMedia.find((m) => m.mediaType !== 'audio' && m.thumbnailPath);
      return {
        ...p,
        mediaCount: projMedia.length,
        scriptCount: allScripts.filter((s) => s.projectId === p.id).length,
        exportCount: allExports.filter((e) => e.projectId === p.id).length,
        aiTaskCount: allTasks.filter((t) => t.projectId === p.id).length,
        thumbnailAssetId: thumbAsset?.id ?? null,
      };
    });

    res.json({ projects: enriched, database: 'postgresql-connected' });
  } catch (err) {
    console.error('List projects error:', err);
    res.status(500).json({ error: 'Failed to load projects' });
  }
});

app.post('/api/projects/:id/duplicate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const existing = await verifyProjectOwner(projectId, user.id);
    if (!existing) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const [cloned] = await db
      .insert(projects)
      .values({
        ownerId: user.id,
        name: `${existing.name} Copy`,
        description: existing.description,
        workspaceType: existing.workspaceType,
        aspectRatio: existing.aspectRatio,
        resolution: existing.resolution,
        fps: existing.fps,
      })
      .returning();

    const tlRows = await db
      .select()
      .from(timelines)
      .where(eq(timelines.projectId, projectId))
      .limit(1);

    const clonedTimeline = tlRows[0]
      ? { ...(tlRows[0].stateJson as object), projectId: cloned.id, version: 1 }
      : defaultTimelineState(cloned.id);

    await db.insert(timelines).values({
      projectId: cloned.id,
      name: tlRows[0]?.name || 'Main Sequence',
      durationSec: tlRows[0]?.durationSec || 30,
      playheadSec: 0,
      zoomLevel: 1,
      stateJson: clonedTimeline as Record<string, unknown>,
      version: 1,
    });

    res.status(201).json({ project: cloned });
  } catch (err) {
    console.error('Duplicate project error:', err);
    res.status(500).json({ error: 'Failed to duplicate project' });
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
  uploadMiddleware.array('files', 30),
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

      const processed = await runWithConcurrency(files, 3, async (file) => {
        const mediaType = inferMediaType(file.mimetype, file.originalname);
        if (!mediaType) {
          await fsp.unlink(file.path).catch(() => {});
          return null;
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

        const [thumbPath, waveformResult, silences] = await Promise.all([
          generateThumbnail(
            file.path,
            mediaType,
            `thumb_${projectId}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
          ),
          mediaType === 'audio' || probed.hasAudio
            ? extractAudioEnvelopeAndWaveform(file.path, 120)
            : Promise.resolve({ waveform: [] as number[] }),
          mediaType === 'audio' || probed.hasAudio
            ? detectSilenceSections(file.path)
            : Promise.resolve([] as Array<{ startSec: number; endSec: number }>),
        ]);
        const { waveform } = waveformResult;

        const aiAnalysis: MediaAiAnalysis = {
          summary: `${mediaType} file (${probed.durationSec}s)`,
          visualTags: [mediaType],
          scenes: [],
          silenceSections: silences,
          audioQuality: probed.hasAudio ? 'Standard audio' : 'No audio stream',
          speakerSegments: [],
        };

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
            transcriptJson: [],
            status: 'ready',
          })
          .returning();

        // Enrich with Gemini multimodal analysis + transcription asynchronously so upload finishes in ~1-2s
        const assetId = inserted.id;
        const capturedPath = file.path;
        const capturedMime = file.mimetype;
        const capturedName = file.originalname;
        setImmediate(() => {
          void analyzeUploadedMediaWithGemini({
            filePath: capturedPath,
            mimeType: capturedMime,
            mediaType,
            originalName: capturedName,
            durationSec: probed.durationSec || (mediaType === 'image' ? 5 : 0),
            width: probed.width,
            height: probed.height,
            hasAudio: probed.hasAudio,
            silenceSections: silences,
          })
            .then(async (analyzed) => {
              await db
                .update(mediaAssets)
                .set({
                  aiAnalysisJson: analyzed.aiAnalysis,
                  transcriptJson: analyzed.transcript,
                  status: 'ready',
                })
                .where(eq(mediaAssets.id, assetId));
              broadcastEvent({ type: 'media_analyzed', projectId, assetId });
            })
            .catch((aiErr) => {
              console.warn('Background AI media analysis warning:', aiErr);
            });
        });

        return inserted;
      });

      const createdAssets = processed.filter((a): a is NonNullable<typeof a> => a !== null);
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
    streamFileWithRange(req, res, asset.filePath, asset.mimeType, stat.size);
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

    const [scenesRows, assetsRows] = await Promise.all([
      db.select().from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
    ]);

    const result = await queryScriptKnowledgeBase({
      question: question.trim(),
      scenes: scenesRows as unknown as Array<ScriptScene & { embeddingJson?: number[] }>,
      assets: assetsRows as unknown as MediaAsset[],
    });
    res.json(result);
  } catch (err) {
    console.error('Script RAG query error:', err);
    const msg = err instanceof Error ? err.message : 'Script query failed';
    res.status(500).json({ error: msg });
  }
});

// Unified Hybrid RAG Search (Vector Cosine + BM25 + Entity RRF across Scripts & Media)
app.post('/api/projects/:id/rag/search', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const { query, topK = 10 } = req.body as { query?: string; topK?: number };
    if (!query?.trim()) {
      res.status(400).json({ error: 'Query is required' });
      return;
    }

    const [scenesRows, assetsRows, queryEmbedding] = await Promise.all([
      db.select().from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
      generateEmbedding(query.trim()).catch(() => [] as number[]),
    ]);

    const rag = retrieveHybridRagContext({
      query: query.trim(),
      queryEmbedding,
      scenes: scenesRows as unknown as Array<ScriptScene & { embeddingJson?: number[] }>,
      assets: assetsRows as unknown as MediaAsset[],
      topK: Math.min(25, Math.max(1, Number(topK) || 10)),
    });

    res.json(rag);
  } catch (err) {
    console.error('Hybrid RAG search error:', err);
    res.status(500).json({ error: 'Hybrid RAG search failed' });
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

const AI_EDITING_WORKSPACES = new Set(['ai-editor', 'auto-producer', 'video']);

function isAiEditingWorkspace(ws?: string): boolean {
  return AI_EDITING_WORKSPACES.has((ws || '').toLowerCase());
}

function buildSmartFollowUps(opts: {
  aspectRatio: string;
  clipCount: number;
  hasScripts: boolean;
  contradictionsFound: number;
  exported: boolean;
}): string[] {
  const list: string[] = [];
  if (opts.aspectRatio !== '9:16') {
    list.push('Reframe this edit to 9:16 vertical for Reels & Shorts');
  } else {
    list.push('Convert back to 16:9 widescreen YouTube cut');
  }
  list.push('Tighten pacing, remove silent pauses, and add smooth dissolves');
  list.push('Add punchy subtitles and warm cinematic color grading');
  if (!opts.exported) {
    list.push('Export this timeline as a polished 1080p MP4');
  } else {
    list.push('Re-export final master in 4K high quality MP4');
  }
  if (opts.hasScripts && opts.contradictionsFound > 0) {
    list.push('Show fixes for the script continuity issues found');
  }
  return list.slice(0, 4);
}

// Unified AI Multi-Agent Assistant Routes
// NOTE: Chat history is stored ONLY for AI Video Editing sessions ('ai-editor', 'auto-producer', 'video').
// All other workspaces persist the work artifacts directly (tasks, timelines, scripts, exports).
app.get('/api/projects/:id/ai/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const sessionIdFilter =
      typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
        ? req.query.sessionId.trim()
        : null;

    const [allMessages, tasks] = await Promise.all([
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

    // Filter chat history strictly to AI Editing sessions
    const editingMessages = allMessages.filter((m) => isAiEditingWorkspace(m.workspace));

    // Build session thread list from metadataJson.sessionId
    const sessionMap = new Map<
      string,
      { sessionId: string; title: string; messageCount: number; lastMessageAt: string; preview: string }
    >();
    for (const m of editingMessages) {
      const meta = (m.metadataJson ?? {}) as { sessionId?: string; sessionTitle?: string };
      const sid = meta.sessionId || `default_${projectId}`;
      const existing = sessionMap.get(sid);
      const fallbackTitle =
        m.role === 'user'
          ? m.content.replace(/^\[Attached [^\]]+\]\s*/, '').slice(0, 46) || 'AI Edit Session'
          : 'AI Edit Session';
      if (!existing) {
        sessionMap.set(sid, {
          sessionId: sid,
          title: meta.sessionTitle || fallbackTitle,
          messageCount: 1,
          lastMessageAt: new Date(m.createdAt).toISOString(),
          preview: m.content.slice(0, 90),
        });
      } else {
        existing.messageCount += 1;
        existing.lastMessageAt = new Date(m.createdAt).toISOString();
        existing.preview = m.content.slice(0, 90);
        if (existing.title === 'AI Edit Session' && meta.sessionTitle) {
          existing.title = meta.sessionTitle;
        }
      }
    }

    const sessions = Array.from(sessionMap.values()).sort(
      (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
    );

    const messages = sessionIdFilter
      ? editingMessages.filter((m) => {
          const meta = (m.metadataJson ?? {}) as { sessionId?: string };
          return (meta.sessionId || `default_${projectId}`) === sessionIdFilter;
        })
      : editingMessages;

    res.json({ messages, sessions, tasks });
  } catch (err) {
    console.error('Load AI history error:', err);
    res.status(500).json({ error: 'Failed to load AI editing history' });
  }
});

// Delete a single AI Editing chat session thread
app.delete('/api/projects/:id/ai/sessions/:sessionId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const targetSessionId = String(req.params.sessionId || '').trim();
    const rows = await db
      .select({ id: aiConversations.id, metadataJson: aiConversations.metadataJson })
      .from(aiConversations)
      .where(eq(aiConversations.projectId, projectId));

    const toDeleteIds = rows
      .filter((r) => {
        const sid = ((r.metadataJson ?? {}) as { sessionId?: string }).sessionId || `default_${projectId}`;
        return sid === targetSessionId;
      })
      .map((r) => r.id);

    for (const delId of toDeleteIds) {
      await db.delete(aiConversations).where(eq(aiConversations.id, delId));
    }

    res.json({ deletedCount: toDeleteIds.length });
  } catch (err) {
    console.error('Delete AI session error:', err);
    res.status(500).json({ error: 'Failed to delete chat session' });
  }
});

// Poll live background AI task status (reliable fallback when WebSocket drops on mobile)
app.get('/api/projects/:id/ai/task/:taskId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    const taskId = parsePositiveId(req.params.taskId);
    if (!projectId || !taskId) {
      res.status(400).json({ error: 'Invalid project or task ID' });
      return;
    }
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const [taskRows, tlRows] = await Promise.all([
      db
        .select()
        .from(aiTasks)
        .where(and(eq(aiTasks.id, taskId), eq(aiTasks.projectId, projectId)))
        .limit(1),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
    ]);
    const task = taskRows[0];
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    const result = (task.resultJson ?? {}) as { exportJobId?: number | null };
    let exportJob = null;
    if (result.exportJobId) {
      const expRows = await db
        .select()
        .from(exportJobs)
        .where(eq(exportJobs.id, result.exportJobId))
        .limit(1);
      exportJob = expRows[0] ?? null;
    }
    const timeline = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : null;

    res.json({ task, exportJob, timeline });
  } catch (err) {
    console.error('Poll AI task error:', err);
    res.status(500).json({ error: 'Failed to load task status' });
  }
});

app.post('/api/projects/:id/ai/instruct', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const { instruction, workspace, sessionId, sessionTitle } = req.body as {
      instruction: string;
      workspace?: string;
      sessionId?: string;
      sessionTitle?: string;
    };
    if (!instruction?.trim()) {
      res.status(400).json({ error: 'Instruction is required' });
      return;
    }

    const normalizedWorkspace = workspace || 'ai-editor';
    const saveChatHistory = isAiEditingWorkspace(normalizedWorkspace);
    const activeSessionId = sessionId?.trim() || `edit_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    const activeSessionTitle = sessionTitle?.trim() || instruction.trim().slice(0, 48);

    const [assets, tlRows, scenes, issues, history] = await Promise.all([
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
      db.select({ id: scriptScenes.id }).from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
      db.select({ id: scriptContradictions.id }).from(scriptContradictions).where(eq(scriptContradictions.projectId, projectId)),
      saveChatHistory
        ? db
            .select()
            .from(aiConversations)
            .where(eq(aiConversations.projectId, projectId))
            .orderBy(aiConversations.createdAt)
        : Promise.resolve([]),
    ]);

    const threadHistory = history.filter((h) => {
      if (!isAiEditingWorkspace(h.workspace)) return false;
      const sid = ((h.metadataJson ?? {}) as { sessionId?: string }).sessionId;
      return !sessionId || sid === activeSessionId;
    });

    if (saveChatHistory) {
      await db.insert(aiConversations).values({
        projectId,
        userId: user.id,
        role: 'user',
        workspace: normalizedWorkspace,
        content: instruction.trim(),
        agentUsed: 'User',
        metadataJson: {
          sessionId: activeSessionId,
          sessionTitle: activeSessionTitle,
        },
      });
    }

    const timeline = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : null;

    const orchestrated = await orchestrateStudioInstruction({
      instruction: instruction.trim(),
      workspace: normalizedWorkspace,
      assets: assets as unknown as MediaAsset[],
      timeline,
      scriptScenesCount: scenes.length,
      scriptContradictionsCount: issues.length,
      conversationHistory: threadHistory.slice(-16).map((h) => ({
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
          workspace: normalizedWorkspace,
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
              detail: `Created ${orchestrated.steps.length}-step plan awaiting execution.`,
            },
          ],
          status: 'planned',
        })
        .returning();
      taskRecord = createdTask;
    }

    const followUps = buildSmartFollowUps({
      aspectRatio: project.aspectRatio,
      clipCount: timeline?.clips?.length ?? 0,
      hasScripts: scenes.length > 0,
      contradictionsFound: issues.length,
      exported: false,
    });

    let assistantMsg = null;
    if (saveChatHistory) {
      const [saved] = await db
        .insert(aiConversations)
        .values({
          projectId,
          userId: user.id,
          role: 'assistant',
          workspace: normalizedWorkspace,
          content: orchestrated.reply,
          agentUsed: orchestrated.selectedAgent,
          planId: taskRecord?.id ?? null,
          metadataJson: {
            sessionId: activeSessionId,
            sessionTitle: activeSessionTitle,
            hasPlan: Boolean(taskRecord),
            planSummary: orchestrated.planSummary,
            followUps,
          },
        })
        .returning();
      assistantMsg = saved;
    }

    res.json({
      message: assistantMsg,
      replyText: orchestrated.reply,
      agentUsed: orchestrated.selectedAgent,
      sessionId: saveChatHistory ? activeSessionId : null,
      task: taskRecord,
      savedToChatHistory: saveChatHistory,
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

interface AutoProduceJobParams {
  taskId: number;
  projectId: number;
  project: { id: number; name: string; aspectRatio: string; fps: number };
  userId: number;
  rawInstruction: string;
  files: Express.Multer.File[];
  autoExport: boolean;
  preferredFormat: 'mp4' | 'webm';
  preferredResolution: '720p' | '1080p' | '4k';
  preferredAspectRatio?: '16:9' | '9:16' | '1:1';
  folder: string;
  workspace: string;
  sessionId: string;
  sessionTitle: string;
  saveChatHistory: boolean;
}

async function runAutoProducePipeline(params: AutoProduceJobParams): Promise<void> {
  const {
    taskId,
    projectId,
    project,
    userId,
    rawInstruction,
    files,
    autoExport,
    preferredFormat,
    preferredResolution,
    preferredAspectRatio,
    folder,
    workspace,
    sessionId,
    sessionTitle,
    saveChatHistory,
  } = params;

  const TOTAL_STAGES = 7;
  const logs: Array<{ timestamp: string; agent: string; status: string; detail: string }> = [];

  const syncTaskProgress = async (status: 'running' | 'completed' | 'failed', extraResult?: Record<string, unknown>, planJson?: Record<string, unknown>) => {
    try {
      const updatePayload: Record<string, unknown> = {
        status,
        logsJson: logs,
        updatedAt: new Date(),
      };
      if (extraResult) updatePayload.resultJson = extraResult;
      if (planJson) updatePayload.planJson = planJson;
      await db.update(aiTasks).set(updatePayload).where(eq(aiTasks.id, taskId));
    } catch (e) {
      console.warn('Task progress sync warning:', e);
    }
  };

  const emitStage = (
    agent: string,
    status: 'running' | 'completed' | 'skipped' | 'warning',
    detail: string,
    stepIndex: number,
    totalSteps: number,
  ) => {
    broadcastEvent({
      type: 'agent_pipeline_step',
      projectId,
      taskId,
      agent,
      status,
      detail,
      stepIndex,
      totalSteps,
      timestamp: new Date().toISOString(),
    });
  };

  const addLog = (agent: string, status: string, detail: string) => {
    logs.push({ timestamp: new Date().toISOString(), agent, status, detail });
  };

  try {
    // Stage 1: Media Analysis Agent & Script Ingestion
    emitStage(
      'Media Analysis Agent',
      'running',
      files.length > 0
        ? `Analyzing ${files.length} uploaded file(s) and indexing to PostgreSQL...`
        : 'Inspecting project media library in PostgreSQL...',
      1,
      TOTAL_STAGES,
    );

    let uploadedMediaCount = 0;
    let uploadedScriptCount = 0;
    const newlyUploadedNames: string[] = [];

    if (files.length > 0) {
      await runWithConcurrency(files, 3, async (file) => {
        const mediaType = inferMediaType(file.mimetype, file.originalname);
        const scriptFormat = inferScriptFormat(file.originalname);

        if (mediaType) {
          const probed = await probeMediaFile(file.path).catch(() => ({
            durationSec: mediaType === 'image' ? 5 : 0,
            width: 0,
            height: 0,
            fps: 30,
            hasAudio: mediaType === 'audio',
            audioChannels: mediaType === 'audio' ? 2 : 0,
            sampleRate: 44100,
          }));

          const [thumbPath, waveformResult, silences] = await Promise.all([
            generateThumbnail(
              file.path,
              mediaType,
              `thumb_${projectId}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
            ),
            mediaType === 'audio' || probed.hasAudio
              ? extractAudioEnvelopeAndWaveform(file.path, 120)
              : Promise.resolve({ waveform: [] as number[] }),
            mediaType === 'audio' || probed.hasAudio
              ? detectSilenceSections(file.path)
              : Promise.resolve([] as Array<{ startSec: number; endSec: number }>),
          ]);
          const { waveform } = waveformResult;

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
            console.warn('Auto-produce AI analysis warning:', aiErr);
          }

          await db.insert(mediaAssets).values({
            projectId,
            userId,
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
            cameraLabel: '',
            aiAnalysisJson: aiAnalysis,
            transcriptJson: transcript,
            status: 'ready',
          });
          uploadedMediaCount++;
          newlyUploadedNames.push(file.originalname);
        } else if (scriptFormat) {
          try {
            const parsedScript = await extractScriptText(file.path, file.originalname);
            const rawText = parsedScript.text;
            if (rawText.trim()) {
              const epMatch = file.originalname.match(/ep(?:isode)?\s*(\d+)/i);
              const episodeNumber = epMatch ? Number(epMatch[1]) : 1;
              const title = path.basename(file.originalname, path.extname(file.originalname));
              const [doc] = await db
                .insert(scriptDocuments)
                .values({
                  projectId,
                  userId,
                  title,
                  fileName: file.originalname,
                  fileFormat: parsedScript.format || scriptFormat,
                  episodeNumber,
                  seasonNumber: 1,
                  rawText,
                  status: 'indexed',
                  sceneCount: 0,
                })
                .returning();

              const extractedScenes = await extractAndEmbedScriptScenes({
                rawText,
                episodeNumber,
                title,
              });

              if (extractedScenes.length > 0) {
                await db.insert(scriptScenes).values(
                  extractedScenes.map((sc) => ({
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
                await db
                  .update(scriptDocuments)
                  .set({ sceneCount: extractedScenes.length })
                  .where(eq(scriptDocuments.id, doc.id));
              }
              uploadedScriptCount++;
              newlyUploadedNames.push(file.originalname);
            }
          } catch (scrErr) {
            console.warn('Auto-produce script parse warning:', scrErr);
          } finally {
            await fsp.unlink(file.path).catch(() => {});
          }
        } else {
          await fsp.unlink(file.path).catch(() => {});
        }
      });
    }

    const [assetsRows, tlRows, sceneRows, issueRows, historyRows] = await Promise.all([
      db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId)),
      db.select().from(timelines).where(eq(timelines.projectId, projectId)).limit(1),
      db.select().from(scriptScenes).where(eq(scriptScenes.projectId, projectId)),
      db.select({ id: scriptContradictions.id }).from(scriptContradictions).where(eq(scriptContradictions.projectId, projectId)),
      saveChatHistory
        ? db
            .select()
            .from(aiConversations)
            .where(eq(aiConversations.projectId, projectId))
            .orderBy(aiConversations.createdAt)
        : Promise.resolve([]),
    ]);

    const typedAssets = assetsRows as unknown as MediaAsset[];
    const analysisMsg = `Inventory ready: ${typedAssets.length} media clip(s) (${uploadedMediaCount} new), ${sceneRows.length} indexed script scene(s) (${uploadedScriptCount} new).`;
    addLog('Media Analysis Agent', 'completed', analysisMsg);
    emitStage('Media Analysis Agent', 'completed', analysisMsg, 1, TOTAL_STAGES);
    await syncTaskProgress('running');

    if (typedAssets.length === 0 && sceneRows.length === 0) {
      const failMsg = 'No media clips or scripts found in this project. Attach a video, audio, image, or script file and try again.';
      addLog('Media Analysis Agent', 'failed', failMsg);
      await syncTaskProgress('failed', { error: failMsg });
      if (saveChatHistory) {
        await db.insert(aiConversations).values({
          projectId,
          userId,
          role: 'assistant',
          workspace,
          content: failMsg,
          agentUsed: 'Media Analysis Agent',
          planId: taskId,
          metadataJson: { sessionId, sessionTitle, failed: true },
        });
      }
      broadcastEvent({ type: 'task_failed', projectId, taskId, error: failMsg });
      return;
    }

    // Stage 2: Hybrid RAG Retrieval + Project Manager Agent Orchestration
    emitStage(
      'Project Manager Agent',
      'running',
      'Running Hybrid RAG (Vector + BM25 + Entity RRF) and planning edits...',
      2,
      TOTAL_STAGES,
    );

    const queryEmbedding = await generateEmbedding(rawInstruction).catch(() => [] as number[]);
    const hybridRag = retrieveHybridRagContext({
      query: rawInstruction,
      queryEmbedding,
      scenes: sceneRows as unknown as Array<ScriptScene & { embeddingJson?: number[] }>,
      assets: typedAssets,
      topK: 8,
    });

    const baseTimeline: TimelineState = tlRows[0]
      ? ({ ...defaultTimelineState(projectId), ...(tlRows[0].stateJson as object) } as TimelineState)
      : defaultTimelineState(projectId);
    const previousTimelineSnapshot: TimelineState = JSON.parse(JSON.stringify(baseTimeline)) as TimelineState;

    const threadHistory = historyRows
      .filter((h) => isAiEditingWorkspace(h.workspace))
      .filter((h) => {
        const sid = ((h.metadataJson ?? {}) as { sessionId?: string }).sessionId;
        return sid === sessionId;
      })
      .slice(-10)
      .map((h) => ({ role: h.role as 'user' | 'assistant', content: h.content }));

    let planSteps: EditingPlanStep[] = [];
    let planSummary = 'Autonomous multi-agent editing plan';
    let orchestratorReply = '';

    try {
      const orchestrated = await orchestrateStudioInstruction({
        instruction: rawInstruction,
        workspace: 'auto-producer',
        assets: typedAssets,
        timeline: baseTimeline,
        scriptScenesCount: sceneRows.length,
        scriptContradictionsCount: issueRows.length,
        conversationHistory: threadHistory,
        ragContext: hybridRag.promptContext,
      });
      planSteps = orchestrated.steps;
      planSummary = orchestrated.planSummary || planSummary;
      orchestratorReply = orchestrated.reply;
    } catch (orchErr) {
      console.warn('AI orchestrator fallback triggered:', orchErr);
    }

    if (planSteps.length === 0) {
      planSteps = buildAutonomousStudioPlan({
        instruction: rawInstruction,
        assets: typedAssets,
        scriptScenesCount: sceneRows.length,
        aspectRatio: preferredAspectRatio || (project.aspectRatio as '16:9' | '9:16' | '1:1'),
        resolution: preferredResolution,
      });
      orchestratorReply = `Planned and executed ${planSteps.length} connected editing steps for "${project.name}".`;
    }

    if (preferredAspectRatio && !planSteps.some((s) => s.action === 'set_aspect_ratio')) {
      planSteps.push({
        id: `ar_${crypto.randomUUID().slice(0, 6)}`,
        agent: 'Project Manager Agent',
        action: 'set_aspect_ratio',
        description: `Set sequence framing to ${preferredAspectRatio}`,
        parameters: { aspectRatio: preferredAspectRatio },
      });
    }

    const planMsg = `Scheduled ${planSteps.length} steps across ${new Set(planSteps.map((s) => s.agent)).size} specialist agents (${hybridRag.results.length} RAG matches).`;
    addLog('Project Manager Agent', 'completed', planMsg);
    emitStage('Project Manager Agent', 'completed', planMsg, 2, TOTAL_STAGES);
    await syncTaskProgress('running', undefined, {
      summary: planSummary,
      requiresApproval: false,
      steps: planSteps,
    });

    // Stage 3: Audio Synchronization Agent
    const syncOffsets = new Map<number, number>();
    const existingSyncs = await db
      .select()
      .from(syncRecords)
      .where(eq(syncRecords.projectId, projectId));
    for (const s of existingSyncs) syncOffsets.set(s.targetAssetId, s.offsetSec);

    const audioCapable = typedAssets.filter((a) => a.hasAudio || a.mediaType === 'audio');
    if (planSteps.some((s) => s.action === 'sync_multicam') && audioCapable.length >= 2) {
      emitStage(
        'Audio Synchronization Agent',
        'running',
        `Cross-correlating waveforms across ${audioCapable.length} tracks...`,
        3,
        TOTAL_STAGES,
      );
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
      const msg = `Synced ${audioCapable.length} tracks to "${ref.originalName}".`;
      addLog('Audio Synchronization Agent', 'completed', msg);
      emitStage('Audio Synchronization Agent', 'completed', msg, 3, TOTAL_STAGES);
    } else {
      emitStage('Audio Synchronization Agent', 'skipped', 'Single-camera or silent sequence; alignment skipped.', 3, TOTAL_STAGES);
    }

    // Stage 4: Multicam Editing Agent
    let multicamSwitches = undefined;
    if (planSteps.some((s) => s.action === 'multicam_auto_switch') && typedAssets.filter((a) => a.mediaType === 'video').length >= 2) {
      emitStage(
        'Multicam Editing Agent',
        'running',
        'Analyzing speaker turns for automatic camera switches...',
        4,
        TOTAL_STAGES,
      );
      try {
        const maxDur = typedAssets.reduce((m, a) => Math.max(m, a.durationSec || 10), 10);
        multicamSwitches = await generateMulticamSwitchPlanWithGemini({
          assets: typedAssets,
          totalDurationSec: maxDur,
          instruction: rawInstruction,
        });
        const msg = `Planned ${multicamSwitches.length} speaker-driven camera switches.`;
        addLog('Multicam Editing Agent', 'completed', msg);
        emitStage('Multicam Editing Agent', 'completed', msg, 4, TOTAL_STAGES);
      } catch (mcErr) {
        console.warn('Multicam agent warning:', mcErr);
        emitStage('Multicam Editing Agent', 'warning', 'Used base camera sequence after multicam fallback.', 4, TOTAL_STAGES);
      }
    } else {
      emitStage('Multicam Editing Agent', 'skipped', 'Single-track edit active.', 4, TOTAL_STAGES);
    }

    // Stage 5: Video Editing, Audio Enhancement & Subtitle Agents
    emitStage(
      'Video Editing, Audio & Subtitle Agents',
      'running',
      'Assembling timeline, cutting silences, grading color, balancing audio, and adding captions...',
      5,
      TOTAL_STAGES,
    );

    const applied = applyEditingStepsToTimeline({
      timeline: baseTimeline,
      assets: typedAssets,
      steps: planSteps,
      syncOffsets,
      multicamSwitches,
    });
    logs.push(...applied.logs);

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
    } else {
      await db.insert(timelines).values({
        projectId,
        name: applied.updatedTimeline.name,
        durationSec: applied.updatedTimeline.durationSec,
        playheadSec: 0,
        zoomLevel: 1,
        stateJson: applied.updatedTimeline as unknown as Record<string, unknown>,
        version: applied.updatedTimeline.version,
      });
    }

    const finalAspectRatio =
      preferredAspectRatio || applied.requestedAspectRatio || (project.aspectRatio as '16:9' | '9:16' | '1:1') || '16:9';
    await db
      .update(projects)
      .set({ aspectRatio: finalAspectRatio, updatedAt: new Date() })
      .where(eq(projects.id, projectId));

    emitStage(
      'Video Editing, Audio & Subtitle Agents',
      'completed',
      `Saved timeline v${applied.updatedTimeline.version} (${applied.updatedTimeline.clips.length} clips, ${applied.updatedTimeline.durationSec.toFixed(1)}s).`,
      5,
      TOTAL_STAGES,
    );
    await syncTaskProgress('running');

    // Stage 6: Script Intelligence Agent
    let contradictionsFound = 0;
    if (sceneRows.length > 0 && (uploadedScriptCount > 0 || planSteps.some((s) => s.action === 'analyze_script_contradictions'))) {
      emitStage(
        'Script Intelligence Agent',
        'running',
        `Checking continuity across ${sceneRows.length} indexed script scenes...`,
        6,
        TOTAL_STAGES,
      );
      try {
        const issues = await detectScriptContradictions(sceneRows as unknown as ScriptScene[]);
        contradictionsFound = issues.length;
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
        const msg = `Audited ${sceneRows.length} script scenes and saved ${issues.length} continuity finding(s).`;
        addLog('Script Intelligence Agent', 'completed', msg);
        emitStage('Script Intelligence Agent', 'completed', msg, 6, TOTAL_STAGES);
      } catch (scrAuditErr) {
        console.warn('Script audit warning:', scrAuditErr);
        emitStage('Script Intelligence Agent', 'warning', 'Script indexing done; continuity audit deferred.', 6, TOTAL_STAGES);
      }
    } else {
      emitStage('Script Intelligence Agent', 'skipped', 'No script documents required continuity audit.', 6, TOTAL_STAGES);
    }

    // Stage 7: Quality Assurance & Export Agent
    let exportJobRecord = null;
    const shouldRender =
      autoExport &&
      applied.updatedTimeline.clips.some((c) => c.clipType === 'video' || c.clipType === 'image' || c.clipType === 'title');

    if (shouldRender) {
      emitStage(
        'Export & Quality Assurance Agent',
        'running',
        `Queueing ${preferredResolution} ${finalAspectRatio} ${preferredFormat.toUpperCase()} FFmpeg render...`,
        7,
        TOTAL_STAGES,
      );
      const dims = resolveDimensions(preferredResolution, finalAspectRatio);
      const [job] = await db
        .insert(exportJobs)
        .values({
          projectId,
          timelineId: tlRows[0]?.id ?? null,
          userId,
          title: `${project.name} Auto-Edit (${preferredResolution})`,
          format: preferredFormat,
          resolution: preferredResolution,
          aspectRatio: finalAspectRatio,
          width: dims.width,
          height: dims.height,
          fps: project.fps || 30,
          audioCodec: 'aac',
          quality: 'standard',
          status: 'queued',
          progress: 0,
        })
        .returning();
      exportJobRecord = job;
      void startRenderJob(job.id, projectId);
      const msg = `Started FFmpeg render #${job.id} (${dims.width}×${dims.height} ${preferredFormat.toUpperCase()}).`;
      addLog('Export Agent', 'completed', msg);
      emitStage('Export & Quality Assurance Agent', 'completed', msg, 7, TOTAL_STAGES);
    } else {
      emitStage(
        'Export & Quality Assurance Agent',
        'completed',
        'Timeline verified and saved to PostgreSQL (ready for manual export).',
        7,
        TOTAL_STAGES,
      );
      addLog('Quality Assurance Agent', 'completed', 'Timeline verified and saved to PostgreSQL.');
    }

    const timelineDiff = {
      prevVersion: previousTimelineSnapshot.version ?? 1,
      nextVersion: applied.updatedTimeline.version,
      prevClipCount: previousTimelineSnapshot.clips.length,
      nextClipCount: applied.updatedTimeline.clips.length,
      prevDurationSec: Math.round((previousTimelineSnapshot.durationSec || 0) * 10) / 10,
      nextDurationSec: Math.round((applied.updatedTimeline.durationSec || 0) * 10) / 10,
      aspectRatio: finalAspectRatio,
      captionsAdded: applied.updatedTimeline.clips.filter((c) => c.clipType === 'subtitle').length,
      previousTimelineSnapshot,
    };

    const resultPayload = {
      timelineVersion: applied.updatedTimeline.version,
      clipCount: applied.updatedTimeline.clips.length,
      uploadedMediaCount,
      uploadedScriptCount,
      contradictionsFound,
      exportJobId: exportJobRecord?.id ?? null,
      ragMatches: hybridRag.results.length,
      timelineDiff,
    };

    await syncTaskProgress('completed', resultPayload);

    const finalSummary = [
      orchestratorReply || 'Autonomous multi-agent edit complete.',
      newlyUploadedNames.length > 0 ? `Processed: ${newlyUploadedNames.join(', ')}.` : '',
      `Saved timeline v${applied.updatedTimeline.version} (${applied.updatedTimeline.clips.length} clips, ${applied.updatedTimeline.durationSec.toFixed(1)}s, ${finalAspectRatio}).`,
      contradictionsFound > 0 ? `Flagged ${contradictionsFound} script continuity finding(s).` : '',
      exportJobRecord ? `Rendering final ${preferredFormat.toUpperCase()} preview (#${exportJobRecord.id}) live.` : '',
    ]
      .filter(Boolean)
      .join(' ');

    // Store chat history ONLY for AI Editing sessions
    if (saveChatHistory) {
      const followUps = buildSmartFollowUps({
        aspectRatio: finalAspectRatio,
        clipCount: applied.updatedTimeline.clips.length,
        hasScripts: sceneRows.length > 0,
        contradictionsFound,
        exported: Boolean(exportJobRecord),
      });
      await db.insert(aiConversations).values({
        projectId,
        userId,
        role: 'assistant',
        workspace,
        content: finalSummary,
        agentUsed: 'Multi-Agent Auto-Producer',
        planId: taskId,
        metadataJson: {
          sessionId,
          sessionTitle,
          autoProduced: true,
          exportJobId: exportJobRecord?.id ?? null,
          contradictionsFound,
          ragMatches: hybridRag.results.length,
          followUps,
          timelineDiff,
          agentTrace: logs.map((l) => ({
            agent: l.agent,
            status: l.status,
            detail: l.detail,
            timestamp: l.timestamp,
          })),
        },
      });
    }

    broadcastEvent({
      type: 'task_completed',
      projectId,
      taskId,
      exportJobId: exportJobRecord?.id ?? null,
      sessionId,
    });
  } catch (err) {
    console.error('Background auto-produce error:', err);
    const msg = err instanceof Error ? err.message : 'Autonomous AI production failed';
    addLog('Auto-Producer', 'failed', msg);
    await syncTaskProgress('failed', { error: msg });
    if (saveChatHistory) {
      await db.insert(aiConversations).values({
        projectId,
        userId,
        role: 'assistant',
        workspace,
        content: `Edit encountered an error: ${msg}. You can retry with a follow-up prompt or check the uploaded clips in Media Library.`,
        agentUsed: 'Auto-Producer Recovery',
        planId: taskId,
        metadataJson: { sessionId, sessionTitle, failed: true },
      });
    }
    broadcastEvent({ type: 'task_failed', projectId, taskId, error: msg });
  }
}

// Fast JSON-only async edit trigger (immune to large multipart proxy timeouts)
app.post('/api/projects/:id/ai/start-edit', requireAuth, async (req: AuthRequest, res) => {
  try {
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const user = await resolveCurrentUser(req);
    const project = await verifyProjectOwner(projectId, user.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const body = (req.body ?? {}) as {
      instruction?: string;
      autoExport?: boolean;
      format?: 'mp4' | 'webm';
      resolution?: '720p' | '1080p' | '4k';
      aspectRatio?: '16:9' | '9:16' | '1:1' | 'auto';
      workspace?: string;
      sessionId?: string;
      sessionTitle?: string;
      attachedFileNames?: string[];
    };

    const rawInstruction =
      typeof body.instruction === 'string' && body.instruction.trim()
        ? body.instruction.trim()
        : 'Automatically analyze project clips, cut silent pauses, balance audio, add smooth transitions and subtitles, and render a polished final export.';
    const workspace = body.workspace || 'ai-editor';
    const saveChatHistory = isAiEditingWorkspace(workspace);
    const sessionId =
      body.sessionId?.trim() || `edit_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    const sessionTitle = body.sessionTitle?.trim() || rawInstruction.slice(0, 48);
    const attachedNames = Array.isArray(body.attachedFileNames) ? body.attachedFileNames : [];

    if (saveChatHistory) {
      await db.insert(aiConversations).values({
        projectId,
        userId: user.id,
        role: 'user',
        workspace,
        content: rawInstruction,
        agentUsed: 'User',
        metadataJson: {
          sessionId,
          sessionTitle,
          attachedFileNames: attachedNames,
        },
      });
    }

    const [taskRecord] = await db
      .insert(aiTasks)
      .values({
        projectId,
        userId: user.id,
        agentName: 'Project Manager Agent (Auto-Producer)',
        workspace,
        instruction: rawInstruction,
        planJson: { summary: 'Starting connected multi-agent pipeline...', requiresApproval: false, steps: [] },
        logsJson: [
          {
            timestamp: new Date().toISOString(),
            agent: 'Project Manager Agent',
            status: 'running',
            detail: 'Task accepted and dispatched to background multi-agent pipeline.',
          },
        ],
        status: 'running',
      })
      .returning();

    res.status(202).json({
      accepted: true,
      taskId: taskRecord.id,
      task: taskRecord,
      sessionId,
      sessionTitle,
      savedToChatHistory: saveChatHistory,
    });

    setImmediate(() => {
      void runAutoProducePipeline({
        taskId: taskRecord.id,
        projectId,
        project: {
          id: project.id,
          name: project.name,
          aspectRatio: project.aspectRatio,
          fps: project.fps,
        },
        userId: user.id,
        rawInstruction,
        files: [],
        autoExport: body.autoExport !== false,
        preferredFormat: body.format === 'webm' ? 'webm' : 'mp4',
        preferredResolution:
          body.resolution === '4k' || body.resolution === '720p' ? body.resolution : '1080p',
        preferredAspectRatio:
          body.aspectRatio === '9:16' || body.aspectRatio === '1:1' || body.aspectRatio === '16:9'
            ? body.aspectRatio
            : undefined,
        folder: 'Auto Producer',
        workspace,
        sessionId,
        sessionTitle,
        saveChatHistory,
      });
    });
  } catch (err) {
    console.error('Start edit error:', err);
    const msg = err instanceof Error ? err.message : 'Failed to start AI editing pipeline';
    res.status(500).json({ error: msg });
  }
});

// Unified Autonomous Multi-Agent Auto-Producer (multipart upload + immediate 202 async execution)
app.post(
  '/api/projects/:id/ai/auto-produce',
  requireAuth,
  uploadMiddleware.array('files', 30),
  async (req: AuthRequest, res) => {
    const projectId = parsePositiveId(req.params.id);
    if (!projectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }

    try {
      const user = await resolveCurrentUser(req);
      const project = await verifyProjectOwner(projectId, user.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const rawInstruction =
        typeof req.body.instruction === 'string' && req.body.instruction.trim()
          ? req.body.instruction.trim()
          : 'Automatically analyze all uploaded clips, synchronize multi-camera audio, cut silences, add smooth transitions and subtitles, check script continuity, balance audio, and render a polished final export.';
      const autoExport = String(req.body.autoExport ?? 'true') !== 'false';
      const preferredFormat: 'mp4' | 'webm' = req.body.format === 'webm' ? 'webm' : 'mp4';
      const preferredResolution =
        req.body.resolution === '4k' || req.body.resolution === '720p' ? req.body.resolution : '1080p';
      const preferredAspectRatio =
        req.body.aspectRatio === '9:16' || req.body.aspectRatio === '1:1' || req.body.aspectRatio === '16:9'
          ? (req.body.aspectRatio as '16:9' | '9:16' | '1:1')
          : undefined;
      const folder =
        typeof req.body.folder === 'string' && req.body.folder.trim()
          ? req.body.folder.trim()
          : 'Auto Producer';
      const workspace = typeof req.body.workspace === 'string' && req.body.workspace.trim()
        ? req.body.workspace.trim()
        : 'ai-editor';
      const saveChatHistory = isAiEditingWorkspace(workspace);
      const sessionId =
        typeof req.body.sessionId === 'string' && req.body.sessionId.trim()
          ? req.body.sessionId.trim()
          : `edit_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
      const sessionTitle =
        typeof req.body.sessionTitle === 'string' && req.body.sessionTitle.trim()
          ? req.body.sessionTitle.trim()
          : rawInstruction.slice(0, 48);

      const files = (req.files as Express.Multer.File[]) ?? [];

      if (saveChatHistory) {
        await db.insert(aiConversations).values({
          projectId,
          userId: user.id,
          role: 'user',
          workspace,
          content: rawInstruction,
          agentUsed: 'User',
          metadataJson: {
            sessionId,
            sessionTitle,
            attachedFileNames: files.map((f) => f.originalname),
          },
        });
      }

      const [taskRecord] = await db
        .insert(aiTasks)
        .values({
          projectId,
          userId: user.id,
          agentName: 'Project Manager Agent (Auto-Producer)',
          workspace,
          instruction: rawInstruction,
          planJson: { summary: 'Files received — starting multi-agent pipeline...', requiresApproval: false, steps: [] },
          logsJson: [
            {
              timestamp: new Date().toISOString(),
              agent: 'Media Analysis Agent',
              status: 'running',
              detail: `Accepted ${files.length} file(s) and starting asynchronous AI editing pipeline.`,
            },
          ],
          status: 'running',
        })
        .returning();

      // Return 202 Accepted immediately so upstream proxies never timeout or return HTML 200
      res.status(202).json({
        accepted: true,
        taskId: taskRecord.id,
        task: taskRecord,
        sessionId,
        sessionTitle,
        uploadedFilesCount: files.length,
        savedToChatHistory: saveChatHistory,
      });

      setImmediate(() => {
        void runAutoProducePipeline({
          taskId: taskRecord.id,
          projectId,
          project: {
            id: project.id,
            name: project.name,
            aspectRatio: project.aspectRatio,
            fps: project.fps,
          },
          userId: user.id,
          rawInstruction,
          files,
          autoExport,
          preferredFormat,
          preferredResolution,
          preferredAspectRatio,
          folder,
          workspace,
          sessionId,
          sessionTitle,
          saveChatHistory,
        });
      });
    } catch (err) {
      console.error('Auto-produce enqueue error:', err);
      const msg = err instanceof Error ? err.message : 'Autonomous AI production failed';
      res.status(500).json({ error: msg });
    }
  },
);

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

app.get('/api/exports/:jobId/stream', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobId = parsePositiveId(req.params.jobId);
    if (!jobId) {
      res.status(400).json({ error: 'Invalid export job ID' });
      return;
    }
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
    const stat = await fsp.stat(job.outputPath);
    const mimeType = job.format === 'webm' ? 'video/webm' : 'video/mp4';
    streamFileWithRange(req, res, job.outputPath, mimeType, stat.size);
  } catch (err) {
    console.error('Stream export error:', err);
    res.status(500).json({ error: 'Failed to stream rendered video' });
  }
});

app.get('/api/exports/:jobId/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveCurrentUser(req);
    const jobId = parsePositiveId(req.params.jobId);
    if (!jobId) {
      res.status(400).json({ error: 'Invalid export job ID' });
      return;
    }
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

// JSON error handler for Multer and API upload errors
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'One of the files exceeds the 500 MB upload limit.'
        : err.code === 'LIMIT_FILE_COUNT'
          ? 'Too many files uploaded at once (maximum 30 files per batch).'
          : `Upload error: ${err.message}`;
    res.status(400).json({ error: message });
    return;
  }
  if (err instanceof Error && res.headersSent === false) {
    res.status(500).json({ error: err.message });
    return;
  }
  next(err);
});

// Guarantee unknown /api/* routes always return JSON (never Vite SPA HTML 200)
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Vite dev middleware or static dist serving
async function startServer() {
  await ensureStorageDirs();

  try {
    await db.execute(sql`SELECT 1`);
    console.log('PostgreSQL Cloud SQL database connected successfully.');
  } catch (dbErr) {
    console.error('Database startup check failed:', dbErr);
  }

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    // HMR is disabled behind the Cloud Run proxy (port 24678 is unreachable).
    // Keep Vite's real updateStyle/removeStyle/createHotContext exports while preventing
    // @vite/client:234 from throwing "WebSocket closed without opened." on load.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const safeCode = result.code
          .replace(
            'if (!isOpened) await new Promise((resolve, reject) => {',
            'if (!isOpened) return; if (false) await new Promise((resolve, reject) => {',
          )
          .replace(
            'await wsTransport.connect(handlers);',
            'return;',
          );
        res
          .status(200)
          .set('Content-Type', 'application/javascript; charset=utf-8')
          .set('Cache-Control', 'no-cache')
          .send(safeCode);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Creative Studio server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
