export type PlanTier = 'FREE' | 'PRO';

export type MultiAgentStrategyKey =
  | 'PARALLEL'
  | 'DEBATE'
  | 'SEQUENTIAL'
  | 'CONSENSUS'
  | 'RESEARCH_ASSISTED';

export interface PlanDefinition {
  tier: PlanTier;
  name: string;
  tagline: string;
  priceInr: number;
  priceLabel: string;
  cadenceLabel: string;
  dailyRequestsLimit: number;
  maxArenaModels: number;
  maxMultiAgentCount: 2 | 4 | 6 | 8;
  allowedStrategies: MultiAgentStrategyKey[];
  maxDebateRounds: number;
  maxDocSizeMb: number;
  audioTtsDailyLimit: number;
  audioTtsMaxChars: number;
  audioMultiSpeaker: boolean;
  audioTranscribeDailyLimit: number;
  audioMaxSizeMb: number;
  visionDailyLimit: number;
  visionModel: string;
  visualDailyLimit: number;
  visualMaxNodes: number;
  visualPngExport: boolean;
  imageGenDailyLimit: number;
  imageGenMaxDim: number;
  exportFormats: ('markdown' | 'json')[];
  highlights: string[];
}

export const PLAN_DEFINITIONS: Record<PlanTier, PlanDefinition> = {
  FREE: {
    tier: 'FREE',
    name: 'Free',
    tagline: 'For everyday exploration & quick comparisons',
    priceInr: 0,
    priceLabel: '₹0',
    cadenceLabel: 'forever free',
    dailyRequestsLimit: 20,
    maxArenaModels: 2,
    maxMultiAgentCount: 2,
    allowedStrategies: ['PARALLEL', 'SEQUENTIAL'],
    maxDebateRounds: 1,
    maxDocSizeMb: 5,
    audioTtsDailyLimit: 5,
    audioTtsMaxChars: 400,
    audioMultiSpeaker: false,
    audioTranscribeDailyLimit: 3,
    audioMaxSizeMb: 5,
    visionDailyLimit: 5,
    visionModel: 'gemini-3.5-flash-lite',
    visualDailyLimit: 5,
    visualMaxNodes: 6,
    visualPngExport: false,
    imageGenDailyLimit: 5,
    imageGenMaxDim: 768,
    exportFormats: ['markdown'],
    highlights: [
      '20 AI requests per day',
      'Compare up to 2 models side by side',
      '2-agent teams (Parallel & Sequential)',
      '1 debate rebuttal round',
      'Documents up to 5 MB',
      '5 free AI images/day (up to 768px) + real web photo search',
      '5 visual diagrams/charts per day (up to 6 nodes, SVG download)',
      '5 TTS audio clips/day (single speaker, 400 chars)',
      '3 audio transcriptions/day (up to 5 MB)',
      '5 vision image analyses/day',
      'Markdown conversation export',
    ],
  },
  PRO: {
    tier: 'PRO',
    name: 'Pro',
    tagline: 'Full multi-agent, voice & vision power',
    priceInr: 20,
    priceLabel: '₹20',
    cadenceLabel: 'per month (INR)',
    dailyRequestsLimit: 500,
    maxArenaModels: 4,
    maxMultiAgentCount: 8,
    allowedStrategies: ['PARALLEL', 'SEQUENTIAL', 'DEBATE', 'CONSENSUS', 'RESEARCH_ASSISTED'],
    maxDebateRounds: 2,
    maxDocSizeMb: 10,
    audioTtsDailyLimit: 100,
    audioTtsMaxChars: 4000,
    audioMultiSpeaker: true,
    audioTranscribeDailyLimit: 50,
    audioMaxSizeMb: 10,
    visionDailyLimit: 50,
    visionModel: 'gemini-helium',
    visualDailyLimit: 50,
    visualMaxNodes: 14,
    visualPngExport: true,
    imageGenDailyLimit: 50,
    imageGenMaxDim: 1024,
    exportFormats: ['markdown', 'json'],
    highlights: [
      '500 AI requests per day',
      'Compare up to 4 models side by side',
      '2, 4, 6 & 8 agent teams (all 5 strategies)',
      'Up to 2 debate rebuttal rounds',
      'Documents up to 10 MB',
      '50 AI images/day (up to 1024px HD) + real web photo search',
      '50 visual diagrams/charts per day (up to 14 nodes, SVG + PNG export)',
      '100 TTS audio clips/day + dual-speaker screenplay & Voice Design (4,000 chars)',
      '50 audio transcriptions/day (up to 10 MB)',
      '50 vision image analyses/day (Gemini Helium)',
      'Markdown & JSON conversation export',
    ],
  },
};

export const ORDERED_PLANS: PlanDefinition[] = [PLAN_DEFINITIONS.FREE, PLAN_DEFINITIONS.PRO];

export function normalizePlanTier(raw: string | undefined | null): PlanTier {
  if (!raw) return 'FREE';
  const upper = raw.toUpperCase();
  if (upper === 'PRO' || upper.startsWith('PRO ')) return 'PRO';
  return 'FREE';
}

export function getPlanDefinition(tier: PlanTier): PlanDefinition {
  return PLAN_DEFINITIONS[tier] ?? PLAN_DEFINITIONS.FREE;
}
