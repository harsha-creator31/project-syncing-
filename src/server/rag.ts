import type { MediaAsset, ScriptScene } from '../types/studio.ts';
import { cosineSimilarity } from './scriptParser.ts';

export interface RagResultItem {
  id: string;
  sourceType: 'script_scene' | 'media_asset';
  sourceId: number;
  title: string;
  subtitle: string;
  excerpt: string;
  score: number;
  vectorScore: number;
  bm25Score: number;
  entityScore: number;
  metadata: Record<string, unknown>;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was',
  'were', 'been', 'will', 'would', 'could', 'should', 'into', 'about', 'then',
  'than', 'them', 'they', 'their', 'what', 'when', 'where', 'which', 'who',
  'how', 'why', 'all', 'any', 'but', 'not', 'you', 'your', 'our', 'can', 'use',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function computeBm25LikeScore(
  queryTerms: string[],
  docText: string,
  avgDocLen: number,
  docFreq: Map<string, number>,
  totalDocs: number,
): number {
  if (queryTerms.length === 0 || !docText) return 0;
  const tokens = tokenize(docText);
  if (tokens.length === 0) return 0;
  const tfMap = new Map<string, number>();
  for (const t of tokens) {
    tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
  }
  const k1 = 1.5;
  const b = 0.75;
  const dl = tokens.length;
  let score = 0;
  for (const q of queryTerms) {
    const tf = tfMap.get(q) ?? 0;
    if (tf === 0) continue;
    const df = docFreq.get(q) ?? 1;
    const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
    const num = tf * (k1 + 1);
    const den = tf + k1 * (1 - b + b * (dl / Math.max(1, avgDocLen)));
    score += idf * (num / den);
  }
  return score;
}

/**
 * Advanced Hybrid RAG retriever combining:
 * 1. Dense vector cosine similarity (gemini-embedding-2 vectors stored in PostgreSQL)
 * 2. Sparse BM25 lexical ranking
 * 3. Exact entity boosts (characters, props, camera labels, locations, episode refs)
 * Merged via Reciprocal Rank Fusion (RRF) for fast, high-precision context retrieval.
 */
export function retrieveHybridRagContext(params: {
  query: string;
  queryEmbedding: number[];
  scenes: Array<ScriptScene & { embeddingJson?: number[] }>;
  assets: MediaAsset[];
  topK?: number;
}): {
  results: RagResultItem[];
  promptContext: string;
  stats: { scenesSearched: number; mediaSearched: number; hybridMode: 'vector+bm25+rrf' | 'bm25+entity' };
} {
  const topK = params.topK ?? 10;
  const queryTerms = Array.from(new Set(tokenize(params.query)));
  const lowerQuery = params.query.toLowerCase();

  interface Candidate {
    id: string;
    sourceType: 'script_scene' | 'media_asset';
    sourceId: number;
    title: string;
    subtitle: string;
    excerpt: string;
    fullText: string;
    entities: string[];
    embedding: number[];
    metadata: Record<string, unknown>;
    vectorScore: number;
    bm25Score: number;
    entityScore: number;
  }

  const candidates: Candidate[] = [];

  for (const sc of params.scenes) {
    const chars = sc.charactersJson ?? [];
    const props = sc.propsJson ?? [];
    const fullText = [
      `Episode ${sc.episodeNumber} Scene ${sc.sceneNumber}`,
      sc.heading,
      sc.location,
      sc.timeOfDay,
      sc.timelineMarker,
      chars.join(' '),
      props.join(' '),
      sc.summary,
      sc.dialogueText,
      sc.rawContent,
    ]
      .filter(Boolean)
      .join(' ');
    candidates.push({
      id: `scene_${sc.id}`,
      sourceType: 'script_scene',
      sourceId: sc.id,
      title: `Ep ${sc.episodeNumber} · Sc ${sc.sceneNumber} — ${sc.heading}`,
      subtitle: `${sc.location || 'Scene'} · ${sc.timelineMarker || sc.timeOfDay || 'Timeline'}`,
      excerpt: (sc.summary || sc.dialogueText || sc.rawContent).slice(0, 260),
      fullText,
      entities: [...chars, ...props, sc.location || '', `ep ${sc.episodeNumber}`, `episode ${sc.episodeNumber}`]
        .map((e) => e.toLowerCase().trim())
        .filter((e) => e.length > 2),
      embedding: sc.embeddingJson ?? [],
      metadata: {
        episodeNumber: sc.episodeNumber,
        sceneNumber: sc.sceneNumber,
        heading: sc.heading,
        location: sc.location,
        characters: chars,
        props,
      },
      vectorScore: 0,
      bm25Score: 0,
      entityScore: 0,
    });
  }

  for (const asset of params.assets) {
    const transcriptText = (asset.transcriptJson ?? [])
      .map((seg) => `${seg.speaker}: ${seg.text}`)
      .join(' ');
    const sceneTags = (asset.aiAnalysisJson?.scenes ?? [])
      .map((s) => `${s.startSec}-${s.endSec}s ${s.description}`)
      .join(' ');
    const tags = asset.aiAnalysisJson?.visualTags ?? [];
    const fullText = [
      asset.originalName,
      asset.cameraLabel,
      asset.folder,
      asset.mediaType,
      asset.aiAnalysisJson?.summary ?? '',
      tags.join(' '),
      sceneTags,
      transcriptText,
    ]
      .filter(Boolean)
      .join(' ');

    candidates.push({
      id: `media_${asset.id}`,
      sourceType: 'media_asset',
      sourceId: asset.id,
      title: asset.cameraLabel ? `${asset.cameraLabel} · ${asset.originalName}` : asset.originalName,
      subtitle: `${asset.mediaType.toUpperCase()} · ${asset.durationSec.toFixed(1)}s · ${asset.width ? `${asset.width}x${asset.height}` : 'Audio'}`,
      excerpt: (asset.aiAnalysisJson?.summary || transcriptText || `${asset.mediaType} clip`).slice(0, 260),
      fullText,
      entities: [
        asset.cameraLabel,
        asset.originalName,
        asset.folder,
        ...tags,
      ]
        .map((e) => (e || '').toLowerCase().trim())
        .filter((e) => e.length > 2),
      embedding: [],
      metadata: {
        mediaType: asset.mediaType,
        durationSec: asset.durationSec,
        hasAudio: asset.hasAudio,
        cameraLabel: asset.cameraLabel,
        silencesCount: asset.aiAnalysisJson?.silenceSections?.length ?? 0,
        transcriptCount: asset.transcriptJson?.length ?? 0,
      },
      vectorScore: 0,
      bm25Score: 0,
      entityScore: 0,
    });
  }

  if (candidates.length === 0) {
    return {
      results: [],
      promptContext: '',
      stats: { scenesSearched: 0, mediaSearched: 0, hybridMode: 'bm25+entity' },
    };
  }

  // Document frequency & average length for BM25
  const docFreq = new Map<string, number>();
  let totalTokens = 0;
  for (const c of candidates) {
    const tokens = tokenize(c.fullText);
    totalTokens += tokens.length;
    const unique = new Set(tokens);
    for (const q of queryTerms) {
      if (unique.has(q)) {
        docFreq.set(q, (docFreq.get(q) ?? 0) + 1);
      }
    }
  }
  const avgDocLen = totalTokens / Math.max(1, candidates.length);

  let usedVector = false;
  for (const c of candidates) {
    if (params.queryEmbedding.length > 0 && c.embedding.length > 0) {
      c.vectorScore = Math.max(0, cosineSimilarity(params.queryEmbedding, c.embedding));
      usedVector = true;
    }
    c.bm25Score = computeBm25LikeScore(queryTerms, c.fullText, avgDocLen, docFreq, candidates.length);
    let entHits = 0;
    for (const ent of c.entities) {
      if (lowerQuery.includes(ent)) entHits += 1;
    }
    c.entityScore = Math.min(1, entHits * 0.35);
  }

  // Reciprocal Rank Fusion (RRF) across Vector, BM25, and Entity rankings
  const rrfK = 60;
  const rrfScores = new Map<string, number>();
  const addRanks = (sorted: Candidate[], weight: number) => {
    sorted.forEach((item, rank) => {
      const prev = rrfScores.get(item.id) ?? 0;
      rrfScores.set(item.id, prev + weight / (rrfK + rank + 1));
    });
  };

  if (usedVector) {
    addRanks([...candidates].sort((a, b) => b.vectorScore - a.vectorScore), 1.4);
  }
  addRanks([...candidates].sort((a, b) => b.bm25Score - a.bm25Score), 1.2);
  addRanks([...candidates].sort((a, b) => b.entityScore - a.entityScore), 0.7);

  const maxPossible = (usedVector ? 1.4 : 0) / (rrfK + 1) + 1.2 / (rrfK + 1) + 0.7 / (rrfK + 1);

  const ranked: RagResultItem[] = candidates
    .map((c) => {
      const rawRrf = rrfScores.get(c.id) ?? 0;
      const normalized = Math.min(0.99, Math.max(0.05, rawRrf / Math.max(0.0001, maxPossible)));
      return {
        id: c.id,
        sourceType: c.sourceType,
        sourceId: c.sourceId,
        title: c.title,
        subtitle: c.subtitle,
        excerpt: c.excerpt,
        score: normalized,
        vectorScore: Number(c.vectorScore.toFixed(3)),
        bm25Score: Number(c.bm25Score.toFixed(3)),
        entityScore: Number(c.entityScore.toFixed(3)),
        metadata: c.metadata,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  const promptContext = ranked
    .map((item, idx) => `[#${idx + 1} ${item.sourceType.toUpperCase()} | ${Math.round(item.score * 100)}% match] ${item.title} (${item.subtitle})\n${item.excerpt}`)
    .join('\n\n');

  return {
    results: ranked,
    promptContext,
    stats: {
      scenesSearched: params.scenes.length,
      mediaSearched: params.assets.length,
      hybridMode: usedVector ? 'vector+bm25+rrf' : 'bm25+entity',
    },
  };
}

/**
 * Concurrency pool helper to process multiple uploaded clips/scripts in parallel
 * without exhausting FFmpeg CPU or API rate limits.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}
