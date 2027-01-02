import type { Request, Response, NextFunction } from 'express';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Memory-bounded sliding-window rate limiter keyed by client identifier.
 * Suitable for single-instance Node/Express deployments; replace with Redis/Bucket4j
 * for horizontally scaled production clusters.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly maxTrackedClients = 1000
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const current = this.hits.get(key) ?? [];
    const recent = current.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    recent.push(now);
    this.hits.set(key, recent);
    this.pruneIfNeeded(cutoff);

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - recent.length),
      retryAfterSeconds: 0,
    };
  }

  getMaxRequests(): number {
    return this.maxRequests;
  }

  private pruneIfNeeded(cutoff: number) {
    if (this.hits.size <= this.maxTrackedClients) return;
    for (const [k, timestamps] of this.hits.entries()) {
      const alive = timestamps.filter((ts) => ts > cutoff);
      if (alive.length === 0) {
        this.hits.delete(k);
      } else {
        this.hits.set(k, alive);
      }
      if (this.hits.size <= Math.floor(this.maxTrackedClients * 0.8)) break;
    }
    // Hard eviction if map is still full under high-cardinality traffic
    while (this.hits.size > this.maxTrackedClients) {
      const firstKey = this.hits.keys().next().value;
      if (firstKey === undefined) break;
      this.hits.delete(firstKey);
    }
  }
}

export function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(limiter.getMaxRequests()));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        error: `Too many requests. Please wait ${result.retryAfterSeconds}s before retrying.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
      return;
    }
    next();
  };
}

export function createPerUserRateLimitMiddleware(
  limiter: SlidingWindowRateLimiter,
  onDenied?: (req: Request, uid: string, retryAfterSeconds: number) => void
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authUser = (req as Request & { authUser?: { uid?: string } }).authUser;
    const uid = authUser?.uid;
    const key = uid ? `uid:${uid}` : `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`;
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(limiter.getMaxRequests()));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      if (uid && onDenied) {
        onDenied(req, uid, result.retryAfterSeconds);
      }
      res.status(429).json({
        error: `Too many requests for your account. Please wait ${result.retryAfterSeconds}s before retrying.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
      return;
    }
    next();
  };
}
