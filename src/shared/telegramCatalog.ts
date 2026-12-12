/**
 * Pure helpers for persistent Telegram channel movie catalog scanning and deduplication.
 *
 * Telegram bots cannot call `messages.getHistory` (`BOT_METHOD_INVALID`), so we persist
 * discovered videos in SQL and scan forward/initial message IDs in batches using
 * `channels.GetMessages` (`client.getMessages(entity, { ids })`), which IS allowed for bots.
 */

export interface TelegramCatalogVideoLike {
  id: string;
  chatId: string;
  messageId: number;
  filename: string;
  sizeBytes: number;
  dateIso: string;
  status: 'available' | 'downloading' | 'paused' | 'converting' | 'ready' | 'error';
}

export const TELEGRAM_ID_SCAN_BATCH_SIZE = 100;
export const TELEGRAM_MAX_INITIAL_SCAN_ID = 500;

/**
 * Builds the next contiguous batch of positive integer Telegram channel message IDs to fetch.
 */
export function buildMessageIdBatch(startId: number, batchSize = TELEGRAM_ID_SCAN_BATCH_SIZE): number[] {
  const safeStart = Math.max(1, Math.floor(startId));
  const safeSize = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const ids: number[] = [];
  for (let i = 0; i < safeSize; i++) {
    ids.push(safeStart + i);
  }
  return ids;
}

/**
 * Given the highest known message ID already stored for the channel, returns the starting
 * message ID for a forward discovery scan.
 */
export function computeNextScanStartId(knownMaxMessageId: number): number {
  if (!Number.isFinite(knownMaxMessageId) || knownMaxMessageId < 1) {
    return 1;
  }
  return Math.floor(knownMaxMessageId) + 1;
}

/**
 * Checks whether two Telegram chat IDs refer to the same channel regardless of `-100` prefixing.
 */
export function telegramChatIdsMatch(actualChatId: string, configuredChannelId: string): boolean {
  const actual = actualChatId.trim();
  const configured = configuredChannelId.trim();
  if (!configured || !configured.startsWith('-')) return true;
  const bareActual = actual.replace(/^-100/, '').replace(/^-/, '');
  const bareConfigured = configured.replace(/^-100/, '').replace(/^-/, '');
  return (
    actual === configured ||
    `-100${actual}` === configured ||
    bareActual === bareConfigured
  );
}

/**
 * Deduplicates repeatedly forwarded copies of the same movie (same filename + exact byte size),
 * prioritizing any actively downloading/converting/ready entry and otherwise keeping the newest messageId.
 */
export function deduplicateTelegramCatalog<T extends TelegramCatalogVideoLike>(items: readonly T[]): T[] {
  const sorted = [...items].sort((a, b) => {
    const timeDiff = Date.parse(b.dateIso) - Date.parse(a.dateIso);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return b.messageId - a.messageId;
  });

  const priorityRank = (status: TelegramCatalogVideoLike['status']): number => {
    if (status === 'downloading' || status === 'paused' || status === 'converting') return 3;
    if (status === 'ready') return 2;
    if (status === 'available') return 1;
    return 0;
  };

  const byFingerprint = new Map<string, T>();
  for (const item of sorted) {
    const key = `${item.filename.trim().toLowerCase()}::${item.sizeBytes}`;
    const existing = byFingerprint.get(key);
    if (!existing) {
      byFingerprint.set(key, item);
      continue;
    }
    if (priorityRank(item.status) > priorityRank(existing.status)) {
      byFingerprint.set(key, item);
    }
  }

  return Array.from(byFingerprint.values()).sort((a, b) => {
    const timeDiff = Date.parse(b.dateIso) - Date.parse(a.dateIso);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return b.messageId - a.messageId;
  });
}
