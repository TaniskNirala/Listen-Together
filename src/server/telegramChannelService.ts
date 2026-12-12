import fs from 'node:fs';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage } from 'telegram/events';
import { FileMigrateError } from 'telegram/errors';
import type { MTProtoSender } from 'telegram/network';
import { ConnectionTCPAbridged } from 'telegram/network/connection';
import { config } from './config';
import { db } from './db';
import { logger } from './logger';
import {
  buildTelegramBotTokenList,
  computeRollingDownloadSpeed,
  computeTelegramChunkPlan,
  createTelegramTransferGate,
  isTelegramChunkLimitError,
  parseTelegramFloodWaitSec,
  TelegramTransferCancelledError,
  TELEGRAM_MTPROTO_CHUNK_BYTES,
  TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES,
  type SpeedSample,
  type TelegramTransferGate,
} from '../shared/telegramTransfer';
import {
  buildMessageIdBatch,
  computeNextScanStartId,
  deduplicateTelegramCatalog,
  TELEGRAM_ID_SCAN_BATCH_SIZE,
  TELEGRAM_MAX_INITIAL_SCAN_ID,
  telegramChatIdsMatch,
} from '../shared/telegramCatalog';
import {
  convertToBrowserPlayableMp4,
  needsBrowserTranscode,
  probeLocalFileWithFfprobe,
} from './mediaRemux';
import {
  createUploadedMediaRecord,
  enforceUploadStorageQuota,
  generateUploadedMediaId,
  resolveConfinedMediaPath,
} from './uploadedMediaStore';
import { roomManager } from './roomManager';
import {
  resolveUploadedMediaDescriptor,
  type UploadedMediaRecord,
} from '../shared/uploadedMedia';

export interface TelegramChannelVideoItem {
  id: string; // "tg_<chatId>_<messageId>"
  chatId: string;
  messageId: number;
  filename: string;
  title: string;
  caption: string;
  sizeBytes: number;
  durationSec: number;
  mimeType: string;
  dateIso: string;
  status: 'available' | 'downloading' | 'paused' | 'converting' | 'ready' | 'error';
  progressPercent: number;
  speedBytesPerSec: number;
  downloadedBytes?: number;
  activeLanes?: number;
  activeSessions?: number;
  uploadedMediaId?: string;
  error?: string;
}

export interface TelegramBridgeStatus {
  configured: boolean;
  connected: boolean;
  mode: 'mtproto' | 'unconfigured';
  channelTitle: string | null;
  channelId: string | null;
  maxFileSizeGb: number;
  error: string | null;
  missingVars: string[];
  videos: TelegramChannelVideoItem[];
}

interface InternalTelegramEntry {
  item: TelegramChannelVideoItem;
  rawMessage?: Api.Message;
  importPromise?: Promise<UploadedMediaRecord>;
  gate?: TelegramTransferGate;
  speedSamples?: SpeedSample[];
  startedByUserId?: number;
  targetRoomCode?: string;
}

interface TelegramVideoDbRow {
  id: string;
  chat_id: string;
  message_id: number | string;
  filename: string;
  title: string;
  caption: string;
  size_bytes: number | string;
  duration_sec: number | string;
  mime_type: string;
  date_iso: string | Date;
}

const MAX_TELEGRAM_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB MTProto bot limit
const MAX_CATALOG_ITEMS = 120;

class TelegramChannelService {
  private client: TelegramClient | null = null;
  private workerSessions: Array<{ client: TelegramClient; botToken: string }> = [];
  private workerPoolInitPromise: Promise<void> | null = null;
  private connectingPromise: Promise<void> | null = null;
  private connected = false;
  private lastError: string | null = null;
  private channelTitle: string | null = null;
  private resolvedChannelId: string | null = null;
  private channelEntity: Api.TypeEntityLike | null = null;
  private dbLoaded = false;
  private maxKnownMessageId = 0;
  private entries = new Map<string, InternalTelegramEntry>();

  getMissingVars(): string[] {
    const missing: string[] = [];
    if (!config.telegramApiId) missing.push('TELEGRAM_API_ID');
    if (!config.telegramApiHash) missing.push('TELEGRAM_API_HASH');
    if (!config.telegramBotToken) missing.push('TELEGRAM_BOT_TOKEN');
    return missing;
  }

  isConfigured(): boolean {
    return this.getMissingVars().length === 0;
  }

  private extractVideoFromMessage(msg: Api.Message): TelegramChannelVideoItem | null {
    const media = msg.media as Api.MessageMediaDocument | undefined;
    if (!media || media.className !== 'MessageMediaDocument') return null;
    const doc = media.document as Api.Document | undefined;
    if (!doc || doc.className !== 'Document') return null;

    const mime = (doc.mimeType || '').toLowerCase();
    const attrs = Array.isArray(doc.attributes) ? doc.attributes : [];
    let filename = '';
    let durationSec = 0;

    for (const attr of attrs) {
      if (attr.className === 'DocumentAttributeFilename' && 'fileName' in attr) {
        filename = String((attr as Api.DocumentAttributeFilename).fileName || '');
      }
      if (attr.className === 'DocumentAttributeVideo' && 'duration' in attr) {
        durationSec = Math.round(Number((attr as Api.DocumentAttributeVideo).duration || 0));
      }
      if (attr.className === 'DocumentAttributeAudio' && 'duration' in attr && !durationSec) {
        durationSec = Math.round(Number((attr as Api.DocumentAttributeAudio).duration || 0));
      }
    }

    if (!filename) {
      const fallbackExt = mime.includes('matroska')
        ? 'mkv'
        : mime.includes('webm')
          ? 'webm'
          : mime.startsWith('audio/')
            ? 'mp3'
            : 'mp4';
      filename = `telegram_video_${msg.id}.${fallbackExt}`;
    }

    const descriptor = resolveUploadedMediaDescriptor(filename);
    const isMediaMime = mime.startsWith('video/') || mime.startsWith('audio/');
    if (!descriptor && !isMediaMime) {
      return null;
    }

    const sizeBytes = Number(doc.size?.toString() || 0);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_TELEGRAM_FILE_BYTES) {
      return null;
    }

