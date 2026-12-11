/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  FilePlus2,
  FileText,
  Loader2,
  Menu,
  MessageSquare,
  Moon,
  PanelRight,
  Plus,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ChatSession,
  DocumentChunk,
  IndexedDocument,
  RagSettings,
  RetrievedChunk,
} from './types/rag';
import {
  deleteDocumentAndChunks,
  deleteSessionRecord,
  isStarterDismissed,
  loadAllChunks,
  loadAllDocuments,
  loadAllSessions,
  loadSettings,
  loadTheme,
  saveDocumentWithChunks,
  saveSession,
  saveSettings,
  saveTheme,
  setStarterDismissed,
  updateDocumentRecord,
} from './lib/storage';
import {
  embedQueryText,
  fetchStarterDocument,
  ingestPastedText,
  streamChatAnswer,
  uploadDocumentFile,
} from './lib/api';
import { retrieveRelevantChunks } from './lib/vectorSearch';
import { MarkdownRenderer } from './components/MarkdownRenderer';
import { EvidenceInspector } from './components/EvidenceInspector';
import { DocumentsView } from './components/DocumentsView';
import { RetrievalLabView } from './components/RetrievalLabView';
import { PasteNoteModal } from './components/PasteNoteModal';

type WorkspaceView = 'chat' | 'documents' | 'lab';

