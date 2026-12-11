import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'node:crypto';
import { getDocumentProxy } from 'unpdf';
import type { DocumentChunk, DocumentFormat, IndexedDocument } from '../types/rag.ts';

const PRIMARY_GENERATION_MODEL = 'gemini-4-hydrogen';
const FALLBACK_GENERATION_MODEL = 'gemini-3.5-flash-lite';
const EMBEDDING_MODEL = 'gemini-embedding-2';

let cachedClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check your API key in the Settings > Secrets panel.'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

function extractReadableErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: string; code?: number; status?: string };
        message?: string;
      };
      const nested = parsed.error?.message ?? parsed.message;
      if (typeof nested === 'string' && nested.trim()) {
        return nested.trim();
      }
    } catch {
      // Fall through to raw string
    }
  }
  return trimmed;
}

function isTransientOrOverloaded(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('timeout') ||
    msg.includes('econnreset')
  );
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const readable = extractReadableErrorMessage(err);
  const lower = `${raw} ${readable}`.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message: 'API key was rejected or lacks permission. Please verify your Gemini API key in Settings > Secrets.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('overloaded')) {
    return {
      status: 503,
      message: 'The AI service is temporarily busy due to high demand. Please retry in a few seconds.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'Rate limit or quota exceeded. Please wait a moment and try again, or select a billing-enabled API key in Settings > Secrets.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 502,
      message: 'The configured AI model endpoint returned not found. Please retry shortly.',
    };
  }
  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 500,
      message: readable,
    };
  }
  return {
    status: 500,
    message: readable || 'An unexpected error occurred while communicating with the AI service.',
  };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3, baseDelayMs = 600): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isTransientOrOverloaded(err) || attempt === maxRetries) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 200);
      const delayMs = baseDelayMs * Math.pow(2, attempt) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function withModelFallback<T>(fn: (model: string) => Promise<T>): Promise<T> {
  try {
    return await withRetry(() => fn(PRIMARY_GENERATION_MODEL), 2, 500);
  } catch (primaryErr) {
    if (!isTransientOrOverloaded(primaryErr)) {
      throw primaryErr;
    }
    return withRetry(() => fn(FALLBACK_GENERATION_MODEL), 2, 500);
  }
}

async function extractTextLocallyFromPdf(buffer: Buffer): Promise<{ text: string; pageCount: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const totalPages = pdf.numPages || 1;
  const pageBlocks: string[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const textContent = await page.getTextContent();

    // Group PDF text items into horizontal lines sorted top-to-bottom, left-to-right
    const rowMap = new Map<number, Array<{ x: number; str: string }>>();
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const transform = item.transform as number[];
      const yBucket = Math.round(transform[5] / 4) * 4;
      const x = transform[4];
      const existing = rowMap.get(yBucket);
      if (existing) {
        existing.push({ x, str: item.str });
      } else {
        rowMap.set(yBucket, [{ x, str: item.str }]);
      }
    }

    const sortedYs = Array.from(rowMap.keys()).sort((a, b) => b - a);
    const pageLines: string[] = [];
    let prevY: number | null = null;

    for (const y of sortedYs) {
      const items = rowMap.get(y)!.sort((a, b) => a.x - b.x);
      const lineText = items
        .map((i) => i.str)
        .join(' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (!lineText) continue;

      // Insert paragraph break when vertical gap exceeds typical line spacing
      if (prevY !== null && prevY - y > 18) {
        pageLines.push('');
      }
      pageLines.push(lineText);
      prevY = y;
    }

    const pageText = pageLines.join('\n').trim();
    if (pageText) {
      pageBlocks.push(`--- Page ${pageNum} ---\n${pageText}`);
    }
  }

  return {
    text: pageBlocks.join('\n\n').trim(),
    pageCount: totalPages,
  };
}

