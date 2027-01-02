import { useState, type FormEvent } from 'react';
import {
  Crown,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Search,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { ApiError } from '../lib/apiClient';
import {
  nexoraApi,
  type ImageAspectRatio,
  type ImageStylePreset,
  type ReferenceImageHit,
} from '../lib/nexoraApi';
import { getPlanDefinition, type PlanTier } from '../lib/plans';
import type { MediaUsageState } from './UpgradeModal';

interface ImageStudioPanelProps {
  planTier: PlanTier;
  mediaUsage: MediaUsageState;
  onMediaUsageUpdate: (next: MediaUsageState) => void;
  onOpenUpgrade: () => void;
}

const STYLE_PRESETS: { id: ImageStylePreset; label: string }[] = [
  { id: 'digital-art', label: 'Digital Art' },
  { id: 'photorealistic', label: 'Photorealistic' },
  { id: 'illustration', label: 'Illustration' },
  { id: 'infographic', label: 'Diagram / Infographic' },
  { id: 'logo', label: 'Logo' },
  { id: '3d-render', label: '3D Render' },
];

const ASPECT_RATIOS: { id: ImageAspectRatio; label: string }[] = [
  { id: '1:1', label: '1:1 Square' },
  { id: '16:9', label: '16:9 Wide' },
  { id: '4:3', label: '4:3 Classic' },
  { id: '9:16', label: '9:16 Portrait' },
];

const GEN_EXAMPLES = [
  'Futuristic eco-friendly smart city in India at golden hour',
  'Minimalist geometric logo for an AI study assistant',
  'Clean isometric illustration of cloud microservices architecture',
];

const SEARCH_EXAMPLES = [
  'Solar System',
  'Human heart',
  'Taj Mahal',
  'DNA double helix',
];

export function ImageStudioPanel({
  planTier,
  mediaUsage,
  onMediaUsageUpdate,
  onOpenUpgrade,
}: ImageStudioPanelProps) {
  const plan = getPlanDefinition(planTier);
  const [mode, setMode] = useState<'generate' | 'search'>('generate');

  // --- AI Image Generator state ---
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState<ImageStylePreset>('digital-art');
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>('1:1');
  const [genLoading, setGenLoading] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genResult, setGenResult] = useState<{
    dataUrl: string;
    mimeType: string;
    providerUsed: 'pollinations' | 'ai-horde';
    width: number;
    height: number;
    latencyMs: number;
    seed: number;
  } | null>(null);

  // --- Reference Photo & Diagram Search state ---
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<ReferenceImageHit[]>([]);
  const [lastSearched, setLastSearched] = useState<string | null>(null);

  const imageGenUsed = mediaUsage.imageGenUsed ?? 0;
  const imageGenLimit = mediaUsage.imageGenLimit ?? plan.imageGenDailyLimit;

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean) {
      setGenError('Describe the image you want to generate.');
      return;
    }
    setGenError(null);
    setGenLoading(true);
    try {
      const res = await nexoraApi.generateFreeImage({
        prompt: clean,
        style,
        aspectRatio,
      });
      setGenResult({
        dataUrl: `data:${res.mimeType};base64,${res.imageBase64}`,
        mimeType: res.mimeType,
        providerUsed: res.providerUsed,
        width: res.width,
        height: res.height,
        latencyMs: res.latencyMs,
        seed: res.seed,
      });
      if (res.mediaUsage) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setGenError(
        err instanceof ApiError
          ? err.message
          : 'Free AI image generators are busy right now. Try Real Photo Search or retry in a moment.'
      );
    } finally {
      setGenLoading(false);
    }
  };

  const runSearch = async (queryText: string) => {
    const clean = queryText.trim();
    if (!clean) {
      setSearchError('Enter a topic to find real photos and diagrams.');
      return;
    }
    setSearchError(null);
    setSearchLoading(true);
    setLastSearched(clean);
    try {
      const res = await nexoraApi.searchReferenceImages({ query: clean, limit: 6 });
      setSearchHits(res.hits ?? []);
      if (!res.hits || res.hits.length === 0) {
        setSearchError(`No Wikimedia/Wikipedia images found for "${clean}". Try a broader topic.`);
      }
    } catch (err) {
      setSearchError(
        err instanceof ApiError
          ? err.message
          : 'Unable to fetch reference images right now.'
      );
    } finally {
      setSearchLoading(false);
    }
  };

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(searchQuery);
  };

  const handleDownloadGenerated = () => {
    if (!genResult) return;
    const ext =
      genResult.mimeType === 'image/png'
        ? 'png'
        : genResult.mimeType === 'image/webp'
        ? 'webp'
        : 'jpg';
    const a = document.createElement('a');
    a.href = genResult.dataUrl;
    a.download = `nexora-ai-image-${genResult.seed}.${ext}`;
    a.click();
  };

  return (
    <div className="space-y-5">
      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
          <button
            type="button"
            onClick={() => setMode('generate')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              mode === 'generate'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            AI Image Generator (Free)
          </button>
          <button
            type="button"
            onClick={() => setMode('search')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              mode === 'search'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Real Photos & Diagrams (Instant)
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>
            Daily AI Images: <strong className="text-slate-900 dark:text-slate-100">{imageGenUsed} / {imageGenLimit}</strong> · Up to {plan.imageGenMaxDim}px
          </span>
          {planTier === 'FREE' && (
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
            >
              <Crown className="w-3 h-3" />
              Pro 50/day
            </button>
          )}
        </div>
      </div>

      {mode === 'generate' ? (
        <form
          onSubmit={handleGenerate}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
        >
          <div className="space-y-2">
            <label htmlFor="img-gen-prompt" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Image Prompt
            </label>
            <textarea
              id="img-gen-prompt"
              rows={3}
              maxLength={600}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the image you want to create (e.g. A glowing neural network floating over a modern study desk, warm lighting)..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-slate-100 resize-y"
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Try:</span>
              {GEN_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setPrompt(ex)}
                  className="px-2.5 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                >
                  {ex.slice(0, 42)}...
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">Style Preset</span>
              <div className="flex flex-wrap gap-1.5">
                {STYLE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setStyle(p.id)}
                    className={`px-2.5 py-1.5 text-xs rounded-md border transition-colors cursor-pointer ${
                      style === p.id
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-medium'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">Aspect Ratio</span>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_RATIOS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setAspectRatio(r.id)}
                    className={`px-2.5 py-1.5 text-xs rounded-md border transition-colors cursor-pointer ${
                      aspectRatio === r.id
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-medium'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {genError && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
              <span>{genError}</span>
              <button
                type="button"
                onClick={() => {
                  setMode('search');
                  if (prompt.trim()) {
                    setSearchQuery(prompt.trim().slice(0, 60));
                    void runSearch(prompt.trim().slice(0, 60));
                  }
                }}
                className="px-2.5 py-1 rounded border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
              >
                Try Photo Search Instead
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Free engine: Pollinations AI with automatic AI Horde Stable Diffusion fallback (zero paid API key needed).
            </span>
            <button
              type="submit"
              disabled={genLoading}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
            >
              {genLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {genLoading ? 'Generating (may take 10–40s)...' : 'Generate Free Image'}
            </button>
          </div>

          {genResult && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-emerald-700 dark:text-emerald-300">
                  Generated via {genResult.providerUsed === 'pollinations' ? 'Pollinations Free' : 'AI Horde SD'} · {genResult.width}×{genResult.height} · {(genResult.latencyMs / 1000).toFixed(1)}s
                </span>
                <button
                  type="button"
                  onClick={handleDownloadGenerated}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Image
                </button>
              </div>
              <div className="flex justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2">
                <img
                  src={genResult.dataUrl}
                  alt={prompt || 'Generated AI image'}
                  className="max-h-[480px] rounded object-contain"
                />
              </div>
            </div>
          )}
        </form>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5">
          <form onSubmit={handleSearch} className="space-y-3">
            <label htmlFor="img-search-input" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Search Real Photos, Maps & Scientific Diagrams (Wikimedia / Wikipedia)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="img-search-input"
                type="text"
                maxLength={120}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="e.g. Solar System, Human heart, Photosynthesis, Eiffel Tower..."
                className="flex-1 h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={searchLoading}
                className="inline-flex items-center justify-center gap-2 px-5 h-10 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer shrink-0"
              >
                {searchLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Search Images
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Try:</span>
              {SEARCH_EXAMPLES.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => {
                    setSearchQuery(topic);
                    void runSearch(topic);
                  }}
                  className="px-2.5 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                >
                  {topic}
                </button>
              ))}
            </div>
          </form>

          {searchError && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300">
              {searchError}
            </div>
          )}

          {searchHits.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Showing {searchHits.length} real reference image{searchHits.length === 1 ? '' : 's'} for <strong>{lastSearched}</strong> (Wikimedia / Wikipedia)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {searchHits.map((hit) => (
                  <div
                    key={`${hit.title}-${hit.pageUrl}`}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 overflow-hidden flex flex-col"
                  >
                    <div className="h-44 bg-white dark:bg-slate-900 flex items-center justify-center p-2 border-b border-slate-200 dark:border-slate-800">
                      <img
                        src={hit.thumbnailUrl}
                        alt={hit.title}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain rounded"
                      />
                    </div>
                    <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">
                          {hit.title}
                        </h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5">
                          {hit.description}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                        <a
                          href={hit.fullImageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                        >
                          <ImageIcon className="w-3 h-3" />
                          Full Image
                        </a>
                        <a
                          href={hit.pageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                        >
                          Source
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
