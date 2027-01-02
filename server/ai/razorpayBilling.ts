import crypto from 'node:crypto';
import { SERVER_PLANS } from './plans';

export interface RazorpayOrderRecord {
  orderId: string;
  ownerUid?: string;
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  status: 'created' | 'paid' | 'refunded' | 'cancelled';
  paymentId?: string;
  createdAt: number;
  expiresAt: number;
}

const ORDER_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_TRACKED_ORDERS = 500;
const MAX_TRACKED_WEBHOOK_EVENTS = 2000;

export type RazorpayKeyMode = 'unconfigured' | 'test' | 'live' | 'invalid-prefix';

export function readEnvSecret(name: string): string {
  const raw = process.env[name];
  if (!raw) return '';
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getRazorpayKeyMode(): RazorpayKeyMode {
  const keyId = readEnvSecret('RAZORPAY_KEY_ID');
  const keySecret = readEnvSecret('RAZORPAY_KEY_SECRET');
  if (!keyId || !keySecret) return 'unconfigured';
  if (keyId.startsWith('rzp_test_')) return 'test';
  if (keyId.startsWith('rzp_live_')) return 'live';
  return 'invalid-prefix';
}

export function formatRazorpayOrderError(status: number, bodyText: string): string {
  let code = '';
  let description = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { code?: unknown; description?: unknown; reason?: unknown };
    };
    code = typeof parsed.error?.code === 'string' ? parsed.error.code.trim() : '';
    description = typeof parsed.error?.description === 'string' ? parsed.error.description.trim() : '';
  } catch {
    // Non-JSON response from upstream
  }

  // Strip anything that could resemble a key/token
  const safeDesc = description
    .replace(/rzp_(test|live)_[A-Za-z0-9]+/g, '[key]')
    .slice(0, 180);

  if (status === 401 || (code === 'BAD_REQUEST_ERROR' && /auth/i.test(safeDesc))) {
    return 'Razorpay rejected your API keys (HTTP 401 Authentication failed). Check that RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are a matching pair copied from Razorpay Dashboard > Account & Settings > API Keys (and not swapped or expired).';
  }
  if (/access denied/i.test(safeDesc)) {
    return 'Razorpay returned "Access Denied" (HTTP 400). In Razorpay Dashboard > Account & Settings > API Keys: (1) regenerate a fresh Test Key pair and update both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings > Secrets, (2) ensure your account has Payment/Orders enabled (complete KYC for live mode), and (3) disable IP whitelisting restrictions on the key so Cloud Run can reach api.razorpay.com.';
  }
  if (status === 403) {
    return safeDesc
      ? `Razorpay declined order creation (HTTP 403): ${safeDesc}`
      : 'Razorpay declined order creation (HTTP 403). Verify your Razorpay account has live/test INR orders enabled.';
  }
  if (safeDesc) {
    return `Razorpay order creation failed (HTTP ${status}): ${safeDesc}`;
  }
  return `Razorpay order creation failed (HTTP ${status}). Verify your RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings > Secrets.`;
}

