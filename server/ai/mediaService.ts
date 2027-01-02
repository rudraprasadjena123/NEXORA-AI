import { GoogleGenAI } from '@google/genai';

export const ALLOWED_TTS_VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const;
export type TtsVoice = (typeof ALLOWED_TTS_VOICES)[number];

export const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mp3',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'audio/ogg',
  'audio/m4a',
  'audio/mp4',
  'audio/aac',
]);

export const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const BASE64_PATTERN = /^[A-Za-z0-9+/=]+$/;

// Dedicated module-scope clients (SDK v3+ defaults to v1; TTS & transcription require v1beta).
let cachedKey: string | null = null;
let cachedAudioAi: GoogleGenAI | null = null;
let cachedVisionAi: GoogleGenAI | null = null;

function getAudioClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_KEY_MISSING');
  }
  if (cachedAudioAi && cachedKey === apiKey) {
    return cachedAudioAi;
  }
  cachedKey = apiKey;
  cachedAudioAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  cachedVisionAi = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedAudioAi;
}

function getVisionClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_KEY_MISSING');
  }
  if (cachedVisionAi && cachedKey === apiKey) {
    return cachedVisionAi;
  }
  getAudioClient();
  return cachedVisionAi!;
}

export function normalizeAudioMime(rawMime: string): string {
  const clean = rawMime.trim().toLowerCase().split(';')[0].trim();
  if (clean === 'audio/mp3') return 'audio/mpeg';
  if (clean === 'audio/x-wav' || clean === 'audio/wave') return 'audio/wav';
  return clean;
}

export function normalizeImageMime(rawMime: string): string {
  const clean = rawMime.trim().toLowerCase().split(';')[0].trim();
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

export function decodeValidatedBase64(rawBase64: string, maxBytes: number): Buffer {
  const cleaned = rawBase64.replace(/\s+/g, '');
  if (!cleaned || !BASE64_PATTERN.test(cleaned)) {
    throw new Error('INVALID_BASE64');
  }
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0) {
    throw new Error('INVALID_BASE64');
  }
  if (buffer.length > maxBytes) {
    throw new Error('FILE_TOO_LARGE');
  }
  return buffer;
}

export interface SpeechTtsInput {
  mode: 'single' | 'multi';
  text?: string;
  voice?: string;
  language?: string;
  style?: string;
  speakers?: {
    speaker: string;
    voice: string;
    style?: string;
    text: string;
  }[];
  allowMultiSpeaker: boolean;
  maxChars: number;
}

export interface SpeechTtsResult {
  audioBase64: string;
  mimeType: string;
  modelUsed: string;
  mode: 'single' | 'multi';
  latencyMs: number;
  charCount: number;
}

export async function generateSpeechTts(input: SpeechTtsInput): Promise<SpeechTtsResult> {
  const voice: TtsVoice = ALLOWED_TTS_VOICES.includes(input.voice as TtsVoice)
    ? (input.voice as TtsVoice)
    : 'Kore';
  const language =
    typeof input.language === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(input.language.trim())
      ? input.language.trim()
      : 'en-US';
  const style = typeof input.style === 'string' ? input.style.trim().slice(0, 200) : '';

  const start = Date.now();

  if (input.mode === 'multi') {
    if (!input.allowMultiSpeaker) {
      throw new Error('PRO_PLAN_REQUIRED');
    }
    const rawTurns = Array.isArray(input.speakers) ? input.speakers : [];
    const turns = rawTurns
      .map((t) => ({
        speaker: String(t.speaker || '').trim().slice(0, 40),
        voice: ALLOWED_TTS_VOICES.includes(t.voice as TtsVoice) ? (t.voice as TtsVoice) : 'Kore',
        style: String(t.style || '').trim().slice(0, 160),
        text: String(t.text || '').trim(),
      }))
      .filter((t) => t.speaker && t.text);

    if (turns.length < 2) {
      throw new Error('INVALID_MULTI_SPEAKER_INPUT');
    }

    const totalChars = turns.reduce((acc, t) => acc + t.text.length, 0);
    if (totalChars > input.maxChars) {
      throw new Error('TEXT_TOO_LONG');
    }

    const speakerVoiceMap = new Map<string, TtsVoice>();
    for (const t of turns) {
      if (!speakerVoiceMap.has(t.speaker)) {
        speakerVoiceMap.set(t.speaker, t.voice);
      }
    }
    const uniqueSpeakers = Array.from(speakerVoiceMap.entries())
      .slice(0, 2)
      .map(([speaker, spVoice]) => ({ speaker, voice: spVoice }));

    if (uniqueSpeakers.length < 2) {
      throw new Error('INVALID_MULTI_SPEAKER_INPUT');
    }

    const audioAi = getAudioClient();
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.8-flash-tts',
      input: turns.slice(0, 12).map((t) => ({
        type: 'text' as const,
        text: `${t.speaker}: ${t.text}`,
        annotations: [
          {
            type: 'speech_metadata' as const,
            speaker: t.speaker,
            ...(t.style ? { style: t.style } : {}),
          },
        ],
      })),
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: {
          speakers: uniqueSpeakers,
        },
      } as Record<string, unknown>,
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error('EMPTY_AUDIO_RESPONSE');
    }
    return {
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
      modelUsed: 'gemini-3.8-flash-tts',
      mode: 'multi',
      latencyMs: Date.now() - start,
      charCount: totalChars,
    };
  }

  // Single-speaker mode
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) {
    throw new Error('EMPTY_TTS_TEXT');
  }
  if (text.length > input.maxChars) {
    throw new Error('TEXT_TOO_LONG');
  }

  const audioAi = getAudioClient();
  const modelUsed = input.allowMultiSpeaker && style
    ? 'gemini-3.8-flash-tts'
    : 'gemini-3.8-flash-lite-tts';

  const interaction = await audioAi.interactions.create({
    model: modelUsed,
    input: [
      {
        type: 'text',
        text,
        ...(style
          ? {
              annotations: [
                {
                  type: 'speech_metadata' as const,
                  style,
                },
              ],
            }
          : {}),
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [{ language, voice }],
    } as Record<string, unknown>,
    store: false,
  });

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('EMPTY_AUDIO_RESPONSE');
  }

  return {
    audioBase64: audio.data,
    mimeType: audio.mime_type || 'audio/wav',
    modelUsed,
    mode: 'single',
    latencyMs: Date.now() - start,
    charCount: text.length,
  };
}

