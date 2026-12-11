import type { DocumentChunk, IndexedDocument, RetrievedChunk } from '../types/rag';

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // Fallback
  }
  return `Request failed (${res.status})`;
}

export async function fetchStarterDocument(): Promise<{
  document: IndexedDocument;
  chunks: DocumentChunk[];
}> {
  const res = await fetch('/api/starter-doc');
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}

export async function uploadDocumentFile(
  file: File,
  chunkSize: number,
  chunkOverlap: number
): Promise<{ document: IndexedDocument; chunks: DocumentChunk[] }> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('chunkSize', String(chunkSize));
  formData.append('chunkOverlap', String(chunkOverlap));

  const res = await fetch('/api/ingest', {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}

export async function ingestPastedText(params: {
  title: string;
  text: string;
  chunkSize: number;
  chunkOverlap: number;
}): Promise<{ document: IndexedDocument; chunks: DocumentChunk[] }> {
  const res = await fetch('/api/ingest-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}

export async function embedQueryText(query: string): Promise<number[]> {
  const res = await fetch('/api/embed-query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  const data = (await res.json()) as { embedding: number[] };
  return data.embedding;
}

export async function streamChatAnswer(params: {
  query: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  retrievedChunks: RetrievedChunk[];
  strictGrounding: boolean;
  signal?: AbortSignal;
  onDelta: (text: string) => void;
}): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({
      query: params.query,
      history: params.history,
      strictGrounding: params.strictGrounding,
      retrievedChunks: params.retrievedChunks.map((item) => ({
        citationIndex: item.citationIndex,
        documentName: item.chunk.documentName,
        section: item.chunk.section,
        pageNumber: item.chunk.pageNumber,
        score: item.score,
        text: item.chunk.text,
      })),
    }),
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('Streaming response is not available in this browser.');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';

    for (const rawEvent of events) {
      const dataLine = rawEvent
        .split('\n')
        .find((line) => line.startsWith('data: '));
      if (!dataLine) continue;

      const jsonStr = dataLine.slice(6).trim();
      if (!jsonStr) continue;

      const parsed = JSON.parse(jsonStr) as {
        type: 'delta' | 'done' | 'error';
        text?: string;
        message?: string;
      };

      if (parsed.type === 'delta' && parsed.text) {
        params.onDelta(parsed.text);
      } else if (parsed.type === 'error') {
        throw new Error(parsed.message || 'Generation failed.');
      }
    }
  }
}
