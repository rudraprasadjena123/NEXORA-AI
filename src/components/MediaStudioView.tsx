import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Crown,
  Download,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mic,
  Sparkles,
  Square,
  UploadCloud,
  Volume2,
  Wand2,
} from 'lucide-react';
import { ApiError } from '../lib/apiClient';
import { nexoraApi } from '../lib/nexoraApi';
import { getPlanDefinition, type PlanTier } from '../lib/plans';
import { FormattedResponse } from './FormattedResponse';
import { VisualExplanationPanel } from './VisualExplanationPanel';
import { ImageStudioPanel } from './ImageStudioPanel';
import type { MediaUsageState } from './UpgradeModal';

interface MediaStudioViewProps {
  planTier: PlanTier;
  mediaUsage: MediaUsageState;
  onMediaUsageUpdate: (next: MediaUsageState) => void;
  onOpenUpgrade: () => void;
}

const VOICES = [
  { id: 'Kore', label: 'Kore (Clear, balanced)' },
  { id: 'Puck', label: 'Puck (Bright, energetic)' },
  { id: 'Charon', label: 'Charon (Calm, deep)' },
  { id: 'Fenrir', label: 'Fenrir (Bold, resonant)' },
  { id: 'Zephyr', label: 'Zephyr (Warm, gentle)' },
] as const;

const LANGUAGES = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi (India)' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'ja-JP', label: 'Japanese' },
];

