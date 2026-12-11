import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, Layers, X } from 'lucide-react';
import type { DocumentChunk, IndexedDocument, RetrievedChunk } from '../types/rag';
import { formatBytes } from '../lib/vectorSearch';

interface EvidenceInspectorProps {
  mode: 'sources' | 'document';
  sources: RetrievedChunk[];
  activeCitation: number | null;
  onSelectCitation: (citationIndex: number) => void;
  inspectedDocument: IndexedDocument | null;
  inspectedDocChunks: DocumentChunk[];
  onInspectDocumentById: (docId: string) => void;
  onSwitchToSources: () => void;
  onClose: () => void;
}

function HighlightedExcerpt({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) {
    return <span className="whitespace-pre-wrap">{text}</span>;
  }

  const escaped = terms
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  if (!escaped.length) {
    return <span className="whitespace-pre-wrap">{text}</span>;
  }

  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);

  return (
    <span className="whitespace-pre-wrap">
      {parts.map((part, idx) => {
        const isMatch = escaped.some((t) => new RegExp(`^${t}$`, 'i').test(part));
        return isMatch ? (
          <mark
            key={idx}
            className="bg-[#2563EB]/15 text-[#1E3A8A] dark:bg-[#3B82F6]/25 dark:text-[#DBEAFE] rounded-xs px-0.5"
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        );
      })}
    </span>
  );
}

export const EvidenceInspector: React.FC<EvidenceInspectorProps> = ({
  mode,
  sources,
  activeCitation,
  onSelectCitation,
  inspectedDocument,
  inspectedDocChunks,
  onInspectDocumentById,
  onSwitchToSources,
  onClose,
}) => {
  const [docTab, setDocTab] = useState<'chunks' | 'fulltext' | 'pdf'>('chunks');
  const citationRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (mode === 'sources' && activeCitation != null) {
      const el = citationRefs.current[activeCitation];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }, [mode, activeCitation]);

  const safePreviewUrl =
    inspectedDocument?.previewUrl && inspectedDocument.previewUrl.startsWith('/assets/')
      ? inspectedDocument.previewUrl
      : undefined;

  useEffect(() => {
    if (inspectedDocument && !safePreviewUrl && docTab === 'pdf') {
      setDocTab('chunks');
    }
  }, [inspectedDocument, safePreviewUrl, docTab]);

  return (
    <aside className="w-full lg:w-[360px] xl:w-[390px] shrink-0 h-full flex flex-col bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800">
      {/* Header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          {sources.length > 0 && inspectedDocument ? (
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
              <button
                type="button"
                onClick={onSwitchToSources}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'sources'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Sources ({sources.length})
              </button>
              <button
                type="button"
                onClick={() => inspectedDocument && onInspectDocumentById(inspectedDocument.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'document'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Document
              </button>
            </div>
          ) : (
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {mode === 'sources' ? 'Retrieved Evidence' : 'Document Inspector'}
            </h2>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="p-1.5 rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {mode === 'sources' ? (
          sources.length === 0 ? (
            <div className="p-6 text-center mt-10">
              <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center justify-center mx-auto mb-3">
                <BookOpen className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No citations selected yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed max-w-[240px] mx-auto">
                Ask a question about your documents. Retrieved chunks and relevance scores will appear here for verification.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
              {sources.map((item) => {
                const isActive = activeCitation === item.citationIndex;
                return (
                  <div
                    key={item.chunk.id}
                    ref={(el) => {
                      citationRefs.current[item.citationIndex] = el;
                    }}
                    onClick={() => onSelectCitation(item.citationIndex)}
                    className={`p-4 transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#2563EB]/[0.05] dark:bg-[#3B82F6]/[0.09]'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-mono font-semibold tabular-nums ${
                              isActive
                                ? 'text-[#2563EB] dark:text-[#60A5FA]'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            [{item.citationIndex}]
                          </span>
                          <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {item.chunk.documentName}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className="truncate">{item.chunk.section}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums shrink-0">Page {item.chunk.pageNumber}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums shrink-0">Chunk {item.chunk.chunkIndex + 1}</span>
                        </div>
                      </div>

                      <span className="text-xs font-mono font-medium text-slate-700 dark:text-slate-300 tabular-nums shrink-0">
                        {(item.score * 100).toFixed(0)}%
                      </span>
                    </div>

                    <p className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-300 mt-2.5">
                      <HighlightedExcerpt text={item.chunk.text} terms={item.matchedTerms} />
                    </p>

                    <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <div className="flex items-center gap-2 font-mono tabular-nums">
                        <span>Vector {(item.vectorScore * 100).toFixed(0)}%</span>
                        <span aria-hidden="true">·</span>
                        <span>Lexical {(item.lexicalScore * 100).toFixed(0)}%</span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectDocumentById(item.chunk.documentId);
                        }}
                        className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-[#60A5FA] dark:hover:text-[#93C5FD] transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Open doc
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : inspectedDocument ? (
          <div className="flex flex-col h-full">
            {/* Document Meta Summary */}
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words leading-snug">
                  {inspectedDocument.name}
                </h3>
                {safePreviewUrl && (
                  <a
                    href={safePreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1 text-slate-500 hover:text-[#2563EB] dark:text-slate-400 dark:hover:text-[#60A5FA] shrink-0"
                    title="Open original PDF"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>{inspectedDocument.format}</span>
                <span aria-hidden="true">·</span>
                <span>{inspectedDocument.chunkCount} chunks</span>
                <span aria-hidden="true">·</span>
                <span>{inspectedDocument.wordCount.toLocaleString()} words</span>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(inspectedDocument.sizeBytes)}</span>
              </div>

              {inspectedDocument.summary && (
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {inspectedDocument.summary}
                </p>
              )}

              {/* Inspector sub-tabs */}
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800/80 rounded-lg pt-0.5">
                <button
                  type="button"
                  onClick={() => setDocTab('chunks')}
                  className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    docTab === 'chunks'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Chunks ({inspectedDocChunks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDocTab('fulltext')}
                  className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    docTab === 'fulltext'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Extracted Text
                </button>
                {safePreviewUrl && (
                  <button
                    type="button"
                    onClick={() => setDocTab('pdf')}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      docTab === 'pdf'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    Original PDF
                  </button>
                )}
              </div>
            </div>

            {/* Sub-tab content */}
            <div className="flex-1 overflow-y-auto">
              {docTab === 'chunks' && (
                <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
                  {inspectedDocChunks.map((chunk) => (
                    <div key={chunk.id} className="p-4">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-2">
                        <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                          {chunk.section}
                        </span>
                        <span className="font-mono tabular-nums shrink-0">
                          #{chunk.chunkIndex + 1} · p.{chunk.pageNumber}
                        </span>
                      </div>
                      <p className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                        {chunk.text}
                      </p>
                      <div className="mt-2 text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                        {chunk.charCount} chars · {chunk.embedding.length}-dim vector
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {docTab === 'fulltext' && (
                <div className="p-4">
                  <pre className="text-[13px] font-sans leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">
                    {inspectedDocument.fullText}
                  </pre>
                </div>
              )}

              {docTab === 'pdf' && safePreviewUrl && (
                <div className="h-full min-h-[480px] flex flex-col">
                  <iframe
                    src={safePreviewUrl}
                    title={inspectedDocument.name}
                    className="w-full flex-1 border-0 bg-slate-100 dark:bg-slate-950"
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-6 text-center mt-10">
            <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center justify-center mx-auto mb-3">
              <Layers className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Select a document
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
              Choose any document from the sidebar or library to inspect its semantic chunks and full text.
            </p>
          </div>
        )}
      </div>
    </aside>
  );
};
