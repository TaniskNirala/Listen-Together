import fs from 'node:fs';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage } from 'telegram/events';
import { FileMigrateError } from 'telegram/errors';
import type { MTProtoSender } from 'telegram/network';
import { config } from './config';
import { db } from './db';
import { logger } from './logger';
import {
  computeRollingDownloadSpeed,
  computeTelegramChunkPlan,
  parseTelegramFloodWaitSec,
  type SpeedSample,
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
  status: 'available' | 'downloading' | 'converting' | 'ready' | 'error';
  progressPercent: number;
  speedBytesPerSec: number;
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
   * High-throughput parallel MTProto downloader.
   * Opens up to 6 dedicated MTProtoSender sockets to the file's DC with 2 pipelined 512 KB
   * upload.GetFile requests per socket (12 concurrent 512 KB chunks in flight) and writes
   * directly to positional disk offsets so 420 MB–2 GB movies download 8x–20x faster than
   * GramJS's default single-request iterDownload.
   */
  private async downloadDocumentParallel(
    rawMessage: Api.Message,
    destPath: string,
    totalSizeBytes: number,
    onProgress: (receivedBytes: number, speedBytesPerSec: number) => void
  ): Promise<void> {
    const client = this.client!;
    const media = rawMessage.media as Api.MessageMediaDocument;
    const doc = media?.document as Api.Document;
    if (!doc || doc.className !== 'Document') {
      throw new Error('Telegram message does not contain a downloadable document.');
    }

    const location = new Api.InputDocumentFileLocation({
      id: doc.id,
      accessHash: doc.accessHash,
      fileReference: doc.fileReference,
      thumbSize: '',
    });

    const plan = computeTelegramChunkPlan(totalSizeBytes, {
      maxSenders: config.telegramParallelSenders,
      pipelinePerSender: config.telegramPipelineDepth,
    });
    const chunkSize = plan.chunkSize;
    const totalChunks = plan.totalChunks;

    let activeDcId = doc.dcId || client.session.dcId;
    const speedSamples: SpeedSample[] = [];
    let receivedBytes = 0;

    const recordBytes = (n: number) => {
      receivedBytes += n;
      const now = Date.now();
      speedSamples.push({ ts: now, bytes: n });
      const cutoff = now - 5_000;
      while (speedSamples.length > 0 && speedSamples[0].ts < cutoff) {
        speedSamples.shift();
      }
      onProgress(receivedBytes, computeRollingDownloadSpeed(speedSamples, now, 4_000));
    };

    const fetchChunkWithSender = async (
      sender: MTProtoSender,
      offset: number,
      limit: number
    ): Promise<Buffer> => {
      const req = new Api.upload.GetFile({
        location,
        offset: bigInt(offset),
        limit,
        precise: true,
      });
      const result = await client.invokeWithSender(req, sender);
      if (result instanceof Api.upload.FileCdnRedirect) {
        throw new Error('CDN_REDIRECT_UNSUPPORTED');
      }
      const bytes = (result as Api.upload.File).bytes;
      return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    };

    // Step 1: Fetch chunk 0 using client.getSender(dcId) to warm & authorize the DC auth key
    // and resolve any FileMigrateError before opening the parallel turbo socket pool.
    let primarySender = await client.getSender(activeDcId);
    let firstChunkBytes: Buffer | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        firstChunkBytes = await fetchChunkWithSender(primarySender, 0, chunkSize);
        break;
      } catch (err) {
        if (err instanceof FileMigrateError) {
          activeDcId = err.newDc;
          primarySender = await client.getSender(activeDcId);
          continue;
        }
        const floodWait = parseTelegramFloodWaitSec(err);
        if (floodWait) {
          await new Promise((r) => setTimeout(r, floodWait * 1000));
          continue;
        }
        throw err;
      }
    }

    if (!firstChunkBytes) {
      throw new Error('Could not fetch initial video chunk from Telegram.');
    }

    const fd = await fs.promises.open(destPath, 'wx+');
    const dedicatedSenders: MTProtoSender[] = [];

    try {
      await fd.write(firstChunkBytes, 0, firstChunkBytes.length, 0);
      recordBytes(firstChunkBytes.length);

      // If the entire file fit in chunk 0, we're done!
      if (totalChunks <= 1 || firstChunkBytes.length < chunkSize) {
        return;
      }

      // Step 2: Spin up dedicated parallel MTProtoSender sockets to activeDcId with a tiny
      // 40ms stagger so Telegram DC handshakes succeed reliably across all 10+ sockets.
      // Detach _onConnectionBreak so disconnecting temporary workers never clears client auth keys.
      const desiredSockets = plan.senderCount;
      const connectWithTimeout = async (socketIdx: number): Promise<MTProtoSender | null> => {
        if (socketIdx > 0) {
          await new Promise((r) => setTimeout(r, Math.min(400, socketIdx * 40)));
        }
        const sender = client._createExportedSender(activeDcId);
        const rawSender = sender as unknown as {
          _onConnectionBreak?: unknown;
          _autoReconnect?: boolean;
        };
        rawSender._onConnectionBreak = undefined;
        rawSender._autoReconnect = false;
        try {
          await Promise.race([
            client._connectSender(sender, activeDcId),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Parallel sender connect timeout')), 12_000)
            ),
          ]);
          return sender;
        } catch (err) {
          await sender.disconnect().catch(() => {});
          logger.warn('telegram_parallel_sender_connect_skipped', {
            dcId: activeDcId,
            message: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      };

      const opened = await Promise.all(
        Array.from({ length: desiredSockets }, (_, idx) => connectWithTimeout(idx))
      );
      for (const s of opened) {
        if (s) dedicatedSenders.push(s);
      }

      const pool: MTProtoSender[] =
        dedicatedSenders.length > 0 ? dedicatedSenders : [primarySender];

      logger.info('telegram_parallel_download_started', {
        dcId: activeDcId,
        sockets: pool.length,
        workers: pool.length * plan.workersPerSender,
        totalChunks,
        sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
      });

      // Step 3: Pull remaining chunks 1..totalChunks-1 across all sockets with pipelined lanes
      // and coordinated FLOOD_WAIT backoff so high lane counts never hammer Telegram into bans.
      let nextChunkIdx = 1;
      let fatalError: Error | null = null;
      let sharedFloodPauseUntilMs = 0;
      const MAX_RETRIES = 6;

      const waitIfFloodPaused = async () => {
        const remaining = sharedFloodPauseUntilMs - Date.now();
        if (remaining > 0) {
          await new Promise((r) => setTimeout(r, remaining));
        }
      };

      const runWorker = async (senderSlot: number) => {
        while (!fatalError) {
          await waitIfFloodPaused();
          const chunkIdx = nextChunkIdx++;
          if (chunkIdx >= totalChunks) break;

          const offset = chunkIdx * chunkSize;
          let success = false;
          let lastErr: unknown = null;

          for (let attempt = 0; attempt < MAX_RETRIES && !fatalError; attempt++) {
            await waitIfFloodPaused();
            try {
              const sender = pool[(senderSlot + attempt) % pool.length];
              const buf = await fetchChunkWithSender(sender, offset, chunkSize);
              if (buf.length > 0) {
                await fd.write(buf, 0, buf.length, offset);
                recordBytes(buf.length);
              }
              success = true;
              break;
            } catch (err) {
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
                pool[senderSlot % pool.length] = await client.getSender(activeDcId);
                continue;
              }
              // On transient socket/timeout errors, try shifting to another healthy socket in the pool
              if (attempt < MAX_RETRIES - 1) {
                await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
              }
            }
          }

          if (!success && !fatalError) {
            fatalError =
              lastErr instanceof Error
                ? lastErr
                : new Error(`Failed to fetch Telegram video chunk #${chunkIdx}`);
            break;
          }
        }
      };

      const workerPromises: Array<Promise<void>> = [];
      for (let s = 0; s < pool.length; s++) {
        for (let p = 0; p < plan.workersPerSender; p++) {
          workerPromises.push(runWorker(s));
        }
      }
      await Promise.all(workerPromises);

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

    const videos = deduplicateTelegramCatalog(
      Array.from(this.entries.values()).map((e) => ({ ...e.item }))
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
            (received, speedBytesPerSec) => {
              item.speedBytesPerSec = speedBytesPerSec;
              if (item.sizeBytes > 0) {
                item.progressPercent = Math.min(99, Math.round((received / item.sizeBytes) * 100));
              }
            }
          );
        };

        try {
          await runParallelDownload(activeMessage);
        } catch (dlErr) {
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

        // Inspect codecs: MKV / HEVC 10-bit / DDP 5.1 are automatically converted to browser-ready faststart MP4
        const probe = await probeLocalFileWithFfprobe(rawPath);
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
            onProgress: (pct) => {
              item.progressPercent = pct;
            },
          });

          await fs.promises.unlink(rawPath).catch(() => {});
          finalPath = finalMp4Path;
          finalExt = 'mp4';
          finalMime = 'video/mp4';
        } else {
          await fs.promises.rename(rawPath, finalNativePath);
        }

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
        item.uploadedMediaId = record.id;
        return record;
      } catch (err) {
        item.status = 'error';
        item.error = err instanceof Error ? err.message : 'Failed to prepare Telegram video.';
        await fs.promises.unlink(rawPath).catch(() => {});
        throw err;
      } finally {
        entry.importPromise = undefined;
      }
    })();

    return entry.importPromise;
  }
}

export const telegramChannelService = new TelegramChannelService();
