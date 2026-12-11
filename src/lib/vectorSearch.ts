import type { DocumentChunk, RetrievedChunk } from '../types/rag';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has',
  'had', 'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could', 'may',
  'might', 'must', 'what', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how',
  'this', 'that', 'these', 'those', 'it', 'its', 'they', 'them', 'their', 'we', 'our',
  'you', 'your', 'i', 'me', 'my', 'about', 'into', 'over', 'after', 'before', 'between',
  'tell', 'give', 'list', 'show', 'explain', 'describe', 'please', 'find', 'does',
]);

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

export function extractQueryTerms(query: string): string[] {
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9.+_-]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  return Array.from(new Set(tokens));
}

function computeLexicalMatch(
  queryTerms: string[],
  chunkText: string,
  section: string
): { score: number; matchedTerms: string[] } {
  if (queryTerms.length === 0) return { score: 0, matchedTerms: [] };
  const haystack = `${section}\n${chunkText}`.toLowerCase();
  const matchedTerms: string[] = [];
  let weightedHits = 0;

  for (const term of queryTerms) {
    if (haystack.includes(term)) {
      matchedTerms.push(term);
      // Slight boost for exact section header match or multi-character technical terms
      const inSection = section.toLowerCase().includes(term);
      weightedHits += inSection ? 1.25 : 1.0;
    }
  }

  const coverage = Math.min(1, weightedHits / queryTerms.length);
  return { score: coverage, matchedTerms };
}

export function retrieveRelevantChunks(params: {
  query: string;
  queryEmbedding: number[];
  chunks: DocumentChunk[];
  enabledDocumentIds: Set<string>;
  topK: number;
  minScore: number;
}): RetrievedChunk[] {
  const { query, queryEmbedding, chunks, enabledDocumentIds, topK, minScore } = params;
  const queryTerms = extractQueryTerms(query);

  const scored: Omit<RetrievedChunk, 'citationIndex'>[] = [];

  for (const chunk of chunks) {
    if (!enabledDocumentIds.has(chunk.documentId)) continue;
    const vectorScore = cosineSimilarity(queryEmbedding, chunk.embedding);
    const { score: lexicalScore, matchedTerms } = computeLexicalMatch(
      queryTerms,
      chunk.text,
      chunk.section
    );

    // Hybrid blend: semantic cosine similarity + lexical exact-term boost
    const hybridScore = Math.min(1, vectorScore * 0.78 + lexicalScore * 0.22);

    if (hybridScore >= minScore) {
      scored.push({
        chunk,
        score: hybridScore,
        vectorScore,
        lexicalScore,
        matchedTerms,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, topK).map((item, idx) => ({
    ...item,
    citationIndex: idx + 1,
  }));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