export async function extractTextFromPdf(buffer: Buffer, fileName: string): Promise<{ text: string; pageCount: number }> {
  // 1. Fast, zero-latency local PDF parsing for all text-based PDFs
  try {
    const localResult = await extractTextLocallyFromPdf(buffer);
    const meaningfulChars = localResult.text.replace(/---\s*Page\s+\d+\s*---/g, '').trim().length;
    if (meaningfulChars >= 40) {
      return localResult;
    }
  } catch {
    // Fall back to multimodal OCR below if local parsing fails
  }

  // 2. Fallback to Gemini OCR for scanned/image-only PDFs
  const ai = getAiClient();
  const base64Data = buffer.toString('base64');

  const response = await withModelFallback((model) =>
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: base64Data,
            },
          },
          {
            text:
              `Extract ALL text verbatim from the attached PDF document ("${fileName}"). ` +
              'Follow these formatting rules strictly:\n' +
              '1. Start each page with a marker on its own line: "--- Page N ---" (starting at 1).\n' +
              '2. Preserve every heading using markdown "## Heading" syntax, bullet points using "- ", and tables as clean structured text.\n' +
              '3. Do NOT summarize, paraphrase, omit, or add commentary. Output ONLY the extracted document text.',
          },
        ],
      },
    })
  );

  const extracted = (response.text ?? '').trim();
  if (!extracted) {
    throw new Error(`Could not extract readable text from "${fileName}".`);
  }

  const pageMatches = extracted.match(/^---\s*Page\s+\d+\s*---$/gim);
  const pageCount = pageMatches && pageMatches.length > 0 ? pageMatches.length : 1;

  return { text: extracted, pageCount };
}

function detectHeading(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 85) return null;

  const mdHeading = trimmed.match(/^#{1,4}\s+(.+)$/);
  if (mdHeading) return mdHeading[1].trim();

  // Common resume / report all-caps section headers (e.g., WORK EXPERIENCE, TECHNICAL SKILLS)
  if (
    trimmed.length >= 3 &&
    trimmed.length <= 50 &&
    /^[A-Z][A-Z0-9\s&/,-]+$/.test(trimmed) &&
    /[A-Z]{2,}/.test(trimmed) &&
    !trimmed.endsWith('.')
  ) {
    return trimmed
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  return null;
}

export function chunkDocumentText(
  fullText: string,
  documentId: string,
  documentName: string,
  chunkSize = 650,
  chunkOverlap = 120
): Omit<DocumentChunk, 'embedding'>[] {
  const safeSize = Math.max(250, Math.min(2000, Math.round(chunkSize)));
  const safeOverlap = Math.max(0, Math.min(Math.floor(safeSize * 0.45), Math.round(chunkOverlap)));

  const normalized = fullText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // Split into page blocks while preserving page numbers
  const lines = normalized.split('\n');
  interface AnnotatedBlock {
    text: string;
    section: string;
    pageNumber: number;
  }

  const blocks: AnnotatedBlock[] = [];
  let currentPage = 1;
  let currentSection = 'Overview';
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    const joined = paragraphLines.join('\n').trim();
    if (joined) {
      blocks.push({
        text: joined,
        section: currentSection,
        pageNumber: currentPage,
      });
    }
    paragraphLines = [];
  };

  for (const line of lines) {
    const pageMatch = line.trim().match(/^---\s*Page\s+(\d+)\s*---$/i);
    if (pageMatch) {
      flushParagraph();
      currentPage = Number(pageMatch[1]) || currentPage + 1;
      continue;
    }

    const heading = detectHeading(line);
    if (heading) {
      flushParagraph();
      currentSection = heading;
      paragraphLines.push(line.trim());
      continue;
    }

    if (line.trim() === '') {
      flushParagraph();
    } else {
      paragraphLines.push(line);
    }
  }
  flushParagraph();

  // Merge annotated blocks into overlapping semantic chunks
  const chunks: Omit<DocumentChunk, 'embedding'>[] = [];
  let buffer = '';
  let bufferSection = blocks[0]?.section ?? 'Overview';
  let bufferPage = blocks[0]?.pageNumber ?? 1;

  const pushChunk = (text: string, section: string, pageNumber: number) => {
    const clean = text.trim();
    if (!clean) return;
    const chunkIndex = chunks.length;
    chunks.push({
      id: `${documentId}_c${chunkIndex}`,
      documentId,
      documentName,
      chunkIndex,
      text: clean,
      section,
      pageNumber,
      charCount: clean.length,
    });
  };

  for (const block of blocks) {
    // If a single block exceeds safeSize, split it along sentences
    if (block.text.length > safeSize) {
      if (buffer.trim()) {
        pushChunk(buffer, bufferSection, bufferPage);
        buffer = '';
      }

      const sentences = block.text.split(/(?<=[.!?])\s+|\n+/);
      let sentenceBuf = '';
      for (const sentence of sentences) {
        if (!sentence.trim()) continue;
        if (sentenceBuf.length + sentence.length + 1 > safeSize && sentenceBuf.trim()) {
          pushChunk(sentenceBuf, block.section, block.pageNumber);
          const tail = safeOverlap > 0 ? sentenceBuf.slice(-safeOverlap).trim() : '';
          sentenceBuf = tail ? `${tail} ${sentence}` : sentence;
        } else {
          sentenceBuf = sentenceBuf ? `${sentenceBuf} ${sentence}` : sentence;
        }
      }
      if (sentenceBuf.trim()) {
        buffer = sentenceBuf;
        bufferSection = block.section;
        bufferPage = block.pageNumber;
      }
      continue;
    }

    const sectionChanged = block.section !== bufferSection && buffer.length >= safeSize * 0.45;
    if ((buffer.length + block.text.length + 2 > safeSize || sectionChanged) && buffer.trim()) {
      pushChunk(buffer, bufferSection, bufferPage);
      if (safeOverlap > 0 && !sectionChanged) {
        const tail = buffer.slice(-safeOverlap).trim();
        buffer = tail ? `${tail}\n\n${block.text}` : block.text;
      } else {
        buffer = block.text;
      }
      bufferSection = block.section;
      bufferPage = block.pageNumber;
    } else {
      if (!buffer) {
        bufferSection = block.section;
        bufferPage = block.pageNumber;
        buffer = block.text;
      } else {
        buffer = `${buffer}\n\n${block.text}`;
      }
    }
  }

  if (buffer.trim()) {
    pushChunk(buffer, bufferSection, bufferPage);
  }

  return chunks;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getAiClient();
  const batchSize = 20;
  const vectors: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const result = await withRetry(() =>
      ai.models.embedContent({
        model: EMBEDDING_MODEL,
        contents: batch.map((text) => ({ parts: [{ text }] })),
      })
    );

    const embeddings = result.embeddings ?? [];
    if (embeddings.length !== batch.length) {
      throw new Error('Embedding service returned an unexpected number of vectors.');
    }

    for (const emb of embeddings) {
      const values = emb.values ?? [];
      if (values.length === 0) {
        throw new Error('Embedding vector was empty.');
      }
      vectors.push(values);
    }
  }

  return vectors;
}

