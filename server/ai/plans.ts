export type PlanTier = 'FREE' | 'PRO';

export type MultiAgentStrategyKey =
  | 'PARALLEL'
  | 'DEBATE'
  | 'SEQUENTIAL'
  | 'CONSENSUS'
  | 'RESEARCH_ASSISTED';

export interface ServerPlanDefinition {
  tier: PlanTier;
  name: string;
  priceInr: number;
  amountPaise: number;
  currency: 'INR';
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
  visionModel: 'gemini-3.5-flash-lite' | 'gemini-helium';
  visualDailyLimit: number;
  visualMaxNodes: number;
  visualPngExport: boolean;
  imageGenDailyLimit: number;
  imageGenMaxDim: number;
  exportFormats: ('markdown' | 'json')[];
}

export const SERVER_PLANS: Record<PlanTier, ServerPlanDefinition> = {
  FREE: {
    tier: 'FREE',
    name: 'Free',
    priceInr: 0,
    amountPaise: 0,
    currency: 'INR',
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
  },
  PRO: {
    tier: 'PRO',
    name: 'Pro',
    priceInr: 20,
    amountPaise: 2000,
    currency: 'INR',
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
  },
};

export interface MediaDailyUsage {
  dayKey: string;
  ttsUsed: number;
  transcribeUsed: number;
  visionUsed: number;
  visualUsed: number;
  imageGenUsed: number;
}

export interface SubscriptionRecord {
  paymentId: string;
  orderId: string;
  activatedAt: string;
  expiresAt: string;
  amountInr: number;
}

export class PlanQuotaManager {
  private currentTier: PlanTier = 'FREE';
  private billingMode: 'free' | 'preview-pro' | 'razorpay-active' = 'free';
  private lastSubscription: SubscriptionRecord | null = null;
  private mediaUsage: MediaDailyUsage = {
    dayKey: new Date().toISOString().slice(0, 10),
    ttsUsed: 0,
    transcribeUsed: 0,
    visionUsed: 0,
    visualUsed: 0,
    imageGenUsed: 0,
  };

  private resetIfNewDay() {
    const today = new Date().toISOString().slice(0, 10);
    if (this.mediaUsage.dayKey !== today) {
      this.mediaUsage = {
        dayKey: today,
        ttsUsed: 0,
        transcribeUsed: 0,
        visionUsed: 0,
        visualUsed: 0,
        imageGenUsed: 0,
      };
    }
  }

  getTier(): PlanTier {
    return this.currentTier;
  }

  getBillingMode(): 'free' | 'preview-pro' | 'razorpay-active' {
    return this.billingMode;
  }

  getActivePlan(): ServerPlanDefinition {
    return SERVER_PLANS[this.currentTier];
  }

  isRazorpayConfigured(): boolean {
    const clean = (v?: string) => (v ?? '').trim().replace(/^['"]|['"]$/g, '').trim();
    return Boolean(clean(process.env.RAZORPAY_KEY_ID) && clean(process.env.RAZORPAY_KEY_SECRET));
  }

  isWebhookConfigured(): boolean {
    const clean = (v?: string) => (v ?? '').trim().replace(/^['"]|['"]$/g, '').trim();
    return Boolean(clean(process.env.RAZORPAY_WEBHOOK_SECRET));
  }

  getSubscription(): SubscriptionRecord | null {
    return this.lastSubscription;
  }

  activatePro(mode: 'preview-pro' | 'razorpay-active', meta?: { paymentId: string; orderId: string }) {
    this.currentTier = 'PRO';
    this.billingMode = mode;
    if (mode === 'razorpay-active' && meta) {
      const now = new Date();
      const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      this.lastSubscription = {
        paymentId: meta.paymentId,
        orderId: meta.orderId,
        activatedAt: now.toISOString(),
        expiresAt: expires.toISOString(),
        amountInr: SERVER_PLANS.PRO.priceInr,
      };
    }
  }

  downgradeToFree() {
    this.currentTier = 'FREE';
    this.billingMode = 'free';
  }

  getMediaUsage() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    return {
      ttsUsed: this.mediaUsage.ttsUsed,
      ttsLimit: plan.audioTtsDailyLimit,
      transcribeUsed: this.mediaUsage.transcribeUsed,
      transcribeLimit: plan.audioTranscribeDailyLimit,
      visionUsed: this.mediaUsage.visionUsed,
      visionLimit: plan.visionDailyLimit,
      visualUsed: this.mediaUsage.visualUsed,
      visualLimit: plan.visualDailyLimit,
      imageGenUsed: this.mediaUsage.imageGenUsed,
      imageGenLimit: plan.imageGenDailyLimit,
    };
  }

  consumeTts() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    if (this.mediaUsage.ttsUsed >= plan.audioTtsDailyLimit) {
      throw new Error('TTS_QUOTA_EXCEEDED');
    }
    this.mediaUsage.ttsUsed += 1;
  }

  consumeTranscribe() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    if (this.mediaUsage.transcribeUsed >= plan.audioTranscribeDailyLimit) {
      throw new Error('TRANSCRIBE_QUOTA_EXCEEDED');
    }
    this.mediaUsage.transcribeUsed += 1;
  }

  consumeVision() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    if (this.mediaUsage.visionUsed >= plan.visionDailyLimit) {
      throw new Error('VISION_QUOTA_EXCEEDED');
    }
    this.mediaUsage.visionUsed += 1;
  }

  consumeVisual() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    if (this.mediaUsage.visualUsed >= plan.visualDailyLimit) {
      throw new Error('VISUAL_QUOTA_EXCEEDED');
    }
    this.mediaUsage.visualUsed += 1;
  }

  consumeImageGen() {
    this.resetIfNewDay();
    const plan = this.getActivePlan();
    if (this.mediaUsage.imageGenUsed >= plan.imageGenDailyLimit) {
      throw new Error('IMAGE_GEN_QUOTA_EXCEEDED');
    }
    this.mediaUsage.imageGenUsed += 1;
  }
}
