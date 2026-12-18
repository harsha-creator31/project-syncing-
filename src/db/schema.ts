import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default('').notNull(),
  photoUrl: text('photo_url').default('').notNull(),
  settingsJson: jsonb('settings_json')
    .$type<{
      defaultResolution: '720p' | '1080p' | '4k';
      defaultAspectRatio: '16:9' | '9:16' | '1:1';
      defaultFps: number;
      autosaveEnabled: boolean;
      llmProvider: string;
    }>()
    .default({
      defaultResolution: '1080p',
      defaultAspectRatio: '16:9',
      defaultFps: 30,
      autosaveEnabled: true,
      llmProvider: 'gemini-4-hydrogen',
    })
    .notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  ownerId: integer('owner_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  description: text('description').default('').notNull(),
  workspaceType: text('workspace_type').default('unified').notNull(), // 'video' | 'multicam' | 'script' | 'unified'
  status: text('status').default('active').notNull(),
  aspectRatio: text('aspect_ratio').default('16:9').notNull(),
  resolution: text('resolution').default('1080p').notNull(),
  fps: integer('fps').default(30).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const mediaAssets = pgTable('media_assets', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  fileName: text('file_name').notNull(),
  originalName: text('original_name').notNull(),
  folder: text('folder').default('Root').notNull(),
  mimeType: text('mime_type').notNull(),
  mediaType: text('media_type').notNull(), // 'video' | 'audio' | 'image'
  filePath: text('file_path').notNull(),
  thumbnailPath: text('thumbnail_path').default('').notNull(),
  waveformJson: jsonb('waveform_json').$type<number[]>().default([]).notNull(),
  fileSizeBytes: integer('file_size_bytes').default(0).notNull(),
  durationSec: doublePrecision('duration_sec').default(0).notNull(),
  width: integer('width').default(0).notNull(),
  height: integer('height').default(0).notNull(),
  fps: doublePrecision('fps').default(30).notNull(),
  hasAudio: boolean('has_audio').default(false).notNull(),
  audioChannels: integer('audio_channels').default(0).notNull(),
  sampleRate: integer('sample_rate').default(0).notNull(),
  cameraLabel: text('camera_label').default('').notNull(),
  aiAnalysisJson: jsonb('ai_analysis_json')
    .$type<{
      summary: string;
      visualTags: string[];
      scenes: Array<{ startSec: number; endSec: number; description: string }>;
      silenceSections: Array<{ startSec: number; endSec: number }>;
      audioQuality: string;
      speakerSegments: Array<{ startSec: number; endSec: number; speaker: string }>;
      duplicateHint?: string;
    }>()
    .default({
      summary: '',
      visualTags: [],
      scenes: [],
      silenceSections: [],
      audioQuality: 'Pending analysis',
      speakerSegments: [],
    })
    .notNull(),
  transcriptJson: jsonb('transcript_json')
    .$type<Array<{ startSec: number; endSec: number; speaker: string; text: string }>>()
    .default([])
    .notNull(),
  status: text('status').default('ready').notNull(), // 'analyzing' | 'ready' | 'error'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const timelines = pgTable('timelines', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').default('Main Sequence').notNull(),
  durationSec: doublePrecision('duration_sec').default(0).notNull(),
  playheadSec: doublePrecision('playhead_sec').default(0).notNull(),
  zoomLevel: doublePrecision('zoom_level').default(1).notNull(),
  stateJson: jsonb('state_json').$type<Record<string, unknown>>().default({}).notNull(),
  version: integer('version').default(1).notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const timelineTracks = pgTable('timeline_tracks', {
  id: serial('id').primaryKey(),
  timelineId: integer('timeline_id')
    .references(() => timelines.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  trackType: text('track_type').notNull(), // 'video' | 'audio' | 'subtitle' | 'overlay'
  orderIndex: integer('order_index').default(0).notNull(),
  muted: boolean('muted').default(false).notNull(),
  locked: boolean('locked').default(false).notNull(),
  solo: boolean('solo').default(false).notNull(),
  cameraLabel: text('camera_label').default('').notNull(),
});

export const timelineClips = pgTable('timeline_clips', {
  id: serial('id').primaryKey(),
  timelineId: integer('timeline_id')
    .references(() => timelines.id, { onDelete: 'cascade' })
    .notNull(),
  trackId: integer('track_id')
    .references(() => timelineTracks.id, { onDelete: 'cascade' })
    .notNull(),
  assetId: integer('asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
  clipType: text('clip_type').notNull(), // 'video' | 'audio' | 'image' | 'title' | 'subtitle'
  label: text('label').notNull(),
  startSec: doublePrecision('start_sec').default(0).notNull(),
  endSec: doublePrecision('end_sec').default(5).notNull(),
  sourceInSec: doublePrecision('source_in_sec').default(0).notNull(),
  sourceOutSec: doublePrecision('source_out_sec').default(5).notNull(),
  speed: doublePrecision('speed').default(1).notNull(),
  volume: doublePrecision('volume').default(1).notNull(),
  fadeInSec: doublePrecision('fade_in_sec').default(0).notNull(),
  fadeOutSec: doublePrecision('fade_out_sec').default(0).notNull(),
  opacity: doublePrecision('opacity').default(1).notNull(),
  scale: doublePrecision('scale').default(1).notNull(),
  posX: doublePrecision('pos_x').default(0).notNull(),
  posY: doublePrecision('pos_y').default(0).notNull(),
  rotation: doublePrecision('rotation').default(0).notNull(),
  brightness: doublePrecision('brightness').default(0).notNull(),
  contrast: doublePrecision('contrast').default(1).notNull(),
  saturation: doublePrecision('saturation').default(1).notNull(),
  transitionIn: text('transition_in').default('none').notNull(),
  transitionOut: text('transition_out').default('none').notNull(),
  textContent: text('text_content').default('').notNull(),
  cameraAngle: text('camera_angle').default('').notNull(),
});

export const syncRecords = pgTable('sync_records', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  referenceAssetId: integer('reference_asset_id')
    .references(() => mediaAssets.id, { onDelete: 'cascade' })
    .notNull(),
  targetAssetId: integer('target_asset_id')
    .references(() => mediaAssets.id, { onDelete: 'cascade' })
    .notNull(),
  offsetSec: doublePrecision('offset_sec').default(0).notNull(),
  confidence: doublePrecision('confidence').default(0).notNull(),
  method: text('method').default('waveform_correlation').notNull(),
  isManualOverride: boolean('is_manual_override').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const scriptDocuments = pgTable('script_documents', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  fileName: text('file_name').notNull(),
  fileFormat: text('file_format').notNull(), // 'txt' | 'pdf' | 'docx' | 'json'
  episodeNumber: integer('episode_number').default(1).notNull(),
  seasonNumber: integer('season_number').default(1).notNull(),
  rawText: text('raw_text').notNull(),
  status: text('status').default('indexed').notNull(),
  sceneCount: integer('scene_count').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const scriptScenes = pgTable('script_scenes', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  documentId: integer('document_id')
    .references(() => scriptDocuments.id, { onDelete: 'cascade' })
    .notNull(),
  episodeNumber: integer('episode_number').default(1).notNull(),
  sceneNumber: text('scene_number').notNull(),
  heading: text('heading').notNull(),
  location: text('location').default('').notNull(),
  timeOfDay: text('time_of_day').default('').notNull(),
  timelineMarker: text('timeline_marker').default('').notNull(),
  charactersJson: jsonb('characters_json').$type<string[]>().default([]).notNull(),
  propsJson: jsonb('props_json').$type<string[]>().default([]).notNull(),
  dialogueText: text('dialogue_text').default('').notNull(),
  summary: text('summary').default('').notNull(),
  rawContent: text('raw_content').notNull(),
  embeddingJson: jsonb('embedding_json').$type<number[]>().default([]).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const scriptContradictions = pgTable('script_contradictions', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  category: text('category').notNull(), // 'character' | 'knowledge' | 'object' | 'dialogue' | 'timeline' | 'location' | 'storyline'
  severity: text('severity').notNull(), // 'critical' | 'high' | 'medium' | 'low'
  status: text('status').default('confirmed').notNull(), // 'confirmed' | 'possible' | 'resolved' | 'dismissed'
  episodeRef: text('episode_ref').notNull(),
  sceneRef: text('scene_ref').notNull(),
  passagesJson: jsonb('passages_json')
    .$type<Array<{ episode: string; scene: string; quote: string }>>()
    .default([])
    .notNull(),
  explanation: text('explanation').notNull(),
  evidence: text('evidence').notNull(),
  suggestion: text('suggestion').notNull(),
  confidence: doublePrecision('confidence').default(0.85).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const aiTasks = pgTable('ai_tasks', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  agentName: text('agent_name').notNull(),
  workspace: text('workspace').default('video').notNull(),
  instruction: text('instruction').notNull(),
  planJson: jsonb('plan_json').$type<Record<string, unknown>>().default({}).notNull(),
  resultJson: jsonb('result_json').$type<Record<string, unknown>>().default({}).notNull(),
  logsJson: jsonb('logs_json')
    .$type<Array<{ timestamp: string; agent: string; status: string; detail: string }>>()
    .default([])
    .notNull(),
  status: text('status').default('planned').notNull(), // 'planned' | 'approved' | 'running' | 'completed' | 'failed'
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const aiConversations = pgTable('ai_conversations', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(), // 'user' | 'assistant'
  workspace: text('workspace').default('assistant').notNull(),
  content: text('content').notNull(),
  agentUsed: text('agent_used').default('Project Manager Agent').notNull(),
  planId: integer('plan_id'),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const exportJobs = pgTable('export_jobs', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  timelineId: integer('timeline_id').references(() => timelines.id, { onDelete: 'set null' }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  format: text('format').default('mp4').notNull(),
  resolution: text('resolution').default('1080p').notNull(),
  aspectRatio: text('aspect_ratio').default('16:9').notNull(),
  width: integer('width').default(1920).notNull(),
  height: integer('height').default(1080).notNull(),
  fps: integer('fps').default(30).notNull(),
  audioCodec: text('audio_codec').default('aac').notNull(),
  quality: text('quality').default('standard').notNull(),
  status: text('status').default('queued').notNull(), // 'queued' | 'rendering' | 'completed' | 'failed' | 'cancelled'
  progress: integer('progress').default(0).notNull(),
  outputPath: text('output_path').default('').notNull(),
  outputSizeBytes: integer('output_size_bytes').default(0).notNull(),
  durationSec: doublePrecision('duration_sec').default(0).notNull(),
  errorMessage: text('error_message').default('').notNull(),
  qaReportJson: jsonb('qa_report_json').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

export const usersRelations = relations(users, ({ many }) => ({
  projects: many(projects),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, {
    fields: [projects.ownerId],
    references: [users.id],
  }),
  mediaAssets: many(mediaAssets),
  timelines: many(timelines),
  scriptDocuments: many(scriptDocuments),
  exportJobs: many(exportJobs),
}));
