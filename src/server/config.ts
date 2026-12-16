import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { normalizeTelegramBotToken } from '../shared/telegramTransfer';

dotenv.config();

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function stripQuotesAndPrefix(raw: string | undefined, varName?: string): string {
  let value = (raw || '').trim();
  if (!value) return '';
  if (varName) {
    value = value.replace(new RegExp(`^${varName}\\s*=\\s*`, 'i'), '').trim();
  }
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/**
 * Normalizes DATABASE_URL in case a user pasted Neon's `psql '...'` snippet,
 * surrounding quotes, or a `DATABASE_URL=...` line into a hosting env var field.
 */
export function normalizeDatabaseUrl(raw: string | undefined): string {
  let value = (raw || '').trim();
  if (!value) return '';

  // Strip accidental `DATABASE_URL=` prefix
  value = value.replace(/^DATABASE_URL\s*=\s*/i, '').trim();

  // Strip accidental `psql ` CLI prefix copied from Neon's dashboard
  value = value.replace(/^psql\s+/i, '').trim();

  // Strip surrounding single or double quotes
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    value = value.slice(1, -1).trim();
  }

  // Fallback: extract postgres(ql):// URL if extra wrapper text remains
  if (!/^postgres(?:ql)?:\/\//i.test(value)) {
    const match = value.match(/postgres(?:ql)?:\/\/[^\s'"]+/i);
    if (match) {
      value = match[0];
    }
  }

  return value;
}

// Generate an ephemeral per-process fallback secret only when SESSION_SECRET is unset in dev/preview.
const fallbackSessionSecret = crypto.randomBytes(32).toString('hex');

export const config = {
  port: parsePositiveInt(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  databaseUrl: normalizeDatabaseUrl(process.env.DATABASE_URL),
  sessionSecret: (process.env.SESSION_SECRET || '').trim() || fallbackSessionSecret,
  hasExplicitSessionSecret: Boolean((process.env.SESSION_SECRET || '').trim()),
  adminUsername: (process.env.ADMIN_USERNAME || '').trim(),
  adminPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  youtubeApiKey: (process.env.YOUTUBE_API_KEY || '').trim(),
  maxRooms: parsePositiveInt(process.env.MAX_ROOMS, 50),
  maxUsersPerRoom: parsePositiveInt(process.env.MAX_USERS_PER_ROOM, 30),
  maxPlaylistImport: parsePositiveInt(process.env.MAX_PLAYLIST_IMPORT, 100),
  maxUploadBytes: parsePositiveInt(process.env.MAX_UPLOAD_MB, 1024) * 1024 * 1024,
  maxUploadStorageBytes: parsePositiveInt(process.env.MAX_UPLOAD_STORAGE_MB, 3072) * 1024 * 1024,
  maxExternalCacheBytes: parsePositiveInt(process.env.MAX_EXTERNAL_CACHE_MB, 3072) * 1024 * 1024,
  uploadDir: (process.env.UPLOAD_DIR || '').trim(),
  telegramApiId: parsePositiveInt(stripQuotesAndPrefix(process.env.TELEGRAM_API_ID, 'TELEGRAM_API_ID'), 0),
  telegramApiHash: stripQuotesAndPrefix(process.env.TELEGRAM_API_HASH, 'TELEGRAM_API_HASH'),
  telegramBotToken: normalizeTelegramBotToken(process.env.TELEGRAM_BOT_TOKEN),
  telegramExtraBotTokens: stripQuotesAndPrefix(
    process.env.TELEGRAM_EXTRA_BOT_TOKENS,
    'TELEGRAM_EXTRA_BOT_TOKENS'
  ),
  telegramChannelId: stripQuotesAndPrefix(process.env.TELEGRAM_CHANNEL_ID, 'TELEGRAM_CHANNEL_ID'),
  telegramWorkerSessions: Math.max(
    1,
    Math.min(8, parsePositiveInt(process.env.TELEGRAM_WORKER_SESSIONS, 4))
  ),
  telegramParallelSenders: Math.min(16, parsePositiveInt(process.env.TELEGRAM_PARALLEL_SENDERS, 10)),
  telegramPipelineDepth: Math.min(6, parsePositiveInt(process.env.TELEGRAM_PIPELINE_DEPTH, 3)),
  externalCacheConcurrency: Math.max(
    4,
    Math.min(24, parsePositiveInt(process.env.EXTERNAL_CACHE_CONCURRENCY, 16))
  ),
  chatPageSize: parsePositiveInt(process.env.CHAT_PAGE_SIZE, 100),
  maxHistoryItems: 50,
  sessionMaxAgeMs: 1000 * 60 * 60 * 24 * 14, // 14 days
};
