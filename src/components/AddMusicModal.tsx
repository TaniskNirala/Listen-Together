import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  Check,
  Film,
  HardDrive,
  Link2,
  ListMusic,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import {
  clearLocalUploadedMedia,
  probeLocalMediaDurationSec,
  registerLocalUploadedMedia,
} from '../lib/localMediaCache';
import { formatDuration } from '../shared/sync';
import { formatTelegramTransferSpeed } from '../shared/telegramTransfer';
import {
  formatFileSize,
  resolveUploadedMediaDescriptor,
  UPLOAD_ACCEPT_ATTR,
  type UploadedMediaRecord,
} from '../shared/uploadedMedia';
import type { PlaylistImportProgress, RoomSummary } from '../shared/types';

interface SearchResultItem {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnailUrl: string;
  sourceUrl: string;
}

interface AddMusicModalProps {
  roomCode: string;
  roomName?: string;
  isCurrentRoom?: boolean;
  importProgress: PlaylistImportProgress | null;
  onClose: () => void;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

type ModalTab = 'search' | 'link' | 'upload' | 'telegram' | 'batch';

interface TelegramVideoItem {
  id: string;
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

interface TelegramStatusPayload {
  configured: boolean;
  connected: boolean;
  mode: 'mtproto' | 'unconfigured';
  channelTitle: string | null;
  channelId: string | null;
  maxFileSizeGb: number;
  error: string | null;
  missingVars: string[];
  videos: TelegramVideoItem[];
}

function looksLikeMusicUrl(value: string): boolean {
  const trimmed = value.trim();
  return (
    /^https?:\/\//i.test(trimmed) ||
    /(?:youtube\.com|youtu\.be|open\.spotify\.com)/i.test(trimmed)
  );
}

export function AddMusicModal({
  roomCode,
  roomName,
  isCurrentRoom = true,
  importProgress,
  onClose,
  onNotify,
}: AddMusicModalProps) {
  const [tab, setTab] = useState<ModalTab>('search');
  const [targetRoomCode, setTargetRoomCode] = useState(roomCode);
  const [availableRooms, setAvailableRooms] = useState<RoomSummary[]>([]);
  const [linkInput, setLinkInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [batchLines, setBatchLines] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeActionKey, setActiveActionKey] = useState<string | null>(null);
  const [queuedIds, setQueuedIds] = useState<Set<string>>(() => new Set());

  // Upload & Local Movie Sync tab state
  const [uploadMode, setUploadMode] = useState<'local-sync' | 'server'>('local-sync');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDurationSec, setUploadDurationSec] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0,
  });
  const [roomUploads, setRoomUploads] = useState<UploadedMediaRecord[]>([]);
  const [loadingUploads, setLoadingUploads] = useState(false);
  const [maxUploadBytes, setMaxUploadBytes] = useState(1024 * 1024 * 1024);
  const uploadXhrRef = useRef<XMLHttpRequest | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Telegram Channel tab state
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatusPayload | null>(null);
  const [loadingTelegram, setLoadingTelegram] = useState(false);
  const [importingTelegramId, setImportingTelegramId] = useState<string | null>(null);
  const [controllingTelegramId, setControllingTelegramId] = useState<string | null>(null);
  const cancelledTelegramIdsRef = useRef<Set<string>>(new Set());
  const pendingTelegramImportRef = useRef<{
    itemId: string;
    title: string;
    playNow: boolean;
    roomLabel: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (uploadXhrRef.current) {
        uploadXhrRef.current.abort();
        uploadXhrRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadRooms = async () => {
      try {
        const data = await apiFetch<{ rooms: RoomSummary[] }>('/api/rooms');
        if (!cancelled) {
          const eligible = data.rooms.filter(
            (r) => r.code === roomCode || r.canAddToQueue !== false
          );
          eligible.sort((a, b) => {
            if (a.code === roomCode) return -1;
            if (b.code === roomCode) return 1;
            return b.onlineCount - a.onlineCount;
          });
          setAvailableRooms(eligible);
        }
      } catch {
        // Non-critical: fall back to current room only
      }
    };
    void loadRooms();
    return () => {
      cancelled = true;
    };
  }, [roomCode]);

  useEffect(() => {
    if (tab !== 'upload') return;
    let cancelled = false;
    setLoadingUploads(true);
    const loadUploads = async () => {
      try {
        const data = await apiFetch<{
          uploads: UploadedMediaRecord[];
          maxUploadBytes?: number;
        }>(`/api/media/rooms/${encodeURIComponent(targetRoomCode)}`);
        if (!cancelled) {
          setRoomUploads(data.uploads || []);
          if (data.maxUploadBytes && data.maxUploadBytes > 0) {
            setMaxUploadBytes(data.maxUploadBytes);
          }
        }
      } catch {
        if (!cancelled) setRoomUploads([]);
      } finally {
        if (!cancelled) setLoadingUploads(false);
      }
    };
    void loadUploads();
    return () => {
      cancelled = true;
    };
  }, [tab, targetRoomCode]);

  const fetchTelegramStatus = async (refresh = false, silent = false) => {
    if (!silent) {
      setLoadingTelegram(true);
    }
    try {
      const data = await apiFetch<TelegramStatusPayload>(
        `/api/media/telegram/status${refresh ? '?refresh=1' : ''}`
      );
      setTelegramStatus(data);
    } catch (err) {
      if (!silent) {
        setError(
          err instanceof ApiError ? err.message : 'Could not check Telegram channel connection.'
        );
      }
    } finally {
      if (!silent) {
        setLoadingTelegram(false);
      }
    }
  };

  useEffect(() => {
    if (tab !== 'telegram') return;
    void fetchTelegramStatus(true, false);
  }, [tab]);

  const hasActiveTelegramJob =
    Boolean(importingTelegramId) ||
    Boolean(
      telegramStatus?.videos.some((v) => v.status === 'downloading' || v.status === 'converting')
    );

  useEffect(() => {
    if (tab !== 'telegram' || !hasActiveTelegramJob) return;
    let cancelled = false;
    let timerId: number | null = null;

    const pollOnce = async () => {
      try {
        const data = await apiFetch<TelegramStatusPayload>('/api/media/telegram/status');
        if (!cancelled) {
          setTelegramStatus(data);
        }
      } catch {
        // Silent background poll retry on next tick
      } finally {
        if (!cancelled) {
          timerId = window.setTimeout(() => {
            void pollOnce();
          }, 1000);
        }
      }
    };

    timerId = window.setTimeout(() => {
      void pollOnce();
    }, 1000);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [tab, hasActiveTelegramJob]);

  const targetRoom = availableRooms.find((r) => r.code === targetRoomCode) || null;
  const targetRoomLabel = targetRoom?.name || (targetRoomCode === roomCode ? roomName || roomCode : targetRoomCode);
  const isTargetingOtherRoom = !isCurrentRoom || targetRoomCode !== roomCode;

  useEffect(() => {
    const pending = pendingTelegramImportRef.current;
    if (!pending || !telegramStatus) return;
    const currentItem = telegramStatus.videos.find((v) => v.id === pending.itemId);
    if (!currentItem) return;

    if (currentItem.status === 'ready') {
      pendingTelegramImportRef.current = null;
      const destSuffix = isTargetingOtherRoom ? ` in ${pending.roomLabel}` : '';
      onNotify(
        pending.playNow
          ? `Loaded "${pending.title}" from Telegram — playing buffer-free for everyone!`
          : `Queued "${pending.title}" from Telegram${destSuffix}.`,
        'success'
      );
      if (pending.playNow) {
        onClose();
      }
    } else if (currentItem.status === 'error') {
      pendingTelegramImportRef.current = null;
      setError(
        currentItem.error ||
          `Could not load "${pending.title}" from Telegram channel. Please try again.`
      );
    } else if (currentItem.status === 'available' && importingTelegramId !== pending.itemId) {
      pendingTelegramImportRef.current = null;
    }
  }, [telegramStatus, importingTelegramId, isTargetingOtherRoom, onClose, onNotify]);

  const handleImportTelegramVideo = async (item: TelegramVideoItem, playNow: boolean) => {
    const effectivePlayNow = playNow && !isTargetingOtherRoom;
    cancelledTelegramIdsRef.current.delete(item.id);
    pendingTelegramImportRef.current = {
      itemId: item.id,
      title: item.title,
      playNow: effectivePlayNow,
      roomLabel: targetRoomLabel,
    };
    setImportingTelegramId(item.id);
    setError(null);
    // Optimistically show downloading state immediately so speed/Pause/Cancel render right away
    setTelegramStatus((prev) =>
      prev
        ? {
            ...prev,
            videos: prev.videos.map((v) =>
              v.id === item.id
                ? { ...v, status: 'downloading', progressPercent: 1, speedBytesPerSec: 0, error: undefined }
                : v
            ),
          }
        : prev
    );
    try {
      const data = await apiFetch<{
        ok?: boolean;
        started?: boolean;
        cancelled?: boolean;
        item?: TelegramVideoItem;
        roomName?: string;
        media?: UploadedMediaRecord;
      }>(
        `/api/media/rooms/${encodeURIComponent(targetRoomCode)}/telegram/${encodeURIComponent(
          item.id
        )}/import`,
        {
          method: 'POST',
          body: JSON.stringify({ playNow: effectivePlayNow }),
        }
      );
      if (data.cancelled || cancelledTelegramIdsRef.current.has(item.id)) {
        pendingTelegramImportRef.current = null;
        return;
      }
      if (data.started) {
        if (data.item) {
          const startedItem = data.item;
          setTelegramStatus((prev) =>
            prev
              ? {
                  ...prev,
                  videos: prev.videos.map((v) => (v.id === item.id ? startedItem : v)),
                }
              : prev
          );
        }
        return;
      }

      pendingTelegramImportRef.current = null;
      const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
      onNotify(
        effectivePlayNow
          ? `Loaded "${item.title}" from Telegram — playing buffer-free for everyone!`
          : `Queued "${item.title}" from Telegram${destSuffix}.`,
        'success'
      );
      if (effectivePlayNow) {
        onClose();
      } else {
        void fetchTelegramStatus(false);
      }
    } catch (err) {
      if (pendingTelegramImportRef.current?.itemId === item.id) {
        pendingTelegramImportRef.current = null;
      }
      if (cancelledTelegramIdsRef.current.has(item.id)) {
        return;
      }
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not load video from Telegram channel. Please try again.'
      );
      void fetchTelegramStatus(false);
    } finally {
      setImportingTelegramId((prev) => (prev === item.id ? null : prev));
    }
  };

  const handleTelegramTransferAction = async (
    item: TelegramVideoItem,
    action: 'pause' | 'resume' | 'cancel'
  ) => {
    setControllingTelegramId(item.id);
    setError(null);
    try {
      if (action === 'cancel') {
        cancelledTelegramIdsRef.current.add(item.id);
        if (pendingTelegramImportRef.current?.itemId === item.id) {
          pendingTelegramImportRef.current = null;
        }
      }
      const data = await apiFetch<{ ok: boolean; item?: TelegramVideoItem }>(
        `/api/media/telegram/${encodeURIComponent(item.id)}/${action}`,
        { method: 'POST' }
      );
      setTelegramStatus((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          videos: prev.videos.map((v) => {
            if (v.id !== item.id) return v;
            if (data.item) return data.item;
            if (action === 'pause') return { ...v, status: 'paused', speedBytesPerSec: 0 };
            if (action === 'resume') return { ...v, status: 'downloading' };
            return {
              ...v,
              status: 'available',
              progressPercent: 0,
              speedBytesPerSec: 0,
              downloadedBytes: 0,
              error: undefined,
            };
          }),
        };
      });
      if (action === 'cancel') {
        setImportingTelegramId((prev) => (prev === item.id ? null : prev));
        onNotify(`Cancelled "${item.title}" download.`, 'info');
      }
    } catch (err) {
      if (action === 'cancel') {
        setImportingTelegramId((prev) => (prev === item.id ? null : prev));
        void fetchTelegramStatus(false, true);
        if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
          return;
        }
        cancelledTelegramIdsRef.current.delete(item.id);
      }
      setError(
        err instanceof ApiError ? err.message : `Could not ${action} Telegram download.`
      );
    } finally {
      setControllingTelegramId(null);
    }
  };

  // Room destination helpers defined above for Telegram callbacks

  const handleChooseFile = async (file: File | null) => {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      setUploadTitle('');
      setUploadDurationSec(0);
      return;
    }

    const descriptor = resolveUploadedMediaDescriptor(file.name);
    if (!descriptor) {
      setError(
        'Unsupported file type. Pick an MP4, WebM, MOV, M4V, OGV, MP3, M4A, WAV, OGG, FLAC, or AAC file.'
      );
      return;
    }

    if (file.size === 0) {
      setError('This file appears to be empty.');
      return;
    }

    if (uploadMode === 'server' && file.size > maxUploadBytes) {
      setError(
        `File exceeds the ${formatFileSize(maxUploadBytes)} server upload limit. Switch to "Local Movie Sync" for unlimited file sizes with 0% buffering.`
      );
      return;
    }

    setSelectedFile(file);
    setUploadTitle(descriptor.suggestedTitle);
    setUploadDurationSec(0);
    const detectedDur = await probeLocalMediaDurationSec(file);
    setUploadDurationSec(detectedDur);
  };

  const handleSelectUploadMode = (nextMode: 'local-sync' | 'server') => {
    if (uploading) return;
    setError(null);
    setUploadMode(nextMode);
    if (nextMode === 'server' && selectedFile && selectedFile.size > maxUploadBytes) {
      setError(
        `Selected file (${formatFileSize(selectedFile.size)}) exceeds the ${formatFileSize(
          maxUploadBytes
        )} server upload limit. Use "Local Movie Sync" for movies of any size.`
      );
    }
  };

  const handleStartLocalSync = async (playNow: boolean) => {
    if (!selectedFile || uploading) return;
    const effectivePlayNow = playNow && !isTargetingOtherRoom;
    setError(null);
    setUploading(true);
    try {
      const data = await apiFetch<{
        mediaId: string;
        roomName?: string;
        track?: { title?: string };
      }>(`/api/media/rooms/${encodeURIComponent(targetRoomCode)}/local-sync`, {
        method: 'POST',
        body: JSON.stringify({
          filename: selectedFile.name,
          title: uploadTitle.trim() || selectedFile.name,
          sizeBytes: selectedFile.size,
          durationSec: uploadDurationSec,
          playNow: effectivePlayNow,
        }),
      });

      if (data.mediaId) {
        registerLocalUploadedMedia(data.mediaId, selectedFile, {
          kind: 'file',
          filename: selectedFile.name,
          sizeBytes: selectedFile.size,
        });
      }

      const displayTitle = data.track?.title || uploadTitle.trim() || selectedFile.name;
      const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
      onNotify(
        effectivePlayNow
          ? `Synced "${displayTitle}" buffer-free — friends can now select their copy.`
          : `Queued "${displayTitle}" for local movie sync${destSuffix}.`,
        'success'
      );
      setSelectedFile(null);
      setUploadTitle('');
      setUploadDurationSec(0);
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not start local movie sync. Please try again.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleUploadDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (uploading) return;
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      void handleChooseFile(dropped);
    }
  };

  const handleStartUpload = (playNow: boolean) => {
    if (!selectedFile || uploading) return;
    const effectivePlayNow = playNow && !isTargetingOtherRoom;
    setError(null);
    setUploading(true);
    setUploadProgress({ loaded: 0, total: selectedFile.size });

    const params = new URLSearchParams({
      filename: selectedFile.name,
      title: uploadTitle.trim() || selectedFile.name,
      durationSec: String(uploadDurationSec),
      playNow: effectivePlayNow ? '1' : '0',
    });

    const xhr = new XMLHttpRequest();
    uploadXhrRef.current = xhr;
    xhr.open(
      'POST',
      `/api/media/rooms/${encodeURIComponent(targetRoomCode)}/upload?${params.toString()}`
    );
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    xhr.setRequestHeader('Content-Type', selectedFile.type || 'application/octet-stream');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadProgress({ loaded: ev.loaded, total: ev.total });
      } else {
        setUploadProgress({ loaded: ev.loaded, total: selectedFile.size });
      }
    };

    xhr.onload = () => {
      uploadXhrRef.current = null;
      setUploading(false);
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        payload = {};
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        const media = payload.media as UploadedMediaRecord | undefined;
        if (media?.id && selectedFile) {
          registerLocalUploadedMedia(media.id, selectedFile, {
            kind: 'file',
            filename: selectedFile.name,
            sizeBytes: selectedFile.size,
          });
        }
        const destSuffix = isTargetingOtherRoom
          ? ` in ${(payload.roomName as string) || targetRoomLabel}`
          : '';
        onNotify(
          effectivePlayNow
            ? `Uploaded & playing "${media?.title || uploadTitle}" — friends can pre-buffer for 0% buffering.`
            : `Uploaded & queued "${media?.title || uploadTitle}"${destSuffix}.`,
          'success'
        );
        setSelectedFile(null);
        setUploadTitle('');
        setUploadDurationSec(0);
        onClose();
      } else {
        setError(
          typeof payload.error === 'string' && payload.error
            ? payload.error
            : `Upload failed (${xhr.status}). Please try again.`
        );
      }
    };

    xhr.onerror = () => {
      uploadXhrRef.current = null;
      setUploading(false);
      setError('Upload failed due to a network interruption. Please try again.');
    };

    xhr.onabort = () => {
      uploadXhrRef.current = null;
      setUploading(false);
      setUploadProgress({ loaded: 0, total: 0 });
    };

    xhr.send(selectedFile);
  };

  const handleCancelUpload = () => {
    if (uploadXhrRef.current) {
      uploadXhrRef.current.abort();
      uploadXhrRef.current = null;
    }
  };

  const handleEnqueueExistingUpload = async (item: UploadedMediaRecord, playNow: boolean) => {
    const effectivePlayNow = playNow && !isTargetingOtherRoom;
    const key = `upload:${effectivePlayNow ? 'play' : 'queue'}:${item.id}`;
    setActiveActionKey(key);
    setError(null);
    try {
      const data = await apiFetch<{ roomName?: string }>(
        `/api/media/rooms/${encodeURIComponent(targetRoomCode)}/${encodeURIComponent(item.id)}/enqueue`,
        {
          method: 'POST',
          body: JSON.stringify({ playNow: effectivePlayNow }),
        }
      );
      if (effectivePlayNow) {
        onNotify(`Now playing "${item.title}".`, 'success');
        onClose();
      } else {
        setQueuedIds((prev) => {
          const next = new Set(prev);
          next.add(item.id);
          return next;
        });
        const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
        onNotify(`Queued "${item.title}"${destSuffix}.`, 'success');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not queue uploaded file.');
    } finally {
      setActiveActionKey(null);
    }
  };

  const handleDeleteExistingUpload = async (item: UploadedMediaRecord) => {
    const key = `upload:delete:${item.id}`;
    setActiveActionKey(key);
    setError(null);
    try {
      await apiFetch(`/api/media/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      clearLocalUploadedMedia(item.id);
      setRoomUploads((prev) => prev.filter((u) => u.id !== item.id));
      onNotify(`Removed "${item.title}" from room uploads.`, 'info');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete uploaded file.');
    } finally {
      setActiveActionKey(null);
    }
  };

  const submitLinkValue = async (rawInput: string) => {
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{
        addedCount: number;
        roomName?: string;
        playlistTitle?: string;
        truncated?: boolean;
        failedCount?: number;
        maxPlaylistImport?: number;
      }>(`/api/rooms/${encodeURIComponent(targetRoomCode)}/tracks`, {
        method: 'POST',
        body: JSON.stringify({
          input: rawInput.trim(),
          importId: crypto.randomUUID(),
        }),
      });

      const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
      let msg =
        data.addedCount === 1
          ? `Added track to queue${destSuffix}.`
          : `Added ${data.addedCount} tracks${data.playlistTitle ? ` from "${data.playlistTitle}"` : ''}${destSuffix}.`;
      if (data.truncated && data.maxPlaylistImport) {
        msg += ` (Capped at ${data.maxPlaylistImport} tracks.)`;
      }
      if (data.failedCount && data.failedCount > 0) {
        msg += ` ${data.failedCount} could not be matched.`;
      }

      onNotify(msg, 'success');
      setLinkInput('');
      setSearchQuery('');
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.data?.fallbackPasteSupported) {
          setTab('batch');
        }
      } else {
        setError('Could not add this link. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLinkSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) return;
    await submitLinkValue(linkInput);
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) return;

    // If user pasted a direct YouTube/Spotify URL into Search, resolve it seamlessly
    if (looksLikeMusicUrl(trimmed)) {
      await submitLinkValue(trimmed);
      return;
    }

    setError(null);
    setSearching(true);
    try {
      const data = await apiFetch<{ results: SearchResultItem[] }>(
        `/api/music/search?q=${encodeURIComponent(trimmed)}&limit=8`
      );
      setSearchResults(data.results);
      if (data.results.length === 0) {
        setError(
          'No YouTube results found right now. Try another search, paste a direct YouTube link in Paste Link, or set a free YOUTUBE_API_KEY on your server.'
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Search failed. Try pasting a direct link.');
    } finally {
      setSearching(false);
    }
  };

  const handleSelectSearchResult = async (item: SearchResultItem, playNow: boolean) => {
    const effectivePlayNow = playNow && !isTargetingOtherRoom;
    const key = `${effectivePlayNow ? 'play' : 'queue'}:${item.youtubeId}`;
    setActiveActionKey(key);
    setError(null);
    try {
      const data = await apiFetch<{ roomName?: string }>(
        `/api/rooms/${encodeURIComponent(targetRoomCode)}/tracks`,
        {
          method: 'POST',
          body: JSON.stringify({
            playNow: effectivePlayNow,
            resolvedTrack: {
              youtubeId: item.youtubeId,
              title: item.title,
              artist: item.artist,
              durationSec: item.durationSec,
              thumbnailUrl: item.thumbnailUrl,
            },
          }),
        }
      );
      if (effectivePlayNow) {
        onNotify(`Now playing "${item.title}".`, 'success');
        onClose();
      } else {
        setQueuedIds((prev) => {
          const next = new Set(prev);
          next.add(item.youtubeId);
          return next;
        });
        const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
        onNotify(`Queued "${item.title}"${destSuffix}.`, 'success');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add track.');
    } finally {
      setActiveActionKey(null);
    }
  };

  const handleBatchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!batchLines.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{ addedCount: number; failedCount: number; roomName?: string }>(
        `/api/rooms/${encodeURIComponent(targetRoomCode)}/batch-tracks`,
        {
          method: 'POST',
          body: JSON.stringify({
            lines: batchLines,
            importId: crypto.randomUUID(),
          }),
        }
      );
      const destSuffix = isTargetingOtherRoom ? ` in ${data.roomName || targetRoomLabel}` : '';
      onNotify(
        `Matched and queued ${data.addedCount} track${data.addedCount === 1 ? '' : 's'}${destSuffix}${
          data.failedCount ? ` (${data.failedCount} unmatched)` : ''
        }.`,
        'success'
      );
      setBatchLines('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not match tracks.');
    } finally {
      setSubmitting(false);
    }
  };

  const showProgress =
    submitting &&
    importProgress &&
    importProgress.roomCode === targetRoomCode &&
    (importProgress.stage === 'fetching' || importProgress.stage === 'matching');

  const progressPct =
    showProgress && importProgress.total > 0
      ? Math.min(100, Math.round((importProgress.processed / importProgress.total) * 100))
      : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-music-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-[#242C3D] dark:bg-[#131822]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-[#1E2636]">
          <h2
            id="add-music-title"
            className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100"
          >
            Add Music to Queue
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add music dialog"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Destination Room Selector (shown when multiple accessible rooms exist or opened from Lobby) */}
        {(availableRooms.length > 1 || !isCurrentRoom) && (
          <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-2.5 dark:border-[#1E2636] dark:bg-[#0B0E14]/60">
            <div className="flex items-center gap-2.5">
              <label
                htmlFor="add-music-target-room"
                className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400"
              >
                <Radio className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
                Target room
              </label>
              <select
                id="add-music-target-room"
                data-testid="add-music-target-room"
                value={targetRoomCode}
                onChange={(e) => {
                  setTargetRoomCode(e.target.value);
                  setQueuedIds(new Set());
                  setError(null);
                }}
                className="h-8 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-orange-500 focus:outline-none dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-100"
              >
                {availableRooms.length > 0 ? (
                  availableRooms.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name} ({r.code}){isCurrentRoom && r.code === roomCode ? ' · This room' : ` · ${r.onlineCount} online`}
                    </option>
                  ))
                ) : (
                  <option value={roomCode}>
                    {targetRoomLabel} ({roomCode})
                  </option>
                )}
              </select>
            </div>
          </div>
        )}

        {/* Mode Switcher */}
        <div className="px-5 pt-4">
          <div className="grid grid-cols-5 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-[#0B0E14]">
            <button
              type="button"
              onClick={() => {
                setTab('search');
                setError(null);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors ${
                tab === 'search'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Search</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('link');
                setError(null);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors ${
                tab === 'link'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Link</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('upload');
                setError(null);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors ${
                tab === 'upload'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Upload</span>
            </button>
            <button
              type="button"
              data-testid="add-music-tab-telegram"
              onClick={() => {
                setTab('telegram');
                setError(null);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors ${
                tab === 'telegram'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Telegram</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('batch');
                setError(null);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors ${
                tab === 'batch'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <ListMusic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">List</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
            >
              {error}
            </div>
          )}

          {showProgress && (
            <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-[#242C3D] dark:bg-[#0B0E14]">
              <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>{importProgress.message}</span>
                {importProgress.total > 0 && (
                  <span className="font-mono tabular-nums">
                    {importProgress.processed}/{importProgress.total}
                  </span>
                )}
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-[#1E2636]">
                <div
                  className="h-full rounded-full bg-orange-500 transition-all duration-200"
                  style={{ width: `${importProgress.total > 0 ? progressPct : 25}%` }}
                />
              </div>
            </div>
          )}

          {tab === 'search' && (
            <div className="space-y-4">
              <form onSubmit={handleSearch} className="flex gap-2">
                <label htmlFor="yt-search-input" className="sr-only">
                  Search YouTube
                </label>
                <input
                  id="yt-search-input"
                  type="text"
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search songs, artists, or paste a YouTube / MP4 video link..."
                  className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
                />
                <button
                  type="submit"
                  disabled={searching || submitting}
                  className="inline-flex h-11 shrink-0 items-center justify-center rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white hover:bg-orange-500 disabled:opacity-60"
                >
                  {searching || submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    'Search'
                  )}
                </button>
              </form>

              {searchResults.length > 0 && (
                <ul className="divide-y divide-slate-200 dark:divide-[#1E2636]">
                  {searchResults.map((item) => {
                    const isPlayingAction = activeActionKey === `play:${item.youtubeId}`;
                    const isQueueAction = activeActionKey === `queue:${item.youtubeId}`;
                    const isBusy = activeActionKey !== null;
                    const isQueued = queuedIds.has(item.youtubeId);

                    return (
                      <li key={item.youtubeId} className="flex items-center gap-3 py-2.5">
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-11 w-16 shrink-0 rounded-lg bg-slate-200 object-cover dark:bg-[#1A202E]"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {item.title}
                          </p>
                          <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                            {item.artist}
                            {item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {!isTargetingOtherRoom && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSelectSearchResult(item, true)}
                              aria-label={`Play ${item.title} now`}
                              className="inline-flex h-9 items-center gap-1 rounded-lg bg-orange-600 px-2.5 text-xs font-semibold text-white hover:bg-orange-500 disabled:opacity-50"
                            >
                              {isPlayingAction ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                              )}
                              Play
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSelectSearchResult(item, false)}
                            aria-label={`Queue ${item.title}`}
                            className={`inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium disabled:opacity-50 ${
                              isQueued
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]'
                            }`}
                          >
                            {isQueueAction ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : isQueued ? (
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {isQueued ? 'Queued' : 'Queue'}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {!searching && searchResults.length === 0 && !error && (
                <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  Search YouTube directly and pick a song to play now or add to the room queue.
                </p>
              )}
            </div>
          )}

          {tab === 'link' && (
            <form onSubmit={handleLinkSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="music-link-input"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  YouTube, Spotify, or direct video/audio URL
                </label>
                <input
                  id="music-link-input"
                  data-testid="music-link-input"
                  type="text"
                  required
                  value={linkInput}
                  onChange={(e) => setLinkInput(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=... or https://.../video.mp4"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
                />
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  Supports YouTube videos & playlists, Spotify tracks/playlists, and direct
                  video/audio links (.mp4, .webm, .mov, .mp3) to watch & listen together in sync.
                </p>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Resolving tracks...
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    {isTargetingOtherRoom ? `Add to ${targetRoomLabel}'s queue` : 'Add to queue'}
                  </>
                )}
              </button>
            </form>
          )}

          {tab === 'upload' && (
            <div className="space-y-4">
              {/* Two-mode selector: Local Movie Sync (0% buffer for everyone, any size) vs Upload to Server */}
              <div className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-slate-100/80 p-1.5 dark:border-[#242C3D] dark:bg-[#0B0E14]">
                <button
                  type="button"
                  data-testid="upload-mode-local-sync"
                  disabled={uploading}
                  onClick={() => handleSelectUploadMode('local-sync')}
                  className={`flex flex-col items-start rounded-xl px-3 py-2 text-left transition-colors ${
                    uploadMode === 'local-sync'
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1A202E] dark:text-white'
                      : 'text-slate-600 hover:bg-white/60 dark:text-slate-400 dark:hover:bg-[#131822]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <HardDrive className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                    Local Movie Sync
                  </span>
                  <span className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    0% buffer · Any file size · No upload
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="upload-mode-server"
                  disabled={uploading}
                  onClick={() => handleSelectUploadMode('server')}
                  className={`flex flex-col items-start rounded-xl px-3 py-2 text-left transition-colors ${
                    uploadMode === 'server'
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1A202E] dark:text-white'
                      : 'text-slate-600 hover:bg-white/60 dark:text-slate-400 dark:hover:bg-[#131822]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <Upload className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
                    Upload to Server
                  </span>
                  <span className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Friends stream or pre-buffer · Up to {formatFileSize(maxUploadBytes)}
                  </span>
                </button>
              </div>

              <div>
                <input
                  ref={fileInputRef}
                  id="upload-media-file"
                  data-testid="upload-media-input"
                  type="file"
                  accept={UPLOAD_ACCEPT_ATTR}
                  disabled={uploading}
                  onChange={(e) => {
                    const picked = e.target.files?.[0] ?? null;
                    void handleChooseFile(picked);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />

                {!selectedFile ? (
                  <label
                    htmlFor="upload-media-file"
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={handleUploadDrop}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-7 text-center transition-colors ${
                      dragActive
                        ? 'border-orange-500 bg-orange-50/70 dark:border-orange-500 dark:bg-orange-500/10'
                        : 'border-slate-300 bg-slate-50/70 hover:border-orange-400 hover:bg-slate-100/80 dark:border-[#2A3347] dark:bg-[#0B0E14]/80 dark:hover:border-orange-500/60 dark:hover:bg-[#161D2B]'
                    }`}
                  >
                    <div
                      className={`mb-2.5 flex h-11 w-11 items-center justify-center rounded-xl ${
                        uploadMode === 'local-sync'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-orange-500/10 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400'
                      }`}
                    >
                      {uploadMode === 'local-sync' ? (
                        <HardDrive className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Upload className="h-5 w-5" aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {uploadMode === 'local-sync'
                        ? 'Choose a movie file everyone already has downloaded'
                        : 'Choose a downloaded video or audio file to upload'}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {uploadMode === 'local-sync'
                        ? 'Drag & drop or click to browse · MP4, MKV, WebM, MOV, MP3, WAV · Unlimited size (2 GB–10 GB+)'
                        : `Drag & drop or click to browse · MP4, MKV (auto-converted), WebM, MOV, MP3, WAV · Up to ${formatFileSize(
                            maxUploadBytes
                          )}`}
                    </p>
                    <p className="mt-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {uploadMode === 'local-sync'
                        ? 'Zero upload wait — friends pick their copy to watch in perfect sync with 0% buffering'
                        : 'Friends can stream immediately or click Pre-buffer (0% buffer) to cache locally'}
                    </p>
                  </label>
                ) : (
                  <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-[#242C3D] dark:bg-[#0B0E14]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
                          {selectedFile.type.startsWith('audio/') ? (
                            <Music className="h-5 w-5" aria-hidden="true" />
                          ) : (
                            <Film className="h-5 w-5" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {selectedFile.name}
                          </p>
                          <p className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                            {formatFileSize(selectedFile.size)}
                            {uploadDurationSec > 0 ? ` · ${formatDuration(uploadDurationSec)}` : ''}
                          </p>
                        </div>
                      </div>
                      {!uploading && (
                        <button
                          type="button"
                          onClick={() => void handleChooseFile(null)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-300 dark:hover:bg-[#1E2636]"
                        >
                          Change
                        </button>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="upload-media-title"
                        className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                      >
                        Display title
                      </label>
                      <input
                        id="upload-media-title"
                        data-testid="upload-media-title"
                        type="text"
                        maxLength={160}
                        disabled={uploading}
                        value={uploadTitle}
                        onChange={(e) => setUploadTitle(e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 disabled:opacity-60 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-100"
                      />
                    </div>

                    {uploading && uploadMode === 'server' ? (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                            Uploading video...
                          </span>
                          <span className="font-mono tabular-nums">
                            {uploadProgress.total > 0
                              ? `${Math.min(100, Math.round((uploadProgress.loaded / uploadProgress.total) * 100))}%`
                              : '0%'}{' '}
                            ({formatFileSize(uploadProgress.loaded)} /{' '}
                            {formatFileSize(uploadProgress.total || selectedFile.size)})
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-[#1E2636]">
                          <div
                            className="h-full rounded-full bg-orange-500 transition-all duration-150"
                            style={{
                              width: `${
                                uploadProgress.total > 0
                                  ? Math.min(
                                      100,
                                      Math.round((uploadProgress.loaded / uploadProgress.total) * 100)
                                    )
                                  : 5
                              }%`,
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleCancelUpload}
                          className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1E2636]"
                        >
                          Cancel upload
                        </button>
                      </div>
                    ) : uploadMode === 'local-sync' ? (
                      <div className="space-y-2 pt-1">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Your video stays on your device (0 MB uploaded). Friends will be prompted to pick their copy of{' '}
                          <span className="font-medium text-slate-700 dark:text-slate-200">
                            {selectedFile.name}
                          </span>{' '}
                          for instant 0% buffering.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {!isTargetingOtherRoom && (
                            <button
                              type="button"
                              disabled={uploading}
                              data-testid="local-sync-play-now-btn"
                              onClick={() => void handleStartLocalSync(true)}
                              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60"
                            >
                              {uploading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                              )}
                              Start Sync & Play Now
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={uploading}
                            data-testid="local-sync-queue-btn"
                            onClick={() => void handleStartLocalSync(false)}
                            className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
                              isTargetingOtherRoom
                                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                                : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]'
                            }`}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            {isTargetingOtherRoom
                              ? `Queue Sync in ${targetRoomLabel}`
                              : 'Queue Local Sync'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {!isTargetingOtherRoom && (
                          <button
                            type="button"
                            disabled={selectedFile.size > maxUploadBytes}
                            data-testid="upload-play-now-btn"
                            onClick={() => handleStartUpload(true)}
                            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-orange-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-50"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                            Upload & Play Now
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={selectedFile.size > maxUploadBytes}
                          data-testid="upload-queue-btn"
                          onClick={() => handleStartUpload(false)}
                          className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            isTargetingOtherRoom
                              ? 'bg-orange-600 text-white hover:bg-orange-500'
                              : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]'
                          }`}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          {isTargetingOtherRoom
                            ? `Upload to ${targetRoomLabel}`
                            : 'Upload & Queue'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Previously Uploaded Room Files */}
              <div className="border-t border-slate-200 pt-3.5 dark:border-[#1E2636]">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Uploaded in this room
                  </h3>
                  {loadingUploads && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                  )}
                </div>

                {!loadingUploads && roomUploads.length === 0 ? (
                  <p className="py-2 text-xs text-slate-500 dark:text-slate-400">
                    No files uploaded in this room yet. Uploaded videos stay ready here for
                    instant replay without re-uploading.
                  </p>
                ) : (
                  <ul
                    data-testid="room-uploads-list"
                    className="divide-y divide-slate-200 dark:divide-[#1E2636]"
                  >
                    {roomUploads.map((item) => {
                      const isPlayingAction = activeActionKey === `upload:play:${item.id}`;
                      const isQueueAction = activeActionKey === `upload:queue:${item.id}`;
                      const isDeleting = activeActionKey === `upload:delete:${item.id}`;
                      const isBusy = activeActionKey !== null || uploading;
                      const isQueued = queuedIds.has(item.id);

                      return (
                        <li key={item.id} className="flex items-center gap-2.5 py-2.5">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
                            {item.mediaKind === 'audio' ? (
                              <Music className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Film className="h-4 w-4" aria-hidden="true" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {item.title}
                            </p>
                            <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                              {formatFileSize(item.sizeBytes)}
                              {item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}
                              {` · by ${item.uploadedByUsername}`}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {!isTargetingOtherRoom && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleEnqueueExistingUpload(item, true)}
                                aria-label={`Play uploaded ${item.title} now`}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-orange-600 px-2.5 text-xs font-semibold text-white hover:bg-orange-500 disabled:opacity-50"
                              >
                                {isPlayingAction ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                                )}
                                Play
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleEnqueueExistingUpload(item, false)}
                              aria-label={`Queue uploaded ${item.title}`}
                              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs font-medium disabled:opacity-50 ${
                                isQueued
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300'
                                  : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]'
                              }`}
                            >
                              {isQueueAction ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : isQueued ? (
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {isQueued ? 'Queued' : 'Queue'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteExistingUpload(item)}
                              aria-label={`Delete uploaded ${item.title}`}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                            >
                              {isDeleting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )}

          {tab === 'telegram' && (
            <div data-testid="telegram-channel-panel" className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-3 dark:border-[#242C3D] dark:bg-[#0B0E14]">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {telegramStatus?.connected
                      ? telegramStatus.channelTitle || 'Telegram Movie Channel Connected'
                      : 'Telegram Channel Bridge (Up to 2 GB)'}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {telegramStatus?.connected
                      ? 'Forward any MP4 or MKV movie to your channel — MKV/HEVC/DDP 5.1 converts automatically for 0% buffering.'
                      : 'Forward movies (even 420 MB+ MKV/HEVC) to a private Telegram channel and watch together buffer-free.'}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="telegram-refresh-btn"
                  disabled={loadingTelegram}
                  onClick={() => void fetchTelegramStatus(true)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1E2636]"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingTelegram ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Refresh
                </button>
              </div>

              {loadingTelegram && !telegramStatus ? (
                <div className="flex items-center justify-center py-8 text-xs text-slate-500 dark:text-slate-400">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-orange-500" />
                  Checking Telegram channel connection...
                </div>
              ) : telegramStatus && !telegramStatus.configured ? (
                <div
                  data-testid="telegram-setup-guide"
                  className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs dark:border-[#242C3D] dark:bg-[#0B0E14]"
                >
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    One-time setup (supports up to 2 GB files & automatic MKV/HEVC conversion)
                  </p>
                  <ol className="list-decimal space-y-2 pl-4 text-slate-600 dark:text-slate-300">
                    <li>
                      Create a free bot with <span className="font-mono font-medium">@BotFather</span> on Telegram to get your bot token, and add the bot as an <span className="font-medium">Admin</span> in your private movie channel.
                    </li>
                    <li>
                      Get a free <span className="font-mono font-medium">API ID</span> &amp; <span className="font-mono font-medium">API Hash</span> at{' '}
                      <span className="font-mono font-medium">my.telegram.org</span> (this unlocks Telegram&apos;s 2 GB MTProto speed instead of the 20 MB bot limit).
                    </li>
                    <li>
                      Add these environment variables in your server settings and restart:
                      <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[11px]">
                        {['TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHANNEL_ID'].map(
                          (envName) => (
                            <span
                              key={envName}
                              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-800 dark:border-[#2A3347] dark:bg-[#131822] dark:text-emerald-300"
                            >
                              {envName}
                            </span>
                          )
                        )}
                      </div>
                    </li>
                  </ol>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Once configured, any video you forward to that channel appears right here for instant 1-click buffer-free room playback at 1.5x–5x.
                  </p>
                </div>
              ) : telegramStatus?.error && telegramStatus.videos.length === 0 ? (
                <div className="rounded-xl border border-amber-300/70 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {telegramStatus.error}
                </div>
              ) : telegramStatus && telegramStatus.videos.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center dark:border-[#2A3347]">
                  <Send className="mx-auto mb-2 h-6 w-6 text-emerald-500" aria-hidden="true" />
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Ready for forwarded movies
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Forward any video or MKV episode into your Telegram channel, then click Refresh.
                  </p>
                </div>
              ) : (
                <ul
                  data-testid="telegram-videos-list"
                  className="divide-y divide-slate-200 dark:divide-[#1E2636]"
                >
                  {(telegramStatus?.videos || []).map((item) => {
                    const isDownloading = item.status === 'downloading';
                    const isPaused = item.status === 'paused';
                    const isConverting = item.status === 'converting';
                    const isStarting = importingTelegramId === item.id && !isPaused && !isConverting;
                    const isActiveTransfer =
                      isDownloading ||
                      isPaused ||
                      isConverting ||
                      importingTelegramId === item.id;
                    const isAnotherTransferRunning = Boolean(
                      telegramStatus?.videos.some(
                        (v) =>
                          v.id !== item.id &&
                          (v.status === 'downloading' ||
                            v.status === 'paused' ||
                            v.status === 'converting' ||
                            importingTelegramId === v.id)
                      )
                    );
                    const isControlling = controllingTelegramId === item.id;
                    const isMkv = item.filename.toLowerCase().endsWith('.mkv');
                    const speedLabel = formatTelegramTransferSpeed(item.speedBytesPerSec);

                    return (
                      <li key={item.id} className="space-y-2 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400">
                              <Film className="h-4 w-4" aria-hidden="true" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                                {item.title}
                              </p>
                              <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                                {formatFileSize(item.sizeBytes)}
                                {item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}
                                {isMkv ? ' · MKV (auto-MP4)' : ''}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center justify-end gap-1.5">
                            {isActiveTransfer ? (
                              <>
                                {isPaused ? (
                                  <button
                                    type="button"
                                    data-testid="telegram-resume-btn"
                                    disabled={isControlling}
                                    onClick={() => void handleTelegramTransferAction(item, 'resume')}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                  >
                                    <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                                    Resume
                                  </button>
                                ) : isDownloading || isStarting ? (
                                  <button
                                    type="button"
                                    data-testid="telegram-pause-btn"
                                    disabled={isControlling || (!isDownloading && isStarting)}
                                    onClick={() => void handleTelegramTransferAction(item, 'pause')}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-200"
                                  >
                                    <Pause className="h-3 w-3" aria-hidden="true" />
                                    Pause
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  data-testid="telegram-cancel-btn"
                                  disabled={isControlling}
                                  onClick={() => void handleTelegramTransferAction(item, 'cancel')}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-400/40 bg-red-500/10 px-2.5 text-xs font-semibold text-red-600 hover:bg-red-500/20 disabled:opacity-50 dark:text-red-300"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                {!isTargetingOtherRoom && (
                                  <button
                                    type="button"
                                    disabled={isAnotherTransferRunning}
                                    onClick={() => void handleImportTelegramVideo(item, true)}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-orange-600 px-2.5 text-xs font-semibold text-white hover:bg-orange-500 disabled:opacity-50"
                                  >
                                    <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                                    {item.status === 'ready' ? 'Play' : 'Load & Play'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isAnotherTransferRunning}
                                  onClick={() => void handleImportTelegramVideo(item, false)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]"
                                >
                                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  Queue
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {item.status === 'error' && item.error && !isActiveTransfer && (
                          <p
                            data-testid="telegram-item-error"
                            className="text-xs text-rose-600 dark:text-rose-400 sm:pl-11"
                          >
                            {item.error}
                          </p>
                        )}

                        {isActiveTransfer && (
                          <div className="space-y-1.5 sm:pl-11" data-testid="telegram-transfer-progress">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-slate-600 tabular-nums dark:text-slate-300">
                              <span className="truncate">
                                {isConverting
                                  ? 'Fast-remuxing MKV → MP4 (video copy · fast AAC)...'
                                  : isPaused
                                    ? 'Download paused'
                                    : item.activeLanes && item.activeLanes > 1
                                      ? `Downloading (${item.activeLanes} lanes${
                                          item.activeSessions && item.activeSessions > 1
                                            ? ` · ${item.activeSessions} sessions`
                                            : ''
                                        })`
                                      : 'Downloading from Telegram...'}
                              </span>
                              <div className="flex items-center gap-2">
                                {!isConverting && (
                                  <span
                                    data-testid="telegram-download-speed"
                                    className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                      isPaused
                                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    }`}
                                  >
                                    {isPaused ? 'Paused · 0 KB/s' : speedLabel}
                                  </span>
                                )}
                                <span>
                                  {typeof item.downloadedBytes === 'number' &&
                                  item.downloadedBytes > 0 &&
                                  item.sizeBytes > 0 &&
                                  !isConverting
                                    ? `${formatFileSize(item.downloadedBytes)} / ${formatFileSize(item.sizeBytes)} · `
                                    : ''}
                                  {item.progressPercent}%
                                </span>
                              </div>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-[#1E2636]">
                              <div
                                className={`h-full rounded-full transition-[width] duration-200 ${
                                  isPaused ? 'bg-amber-500' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${Math.max(4, item.progressPercent)}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {tab === 'batch' && (
            <form onSubmit={handleBatchSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="batch-lines-input"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Song names (one per line, up to 100)
                </label>
                <textarea
                  id="batch-lines-input"
                  rows={6}
                  required
                  value={batchLines}
                  onChange={(e) => setBatchLines(e.target.value)}
                  placeholder={'Daft Punk - Instant Crush\nKhruangbin - Time (You and I)\nParcels - Tieduprightnow'}
                  className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
                />
                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                  Great fallback if a Spotify playlist is private or blocked — each line is matched
                  to YouTube automatically.
                </p>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Matching songs on YouTube...
                  </>
                ) : (
                  'Match & add tracks'
                )}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
