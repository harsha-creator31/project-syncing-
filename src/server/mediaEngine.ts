import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
export const UPLOADS_DIR = path.join(STORAGE_ROOT, 'uploads');
export const THUMBNAILS_DIR = path.join(STORAGE_ROOT, 'thumbnails');
export const EXPORTS_DIR = path.join(STORAGE_ROOT, 'exports');
export const TEMP_DIR = path.join(STORAGE_ROOT, 'temp');

export async function ensureStorageDirs(): Promise<void> {
  await Promise.all([
    fs.mkdir(UPLOADS_DIR, { recursive: true }),
    fs.mkdir(THUMBNAILS_DIR, { recursive: true }),
    fs.mkdir(EXPORTS_DIR, { recursive: true }),
    fs.mkdir(TEMP_DIR, { recursive: true }),
  ]);
}

export interface ProbedMediaMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  audioChannels: number;
  sampleRate: number;
}

function parseFrameRate(rateStr?: string): number {
  if (!rateStr) return 30;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const parsed = Number(rateStr);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

export async function probeMediaFile(filePath: string): Promise<ProbedMediaMetadata> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeout: 15000, maxBuffer: 10 * 1024 * 1024 },
  );

  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      channels?: number;
      sample_rate?: string;
      duration?: string;
    }>;
  };

  const streams = data.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const durationSec =
    Number(data.format?.duration ?? videoStream?.duration ?? audioStream?.duration ?? 0) || 0;

  return {
    durationSec: Math.round(durationSec * 1000) / 1000,
    width: videoStream?.width ?? 0,
    height: videoStream?.height ?? 0,
    fps: videoStream ? parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate) : 30,
    hasAudio: Boolean(audioStream),
    audioChannels: audioStream?.channels ?? 0,
    sampleRate: Number(audioStream?.sample_rate ?? 0) || 0,
  };
}

export async function generateThumbnail(
  filePath: string,
  mediaType: 'video' | 'audio' | 'image',
  outputName: string,
): Promise<string> {
  await ensureStorageDirs();
  const outPath = path.join(THUMBNAILS_DIR, `${outputName}.jpg`);

  if (mediaType === 'audio') {
    return '';
  }

  try {
    if (mediaType === 'image') {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        filePath,
        '-vf',
        'scale=480:-2',
        '-q:v',
        '3',
        outPath,
      ]);
      return outPath;
    }

    await execFileAsync('ffmpeg', [
      '-y',
      '-ss',
      '0.5',
      '-i',
      filePath,
      '-vframes',
      '1',
      '-vf',
      'scale=480:-2',
      '-q:v',
      '3',
      outPath,
    ]);
    return outPath;
  } catch {
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        filePath,
        '-vframes',
        '1',
        '-vf',
        'scale=480:-2',
        '-q:v',
        '4',
        outPath,
      ]);
      return outPath;
    } catch {
      return '';
    }
  }
}

export async function extractAudioEnvelopeAndWaveform(
  filePath: string,
  bins = 120,
): Promise<{ waveform: number[]; envelope100Hz: number[] }> {
  try {
    const sampleRate = 4000;
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-t',
        '600',
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 30000 },
    );

    const buf = stdout as unknown as Buffer;
    const totalSamples = Math.floor(buf.length / 2);
    if (totalSamples === 0) {
      return { waveform: new Array(bins).fill(0.05), envelope100Hz: [] };
    }

    // 100Hz energy envelope (each bucket = 40 samples = 10ms)
    const bucketSize = 40;
    const envelopeCount = Math.floor(totalSamples / bucketSize);
    const envelope100Hz: number[] = [];
    for (let i = 0; i < envelopeCount; i++) {
      let sum = 0;
      const base = i * bucketSize;
      for (let j = 0; j < bucketSize; j++) {
        const val = Math.abs(buf.readInt16LE((base + j) * 2)) / 32768;
        sum += val;
      }
      envelope100Hz.push(sum / bucketSize);
    }

    // Downsample to `bins` peaks for UI waveform
    const waveform: number[] = [];
    const step = Math.max(1, Math.floor(totalSamples / bins));
    let maxPeak = 0.001;
    for (let b = 0; b < bins; b++) {
      const start = b * step;
      const end = Math.min(totalSamples, start + step);
      let peak = 0;
      for (let s = start; s < end; s++) {
        const amp = Math.abs(buf.readInt16LE(s * 2)) / 32768;
        if (amp > peak) peak = amp;
      }
      if (peak > maxPeak) maxPeak = peak;
      waveform.push(peak);
    }

    const normalizedWaveform = waveform.map((v) =>
      Math.max(0.04, Math.min(1, Math.round((v / maxPeak) * 1000) / 1000)),
    );

    return { waveform: normalizedWaveform, envelope100Hz };
  } catch {
    return { waveform: [], envelope100Hz: [] };
  }
}

export async function detectSilenceSections(
  filePath: string,
): Promise<Array<{ startSec: number; endSec: number }>> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-i',
        filePath,
        '-t',
        '600',
        '-af',
        'silencedetect=noise=-35dB:d=0.6',
        '-f',
        'null',
        '-',
      ],
      { timeout: 30000, maxBuffer: 10 * 1024 * 1024 },
    );

    const lines = stderr.split('\n');
    const silences: Array<{ startSec: number; endSec: number }> = [];
    let currentStart: number | null = null;

    for (const line of lines) {
      const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
      if (startMatch) {
        currentStart = Number(startMatch[1]);
      }
      const endMatch = line.match(/silence_end:\s*([0-9.]+)/);
      if (endMatch && currentStart !== null) {
        const endSec = Number(endMatch[1]);
        if (endSec > currentStart) {
          silences.push({
            startSec: Math.round(currentStart * 100) / 100,
            endSec: Math.round(endSec * 100) / 100,
          });
        }
        currentStart = null;
      }
    }
    return silences;
  } catch {
    return [];
  }
}

