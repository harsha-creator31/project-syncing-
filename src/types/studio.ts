export type NavTab =
  | 'dashboard'
  | 'video-studio'
  | 'multicam'
  | 'ai-editor'
  | 'script-intel'
  | 'media-library'
  | 'projects'
  | 'ai-assistant'
  | 'exports'
  | 'settings';

export interface UserSettings {
  defaultResolution: '720p' | '1080p' | '4k';
  defaultAspectRatio: '16:9' | '9:16' | '1:1';
  defaultFps: number;
  autosaveEnabled: boolean;
  llmProvider: string;
}

export interface StudioUser {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string;
  settingsJson: UserSettings;
}

export interface ProjectRecord {
  id: number;
  ownerId: number;
  name: string;
  description: string;
  workspaceType: 'video' | 'multicam' | 'script' | 'unified';
  status: string;
  aspectRatio: '16:9' | '9:16' | '1:1';
  resolution: '720p' | '1080p' | '4k';
  fps: number;
  createdAt: string;
  updatedAt: string;
  mediaCount?: number;
  scriptCount?: number;
  exportCount?: number;
  aiTaskCount?: number;
  thumbnailAssetId?: number | null;
}

export interface MediaSceneSegment {
  startSec: number;
  endSec: number;
  description: string;
}

export interface MediaTranscriptSegment {
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
}

export interface MediaAiAnalysis {
  summary: string;
  visualTags: string[];
  scenes: MediaSceneSegment[];
  silenceSections: Array<{ startSec: number; endSec: number }>;
  audioQuality: string;
  speakerSegments: Array<{ startSec: number; endSec: number; speaker: string }>;
  duplicateHint?: string;
}

export interface MediaAsset {
  id: number;
  projectId: number;
  fileName: string;
  originalName: string;
  folder: string;
  mimeType: string;
  mediaType: 'video' | 'audio' | 'image';
  filePath: string;
  thumbnailPath: string;
  waveformJson: number[];
  fileSizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  audioChannels: number;
  sampleRate: number;
  cameraLabel: string;
  aiAnalysisJson: MediaAiAnalysis;
  transcriptJson: MediaTranscriptSegment[];
  status: 'analyzing' | 'ready' | 'error';
  createdAt: string;
}

export interface TimelineTrack {
  id: string;
  name: string;
  trackType: 'video' | 'audio' | 'subtitle' | 'overlay';
  orderIndex: number;
  muted: boolean;
  locked: boolean;
  solo: boolean;
  cameraLabel: string;
}

export interface TimelineClip {
  id: string;
  trackId: string;
  assetId: number | null;
  clipType: 'video' | 'audio' | 'image' | 'title' | 'subtitle';
  label: string;
  startSec: number;
  endSec: number;
  sourceInSec: number;
  sourceOutSec: number;
  speed: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  opacity: number;
  scale: number;
  posX: number;
  posY: number;
  rotation: number;
  brightness: number;
  contrast: number;
  saturation: number;
  transitionIn: 'none' | 'fade' | 'dissolve' | 'wipeleft' | 'slideup';
  transitionOut: 'none' | 'fade' | 'dissolve';
  textContent: string;
  cameraAngle: string;
  color?: string;
}

export interface TimelineMarker {
  id: string;
  timeSec: number;
  label: string;
  kind: 'note' | 'cut' | 'sync' | 'chapter';
}

export interface MulticamSwitchSuggestion {
  id: string;
  startSec: number;
  endSec: number;
  cameraLabel: string;
  assetId: number;
  reason: string;
  speaker: string;
  status: 'suggested' | 'accepted' | 'rejected' | 'locked';
}

export interface TimelineState {
  id?: number;
  projectId: number;
  name: string;
  durationSec: number;
  playheadSec: number;
  zoomLevel: number;
  version: number;
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  mainAudioAssetId: number | null;
  cameraSwitches: MulticamSwitchSuggestion[];
}