export async function generateDocumentMetadata(
  fullText: string,
  documentName: string
): Promise<{ summary: string; suggestedQuestions: string[] }> {
  const ai = getAiClient();
  const sample = fullText.slice(0, 8000);

  try {
    const response = await withModelFallback((model) =>
      ai.models.generateContent({
        model,
        contents:
          `Analyze the following document ("${documentName}") and return:\n` +
          '1. A concise 1-sentence summary describing what the document contains.\n' +
          '2. Exactly 4 specific, natural questions a user can ask that are directly answered by facts in this document.\n\n' +
          `Document text:\n${sample}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: {
                type: Type.STRING,
                description: 'Concise 1-sentence description of the document.',
              },
              suggestedQuestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '4 specific questions directly answerable from the document.',
              },
            },
            required: ['summary', 'suggestedQuestions'],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      summary?: string;
      suggestedQuestions?: string[];
    };

    return {
      summary: typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : `Indexed document "${documentName}".`,
      suggestedQuestions: Array.isArray(parsed.suggestedQuestions)
        ? parsed.suggestedQuestions.filter((q): q is string => typeof q === 'string' && q.trim().length > 4).slice(0, 4)
        : [],
    };
  } catch {
    return {
      summary: `Indexed document "${documentName}".`,
      suggestedQuestions: [
        `Summarize the key highlights in ${documentName}.`,
        `What specific details or metrics are mentioned in ${documentName}?`,
      ],
    };
  }
}

export async function ingestDocumentPipeline(params: {
  name: string;
  mimeType: string;
  format: DocumentFormat;
  sizeBytes: number;
  text: string;
  pageCount: number;
  chunkSize: number;
  chunkOverlap: number;
  previewUrl?: string;
  isStarter?: boolean;
}): Promise<{ document: IndexedDocument; chunks: DocumentChunk[] }> {
  const docId = `doc_${crypto.randomUUID().slice(0, 12)}`;
  const rawChunks = chunkDocumentText(
    params.text,
    docId,
    params.name,
    params.chunkSize,
    params.chunkOverlap
  );

  if (rawChunks.length === 0) {
    throw new Error('The document contained no extractable text to index.');
  }

  // Embed chunks & generate metadata in parallel for snappy ingestion
  const [embeddings, metadata] = await Promise.all([
    embedTexts(rawChunks.map((c) => `[${c.section}] ${c.text}`)),
    generateDocumentMetadata(params.text, params.name),
  ]);

  const chunks: DocumentChunk[] = rawChunks.map((chunk, idx) => ({
    ...chunk,
    embedding: embeddings[idx],
  }));

  const wordCount = params.text.trim().split(/\s+/).filter(Boolean).length;

  const document: IndexedDocument = {
    id: docId,
    name: params.name,
    mimeType: params.mimeType,
    format: params.format,
    sizeBytes: params.sizeBytes,
    wordCount,
    pageCount: params.pageCount,
    chunkCount: chunks.length,
    fullText: params.text,
    createdAt: Date.now(),
    enabled: true,
    previewUrl: params.previewUrl,
    isStarter: params.isStarter,
    summary: metadata.summary,
    suggestedQuestions: metadata.suggestedQuestions,
  };

  return { document, chunks };
}

export interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface RetrievedChunkPayload {
  citationIndex: number;
  documentName: string;
  section: string;
  pageNumber: number;
  score: number;
  text: string;
}

export async function* streamRagAnswer(params: {
  query: string;
  history: ChatTurnInput[];
  retrievedChunks: RetrievedChunkPayload[];
  strictGrounding: boolean;
}): AsyncGenerator<{ text: string }> {
  const ai = getAiClient();

  const contextBlock =
    params.retrievedChunks.length > 0
      ? params.retrievedChunks
          .map(
            (c) =>
              `[${c.citationIndex}] Document: ${c.documentName} | Section: ${c.section} | Page ${c.pageNumber} | Relevance: ${(c.score * 100).toFixed(0)}%\n` +
              `${c.text}`
          )
          .join('\n\n---\n\n')
      : 'NO MATCHING DOCUMENT EXCERPTS WERE RETRIEVED ABOVE THE SIMILARITY THRESHOLD.';

  const systemInstruction = params.strictGrounding
    ? [
        'You are Folio, a precision Retrieval-Augmented Generation (RAG) assistant answering exclusively from the user\'s indexed documents.',
        'STRICT GROUNDING RULES:',
        '1. Base every claim, statistic, date, name, and detail strictly on the numbered context excerpts below.',
        '2. Cite your sources inline immediately after the supported claim using square brackets like [1] or [1][2]. Never invent citation numbers that were not provided.',
        '3. If the provided excerpts do not contain enough information to answer the question, state clearly: "I could not find this information in your indexed documents." Optionally note what related topics are present in the retrieved excerpts.',
        '4. Never fabricate details or rely on outside knowledge.',
        '5. Write crisp, well-structured answers using short paragraphs, bullet points for lists, and **bold** for key entities or metrics.',
      ].join('\n')
    : [
        'You are Folio, a Retrieval-Augmented Generation (RAG) assistant prioritizing the user\'s indexed documents.',
        'GROUNDING RULES:',
        '1. Prioritize the numbered context excerpts below and cite them inline as [1], [2] whenever drawing from them.',
        '2. If the documents do not cover part of the question, clearly label any supplemental general knowledge as "General context (not in your documents):".',
        '3. Write crisp, well-structured answers using short paragraphs, bullet points for lists, and **bold** for key entities.',
      ].join('\n');

  const recentHistory = params.history.slice(-6).map((turn) => ({
    role: turn.role === 'assistant' ? ('model' as const) : ('user' as const),
    parts: [{ text: turn.content.slice(0, 3000) }],
  }));

  const currentUserMessage =
    `RETRIEVED DOCUMENT EXCERPTS:\n\n${contextBlock}\n\n` +
    `USER QUESTION:\n${params.query}`;

  const contents = [
    ...recentHistory,
    {
      role: 'user' as const,
      parts: [{ text: currentUserMessage }],
    },
  ];

  const modelsToTry = [PRIMARY_GENERATION_MODEL, FALLBACK_GENERATION_MODEL];

  let lastError: unknown;
  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    let emittedAny = false;
    try {
      const stream = await withRetry(
        () =>
          ai.models.generateContentStream({
            model,
            contents,
            config: {
              systemInstruction,
            },
          }),
        1,
        500
      );

      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) {
          emittedAny = true;
          yield { text };
        }
      }
      return;
    } catch (err) {
      lastError = err;
      if (emittedAny || !isTransientOrOverloaded(err) || i === modelsToTry.length - 1) {
        throw err;
      }
    }
  }
  throw lastError;
}
