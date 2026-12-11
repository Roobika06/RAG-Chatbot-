export type DocumentFormat = 'PDF' | 'TXT' | 'MD' | 'CSV' | 'JSON' | 'NOTE';

export interface DocumentChunk {
  id: string;
  documentId: string;
  documentName: string;
  chunkIndex: number;
  text: string;
  section: string;
  pageNumber: number;
  charCount: number;
  embedding: number[];
}

export interface IndexedDocument {
  id: string;
  name: string;
  mimeType: string;
  format: DocumentFormat;
  sizeBytes: number;
  wordCount: number;
  pageCount: number;
  chunkCount: number;
  fullText: string;
  createdAt: number;
  enabled: boolean;
  previewUrl?: string;
  isStarter?: boolean;
  summary?: string;
  suggestedQuestions?: string[];
}

export interface RetrievedChunk {
  chunk: DocumentChunk;
  score: number;
  vectorScore: number;
  lexicalScore: number;
  citationIndex: number;
  matchedTerms: string[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  sources?: RetrievedChunk[];
  strictGrounding?: boolean;
  error?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface RagSettings {
  topK: number;
  minScore: number;
  strictGrounding: boolean;
  chunkSize: number;
  chunkOverlap: number;
}

export const DEFAULT_RAG_SETTINGS: RagSettings = {
  topK: 5,
  minScore: 0.25,
  strictGrounding: true,
  chunkSize: 650,
  chunkOverlap: 120,
};
