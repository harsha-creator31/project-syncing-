export function formatTimecode(seconds: number): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const frames = Math.floor((s - Math.floor(s)) * 30);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}

export function formatDurationShort(seconds: number): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(s / 60);
  const secs = Math.round(s % 60);
  if (mins === 0) return `${s.toFixed(1)}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function mediaStreamUrl(assetId: number, token: string): string {
  return `/api/media/${assetId}/stream?token=${encodeURIComponent(token)}`;
}

export function mediaThumbUrl(assetId: number, token: string): string {
  return `/api/media/${assetId}/thumbnail?token=${encodeURIComponent(token)}`;
}

export function exportDownloadUrl(jobId: number, token: string): string {
  return `/api/exports/${jobId}/download?token=${encodeURIComponent(token)}`;
}

export function exportStreamUrl(jobId: number, token: string): string {
  return `/api/exports/${jobId}/stream?token=${encodeURIComponent(token)}`;
}
