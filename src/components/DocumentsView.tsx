import React, { useMemo, useRef, useState } from 'react';
import { Eye, FilePlus2, FileText, Loader2, Search, Trash2, Upload } from 'lucide-react';
import type { IndexedDocument } from '../types/rag';
import { formatBytes } from '../lib/vectorSearch';

interface DocumentsViewProps {
  documents: IndexedDocument[];
  isUploading: boolean;
  uploadingLabel: string | null;
  onUploadFiles: (files: FileList | File[]) => void;
  onOpenPasteModal: () => void;
  onToggleDocument: (docId: string) => void;
  onInspectDocument: (docId: string) => void;
  onDeleteDocument: (docId: string) => void;
  onLoadStarter: () => void;
  hasStarterDoc: boolean;
}

export const DocumentsView: React.FC<DocumentsViewProps> = ({
  documents,
  isUploading,
  uploadingLabel,
  onUploadFiles,
  onOpenPasteModal,
  onToggleDocument,
  onInspectDocument,
  onDeleteDocument,
  onLoadStarter,
  hasStarterDoc,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | 'pdf' | 'text'>('all');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (formatFilter === 'pdf' && doc.format !== 'PDF') return false;
      if (formatFilter === 'text' && doc.format === 'PDF') return false;
      if (!q) return true;
      return (
        doc.name.toLowerCase().includes(q) ||
        (doc.summary ?? '').toLowerCase().includes(q) ||
        doc.format.toLowerCase().includes(q)
      );
    });
  }, [documents, searchQuery, formatFilter]);

  const totalChunks = documents.reduce((acc, d) => acc + d.chunkCount, 0);
  const totalWords = documents.reduce((acc, d) => acc + d.wordCount, 0);
  const enabledCount = documents.filter((d) => d.enabled).length;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 lg:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header summary */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50 tracking-tight">
              Document Library
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Upload PDFs, Markdown, CSV, JSON, or plain text. Every document is chunked and embedded locally in your browser index.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
            <span>{enabledCount}/{documents.length} active</span>
            <span aria-hidden="true">·</span>
            <span>{totalChunks} chunks</span>
            <span aria-hidden="true">·</span>
            <span>{totalWords.toLocaleString()} words</span>
          </div>
        </div>

        {/* Upload Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-xl border border-dashed p-6 transition-colors ${
            isDragging
              ? 'border-[#2563EB] bg-[#2563EB]/[0.05] dark:bg-[#3B82F6]/10'
              : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.txt,.md,.markdown,.csv,.json"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />

          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
                {isUploading ? (
                  <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
                ) : (
                  <Upload className="w-5 h-5" />
                )}
              </div>
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {isUploading
                    ? uploadingLabel || 'Extracting text and generating vector embeddings...'
                    : 'Drop files here to index into your knowledge base'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Supports PDF, TXT, Markdown, CSV, and JSON up to 10 MB per file.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isUploading}
                onClick={onOpenPasteModal}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                Paste Text
              </button>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Choose Files
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter documents by title or summary..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <div className="flex items-center gap-3">
            {!hasStarterDoc && (
              <button
                type="button"
                disabled={isUploading}
                onClick={onLoadStarter}
                className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-[#60A5FA] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                Load attached resume
              </button>
            )}
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
              {(['all', 'pdf', 'text'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFormatFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    formatFilter === tab
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab === 'all' ? 'All' : tab === 'pdf' ? 'PDF' : 'Text & Notes'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* High-Density Table */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
          {filteredDocs.length === 0 ? (
            <div className="py-14 px-6 text-center">
              <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center mx-auto mb-3">
                <FileText className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                {documents.length === 0 ? 'No documents indexed yet' : 'No matching documents'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                {documents.length === 0
                  ? 'Upload a PDF, Markdown, or text file above—or paste notes—to start asking grounded questions.'
                  : 'Try clearing your search filter to see all indexed documents.'}
              </p>
              {documents.length === 0 && !hasStarterDoc && (
                <button
                  type="button"
                  onClick={onLoadStarter}
                  className="mt-4 px-4 py-2 text-xs font-medium rounded-lg bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors cursor-pointer"
                >
                  Index Attached Resume
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pl-4 pr-2 w-10">Use</th>
                    <th className="py-2.5 px-3">Document</th>
                    <th className="py-2.5 px-3 w-20">Format</th>
                    <th className="py-2.5 px-3 text-right w-24">Chunks</th>
                    <th className="py-2.5 px-3 text-right w-24">Words</th>
                    <th className="py-2.5 px-3 text-right w-24">Size</th>
                    <th className="py-2.5 pl-3 pr-4 text-right w-28">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                  {filteredDocs.map((doc) => (
                    <tr
                      key={doc.id}
                      onClick={() => onInspectDocument(doc.id)}
                      className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                    >
                      <td
                        className="py-3 pl-4 pr-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={doc.enabled}
                          onChange={() => onToggleDocument(doc.id)}
                          aria-label={`Include ${doc.name} in search scope`}
                          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 accent-[#2563EB] cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-3 min-w-[220px]">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-md">
                          {doc.name}
                        </div>
                        {doc.summary && (
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-md mt-0.5">
                            {doc.summary}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-xs font-mono text-slate-600 dark:text-slate-400">
                        {doc.format}
                      </td>
                      <td className="py-3 px-3 text-right text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {doc.chunkCount}
                      </td>
                      <td className="py-3 px-3 text-right text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {doc.wordCount.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {formatBytes(doc.sizeBytes)}
                      </td>
                      <td
                        className="py-3 pl-3 pr-4 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onInspectDocument(doc.id)}
                            aria-label={`Inspect ${doc.name}`}
                            className="p-1.5 rounded-md text-slate-500 hover:text-[#2563EB] hover:bg-slate-100 dark:text-slate-400 dark:hover:text-[#60A5FA] dark:hover:bg-slate-800 transition-colors cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteDocument(doc.id)}
                            aria-label={`Delete ${doc.name}`}
                            className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