/**
 * Cross-correlates 100Hz audio energy envelopes to find relative synchronization offset
 * between reference media and target media (in seconds, positive means target starts later).
 */
export async function computeAudioSyncOffset(
  referencePath: string,
  targetPath: string,
): Promise<{ offsetSec: number; confidence: number }> {
  const [refEnv, tgtEnv] = await Promise.all([
    extractAudioEnvelopeAndWaveform(referencePath, 100),
    extractAudioEnvelopeAndWaveform(targetPath, 100),
  ]);

  const a = refEnv.envelope100Hz;
  const b = tgtEnv.envelope100Hz;
  if (a.length < 20 || b.length < 20) {
    return { offsetSec: 0, confidence: 0.35 };
  }

  // Zero-mean normalize both envelopes
  const meanA = a.reduce((acc, v) => acc + v, 0) / a.length;
  const meanB = b.reduce((acc, v) => acc + v, 0) / b.length;
  const normA = a.map((v) => v - meanA);
  const normB = b.map((v) => v - meanB);

  const maxLag = Math.min(3000, Math.floor(Math.max(a.length, b.length) * 0.6)); // up to +/- 30s at 100Hz
  let bestLag = 0;
  let bestCorr = -Infinity;

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    let magA = 0;
    let magB = 0;
    let overlap = 0;

    const startI = Math.max(0, lag);
    const endI = Math.min(normA.length, normB.length + lag);
    for (let i = startI; i < endI; i++) {
      const j = i - lag;
      const va = normA[i];
      const vb = normB[j];
      dot += va * vb;
      magA += va * va;
      magB += vb * vb;
      overlap++;
    }

    if (overlap < 30 || magA === 0 || magB === 0) continue;
    const corr = dot / Math.sqrt(magA * magB);
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  const confidence = Math.max(0.1, Math.min(0.99, Math.round(((bestCorr + 1) / 2) * 100) / 100));
  const offsetSec = Math.round((bestLag / 100) * 100) / 100;

  return { offsetSec, confidence };
}

export async function extractAudioSnippetBase64(
  filePath: string,
  maxSeconds = 90,
): Promise<{ base64: string; mimeType: string } | null> {
  await ensureStorageDirs();
  const outPath = path.join(TEMP_DIR, `audio_extract_${Date.now()}_${Math.random().toString(36).slice(2)}.mp3`);
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        filePath,
        '-t',
        String(maxSeconds),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        outPath,
      ],
      { timeout: 25000 },
    );
    const buf = await fs.readFile(outPath);
    return { base64: buf.toString('base64'), mimeType: 'audio/mp3' };
  } catch {
    return null;
  } finally {
    await fs.unlink(outPath).catch(() => {});
  }
}

export async function extractVideoKeyframeBase64(
  filePath: string,
  atSec = 1,
): Promise<{ base64: string; mimeType: string } | null> {
  await ensureStorageDirs();
  const outPath = path.join(TEMP_DIR, `frame_${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`);
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-ss',
        String(atSec),
        '-i',
        filePath,
        '-vframes',
        '1',
        '-vf',
        'scale=640:-2',
        '-q:v',
        '4',
        outPath,
      ],
      { timeout: 15000 },
    );
    const buf = await fs.readFile(outPath);
    return { base64: buf.toString('base64'), mimeType: 'image/jpeg' };
  } catch {
    return null;
  } finally {
    await fs.unlink(outPath).catch(() => {});
  }
}

/**
 * Generates real playable sample MP4 & WAV media files on disk from local studio assets
 * when a user requests the starter studio kit.
 */
export async function createStarterVideoFromStill(
  imagePath: string,
  outputPath: string,
  durationSec: number,
  toneFreqHz: number,
  pulsePattern: 'speech_a' | 'speech_b',
): Promise<void> {
  const pulseExpr =
    pulsePattern === 'speech_a'
      ? `sin(2*PI*${toneFreqHz}*t)*0.25*(gt(mod(t,4),0.2)*lt(mod(t,4),2.1))`
      : `sin(2*PI*${toneFreqHz}*t)*0.25*(gt(mod(t,4),2.0)*lt(mod(t,4),3.8))`;

  await execFileAsync('ffmpeg', [
    '-y',
    '-loop',
    '1',
    '-i',
    imagePath,
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=${pulseExpr}:s=44100:d=${durationSec}`,
    '-t',
    String(durationSec),
    '-vf',
    'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-r',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-shortest',
    outputPath,
  ]);
}

export async function createStarterAudioWav(
  outputPath: string,
  durationSec: number,
): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=(sin(2*PI*220*t)*0.22*(gt(mod(t,4),0.2)*lt(mod(t,4),2.1)))+(sin(2*PI*277*t)*0.22*(gt(mod(t,4),2.0)*lt(mod(t,4),3.8))):s=44100:d=${durationSec}`,
    '-t',
    String(durationSec),
    '-c:a',
    'pcm_s16le',
    outputPath,
  ]);
}
