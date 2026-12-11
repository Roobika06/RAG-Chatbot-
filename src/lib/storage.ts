import type { ChatSession, DocumentChunk, IndexedDocument, RagSettings } from '../types/rag';
import { DEFAULT_RAG_SETTINGS } from '../types/rag';

const DB_NAME = 'folio-rag-workspace';
const DB_VERSION = 1;
const STORE_DOCS = 'documents';
const STORE_CHUNKS = 'chunks';
const STORE_SESSIONS = 'sessions';

const SETTINGS_KEY = 'folio_rag_settings_v1';
const STARTER_DISMISSED_KEY = 'folio_starter_dismissed_v1';
const THEME_KEY = 'folio_theme_v1';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const chunkStore = db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
        chunkStore.createIndex('by_document', 'documentId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAllDocuments(): Promise<IndexedDocument[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_DOCS, 'readonly');
  const docs = await txPromise(tx.objectStore(STORE_DOCS).getAll() as IDBRequest<IndexedDocument[]>);
  db.close();
  return docs.sort((a, b) => b.createdAt - a.createdAt);
}

export async function loadAllChunks(): Promise<DocumentChunk[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, 'readonly');
  const chunks = await txPromise(tx.objectStore(STORE_CHUNKS).getAll() as IDBRequest<DocumentChunk[]>);
  db.close();
  return chunks;
}

export async function saveDocumentWithChunks(
  doc: IndexedDocument,
  chunks: DocumentChunk[]
): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_DOCS, STORE_CHUNKS], 'readwrite');
    tx.objectStore(STORE_DOCS).put(doc);
    const chunkStore = tx.objectStore(STORE_CHUNKS);
    for (const chunk of chunks) {
      chunkStore.put(chunk);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function updateDocumentRecord(doc: IndexedDocument): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DOCS, 'readwrite');
    tx.objectStore(STORE_DOCS).put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function deleteDocumentAndChunks(documentId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_DOCS, STORE_CHUNKS], 'readwrite');
    tx.objectStore(STORE_DOCS).delete(documentId);
    const chunkStore = tx.objectStore(STORE_CHUNKS);
    const index = chunkStore.index('by_document');
    const cursorReq = index.openCursor(IDBKeyRange.only(documentId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadAllSessions(): Promise<ChatSession[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, 'readonly');
  const sessions = await txPromise(tx.objectStore(STORE_SESSIONS).getAll() as IDBRequest<ChatSession[]>);
  db.close();
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveSession(session: ChatSession): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).put(session);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function deleteSessionRecord(sessionId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).delete(sessionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export function loadSettings(): RagSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_RAG_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<RagSettings>;
    return {
      topK: typeof parsed.topK === 'number' ? Math.max(1, Math.min(10, parsed.topK)) : DEFAULT_RAG_SETTINGS.topK,
      minScore:
        typeof parsed.minScore === 'number'
          ? Math.max(0.05, Math.min(0.85, parsed.minScore))
          : DEFAULT_RAG_SETTINGS.minScore,
      strictGrounding:
        typeof parsed.strictGrounding === 'boolean'
          ? parsed.strictGrounding
          : DEFAULT_RAG_SETTINGS.strictGrounding,
      chunkSize:
        typeof parsed.chunkSize === 'number'
          ? Math.max(250, Math.min(1600, parsed.chunkSize))
          : DEFAULT_RAG_SETTINGS.chunkSize,
      chunkOverlap:
        typeof parsed.chunkOverlap === 'number'
          ? Math.max(0, Math.min(400, parsed.chunkOverlap))
          : DEFAULT_RAG_SETTINGS.chunkOverlap,
    };
  } catch {
    return DEFAULT_RAG_SETTINGS;
  }
}

export function saveSettings(settings: RagSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function isStarterDismissed(): boolean {
  try {
    return localStorage.getItem(STARTER_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setStarterDismissed(dismissed: boolean): void {
  try {
    localStorage.setItem(STARTER_DISMISSED_KEY, dismissed ? 'true' : 'false');
  } catch {
    // Ignore
  }
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore
  }
  return 'light';
}

export function saveTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore
  }
}
