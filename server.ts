import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import type { DocumentChunk, DocumentFormat, IndexedDocument } from './src/types/rag.ts';
import {
  embedTexts,
  extractTextFromPdf,
  formatGeminiError,
  ingestDocumentPipeline,
  streamRagAnswer,
  type ChatTurnInput,
  type RetrievedChunkPayload,
} from './src/server/rag.ts';

const PORT = Number(process.env.PORT) || 3000;
const WORKSPACE_ROOT = process.cwd();
const PUBLIC_ASSETS_DIR = path.resolve(WORKSPACE_ROOT, 'public', 'assets', 'aistudio');
const STARTER_PDF_FILENAME = 'Roobika_M_Resume_2f777ee3.pdf';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const ALLOWED_EXTENSIONS: Record<string, DocumentFormat> = {
  '.pdf': 'PDF',
  '.txt': 'TXT',
  '.md': 'MD',
  '.markdown': 'MD',
  '.csv': 'CSV',
  '.json': 'JSON',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
  },
});

let starterDocCache: { document: IndexedDocument; chunks: DocumentChunk[] } | null = null;

function sanitizeDisplayName(name: string): string {
  const base = path.basename(name).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '').trim();
  return base.slice(0, 140) || 'Untitled Document';
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '4mb' }));

  // Serve public assets (including the attached PDF resume) cleanly in both dev and prod
  app.use('/assets', express.static(path.resolve(WORKSPACE_ROOT, 'public', 'assets')));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Load and index the user's pre-attached PDF resume safely from public/assets/aistudio
  app.get('/api/starter-doc', async (_req, res) => {
    try {
      if (starterDocCache) {
        return res.json(starterDocCache);
      }

      const resolvedPath = path.resolve(PUBLIC_ASSETS_DIR, STARTER_PDF_FILENAME);
      if (!resolvedPath.startsWith(PUBLIC_ASSETS_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid starter document path.' });
      }

      const stat = await fs.stat(resolvedPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        return res.status(404).json({ error: 'Starter document not found.' });
      }

      const buffer = await fs.readFile(resolvedPath);
      const { text, pageCount } = await extractTextFromPdf(buffer, 'Roobika_M_Resume.pdf');

      const result = await ingestDocumentPipeline({
        name: 'Roobika_M_Resume.pdf',
        mimeType: 'application/pdf',
        format: 'PDF',
        sizeBytes: stat.size,
        text,
        pageCount,
        chunkSize: 600,
        chunkOverlap: 110,
        previewUrl: `/assets/aistudio/${STARTER_PDF_FILENAME}`,
        isStarter: true,
      });

      starterDocCache = result;
      return res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Upload and index a PDF, TXT, Markdown, CSV, or JSON document
  app.post('/api/ingest', (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: 'File exceeds the 10 MB size limit.' });
        }
        return res.status(400).json({ error: err.message });
      }
      if (err) {
        return res.status(400).json({ error: 'Failed to process file upload.' });
      }
      return next();
    });
  }, async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ error: 'Please select a file to upload.' });
      }

      const ext = path.extname(file.originalname).toLowerCase();
      const format = ALLOWED_EXTENSIONS[ext];
      if (!format) {
        return res.status(400).json({
          error: 'Unsupported file format. Upload PDF, TXT, Markdown (.md), CSV, or JSON files.',
        });
      }

      const chunkSize = Number(req.body?.chunkSize) || 650;
      const chunkOverlap = Number(req.body?.chunkOverlap) || 120;
      const cleanName = sanitizeDisplayName(file.originalname);

      let text = '';
      let pageCount = 1;

      if (format === 'PDF') {
        const extracted = await extractTextFromPdf(file.buffer, cleanName);
        text = extracted.text;
        pageCount = extracted.pageCount;
      } else {
        text = file.buffer.toString('utf-8').trim();
        if (format === 'JSON') {
          try {
            const parsed = JSON.parse(text);
            text = JSON.stringify(parsed, null, 2);
          } catch {
            // Keep raw text if not strictly valid JSON
          }
        }
      }

      if (!text) {
        return res.status(400).json({ error: 'The uploaded file appears to be empty.' });
      }

      if (text.length > 500_000) {
        text = text.slice(0, 500_000);
      }

      const result = await ingestDocumentPipeline({
        name: cleanName,
        mimeType: file.mimetype || 'text/plain',
        format,
        sizeBytes: file.size,
        text,
        pageCount,
        chunkSize,
        chunkOverlap,
      });

      return res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Ingest pasted plain text or markdown notes directly
  app.post('/api/ingest-text', async (req, res) => {
    try {
      const body = req.body as {
        title?: unknown;
        text?: unknown;
        chunkSize?: unknown;
        chunkOverlap?: unknown;
      };

      const rawTitle = typeof body.title === 'string' ? body.title.trim() : '';
      const rawText = typeof body.text === 'string' ? body.text.trim() : '';

      if (!rawText) {
        return res.status(400).json({ error: 'Please paste some document text to index.' });
      }
      if (rawText.length > 500_000) {
        return res.status(413).json({ error: 'Text exceeds the 500,000 character limit.' });
      }

      const title = sanitizeDisplayName(rawTitle || `Note ${new Date().toLocaleDateString()}.md`);
      const chunkSize = typeof body.chunkSize === 'number' ? body.chunkSize : 650;
      const chunkOverlap = typeof body.chunkOverlap === 'number' ? body.chunkOverlap : 120;

      const result = await ingestDocumentPipeline({
        name: title,
        mimeType: 'text/markdown',
        format: 'NOTE',
        sizeBytes: Buffer.byteLength(rawText, 'utf-8'),
        text: rawText,
        pageCount: 1,
        chunkSize,
        chunkOverlap,
      });

      return res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Embed a user query using gemini-embedding-2 for client-side vector similarity search
  app.post('/api/embed-query', async (req, res) => {
    try {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!query) {
        return res.status(400).json({ error: 'Query text is required.' });
      }
      if (query.length > 4000) {
        return res.status(400).json({ error: 'Query text is too long (max 4,000 characters).' });
      }

      const [embedding] = await embedTexts([query]);
      return res.json({ embedding });
    } catch (err) {
      const formatted = formatGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Stream a strictly grounded RAG answer via Server-Sent Events
  app.post('/api/chat', async (req, res) => {
    const body = req.body as {
      query?: unknown;
      history?: unknown;
      retrievedChunks?: unknown;
      strictGrounding?: unknown;
    };

    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 4000) {
      return res.status(400).json({ error: 'A valid question (1–4,000 characters) is required.' });
    }

    const history: ChatTurnInput[] = Array.isArray(body.history)
      ? body.history
          .filter(
            (item): item is ChatTurnInput =>
              item !== null &&
              typeof item === 'object' &&
              ((item as ChatTurnInput).role === 'user' || (item as ChatTurnInput).role === 'assistant') &&
              typeof (item as ChatTurnInput).content === 'string'
          )
          .slice(-8)
      : [];

    const retrievedChunks: RetrievedChunkPayload[] = Array.isArray(body.retrievedChunks)
      ? body.retrievedChunks
          .filter(
            (item): item is RetrievedChunkPayload =>
              item !== null &&
              typeof item === 'object' &&
              typeof (item as RetrievedChunkPayload).text === 'string' &&
              typeof (item as RetrievedChunkPayload).citationIndex === 'number'
          )
          .slice(0, 12)
      : [];

    const strictGrounding = body.strictGrounding !== false;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const stream = streamRagAnswer({
        query,
        history,
        retrievedChunks,
        strictGrounding,
      });

      for await (const chunk of stream) {
        const delta = chunk.text;
        if (delta) {
          sendEvent({ type: 'delta', text: delta });
        }
      }

      sendEvent({ type: 'done' });
      res.end();
    } catch (err) {
      const formatted = formatGeminiError(err);
      sendEvent({ type: 'error', message: formatted.message });
      res.end();
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(WORKSPACE_ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*splat', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Folio RAG server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
