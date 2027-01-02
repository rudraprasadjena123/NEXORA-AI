import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  signInProvider?: string;
}

export class AuthVerificationError extends Error {
  readonly code: 'AUTH_MISSING_TOKEN' | 'AUTH_INVALID_TOKEN' | 'AUTH_EXPIRED_TOKEN' | 'AUTH_CERTS_UNAVAILABLE';
  readonly status: number;

  constructor(
    code: 'AUTH_MISSING_TOKEN' | 'AUTH_INVALID_TOKEN' | 'AUTH_EXPIRED_TOKEN' | 'AUTH_CERTS_UNAVAILABLE',
    message: string,
    status = 401
  ) {
    super(message);
    this.name = 'AuthVerificationError';
    this.code = code;
    this.status = status;
  }
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function readConfiguredFirebaseProjectId(): string {
  const envId = (process.env.FIREBASE_PROJECT_ID ?? process.env.VITE_FIREBASE_PROJECT_ID ?? '').trim();
  if (envId) return envId;
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return parsed.projectId.trim();
    }
  } catch {
    // Config absent in isolated tests; caller can pass projectId explicitly
  }
  return '';
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const decoded = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(decoded) as T;
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const secs = Number(match[1]);
  return Number.isFinite(secs) && secs >= 60 ? Math.min(secs, 86_400) : 3600;
}

export interface FirebaseTokenVerifierOptions {
  projectId: string;
  fetchCerts?: () => Promise<{ certs: Record<string, string>; maxAgeSeconds: number }>;
  nowMs?: () => number;
}

export interface FirebaseTokenVerifier {
  verifyIdToken: (idToken: string) => Promise<VerifiedAuthUser>;
  verifyAuthorizationHeader: (authHeader: string | undefined) => Promise<VerifiedAuthUser>;
}

export function createFirebaseTokenVerifier(options: FirebaseTokenVerifierOptions): FirebaseTokenVerifier {
  const { projectId } = options;
  const nowMs = options.nowMs ?? (() => Date.now());
  let cachedCerts: Record<string, string> = {};
  let certsExpiresAt = 0;

  const defaultFetchCerts = async () => {
    const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      throw new AuthVerificationError(
        'AUTH_CERTS_UNAVAILABLE',
        'Unable to load authentication signing certificates.',
        503
      );
    }
    const certs = (await res.json()) as Record<string, string>;
    return {
      certs,
      maxAgeSeconds: parseMaxAgeSeconds(res.headers.get('cache-control')),
    };
  };

  const loadCerts = async (forceRefresh: boolean): Promise<Record<string, string>> => {
    const now = nowMs();
    if (!forceRefresh && Object.keys(cachedCerts).length > 0 && now < certsExpiresAt) {
      return cachedCerts;
    }
    const fetcher = options.fetchCerts ?? defaultFetchCerts;
    const { certs, maxAgeSeconds } = await fetcher();
    cachedCerts = certs;
    certsExpiresAt = now + maxAgeSeconds * 1000;
    return cachedCerts;
  };

  const verifyIdToken = async (idToken: string): Promise<VerifiedAuthUser> => {
    if (!projectId) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Firebase project ID is not configured.', 503);
    }
    const trimmed = idToken.trim();
    const parts = trimmed.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Invalid authentication token format.');
    }

    let header: { alg?: unknown; kid?: unknown };
    let payload: {
      aud?: unknown;
      iss?: unknown;
      sub?: unknown;
      exp?: unknown;
      iat?: unknown;
      auth_time?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
      firebase?: { sign_in_provider?: unknown };
    };
    try {
      header = decodeBase64UrlJson(parts[0]);
      payload = decodeBase64UrlJson(parts[1]);
    } catch {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Malformed authentication token payload.');
    }

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Unsupported authentication token algorithm.');
    }

    const expectedIssuer = `https://securetoken.google.com/${projectId}`;
    if (payload.aud !== projectId || payload.iss !== expectedIssuer) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Authentication token project mismatch.');
    }

    const uid = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!UID_PATTERN.test(uid)) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Authentication token is missing a valid user ID.');
    }

    const nowSec = Math.floor(nowMs() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
      throw new AuthVerificationError('AUTH_EXPIRED_TOKEN', 'Your session has expired. Please sign in again.');
    }
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > nowSec + 300) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Authentication token issued-at claim is invalid.');
    }
    if (
      payload.auth_time !== undefined &&
      (typeof payload.auth_time !== 'number' || !Number.isFinite(payload.auth_time) || payload.auth_time > nowSec + 300)
    ) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Authentication token auth_time claim is invalid.');
    }

    let certs = await loadCerts(false);
    let certPem = certs[header.kid];
    if (!certPem) {
      certs = await loadCerts(true);
      certPem = certs[header.kid];
    }
    if (!certPem) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Unknown authentication signing key.');
    }

    let sigOk = false;
    try {
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      const normalizedSig = parts[2].replace(/-/g, '+').replace(/_/g, '/');
      const paddedSig = normalizedSig + '='.repeat((4 - (normalizedSig.length % 4)) % 4);
      const signatureBuf = Buffer.from(paddedSig, 'base64');
      sigOk = verifier.verify(certPem, signatureBuf);
    } catch {
      sigOk = false;
    }

    if (!sigOk) {
      throw new AuthVerificationError('AUTH_INVALID_TOKEN', 'Authentication token signature verification failed.');
    }

    return {
      uid,
      email: typeof payload.email === 'string' ? payload.email : '',
      emailVerified: payload.email_verified === true,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      signInProvider:
        typeof payload.firebase?.sign_in_provider === 'string'
          ? payload.firebase.sign_in_provider
          : undefined,
    };
  };

  const verifyAuthorizationHeader = async (authHeader: string | undefined): Promise<VerifiedAuthUser> => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AuthVerificationError(
        'AUTH_MISSING_TOKEN',
        'Please sign in to manage your subscription and access payment features.',
        401
      );
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new AuthVerificationError(
        'AUTH_MISSING_TOKEN',
        'Please sign in to manage your subscription and access payment features.',
        401
      );
    }
    return verifyIdToken(token);
  };

  return { verifyIdToken, verifyAuthorizationHeader };
}

export const defaultFirebaseTokenVerifier = createFirebaseTokenVerifier({
  projectId: readConfiguredFirebaseProjectId(),
});

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  return token || null;
}

export async function verifyOptionalAuthUser(
  authHeader: string | undefined,
  verifier: FirebaseTokenVerifier = defaultFirebaseTokenVerifier
): Promise<VerifiedAuthUser | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  return verifier.verifyIdToken(token);
}
