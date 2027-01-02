import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  AuthVerificationError,
  defaultFirebaseTokenVerifier,
  type FirebaseTokenVerifier,
  type VerifiedAuthUser,
} from './authVerifier';
import { defaultAuditLogger, type SecurityAuditLogger } from './securityAudit';

export interface AuthenticatedRequest extends Request {
  authUser?: VerifiedAuthUser;
  requestId?: string;
}

const REQUEST_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const FORBIDDEN_CLIENT_FIELDS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'userid',
  'uid',
  'ownerid',
  'user_id',
  'owner_id',
  'subscriptionstatus',
  'billingmode',
  'plantier',
  'plan',
  'isadmin',
  'role',
  'roles',
  'dailyused',
  'dailylimit',
  'mediausage',
  'demoused',
]);

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming.trim())
      ? incoming.trim()
      : crypto.randomUUID();
  (req as AuthenticatedRequest).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

export function getRequestId(req: Request): string {
  return (req as AuthenticatedRequest).requestId || 'unknown';
}

export function getVerifiedAuthUser(req: Request): VerifiedAuthUser | undefined {
  return (req as AuthenticatedRequest).authUser;
}

export function createRequireAuthMiddleware(
  verifier: FirebaseTokenVerifier = defaultFirebaseTokenVerifier,
  audit: SecurityAuditLogger = defaultAuditLogger
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const requestId = getRequestId(req);
    try {
      const user = await verifier.verifyAuthorizationHeader(req.headers.authorization);
      if (!UID_PATTERN.test(user.uid)) {
        audit.record({
          requestId,
          category: 'AUTH',
          action: 'auth.invalid_uid',
          outcome: 'DENIED',
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 401,
        });
        res.status(401).json({ error: 'Invalid authenticated user identifier.', code: 'AUTH_INVALID_TOKEN' });
        return;
      }
      (req as AuthenticatedRequest).authUser = user;
      next();
    } catch (err) {
      const code = err instanceof AuthVerificationError ? err.code : 'AUTH_INVALID_TOKEN';
      const status = err instanceof AuthVerificationError ? err.status : 401;
      const message =
        err instanceof AuthVerificationError
          ? err.message
          : 'Please sign in to access this endpoint.';
      audit.record({
        requestId,
        category: 'AUTH',
        action: `auth.${code.toLowerCase()}`,
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: status,
        detail: code,
      });
      res.status(status).json({ error: message, code, requestId });
    }
  };
}

function findForbiddenKey(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 4) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_CLIENT_FIELDS.has(lower)) {
      return key;
    }
    const nested = findForbiddenKey(obj[key], depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function createRejectSpoofedFieldsMiddleware(
  audit: SecurityAuditLogger = defaultAuditLogger,
  options: { allowKeys?: string[] } = {}
) {
  const allowedLower = new Set((options.allowKeys ?? []).map((k) => k.toLowerCase()));
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      next();
      return;
    }

    const forbiddenHeader =
      typeof req.headers['x-user-id'] === 'string' ||
      typeof req.headers['x-uid'] === 'string' ||
      typeof req.headers['x-subscription-tier'] === 'string' ||
      typeof req.headers['x-plan-tier'] === 'string';

    if (forbiddenHeader) {
      audit.record({
        requestId: getRequestId(req),
        category: 'VALIDATION',
        action: 'security.spoofed_header_rejected',
        outcome: 'DENIED',
        uid: getVerifiedAuthUser(req)?.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 403,
        detail: 'Client supplied forbidden identity or plan header',
      });
      res.status(403).json({
        error: 'Client-supplied identity or subscription headers are not permitted.',
        code: 'FORBIDDEN_IDENTITY_HEADER',
        requestId: getRequestId(req),
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      next();
      return;
    }
    if (!req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body)) {
      next();
      return;
    }
    const topObj = req.body as Record<string, unknown>;

    for (const key of Object.getOwnPropertyNames(topObj)) {
      if (allowedLower.has(key.toLowerCase())) continue;
      if (FORBIDDEN_CLIENT_FIELDS.has(key.toLowerCase())) {
        const isProto = key === '__proto__' || key === 'constructor' || key === 'prototype';
        const status = isProto ? 400 : 403;
        audit.record({
          requestId: getRequestId(req),
          category: 'VALIDATION',
          action: isProto ? 'security.prototype_pollution_blocked' : 'security.spoofed_field_rejected',
          outcome: 'DENIED',
          uid: getVerifiedAuthUser(req)?.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: status,
          detail: `Blocked untrusted field: ${key}`,
        });
        res.status(status).json({
          error: isProto
            ? 'Invalid request payload.'
            : 'User IDs, roles, subscription status, and usage counts are managed strictly by the server.',
          code: isProto ? 'INVALID_PAYLOAD' : 'FORBIDDEN_CLIENT_FIELD',
          requestId: getRequestId(req),
        });
        return;
      }
    }

    // Deep scan nested objects for prototype pollution or privilege injection
    const nestedHit = findForbiddenKey(topObj);
    if (nestedHit && !allowedLower.has(nestedHit.toLowerCase())) {
      const isProto =
        nestedHit === '__proto__' || nestedHit === 'constructor' || nestedHit === 'prototype';
      const status = isProto ? 400 : 403;
      audit.record({
        requestId: getRequestId(req),
        category: 'VALIDATION',
        action: isProto ? 'security.prototype_pollution_blocked' : 'security.spoofed_nested_field_rejected',
        outcome: 'DENIED',
        uid: getVerifiedAuthUser(req)?.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: status,
        detail: `Blocked nested untrusted field: ${nestedHit}`,
      });
      res.status(status).json({
        error: 'Request contains server-managed or forbidden fields.',
        code: isProto ? 'INVALID_PAYLOAD' : 'FORBIDDEN_CLIENT_FIELD',
        requestId: getRequestId(req),
      });
      return;
    }

    next();
  };
}

export function apiNotFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    error: 'API endpoint not found.',
    code: 'NOT_FOUND',
    requestId: getRequestId(req),
  });
}

export function createSafeErrorHandler(audit: SecurityAuditLogger = defaultAuditLogger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = getRequestId(req);
    const errObj = err as { type?: string; status?: number; message?: string } | null;

    if (errObj?.type === 'entity.parse.failed') {
      audit.record({
        requestId,
        category: 'VALIDATION',
        action: 'request.invalid_json',
        outcome: 'DENIED',
        uid: getVerifiedAuthUser(req)?.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 400,
      });
      res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON', requestId });
      return;
    }

    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      audit.record({
        requestId,
        category: 'VALIDATION',
        action: 'request.payload_too_large',
        outcome: 'DENIED',
        uid: getVerifiedAuthUser(req)?.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 413,
      });
      res.status(413).json({ error: 'Request payload exceeds size limit.', code: 'PAYLOAD_TOO_LARGE', requestId });
      return;
    }

    audit.record({
      requestId,
      category: 'ERROR',
      action: 'server.unhandled_error',
      outcome: 'ERROR',
      uid: getVerifiedAuthUser(req)?.uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
      detail: err instanceof Error ? err.message : 'Unknown error',
    });

    if (res.headersSent) return;
    res.status(500).json({
      error: 'An unexpected server error occurred. Please try again.',
      code: 'INTERNAL_ERROR',
      requestId,
    });
  };
}