export function safeHexEquals(expectedHex: string, receivedHex: string): boolean {
  if (!expectedHex || !receivedHex || expectedHex.length !== receivedHex.length) {
    return false;
  }
  try {
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(receivedHex, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function computeRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  keySecret: string
): string {
  return crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

export function verifyRazorpayPaymentSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  const { orderId, paymentId, signature, keySecret } = params;
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = computeRazorpayPaymentSignature(orderId, paymentId, keySecret);
  return safeHexEquals(expected, signature.trim().toLowerCase());
}

export function computeRazorpayWebhookSignature(rawBody: Buffer | string, webhookSecret: string): string {
  return crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  receivedSignature: string,
  webhookSecret: string
): boolean {
  if (!rawBody || !receivedSignature || !webhookSecret) return false;
  const expected = computeRazorpayWebhookSignature(rawBody, webhookSecret);
  return safeHexEquals(expected, receivedSignature.trim().toLowerCase());
}

export class RazorpayOrderStore {
  private orders = new Map<string, RazorpayOrderRecord>();
  private processedPayments = new Set<string>();
  private paymentToOrder = new Map<string, string>();
  private processedWebhookEvents = new Set<string>();
  private readonly nowMs: () => number;

  constructor(options: { nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private pruneExpired(now = this.nowMs()) {
    for (const [id, record] of this.orders.entries()) {
      if (record.status === 'created' && now > record.expiresAt) {
        this.orders.delete(id);
      }
    }
    while (this.orders.size > MAX_TRACKED_ORDERS) {
      const oldestKey = this.orders.keys().next().value;
      if (!oldestKey) break;
      this.orders.delete(oldestKey);
    }
    while (this.processedWebhookEvents.size > MAX_TRACKED_WEBHOOK_EVENTS) {
      const oldestEvt = this.processedWebhookEvents.values().next().value;
      if (!oldestEvt) break;
      this.processedWebhookEvents.delete(oldestEvt);
    }
  }

  registerOrder(order: {
    orderId: string;
    ownerUid?: string;
    amountPaise: number;
    currency: string;
    receipt: string;
    ttlMs?: number;
  }): RazorpayOrderRecord {
    const now = this.nowMs();
    this.pruneExpired(now);
    if (order.amountPaise !== SERVER_PLANS.PRO.amountPaise || order.currency !== 'INR') {
      throw new Error('INVALID_ORDER_AMOUNT');
    }
    const record: RazorpayOrderRecord = {
      orderId: order.orderId,
      ...(order.ownerUid ? { ownerUid: order.ownerUid } : {}),
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      receipt: order.receipt,
      status: 'created',
      createdAt: now,
      expiresAt: now + (order.ttlMs ?? ORDER_TTL_MS),
    };
    this.orders.set(order.orderId, record);
    return record;
  }

  getOrder(orderId: string): RazorpayOrderRecord | undefined {
    this.pruneExpired();
    return this.orders.get(orderId);
  }

  findOrderByPaymentId(paymentId: string): RazorpayOrderRecord | undefined {
    const orderId = this.paymentToOrder.get(paymentId);
    if (!orderId) return undefined;
    return this.orders.get(orderId);
  }

  isPaymentProcessed(paymentId: string): boolean {
    return this.processedPayments.has(paymentId);
  }

  hasProcessedWebhookEvent(eventKey: string): boolean {
    return this.processedWebhookEvents.has(eventKey);
  }

  markWebhookEventProcessed(eventKey: string): boolean {
    this.pruneExpired();
    if (!eventKey) return false;
    if (this.processedWebhookEvents.has(eventKey)) {
      return true; // duplicate
    }
    this.processedWebhookEvents.add(eventKey);
    return false;
  }

  markOrderPaid(
    orderId: string,
    paymentId: string,
    actorUid?: string
  ): { alreadyProcessed: boolean; order: RazorpayOrderRecord } {
    this.pruneExpired();
    const order = this.orders.get(orderId);
    if (!order) {
      throw new Error('ORDER_NOT_FOUND');
    }
    if (order.ownerUid && actorUid && order.ownerUid !== actorUid) {
      throw new Error('ORDER_OWNER_MISMATCH');
    }
    const existingOrderForPayment = this.paymentToOrder.get(paymentId);
    if (existingOrderForPayment && existingOrderForPayment !== orderId) {
      throw new Error('PAYMENT_ID_CONFLICT');
    }
    if (order.status === 'paid' || this.processedPayments.has(paymentId)) {
      return { alreadyProcessed: true, order };
    }
    order.status = 'paid';
    order.paymentId = paymentId;
    this.processedPayments.add(paymentId);
    this.paymentToOrder.set(paymentId, orderId);
    return { alreadyProcessed: false, order };
  }

  markOrderStatus(orderId: string, status: 'refunded' | 'cancelled'): RazorpayOrderRecord | undefined {
    const order = this.orders.get(orderId);
    if (!order) return undefined;
    order.status = status;
    return order;
  }
}