function createEmptySession(): ChatSession {
  const now = Date.now();
  return {
    id: `chat_${now}_${Math.random().toString(36).slice(2, 7)}`,
    title: 'New conversation',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [activeView, setActiveView] = useState<WorkspaceView>('chat');

  // Knowledge base state
  const [documents, setDocuments] = useState<IndexedDocument[]>([]);
  const [chunks, setChunks] = useState<DocumentChunk[]>([]);
  const [settings, setSettings] = useState<RagSettings>(() => loadSettings());

  // Chat state
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [inputValue, setInputValue] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [retrievalPhase, setRetrievalPhase] = useState<'idle' | 'embedding' | 'generating'>('idle');

  // Loading & UI state
  const [isInitializing, setIsInitializing] = useState(true);
  const [initStatus, setInitStatus] = useState('Loading your knowledge base...');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  // Evidence Inspector state
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorMode, setInspectorMode] = useState<'sources' | 'document'>('sources');
  const [inspectedSources, setInspectedSources] = useState<RetrievedChunk[]>([]);
  const [activeCitation, setActiveCitation] = useState<number | null>(null);
  const [inspectedDocId, setInspectedDocId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Apply light/dark theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveTheme(theme);
  }, [theme]);

  // Persist RAG settings
  const handleSettingsChange = useCallback((next: RagSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  // Load documents, chunks, and sessions from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const [storedDocs, storedChunks, storedSessions] = await Promise.all([
          loadAllDocuments(),
          loadAllChunks(),
          loadAllSessions(),
        ]);

        if (cancelled) return;

        let initialDocs = storedDocs;
        let initialChunks = storedChunks;

        // Automatically index the user's pre-attached PDF resume on first launch
        if (initialDocs.length === 0 && !isStarterDismissed()) {
          setInitStatus('Indexing your attached PDF (Roobika_M_Resume.pdf)...');
          try {
            const starter = await fetchStarterDocument();
            if (!cancelled) {
              await saveDocumentWithChunks(starter.document, starter.chunks);
              initialDocs = [starter.document];
              initialChunks = starter.chunks;
            }
          } catch (err) {
            if (!cancelled) {
              setBannerError(
                err instanceof Error
                  ? err.message
                  : 'Could not index starter document. You can still upload files manually.'
              );
            }
          }
        }

        if (cancelled) return;

        setDocuments(initialDocs);
        setChunks(initialChunks);

        if (initialDocs.length > 0) {
          setInspectedDocId(initialDocs[0].id);
          setInspectorMode('document');
        }

        if (storedSessions.length > 0) {
          setSessions(storedSessions);
          setActiveSessionId(storedSessions[0].id);
          // Populate inspector with the latest assistant message's sources if present
          const lastWithSources = [...storedSessions[0].messages]
            .reverse()
            .find((m) => m.role === 'assistant' && m.sources && m.sources.length > 0);
          if (lastWithSources?.sources) {
            setInspectedSources(lastWithSources.sources);
            setInspectorMode('sources');
          }
        } else {
          const fresh = createEmptySession();
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
        }
      } catch (err) {
        if (!cancelled) {
          setBannerError(
            err instanceof Error ? err.message : 'Failed to load local workspace storage.'
          );
          const fresh = createEmptySession();
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
        }
      } finally {
        if (!cancelled) {
          setIsInitializing(false);
        }
      }
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId]
  );

  const enabledDocuments = useMemo(
    () => documents.filter((d) => d.enabled),
    [documents]
  );

  const enabledDocIds = useMemo(
    () => new Set(enabledDocuments.map((d) => d.id)),
    [enabledDocuments]
  );

  const inspectedDocument = useMemo(
    () => documents.find((d) => d.id === inspectedDocId) ?? documents[0] ?? null,
    [documents, inspectedDocId]
  );

  const inspectedDocChunks = useMemo(() => {
    if (!inspectedDocument) return [];
    return chunks
      .filter((c) => c.documentId === inspectedDocument.id)
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
  }, [chunks, inspectedDocument]);

  const hasStarterDoc = useMemo(
    () => documents.some((d) => d.isStarter || d.name === 'Roobika_M_Resume.pdf'),
    [documents]
  );

  // Build up to 4 starter questions from active documents
  const suggestedQuestions = useMemo(() => {
    const collected: string[] = [];
    for (const doc of enabledDocuments) {
      if (doc.suggestedQuestions) {
        for (const q of doc.suggestedQuestions) {
          if (!collected.includes(q)) collected.push(q);
          if (collected.length >= 4) return collected;
        }
      }
    }
    if (collected.length === 0 && enabledDocuments.length > 0) {
      return [
        `Summarize the key highlights in ${enabledDocuments[0].name}.`,
        'What specific skills, metrics, or facts are documented?',
      ];
    }
    return collected;
  }, [enabledDocuments]);

  // Auto-scroll chat when new messages arrive
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages.length, isGenerating]);

  // Upload one or more files
  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (!files.length) return;

      setIsUploading(true);
      setBannerError(null);

      try {
        for (let idx = 0; idx < files.length; idx++) {
          const file = files[idx];
          setUploadingLabel(
            files.length > 1
              ? `Indexing ${file.name} (${idx + 1}/${files.length})...`
              : `Extracting and embedding ${file.name}...`
          );

          const result = await uploadDocumentFile(
            file,
            settings.chunkSize,
            settings.chunkOverlap
          );

          await saveDocumentWithChunks(result.document, result.chunks);

          setDocuments((prev) => [result.document, ...prev]);
          setChunks((prev) => [...prev, ...result.chunks]);
          setInspectedDocId(result.document.id);
          setInspectorMode('document');
          setInspectorOpen(true);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Document indexing failed.');
      } finally {
        setIsUploading(false);
        setUploadingLabel(null);
      }
    },
    [settings.chunkSize, settings.chunkOverlap]
  );

  const handleIngestPastedText = useCallback(
    async (title: string, text: string) => {
      setIsUploading(true);
      setUploadingLabel(`Indexing "${title}"...`);
      setBannerError(null);
      try {
        const result = await ingestPastedText({
          title,
          text,
          chunkSize: settings.chunkSize,
          chunkOverlap: settings.chunkOverlap,
        });
        await saveDocumentWithChunks(result.document, result.chunks);
        setDocuments((prev) => [result.document, ...prev]);
        setChunks((prev) => [...prev, ...result.chunks]);
        setInspectedDocId(result.document.id);
        setInspectorMode('document');
        setInspectorOpen(true);
      } finally {
        setIsUploading(false);
        setUploadingLabel(null);
      }
    },
    [settings.chunkSize, settings.chunkOverlap]
  );

  const handleLoadStarter = useCallback(async () => {
    setIsUploading(true);
    setUploadingLabel('Indexing Roobika_M_Resume.pdf...');
    setBannerError(null);
    setStarterDismissed(false);
    try {
      const starter = await fetchStarterDocument();
      await saveDocumentWithChunks(starter.document, starter.chunks);
      setDocuments((prev) => [starter.document, ...prev]);
      setChunks((prev) => [...prev, ...starter.chunks]);
      setInspectedDocId(starter.document.id);
      setInspectorMode('document');
      setInspectorOpen(true);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load starter resume.');
    } finally {
      setIsUploading(false);
      setUploadingLabel(null);
    }
  }, []);

  const handleToggleDocument = useCallback(async (docId: string) => {
    setDocuments((prev) => {
      const target = prev.find((d) => d.id === docId);
      if (!target) return prev;
      const updated = { ...target, enabled: !target.enabled };
      void updateDocumentRecord(updated);
      return prev.map((d) => (d.id === docId ? updated : d));
    });
  }, []);

  const handleDeleteDocument = useCallback(
    async (docId: string) => {
      const target = documents.find((d) => d.id === docId);
      if (target?.isStarter) {
        setStarterDismissed(true);
      }
      await deleteDocumentAndChunks(docId);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setChunks((prev) => prev.filter((c) => c.documentId !== docId));
      if (inspectedDocId === docId) {
        const remaining = documents.filter((d) => d.id !== docId);
        setInspectedDocId(remaining[0]?.id ?? null);
      }
    },
    [documents, inspectedDocId]
  );

  const handleInspectDocument = useCallback((docId: string) => {
    setInspectedDocId(docId);
    setInspectorMode('document');
    setInspectorOpen(true);
  }, []);

  const handleNewChat = useCallback(() => {
    if (isGenerating) {
      abortControllerRef.current?.abort();
    }
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    setInspectedSources([]);
    setActiveCitation(null);
    setMobileSidebarOpen(false);
  }, [isGenerating]);

  const handleSelectSession = useCallback(
    (session: ChatSession) => {
      if (isGenerating) {
        abortControllerRef.current?.abort();
      }
      setActiveSessionId(session.id);
      setActiveView('chat');
      setMobileSidebarOpen(false);
      const lastWithSources = [...session.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.sources && m.sources.length > 0);
      if (lastWithSources?.sources) {
        setInspectedSources(lastWithSources.sources);
        setInspectorMode('sources');
        setActiveCitation(null);
      } else {
        setInspectedSources([]);
      }
    },
    [isGenerating]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      await deleteSessionRecord(sessionId);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== sessionId);
        if (next.length === 0) {
          const fresh = createEmptySession();
          setActiveSessionId(fresh.id);
          return [fresh];
        }
        if (activeSessionId === sessionId) {
          setActiveSessionId(next[0].id);
        }
        return next;
      });
    },
    [activeSessionId]
  );

  const handleStopGenerating = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const handleSendMessage = useCallback(
    async (overridePrompt?: string) => {
      const prompt = (overridePrompt ?? inputValue).trim();
      if (!prompt || isGenerating || !activeSession) return;

      if (enabledDocuments.length === 0) {
        setBannerError(
          'Enable or upload at least one document before asking questions.'
        );
        return;
      }

      setBannerError(null);
      setInputValue('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      const userMsg: ChatMessage = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        content: prompt,
        createdAt: Date.now(),
      };

      const assistantMsgId = `msg_${Date.now() + 1}_a`;
      const placeholderAssistant: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: Date.now() + 1,
        sources: [],
        strictGrounding: settings.strictGrounding,
      };

      const isFirstTurn = activeSession.messages.length === 0;
      const updatedTitle = isFirstTurn
        ? prompt.length > 48
          ? `${prompt.slice(0, 48).trim()}...`
          : prompt
        : activeSession.title;

      const historyForApi = activeSession.messages
        .filter((m) => !m.error && m.content.trim())
        .map((m) => ({ role: m.role, content: m.content }));

      const sessionWithUser: ChatSession = {
        ...activeSession,
        title: updatedTitle,
        updatedAt: Date.now(),
        messages: [...activeSession.messages, userMsg, placeholderAssistant],
      };

      setSessions((prev) =>
        prev.map((s) => (s.id === activeSession.id ? sessionWithUser : s))
      );

      setIsGenerating(true);
      setRetrievalPhase('embedding');

      const controller = new AbortController();
      abortControllerRef.current = controller;

      let retrieved: RetrievedChunk[] = [];
      let accumulatedText = '';

      try {
        // Step 1: Embed query using gemini-embedding-2
        const queryEmbedding = await embedQueryText(prompt);

        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        // Step 2: Hybrid cosine + lexical retrieval across enabled documents
        retrieved = retrieveRelevantChunks({
          query: prompt,
          queryEmbedding,
          chunks,
          enabledDocumentIds: enabledDocIds,
          topK: settings.topK,
          minScore: settings.minScore,
        });

        setInspectedSources(retrieved);
        setActiveCitation(retrieved[0]?.citationIndex ?? null);
        if (retrieved.length > 0) {
          setInspectorMode('sources');
        }

        // Attach retrieved sources immediately so the UI shows what was found
        setSessions((prev) =>
          prev.map((s) =>
            s.id === activeSession.id
              ? {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === assistantMsgId ? { ...m, sources: retrieved } : m
                  ),
                }
              : s
          )
        );

        // Step 3: Stream grounded response from gemini-4-hydrogen
        setRetrievalPhase('generating');

        await streamChatAnswer({
          query: prompt,
          history: historyForApi,
          retrievedChunks: retrieved,
          strictGrounding: settings.strictGrounding,
          signal: controller.signal,
          onDelta: (delta) => {
            accumulatedText += delta;
            const snapshot = accumulatedText;
            setSessions((prev) =>
              prev.map((s) =>
                s.id === activeSession.id
                  ? {
                      ...s,
                      updatedAt: Date.now(),
                      messages: s.messages.map((m) =>
                        m.id === assistantMsgId
                          ? { ...m, content: snapshot, sources: retrieved }
                          : m
                      ),
                    }
                  : s
              )
            );
          },
        });

        const finalSession: ChatSession = {
          ...sessionWithUser,
          updatedAt: Date.now(),
          messages: sessionWithUser.messages.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: accumulatedText || 'No response was generated.',
                  sources: retrieved,
                }
              : m
          ),
        };
        await saveSession(finalSession);
      } catch (err) {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const errorText = isAbort
          ? accumulatedText || 'Generation stopped.'
          : err instanceof Error
          ? err.message
          : 'Failed to generate an answer.';

        const erroredSession: ChatSession = {
          ...sessionWithUser,
          updatedAt: Date.now(),
          messages: sessionWithUser.messages.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: isAbort ? errorText : accumulatedText,
                  sources: retrieved,
                  error: isAbort ? undefined : errorText,
                }
              : m
          ),
        };

        setSessions((prev) =>
          prev.map((s) => (s.id === activeSession.id ? erroredSession : s))
        );
        await saveSession(erroredSession);
      } finally {
        setIsGenerating(false);
        setRetrievalPhase('idle');
        abortControllerRef.current = null;
      }
    },
    [
      inputValue,
      isGenerating,
      activeSession,
      enabledDocuments.length,
      chunks,
      enabledDocIds,
      settings,
    ]
  );

  const handleCitationClick = useCallback(
    (sources: RetrievedChunk[], citationIndex: number) => {
      setInspectedSources(sources);
      setActiveCitation(citationIndex);
      setInspectorMode('sources');
      setInspectorOpen(true);
    },
    []
  );

  const handleCopyMessage = useCallback(async (messageId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMessageId(messageId);
      setTimeout(() => setCopiedMessageId(null), 1600);
    } catch {
      // Ignore clipboard permission issues
    }
  }, []);

  const breadcrumbLabel =
    activeView === 'chat'
      ? 'Chat'
      : activeView === 'documents'
      ? 'Documents'
      : 'Retrieval Lab';

  const sidebarContent = (
    <div className="h-full flex flex-col bg-white dark:bg-[#111827] border-r border-slate-200 dark:border-slate-800">
      {/* Brand Header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => {
            setActiveView('chat');
            setMobileSidebarOpen(false);
          }}
          className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Folio
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            className="p-2 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close sidebar"
            className="lg:hidden p-2 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Primary Sidebar Body */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {/* New Chat Button */}
        <div>
          <button
            type="button"
            onClick={handleNewChat}
            className="w-full px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Chat
          </button>
        </div>

        {/* Active Documents Scope List */}
        <div>
          <div className="px-1.5 mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              Your Documents
            </span>
            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
              {enabledDocuments.length}/{documents.length}
            </span>
          </div>

          {documents.length === 0 ? (
            <div className="px-2 py-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              No documents indexed yet. Upload a PDF or text file to ground answers.
            </div>
          ) : (
            <ul className="space-y-0.5">
              {documents.map((doc) => (
                <li
                  key={doc.id}
                  className="group flex items-start gap-2 px-1.5 py-1.5 rounded-lg hover:bg-slate-100/80 dark:hover:bg-slate-800/60 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={doc.enabled}
                    onChange={() => handleToggleDocument(doc.id)}
                    aria-label={`Search inside ${doc.name}`}
                    className="mt-0.5 w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 accent-[#2563EB] shrink-0 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      handleInspectDocument(doc.id);
                      setMobileSidebarOpen(false);
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <p
                      className={`text-[13px] font-medium truncate ${
                        doc.enabled
                          ? 'text-slate-800 dark:text-slate-200'
                          : 'text-slate-400 dark:text-slate-500 line-through'
                      }`}
                    >
                      {doc.name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                      {doc.format} · {doc.chunkCount} chunks
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteDocument(doc.id)}
                    aria-label={`Remove ${doc.name}`}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-2.5 px-1.5 flex items-center gap-3 text-xs">
            <button
              type="button"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-[#60A5FA] transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload
            </button>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              disabled={isUploading}
              onClick={() => setPasteModalOpen(true)}
              className="font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              Paste text
            </button>
          </div>
        </div>

        {/* Conversations History */}
        <div>
          <div className="px-1.5 mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              Conversations
            </span>
            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
              {sessions.length}
            </span>
          </div>

          <ul className="space-y-0.5">
            {sessions.map((session) => {
              const isSelected = session.id === activeSession?.id && activeView === 'chat';
              return (
                <li
                  key={session.id}
                  className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors ${
                    isSelected
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-50'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectSession(session)}
                    className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    <span className="text-[13px] truncate">{session.title}</span>
                  </button>
                  {sessions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteSession(session.id)}
                      aria-label={`Delete conversation ${session.title}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {/* Quiet Footer Summary */}
      <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between font-mono tabular-nums">
        <span>{chunks.length} vectors indexed</span>
        <span>Top-{settings.topK}</span>
      </div>
    </div>
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[#F8F9FB] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Shared hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.txt,.md,.markdown,.csv,.json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Desktop Left Sidebar */}
      <div className="hidden lg:block w-[272px] shrink-0 h-full">{sidebarContent}</div>

      {/* Mobile Sidebar Overlay */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden flex bg-slate-950/40"
          onClick={() => setMobileSidebarOpen(false)}
        >
          <div
            className="w-[280px] max-w-[85vw] h-full"
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        {/* Strict 3-Zone Top Bar */}
        <header className="h-14 px-4 lg:px-6 flex items-center justify-between gap-4 lg:gap-8 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 shrink-0">
          {/* Zone 1: Contextual Breadcrumb */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open sidebar"
              className="lg:hidden p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 dark:text-slate-500 hidden sm:inline whitespace-nowrap">
                Knowledge Base
              </span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {breadcrumbLabel}
              </span>
            </div>
          </div>

          {/* Zone 2: Concise Navigation Links */}
          <nav className="flex items-center gap-5 text-sm font-medium">
            {(
              [
                { id: 'chat', label: 'Chat' },
                { id: 'documents', label: 'Documents' },
                { id: 'lab', label: 'Retrieval Lab' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                  activeView === item.id
                    ? 'border-[#2563EB] text-slate-900 dark:text-slate-50'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5"
            >
              {isUploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>{isUploading ? 'Indexing...' : 'Add Document'}</span>
            </button>
          </div>
        </header>

        {/* Global Status / Error Strip */}
        {(bannerError || (isUploading && uploadingLabel)) && (
          <div
            className={`px-6 py-2.5 text-xs flex items-center justify-between gap-4 border-b shrink-0 ${
              bannerError
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
                : 'bg-[#2563EB]/[0.06] dark:bg-[#3B82F6]/10 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {bannerError ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB] shrink-0" />
              )}
              <span className="truncate">{bannerError ?? uploadingLabel}</span>
            </div>
            {bannerError && (
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="text-xs font-medium underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {/* Workspace Body + Optional Evidence Inspector */}
        <div className="flex-1 min-h-0 flex relative">
          {isInitializing ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#2563EB] mb-3" />
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                {initStatus}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Extracting text, splitting semantic chunks, and computing vector embeddings.
              </p>
            </div>
          ) : activeView === 'documents' ? (
            <DocumentsView
              documents={documents}
              isUploading={isUploading}
              uploadingLabel={uploadingLabel}
              onUploadFiles={handleUploadFiles}
              onOpenPasteModal={() => setPasteModalOpen(true)}
              onToggleDocument={handleToggleDocument}
              onInspectDocument={handleInspectDocument}
              onDeleteDocument={handleDeleteDocument}
              onLoadStarter={handleLoadStarter}
              hasStarterDoc={hasStarterDoc}
            />
          ) : activeView === 'lab' ? (
            <RetrievalLabView
              documents={documents}
              chunks={chunks}
              settings={settings}
              onChangeSettings={handleSettingsChange}
              onInspectDocument={handleInspectDocument}
            />
          ) : (
            /* Chat View */
            <div className="flex-1 min-w-0 flex flex-col h-full">
              {/* Subtle chat utility bar for Inspector toggle */}
              <div className="px-6 py-2 flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800/80 bg-[#F8F9FB] dark:bg-[#0B0F17] shrink-0 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex items-center gap-2 min-w-0 truncate">
                  <span className="truncate">
                    Searching{' '}
                    <strong className="font-medium text-slate-800 dark:text-slate-200">
                      {enabledDocuments.length} of {documents.length}
                    </strong>{' '}
                    {documents.length === 1 ? 'document' : 'documents'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">
                    {settings.strictGrounding ? 'Strict grounding' : 'Hybrid grounding'}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setInspectorOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <PanelRight className="w-3.5 h-3.5" />
                  <span>{inspectorOpen ? 'Hide Inspector' : 'Show Inspector'}</span>
                </button>
              </div>

              {/* Scrollable Conversation Area */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
                <div className="max-w-3xl mx-auto">
                  {!activeSession || activeSession.messages.length === 0 ? (
                    <div className="py-10 sm:py-16 space-y-8">
                      <div className="space-y-3">
                        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                          Ask questions grounded in your documents
                        </h1>
                        <p className="text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                          Every answer retrieves the most relevant passages via vector similarity search and cites exact source chunks you can verify side-by-side.
                        </p>
                      </div>

                      {/* Indexed Document Context Strip */}
                      {enabledDocuments.length > 0 ? (
                        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] divide-y divide-slate-100 dark:divide-slate-800">
                          <div className="px-4 py-3 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-medium text-slate-700 dark:text-slate-200">
                              Active Knowledge Scope
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveView('documents')}
                              className="text-[#2563EB] hover:text-[#1D4ED8] dark:text-[#60A5FA] font-medium cursor-pointer"
                            >
                              Manage library
                            </button>
                          </div>
                          {enabledDocuments.slice(0, 3).map((doc) => (
                            <div
                              key={doc.id}
                              onClick={() => handleInspectDocument(doc.id)}
                              className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                  {doc.name}
                                </p>
                                {doc.summary && (
                                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                    {doc.summary}
                                  </p>
                                )}
                              </div>
                              <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                                {doc.format} · {doc.chunkCount} chunks
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                          <div>
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                              No active documents selected
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                              Upload a PDF, Markdown, or text file—or enable an existing document in the sidebar.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="px-4 py-2 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Upload Document
                          </button>
                        </div>
                      )}

                      {/* Suggested Starter Questions */}
                      {suggestedQuestions.length > 0 && (
                        <div className="space-y-3">
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Suggested questions from your documents
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {suggestedQuestions.map((question, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => void handleSendMessage(question)}
                                className="text-left p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-[#2563EB]/50 dark:hover:border-[#3B82F6]/50 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                              >
                                <p className="text-[13px] leading-snug text-slate-800 dark:text-slate-200">
                                  {question}
                                </p>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-8 pb-6">
                      {activeSession.messages.map((message, index) => {
                        const isLast = index === activeSession.messages.length - 1;
                        if (message.role === 'user') {
                          return (
                            <div key={message.id} className="flex justify-end">
                              <div className="max-w-[82%] rounded-2xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-4 py-3 text-[15px] leading-relaxed">
                                {message.content}
                              </div>
                            </div>
                          );
                        }

                        const showLoadingPlaceholder =
                          isLast && isGenerating && !message.content && !message.error;

                        return (
                          <div key={message.id} className="space-y-3">
                            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                Folio
                              </span>
                              <div className="flex items-center gap-3">
                                {message.sources && message.sources.length > 0 && (
                                  <span className="font-mono tabular-nums">
                                    {message.sources.length} source{' '}
                                    {message.sources.length === 1 ? 'chunk' : 'chunks'}
                                  </span>
                                )}
                                {message.content && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyMessage(message.id, message.content)}
                                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                                  >
                                    {copiedMessageId === message.id ? (
                                      <>
                                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3.5 h-3.5" />
                                        <span>Copy</span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>

                            {showLoadingPlaceholder ? (
                              <div className="flex items-center gap-2.5 py-2 text-sm text-slate-500 dark:text-slate-400">
                                <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                                <span>
                                  {retrievalPhase === 'embedding'
                                    ? 'Searching vector index for matching passages...'
                                    : 'Drafting grounded answer with citations...'}
                                </span>
                              </div>
                            ) : message.error ? (
                              <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5">
                                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                                <span>{message.error}</span>
                              </div>
                            ) : (
                              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-5 py-4">
                                <MarkdownRenderer
                                  content={message.content}
                                  sources={message.sources}
                                  activeCitation={
                                    inspectedSources === message.sources ? activeCitation : null
                                  }
                                  onCitationClick={(citIdx) =>
                                    message.sources &&
                                    handleCitationClick(message.sources, citIdx)
                                  }
                                />

                                {/* Quiet unboxed source attribution bar */}
                                {message.sources && message.sources.length > 0 && (
                                  <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                                    <span className="text-slate-400 dark:text-slate-500 inline-flex items-center gap-1">
                                      <BookOpen className="w-3.5 h-3.5" />
                                      Sources:
                                    </span>
                                    {message.sources.map((src) => (
                                      <button
                                        key={src.chunk.id}
                                        type="button"
                                        onClick={() =>
                                          handleCitationClick(message.sources!, src.citationIndex)
                                        }
                                        className="text-slate-600 dark:text-slate-300 hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <span className="font-mono font-semibold text-[#2563EB] dark:text-[#60A5FA] tabular-nums">
                                          [{src.citationIndex}]
                                        </span>
                                        <span className="truncate max-w-[160px]">
                                          {src.chunk.documentName}
                                        </span>
                                        <span className="text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                                          {(src.score * 100).toFixed(0)}%
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <div ref={chatEndRef} />
                    </div>
                  )}
                </div>
              </div>

              {/* Sticky Composer */}
              <div className="px-4 sm:px-6 lg:px-8 py-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shrink-0">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendMessage();
                  }}
                  className="max-w-3xl mx-auto"
                >
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-[#F8F9FB] dark:bg-slate-900 focus-within:border-[#2563EB] focus-within:bg-white dark:focus-within:bg-slate-950 transition-colors p-2 flex items-end gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isUploading}
                      title="Attach a PDF, TXT, MD, CSV, or JSON document"
                      className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="w-4 h-4" />
                    </button>

                    <textarea
                      ref={textareaRef}
                      rows={1}
                      value={inputValue}
                      onChange={(e) => {
                        setInputValue(e.target.value);
                        e.target.style.height = 'auto';
                        e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendMessage();
                        }
                      }}
                      placeholder={
                        enabledDocuments.length > 0
                          ? `Ask anything about your ${enabledDocuments.length === 1 ? 'document' : `${enabledDocuments.length} documents`}...`
                          : 'Upload or enable a document to start asking questions...'
                      }
                      className="flex-1 bg-transparent resize-none py-2 px-1 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none leading-relaxed max-h-40"
                    />

                    {isGenerating ? (
                      <button
                        type="button"
                        onClick={handleStopGenerating}
                        aria-label="Stop generating"
                        className="p-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 transition-opacity shrink-0 cursor-pointer"
                      >
                        <Square className="w-4 h-4 fill-current" />
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!inputValue.trim() || enabledDocuments.length === 0}
                        aria-label="Send question"
                        className="p-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors disabled:opacity-40 shrink-0 cursor-pointer"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Right-Hand Evidence Inspector */}
          {inspectorOpen && !isInitializing && activeView !== 'lab' && (
            <div className="hidden lg:block h-full">
              <EvidenceInspector
                mode={inspectorMode}
                sources={inspectedSources}
                activeCitation={activeCitation}
                onSelectCitation={(cit) => setActiveCitation(cit)}
                inspectedDocument={inspectedDocument}
                inspectedDocChunks={inspectedDocChunks}
                onInspectDocumentById={(docId) => handleInspectDocument(docId)}
                onSwitchToSources={() => setInspectorMode('sources')}
                onClose={() => setInspectorOpen(false)}
              />
            </div>
          )}

          {/* Mobile Inspector Slide-Over */}
          {inspectorOpen && !isInitializing && activeView !== 'lab' && (
            <div
              className="fixed inset-0 z-40 lg:hidden flex justify-end bg-slate-950/40"
              onClick={() => setInspectorOpen(false)}
            >
              <div
                className="w-[340px] max-w-[92vw] h-full"
                onClick={(e) => e.stopPropagation()}
              >
                <EvidenceInspector
                  mode={inspectorMode}
                  sources={inspectedSources}
                  activeCitation={activeCitation}
                  onSelectCitation={(cit) => setActiveCitation(cit)}
                  inspectedDocument={inspectedDocument}
                  inspectedDocChunks={inspectedDocChunks}
                  onInspectDocumentById={(docId) => handleInspectDocument(docId)}
                  onSwitchToSources={() => setInspectorMode('sources')}
                  onClose={() => setInspectorOpen(false)}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Paste Text / Markdown Modal */}
      <PasteNoteModal
        open={pasteModalOpen}
        isSubmitting={isUploading}
        onClose={() => setPasteModalOpen(false)}
        onSubmit={handleIngestPastedText}
      />
    </div>
  );
}
