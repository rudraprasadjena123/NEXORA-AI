import { GoogleGenAI } from '@google/genai';

const ALLOWED_TEXT_MIMES = new Set(['text/plain', 'text/markdown', 'text/csv']);
const PDF_MIME = 'application/pdf';
const MAX_RAW_BYTES = 10 * 1024 * 1024; // 10 MB

export interface DocumentChunk {
  index: number;
  content: string;
  tokenEstimate: number;
}

export interface DocumentAnalyzeInput {
  filename: string;
  mimeType: string;
  question: string;
  mode: 'summarize' | 'qa';
  textContent?: string;
  pdfBase64?: string;
}

export interface DocumentAnalyzeResult {
  filename: string;
  mimeType: string;
  mode: 'summarize' | 'qa';
  chunkCount: number;
  answer: string;
  modelUsed: string;
  latencyMs: number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function chunkTextContent(text: string, maxCharsPerChunk = 3000): DocumentChunk[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const chunks: DocumentChunk[] = [];
  let cursor = 0;
  let index = 0;
  while (cursor < normalized.length && index < 20) {
    const slice = normalized.slice(cursor, cursor + maxCharsPerChunk);
    chunks.push({
      index,
      content: slice,
      tokenEstimate: estimateTokens(slice),
    });
    cursor += maxCharsPerChunk;
    index += 1;
  }
  return chunks;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/^_+/, '')
      .slice(0, 120) || 'document'
  );
}

export function hasPdfMagicBytes(buffer: Buffer): boolean {
  // PDF header magic bytes: "%PDF-" (0x25 0x50 0x44 0x46 0x2D)
  return (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  );
}

function isLikelyBase64(value: string): boolean {
  const cleaned = value.replace(/\s+/g, '');
  return cleaned.length > 0 && cleaned.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(cleaned);
}

export async function analyzeDocument(input: DocumentAnalyzeInput): Promise<DocumentAnalyzeResult> {
  const start = Date.now();
  const safeName = sanitizeFilename(input.filename);
  const mime = input.mimeType.trim().toLowerCase();

  if (!ALLOWED_TEXT_MIMES.has(mime) && mime !== PDF_MIME) {
    throw new Error('UNSUPPORTED_FILE_TYPE');
  }

  const userTask =
    input.mode === 'summarize'
      ? 'Summarize the key points, sections, and notable caveats from this document accurately. Note any missing context.'
      : `Answer the following question strictly using this document. If the document does not contain the answer, state that explicitly.\n\nQuestion: ${input.question}`;

  if (mime === PDF_MIME) {
    if (!input.pdfBase64) {
      throw new Error('EMPTY_DOCUMENT');
    }
    const cleanBase64 = input.pdfBase64.replace(/\s+/g, '');
    if (!isLikelyBase64(cleanBase64)) {
      throw new Error('INVALID_BASE64');
    }
    const decoded = Buffer.from(cleanBase64, 'base64');
    if (decoded.length === 0) {
      throw new Error('EMPTY_DOCUMENT');
    }
    if (decoded.length > MAX_RAW_BYTES) {
      throw new Error('FILE_TOO_LARGE');
    }
    if (!hasPdfMagicBytes(decoded)) {
      throw new Error('INVALID_PDF_HEADER');
    }

    const client = getGeminiClient();
    if (!client) {
      throw new Error('GEMINI_KEY_MISSING');
    }

    const interaction = await client.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: [
        {
          type: 'document',
          mime_type: 'application/pdf',
          data: cleanBase64,
        },
        {
          type: 'text',
          text: userTask,
        },
      ],
      system_instruction:
        'You are a careful document analyst. Ground every claim in the supplied document and flag ambiguity clearly.',
      store: false,
    });

    const answer = interaction.output_text?.trim();
    if (!answer) throw new Error('EMPTY_MODEL_RESPONSE');

    return {
      filename: safeName,
      mimeType: mime,
      mode: input.mode,
      chunkCount: 1,
      answer,
      modelUsed: 'gemini-3.5-flash-lite',
      latencyMs: Date.now() - start,
    };
  }

  const rawText = input.textContent?.trim() ?? '';
  if (!rawText) throw new Error('EMPTY_DOCUMENT');
  if (Buffer.byteLength(rawText, 'utf8') > MAX_RAW_BYTES) throw new Error('FILE_TOO_LARGE');

  const client = getGeminiClient();
  if (!client) {
    throw new Error('GEMINI_KEY_MISSING');
  }

  const chunks = chunkTextContent(rawText);
  const packed = chunks
    .map((c) => `[Chunk ${c.index + 1}]\n${c.content}`)
    .join('\n\n')
    .slice(0, 32_000);

  const interaction = await client.interactions.create({
    model: 'gemini-3.5-flash-lite',
    input: `${userTask}\n\nDocument (${safeName}):\n${packed}`,
    system_instruction:
      'You are a careful document analyst. Reference chunk numbers when citing specific statements and never fabricate facts outside the document.',
    store: false,
  });

  const answer = interaction.output_text?.trim();
  if (!answer) throw new Error('EMPTY_MODEL_RESPONSE');

  return {
    filename: safeName,
    mimeType: mime,
    mode: input.mode,
    chunkCount: chunks.length,
    answer,
    modelUsed: 'gemini-3.5-flash-lite',
    latencyMs: Date.now() - start,
  };
}
