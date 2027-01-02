export type AuditCategory =
  | 'AUTH'
  | 'BILLING'
  | 'AI'
  | 'DOCUMENT'
  | 'MEDIA'
  | 'PROFILE'
  | 'RATE_LIMIT'
  | 'QUOTA'
  | 'VALIDATION'
  | 'WEBHOOK'
  | 'ERROR';

export type AuditOutcome = 'ALLOWED' | 'DENIED' | 'ERROR' | 'SUCCESS';

export interface SecurityAuditEvent {
  timestamp: string;
  requestId: string;
  category: AuditCategory;
  action: string;
  outcome: AuditOutcome;
  uid?: string;
  method?: string;
  path?: string;
  statusCode?: number;
  detail?: string;
}

const MAX_AUDIT_EVENTS = 1000;

export function redactSensitiveText(input: string | undefined): string | undefined {
  if (!input) return undefined;
  return input
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[api-key]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, '[api-key]')
    .replace(/gsk_[A-Za-z0-9_-]{12,}/g, '[api-key]')
    .replace(/rzp_(test|live)_[A-Za-z0-9]+/g, '[rzp-key]')
    .replace(/ghp_[A-Za-z0-9]{12,}/g, '[token]')
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[pem-redacted]')
    .slice(0, 280);
}

export class SecurityAuditLogger {
  private readonly events: SecurityAuditEvent[] = [];
  private readonly emitToConsole: boolean;

  constructor(options: { emitToConsole?: boolean } = {}) {
    this.emitToConsole = options.emitToConsole ?? process.env.NODE_ENV !== 'test';
  }

  record(entry: Omit<SecurityAuditEvent, 'timestamp'>): SecurityAuditEvent {
    const clean: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      requestId: entry.requestId.slice(0, 80),
      category: entry.category,
      action: entry.action.slice(0, 80),
      outcome: entry.outcome,
      ...(entry.uid ? { uid: entry.uid.slice(0, 128) } : {}),
      ...(entry.method ? { method: entry.method.slice(0, 12) } : {}),
      ...(entry.path ? { path: entry.path.split('?')[0].slice(0, 160) } : {}),
      ...(typeof entry.statusCode === 'number' ? { statusCode: entry.statusCode } : {}),
      ...(entry.detail ? { detail: redactSensitiveText(entry.detail) } : {}),
    };

    this.events.unshift(clean);
    if (this.events.length > MAX_AUDIT_EVENTS) {
      this.events.length = MAX_AUDIT_EVENTS;
    }

    if (this.emitToConsole) {
      // Structured single-line JSON log for Cloud Run / SIEM ingestion
      console.log(JSON.stringify({ severity: clean.outcome === 'DENIED' || clean.outcome === 'ERROR' ? 'WARNING' : 'INFO', type: 'security_audit', ...clean }));
    }

    return clean;
  }

  getEventsForUser(uid: string, limit = 50): SecurityAuditEvent[] {
    return this.events
      .filter((e) => e.uid === uid)
      .slice(0, Math.min(Math.max(1, limit), 100));
  }

  getRecentEvents(limit = 100): SecurityAuditEvent[] {
    return this.events.slice(0, Math.min(Math.max(1, limit), MAX_AUDIT_EVENTS));
  }
}

export const defaultAuditLogger = new SecurityAuditLogger();
