export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3';
export type ImageStylePreset =
  | 'photorealistic'
  | 'digital-art'
  | 'illustration'
  | 'infographic'
  | 'logo'
  | '3d-render';

export interface GenerateFreeImageInput {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  style?: ImageStylePreset;
  seed?: number;
  maxDimension: number; // 768 on Free, 1024 on Pro
}

export interface GenerateFreeImageResult {
  imageBase64: string;
  mimeType: string;
  providerUsed: 'pollinations' | 'ai-horde';
  width: number;
  height: number;
  latencyMs: number;
  seed: number;
  enhancedPrompt: string;
}

export interface ReferenceImageHit {
  title: string;
  description: string;
  thumbnailUrl: string;
  fullImageUrl: string;
  pageUrl: string;
  source: 'Wikimedia / Wikipedia';
}

const STYLE_SUFFIX: Record<ImageStylePreset, string> = {
  photorealistic: 'ultra detailed photography, natural lighting, sharp focus, 8k',
  'digital-art': 'vibrant digital artwork, cinematic lighting, clean composition',
  illustration: 'clean editorial vector illustration, crisp lines, balanced palette',
  infographic: 'clean educational diagram, labeled visual infographic style, crisp white background, clear hierarchy',
  logo: 'minimalist modern flat logo design, clean geometric emblem, centered on solid background',
  '3d-render': 'sleek 3D octane render, soft studio lighting, smooth materials, high detail',
};

export function resolveDimensions(
  aspectRatio: ImageAspectRatio,
  maxDimension: number
): { width: number; height: number } {
  const cap = Math.max(512, Math.min(1024, Math.floor(maxDimension / 64) * 64));
  if (aspectRatio === '16:9') {
    return { width: cap, height: Math.max(512, Math.round((cap * 9) / 16 / 64) * 64) };
  }
  if (aspectRatio === '9:16') {
    return { width: Math.max(512, Math.round((cap * 9) / 16 / 64) * 64), height: cap };
  }
  if (aspectRatio === '4:3') {
    return { width: cap, height: Math.max(512, Math.round((cap * 3) / 4 / 64) * 64) };
  }
  return { width: cap, height: cap };
}

export function detectImageMime(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function isAllowedHttpsImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    // Block private/loopback/metadata targets
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function tryPollinations(
  enhancedPrompt: string,
  width: number,
  height: number,
  seed: number
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(enhancedPrompt)}?width=${width}&height=${height}&nologo=true&seed=${seed}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'image/*' },
      signal: AbortSignal.timeout(18_000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024 || buf.length > 10 * 1024 * 1024) return null;
    const mimeType = detectImageMime(buf);
    if (!mimeType) return null;
    return { buffer: buf, mimeType };
  } catch {
    return null;
  }
}

