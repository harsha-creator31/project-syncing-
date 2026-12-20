import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Clock,
  FileText,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  ScriptContradiction,
  ScriptDocument,
  ScriptScene,
} from '../types/studio.ts';
import { getAuthToken } from '../lib/firebase.ts';

interface ScriptIntelligenceViewProps {
  projectId: number;
  token: string;
  documents: ScriptDocument[];
  scenes: ScriptScene[];
  contradictions: ScriptContradiction[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
}

export const ScriptIntelligenceView: React.FC<ScriptIntelligenceViewProps> = ({
  projectId,
  token,
  documents,
  scenes,
  contradictions,
  authFetch,
  onRefresh,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [subTab, setSubTab] = useState<
    'contradictions' | 'scenes' | 'characters' | 'timeline' | 'query'
  >('contradictions');
  const [episodeInput, setEpisodeInput] = useState(1);
  const [seasonInput, setSeasonInput] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [severityFilter, setSeverityFilter] = useState<'all' | 'critical' | 'high' | 'medium' | 'low'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'possible' | 'resolved'>('all');
  const [selectedEpisodeFilter, setSelectedEpisodeFilter] = useState<number | 'all'>('all');
  const [selectedIssueId, setSelectedIssueId] = useState<number | null>(contradictions[0]?.id ?? null);

  // RAG query assistant state
  const [ragQuestion, setRagQuestion] = useState('');
  const [querying, setQuerying] = useState(false);
  const [ragResult, setRagResult] = useState<{
    answer: string;
    citedScenes: Array<{
      episodeNumber: number;
      sceneNumber: string;
      heading: string;
      relevance: number;
      excerpt: string;
    }>;
  } | null>(null);

  const episodes = useMemo(
    () => Array.from(new Set(scenes.map((s) => s.episodeNumber))).sort((a, b) => a - b),
    [scenes],
  );

  const filteredIssues = useMemo(
    () =>
      contradictions.filter((c) => {
        if (severityFilter !== 'all' && c.severity !== severityFilter) return false;
        if (statusFilter !== 'all' && c.status !== statusFilter) return false;
        return true;
      }),
    [contradictions, severityFilter, statusFilter],
  );

  const selectedIssue =
    filteredIssues.find((i) => i.id === selectedIssueId) ?? filteredIssues[0] ?? null;

  const filteredScenes = useMemo(
    () =>
      scenes.filter(
        (s) => selectedEpisodeFilter === 'all' || s.episodeNumber === selectedEpisodeFilter,
      ),
    [scenes, selectedEpisodeFilter],
  );

  const characterDirectory = useMemo(() => {
    const map = new Map<string, { name: string; scenes: Array<{ episode: number; scene: string; heading: string }> }>();
    for (const sc of scenes) {
      for (const ch of sc.charactersJson ?? []) {
        const key = ch.trim();
        if (!key) continue;
        if (!map.has(key)) map.set(key, { name: key, scenes: [] });
        map.get(key)!.scenes.push({
          episode: sc.episodeNumber,
          scene: sc.sceneNumber,
          heading: sc.heading,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.scenes.length - a.scenes.length);
  }, [scenes]);

  const handleUploadScripts = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorMsg('');
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('episodeNumber', String(episodeInput));
      formData.append('seasonNumber', String(seasonInput));
      Array.from(files).forEach((f) => formData.append('files', f));

      const freshToken = await getAuthToken().catch(() => token);
      const res = await fetch(`/api/projects/${projectId}/scripts/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${freshToken}` },
        body: formData,
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Script upload failed');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Script upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleRunContradictionAnalysis = async () => {
    setErrorMsg('');
    setAnalyzing(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/scripts/analyze`, {
        method: 'POST',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Continuity analysis failed');
      await onRefresh();
      setSubTab('contradictions');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleIssueStatus = async (
    issueId: number,
    status: 'confirmed' | 'possible' | 'resolved' | 'dismissed',
  ) => {
    await authFetch(`/api/scripts/contradictions/${issueId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await onRefresh();
  };

  const handleDeleteDoc = async (docId: number) => {
    await authFetch(`/api/scripts/documents/${docId}`, { method: 'DELETE' });
    await onRefresh();
  };

  const handleAskRag = async (questionText?: string) => {
    const q = (questionText ?? ragQuestion).trim();
    if (!q) return;
    if (questionText) setRagQuestion(questionText);
    setErrorMsg('');
    setQuerying(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/scripts/query`, {
        method: 'POST',
        body: JSON.stringify({ question: q }),
      });
      const data = (await res.json()) as {
        answer?: string;
        citedScenes?: Array<{
          episodeNumber: number;
          sceneNumber: string;
          heading: string;
          relevance: number;
          excerpt: string;
        }>;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Query failed');
      setRagResult({
        answer: data.answer || '',
        citedScenes: data.citedScenes ?? [],
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setQuerying(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Script Upload Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9]">Script Continuity Intelligence</h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Workspace B · RAG semantic indexing, cross-episode contradiction detection, and evidence-backed continuity verification.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
            <span>S</span>
            <input
              type="number"
              min={1}
              value={seasonInput}
              onChange={(e) => setSeasonInput(Number(e.target.value) || 1)}
              className="w-12 px-2 py-1.5 rounded bg-[#11141B] border border-[#232836] text-[#E6EAF0] font-mono"
            />
            <span>Ep</span>
            <input
              type="number"
              min={1}
              value={episodeInput}
              onChange={(e) => setEpisodeInput(Number(e.target.value) || 1)}
              className="w-12 px-2 py-1.5 rounded bg-[#11141B] border border-[#232836] text-[#E6EAF0] font-mono"
            />
          </div>
          <button
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {uploading ? 'Indexing Script...' : 'Upload Script (TXT/PDF/DOCX/JSON)'}
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".txt,.pdf,.docx,.json"
            className="hidden"
            onChange={(e) => {
              void handleUploadScripts(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            onClick={handleRunContradictionAnalysis}
            disabled={analyzing || scenes.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {analyzing ? 'Analyzing Continuity...' : 'Run Continuity Audit'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Indexed Episodes Strip */}
      <div className="rounded-xl bg-[#11141B] border border-[#232836] p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold text-[#CBD5E1]">Indexed Script Documents ({documents.length})</h2>
          <span className="text-xs font-mono text-[#64748B] tabular-nums">
            {scenes.length} total scenes indexed
          </span>
        </div>
        {documents.length === 0 ? (
          <p className="text-xs text-[#64748B]">
            Upload script documents (.txt, .pdf, .docx, .json) or load the Sample Studio Kit from the Dashboard to explore multi-episode contradiction detection.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {documents.map((doc) => (
              <div
                key={doc.id}
                className="p-3 rounded-lg bg-[#0D1016] border border-[#1E2330] flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#F1F5F9] truncate">{doc.title}</p>
                  <p className="text-[11px] font-mono text-[#64748B] mt-0.5 tabular-nums">
                    S{doc.seasonNumber}E{doc.episodeNumber} · {doc.fileFormat.toUpperCase()} · {doc.sceneCount} scenes
                  </p>
                </div>
                <button
                  onClick={() => handleDeleteDoc(doc.id)}
                  className="p-1.5 rounded text-[#64748B] hover:text-red-400 cursor-pointer shrink-0"
                  title="Remove script"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#11141B] border border-[#232836] rounded-lg w-fit">
        {([
          ['contradictions', 'Contradiction Dashboard', AlertTriangle],
          ['scenes', 'Scene Explorer', BookOpen],
          ['characters', 'Characters', Users],
          ['timeline', 'Timeline Overview', Clock],
          ['query', 'RAG Query Assistant', Search],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            onClick={() => setSubTab(key)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              subTab === key
                ? 'bg-[#232836] text-amber-300'
                : 'text-[#94A3B8] hover:text-[#E6EAF0]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* SUB-TAB 1: Contradiction Dashboard */}
      {subTab === 'contradictions' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'critical', 'high', 'medium', 'low'] as const).map((sev) => (
                <button
                  key={sev}
                  onClick={() => setSeverityFilter(sev)}
                  className={`px-2.5 py-1 rounded text-xs capitalize cursor-pointer ${
                    severityFilter === sev
                      ? 'bg-[#232836] text-[#F1F5F9]'
                      : 'text-[#94A3B8] hover:text-[#E6EAF0]'
                  }`}
                >
                  {sev}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              {(['all', 'confirmed', 'possible', 'resolved'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded text-xs capitalize cursor-pointer ${
                    statusFilter === st
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'text-[#94A3B8] hover:text-[#E6EAF0]'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {filteredIssues.length === 0 ? (
            <div className="p-10 rounded-xl bg-[#11141B] border border-[#232836] text-center text-sm text-[#94A3B8]">
              {contradictions.length === 0
                ? 'Click "Run Continuity Audit" to scan your indexed episodes for character, knowledge, object, dialogue, and timeline contradictions.'
                : 'No issues match the active filters.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Issue List */}
              <div className="lg:col-span-5 space-y-2.5">
                {filteredIssues.map((issue) => {
                  const isSel = selectedIssue?.id === issue.id;
                  const sevColor =
                    issue.severity === 'critical'
                      ? 'text-red-400'
                      : issue.severity === 'high'
                        ? 'text-amber-400'
                        : 'text-[#94A3B8]';
                  return (
                    <div
                      key={issue.id}
                      onClick={() => setSelectedIssueId(issue.id)}
                      className={`p-4 rounded-xl bg-[#11141B] border cursor-pointer transition-colors ${
                        isSel ? 'border-amber-500/60' : 'border-[#232836] hover:border-[#343C50]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span className={`uppercase font-semibold ${sevColor}`}>
                          {issue.severity} · {issue.category}
                        </span>
                        <span className="text-[#64748B] capitalize">
                          {issue.status} · {Math.round(issue.confidence * 100)}%
                        </span>
                      </div>
                      <p className="text-sm font-medium text-[#F1F5F9] mt-1">{issue.title}</p>
                      <p className="text-xs text-[#64748B] mt-1">
                        {issue.episodeRef} · {issue.sceneRef}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Evidence & Correction Viewer */}
              <div className="lg:col-span-7 rounded-xl bg-[#11141B] border border-[#232836] p-6 space-y-5 h-fit">
                {selectedIssue && (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1E2330] pb-4">
                      <div>
                        <p className="text-xs font-mono text-amber-400 uppercase">
                          {selectedIssue.status === 'confirmed'
                            ? 'Confirmed Contradiction'
                            : selectedIssue.status === 'possible'
                              ? 'Possible Inconsistency (Review)'
                              : selectedIssue.status}
                          {' · '}
                          Confidence {Math.round(selectedIssue.confidence * 100)}%
                        </p>
                        <h3 className="text-lg font-semibold text-[#F1F5F9] mt-1">
                          {selectedIssue.title}
                        </h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                          {selectedIssue.episodeRef} · {selectedIssue.sceneRef}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleIssueStatus(selectedIssue.id, 'resolved')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Resolve
                        </button>
                        <button
                          onClick={() => handleIssueStatus(selectedIssue.id, 'dismissed')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#1A202C] hover:bg-[#232A3B] text-[#94A3B8] text-xs cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          Dismiss
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-[#CBD5E1]">Narrative Explanation</p>
                      <p className="text-sm text-[#E6EAF0] leading-relaxed">{selectedIssue.explanation}</p>
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-[#CBD5E1]">Contradictory Script Passages</p>
                      <div className="space-y-2">
                        {(selectedIssue.passagesJson ?? []).map((p, idx) => (
                          <div
                            key={idx}
                            className="p-3 rounded-lg bg-[#0D1016] border border-[#1E2330] text-xs"
                          >
                            <p className="font-mono text-amber-400 text-[11px]">
                              {p.episode} · {p.scene}
                            </p>
                            <p className="text-[#E6EAF0] mt-1 italic">"{p.quote}"</p>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-[#CBD5E1]">Supporting Evidence</p>
                      <p className="text-xs text-[#94A3B8] leading-relaxed">{selectedIssue.evidence}</p>
                    </div>

                    <div className="p-4 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-1">
                      <p className="text-xs font-semibold text-amber-300">Suggested Correction</p>
                      <p className="text-xs text-[#F1F5F9] leading-relaxed">{selectedIssue.suggestion}</p>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: Scene Explorer */}
      {subTab === 'scenes' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelectedEpisodeFilter('all')}
              className={`px-3 py-1 rounded text-xs cursor-pointer ${
                selectedEpisodeFilter === 'all' ? 'bg-[#232836] text-amber-300' : 'text-[#94A3B8]'
              }`}
            >
              All Episodes
            </button>
            {episodes.map((ep) => (
              <button
                key={ep}
                onClick={() => setSelectedEpisodeFilter(ep)}
                className={`px-3 py-1 rounded text-xs cursor-pointer ${
                  selectedEpisodeFilter === ep ? 'bg-[#232836] text-amber-300' : 'text-[#94A3B8]'
                }`}
              >
                Episode {ep}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredScenes.map((sc) => (
              <div key={sc.id} className="p-4 rounded-xl bg-[#11141B] border border-[#232836] space-y-2.5">
                <div className="flex items-center justify-between text-xs font-mono text-amber-400">
                  <span>Episode {sc.episodeNumber} · Scene {sc.sceneNumber}</span>
                  <span className="text-[#64748B]">{sc.timelineMarker || sc.timeOfDay}</span>
                </div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">{sc.heading}</h3>
                <p className="text-xs text-[#94A3B8]">{sc.summary}</p>
                <div className="text-[11px] text-[#64748B] pt-2 border-t border-[#1E2330] space-y-1">
                  <p>Characters: {(sc.charactersJson ?? []).join(', ') || 'None'}</p>
                  <p>Props & Objects: {(sc.propsJson ?? []).join(', ') || 'None'}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: Character Directory */}
      {subTab === 'characters' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {characterDirectory.map((ch) => (
            <div key={ch.name} className="p-4 rounded-xl bg-[#11141B] border border-[#232836] space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#F1F5F9]">{ch.name}</h3>
                <span className="text-xs font-mono text-amber-400 tabular-nums">
                  {ch.scenes.length} scenes
                </span>
              </div>
              <div className="space-y-1 text-xs text-[#94A3B8] max-h-36 overflow-y-auto">
                {ch.scenes.map((s, idx) => (
                  <p key={idx} className="truncate">
                    Ep {s.episode} Sc {s.scene} — {s.heading}
                  </p>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* SUB-TAB 4: Timeline Overview */}
      {subTab === 'timeline' && (
        <div className="rounded-xl bg-[#11141B] border border-[#232836] divide-y divide-[#1E2330]">
          {scenes.map((sc) => (
            <div key={sc.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-mono text-amber-400">
                  Ep {sc.episodeNumber} · Sc {sc.sceneNumber} · {sc.timelineMarker || sc.timeOfDay || 'Unspecified time'}
                </p>
                <p className="text-sm font-medium text-[#F1F5F9] mt-0.5">{sc.heading}</p>
                <p className="text-xs text-[#94A3B8] mt-0.5">{sc.summary}</p>
              </div>
              <span className="text-xs text-[#64748B] font-mono shrink-0">{sc.location}</span>
            </div>
          ))}
        </div>
      )}

      {/* SUB-TAB 5: RAG Query Assistant */}
      {subTab === 'query' && (
        <div className="rounded-xl bg-[#11141B] border border-[#232836] p-5 space-y-5">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Evidence-Based Continuity Query</h2>
            <p className="text-xs text-[#94A3B8]">
              Retrieves relevant scenes across episodes via semantic embeddings and answers strictly from script evidence.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {[
                'Does Claire know about the missing cipher before it happens?',
                'Does the silver pocket watch disappear between episodes?',
                'Are there any timeline or injury conflicts across episodes?',
              ].map((sampleQ) => (
                <button
                  key={sampleQ}
                  onClick={() => void handleAskRag(sampleQ)}
                  className="px-3 py-1.5 rounded-lg bg-[#0D1016] hover:bg-[#191E29] border border-[#232836] text-xs text-[#CBD5E1] cursor-pointer text-left"
                >
                  {sampleQ}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2.5">
            <input
              type="text"
              value={ragQuestion}
              onChange={(e) => setRagQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAskRag();
              }}
              placeholder="Ask a continuity question across all uploaded episodes..."
              className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-sm text-[#E6EAF0] focus:outline-none focus:border-amber-500"
            />
            <button
              onClick={() => void handleAskRag()}
              disabled={querying || !ragQuestion.trim()}
              className="px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              {querying ? 'Retrieving...' : 'Ask Continuity AI'}
            </button>
          </div>

          {ragResult && (
            <div className="space-y-4 pt-3 border-t border-[#1E2330]">
              <div className="p-4 rounded-lg bg-[#0D1016] border border-[#232836]">
                <p className="text-xs font-semibold text-amber-400 mb-1.5">Evidence-Grounded Answer</p>
                <p className="text-sm text-[#F1F5F9] leading-relaxed whitespace-pre-wrap">
                  {ragResult.answer}
                </p>
              </div>

              {ragResult.citedScenes.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-[#CBD5E1]">Retrieved Supporting Scenes</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {ragResult.citedScenes.map((sc, i) => (
                      <div key={i} className="p-3 rounded-lg bg-[#0D1016] border border-[#1E2330] text-xs">
                        <div className="flex items-center justify-between font-mono text-[11px] text-amber-400">
                          <span>
                            <FileText className="w-3 h-3 inline mr-1" />
                            Ep {sc.episodeNumber} · Sc {sc.sceneNumber}
                          </span>
                          <span>{sc.relevance}% match</span>
                        </div>
                        <p className="font-medium text-[#E6EAF0] mt-1">{sc.heading}</p>
                        <p className="text-[#94A3B8] mt-1 line-clamp-2">{sc.excerpt}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