export interface TranscribeAudioInput {
  audioBase64: string;
  mimeType: string;
  maxSizeMb: number;
  promptHint?: string;
}

export interface TranscribeAudioResult {
  transcript: string;
  modelUsed: string;
  latencyMs: number;
  bytesProcessed: number;
}

export async function transcribeAudio(input: TranscribeAudioInput): Promise<TranscribeAudioResult> {
  const mimeType = normalizeAudioMime(input.mimeType || '');
  if (!ALLOWED_AUDIO_MIMES.has(mimeType)) {
    throw new Error('UNSUPPORTED_AUDIO_TYPE');
  }
  const buffer = decodeValidatedBase64(input.audioBase64, input.maxSizeMb * 1024 * 1024);
  const start = Date.now();
  const audioAi = getAudioClient();
  const hint = typeof input.promptHint === 'string' && input.promptHint.trim()
    ? input.promptHint.trim().slice(0, 400)
    : 'Transcribe this audio accurately with proper punctuation.';

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: buffer.toString('base64'),
        mime_type: mimeType,
      },
      {
        type: 'text',
        text: hint,
      },
    ],
    store: false,
  });

  const transcript = interaction.output_text?.trim();
  if (!transcript) {
    throw new Error('EMPTY_TRANSCRIPT');
  }

  return {
    transcript,
    modelUsed: 'gemini-3.5-transcribe',
    latencyMs: Date.now() - start,
    bytesProcessed: buffer.length,
  };
}

export interface AnalyzeImageInput {
  imageBase64: string;
  mimeType: string;
  prompt: string;
  model: 'gemini-3.5-flash-lite' | 'gemini-helium';
  maxSizeMb: number;
}

export interface AnalyzeImageResult {
  answer: string;
  modelUsed: string;
  latencyMs: number;
  bytesProcessed: number;
}

export async function analyzeImage(input: AnalyzeImageInput): Promise<AnalyzeImageResult> {
  const mimeType = normalizeImageMime(input.mimeType || '');
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    throw new Error('UNSUPPORTED_IMAGE_TYPE');
  }
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt || prompt.length > 4000) {
    throw new Error('INVALID_IMAGE_PROMPT');
  }
  const buffer = decodeValidatedBase64(input.imageBase64, input.maxSizeMb * 1024 * 1024);
  const start = Date.now();
  const visionAi = getVisionClient();

  const interaction = await visionAi.interactions.create({
    model: input.model,
    input: [
      {
        type: 'image',
        mime_type: mimeType,
        data: buffer.toString('base64'),
      },
      {
        type: 'text',
        text: prompt,
      },
    ],
    store: false,
  });

  const answer = interaction.output_text?.trim();
  if (!answer) {
    throw new Error('EMPTY_VISION_RESPONSE');
  }

  return {
    answer,
    modelUsed: input.model,
    latencyMs: Date.now() - start,
    bytesProcessed: buffer.length,
  };
}