async function tryAiHorde(
  enhancedPrompt: string,
  width: number,
  height: number,
  seed: number
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  // AI Horde anonymous community dimensions must be multiples of 64 (max 576 without kudos on some workers, 512x512 always fast)
  const hw = Math.min(512, Math.max(384, Math.round(width / 64) * 64));
  const hh = Math.min(512, Math.max(384, Math.round(height / 64) * 64));
  try {
    const submitRes = await fetch('https://stablehorde.net/api/v2/generate/async', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: '0000000000',
        'Client-Agent': 'NexoraAI:1.0:community',
      },
      body: JSON.stringify({
        prompt: enhancedPrompt,
        params: {
          sampler_name: 'k_euler_a',
          cfg_scale: 7,
          steps: 20,
          width: hw,
          height: hh,
          seed: String(seed),
          n: 1,
        },
        nsfw: false,
        censor_nsfw: true,
        r2: true,
        shared: false,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!submitRes.ok) return null;
    const submitJson = (await submitRes.json()) as { id?: string };
    const jobId = submitJson.id;
    if (!jobId) return null;

    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500));
      const checkRes = await fetch(`https://stablehorde.net/api/v2/generate/check/${encodeURIComponent(jobId)}`, {
        headers: { 'Client-Agent': 'NexoraAI:1.0:community' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!checkRes.ok) continue;
      const checkJson = (await checkRes.json()) as { done?: boolean; faulted?: boolean };
      if (checkJson.faulted) return null;
      if (checkJson.done) {
        const statusRes = await fetch(`https://stablehorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`, {
          headers: { 'Client-Agent': 'NexoraAI:1.0:community' },
          signal: AbortSignal.timeout(10_000),
        });
        if (!statusRes.ok) return null;
        const statusJson = (await statusRes.json()) as {
          generations?: { img?: string; censored?: boolean }[];
        };
        const gen = statusJson.generations?.[0];
        if (!gen?.img || gen.censored) return null;

        if (gen.img.startsWith('https://') && isAllowedHttpsImageUrl(gen.img)) {
          const imgRes = await fetch(gen.img, { signal: AbortSignal.timeout(12_000) });
          if (!imgRes.ok) return null;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          const mimeType = detectImageMime(buf);
          return mimeType ? { buffer: buf, mimeType } : null;
        }
        // Fallback if inline base64 webp returned
        const buf = Buffer.from(gen.img, 'base64');
        const mimeType = detectImageMime(buf);
        return mimeType ? { buffer: buf, mimeType } : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function generateFreeImage(
  input: GenerateFreeImageInput
): Promise<GenerateFreeImageResult> {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 600) {
    throw new Error('INVALID_IMAGE_PROMPT');
  }
  const aspectRatio: ImageAspectRatio =
    input.aspectRatio === '16:9' || input.aspectRatio === '9:16' || input.aspectRatio === '4:3'
      ? input.aspectRatio
      : '1:1';
  const style: ImageStylePreset =
    input.style && input.style in STYLE_SUFFIX ? input.style : 'digital-art';
  const seed =
    typeof input.seed === 'number' && Number.isFinite(input.seed) && input.seed >= 0
      ? Math.floor(input.seed) % 999_999
      : Math.floor(Math.random() * 999_999);

  const { width, height } = resolveDimensions(aspectRatio, input.maxDimension);
  const enhancedPrompt = `${prompt}, ${STYLE_SUFFIX[style]}`;
  const start = Date.now();

  const pollinationsResult = await tryPollinations(enhancedPrompt, width, height, seed);
  if (pollinationsResult) {
    return {
      imageBase64: pollinationsResult.buffer.toString('base64'),
      mimeType: pollinationsResult.mimeType,
      providerUsed: 'pollinations',
      width,
      height,
      latencyMs: Date.now() - start,
      seed,
      enhancedPrompt,
    };
  }

  const hordeResult = await tryAiHorde(enhancedPrompt, width, height, seed);
  if (hordeResult) {
    return {
      imageBase64: hordeResult.buffer.toString('base64'),
      mimeType: hordeResult.mimeType,
      providerUsed: 'ai-horde',
      width: Math.min(512, width),
      height: Math.min(512, height),
      latencyMs: Date.now() - start,
      seed,
      enhancedPrompt,
    };
  }

  throw new Error('FREE_IMAGE_PROVIDERS_BUSY');
}

export async function searchReferenceImages(
  query: string,
  limit = 6
): Promise<ReferenceImageHit[]> {
  const clean = query.trim().slice(0, 120);
  if (!clean) {
    throw new Error('INVALID_SEARCH_QUERY');
  }

  const safeLimit = Math.max(1, Math.min(8, Math.round(limit)));
  const openSearchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(clean)}&limit=${safeLimit + 2}&namespace=0&format=json`;
  const osRes = await fetch(openSearchUrl, {
    headers: { 'User-Agent': 'NexoraAI/1.0 (https://nexora.ai)' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!osRes.ok) {
    throw new Error('IMAGE_SEARCH_FAILED');
  }
  const osJson = (await osRes.json()) as [string, string[]];
  const titles = Array.isArray(osJson[1]) ? osJson[1].slice(0, safeLimit + 2) : [];
  if (titles.length === 0) return [];

  const settled = await Promise.allSettled(
    titles.map(async (title): Promise<ReferenceImageHit | null> => {
      const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      const r = await fetch(sumUrl, {
        headers: { 'User-Agent': 'NexoraAI/1.0 (https://nexora.ai)' },
        signal: AbortSignal.timeout(6_000),
      });
      if (!r.ok) return null;
      const data = (await r.json()) as {
        title?: string;
        description?: string;
        thumbnail?: { source?: string };
        originalimage?: { source?: string };
        content_urls?: { desktop?: { page?: string } };
      };
      const thumb = data.thumbnail?.source;
      const full = data.originalimage?.source || thumb;
      if (!thumb || !full || !isAllowedHttpsImageUrl(thumb) || !isAllowedHttpsImageUrl(full)) {
        return null;
      }
      const pageUrl = data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      return {
        title: data.title || title,
        description: data.description || 'Wikimedia / Wikipedia reference image',
        thumbnailUrl: thumb,
        fullImageUrl: full,
        pageUrl: isAllowedHttpsImageUrl(pageUrl) ? pageUrl : 'https://en.wikipedia.org',
        source: 'Wikimedia / Wikipedia',
      };
    })
  );

  const hits: ReferenceImageHit[] = [];
  for (const item of settled) {
    if (item.status === 'fulfilled' && item.value) {
      hits.push(item.value);
      if (hits.length >= safeLimit) break;
    }
  }
  return hits;
}
