import fs from 'node:fs';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage } from 'telegram/events';
import { FileMigrateError } from 'telegram/errors';
import type { AuthKey } from 'telegram/crypto/AuthKey';
import { MTProtoSender } from 'telegram/network';
import { ConnectionTCPFull, ConnectionTCPObfuscated } from 'telegram/network/connection';
import { LAYER } from 'telegram/tl/AllTLObjects';
import { config } from './config';
import { db } from './db';
import { FastPromisedNetSockets } from './fastPromisedNetSocket';
import { logger } from './logger';
import {
  buildTelegramBotTokenList,
  computeRollingDownloadSpeed,
  computeSafeRuntimeDownloadLimits,
  computeTelegramChunkPlan,
  createTelegramTransferGate,
  formatServerError,
  formatTelegramConnectError,
  formatTelegramTransferFailure,
  isTelegramAccessTokenInvalidError,
  isTelegramChunkLimitError,
  parseTelegramFloodWaitSec,
  raceWithGateAndTimeout,
  selectTelegramDcCandidates,
  TelegramTransferCancelledError,
  TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES,
  type SpeedSample,
  type TelegramDcEndpoint,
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
  getUploadedMediaById,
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

type MtProtoConnectionCtor = typeof ConnectionTCPFull | typeof ConnectionTCPObfuscated;

/**
 * GramJS's default StringSession / MemorySession drops auth keys for non-home DCs
 * (`if (dcId !== this.dcId) return undefined`), forcing repeated DH handshakes and
 * ExportAuthorization calls on file-DC downloads. Cache keys per DC in memory.
 */
class MultiDcStringSession extends StringSession {
  private dcAuthKeys = new Map<number, AuthKey>();

  override getAuthKey(dcId?: number): AuthKey | undefined {
    if (!dcId || dcId === this.dcId) {
      return this.authKey;
    }
    return this.dcAuthKeys.get(dcId);
  }

  override setAuthKey(authKey?: AuthKey, dcId?: number): undefined {
    if (!dcId || dcId === this.dcId) {
      this.authKey = authKey;
      if (dcId && authKey) {
        this.dcAuthKeys.set(dcId, authKey);
      } else if (dcId) {
        this.dcAuthKeys.delete(dcId);
      }
      return undefined;
    }
    if (authKey) {
      this.dcAuthKeys.set(dcId, authKey);
    } else {
      this.dcAuthKeys.delete(dcId);
    }
    return undefined;
  }
}

class TelegramChannelService {
  private client: TelegramClient | null = null;
  private activePrimaryBotToken: string | null = null;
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

  private getConfiguredBotTokens(): string[] {
    return buildTelegramBotTokenList(config.telegramBotToken, config.telegramExtraBotTokens);
  }

  private getActivePrimaryBotToken(): string {
    return this.activePrimaryBotToken || this.getConfiguredBotTokens()[0] || config.telegramBotToken;
  }

  getMissingVars(): string[] {
    const missing: string[] = [];
    if (!config.telegramApiId) missing.push('TELEGRAM_API_ID');
    if (!config.telegramApiHash) missing.push('TELEGRAM_API_HASH');
    if (this.getConfiguredBotTokens().length === 0) missing.push('TELEGRAM_BOT_TOKEN');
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

  async ensureCatalogLoadedFromDb(): Promise<void> {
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

  /**
   * Builds a GramJS client configured with `MultiDcStringSession`, safe packet framing
   * (`ConnectionTCPFull` or `ConnectionTCPObfuscated` — avoiding `ConnectionTCPAbridged`'s
   * unbuffered `read()` bug that truncates >1.5 KB `upload.GetFile` packets), and a fixed
   * `getDC()` resolver that honors DC flags/ports instead of hardcoding port 443.
   */
  private createMtProtoClient(
    ConnectionClass: MtProtoConnectionCtor = ConnectionTCPFull,
    connectionRetries = 3
  ): TelegramClient {
    const client = new TelegramClient(
      new MultiDcStringSession(''),
      config.telegramApiId,
      config.telegramApiHash,
      {
        connection: ConnectionClass,
        networkSocket: FastPromisedNetSockets,
        connectionRetries,
        retryDelay: 500,
        timeout: 10,
        useWSS: false,
      }
    );

    const preferObfuscated = ConnectionClass === ConnectionTCPObfuscated;
    const internalClient = client as unknown as {
      _config?: Api.Config;
      _useIPV6?: boolean;
      getDC: (dcId: number, downloadDC?: boolean, web?: boolean) => Promise<{
        id: number;
        ipAddress: string;
        port: number;
      }>;
    };
    const originalGetDc = internalClient.getDC.bind(client);

    internalClient.getDC = async (dcId: number, downloadDC = false, web = false) => {
      if (web) {
        return originalGetDc(dcId, downloadDC, web);
      }
      if (!internalClient._config) {
        internalClient._config = await client.invoke(new Api.help.GetConfig());
      }
      const candidates = selectTelegramDcCandidates(internalClient._config.dcOptions || [], dcId, {
        useIpv6: Boolean(internalClient._useIPV6),
        preferObfuscated,
      });
      if (candidates.length > 0) {
        const picked =
          (downloadDC ? candidates.find((c) => c.mediaOnly) : undefined) || candidates[0];
        return {
          id: picked.id,
          ipAddress: picked.ipAddress,
          port: picked.port,
        };
      }
      return originalGetDc(dcId, downloadDC, web);
    };

    return client;
  }

  async ensureConnected(): Promise<boolean> {
    if (!this.isConfigured()) {
      this.connected = false;
      return false;
    }
    if (this.client && !this.client.connected) {
      this.connected = false;
      this.channelEntity = null;
      this.client = null;
    }
    if (this.connected && this.client) return true;
    if (this.connectingPromise) {
      await this.connectingPromise;
      return this.connected;
    }

    this.connectingPromise = (async () => {
      const candidateTokens = this.getConfiguredBotTokens();
      let connectedClient: TelegramClient | null = null;
      let chosenToken: string | null = null;
      let lastConnectErr: unknown = null;

      try {
        for (let idx = 0; idx < candidateTokens.length; idx++) {
          const botToken = candidateTokens[idx];
          const client = this.createMtProtoClient(ConnectionTCPFull, 3);
          try {
            await client.start({
              botAuthToken: botToken,
            });
            connectedClient = client;
            chosenToken = botToken;
            if (idx > 0) {
              logger.warn('telegram_primary_bot_token_fallback_connected', {
                fallbackIndex: idx,
              });
            }
            break;
          } catch (err) {
            await client.destroy().catch(() => client.disconnect().catch(() => {}));
            lastConnectErr = err;
            const hasMoreTokens = idx + 1 < candidateTokens.length;
            if (isTelegramAccessTokenInvalidError(err) && hasMoreTokens) {
              logger.warn('telegram_bot_token_rejected_trying_fallback', {
                failedIndex: idx,
                remainingTokens: candidateTokens.length - idx - 1,
                reason: formatServerError(err),
              });
              continue;
            }
            throw err;
          }
        }

        if (!connectedClient || !chosenToken) {
          throw lastConnectErr instanceof Error
            ? lastConnectErr
            : new Error('Could not connect to Telegram MTProto.');
        }

        // Listen live for every new video forwarded into any channel where this bot is Admin
        connectedClient.addEventHandler((event) => {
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

        this.client = connectedClient;
        this.activePrimaryBotToken = chosenToken;
        this.connected = true;
        this.lastError = null;

        if (config.telegramChannelId) {
          await this.refreshChannelHistory();
        }
        logger.info('telegram_mtproto_connected', {
          channelId: config.telegramChannelId || 'any-bot-channel',
        });

        // Pre-warm distinct extra bot sessions in background right after boot so DC migration/auth finishes before downloads start
        const extraBotTokens = buildTelegramBotTokenList(
          chosenToken,
          config.telegramExtraBotTokens
        );
        if (extraBotTokens.length > 1) {
          void this.ensureWorkerSessions(extraBotTokens.length).catch(() => {});
        }
      } catch (err) {
        this.connected = false;
        this.activePrimaryBotToken = null;
        this.lastError = formatTelegramConnectError(err);
        logger.error('telegram_mtproto_connect_failed', {
          message: this.lastError,
          rawMessage: formatServerError(err),
        });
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

  private clearStuckExportedSender(client: TelegramClient, dcId: number): void {
    try {
      const internal = client as unknown as {
        _exportedSenderPromises?: Map<number, Promise<unknown>>;
      };
      internal._exportedSenderPromises?.delete(dcId);
    } catch {
      // ignore internal GramJS cache reset errors
    }
  }

  private async getDcEndpoints(
    client: TelegramClient,
    dcId: number,
    preferObfuscated: boolean,
    gate: TelegramTransferGate
  ): Promise<TelegramDcEndpoint[]> {
    const internal = client as unknown as {
      _config?: Api.Config;
      _useIPV6?: boolean;
    };
    if (!internal._config) {
      internal._config = await raceWithGateAndTimeout(client.invoke(new Api.help.GetConfig()), {
        gate,
        timeoutMs: 8_000,
        label: 'Load Telegram DC configuration',
      });
    }
    const candidates = selectTelegramDcCandidates(internal._config?.dcOptions || [], dcId, {
      useIpv6: Boolean(internal._useIPV6),
      preferObfuscated,
    });
    if (candidates.length > 0) {
      return candidates;
    }
    const fallbackDc = await raceWithGateAndTimeout(client.getDC(dcId), {
      gate,
      timeoutMs: 8_000,
      label: `Resolve Telegram DC ${dcId}`,
    });
    return [
      {
        id: fallbackDc.id,
        ipAddress: fallbackDc.ipAddress,
        port: fallbackDc.port,
        mediaOnly: false,
        tcpoOnly: false,
      },
    ];
  }

  /**
   * Connects a fresh bounded `MTProtoSender` directly to a specific DC endpoint without
   * entering GramJS's infinite `while (true)` `_connectSender` retry loop or mutating the
   * client's shared `_initRequest.query`.
   */
  private async connectBoundedDcSender(
    client: TelegramClient,
    dcId: number,
    ConnectionClass: MtProtoConnectionCtor,
    gate: TelegramTransferGate,
    options: {
      endpointIndex?: number;
      timeoutMs?: number;
    } = {}
  ): Promise<{ sender: MTProtoSender; endpoint: TelegramDcEndpoint; owned: boolean }> {
    const { endpointIndex = 0, timeoutMs = 8_000 } = options;
    if (!client.connected) {
      await raceWithGateAndTimeout(client.connect(), {
        gate,
        timeoutMs: 10_000,
        label: 'Reconnect Telegram client',
      });
    }

    const preferObfuscated = ConnectionClass === ConnectionTCPObfuscated;
    const endpoints = await this.getDcEndpoints(client, dcId, preferObfuscated, gate);
    const orderedEndpoints: TelegramDcEndpoint[] = [];
    for (let i = 0; i < endpoints.length; i++) {
      orderedEndpoints.push(endpoints[(endpointIndex + i) % endpoints.length]);
    }

    const internalClient = client as unknown as {
      _log: ConstructorParameters<typeof MTProtoSender>[1]['logger'];
      _retryDelay?: number;
      _timeout?: number;
      _securityChecks?: boolean;
      _exportedSenderPromises?: Map<number, Promise<MTProtoSender>>;
      _initRequest?: Api.InitConnection;
      _authKeyCallback?: (authKey: AuthKey, dcId: number) => Promise<void>;
    };

    let lastErr: unknown = null;
    const maxEndpointsToTry = Math.min(orderedEndpoints.length, 4);

    for (let idx = 0; idx < maxEndpointsToTry; idx++) {
      gate.throwIfCancelled();
      const endpoint = orderedEndpoints[idx];
      const existingAuthKey = client.session.getAuthKey(dcId);

      const sender = new MTProtoSender(existingAuthKey, {
        logger: internalClient._log,
        dcId,
        retries: 1,
        reconnectRetries: 0,
        delay: internalClient._retryDelay ?? 400,
        autoReconnect: false,
        connectTimeout: Math.min(internalClient._timeout ?? 10, 8),
        authKeyCallback: async (authKey: AuthKey, keyDcId: number) => {
          client.session.setAuthKey(authKey, keyDcId);
        },
        isMainSender: false,
        client,
        securityChecks: internalClient._securityChecks ?? true,
        _exportedSenderPromises: internalClient._exportedSenderPromises ?? new Map(),
      });

      const conn = new ConnectionClass({
        ip: endpoint.ipAddress,
        port: endpoint.port,
        dcId,
        loggers: internalClient._log,
        socket: client.networkSocket,
        testServers: client.testServers,
      });

      try {
        const connected = await raceWithGateAndTimeout(sender.connect(conn, false), {
          gate,
          timeoutMs,
          label: `Connect to Telegram DC ${dcId} (${endpoint.ipAddress}:${endpoint.port})`,
        });
        if (!connected || !sender.isConnected()) {
          throw new Error(
            `Could not establish MTProto connection to DC ${dcId} (${endpoint.ipAddress}:${endpoint.port}).`
          );
        }

        if (client.session.dcId !== dcId && !sender._authenticated) {
          const auth = await raceWithGateAndTimeout(
            client.invoke(new Api.auth.ExportAuthorization({ dcId })),
            {
              gate,
              timeoutMs: 7_000,
              label: `Export authorization for DC ${dcId}`,
            }
          );
          const baseInit = internalClient._initRequest;
          const initConn = new Api.InitConnection({
            apiId: baseInit?.apiId ?? config.telegramApiId,
            deviceModel: baseInit?.deviceModel || 'PulseRoom',
            systemVersion: baseInit?.systemVersion || 'Linux',
            appVersion: baseInit?.appVersion || '1.0',
            langCode: baseInit?.langCode || 'en',
            langPack: '',
            systemLangCode: baseInit?.systemLangCode || 'en',
            proxy: baseInit?.proxy,
            query: new Api.auth.ImportAuthorization({
              id: auth.id,
              bytes: auth.bytes,
            }),
          });
          const req = new Api.InvokeWithLayer({
            layer: LAYER,
            query: initConn,
          });
          try {
            const authPromise = sender.send(req);
            if (authPromise) {
              await raceWithGateAndTimeout(authPromise, {
                gate,
                timeoutMs: 7_000,
                label: `Authorize Telegram DC ${dcId} session`,
              });
            }
            sender._authenticated = true;
          } catch (authErr) {
            const authMsg =
              authErr instanceof Error ? authErr.message : String(authErr);
            if (/DC_ID_INVALID/i.test(authMsg)) {
              sender._authenticated = true;
            } else {
              throw authErr;
            }
          }
        }

        sender.dcId = dcId;
        sender.userDisconnected = false;
        return { sender, endpoint, owned: true };
      } catch (err) {
        await sender.disconnect().catch(() => {});
        if (err instanceof TelegramTransferCancelledError || gate.isCancelled) {
          throw new TelegramTransferCancelledError();
        }
        lastErr = err;
        logger.warn('telegram_dc_endpoint_connect_failed', {
          dcId,
          ip: endpoint.ipAddress,
          port: endpoint.port,
          transport: ConnectionClass.name,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    throw lastErr instanceof Error
      ? lastErr
      : new Error(`Could not connect to Telegram DC ${dcId}.`);
  }

  private async getSafeDcSender(
    client: TelegramClient,
    dcId: number,
    gate: TelegramTransferGate,
    options: {
      preferPrimarySocket?: boolean;
      ConnectionClass?: MtProtoConnectionCtor;
      endpointIndex?: number;
      timeoutMs?: number;
    } = {}
  ): Promise<{ sender: MTProtoSender; owned: boolean; endpoint?: TelegramDcEndpoint }> {
    const {
      preferPrimarySocket = true,
      ConnectionClass = ConnectionTCPFull,
      endpointIndex = 0,
      timeoutMs = 8_000,
    } = options;

    if (!client.connected) {
      await raceWithGateAndTimeout(client.connect(), {
        gate,
        timeoutMs: 10_000,
        label: 'Reconnect Telegram client',
      });
    }
    const homeDcId = client.session?.dcId;
    if (preferPrimarySocket && homeDcId && dcId === homeDcId && endpointIndex === 0) {
      const directSender = await raceWithGateAndTimeout(
        client.getSender(undefined as unknown as number),
        { gate, timeoutMs: 6_000, label: 'Acquire primary Telegram sender' }
      );
      if (directSender && directSender.isConnected()) {
        return { sender: directSender, owned: false };
      }
    }

    this.clearStuckExportedSender(client, dcId);
    const connected = await this.connectBoundedDcSender(client, dcId, ConnectionClass, gate, {
      endpointIndex,
      timeoutMs,
    });
    return {
      sender: connected.sender,
      owned: connected.owned,
      endpoint: connected.endpoint,
    };
  }

  /**
   * Fetches a live Api.Message (with a fresh fileReference) for a stored channel video ID.
   * Essential after Render spin-down or when Telegram file references expire.
   */
  private async resolveFreshMessage(
    entry: InternalTelegramEntry,
    gate?: TelegramTransferGate
  ): Promise<Api.Message> {
    if (!this.client || !this.connected) {
      throw new Error('Telegram client is not connected.');
    }
    const runFetch = async () => {
      const entity = await this.resolveChannelEntity();
      if (!entity) {
        throw new Error('Telegram channel could not be resolved.');
      }
      const fetched = await this.client!.getMessages(entity, { ids: [entry.item.messageId] });
      const fresh = fetched.find((m): m is Api.Message => Boolean(m && m.className === 'Message'));
      if (!fresh || !fresh.media) {
        throw new Error(
          'This video message could not be found in your Telegram channel anymore. Re-forward it and click Refresh.'
        );
      }
      entry.rawMessage = fresh;
      return fresh;
    };

    return gate
      ? raceWithGateAndTimeout(runFetch(), {
          gate,
          timeoutMs: 12_000,
          label: 'Fetch video info from Telegram',
        })
      : runFetch();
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
    desiredSessions: number,
    gate?: TelegramTransferGate
  ): Promise<Array<{ client: TelegramClient; botToken: string }>> {
    const primary = this.client;
    if (!primary) return [];

    const activePrimaryToken = this.getActivePrimaryBotToken();
    const result: Array<{ client: TelegramClient; botToken: string }> = [
      { client: primary, botToken: activePrimaryToken },
    ];
    const botTokens = buildTelegramBotTokenList(
      activePrimaryToken,
      config.telegramExtraBotTokens
    );
    // Single bot token: never open a second session with the same token (which triggers
    // duplicate bot logins, 8s auth timeouts, and extra TCP sockets on Telegram).
    if (botTokens.length <= 1) {
      return result;
    }
    const maxSafeSessions = Math.min(desiredSessions, config.telegramWorkerSessions, botTokens.length);
    const targetExtra = Math.max(0, maxSafeSessions - 1);
    if (targetExtra === 0) {
      return result;
    }

    // Prune any disconnected cached worker clients
    this.workerSessions = this.workerSessions.filter((w) => w.client.connected);

    if (this.workerSessions.length < targetExtra) {
      if (!this.workerPoolInitPromise) {
        this.workerPoolInitPromise = (async () => {
          const activeTokens = new Set(this.workerSessions.map((w) => w.botToken));
          const remainingTokens = botTokens.slice(1).filter((token) => !activeTokens.has(token));
          const needed = targetExtra - this.workerSessions.length;
          for (let i = 0; i < Math.min(needed, remainingTokens.length); i++) {
            if (gate?.isCancelled) break;
            const botToken = remainingTokens[i];
            if (i > 0) {
              await new Promise((r) => setTimeout(r, 200));
            }
            const workerClient = this.createMtProtoClient(ConnectionTCPFull, 2);
            try {
              // Bot auth often migrates DC4 -> DC5 before signing in (~12-16s on low-CPU hosts), so allow 25s
              const startPromise = workerClient.start({ botAuthToken: botToken });
              await (gate
                ? raceWithGateAndTimeout(startPromise, {
                    gate,
                    timeoutMs: 25_000,
                    label: 'Worker bot session connect',
                  })
                : Promise.race([
                    startPromise,
                    new Promise<never>((_, reject) =>
                      setTimeout(() => reject(new Error('Worker bot session start timeout (25s)')), 25_000)
                    ),
                  ]));
              this.workerSessions.push({ client: workerClient, botToken });
            } catch (err) {
              await workerClient.destroy().catch(() => workerClient.disconnect().catch(() => {}));
              if (err instanceof TelegramTransferCancelledError) {
                break;
              }
              const floodWait = parseTelegramFloodWaitSec(err);
              logger.warn('telegram_worker_session_connect_skipped', {
                sessionIndex: i + 1,
                floodWaitSec: floodWait ?? undefined,
                message: formatServerError(err),
              });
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

  private async downloadWithGramJsFallback(
    client: TelegramClient,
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
    let lastDownloaded = 0;
    let lastProgressAt = Date.now();
    const INITIAL_STALL_TIMEOUT_MS = 15_000;
    const ACTIVE_STALL_TIMEOUT_MS = 25_000;

    logger.info('telegram_gramjs_fallback_started', {
      messageId: rawMessage.id,
      sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
    });

    const downloadPromise = client.downloadMedia(rawMessage, {
      outputFile: destPath,
      progressCallback: (downloaded: bigInt.BigInteger) => {
        if (gate.isCancelled) {
          throw new TelegramTransferCancelledError();
        }
        const now = Date.now();
        const bytesNow = Number(downloaded.toString());
        const delta = Math.max(0, bytesNow - lastDownloaded);
        lastDownloaded = bytesNow;
        if (delta > 0) {
          lastProgressAt = now;
          speedSamples.push({ ts: now, bytes: delta });
          const cutoff = now - 5_000;
          while (speedSamples.length > 0 && speedSamples[0].ts < cutoff) {
            speedSamples.shift();
          }
        }
        const speed = gate.isPaused ? 0 : computeRollingDownloadSpeed(speedSamples, now, 4_000);
        onProgress(bytesNow, speed, { activeLanes: 1, activeSessions: 1 });
      },
    });

    // Guard fallback download against silent stalls & support immediate cancel
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearInterval(stallTimer);
        gate.signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new TelegramTransferCancelledError());
      };
      gate.signal.addEventListener('abort', onAbort, { once: true });

      const stallTimer = setInterval(() => {
        if (gate.isPaused || gate.isCancelled) {
          lastProgressAt = Date.now();
          return;
        }
        const limitMs = lastDownloaded > 0 ? ACTIVE_STALL_TIMEOUT_MS : INITIAL_STALL_TIMEOUT_MS;
        if (Date.now() - lastProgressAt > limitMs) {
          if (settled) return;
          settled = true;
          cleanup();
          reject(
            new Error(
              `Telegram download stalled (no bytes received for ${Math.round(limitMs / 1000)}s).`
            )
          );
        }
      }, 2_000);

      Promise.resolve(downloadPromise).then(
        () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
    });
  }

  /**
   * High-throughput multi-session parallel MTProto downloader.
   * Uses ConnectionTCPFull (with ConnectionTCPObfuscated fallback), caches per-DC auth keys,
   * rotates DC endpoints on connect/timeout errors, and scales concurrent sockets & sessions
   * cleanly without blocking chunk 0.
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
    ) => void,
    transportOptions: {
      client?: TelegramClient;
      ConnectionClass?: MtProtoConnectionCtor;
      allowExtraSessions?: boolean;
    } = {}
  ): Promise<void> {
    const primaryClient = transportOptions.client || this.client!;
    const ConnectionClass = transportOptions.ConnectionClass || ConnectionTCPFull;
    const allowExtraSessions = transportOptions.allowExtraSessions ?? ConnectionClass === ConnectionTCPFull;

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

    const activePrimaryToken = this.getActivePrimaryBotToken();
    const botTokens = buildTelegramBotTokenList(
      activePrimaryToken,
      config.telegramExtraBotTokens
    );
    const runtimeCaps = computeSafeRuntimeDownloadLimits({
      botTokenCount: botTokens.length,
      allowExtraSessions,
      configuredWorkerSessions: config.telegramWorkerSessions,
      configuredParallelSenders: config.telegramParallelSenders,
      configuredPipelineDepth: config.telegramPipelineDepth,
    });

    let chunkSize = runtimeCaps.preferredChunkSize;
    let usePrecise = true;
    let activeDcId = doc.dcId || primaryClient.session.dcId;
    let receivedBytes = 0;
    let lastProgressLogAt = Date.now();
    let liveTelemetry: { activeLanes: number; activeSessions: number } = {
      activeLanes: 1,
      activeSessions: 1,
    };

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
      if (now - lastProgressLogAt >= 15_000 && totalSizeBytes > 0) {
        lastProgressLogAt = now;
        logger.info('telegram_download_progress', {
          dcId: activeDcId,
          percent: Math.min(99, Math.round((receivedBytes / totalSizeBytes) * 100)),
          receivedMB: Number((receivedBytes / 1048576).toFixed(1)),
          sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
          speedMBs: Number((speed / 1048576).toFixed(2)),
          lanes: liveTelemetry.activeLanes,
        });
      }
      onProgress(receivedBytes, speed, liveTelemetry);
    };

    const fetchChunkWithSlot = async (
      slotClient: TelegramClient,
      sender: MTProtoSender,
      slotLocation: Api.InputDocumentFileLocation,
      offset: number,
      limit: number,
      precise = usePrecise,
      timeoutMs = 15_000
    ): Promise<Buffer> => {
      const req = new Api.upload.GetFile({
        location: slotLocation,
        offset: bigInt(offset),
        limit,
        precise,
      });
      const result = await raceWithGateAndTimeout(
        slotClient.invokeWithSender(req, sender),
        {
          gate,
          timeoutMs,
          label: `Telegram DC ${activeDcId} chunk fetch`,
        }
      );
      if (result instanceof Api.upload.FileCdnRedirect) {
        throw new Error('CDN_REDIRECT_UNSUPPORTED');
      }
      const bytes = (result as Api.upload.File).bytes;
      return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    };

    const dedicatedSenders = new Set<MTProtoSender>();
    const registerOwned = (acquired: { sender: MTProtoSender; owned: boolean }) => {
      if (acquired.owned) {
        dedicatedSenders.add(acquired.sender);
      }
      return acquired.sender;
    };

    try {
      // Step 1: Fetch chunk 0 cleanly with fast fail, DC migration, 512 KB step-down & endpoint rotation.
      let endpointOffset = 0;
      let primarySender = registerOwned(
        await this.getSafeDcSender(primaryClient, activeDcId, gate, {
          preferPrimarySocket: true,
          ConnectionClass,
          endpointIndex: endpointOffset,
          timeoutMs: 8_000,
        })
      );
      let firstChunkBytes: Buffer | null = null;
      let lastProbeErr: unknown = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        await gate.waitIfPaused();
        try {
          firstChunkBytes = await fetchChunkWithSlot(
            primaryClient,
            primarySender,
            primaryLocation,
            0,
            chunkSize,
            usePrecise,
            10_000
          );
          break;
        } catch (err) {
          if (err instanceof TelegramTransferCancelledError || gate.isCancelled) {
            throw new TelegramTransferCancelledError();
          }
          lastProbeErr = err;
          if (err instanceof FileMigrateError) {
            activeDcId = err.newDc;
            endpointOffset = 0;
            primarySender = registerOwned(
              await this.getSafeDcSender(primaryClient, activeDcId, gate, {
                preferPrimarySocket: true,
                ConnectionClass,
                endpointIndex: endpointOffset,
                timeoutMs: 8_000,
              })
            );
            continue;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          if (/FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID|FILEREF_UPGRADE_NEEDED/i.test(errMsg)) {
            throw err;
          }
          if (
            chunkSize > TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES &&
            (isTelegramChunkLimitError(err) || /timed out/i.test(errMsg))
          ) {
            chunkSize = TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES;
            logger.info('telegram_chunk_size_fallback', { chunkSize, reason: errMsg });
          }
          if (usePrecise && /LIMIT_INVALID|OFFSET_INVALID|PRECISE|timed out/i.test(errMsg)) {
            usePrecise = false;
          }
          const floodWait = parseTelegramFloodWaitSec(err);
          if (floodWait) {
            await gate.sleepInterruptible(floodWait * 1000);
            continue;
          }
          // Rotate to the next DC IP/port candidate (e.g. :443 <-> :80 <-> mediaOnly) on retry
          if (attempt < 2) {
            endpointOffset += 1;
            try {
              primarySender = registerOwned(
                await this.getSafeDcSender(primaryClient, activeDcId, gate, {
                  preferPrimarySocket: false,
                  ConnectionClass,
                  endpointIndex: endpointOffset,
                  timeoutMs: 8_000,
                })
              );
            } catch {
              // handled by loop/throw below
            }
            await gate.sleepInterruptible(300 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }

      if (!firstChunkBytes) {
        throw lastProbeErr instanceof Error
          ? lastProbeErr
          : new Error('Could not fetch initial video chunk from Telegram.');
      }

      const plan = computeTelegramChunkPlan(totalSizeBytes, {
        chunkSize,
        maxSessions: runtimeCaps.maxSessions,
        socketsPerSession: runtimeCaps.socketsPerSession,
        maxSenders: runtimeCaps.maxSenders,
        pipelinePerSender: runtimeCaps.pipelinePerSender,
      });
      const totalChunks = plan.totalChunks;

      const fd = await fs.promises.open(destPath, 'wx+');

      try {
        await fd.write(firstChunkBytes, 0, firstChunkBytes.length, 0);
        recordBytes(firstChunkBytes.length);

        logger.info('telegram_download_chunk0_complete', {
          dcId: activeDcId,
          transport: ConnectionClass.name,
          chunkKB: Math.round(chunkSize / 1024),
          totalChunks,
          sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
          plannedSessions: plan.sessionCount,
          plannedSockets: plan.senderCount,
          plannedWorkers: plan.totalWorkers,
        });

        // If the entire file fit in chunk 0, we're done!
        if (totalChunks <= 1 || firstChunkBytes.length < chunkSize) {
          return;
        }

        interface LaneSlot {
          client: TelegramClient;
          sender: MTProtoSender;
          location: Api.InputDocumentFileLocation;
          owned: boolean;
        }

        // Start immediately on primarySender so progress & speed climb in < 1s without blocking on worker logins.
        const lanePool: LaneSlot[] = [
          {
            client: primaryClient,
            sender: primarySender,
            location: primaryLocation,
            owned: dedicatedSenders.has(primarySender),
          },
        ];
        let activeSessionCount = 1;
        const initialLanes = Math.min(totalChunks - 1, plan.workersPerSender);
        liveTelemetry = {
          activeLanes: Math.max(1, initialLanes),
          activeSessions: 1,
        };
        onProgress(receivedBytes, computeRollingDownloadSpeed(speedSamples, Date.now(), 4_000), liveTelemetry);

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
                  chunkSize,
                  usePrecise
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
                  slot.sender = registerOwned(
                    await this.getSafeDcSender(slot.client, activeDcId, gate, {
                      preferPrimarySocket: false,
                      ConnectionClass,
                      endpointIndex: attempt,
                    })
                  );
                  continue;
                }
                if (attempt < MAX_RETRIES - 1) {
                  const failedIdx = (slotIndex + attempt) % lanePool.length;
                  const failedSlot = lanePool[failedIdx];
                  const errMsg = formatServerError(err);
                  const isTimeout = /timed out/i.test(errMsg);
                  if (attempt === 0 || isTimeout) {
                    logger.warn('telegram_download_worker_retry', {
                      chunkIdx,
                      attempt: attempt + 1,
                      dcId: activeDcId,
                      reason: errMsg,
                    });
                  }
                  if (isTimeout || !failedSlot.sender.isConnected()) {
                    const staleSender = failedSlot.sender;
                    const wasOwned = failedSlot.owned;
                    try {
                      const replaced = await this.getSafeDcSender(failedSlot.client, activeDcId, gate, {
                        preferPrimarySocket: false,
                        ConnectionClass,
                        endpointIndex: endpointOffset + attempt + 1,
                        timeoutMs: 8_000,
                      });
                      failedSlot.sender = registerOwned(replaced);
                      failedSlot.owned = replaced.owned;
                      if (wasOwned && staleSender !== failedSlot.sender) {
                        dedicatedSenders.delete(staleSender);
                        void staleSender.disconnect().catch(() => {});
                      }
                    } catch {
                      // next retry will try alternate slot or throw
                    }
                  }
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
        for (let p = 0; p < plan.workersPerSender; p++) {
          workerPromises.push(runWorker(0));
        }

        // Dynamically warm extra sockets/sessions in parallel while chunk 1..N are already downloading!
        const extraSlotsTask = (async () => {
          try {
            const sessions =
              allowExtraSessions && plan.sessionCount > 1
                ? await this.ensureWorkerSessions(plan.sessionCount, gate)
                : [{ client: primaryClient, botToken: activePrimaryToken }];
            if (gate.isCancelled || fatalError || nextChunkIdx >= totalChunks) return;

            const maxExtraPerSession = Math.max(
              0,
              Math.min(runtimeCaps.socketsPerSession - 1, plan.socketsPerSession - 1)
            );

            const addSlotAndWorkers = (slot: LaneSlot, isNewSession: boolean) => {
              if (gate.isCancelled || fatalError || nextChunkIdx >= totalChunks) return;
              const slotIdx = lanePool.length;
              lanePool.push(slot);
              if (isNewSession) {
                activeSessionCount += 1;
              }
              liveTelemetry = {
                activeLanes: Math.min(totalChunks - 1, lanePool.length * plan.workersPerSender),
                activeSessions: activeSessionCount,
              };
              for (let p = 0; p < plan.workersPerSender; p++) {
                workerPromises.push(runWorker(slotIdx));
              }
            };

            const resolveLocationForSession = async (
              session: { client: TelegramClient; botToken: string }
            ): Promise<Api.InputDocumentFileLocation | null> => {
              if (session.botToken === activePrimaryToken) {
                return primaryLocation;
              }
              if (!config.telegramChannelId) return null;
              try {
                const msgs = await raceWithGateAndTimeout(
                  (async () => {
                    const entity = await session.client.getEntity(config.telegramChannelId);
                    return session.client.getMessages(entity, { ids: [rawMessage.id] });
                  })(),
                  { gate, timeoutMs: 8_000, label: 'Worker bot location lookup' }
                );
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
              } catch {
                return null;
              }
            };

            await Promise.all(
              sessions.map(async (session, sessionIdx) => {
                if (gate.isCancelled || fatalError || nextChunkIdx >= totalChunks) return;
                const slotLocation = await resolveLocationForSession(session);
                if (!slotLocation) return;

                let addedSessionSlot = false;
                if (sessionIdx > 0) {
                  try {
                    const acquired = await this.getSafeDcSender(session.client, activeDcId, gate, {
                      preferPrimarySocket: true,
                      ConnectionClass,
                      endpointIndex: endpointOffset,
                    });
                    if (acquired.owned) dedicatedSenders.add(acquired.sender);
                    addSlotAndWorkers(
                      {
                        client: session.client,
                        sender: acquired.sender,
                        location: slotLocation,
                        owned: acquired.owned,
                      },
                      true
                    );
                    addedSessionSlot = true;
                  } catch (err) {
                    if (err instanceof TelegramTransferCancelledError) return;
                  }
                }

                for (let e = 0; e < maxExtraPerSession; e++) {
                  if (gate.isCancelled || fatalError || nextChunkIdx >= totalChunks) break;
                  try {
                    const connected = await this.connectBoundedDcSender(
                      session.client,
                      activeDcId,
                      ConnectionClass,
                      gate,
                      {
                        endpointIndex: endpointOffset + e + 1,
                        timeoutMs: 8_000,
                      }
                    );
                    if (gate.isCancelled || fatalError) {
                      await connected.sender.disconnect().catch(() => {});
                      break;
                    }
                    dedicatedSenders.add(connected.sender);
                    addSlotAndWorkers(
                      {
                        client: session.client,
                        sender: connected.sender,
                        location: slotLocation,
                        owned: true,
                      },
                      sessionIdx > 0 && !addedSessionSlot
                    );
                    addedSessionSlot = true;
                  } catch {
                    // keep primary lanes moving even if extra socket skip fails
                  }
                }
              })
            );
          } catch {
            // Primary lane continues uninterrupted even if extra worker expansion skips
          }
        })();

        // Wait for extra slot discovery AND all active workers
        await extraSlotsTask;
        await Promise.all(workerPromises);

        logger.info('telegram_parallel_download_complete', {
          dcId: activeDcId,
          transport: ConnectionClass.name,
          sessions: liveTelemetry.activeSessions,
          sockets: lanePool.length,
          workers: liveTelemetry.activeLanes,
          chunkKB: Math.round(chunkSize / 1024),
          totalChunks,
          sizeMB: Number((totalSizeBytes / 1048576).toFixed(1)),
        });

        gate.throwIfCancelled();
        if (fatalError) {
          throw fatalError;
        }
      } finally {
        await fd.close().catch(() => {});
      }
    } finally {
      await Promise.all(Array.from(dedicatedSenders).map((s) => s.disconnect().catch(() => {})));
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
    const hasActiveTransfer = Array.from(this.entries.values()).some(
      (e) =>
        e.item.status === 'downloading' ||
        e.item.status === 'paused' ||
        e.item.status === 'converting'
    );
    if (refresh || (!this.connected && !hasActiveTransfer)) {
      await this.ensureConnected();
    }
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

  getItemSnapshot(telegramItemId: string): TelegramChannelVideoItem | null {
    const entry = this.entries.get(telegramItemId);
    if (!entry) return null;
    const snapshot = { ...entry.item };
    if (snapshot.status === 'downloading' && entry.speedSamples) {
      snapshot.speedBytesPerSec = computeRollingDownloadSpeed(entry.speedSamples, Date.now(), 4_000);
    } else if (snapshot.status === 'paused') {
      snapshot.speedBytesPerSec = 0;
    }
    return snapshot;
  }

  async findReusableReadyMedia(telegramItemId: string): Promise<UploadedMediaRecord | null> {
    const entry = this.entries.get(telegramItemId);
    if (!entry || entry.item.status !== 'ready' || !entry.item.uploadedMediaId) {
      return null;
    }
    const record = await getUploadedMediaById(entry.item.uploadedMediaId);
    const filePath = record ? resolveConfinedMediaPath(record.id, record.extension) : null;
    if (!record || !filePath || !fs.existsSync(filePath)) {
      entry.item.status = 'available';
      entry.item.uploadedMediaId = undefined;
      entry.item.progressPercent = 0;
      entry.item.downloadedBytes = 0;
      entry.item.speedBytesPerSec = 0;
      return null;
    }
    return record;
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
    entry.importPromise = undefined;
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
  async startImportToRoom(params: {
    telegramItemId: string;
    roomCode: string;
    uploadedByUserId: number;
    uploadedByUsername: string;
  }): Promise<{
    alreadyCompleted?: UploadedMediaRecord;
    alreadyRunning: boolean;
    item: TelegramChannelVideoItem;
    promise: Promise<UploadedMediaRecord>;
  }> {
    await this.ensureCatalogLoadedFromDb();
    const ok = await this.ensureConnected();
    if (!ok || !this.client) {
      throw new Error(this.lastError || 'Telegram channel connection is not active.');
    }

    const entry = this.entries.get(params.telegramItemId);
    if (!entry) {
      throw new Error('Forwarded Telegram video not found. Refresh the channel list and try again.');
    }

    if (entry.importPromise && entry.gate && !entry.gate.isCancelled) {
      return {
        alreadyRunning: true,
        item: this.getItemSnapshot(params.telegramItemId)!,
        promise: entry.importPromise,
      };
    }

    const reusable = await this.findReusableReadyMedia(params.telegramItemId);
    if (reusable) {
      return {
        alreadyCompleted: reusable,
        alreadyRunning: false,
        item: this.getItemSnapshot(params.telegramItemId)!,
        promise: Promise.resolve(reusable),
      };
    }

    const gate = createTelegramTransferGate();
    const speedSamples: SpeedSample[] = [];
    entry.gate = gate;
    entry.speedSamples = speedSamples;
    entry.startedByUserId = params.uploadedByUserId;
    entry.targetRoomCode = params.roomCode;

    // Activate 'downloading' state synchronously before starting background pipeline
    entry.item.status = 'downloading';
    entry.item.progressPercent = 1;
    entry.item.speedBytesPerSec = 0;
    entry.item.downloadedBytes = 0;
    entry.item.activeLanes = undefined;
    entry.item.activeSessions = undefined;
    entry.item.error = undefined;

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

      try {
        const protectedIds = roomManager.getActiveMediaIds();
        protectedIds.add(mediaId);
        await enforceUploadStorageQuota(protectedIds);
        gate.throwIfCancelled();

        // Fetch a fresh Api.Message (valid fileReference) if loaded from DB after restart/spin-down
        let activeMessage = entry.rawMessage || (await this.resolveFreshMessage(entry, gate));

        const handleProgress = (
          received: number,
          speedBytesPerSec: number,
          telemetry?: { activeLanes: number; activeSessions: number }
        ) => {
          if (gate.isCancelled) return;
          item.downloadedBytes = received;
          item.speedBytesPerSec = gate.isPaused ? 0 : speedBytesPerSec;
          if (telemetry) {
            item.activeLanes = telemetry.activeLanes;
            item.activeSessions = telemetry.activeSessions;
          }
          if (item.sizeBytes > 0) {
            item.progressPercent = Math.max(1, Math.min(99, Math.round((received / item.sizeBytes) * 100)));
          }
        };

        const runParallelOrFallbackDownload = async (msg: Api.Message) => {
          try {
            await this.downloadDocumentParallel(
              msg,
              rawPath,
              item.sizeBytes,
              gate,
              speedSamples,
              handleProgress,
              {
                client: this.client!,
                ConnectionClass: ConnectionTCPFull,
                allowExtraSessions: true,
              }
            );
          } catch (primaryErr) {
            if (primaryErr instanceof TelegramTransferCancelledError || gate.isCancelled) {
              throw new TelegramTransferCancelledError();
            }
            const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
            if (/FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID|FILEREF_UPGRADE_NEEDED/i.test(pMsg)) {
              throw primaryErr;
            }
            logger.warn('telegram_primary_tcpfull_fallback_to_obfuscated', {
              itemId: item.id,
              reason: pMsg,
            });
            await fs.promises.unlink(rawPath).catch(() => {});

            // Try an independent obfuscated MTProto transport + native download fallback before failing
            const obfClient = this.createMtProtoClient(ConnectionTCPObfuscated, 2);
            let fallbackErr: unknown = null;
            try {
              await raceWithGateAndTimeout(
                obfClient.start({ botAuthToken: this.getActivePrimaryBotToken() }),
                { gate, timeoutMs: 10_000, label: 'Connect obfuscated Telegram transport' }
              );
              let obfMsg = msg;
              if (config.telegramChannelId) {
                try {
                  const entity = await raceWithGateAndTimeout(
                    obfClient.getEntity(config.telegramChannelId),
                    { gate, timeoutMs: 6_000, label: 'Resolve Telegram channel' }
                  );
                  const fetched = await raceWithGateAndTimeout(
                    obfClient.getMessages(entity, { ids: [item.messageId] }),
                    { gate, timeoutMs: 6_000, label: 'Fetch message reference' }
                  );
                  const found = fetched.find(
                    (m): m is Api.Message => Boolean(m && m.className === 'Message')
                  );
                  if (found) obfMsg = found;
                } catch {
                  // use existing message reference
                }
              }

              try {
                await this.downloadDocumentParallel(
                  obfMsg,
                  rawPath,
                  item.sizeBytes,
                  gate,
                  speedSamples,
                  handleProgress,
                  {
                    client: obfClient,
                    ConnectionClass: ConnectionTCPObfuscated,
                    allowExtraSessions: false,
                  }
                );
                return;
              } catch (obfParallelErr) {
                if (obfParallelErr instanceof TelegramTransferCancelledError || gate.isCancelled) {
                  throw new TelegramTransferCancelledError();
                }
                fallbackErr = obfParallelErr;
                const obfMsgText =
                  obfParallelErr instanceof Error
                    ? obfParallelErr.message
                    : String(obfParallelErr);
                if (
                  /FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID|FILEREF_UPGRADE_NEEDED/i.test(
                    obfMsgText
                  )
                ) {
                  throw obfParallelErr;
                }
                await fs.promises.unlink(rawPath).catch(() => {});
                await this.downloadWithGramJsFallback(
                  obfClient,
                  obfMsg,
                  rawPath,
                  item.sizeBytes,
                  gate,
                  speedSamples,
                  handleProgress
                );
                return;
              }
            } catch (err) {
              if (err instanceof TelegramTransferCancelledError || gate.isCancelled) {
                throw new TelegramTransferCancelledError();
              }
              const errMsg = err instanceof Error ? err.message : String(err);
              if (
                /FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID|FILEREF_UPGRADE_NEEDED/i.test(errMsg)
              ) {
                throw err;
              }
              throw new Error(formatTelegramTransferFailure(primaryErr, fallbackErr || err));
            } finally {
              await obfClient.disconnect().catch(() => {});
            }
          }
        };

        try {
          await runParallelOrFallbackDownload(activeMessage);
        } catch (dlErr) {
          if (dlErr instanceof TelegramTransferCancelledError || gate.isCancelled) {
            await fs.promises.unlink(rawPath).catch(() => {});
            throw new TelegramTransferCancelledError();
          }
          const msgText = dlErr instanceof Error ? dlErr.message : String(dlErr);
          // Automatically refresh expired Telegram fileReference and retry once seamlessly
          if (/FILE_REFERENCE_EXPIRED|FILE_REFERENCE_INVALID|FILEREF_UPGRADE_NEEDED/i.test(msgText)) {
            await fs.promises.unlink(rawPath).catch(() => {});
            activeMessage = await this.resolveFreshMessage(entry, gate);
            await runParallelOrFallbackDownload(activeMessage);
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
          if (entry.gate === gate) {
            item.status = 'available';
            item.progressPercent = 0;
            item.speedBytesPerSec = 0;
            item.downloadedBytes = 0;
            item.activeLanes = undefined;
            item.activeSessions = undefined;
            item.error = undefined;
          }
          throw new TelegramTransferCancelledError();
        }
        if (entry.gate === gate) {
          item.status = 'error';
          item.speedBytesPerSec = 0;
          item.error = err instanceof Error ? err.message : 'Failed to prepare Telegram video.';
        }
        throw err;
      } finally {
        if (entry.gate === gate) {
          entry.importPromise = undefined;
          entry.gate = undefined;
          entry.speedSamples = undefined;
          entry.startedByUserId = undefined;
          entry.targetRoomCode = undefined;
        }
      }
    })();

    return {
      alreadyRunning: false,
      item: this.getItemSnapshot(params.telegramItemId)!,
      promise: entry.importPromise,
    };
  }

  async importVideoToRoom(params: {
    telegramItemId: string;
    roomCode: string;
    uploadedByUserId: number;
    uploadedByUsername: string;
  }): Promise<UploadedMediaRecord> {
    const started = await this.startImportToRoom(params);
    return started.promise;
  }
}

export const telegramChannelService = new TelegramChannelService();