export interface SyncRecord {
  id: number;
  projectId: number;
  referenceAssetId: number;
  targetAssetId: number;
  offsetSec: number;
  confidence: number;
  method: string;
  isManualOverride: boolean;
  createdAt: string;
}

export interface ScriptDocument {
  id: number;
  projectId: number;
  title: string;
  fileName: string;
  fileFormat: string;
  episodeNumber: number;
  seasonNumber: number;
  rawText: string;
  status: string;
  sceneCount: number;
  createdAt: string;
}

export interface ScriptScene {
  id: number;
  projectId: number;
  documentId: number;
  episodeNumber: number;
  sceneNumber: string;
  heading: string;
  location: string;
  timeOfDay: string;
  timelineMarker: string;
  charactersJson: string[];
  propsJson: string[];
  dialogueText: string;
  summary: string;
  rawContent: string;
  createdAt: string;
}

export interface ScriptContradiction {
  id: number;
  projectId: number;
  title: string;
  category: 'character' | 'knowledge' | 'object' | 'dialogue' | 'timeline' | 'location' | 'storyline';
  severity: 'critical' | 'high' | 'medium' | 'low';
  status: 'confirmed' | 'possible' | 'resolved' | 'dismissed';
  episodeRef: string;
  sceneRef: string;
  passagesJson: Array<{ episode: string; scene: string; quote: string }>;
  explanation: string;
  evidence: string;
  suggestion: string;
  confidence: number;
  createdAt: string;
}

export interface EditingPlanStep {
  id: string;
  agent: string;
  action: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiTaskRecord {
  id: number;
  projectId: number | null;
  agentName: string;
  workspace: string;
  instruction: string;
  planJson: {
    summary?: string;
    targetWorkspace?: string;
    requiresApproval?: boolean;
    steps?: EditingPlanStep[];
  };
  resultJson: Record<string, unknown>;
  logsJson: Array<{ timestamp: string; agent: string; status: string; detail: string }>;
  status: 'planned' | 'approved' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface AiEditingSession {
  sessionId: string;
  title: string;
  messageCount: number;
  lastMessageAt: string;
  preview: string;
}

export interface TimelineDiffSummary {
  prevVersion: number;
  nextVersion: number;
  prevClipCount: number;
  nextClipCount: number;
  prevDurationSec: number;
  nextDurationSec: number;
  aspectRatio: string;
  silencesCut?: number;
  captionsAdded?: number;
  previousTimelineSnapshot?: TimelineState;
}

export interface AiConversationMessage {
  id: number;
  projectId: number | null;
  role: 'user' | 'assistant';
  workspace: string;
  content: string;
  agentUsed: string;
  planId: number | null;
  metadataJson: {
    sessionId?: string;
    sessionTitle?: string;
    autoProduced?: boolean;
    exportJobId?: number | null;
    contradictionsFound?: number;
    attachedFileNames?: string[];
    followUps?: string[];
    ragMatches?: number;
    timelineDiff?: TimelineDiffSummary;
    agentTrace?: Array<{ agent: string; status: string; detail: string; timestamp?: string }>;
    [key: string]: unknown;
  };
  createdAt: string;
}

export interface ExportJobRecord {
  id: number;
  projectId: number;
  timelineId: number | null;
  title: string;
  format: 'mp4' | 'webm';
  resolution: '720p' | '1080p' | '4k' | 'custom';
  aspectRatio: '16:9' | '9:16' | '1:1' | 'custom';
  width: number;
  height: number;
  fps: number;
  audioCodec: 'aac' | 'mp3';
  quality: 'draft' | 'standard' | 'high';
  status: 'queued' | 'rendering' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  outputPath: string;
  outputSizeBytes: number;
  durationSec: number;
  errorMessage: string;
  qaReportJson: {
    syncVerified?: boolean;
    blackFrameCheck?: string;
    audioPeakCheck?: string;
    clipCount?: number;
    warnings?: string[];
  };
  createdAt: string;
  completedAt: string | null;
}
