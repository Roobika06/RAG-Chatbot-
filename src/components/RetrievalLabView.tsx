import React, { useState } from 'react';
import { Loader2, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import type { DocumentChunk, IndexedDocument, RagSettings, RetrievedChunk } from '../types/rag';
import { DEFAULT_RAG_SETTINGS } from '../types/rag';
import { embedQueryText } from '../lib/api';
import { retrieveRelevantChunks } from '../lib/vectorSearch';

interface RetrievalLabViewProps {
  documents: IndexedDocument[];
  chunks: DocumentChunk[];
  settings: RagSettings;
  onChangeSettings: (next: RagSettings) => void;
  onInspectDocument: (docId: string) => void;
}

export const RetrievalLabView: React.FC<RetrievalLabViewProps> = ({
  documents,
  chunks,
  settings,
  onChangeSettings,
  onInspectDocument,
}) => {
  const [probeQuery, setProbeQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<RetrievedChunk[] | null>(null);

  const enabledDocIds = new Set(documents.filter((d) => d.enabled).map((d) => d.id));
  const activeChunkCount = chunks.filter((c) => enabledDocIds.has(c.documentId)).length;

  const handleProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = probeQuery.trim();
    if (!q || isSearching) return;
    if (activeChunkCount === 0) {
      setSearchError('Enable or upload at least one document to test retrieval.');
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    try {
      const queryEmbedding = await embedQueryText(q);
      const matches = retrieveRelevantChunks({
        query: q,
        queryEmbedding,
        chunks,
        enabledDocumentIds: enabledDocIds,
        topK: settings.topK,
        minScore: settings.minScore,
      });
      setResults(matches);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 lg:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50 tracking-tight">
              Retrieval Lab
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Test hybrid semantic vector search directly against your indexed chunks and tune retrieval parameters.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChangeSettings(DEFAULT_RAG_SETTINGS)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset defaults
          </button>
        </div>

        {/* Settings Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Retrieval & Grounding Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Retrieval &amp; Grounding
              </h2>
              <SlidersHorizontal className="w-4 h-4 text-slate-400" />
            </div>

            {/* Strict Grounding Toggle */}
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Strict document grounding
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                  Refuse to answer from outside knowledge when your uploaded documents do not contain supporting evidence.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.strictGrounding}
                onClick={() =>
                  onChangeSettings({ ...settings, strictGrounding: !settings.strictGrounding })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
                  settings.strictGrounding
                    ? 'bg-[#2563EB]'
                    : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transform transition-transform mt-0.5 ${
                    settings.strictGrounding ? 'translate-x-5.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* Top-K Slider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="topk-slider" className="font-medium text-slate-700 dark:text-slate-200">
                  Top-K retrieved chunks
                </label>
                <span className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                  {settings.topK} chunks
                </span>
              </div>
              <input
                id="topk-slider"
                type="range"
                min={1}
                max={10}
                step={1}
                value={settings.topK}
                onChange={(e) => onChangeSettings({ ...settings, topK: Number(e.target.value) })}
                className="w-full accent-[#2563EB] cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Maximum number of highest-scoring chunks passed into each answer prompt.
              </p>
            </div>

            {/* Similarity Threshold Slider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="minscore-slider" className="font-medium text-slate-700 dark:text-slate-200">
                  Minimum similarity threshold
                </label>
                <span className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                  {(settings.minScore * 100).toFixed(0)}%
                </span>
              </div>
              <input
                id="minscore-slider"
                type="range"
                min={0.1}
                max={0.75}
                step={0.05}
                value={settings.minScore}
                onChange={(e) =>
                  onChangeSettings({ ...settings, minScore: Number(e.target.value) })
                }
                className="w-full accent-[#2563EB] cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Chunks below this hybrid score (78% cosine vector + 22% lexical overlap) are filtered out.
              </p>
            </div>
          </div>

          {/* Chunking Settings */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Ingestion Chunking Defaults
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Applied to newly uploaded documents and pasted notes.
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="chunksize-slider" className="font-medium text-slate-700 dark:text-slate-200">
                  Target chunk size
                </label>
                <span className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                  {settings.chunkSize} chars
                </span>
              </div>
              <input
                id="chunksize-slider"
                type="range"
                min={300}
                max={1500}
                step={50}
                value={settings.chunkSize}
                onChange={(e) => {
                  const nextSize = Number(e.target.value);
                  onChangeSettings({
                    ...settings,
                    chunkSize: nextSize,
                    chunkOverlap: Math.min(settings.chunkOverlap, Math.floor(nextSize * 0.4)),
                  });
                }}
                className="w-full accent-[#2563EB] cursor-pointer"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="overlap-slider" className="font-medium text-slate-700 dark:text-slate-200">
                  Chunk overlap
                </label>
                <span className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                  {settings.chunkOverlap} chars
                </span>
              </div>
              <input
                id="overlap-slider"
                type="range"
                min={0}
                max={Math.min(350, Math.floor(settings.chunkSize * 0.4))}
                step={20}
                value={settings.chunkOverlap}
                onChange={(e) =>
                  onChangeSettings({ ...settings, chunkOverlap: Number(e.target.value) })
                }
                className="w-full accent-[#2563EB] cursor-pointer"
              />
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-4">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Active docs</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {enabledDocIds.size}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Searchable chunks</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {activeChunkCount}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Vector dims</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {chunks[0]?.embedding.length ?? 0}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Interactive Semantic Search Probe */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
              Live Vector Search Probe
            </h2>
            <form onSubmit={handleProbe} className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={probeQuery}
                  onChange={(e) => setProbeQuery(e.target.value)}
                  placeholder="Enter a phrase or question to inspect raw chunk similarity scores..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#2563EB] focus:bg-white dark:focus:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={isSearching || !probeQuery.trim()}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center gap-1.5"
              >
                {isSearching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Run Vector Search
              </button>
            </form>
            {searchError && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-2.5">{searchError}</p>
            )}
          </div>

          {results !== null && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {results.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No chunks scored above the {(settings.minScore * 100).toFixed(0)}% threshold. Try lowering the minimum similarity threshold or adjusting your query.
                </div>
              ) : (
                results.map((item) => (
                  <div key={item.chunk.id} className="p-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-[#2563EB] dark:text-[#60A5FA] tabular-nums">
                          #{item.citationIndex}
                        </span>
                        <button
                          type="button"
                          onClick={() => onInspectDocument(item.chunk.documentId)}
                          className="font-semibold text-slate-900 dark:text-slate-100 hover:underline cursor-pointer"
                        >
                          {item.chunk.documentName}
                        </button>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="text-slate-500 dark:text-slate-400">{item.chunk.section}</span>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          Page {item.chunk.pageNumber}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          Vec {(item.vectorScore * 100).toFixed(1)}%
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          Lex {(item.lexicalScore * 100).toFixed(0)}%
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Total {(item.score * 100).toFixed(1)}%
                        </span>
                      </div>
                    </div>

                    <p className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                      {item.chunk.text}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