export function MediaStudioView({
  planTier,
  mediaUsage,
  onMediaUsageUpdate,
  onOpenUpgrade,
}: MediaStudioViewProps) {
  const plan = getPlanDefinition(planTier);
  const [tab, setTab] = useState<'imagegen' | 'visualize' | 'tts' | 'transcribe' | 'vision'>('imagegen');

  // --- TTS State ---
  const [ttsMode, setTtsMode] = useState<'single' | 'multi'>('single');
  const [ttsText, setTtsText] = useState('');
  const [voice, setVoice] = useState<string>('Kore');
  const [language, setLanguage] = useState<string>('en-IN');
  const [style, setStyle] = useState<string>('');
  const [speakerA, setSpeakerA] = useState({
    speaker: 'Alex',
    voice: 'Puck',
    style: 'Enthusiastic podcast host',
    text: 'Welcome back! Today we are comparing multi-agent AI teams.',
  });
  const [speakerB, setSpeakerB] = useState({
    speaker: 'Priya',
    voice: 'Kore',
    style: 'Analytical co-host',
    text: 'That is right, and pairing models with speech output makes workflows so much faster.',
  });
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [ttsResult, setTtsResult] = useState<{
    audioUrl: string;
    modelUsed: string;
    latencyMs: number;
    mimeType: string;
  } | null>(null);

  // --- Transcribe State ---
  const audioInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [audioFileMeta, setAudioFileMeta] = useState<{ name: string; mimeType: string; base64: string; sizeMb: number } | null>(null);
  const [transcribeHint, setTranscribeHint] = useState('');
  const [transcribeLoading, setTranscribeLoading] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [transcriptResult, setTranscriptResult] = useState<{
    transcript: string;
    modelUsed: string;
    latencyMs: number;
  } | null>(null);
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  // --- Vision / Image Analysis State ---
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [imageFileMeta, setImageFileMeta] = useState<{ name: string; mimeType: string; base64: string; dataUrl: string; sizeMb: number } | null>(null);
  const [visionPrompt, setVisionPrompt] = useState('Describe this image in detail and extract any readable text.');
  const [visionLoading, setVisionLoading] = useState(false);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [visionResult, setVisionResult] = useState<{
    answer: string;
    modelUsed: string;
    latencyMs: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (ttsResult?.audioUrl) {
        URL.revokeObjectURL(ttsResult.audioUrl);
      }
    };
  }, [ttsResult?.audioUrl]);

  useEffect(() => {
    if (!plan.audioMultiSpeaker && ttsMode === 'multi') {
      setTtsMode('single');
    }
  }, [plan.audioMultiSpeaker, ttsMode]);

  const handleGenerateSpeech = async (e: FormEvent) => {
    e.preventDefault();
    setTtsError(null);
    if (ttsMode === 'multi' && !plan.audioMultiSpeaker) {
      onOpenUpgrade();
      return;
    }
    if (ttsMode === 'single' && !ttsText.trim()) {
      setTtsError('Enter some text to generate speech audio.');
      return;
    }
    setTtsLoading(true);
    try {
      const res = await nexoraApi.generateSpeech({
        mode: ttsMode,
        text: ttsMode === 'single' ? ttsText.trim() : undefined,
        voice,
        language,
        style: style.trim() || undefined,
        speakers: ttsMode === 'multi' ? [speakerA, speakerB] : undefined,
      });

      const byteStr = atob(res.audioBase64);
      const bytes = new Uint8Array(byteStr.length);
      for (let i = 0; i < byteStr.length; i += 1) {
        bytes[i] = byteStr.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
      const audioUrl = URL.createObjectURL(blob);

      setTtsResult((prev) => {
        if (prev?.audioUrl) URL.revokeObjectURL(prev.audioUrl);
        return {
          audioUrl,
          modelUsed: res.modelUsed,
          latencyMs: res.latencyMs,
          mimeType: res.mimeType || 'audio/wav',
        };
      });
      if (res.mediaUsage) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setTtsError(err instanceof ApiError ? err.message : 'Unable to generate speech audio.');
    } finally {
      setTtsLoading(false);
    }
  };

  const handleAudioFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    setTranscribeError(null);
    setTranscriptResult(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const sizeMb = file.size / (1024 * 1024);
    if (sizeMb > plan.audioMaxSizeMb) {
      setTranscribeError(
        `${plan.name} plan supports audio files up to ${plan.audioMaxSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB uploads.`
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const str = typeof reader.result === 'string' ? reader.result : '';
      const base64 = str.includes(',') ? str.split(',')[1] : str;
      setAudioFileMeta({
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        base64,
        sizeMb,
      });
    };
    reader.readAsDataURL(file);
  };

  const toggleRecording = async () => {
    setTranscribeError(null);
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      recordChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordChunksRef.current, { type: mimeType });
        const reader = new FileReader();
        reader.onload = () => {
          const str = typeof reader.result === 'string' ? reader.result : '';
          const base64 = str.includes(',') ? str.split(',')[1] : str;
          setAudioFileMeta({
            name: `recording-${Date.now()}.${mimeType.includes('webm') ? 'webm' : 'm4a'}`,
            mimeType,
            base64,
            sizeMb: blob.size / (1024 * 1024),
          });
        };
        reader.readAsDataURL(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setTranscribeError('Microphone access denied or unavailable. You can upload an audio file instead.');
    }
  };

  const handleTranscribe = async (e: FormEvent) => {
    e.preventDefault();
    if (!audioFileMeta) {
      setTranscribeError('Upload or record an audio file first.');
      return;
    }
    setTranscribeError(null);
    setTranscribeLoading(true);
    try {
      const res = await nexoraApi.transcribeAudio({
        audioBase64: audioFileMeta.base64,
        mimeType: audioFileMeta.mimeType,
        promptHint: transcribeHint.trim() || undefined,
      });
      setTranscriptResult({
        transcript: res.transcript,
        modelUsed: res.modelUsed,
        latencyMs: res.latencyMs,
      });
      if (res.mediaUsage) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setTranscribeError(err instanceof ApiError ? err.message : 'Unable to transcribe audio.');
    } finally {
      setTranscribeLoading(false);
    }
  };

  const handleImageFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    setVisionError(null);
    setVisionResult(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const sizeMb = file.size / (1024 * 1024);
    if (sizeMb > plan.maxDocSizeMb) {
      setVisionError(
        `${plan.name} plan supports images up to ${plan.maxDocSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB uploads.`
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      setImageFileMeta({
        name: file.name,
        mimeType: file.type || 'image/png',
        base64,
        dataUrl,
        sizeMb,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyzeImage = async (e: FormEvent) => {
    e.preventDefault();
    if (!imageFileMeta) {
      setVisionError('Upload an image first.');
      return;
    }
    if (!visionPrompt.trim()) {
      setVisionError('Enter a question or instruction for the image.');
      return;
    }
    setVisionError(null);
    setVisionLoading(true);
    try {
      const res = await nexoraApi.analyzeImage({
        imageBase64: imageFileMeta.base64,
        mimeType: imageFileMeta.mimeType,
        prompt: visionPrompt.trim(),
      });
      setVisionResult({
        answer: res.answer,
        modelUsed: res.modelUsed,
        latencyMs: res.latencyMs,
      });
      if (res.mediaUsage) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setVisionError(err instanceof ApiError ? err.message : 'Unable to analyze image.');
    } finally {
      setVisionLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Visual, Audio & Vision Studio
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Visual Diagrams, Speech & Image Analysis
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Generate interactive diagrams, flowcharts, and charts, synthesize natural WAV speech, transcribe recordings, and analyze images.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenUpgrade}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 shrink-0 cursor-pointer"
        >
          <Crown className="w-3.5 h-3.5" />
          {planTier === 'PRO' ? 'Pro Plan Active (₹20/mo)' : 'Upgrade to Pro (₹20/mo)'}
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80 w-fit">
        {(
          [
            { key: 'imagegen', label: 'AI Images & Photos', icon: Wand2, count: `${mediaUsage.imageGenUsed ?? 0}/${mediaUsage.imageGenLimit ?? plan.imageGenDailyLimit}` },
            { key: 'visualize', label: 'Visual Explanations', icon: Sparkles, count: `${mediaUsage.visualUsed ?? 0}/${mediaUsage.visualLimit ?? plan.visualDailyLimit}` },
            { key: 'tts', label: 'Text-to-Speech (Audio)', icon: Volume2, count: `${mediaUsage.ttsUsed}/${mediaUsage.ttsLimit}` },
            { key: 'transcribe', label: 'Transcribe Audio', icon: Mic, count: `${mediaUsage.transcribeUsed}/${mediaUsage.transcribeLimit}` },
            { key: 'vision', label: 'Image Analysis & OCR', icon: ImageIcon, count: `${mediaUsage.visionUsed}/${mediaUsage.visionLimit}` },
          ] as const
        ).map(({ key, label, icon: Icon, count }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              tab === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">{count}</span>
          </button>
        ))}
      </div>

      {/* TAB: Free AI Image Generator & Reference Photo Search */}
      {tab === 'imagegen' && (
        <ImageStudioPanel
          planTier={planTier}
          mediaUsage={mediaUsage}
          onMediaUsageUpdate={onMediaUsageUpdate}
          onOpenUpgrade={onOpenUpgrade}
        />
      )}

      {/* TAB 0: Interactive Visual Explanations */}
      {tab === 'visualize' && (
        <VisualExplanationPanel
          planTier={planTier}
          mediaUsage={mediaUsage}
          onMediaUsageUpdate={onMediaUsageUpdate}
          onOpenUpgrade={onOpenUpgrade}
        />
      )}

      {/* TAB 1: Text-to-Speech */}
      {tab === 'tts' && (
        <form
          onSubmit={handleGenerateSpeech}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setTtsMode('single')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                  ttsMode === 'single'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Single Speaker
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!plan.audioMultiSpeaker) {
                    onOpenUpgrade();
                    return;
                  }
                  setTtsMode('multi');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                  ttsMode === 'multi'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {!plan.audioMultiSpeaker && <Lock className="w-3 h-3" />}
                Dual-Speaker Screenplay
                {!plan.audioMultiSpeaker && <span className="text-[10px] opacity-80">(Pro)</span>}
              </button>
            </div>

            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Daily TTS: <strong>{mediaUsage.ttsUsed} / {mediaUsage.ttsLimit}</strong> · Max {plan.audioTtsMaxChars.toLocaleString()} chars
            </div>
          </div>

          {ttsMode === 'single' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="tts-voice" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Voice
                  </label>
                  <select
                    id="tts-voice"
                    value={voice}
                    onChange={(e) => setVoice(e.target.value)}
                    className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                  >
                    {VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="tts-lang" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Language
                  </label>
                  <select
                    id="tts-lang"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="tts-style" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Speaking Style (optional)
                  </label>
                  <input
                    id="tts-style"
                    type="text"
                    maxLength={200}
                    value={style}
                    onChange={(e) => setStyle(e.target.value)}
                    placeholder="e.g. Clear news anchor"
                    className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="tts-text" className="font-medium text-slate-700 dark:text-slate-300">
                    Text to Speak
                  </label>
                  <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {ttsText.length} / {plan.audioTtsMaxChars}
                  </span>
                </div>
                <textarea
                  id="tts-text"
                  rows={4}
                  maxLength={plan.audioTtsMaxChars}
                  value={ttsText}
                  onChange={(e) => setTtsText(e.target.value)}
                  placeholder="Enter text in English, Hindi, or another supported language to synthesize studio-quality 24kHz WAV speech..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 p-3.5 text-sm resize-y"
                />
              </div>
            </>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[
                { label: 'Speaker 1', data: speakerA, setData: setSpeakerA },
                { label: 'Speaker 2', data: speakerB, setData: setSpeakerB },
              ].map(({ label, data, setData }) => (
                <div
                  key={label}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-4 space-y-3"
                >
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">{label}</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={data.speaker}
                      onChange={(e) => setData({ ...data, speaker: e.target.value })}
                      placeholder="Name"
                      className="h-9 px-2.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                    />
                    <select
                      value={data.voice}
                      onChange={(e) => setData({ ...data, voice: e.target.value })}
                      className="h-9 px-2.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                    >
                      {VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.id}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="text"
                    value={data.style}
                    onChange={(e) => setData({ ...data, style: e.target.value })}
                    placeholder="Persona / emotion"
                    className="w-full h-9 px-2.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                  />
                  <textarea
                    rows={3}
                    value={data.text}
                    onChange={(e) => setData({ ...data, text: e.target.value })}
                    placeholder="Dialogue line (supports <laugh>, <breath>, |yeah|)"
                    className="w-full p-2.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
                  />
                </div>
              ))}
            </div>
          )}

          {ttsError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
              {ttsError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Model: <code className="font-mono">{ttsMode === 'multi' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts'}</code> · 24kHz WAV output
            </span>
            <button
              type="submit"
              disabled={ttsLoading}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
            >
              {ttsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
              Generate Audio
            </button>
          </div>

          {ttsResult && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-emerald-800 dark:text-emerald-300">
                  Generated via {ttsResult.modelUsed} ({ttsResult.latencyMs} ms)
                </span>
                <a
                  href={ttsResult.audioUrl}
                  download={`nexora-speech-${Date.now()}.wav`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download WAV
                </a>
              </div>
              <audio controls src={ttsResult.audioUrl} className="w-full" />
            </div>
          )}
        </form>
      )}

      {/* TAB 2: Audio Transcription */}
      {tab === 'transcribe' && (
        <form
          onSubmit={handleTranscribe}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Upload MP3, WAV, WebM, OGG, M4A, or AAC (max {plan.audioMaxSizeMb} MB) or record live.</span>
            <span className="tabular-nums">Daily: <strong>{mediaUsage.transcribeUsed} / {mediaUsage.transcribeLimit}</strong></span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*"
              onChange={handleAudioFileSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => audioInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <UploadCloud className="w-4 h-4" />
              Choose Audio File
            </button>
            <button
              type="button"
              onClick={() => void toggleRecording()}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg cursor-pointer ${
                recording
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : 'border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {recording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-4 h-4" />}
              {recording ? 'Stop Recording' : 'Record Microphone'}
            </button>
            {audioFileMeta && (
              <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                {audioFileMeta.name} ({audioFileMeta.sizeMb.toFixed(2)} MB)
              </span>
            )}
          </div>

          <input
            type="text"
            value={transcribeHint}
            onChange={(e) => setTranscribeHint(e.target.value)}
            placeholder="Optional instruction (e.g. Transcribe and format as bullet points, or detect Hindi/English)"
            className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
          />

          {transcribeError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
              {transcribeError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={transcribeLoading || !audioFileMeta}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
            >
              {transcribeLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
              Transcribe with Gemini
            </button>
          </div>

          {transcriptResult && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{transcriptResult.modelUsed} · {transcriptResult.latencyMs} ms</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(transcriptResult.transcript).catch(() => {});
                    setCopiedTranscript(true);
                    setTimeout(() => setCopiedTranscript(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedTranscript ? 'Copied' : 'Copy'}
                </button>
              </div>
              <FormattedResponse content={transcriptResult.transcript} />
            </div>
          )}
        </form>
      )}

      {/* TAB 3: Image Analysis & Honest Image Generation Notice */}
      {tab === 'vision' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/25 p-4 flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
            <div className="text-xs text-indigo-900 dark:text-indigo-200 space-y-1">
              <div className="font-semibold">Need to generate or fetch an image instead of analyzing one?</div>
              <p>
                Switch to the{' '}
                <button
                  type="button"
                  onClick={() => setTab('imagegen')}
                  className="underline font-semibold cursor-pointer"
                >
                  AI Images &amp; Photos
                </button>{' '}
                tab to generate free AI images (Pollinations + AI Horde) or search real Wikimedia/Wikipedia photos and diagrams instantly. Paid Gemini image models (<code className="font-mono">gemini-3.1-flash-lite-image</code>) remain optional if you ever add a billing-enabled key in <strong>Settings &gt; Secrets</strong>.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleAnalyzeImage}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>Analyze PNG, JPEG, WebP, or GIF using <code className="font-mono">{plan.visionModel}</code> (max {plan.maxDocSizeMb} MB).</span>
              <span className="tabular-nums">Daily: <strong>{mediaUsage.visionUsed} / {mediaUsage.visionLimit}</strong></span>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleImageFileSelected}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <UploadCloud className="w-4 h-4" />
                Upload Image
              </button>
              {imageFileMeta && (
                <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  {imageFileMeta.name} ({imageFileMeta.sizeMb.toFixed(2)} MB)
                </span>
              )}
            </div>

            {imageFileMeta && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 flex justify-center">
                <img
                  src={imageFileMeta.dataUrl}
                  alt="Uploaded preview"
                  className="max-h-72 rounded object-contain"
                />
              </div>
            )}

            <textarea
              rows={3}
              value={visionPrompt}
              onChange={(e) => setVisionPrompt(e.target.value)}
              placeholder="Ask anything about the uploaded image (e.g. Extract text, explain diagram, critique UI layout)..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 p-3 text-sm"
            />

            {visionError && (
              <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
                {visionError}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={visionLoading || !imageFileMeta}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
              >
                {visionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                Analyze Image
              </button>
            </div>

            {visionResult && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-2">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Analyzed via {visionResult.modelUsed} · {visionResult.latencyMs} ms
                </div>
                <FormattedResponse content={visionResult.answer} />
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
