import fs from 'node:fs';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage } from 'telegram/events';
import type { Api } from 'telegram';
import { config } from './config';
import { logger } from './logger';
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
  rawMessage: Api.Message;
  importPromise?: Promise<UploadedMediaRecord>;
}

const MAX_TELEGRAM_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB MTProto bot limit
const MAX_CATALOG_ITEMS = 60;

class TelegramChannelService {
  private client: TelegramClient | null = null;
  private connectingPromise: Promise<void> | null = null;
  private connected = false;
  private lastError: string | null = null;
  private channelTitle: string | null = null;
  private resolvedChannelId: string | null = null;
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

  private upsertMessage(msg: Api.Message): void {
    const parsed = this.extractVideoFromMessage(msg);
    if (!parsed) return;

    // If TELEGRAM_CHANNEL_ID is pinned, ignore unrelated chats
    if (config.telegramChannelId) {
      const expected = config.telegramChannelId.trim();
      const matches =
        parsed.chatId === expected ||
        `-100${parsed.chatId}` === expected ||
        parsed.chatId === expected.replace(/^-100/, '');
      if (!matches && expected.startsWith('-')) {
        return;
      }
    }

    const existing = this.entries.get(parsed.id);
    if (existing) {
      existing.rawMessage = msg;
      return;
    }

    this.entries.set(parsed.id, { item: parsed, rawMessage: msg });

    // Keep most recent MAX_CATALOG_ITEMS entries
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

  async refreshChannelHistory(): Promise<void> {
    if (!this.client || !this.connected || !config.telegramChannelId) return;
    try {
      const entity = await this.client.getEntity(config.telegramChannelId);
      if ('title' in entity && typeof entity.title === 'string') {
        this.channelTitle = entity.title;
      }
      this.resolvedChannelId = config.telegramChannelId;

      const messages = await this.client.getMessages(entity, { limit: 30 });
      for (const msg of messages) {
        if (msg) this.upsertMessage(msg);
      }
    } catch (err) {
      this.lastError =
        err instanceof Error
          ? err.message
          : 'Could not read channel history. Make sure the bot is an Admin in your Telegram channel.';
      logger.warn('telegram_refresh_history_error', { message: this.lastError });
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

    await this.ensureConnected();
    if (refresh && this.connected && config.telegramChannelId) {
      await this.refreshChannelHistory();
    }

    const videos = Array.from(this.entries.values())
      .map((e) => ({ ...e.item }))
      .sort((a, b) => Date.parse(b.dateIso) - Date.parse(a.dateIso));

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
   * local server storage, automatically remuxing/transcoding MKV / HEVC / DDP 5.1
   * into browser-playable faststart MP4 so every friend watches buffer-free.
   */
  async importVideoToRoom(params: {
    telegramItemId: string;
    roomCode: string;
    uploadedByUserId: number;
    uploadedByUsername: string;
  }): Promise<UploadedMediaRecord> {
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
      const { item, rawMessage } = entry;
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

        const startedAt = Date.now();
        const writeStream = fs.createWriteStream(rawPath, { flags: 'wx' });
        let received = 0;

        try {
          for await (const chunk of this.client!.iterDownload({
            file: rawMessage.media as Api.MessageMediaDocument,
            requestSize: 512 * 1024,
          })) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (!writeStream.write(buf)) {
              await new Promise<void>((resolve) => writeStream.once('drain', resolve));
            }
            received += buf.length;
            const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
            item.speedBytesPerSec = Math.round(received / elapsedSec);
            if (item.sizeBytes > 0) {
              item.progressPercent = Math.min(99, Math.round((received / item.sizeBytes) * 100));
            }
          }
          await new Promise<void>((resolve, reject) => {
            writeStream.once('finish', resolve);
            writeStream.once('error', reject);
            writeStream.end();
          });
        } catch (dlErr) {
          writeStream.destroy();
          await fs.promises.unlink(rawPath).catch(() => {});
          throw dlErr;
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