    const chatId = msg.chatId ? String(msg.chatId.toString()) : config.telegramChannelId || 'channel';
    const caption = (msg.message || '').trim().slice(0, 280);
    const id = `tg_${chatId.replace(/[^a-zA-Z0-9_-]/g, '')}_${msg.id}`;
    const firstCaptionLine = caption.split(/\r?\n/)[0]?.trim() || '';
    const title =
      descriptor?.suggestedTitle ||
      firstCaptionLine.slice(0, 140) ||
      filename.replace(/\.[a-z0-9]{2,5}$/i, '');

    return {
      id,
      chatId,
      messageId: msg.id,
      filename: descriptor?.sanitizedFilename || filename,
      title,
      caption,
      sizeBytes,
      durationSec,
      mimeType: descriptor?.mimeType || mime || 'video/mp4',
      dateIso: msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
      status: 'available',
      progressPercent: 0,
      speedBytesPerSec: 0,
    };
  }

  private async ensureCatalogLoadedFromDb(): Promise<void> {
    if (this.dbLoaded) return;
    try {
      const res = await db.query<TelegramVideoDbRow>(
        `SELECT id, chat_id, message_id, filename, title, caption, size_bytes, duration_sec, mime_type, date_iso
         FROM telegram_channel_videos
         ORDER BY message_id DESC
         LIMIT $1`,
        [MAX_CATALOG_ITEMS]
      );

      for (const row of res.rows) {
        const chatId = String(row.chat_id || '');
        if (config.telegramChannelId && !telegramChatIdsMatch(chatId, config.telegramChannelId)) {
          continue;
        }
        const messageId = Number(row.message_id || 0);
        if (messageId > this.maxKnownMessageId) {
          this.maxKnownMessageId = messageId;
        }
        if (this.entries.has(row.id)) continue;

        const dateIso =
          row.date_iso instanceof Date
            ? row.date_iso.toISOString()
            : new Date(String(row.date_iso || Date.now())).toISOString();

        this.entries.set(row.id, {
          item: {
            id: row.id,
            chatId,
            messageId,
            filename: row.filename,
            title: row.title,
            caption: row.caption || '',
            sizeBytes: Number(row.size_bytes || 0),
            durationSec: Number(row.duration_sec || 0),
            mimeType: row.mime_type || 'video/mp4',
            dateIso,
            status: 'available',
            progressPercent: 0,
            speedBytesPerSec: 0,
          },
        });
      }

      this.dbLoaded = true;
      logger.info('telegram_catalog_loaded_from_db', {
        count: this.entries.size,
        maxMessageId: this.maxKnownMessageId,
      });
    } catch (err) {
      logger.warn('telegram_catalog_db_load_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async persistVideoItem(item: TelegramChannelVideoItem): Promise<void> {
    try {
      await db.query(
        `INSERT INTO telegram_channel_videos (
           id, chat_id, message_id, filename, title, caption, size_bytes, duration_sec, mime_type, date_iso
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE SET
           filename = EXCLUDED.filename,
           title = EXCLUDED.title,
           caption = EXCLUDED.caption,
           size_bytes = EXCLUDED.size_bytes,
           duration_sec = EXCLUDED.duration_sec,
           mime_type = EXCLUDED.mime_type,
           date_iso = EXCLUDED.date_iso`,
        [
          item.id,
          item.chatId,
          item.messageId,
          item.filename,
          item.title,
          item.caption,
          item.sizeBytes,
          item.durationSec,
          item.mimeType,
          item.dateIso,
        ]
      );
    } catch (err) {
      logger.warn('telegram_catalog_db_save_failed', {
        id: item.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private upsertMessage(msg: Api.Message): void {
    const parsed = this.extractVideoFromMessage(msg);
    if (!parsed) return;

    // If TELEGRAM_CHANNEL_ID is pinned, ignore unrelated chats
    if (config.telegramChannelId && !telegramChatIdsMatch(parsed.chatId, config.telegramChannelId)) {
      return;
    }

    if (parsed.messageId > this.maxKnownMessageId) {
      this.maxKnownMessageId = parsed.messageId;
    }

    const existing = this.entries.get(parsed.id);
    if (existing) {
      existing.rawMessage = msg;
      void this.persistVideoItem(existing.item);
      return;
    }

    this.entries.set(parsed.id, { item: parsed, rawMessage: msg });
    void this.persistVideoItem(parsed);

    // Keep most recent MAX_CATALOG_ITEMS entries in memory
    if (this.entries.size > MAX_CATALOG_ITEMS) {
      const sorted = Array.from(this.entries.values()).sort(
        (a, b) => Date.parse(b.item.dateIso) - Date.parse(a.item.dateIso)
      );
      for (const stale of sorted.slice(MAX_CATALOG_ITEMS)) {
        if (stale.item.status === 'available' || stale.item.status === 'error') {
          this.entries.delete(stale.item.id);
        }
      }
    }
  }

  async ensureConnected(): Promise<boolean> {
    if (!this.isConfigured()) {
      this.connected = false;
      return false;
    }
    if (this.connected && this.client) return true;
    if (this.connectingPromise) {
      await this.connectingPromise;
      return this.connected;
    }

    this.connectingPromise = (async () => {
      try {
        const client = new TelegramClient(
          new StringSession(''),
          config.telegramApiId,
          config.telegramApiHash,
          {
            connection: ConnectionTCPAbridged,
            connectionRetries: 3,
            useWSS: false,
          }
        );

        await client.start({
          botAuthToken: config.telegramBotToken,
        });

        // Listen live for every new video forwarded into any channel where this bot is Admin
        client.addEventHandler((event) => {
          try {
            if (event.message) {
              this.upsertMessage(event.message);
            }
          } catch (err) {
            logger.warn('telegram_event_handler_error', {
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }, new NewMessage({}));

        this.client = client;
        this.connected = true;
        this.lastError = null;

        if (config.telegramChannelId) {
          await this.refreshChannelHistory();
        }
        logger.info('telegram_mtproto_connected', {
          channelId: config.telegramChannelId || 'any-bot-channel',
        });
      } catch (err) {
        this.connected = false;
        this.lastError =
          err instanceof Error ? err.message : 'Could not connect to Telegram MTProto.';
        logger.error('telegram_mtproto_connect_failed', { message: this.lastError });
      } finally {
        this.connectingPromise = null;
      }
    })();

    await this.connectingPromise;
    return this.connected;
  }

  private async resolveChannelEntity(): Promise<Api.TypeEntityLike | null> {
    if (!this.client || !this.connected || !config.telegramChannelId) return null;
    if (this.channelEntity) return this.channelEntity;

    const entity = await this.client.getEntity(config.telegramChannelId);
    if ('title' in entity && typeof entity.title === 'string') {
      this.channelTitle = entity.title;
    }
    this.resolvedChannelId = config.telegramChannelId;
    this.channelEntity = entity;
    return entity;
  }

  /**
   * Fetches a live Api.Message (with a fresh fileReference) for a stored channel video ID.
   * Essential after Render spin-down or when Telegram file references expire.
   */
  private async resolveFreshMessage(entry: InternalTelegramEntry): Promise<Api.Message> {
    if (!this.client || !this.connected) {
      throw new Error('Telegram client is not connected.');
    }
    const entity = await this.resolveChannelEntity();
    if (!entity) {
      throw new Error('Telegram channel could not be resolved.');
    }
    const fetched = await this.client.getMessages(entity, { ids: [entry.item.messageId] });
    const fresh = fetched.find((m): m is Api.Message => Boolean(m && m.className === 'Message'));
    if (!fresh || !fresh.media) {
      throw new Error(
        'This video message could not be found in your Telegram channel anymore. Re-forward it and click Refresh.'
      );
    }
    entry.rawMessage = fresh;
    return fresh;
  }

  /**
   * Discovers existing & newly forwarded channel videos using `channels.GetMessages` (`ids` batches),
   * which Telegram explicitly allows for Bot accounts (unlike `messages.getHistory` which throws BOT_METHOD_INVALID).
   */
  async refreshChannelHistory(): Promise<void> {
    await this.ensureCatalogLoadedFromDb();
    if (!this.client || !this.connected || !config.telegramChannelId) return;

    try {
      const entity = await this.resolveChannelEntity();
      if (!entity) return;

      let cursor = computeNextScanStartId(this.maxKnownMessageId);
      const maxBatches = Math.ceil(TELEGRAM_MAX_INITIAL_SCAN_ID / TELEGRAM_ID_SCAN_BATCH_SIZE);
      let discoveredVideos = 0;

      for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
        const ids = buildMessageIdBatch(cursor, TELEGRAM_ID_SCAN_BATCH_SIZE);
        const batchMaxId = ids[ids.length - 1];
        const messages = await this.client.getMessages(entity, { ids });

        let highestRealIdInBatch = 0;
        for (const msg of messages) {
          if (!msg || msg.className !== 'Message') continue;
          if (msg.id > highestRealIdInBatch) {
            highestRealIdInBatch = msg.id;
          }
          if (msg.id > this.maxKnownMessageId) {
            this.maxKnownMessageId = msg.id;
          }
          const beforeCount = this.entries.size;
          this.upsertMessage(msg);
          if (this.entries.size > beforeCount) {
            discoveredVideos += 1;
          }
        }

        // Stop scanning once we pass the newest message in the channel
        if (highestRealIdInBatch === 0 || highestRealIdInBatch < batchMaxId - 10) {
          break;
        }
        cursor = batchMaxId + 1;
      }

      logger.info('telegram_channel_id_scan_complete', {
        channelTitle: this.channelTitle,
        totalCatalogVideos: this.entries.size,
        newlyDiscovered: discoveredVideos,
        maxKnownMessageId: this.maxKnownMessageId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/BOT_METHOD_INVALID|Could not find the input entity/i.test(msg)) {
        logger.info('telegram_bot_live_listener_ready', {
          channelId: config.telegramChannelId,
          note: msg,
        });
        return;
      }
      this.lastError =
        msg || 'Could not scan Telegram channel. Make sure the bot is an Admin in your channel.';
      logger.warn('telegram_refresh_history_error', { message: this.lastError });
    }
  }

  /**
   * Lazily initializes a reusable pool of independent MTProto bot sessions, each with its own
   * unique `auth_key_id`. Because Telegram DC servers throttle `upload.getFile` per auth_key
   * (~2 MB/s each), multiple independent sessions multiply real download speed linearly while
   * reusing sessions across downloads so `importBotAuthorization` only runs once per server boot.
   */
  private async ensureWorkerSessions(
    desiredSessions: number
  ): Promise<Array<{ client: TelegramClient; botToken: string }>> {
    const primary = this.client;
    if (!primary) return [];

    const result: Array<{ client: TelegramClient; botToken: string }> = [
      { client: primary, botToken: config.telegramBotToken },
    ];
    const targetExtra = Math.max(0, Math.min(desiredSessions, config.telegramWorkerSessions) - 1);
    if (targetExtra === 0) {
      return result;
    }

    // Prune any disconnected cached worker clients
    this.workerSessions = this.workerSessions.filter((w) => w.client.connected);

    if (this.workerSessions.length < targetExtra) {
      if (!this.workerPoolInitPromise) {
        this.workerPoolInitPromise = (async () => {
          const botTokens = buildTelegramBotTokenList(
            config.telegramBotToken,
            config.telegramExtraBotTokens
          );
          const needed = targetExtra - this.workerSessions.length;
          for (let i = 0; i < needed; i++) {
            const tokenIdx = (this.workerSessions.length + 1) % botTokens.length;
            const botToken = botTokens[tokenIdx];
            if (i > 0) {
              await new Promise((r) => setTimeout(r, 250));
            }
            const workerClient = new TelegramClient(
              new StringSession(''),
              config.telegramApiId,
              config.telegramApiHash,
              {
                connection: ConnectionTCPAbridged,
                connectionRetries: 2,
                useWSS: false,
              }
            );
            try {
              await Promise.race([
                workerClient.start({ botAuthToken: botToken }),
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('Worker bot session start timeout')), 12_000)
                ),
              ]);
              this.workerSessions.push({ client: workerClient, botToken });
            } catch (err) {
              await workerClient.disconnect().catch(() => {});
              const floodWait = parseTelegramFloodWaitSec(err);
              logger.warn('telegram_worker_session_connect_skipped', {
                sessionIndex: i + 1,
                floodWaitSec: floodWait ?? undefined,
                message: err instanceof Error ? err.message : String(err),
              });
              // Stop opening further sessions if Telegram asks for flood backoff
              if (floodWait) break;
            }
          }
        })().finally(() => {
          this.workerPoolInitPromise = null;
        });
      }
      await this.workerPoolInitPromise;
    }

    for (const w of this.workerSessions.slice(0, targetExtra)) {
      if (w.client.connected) {
        result.push(w);
      }
    }
    return result;
  }

  /**
   * High-throughput multi-session parallel MTProto downloader.
   * Uses independent MTProto bot auth_key sessions (bypassing Telegram's ~2 MB/s per-auth-key cap),
   * 1 MB chunks (with automatic 512 KB fallback on LIMIT_INVALID), ConnectionTCPAbridged, and
   * pipelined workers writing directly to positional disk offsets.
   */
  private async downloadDocumentParallel(
    rawMessage: Api.Message,
    destPath: string,
    totalSizeBytes: number,
    gate: TelegramTransferGate,
    speedSamples: SpeedSample[],
    onProgress: (
      receivedBytes: number,
      speedBytesPerSec: number,
      telemetry?: { activeLanes: number; activeSessions: number }
    ) => void
  ): Promise<void> {
    const primaryClient = this.client!;
    const media = rawMessage.media as Api.MessageMediaDocument;
    const doc = media?.document as Api.Document;
    if (!doc || doc.className !== 'Document') {
      throw new Error('Telegram message does not contain a downloadable document.');
    }

    const primaryLocation = new Api.InputDocumentFileLocation({
      id: doc.id,
      accessHash: doc.accessHash,
      fileReference: doc.fileReference,
      thumbSize: '',
    });

    let chunkSize = TELEGRAM_MTPROTO_CHUNK_BYTES; // Start at 1 MB; auto-fallback to 512 KB if DC rejects
    let activeDcId = doc.dcId || primaryClient.session.dcId;
    let receivedBytes = 0;
    let liveTelemetry: { activeLanes: number; activeSessions: number } | undefined;

    const recordBytes = (n: number) => {
      if (gate.isCancelled) return;
      receivedBytes += n;
      const now = Date.now();
      speedSamples.push({ ts: now, bytes: n });
      const cutoff = now - 5_000;
      while (speedSamples.length > 0 && speedSamples[0].ts < cutoff) {
        speedSamples.shift();
      }
      const speed = gate.isPaused ? 0 : computeRollingDownloadSpeed(speedSamples, now, 4_000);
      onProgress(receivedBytes, speed, liveTelemetry);
    };

    const fetchChunkWithSlot = async (
      slotClient: TelegramClient,
      sender: MTProtoSender,
      slotLocation: Api.InputDocumentFileLocation,
      offset: number,
      limit: number
    ): Promise<Buffer> => {
      const req = new Api.upload.GetFile({
        location: slotLocation,
        offset: bigInt(offset),
        limit,
        precise: true,
      });
      const result = await slotClient.invokeWithSender(req, sender);
      if (result instanceof Api.upload.FileCdnRedirect) {
        throw new Error('CDN_REDIRECT_UNSUPPORTED');
      }
      const bytes = (result as Api.upload.File).bytes;
      return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    };

    // Step 1: Fetch chunk 0 using primaryClient.getSender(activeDcId) to warm & authorize the DC,
    // resolve any FileMigrateError, and probe 1 MB chunk support (auto-fallback to 512 KB).
    let primarySender = await primaryClient.getSender(activeDcId);
    let firstChunkBytes: Buffer | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      await gate.waitIfPaused();
      try {
        firstChunkBytes = await fetchChunkWithSlot(
          primaryClient,
          primarySender,
          primaryLocation,
          0,
          chunkSize
        );
        break;
      } catch (err) {
        gate.throwIfCancelled();
        if (err instanceof FileMigrateError) {
          activeDcId = err.newDc;
          primarySender = await primaryClient.getSender(activeDcId);
          continue;
        }
        if (chunkSize > TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES && isTelegramChunkLimitError(err)) {
          chunkSize = TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES;
          logger.info('telegram_chunk_size_fallback', { chunkSize });
          continue;
        }
        const floodWait = parseTelegramFloodWaitSec(err);
        if (floodWait) {
          await gate.sleepInterruptible(floodWait * 1000);
          continue;
        }
        throw err;
      }
    }

    if (!firstChunkBytes) {
      throw new Error('Could not fetch initial video chunk from Telegram.');
    }

    const plan = computeTelegramChunkPlan(totalSizeBytes, {
      chunkSize,
      maxSessions: config.telegramWorkerSessions,
      maxSenders: config.telegramParallelSenders,
      pipelinePerSender: config.telegramPipelineDepth,
    });
    const totalChunks = plan.totalChunks;

    const fd = await fs.promises.open(destPath, 'wx+');
    const dedicatedSenders: MTProtoSender[] = [];

    try {
      await fd.write(firstChunkBytes, 0, firstChunkBytes.length, 0);
      recordBytes(firstChunkBytes.length);

      // If the entire file fit in chunk 0, we're done!
      if (totalChunks <= 1 || firstChunkBytes.length < chunkSize) {
        return;
      }

      // Step 2: Spin up independent bot auth-key sessions (each with its own Telegram bandwidth bucket)
      // and sequentially open sockets per session so GramJS never races on shared `_initRequest.query`.
      const sessions = await this.ensureWorkerSessions(plan.sessionCount);

      interface LaneSlot {
        client: TelegramClient;
        sender: MTProtoSender;
        location: Api.InputDocumentFileLocation;
      }

      const resolveLocationForSession = async (
        session: { client: TelegramClient; botToken: string }
      ): Promise<Api.InputDocumentFileLocation | null> => {
        if (session.botToken === config.telegramBotToken) {
          return primaryLocation;
        }
        if (!config.telegramChannelId) return null;
        try {
          const entity = await session.client.getEntity(config.telegramChannelId);
          const msgs = await session.client.getMessages(entity, { ids: [rawMessage.id] });
          const msg = msgs.find((m): m is Api.Message => Boolean(m && m.className === 'Message'));
          const mDoc = (msg?.media as Api.MessageMediaDocument | undefined)?.document as
            | Api.Document
            | undefined;
          if (!mDoc || mDoc.className !== 'Document') return null;
          return new Api.InputDocumentFileLocation({
            id: mDoc.id,
            accessHash: mDoc.accessHash,
            fileReference: mDoc.fileReference,
            thumbSize: '',
          });
        } catch (err) {
          logger.warn('telegram_extra_bot_location_skipped', {
            message: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      };

      const buildSlotsForSession = async (
        session: { client: TelegramClient; botToken: string },
        sessionIdx: number
      ): Promise<LaneSlot[]> => {
        const slotLocation = await resolveLocationForSession(session);
        if (!slotLocation) return [];

        const slots: LaneSlot[] = [];
        try {
          // Warm & authorize this session's own auth key on activeDcId first
          const baseSender =
            sessionIdx === 0 ? primarySender : await session.client.getSender(activeDcId);
          slots.push({ client: session.client, sender: baseSender, location: slotLocation });

          // Open extra dedicated TCP sockets sequentially on this session (zero _initRequest race!)
          const extraCount = Math.max(0, plan.socketsPerSession - 1);
          for (let e = 0; e < extraCount; e++) {
            const sender = session.client._createExportedSender(activeDcId);
            const rawSender = sender as unknown as {
              _onConnectionBreak?: unknown;
              _autoReconnect?: boolean;
            };
            rawSender._onConnectionBreak = undefined;
            rawSender._autoReconnect = false;
            try {
              await Promise.race([
                session.client._connectSender(sender, activeDcId),
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('Parallel sender connect timeout')), 10_000)
                ),
              ]);
              dedicatedSenders.push(sender);
              slots.push({ client: session.client, sender, location: slotLocation });
            } catch (err) {
              await sender.disconnect().catch(() => {});
              logger.warn('telegram_parallel_sender_connect_skipped', {
                sessionIdx,
                dcId: activeDcId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }
        } catch (err) {
          logger.warn('telegram_worker_dc_init_skipped', {
            sessionIdx,
            dcId: activeDcId,
            message: err instanceof Error ? err.message : String(err),
          });
        }
        return slots;
      };

      const perSessionSlots = await Promise.all(
        sessions.map((session, idx) => buildSlotsForSession(session, idx))
      );
      const lanePool: LaneSlot[] = [];
      let activeSessionCount = 0;
      for (const sessionSlots of perSessionSlots) {
        if (sessionSlots.length > 0) {
          activeSessionCount += 1;
          lanePool.push(...sessionSlots);
        }
      }

      if (lanePool.length === 0) {
        activeSessionCount = 1;
        lanePool.push({
          client: primaryClient,
          sender: primarySender,
          location: primaryLocation,
        });
      }

      const activeLanes = Math.min(totalChunks - 1, lanePool.length * plan.workersPerSender);
      liveTelemetry = {
        activeLanes: Math.max(1, activeLanes),
        activeSessions: Math.max(1, activeSessionCount),
      };
      onProgress(receivedBytes, 0, liveTelemetry);

      logger.info('telegram_parallel_download_started', {
        dcId: activeDcId,
        sessions: liveTelemetry.activeSessions,
        sockets: lanePool.length,
        workers: liveTelemetry.activeLanes,
        chunkKB: Math.round(chunkSize / 1024),
        totalChunks,
        sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
      });

      // Step 3: Pull remaining chunks 1..totalChunks-1 across all independent auth-key slots
      // with pipelined lanes and coordinated FLOOD_WAIT backoff.
      let nextChunkIdx = 1;
      let fatalError: Error | null = null;
      let sharedFloodPauseUntilMs = 0;
      const MAX_RETRIES = 6;

      const waitIfFloodPaused = async () => {
        const remaining = sharedFloodPauseUntilMs - Date.now();
        if (remaining > 0) {
          await gate.sleepInterruptible(remaining);
        }
      };

      const runWorker = async (slotIndex: number) => {
        while (!fatalError && !gate.isCancelled) {
          await gate.waitIfPaused();
          await waitIfFloodPaused();
          const chunkIdx = nextChunkIdx++;
          if (chunkIdx >= totalChunks) break;

          const offset = chunkIdx * chunkSize;
          let success = false;
          let lastErr: unknown = null;

          for (let attempt = 0; attempt < MAX_RETRIES && !fatalError && !gate.isCancelled; attempt++) {
            await gate.waitIfPaused();
            await waitIfFloodPaused();
            try {
              const slot = lanePool[(slotIndex + attempt) % lanePool.length];
              const buf = await fetchChunkWithSlot(
                slot.client,
                slot.sender,
                slot.location,
                offset,
                chunkSize
              );
              gate.throwIfCancelled();
              if (buf.length > 0) {
                await fd.write(buf, 0, buf.length, offset);
                recordBytes(buf.length);
              }
              success = true;
              break;
            } catch (err) {
              if (err instanceof TelegramTransferCancelledError || gate.isCancelled) {
                throw new TelegramTransferCancelledError();
              }
              lastErr = err;
              const floodWait = parseTelegramFloodWaitSec(err);
              if (floodWait) {
                sharedFloodPauseUntilMs = Math.max(
                  sharedFloodPauseUntilMs,
                  Date.now() + floodWait * 1000
                );
                await waitIfFloodPaused();
                continue;
              }
              if (err instanceof FileMigrateError) {
                activeDcId = err.newDc;
                const slot = lanePool[slotIndex % lanePool.length];
                slot.sender = await slot.client.getSender(activeDcId);
                continue;
              }
              if (attempt < MAX_RETRIES - 1) {
                await gate.sleepInterruptible(300 * (attempt + 1));
              }
            }
          }

          if (!success && !fatalError && !gate.isCancelled) {
            fatalError =
              lastErr instanceof Error
                ? lastErr
                : new Error(`Failed to fetch Telegram video chunk #${chunkIdx}`);
            break;
          }
        }
      };

      const workerPromises: Array<Promise<void>> = [];
      for (let s = 0; s < lanePool.length; s++) {
        for (let p = 0; p < plan.workersPerSender; p++) {
          workerPromises.push(runWorker(s));
        }
      }
      await Promise.all(workerPromises);

      gate.throwIfCancelled();
      if (fatalError) {
        throw fatalError;
      }
    } finally {
      await fd.close().catch(() => {});
      await Promise.all(dedicatedSenders.map((s) => s.disconnect().catch(() => {})));
    }
  }

  async getStatus(refresh = false): Promise<TelegramBridgeStatus> {
    const missingVars = this.getMissingVars();
    if (missingVars.length > 0) {
      return {
        configured: false,
        connected: false,
        mode: 'unconfigured',
        channelTitle: null,
        channelId: config.telegramChannelId || null,
        maxFileSizeGb: 2,
        error: null,
        missingVars,
        videos: [],
      };
    }

    await this.ensureCatalogLoadedFromDb();
    await this.ensureConnected();
    if (refresh && this.connected && config.telegramChannelId) {
      await this.refreshChannelHistory();
    }

    const nowMs = Date.now();
    const videos = deduplicateTelegramCatalog(
      Array.from(this.entries.values()).map((e) => {
        const snapshot = { ...e.item };
        if (snapshot.status === 'downloading' && e.speedSamples) {
          snapshot.speedBytesPerSec = computeRollingDownloadSpeed(e.speedSamples, nowMs, 4_000);
        } else if (snapshot.status === 'paused') {
          snapshot.speedBytesPerSec = 0;
        }
        return snapshot;
      })
    );

    return {
      configured: true,
      connected: this.connected,
      mode: 'mtproto',
      channelTitle: this.channelTitle,
      channelId: this.resolvedChannelId || config.telegramChannelId || null,
      maxFileSizeGb: 2,
      error: this.lastError,
      missingVars: [],
      videos,
    };
  }

  getActiveTransferMeta(telegramItemId: string): {
    status: TelegramChannelVideoItem['status'];
    startedByUserId?: number;
    targetRoomCode?: string;
  } | null {
    const entry = this.entries.get(telegramItemId);
    if (!entry) return null;
    return {
      status: entry.item.status,
      startedByUserId: entry.startedByUserId,
      targetRoomCode: entry.targetRoomCode,
    };
  }

  pauseImport(telegramItemId: string): { ok: boolean; item?: TelegramChannelVideoItem; error?: string } {
    const entry = this.entries.get(telegramItemId);
    if (!entry || !entry.gate) {
      return { ok: false, error: 'No active Telegram download found to pause.' };
    }
    if (entry.item.status !== 'downloading') {
      return { ok: false, error: `Cannot pause while status is "${entry.item.status}".` };
    }
    if (!entry.gate.pause()) {
      return { ok: false, error: 'Download is already paused.' };
    }
    entry.item.status = 'paused';
    entry.item.speedBytesPerSec = 0;
    return { ok: true, item: { ...entry.item } };
  }

  resumeImport(telegramItemId: string): { ok: boolean; item?: TelegramChannelVideoItem; error?: string } {
    const entry = this.entries.get(telegramItemId);
    if (!entry || !entry.gate) {
      return { ok: false, error: 'No paused Telegram download found to resume.' };
    }
    if (entry.item.status !== 'paused') {
      return { ok: false, error: `Cannot resume while status is "${entry.item.status}".` };
    }
    if (!entry.gate.resume()) {
      return { ok: false, error: 'Download could not be resumed.' };
    }
    entry.item.status = 'downloading';
    return { ok: true, item: { ...entry.item } };
  }

  cancelImport(telegramItemId: string): { ok: boolean; item?: TelegramChannelVideoItem; error?: string } {
    const entry = this.entries.get(telegramItemId);
    if (!entry || !entry.gate) {
      return { ok: false, error: 'No active Telegram transfer found to cancel.' };
    }
    entry.gate.cancel('Telegram download cancelled.');
    entry.item.status = 'available';
    entry.item.progressPercent = 0;
    entry.item.speedBytesPerSec = 0;
    entry.item.downloadedBytes = 0;
    entry.item.activeLanes = undefined;
    entry.item.activeSessions = undefined;
    entry.item.error = undefined;
    return { ok: true, item: { ...entry.item } };
  }

  /**
   * Downloads a forwarded Telegram video (up to 2 GB) via MTProto into the room's
   * local server storage, automatically fast-remuxing MKV / HEVC / DDP 5.1
   * into browser-playable faststart MP4 so every friend watches buffer-free.
   */
  async importVideoToRoom(params: {
    telegramItemId: string;
    roomCode: string;
    uploadedByUserId: number;
    uploadedByUsername: string;
  }): Promise<UploadedMediaRecord> {
    await this.ensureCatalogLoadedFromDb();
    const ok = await this.ensureConnected();
    if (!ok || !this.client) {
      throw new Error(this.lastError || 'Telegram channel connection is not active.');
    }

    const entry = this.entries.get(params.telegramItemId);
    if (!entry) {
      throw new Error('Forwarded Telegram video not found. Refresh the channel list and try again.');
    }

    if (entry.importPromise) {
      return entry.importPromise;
    }

    const gate = createTelegramTransferGate();
    const speedSamples: SpeedSample[] = [];
    entry.gate = gate;
    entry.speedSamples = speedSamples;
    entry.startedByUserId = params.uploadedByUserId;
    entry.targetRoomCode = params.roomCode;

    entry.importPromise = (async () => {
      const { item } = entry;
      const descriptor =
        resolveUploadedMediaDescriptor(item.filename, item.title) ||
        resolveUploadedMediaDescriptor(`${item.title || 'telegram_video'}.mp4`, item.title)!;

      const mediaId = generateUploadedMediaId();
      const rawPath = resolveConfinedMediaPath(mediaId, descriptor.extension, '.raw');
      const finalMp4Path = resolveConfinedMediaPath(mediaId, 'mp4');
      const finalNativePath = resolveConfinedMediaPath(mediaId, descriptor.extension);
      if (!rawPath || !finalMp4Path || !finalNativePath) {
        throw new Error('Could not allocate storage path for Telegram video.');
      }

      item.status = 'downloading';
      item.progressPercent = 1;
      item.speedBytesPerSec = 0;
      item.downloadedBytes = 0;
      item.activeLanes = undefined;
      item.activeSessions = undefined;
      item.error = undefined;

      try {
        const protectedIds = roomManager.getActiveMediaIds();
        protectedIds.add(mediaId);
        await enforceUploadStorageQuota(protectedIds);

        // Fetch a fresh Api.Message (valid fileReference) if loaded from DB after restart/spin-down
        let activeMessage = entry.rawMessage || (await this.resolveFreshMessage(entry));

        const runParallelDownload = async (msg: Api.Message) => {
          await this.downloadDocumentParallel(
            msg,
            rawPath,
            item.sizeBytes,
            gate,
            speedSamples,
            (received, speedBytesPerSec, telemetry) => {
              if (gate.isCancelled) return;
              item.downloadedBytes = received;
              item.speedBytesPerSec = gate.isPaused ? 0 : speedBytesPerSec;
              if (telemetry) {
                item.activeLanes = telemetry.activeLanes;
                item.activeSessions = telemetry.activeSessions;
              }
              if (item.sizeBytes > 0) {
                item.progressPercent = Math.min(99, Math.round((received / item.sizeBytes) * 100));
              }
            }
          );
        };

        try {
          await runParallelDownload(activeMessage);
        } catch (dlErr) {
          if (dlErr instanceof TelegramTransferCancelledError || gate.isCancelled) {
            await fs.promises.unlink(rawPath).catch(() => {});
            throw new TelegramTransferCancelledError();
          }
          const msgText = dlErr instanceof Error ? dlErr.message : String(dlErr);
          // Automatically refresh expired Telegram fileReference and retry once seamlessly
          if (/FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID/i.test(msgText)) {
            await fs.promises.unlink(rawPath).catch(() => {});
            activeMessage = await this.resolveFreshMessage(entry);
            await runParallelDownload(activeMessage);
          } else {
            await fs.promises.unlink(rawPath).catch(() => {});
            throw dlErr;
          }
        }

        gate.throwIfCancelled();

        // Inspect codecs: MKV / HEVC 10-bit / DDP 5.1 are automatically converted to browser-ready faststart MP4
        const probe = await probeLocalFileWithFfprobe(rawPath);
        gate.throwIfCancelled();
        const transcodeDecision = needsBrowserTranscode(probe, descriptor.extension);

        let finalPath = finalNativePath;
        let finalExt = descriptor.extension;
        let finalMime = descriptor.mimeType;

        if (transcodeDecision.needsRemux) {
          item.status = 'converting';
          item.progressPercent = 1;
          item.speedBytesPerSec = 0;

          await convertToBrowserPlayableMp4(rawPath, finalMp4Path, {
            probe,
            needsVideoTranscode: transcodeDecision.needsVideoTranscode,
            needsAudioTranscode: transcodeDecision.needsAudioTranscode,
            videoTag: transcodeDecision.videoTag,
            signal: gate.signal,
            onProgress: (pct) => {
              if (!gate.isCancelled) {
                item.progressPercent = pct;
              }
            },
          });

          await fs.promises.unlink(rawPath).catch(() => {});
          finalPath = finalMp4Path;
          finalExt = 'mp4';
          finalMime = 'video/mp4';
        } else {
          await fs.promises.rename(rawPath, finalNativePath);
        }

        gate.throwIfCancelled();
        const stat = await fs.promises.stat(finalPath);
        const finalDurationSec = probe?.durationSec || item.durationSec || 0;

        const record = await createUploadedMediaRecord({
          id: mediaId,
          roomCode: params.roomCode,
          originalFilename: finalExt === 'mp4' ? `${item.title}.mp4` : descriptor.sanitizedFilename,
          title: item.title,
          extension: finalExt,
          mimeType: finalMime,
          mediaKind: descriptor.mediaKind,
          sizeBytes: stat.size,
          durationSec: finalDurationSec,
          uploadedByUserId: params.uploadedByUserId,
          uploadedByUsername: params.uploadedByUsername,
        });

        item.status = 'ready';
        item.progressPercent = 100;
        item.speedBytesPerSec = 0;
        item.downloadedBytes = item.sizeBytes;
        item.uploadedMediaId = record.id;
        return record;
      } catch (err) {
        await fs.promises.unlink(rawPath).catch(() => {});
        await fs.promises.unlink(finalMp4Path).catch(() => {});
        await fs.promises.unlink(finalNativePath).catch(() => {});
        if (err instanceof TelegramTransferCancelledError || gate.isCancelled) {
          item.status = 'available';
          item.progressPercent = 0;
          item.speedBytesPerSec = 0;
          item.downloadedBytes = 0;
          item.activeLanes = undefined;
          item.activeSessions = undefined;
          item.error = undefined;
          throw new TelegramTransferCancelledError();
        }
        item.status = 'error';
        item.speedBytesPerSec = 0;
        item.error = err instanceof Error ? err.message : 'Failed to prepare Telegram video.';
        throw err;
      } finally {
        entry.importPromise = undefined;
        entry.gate = undefined;
        entry.speedSamples = undefined;
        entry.startedByUserId = undefined;
        entry.targetRoomCode = undefined;
      }
    })();

    return entry.importPromise;
  }
}

export const telegramChannelService = new TelegramChannelService();
