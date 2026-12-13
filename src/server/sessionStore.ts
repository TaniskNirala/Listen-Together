import session from 'express-session';
import { db } from './db';
import { config } from './config';
import { logger } from './logger';
import { formatServerError } from '../shared/telegramTransfer';

const SESSION_READ_CACHE_TTL_MS = 15_000;
const SESSION_READ_CACHE_MAX = 250;

interface CachedSessionEntry {
  sess: session.SessionData;
  expiresAtMs: number;
}

const sessionCache = new Map<string, CachedSessionEntry>();

function pruneSessionCacheEntry(sid: string): void {
  sessionCache.delete(sid);
}

function setSessionCacheEntry(sid: string, sess: session.SessionData): void {
  if (sessionCache.size >= SESSION_READ_CACHE_MAX) {
    const oldestKey = sessionCache.keys().next().value;
    if (oldestKey) sessionCache.delete(oldestKey);
  }
  sessionCache.set(sid, {
    sess,
    expiresAtMs: Date.now() + SESSION_READ_CACHE_TTL_MS,
  });
}

/**
 * PostgreSQL-backed session store using `db.query(...)` so Neon auto-suspend/pooler
 * `AggregateError` and connection timeouts benefit from automatic transient retries,
 * plus a brief per-process read cache to shield Postgres during active polling.
 */
class SqlSessionStore extends session.Store {
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    this.pruneTimer = setInterval(() => {
      void this.pruneExpired();
    }, 1000 * 60 * 15);
    this.pruneTimer.unref();
  }

  private async pruneExpired(): Promise<void> {
    try {
      await db.query('DELETE FROM user_sessions WHERE expire < NOW()');
    } catch (err) {
      logger.warn('session_prune_failed', {
        message: formatServerError(err),
      });
    }
  }

  get(sid: string, callback: (err?: unknown, session?: session.SessionData | null) => void): void {
    const cached = sessionCache.get(sid);
    if (cached && cached.expiresAtMs > Date.now()) {
      callback(null, cached.sess);
      return;
    }

    db.query<{ sess: session.SessionData | string }>(
      'SELECT sess FROM user_sessions WHERE sid = $1 AND expire >= NOW()',
      [sid]
    )
      .then((res) => {
        if (res.rows.length === 0) {
          pruneSessionCacheEntry(sid);
          callback(null, null);
          return;
        }
        const raw = res.rows[0].sess;
        const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as session.SessionData;
        setSessionCacheEntry(sid, parsed);
        callback(null, parsed);
      })
      .catch((err) => callback(err));
  }

  set(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    setSessionCacheEntry(sid, sess);
    const maxAge = sess.cookie?.maxAge ?? config.sessionMaxAgeMs;
    const expire = new Date(Date.now() + maxAge).toISOString();
    db.query(
      `INSERT INTO user_sessions (sid, sess, expire)
       VALUES ($1, $2::json, $3::timestamp)
       ON CONFLICT (sid)
       DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire`,
      [sid, JSON.stringify(sess), expire]
    )
      .then(() => callback?.())
      .catch((err) => {
        pruneSessionCacheEntry(sid);
        callback?.(err);
      });
  }

  destroy(sid: string, callback?: (err?: unknown) => void): void {
    pruneSessionCacheEntry(sid);
    db.query('DELETE FROM user_sessions WHERE sid = $1', [sid])
      .then(() => callback?.())
      .catch((err) => callback?.(err));
  }

  touch(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    setSessionCacheEntry(sid, sess);
    const maxAge = sess.cookie?.maxAge ?? config.sessionMaxAgeMs;
    const expire = new Date(Date.now() + maxAge).toISOString();
    db.query('UPDATE user_sessions SET expire = $2::timestamp WHERE sid = $1', [sid, expire])
      .then(() => callback?.())
      .catch((err) => callback?.(err));
  }
}

export function createSessionStore(): session.Store {
  return new SqlSessionStore();
}

export async function destroyUserSessions(userId: number): Promise<void> {
  for (const [sid, entry] of sessionCache.entries()) {
    if (entry.sess.userId === userId) {
      sessionCache.delete(sid);
    }
  }
  await db.query(
    `DELETE FROM user_sessions WHERE (sess->>'userId')::int = $1`,
    [userId]
  );
}
