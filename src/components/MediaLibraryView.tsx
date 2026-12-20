import React, { useRef, useState } from 'react';
import {
  AudioLines,
  Check,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { MediaAsset } from '../types/studio.ts';
import { getAuthToken } from '../lib/firebase.ts';
import { formatBytes, formatDurationShort, mediaStreamUrl, mediaThumbUrl } from '../utils/format.ts';

interface UploadQueueItem {
  id: string;
  files: File[];
  folder: string;
  cameraLabel: string;
  progress: number;
  status: 'uploading' | 'analyzing' | 'done' | 'error' | 'cancelled';
  error?: string;
  abortController?: AbortController;
}

interface MediaLibraryViewProps {
  projectId: number;
  token: string;
  assets: MediaAsset[];
  onRefresh: () => Promise<void>;
  onAddClipToTimeline: (asset: MediaAsset) => void;
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

export const MediaLibraryView: React.FC<MediaLibraryViewProps> = ({
  projectId,
  token,
  assets,
  onRefresh,
  onAddClipToTimeline,
  authFetch,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(assets[0]?.id ?? null);
  const [folderFilter, setFolderFilter] = useState<string>('All');
  const [typeFilter, setTypeFilter] = useState<'all' | 'video' | 'audio' | 'image'>('all');
  const [uploadFolder, setUploadFolder] = useState('Root');
  const [uploadCameraLabel, setUploadCameraLabel] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);

  // Editable metadata fields
  const selectedAsset = assets.find((a) => a.id === selectedAssetId) ?? assets[0] ?? null;
  const [editCamLabel, setEditCamLabel] = useState('');
  const [editFolder, setEditFolder] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const selectAsset = (asset: MediaAsset) => {
    setSelectedAssetId(asset.id);
    setEditCamLabel(asset.cameraLabel || '');
    setEditFolder(asset.folder || 'Root');
    setEditSummary(asset.aiAnalysisJson?.summary || '');
  };

  React.useEffect(() => {
    if (selectedAsset) {
      setEditCamLabel(selectedAsset.cameraLabel || '');
      setEditFolder(selectedAsset.folder || 'Root');
      setEditSummary(selectedAsset.aiAnalysisJson?.summary || '');
    }
  }, [selectedAsset?.id]);

  const folders = ['All', ...Array.from(new Set(assets.map((a) => a.folder || 'Root')))];
  const filteredAssets = assets.filter((a) => {
    if (folderFilter !== 'All' && (a.folder || 'Root') !== folderFilter) return false;
    if (typeFilter !== 'all' && a.mediaType !== typeFilter) return false;
    return true;
  });

  const startUpload = (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    const id = `upl_${Date.now()}`;
    const item: UploadQueueItem = {
      id,
      files: fileArray,
      folder: uploadFolder,
      cameraLabel: uploadCameraLabel,
      progress: 0,
      status: 'uploading',
    };

    setQueue((prev) => [item, ...prev]);
    void executeUpload(id, fileArray, uploadFolder, uploadCameraLabel);
  };

  const executeUpload = async (
    itemId: string,
    files: File[],
    folder: string,
    cameraLabel: string,
  ) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append('folder', folder);
    formData.append('cameraLabel', cameraLabel);
    files.forEach((f) => formData.append('files', f));

    setQueue((prev) =>
      prev.map((q) =>
        q.id === itemId
          ? {
              ...q,
              status: 'uploading',
              progress: 0,
              error: undefined,
              abortController: {
                abort: () => xhr.abort(),
              } as unknown as AbortController,
            }
          : q,
      ),
    );

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        setQueue((prev) =>
          prev.map((q) =>
            q.id === itemId
              ? { ...q, progress: pct, status: pct >= 100 ? 'analyzing' : 'uploading' }
              : q,
          ),
        );
      }
    };

    xhr.onload = async () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        setQueue((prev) =>
          prev.map((q) => (q.id === itemId ? { ...q, status: 'done', progress: 100 } : q)),
        );
        await onRefresh();
      } else {
        let errMsg = 'Upload failed';
        try {
          errMsg = (JSON.parse(xhr.responseText) as { error?: string }).error || errMsg;
        } catch {
          // ignore
        }
        setQueue((prev) =>
          prev.map((q) => (q.id === itemId ? { ...q, status: 'error', error: errMsg } : q)),
        );
      }
    };

    xhr.onerror = () => {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === itemId ? { ...q, status: 'error', error: 'Network error during upload' } : q,
        ),
      );
    };

    xhr.onabort = () => {
      setQueue((prev) =>
        prev.map((q) => (q.id === itemId ? { ...q, status: 'cancelled' } : q)),
      );
    };

    let freshToken = token;
    try {
      freshToken = await getAuthToken();
    } catch {
      freshToken = token;
    }

    xhr.open('POST', `/api/projects/${projectId}/media/upload`);
    if (freshToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${freshToken}`);
    }
    xhr.send(formData);
  };

  const handleSaveMeta = async () => {
    if (!selectedAsset) return;
    setSavingMeta(true);
    try {
      await authFetch(`/api/media/${selectedAsset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          cameraLabel: editCamLabel,
          folder: editFolder || 'Root',
          aiAnalysisJson: {
            ...selectedAsset.aiAnalysisJson,
            summary: editSummary,
          },
        }),
      });
      await onRefresh();
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteAsset = async (assetId: number) => {
    await authFetch(`/api/media/${assetId}`, { method: 'DELETE' });
    if (selectedAssetId === assetId) setSelectedAssetId(null);
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9]">Media Library & AI Inventory</h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Upload video, audio, and images for automatic FFprobe inspection, waveform extraction, and Gemini scene analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={uploadFolder}
            onChange={(e) => setUploadFolder(e.target.value)}
            placeholder="Folder (e.g. Multicam)"
            className="px-3 py-2 rounded-lg bg-[#11141B] border border-[#232836] text-xs text-[#E6EAF0] w-36 focus:outline-none focus:border-amber-500"
          />
          <input
            type="text"
            value={uploadCameraLabel}
            onChange={(e) => setUploadCameraLabel(e.target.value)}
            placeholder="Camera label (e.g. Cam A)"
            className="px-3 py-2 rounded-lg bg-[#11141B] border border-[#232836] text-xs text-[#E6EAF0] w-40 focus:outline-none focus:border-amber-500"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Upload Files
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/*,audio/*,image/*,.mp4,.mov,.webm,.mp3,.wav,.aac,.m4a,.jpg,.jpeg,.png,.webp"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) startUpload(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Drag & Drop Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(false);
          if (e.dataTransfer.files?.length) startUpload(e.dataTransfer.files);
        }}
        className={`rounded-xl border border-dashed p-6 text-center transition-colors ${
          dragActive
            ? 'border-amber-400 bg-amber-500/10'
            : 'border-[#2B3244] bg-[#11141B] hover:border-[#3B445C]'
        }`}
      >
        <p className="text-sm text-[#E6EAF0] font-medium">
          Drag and drop MP4, MOV, WebM, MP3, WAV, M4A, JPG, or PNG files here
        </p>
        <p className="text-xs text-[#64748B] mt-1">
          Files are analyzed automatically for duration, FPS, audio waveforms, silences, scenes, and speech transcription.
        </p>
      </div>

      {/* Active Upload Queue */}
      {queue.length > 0 && (
        <div className="rounded-xl bg-[#11141B] border border-[#232836] divide-y divide-[#1E2330]">
          {queue.map((item) => (
            <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-[#E6EAF0] truncate">
                  {item.files.map((f) => f.name).join(', ')}
                </p>
                <div className="mt-1.5 flex items-center gap-3">
                  <div className="flex-1 h-1.5 bg-[#1D2230] rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        item.status === 'error'
                          ? 'bg-red-500'
                          : item.status === 'done'
                            ? 'bg-emerald-500'
                            : 'bg-amber-500'
                      }`}
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                  <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
                    {item.status === 'analyzing'
                      ? 'Analyzing with FFmpeg & Gemini...'
                      : item.status === 'done'
                        ? 'Ready'
                        : item.status === 'error'
                          ? item.error
                          : item.status === 'cancelled'
                            ? 'Cancelled'
                            : `${item.progress}%`}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(item.status === 'uploading' || item.status === 'analyzing') && (
                  <button
                    onClick={() => item.abortController?.abort()}
                    className="p-1.5 rounded bg-[#1A202C] hover:bg-[#232A3B] text-[#94A3B8] cursor-pointer"
                    title="Cancel upload"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                {(item.status === 'error' || item.status === 'cancelled') && (
                  <button
                    onClick={() => executeUpload(item.id, item.files, item.folder, item.cameraLabel)}
                    className="p-1.5 rounded bg-[#1A202C] hover:bg-[#232A3B] text-amber-400 cursor-pointer"
                    title="Retry upload"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-[#11141B] border border-[#232836] rounded-lg">
          {(['all', 'video', 'audio', 'image'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors cursor-pointer ${
                typeFilter === t
                  ? 'bg-[#232836] text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:text-[#E6EAF0]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <FolderOpen className="w-4 h-4 text-[#64748B]" />
          {folders.map((fld) => (
            <button
              key={fld}
              onClick={() => setFolderFilter(fld)}
              className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                folderFilter === fld
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'text-[#94A3B8] hover:text-[#E6EAF0]'
              }`}
            >
              {fld}
            </button>
          ))}
        </div>
      </div>

      {/* Main Split: Asset Grid + Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4 content-start">
          {filteredAssets.length === 0 ? (
            <div className="sm:col-span-2 p-10 rounded-xl bg-[#11141B] border border-[#232836] text-center text-sm text-[#94A3B8]">
              No matching media assets in this project yet. Upload files above or load the Sample Studio Kit from the Dashboard.
            </div>
          ) : (
            filteredAssets.map((asset) => {
              const isSelected = selectedAsset?.id === asset.id;
              return (
                <div
                  key={asset.id}
                  onClick={() => selectAsset(asset)}
                  className={`rounded-xl bg-[#11141B] border transition-colors overflow-hidden cursor-pointer ${
                    isSelected ? 'border-amber-500/60' : 'border-[#232836] hover:border-[#343C50]'
                  }`}
                >
                  <div className="aspect-video bg-[#0B0D11] relative flex items-center justify-center overflow-hidden">
                    {asset.mediaType !== 'audio' && asset.thumbnailPath ? (
                      <img
                        src={mediaThumbUrl(asset.id, token)}
                        alt={asset.originalName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-2 text-[#64748B]">
                        {asset.mediaType === 'audio' ? (
                          <AudioLines className="w-8 h-8 text-amber-400/80" />
                        ) : asset.mediaType === 'image' ? (
                          <ImageIcon className="w-8 h-8" />
                        ) : (
                          <Film className="w-8 h-8" />
                        )}
                        {asset.waveformJson?.length > 0 && (
                          <div className="flex items-end gap-0.5 h-8 px-4">
                            {asset.waveformJson.slice(0, 40).map((v, i) => (
                              <span
                                key={i}
                                className="w-1 bg-amber-400/70 rounded-t"
                                style={{ height: `${Math.max(15, v * 100)}%` }}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-[#E6EAF0] truncate">
                        {asset.originalName}
                      </p>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddClipToTimeline(asset);
                        }}
                        className="p-1.5 rounded bg-[#1A202C] hover:bg-amber-500 hover:text-[#0B0D11] text-[#CBD5E1] transition-colors shrink-0 cursor-pointer"
                        title="Add to timeline"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-[#64748B] font-mono tabular-nums truncate">
                      {asset.cameraLabel ? `${asset.cameraLabel} · ` : ''}
                      {formatDurationShort(asset.durationSec)} ·{' '}
                      {asset.width ? `${asset.width}x${asset.height} · ` : ''}
                      {formatBytes(asset.fileSizeBytes)}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* AI Inventory Inspector */}
        <div className="lg:col-span-5 rounded-xl bg-[#11141B] border border-[#232836] p-5 space-y-5 h-fit">
          {!selectedAsset ? (
            <p className="text-sm text-[#94A3B8]">Select a media asset to inspect or correct its metadata and transcript.</p>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[#F1F5F9] truncate">
                    {selectedAsset.originalName}
                  </h2>
                  <p className="text-xs text-[#64748B] font-mono tabular-nums mt-0.5">
                    {selectedAsset.mediaType.toUpperCase()} · {selectedAsset.fps} fps · {selectedAsset.hasAudio ? `${selectedAsset.audioChannels}ch ${selectedAsset.sampleRate}Hz` : 'No audio'}
                  </p>
                </div>
                <button
                  onClick={() => handleDeleteAsset(selectedAsset.id)}
                  className="p-2 rounded-lg bg-[#1A202C] hover:bg-red-500/20 text-[#94A3B8] hover:text-red-400 transition-colors cursor-pointer"
                  title="Delete asset"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {/* Live Preview Player (inline — never hijacks mobile fullscreen) */}
              <div className="rounded-lg overflow-hidden bg-[#0B0D11] border border-[#1E2330]">
                {selectedAsset.mediaType === 'video' ? (
                  <video
                    key={selectedAsset.id}
                    src={mediaStreamUrl(selectedAsset.id, token)}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full max-h-56 object-contain"
                  />
                ) : selectedAsset.mediaType === 'audio' ? (
                  <div className="p-4">
                    <audio
                      key={selectedAsset.id}
                      src={mediaStreamUrl(selectedAsset.id, token)}
                      controls
                      preload="metadata"
                      className="w-full"
                    />
                  </div>
                ) : (
                  <img
                    src={mediaStreamUrl(selectedAsset.id, token)}
                    alt={selectedAsset.originalName}
                    referrerPolicy="no-referrer"
                    className="w-full max-h-56 object-contain"
                  />
                )}
              </div>

              {/* Editable Metadata */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Camera / Mic Label</label>
                  <input
                    type="text"
                    value={editCamLabel}
                    onChange={(e) => setEditCamLabel(e.target.value)}
                    placeholder="Cam A / Ext Mic"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0] focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Folder</label>
                  <input
                    type="text"
                    value={editFolder}
                    onChange={(e) => setEditFolder(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0] focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">AI Media Summary</label>
                <textarea
                  rows={2}
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-[#232836] text-xs text-[#E6EAF0] focus:outline-none focus:border-amber-500"
                />
              </div>

              <button
                onClick={handleSaveMeta}
                disabled={savingMeta}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A202C] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                {savingMeta ? 'Saving...' : 'Save Metadata Corrections'}
              </button>

              {/* Detected Silences & Transcript */}
              <div className="space-y-3 pt-3 border-t border-[#1E2330]">
                <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                  <span>Audio Quality: {selectedAsset.aiAnalysisJson?.audioQuality}</span>
                  <span className="font-mono tabular-nums">
                    {selectedAsset.aiAnalysisJson?.silenceSections?.length ?? 0} pauses detected
                  </span>
                </div>

                <div>
                  <p className="text-xs font-medium text-[#CBD5E1] mb-2">Speech Transcript</p>
                  {selectedAsset.transcriptJson?.length ? (
                    <div className="max-h-40 overflow-y-auto space-y-2 pr-1">
                      {selectedAsset.transcriptJson.map((seg, idx) => (
                        <div key={idx} className="text-xs bg-[#0B0D11] p-2.5 rounded-lg border border-[#1E2330]">
                          <p className="font-mono text-amber-400 text-[11px]">
                            {seg.startSec.toFixed(1)}s – {seg.endSec.toFixed(1)}s · {seg.speaker}
                          </p>
                          <p className="text-[#E6EAF0] mt-1">{seg.text}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#64748B]">No speech transcript detected for this clip.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
