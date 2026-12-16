import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Disc3,
  Download,
  Film,
  FolderOpen,
  HardDriveDownload,
  Headphones,
  Loader2,
  Maximize2,
  Wrench,
  X,
} from 'lucide-react';
import {
  getSilentKeepAliveWavDataUrl,
  primeAudioElementInGesture,
} from '../lib/backgroundAudio';
import {
  bindMediaSessionHandlers,
  syncMediaSessionMetadata,
  syncMediaSessionPlaybackState,
  syncMediaSessionPositionState,
} from '../lib/mediaSession';
import { getAutoPauseStatusLabel } from '../shared/autoPause';
import {
  choosePlaybackEngine,
  getBackgroundResumeRetryDelayMs,
  type PlaybackEngine,
} from '../shared/backgroundPlayback';
import {
  AUTO_HARD_SEEK_COOLDOWN_MS,
  BUFFERING_INDICATOR_DELAY_MS,
  computeRebufferResumeThresholdSec,
  decideSmoothSyncAction,
  getBufferedAheadSec,
  type TimeRangeSegment,
} from '../shared/bufferHealth';
import {
  buildExternalProxyStatusUrl,
  buildExternalProxyStreamUrl,
  isAllowedExternalProxyUrl,
  type ExternalCacheStatusPayload,
} from '../shared/externalMediaProxy';
import {
  clearLocalUploadedMedia,
  getLocalUploadedMediaEntry,
  getLocalUploadedMediaUrl,
  prebufferMediaUrlToLocalCache,
  probeLocalMediaDurationSec,
  registerLocalUploadedMedia,
  subscribeLocalMediaCache,
} from '../lib/localMediaCache';
import {
  isDirectMediaId,
  isDirectMediaTrack,
  isLocalFileMediaId,
  isSafeDirectMediaUrl,
  isUploadedMediaId,
} from '../shared/directMedia';
import {
  buildUploadedH264CompatUrl,
  computeEffectiveMediaTime,
  decideLiveCompatSeekStrategy,
  quantizeCompatStartSec,
  shouldAutoSwitchToH264Compat,
} from '../shared/h264Compat';
import {
  buildDirectQualityVariantUrl,
  detectDirectUrlResolution,
  formatVideoHeightAsQuality,
  formatYouTubeQualityLabel,
  mapQualityToYouTubeLevel,
  type MediaQualityPreference,
} from '../shared/mediaQuality';
import {
  shouldShowAudioArtworkStage,
  shouldShowLyricsStage,
  shouldShowVideoSurface,
  type PlayerViewMode,
} from '../shared/playerViewMode';
import {
  computeExpectedPositionSec,
  evaluateDriftCorrection,
  formatDuration,
  sanitizePlaybackRate,
} from '../shared/sync';
import {
  describeLocalFileMatch,
  formatFileSize,
  resolveUploadedMediaDescriptor,
  UPLOAD_ACCEPT_ATTR,
  type LocalFileMatchAssessment,
} from '../shared/uploadedMedia';
import type { ChatLyricTag, RoomPlaybackState } from '../shared/types';
import { LyricsStage } from './LyricsStage';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement,
        options: {
          width?: string | number;
          height?: string | number;
          videoId?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
            onError?: (event: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState: {
        UNSTARTED: number;
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayerInstance {
  loadVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  cueVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  setPlaybackRate: (rate: number) => void;
  getPlaybackRate: () => number;
  setPlaybackQuality?: (suggestedQuality: string) => void;
  getPlaybackQuality?: () => string;
  destroy: () => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      resolve();
    };
    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

function buildAudioStreamUrl(
  track: Pick<NonNullable<RoomPlaybackState['currentTrack']>, 'youtubeId' | 'title' | 'artist' | 'durationSec'>
): string {
  const params = new URLSearchParams();
  if (track.title) params.set('title', track.title.slice(0, 180));
  if (track.artist) params.set('artist', track.artist.slice(0, 120));
  if (track.durationSec > 0) params.set('durationSec', String(Math.round(track.durationSec)));
  const qs = params.toString();
  return `/api/music/stream/${encodeURIComponent(track.youtubeId)}${qs ? `?${qs}` : ''}`;
}

function readMediaBufferedAheadSec(el: HTMLMediaElement): number {
  const segments: TimeRangeSegment[] = [];
  try {
    const buf = el.buffered;
    for (let i = 0; i < buf.length; i += 1) {
      segments.push({ start: buf.start(i), end: buf.end(i) });
    }
  } catch {
    return 0;
  }
  return getBufferedAheadSec(segments, Number.isFinite(el.currentTime) ? el.currentTime : 0);
}

interface YouTubeSyncPlayerProps {
  roomName?: string;
  playback: RoomPlaybackState;
  viewMode: PlayerViewMode;
  theaterMode?: boolean;
  displayPosSec: number;
  canSeek: boolean;
  volume: number;
  muted: boolean;
  quality: MediaQualityPreference;
  audioUnlocked: boolean;
  getEstimatedServerNowMs: () => number;
  onUnlockAudio: () => void;
  onPlay?: () => void;
  onPause?: () => void;
  onSkip?: () => void;
  onTrackEnded: (trackId: string) => void;
  onEmbedError: (trackId: string) => void;
  onDurationDiscovered: (trackId: string, durationSec: number) => void;
  onSeekToTimestamp: (positionSec: number) => void;
  onTagVerse: (tag: ChatLyricTag) => void;
  onQualityStatusChange?: (info: {
    activeLabel: string | null;
    fallbackNote: string | null;
  }) => void;
}

export function YouTubeSyncPlayer({
  roomName,
  playback,
  viewMode,
  theaterMode = false,
  displayPosSec,
  canSeek,
  volume,
  muted,
  quality,
  audioUnlocked,
  getEstimatedServerNowMs,
  onUnlockAudio,
  onPlay,
  onPause,
  onSkip,
  onTrackEnded,
  onEmbedError,
  onDurationDiscovered,
  onSeekToTimestamp,
  onTagVerse,
  onQualityStatusChange,
}: YouTubeSyncPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const nativeAudioRef = useRef<HTMLAudioElement | null>(null);
  const directVideoRef = useRef<HTMLVideoElement | null>(null);
  const keepAliveAudioRef = useRef<HTMLAudioElement | null>(null);

  const loadedYtTrackIdRef = useRef<string | null>(null);
  const loadedYtVideoIdRef = useRef<string | null>(null);
  const loadedAudioTrackIdRef = useRef<string | null>(null);
  const loadedAudioVideoIdRef = useRef<string | null>(null);
  const loadedDirectTrackIdRef = useRef<string | null>(null);
  const loadedDirectUrlRef = useRef<string | null>(null);
  const directQualityFallbackRef = useRef<{
    trackId: string;
    failedQuality: MediaQualityPreference;
  } | null>(null);
  const pendingAudioSeekRef = useRef<number | null>(null);
  const pendingDirectSeekRef = useRef<number | null>(null);
  const lastDirectAutoSeekAtRef = useRef(0);
  const lastAudioAutoSeekAtRef = useRef(0);
  const lastYtAutoSeekAtRef = useRef(0);
  const lastAppliedServerTsRef = useRef(0);
  const bufferingDelayTimerRef = useRef<number | null>(null);
  const ytResumeAttemptsRef = useRef(0);
  const ytResumeTimerRef = useRef<number | null>(null);
  const audioResumeAttemptsRef = useRef(0);
  const audioResumeTimerRef = useRef<number | null>(null);
  const directResumeAttemptsRef = useRef(0);
  const directResumeTimerRef = useRef<number | null>(null);
  const manualLocalPauseRef = useRef(false);
  const failedStreamVideoIdRef = useRef<string | null>(null);
  const audioStreamRetryRef = useRef<{ trackId: string; count: number; timer: number | null }>({
    trackId: '',
    count: 0,
    timer: null,
  });

  const playbackRef = useRef(playback);
  const audioUnlockedRef = useRef(audioUnlocked);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const qualityRef = useRef<MediaQualityPreference>(quality);
  const canSeekRef = useRef(canSeek);
  const callbacksRef = useRef({
    getEstimatedServerNowMs,
    onUnlockAudio,
    onPlay,
    onPause,
    onSkip,
    onTrackEnded,
    onEmbedError,
    onDurationDiscovered,
    onSeekToTimestamp,
    onQualityStatusChange,
  });

  const [playerReady, setPlayerReady] = useState(false);
  const [buffering, setBuffering] = useState(false);

  const updateBuffering = (nextBuffering: boolean, immediate = false) => {
    if (bufferingDelayTimerRef.current !== null) {
      window.clearTimeout(bufferingDelayTimerRef.current);
      bufferingDelayTimerRef.current = null;
    }
    if (!nextBuffering || immediate) {
      setBuffering(nextBuffering);
      return;
    }
    bufferingDelayTimerRef.current = window.setTimeout(() => {
      bufferingDelayTimerRef.current = null;
      setBuffering(true);
    }, BUFFERING_INDICATOR_DELAY_MS);
  };

  useEffect(() => {
    return () => {
      if (bufferingDelayTimerRef.current !== null) {
        window.clearTimeout(bufferingDelayTimerRef.current);
        bufferingDelayTimerRef.current = null;
      }
    };
  }, []);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [directMediaError, setDirectMediaError] = useState<string | null>(null);
  const [localMediaRev, setLocalMediaRev] = useState(0);
  const [prebuffering, setPrebuffering] = useState(false);
  const [prebufferProgress, setPrebufferProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0,
  });
  const [prebufferError, setPrebufferError] = useState<string | null>(null);
  const [localMatchNote, setLocalMatchNote] = useState<LocalFileMatchAssessment | null>(null);
  const [externalCacheStatus, setExternalCacheStatus] = useState<ExternalCacheStatusPayload | null>(
    null
  );
  const prebufferAbortRef = useRef<AbortController | null>(null);
  const attachLocalFileInputRef = useRef<HTMLInputElement | null>(null);
  const rebufferCushionActiveRef = useRef(false);
  const rebufferCushionStartedAtRef = useRef(0);
  const [h264CompatState, setH264CompatState] = useState<{
    trackId: string;
    mediaId: string;
    url: string;
    offsetSec: number;
    isStatic: boolean;
    reason: 'auto' | 'manual';
  } | null>(null);
  const h264CompatRef = useRef<{
    trackId: string;
    mediaId: string;
    url: string;
    offsetSec: number;
    isStatic: boolean;
    reason: 'auto' | 'manual';
  } | null>(null);
  const compatReloadInFlightRef = useRef(false);
  const lastCompatReloadAtRef = useRef(0);
  const blackVideoCheckTimerRef = useRef<number | null>(null);
  const activateH264CompatRef = useRef<
    (targetStartSec: number, reason: 'auto' | 'manual') => Promise<void>
  >(async () => {});
  const [isDocumentHidden, setIsDocumentHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false
  );
  // Tracks the youtubeId if direct audio streaming failed for the current song so we fall back cleanly
  const [failedStreamVideoId, setFailedStreamVideoId] = useState<string | null>(null);
  // Tracks the youtubeId if YouTube blocked iframe video embedding (101/150) while native audio works
  const [embedBlockedVideoId, setEmbedBlockedVideoId] = useState<string | null>(null);

  useEffect(() => {
    return subscribeLocalMediaCache(() => {
      setLocalMediaRev((rev) => rev + 1);
    });
  }, []);

  const currentTrack = playback.currentTrack;
  const hasTrack = Boolean(currentTrack);
  const isDirectTrack = isDirectMediaTrack(currentTrack);
  const isLocalSyncTrack = Boolean(currentTrack && isLocalFileMediaId(currentTrack.youtubeId));
  const isUploadedTrack = Boolean(currentTrack && isUploadedMediaId(currentTrack.youtubeId));
  const isExternalDirectTrack = Boolean(
    currentTrack &&
      isDirectMediaId(currentTrack.youtubeId) &&
      isAllowedExternalProxyUrl(currentTrack.sourceUrl)
  );
  // Reference localMediaRev so this recomputes immediately whenever local cache changes
  const localMediaEntry =
    currentTrack && localMediaRev >= 0
      ? getLocalUploadedMediaEntry(currentTrack.youtubeId)
      : null;
  const needsLocalFile = Boolean(isLocalSyncTrack && !localMediaEntry);
  const nativeStreamFailed = Boolean(
    currentTrack && failedStreamVideoId === currentTrack.youtubeId
  );
  const youtubeEmbedBlocked = Boolean(
    currentTrack && embedBlockedVideoId === currentTrack.youtubeId
  );

  const activeEngine: PlaybackEngine = isDirectTrack
    ? 'direct'
    : youtubeEmbedBlocked && !nativeStreamFailed
    ? 'audio'
    : choosePlaybackEngine({
        hasTrack,
        viewMode,
        isDocumentHidden,
        nativeStreamFailed,
        isDirectMedia: false,
      });
  const activeEngineRef = useRef<PlaybackEngine>(activeEngine);
  activeEngineRef.current = activeEngine;
  failedStreamVideoIdRef.current = failedStreamVideoId;

  useEffect(() => {
    setArtworkFailed(false);
  }, [currentTrack?.thumbnailUrl]);

  useEffect(() => {
    setDirectMediaError(null);
    setPrebufferError(null);
    setLocalMatchNote(null);
    h264CompatRef.current = null;
    setH264CompatState(null);
    compatReloadInFlightRef.current = false;
    if (blackVideoCheckTimerRef.current !== null) {
      window.clearTimeout(blackVideoCheckTimerRef.current);
      blackVideoCheckTimerRef.current = null;
    }
    if (prebufferAbortRef.current) {
      prebufferAbortRef.current.abort();
      prebufferAbortRef.current = null;
    }
    setPrebuffering(false);
    setPrebufferProgress({ loaded: 0, total: 0 });
  }, [currentTrack?.id, currentTrack?.sourceUrl]);

  useEffect(() => {
    return () => {
      if (blackVideoCheckTimerRef.current !== null) {
        window.clearTimeout(blackVideoCheckTimerRef.current);
        blackVideoCheckTimerRef.current = null;
      }
      if (prebufferAbortRef.current) {
        prebufferAbortRef.current.abort();
        prebufferAbortRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (audioStreamRetryRef.current.timer !== null) {
      window.clearTimeout(audioStreamRetryRef.current.timer);
      audioStreamRetryRef.current.timer = null;
    }
    audioStreamRetryRef.current = {
      trackId: currentTrack?.id || '',
      count: 0,
      timer: null,
    };
  }, [currentTrack?.id]);

  useEffect(() => {
    // Reset per-track stream failure state when moving to a different video
    if (failedStreamVideoId && currentTrack?.youtubeId !== failedStreamVideoId) {
      setFailedStreamVideoId(null);
    }
    if (embedBlockedVideoId && currentTrack?.youtubeId !== embedBlockedVideoId) {
      setEmbedBlockedVideoId(null);
    }
  }, [currentTrack?.youtubeId, failedStreamVideoId, embedBlockedVideoId]);

  playbackRef.current = playback;
  audioUnlockedRef.current = audioUnlocked;
  volumeRef.current = volume;
  mutedRef.current = muted;
  qualityRef.current = quality;
  canSeekRef.current = canSeek;
  callbacksRef.current = {
    getEstimatedServerNowMs,
    onUnlockAudio,
    onPlay,
    onPause,
    onSkip,
    onTrackEnded,
    onEmbedError,
    onDurationDiscovered,
    onSeekToTimestamp,
    onQualityStatusChange,
  };

  const resolveExternalRemoteUrl = (
    track: NonNullable<RoomPlaybackState['currentTrack']>,
    qualityPref: MediaQualityPreference
  ): string => {
    const baseUrl = track.sourceUrl || '';
    if (!baseUrl) return '';
    if (
      directQualityFallbackRef.current &&
      directQualityFallbackRef.current.trackId === track.id &&
      directQualityFallbackRef.current.failedQuality === qualityPref
    ) {
      return baseUrl;
    }
    return buildDirectQualityVariantUrl(baseUrl, qualityPref) || baseUrl;
  };

  const resolveDirectMediaUrl = (
    track: NonNullable<RoomPlaybackState['currentTrack']>,
    qualityPref: MediaQualityPreference
  ): string => {
    const localUrl = getLocalUploadedMediaUrl(track.youtubeId);
    if (localUrl) return localUrl;

    const activeCompat = h264CompatRef.current;
    if (activeCompat && activeCompat.trackId === track.id) {
      return activeCompat.url;
    }

    if (isLocalFileMediaId(track.youtubeId)) {
      return '';
    }

    const baseUrl = track.sourceUrl || '';
    if (!baseUrl) return '';
    if (isUploadedMediaId(track.youtubeId)) {
      return baseUrl;
    }

    const remoteUrl = resolveExternalRemoteUrl(track, qualityPref);
    // Route public external direct links through our same-origin 8-connection server cache
    // to multiply download speed and eliminate CORS / single-connection throttling for all friends.
    if (isAllowedExternalProxyUrl(remoteUrl)) {
      return buildExternalProxyStreamUrl(remoteUrl);
    }
    return remoteUrl;
  };

  const getActiveCompatForTrack = (trackId: string) => {
    const compat = h264CompatRef.current;
    return compat && compat.trackId === trackId ? compat : null;
  };

  const getDirectEffectiveTimeSec = (videoEl: HTMLVideoElement, trackId: string): number => {
    const raw = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    const compat = getActiveCompatForTrack(trackId);
    if (compat && !compat.isStatic) {
      return computeEffectiveMediaTime(raw, compat.offsetSec);
    }
    return raw;
  };

  const getDirectBufferedEndRawSec = (videoEl: HTMLVideoElement): number => {
    let maxEnd = 0;
    try {
      for (let i = 0; i < videoEl.buffered.length; i += 1) {
        const end = videoEl.buffered.end(i);
        if (Number.isFinite(end) && end > maxEnd) {
          maxEnd = end;
        }
      }
    } catch {
      // ignore detached buffered ranges
    }
    return maxEnd;
  };

  const activateH264Compat = async (targetStartSec: number, reason: 'auto' | 'manual') => {
    const videoEl = directVideoRef.current;
    const current = playbackRef.current;
    const track = current.currentTrack;
    if (!videoEl || !track || !isUploadedMediaId(track.youtubeId)) return;
    if (compatReloadInFlightRef.current) return;
    if (
      reason === 'auto' &&
      h264CompatRef.current?.trackId === track.id &&
      Date.now() - lastCompatReloadAtRef.current < 1500
    ) {
      return;
    }

    compatReloadInFlightRef.current = true;
    try {
      const safeTarget = Number.isFinite(targetStartSec) && targetStartSec > 0 ? targetStartSec : 0;
      const bucket = quantizeCompatStartSec(safeTarget);
      const candidateUrl = buildUploadedH264CompatUrl(track.youtubeId, bucket);

      let isStatic = false;
      let offsetSec = bucket;
      let finalUrl = candidateUrl;

      try {
        const probeRes = await fetch(candidateUrl, {
          method: 'HEAD',
          credentials: 'include',
        });
        if (probeRes.ok) {
          if (probeRes.headers.get('X-Compat-Static') === '1') {
            isStatic = true;
            offsetSec = 0;
            finalUrl = buildUploadedH264CompatUrl(track.youtubeId, 0);
          } else {
            const headerStart = Number(probeRes.headers.get('X-Compat-Start-Sec'));
            if (Number.isFinite(headerStart) && headerStart >= 0) {
              offsetSec = headerStart;
            }
          }
        }
      } catch {
        // Proceed with live stream bucket fallback if HEAD probe fails
      }

      // Abort if user switched tracks while HEAD probe was in flight
      if (playbackRef.current.currentTrack?.id !== track.id) return;

      // Evict any broken local HEVC blob so H.264 compat stream takes over cleanly
      if (getLocalUploadedMediaUrl(track.youtubeId)) {
        clearLocalUploadedMedia(track.youtubeId);
      }

      const nextState = {
        trackId: track.id,
        mediaId: track.youtubeId,
        url: finalUrl,
        offsetSec,
        isStatic,
        reason,
      };
      h264CompatRef.current = nextState;
      setH264CompatState(nextState);
      setDirectMediaError(null);

      const latestPlayback = playbackRef.current;
      const latestTarget = computeExpectedPositionSec({
        isPlaying: latestPlayback.isPlaying,
        positionAtTimestamp: latestPlayback.positionAtTimestamp,
        serverTimestamp: latestPlayback.serverTimestamp,
        estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
        durationSec: track.durationSec,
        playbackRate: latestPlayback.playbackRate,
      });

      loadedDirectTrackIdRef.current = track.id;
      loadedDirectUrlRef.current = finalUrl;
      pendingDirectSeekRef.current = latestTarget;
      lastDirectAutoSeekAtRef.current = Date.now();
      lastCompatReloadAtRef.current = Date.now();

      videoEl.playbackRate = sanitizePlaybackRate(latestPlayback.playbackRate ?? 1);
      videoEl.volume = Math.min(1, Math.max(0, volumeRef.current / 100));
      videoEl.muted = mutedRef.current;
      videoEl.src = finalUrl;
      videoEl.load();

      if (latestPlayback.isPlaying && audioUnlockedRef.current) {
        updateBuffering(true);
        void videoEl.play().catch(() => {
          // Will resume on canplay
        });
      }
    } finally {
      compatReloadInFlightRef.current = false;
    }
  };
  activateH264CompatRef.current = activateH264Compat;

  const seekDirectVideoToAbsolute = (
    videoEl: HTMLVideoElement,
    trackId: string,
    targetAbsSec: number
  ) => {
    const compat = getActiveCompatForTrack(trackId);
    if (compat && !compat.isStatic) {
      const strategy = decideLiveCompatSeekStrategy({
        targetSec: targetAbsSec,
        compatOffsetSec: compat.offsetSec,
        bufferedEndRawSec: getDirectBufferedEndRawSec(videoEl),
        currentTimeRawSec: Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0,
        isStaticFullFile: false,
      });
      if (strategy.kind === 'reload-stream') {
        if (Date.now() - lastCompatReloadAtRef.current >= 2500) {
          void activateH264CompatRef.current(strategy.reloadStartSec, compat.reason);
        }
        return;
      }
      if (strategy.kind === 'wait-buffer') {
        // Never seek past live fMP4 buffered frontier (prevents endless Re-syncing buffer stall loops)
        return;
      }
      try {
        videoEl.currentTime = strategy.localTargetSec;
      } catch {
        pendingDirectSeekRef.current = targetAbsSec;
      }
      return;
    }

    try {
      videoEl.currentTime = targetAbsSec;
    } catch {
      pendingDirectSeekRef.current = targetAbsSec;
    }
  };

  // Poll live 8-connection server cache status for active external direct links
  useEffect(() => {
    if (!isExternalDirectTrack || !currentTrack?.sourceUrl) {
      setExternalCacheStatus(null);
      return;
    }

    const activeRemoteUrl = resolveExternalRemoteUrl(currentTrack, quality);
    if (!isAllowedExternalProxyUrl(activeRemoteUrl)) {
      setExternalCacheStatus(null);
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const pollStatus = async () => {
      try {
        const res = await fetch(buildExternalProxyStatusUrl(activeRemoteUrl), {
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const payload = (await res.json()) as ExternalCacheStatusPayload;
        if (cancelled) return;
        setExternalCacheStatus(payload);
        if (payload.state !== 'ready' && payload.state !== 'error') {
          timerId = window.setTimeout(() => void pollStatus(), 2000);
        }
      } catch {
        if (!cancelled) {
          timerId = window.setTimeout(() => void pollStatus(), 4000);
        }
      }
    };

    void pollStatus();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [isExternalDirectTrack, currentTrack?.id, currentTrack?.sourceUrl, quality]);

  const computeServerExpectedSec = (durationOverride?: number): number => {
    const current = playbackRef.current;
    if (!current.currentTrack) return 0;
    return computeExpectedPositionSec({
      isPlaying: current.isPlaying,
      positionAtTimestamp: current.positionAtTimestamp,
      serverTimestamp: current.serverTimestamp,
      estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
      durationSec: current.currentTrack.durationSec || durationOverride || 0,
      playbackRate: current.playbackRate,
    });
  };

  // Track visibility transitions and immediately hand off Video -> native <audio> synchronously
  // inside visibilitychange so mobile Chrome grants background audio focus before suspending the tab
  useEffect(() => {
    const syncVisibility = () => {
      const hidden = document.visibilityState === 'hidden';
      setIsDocumentHidden(hidden);

      if (hidden) {
        const current = playbackRef.current;
        const track = current.currentTrack;
        const audioEl = nativeAudioRef.current;
        if (
          track &&
          !isDirectMediaTrack(track) &&
          current.isPlaying &&
          audioUnlockedRef.current &&
          !manualLocalPauseRef.current &&
          failedStreamVideoIdRef.current !== track.youtubeId &&
          audioEl
        ) {
          // Pause YouTube iframe immediately and start/continue native <audio> synchronously
          try {
            playerRef.current?.pauseVideo();
            playerRef.current?.mute();
          } catch {
            // ignore
          }
          const expected = computeServerExpectedSec();
          const streamUrl = buildAudioStreamUrl(track);
          const needsLoad =
            loadedAudioTrackIdRef.current !== track.id ||
            loadedAudioVideoIdRef.current !== track.youtubeId ||
            !audioEl.getAttribute('src')?.includes(track.youtubeId);
          if (needsLoad) {
            loadedAudioTrackIdRef.current = track.id;
            loadedAudioVideoIdRef.current = track.youtubeId;
            pendingAudioSeekRef.current = expected;
            audioEl.volume = Math.min(1, Math.max(0, volumeRef.current / 100));
            audioEl.muted = mutedRef.current;
            audioEl.playbackRate = sanitizePlaybackRate(current.playbackRate ?? 1);
            audioEl.src = streamUrl;
            audioEl.load();
          } else {
            audioEl.playbackRate = sanitizePlaybackRate(current.playbackRate ?? 1);
          }
          if (audioEl.paused) {
            void audioEl.play().catch(() => {
              // Handled on canplay
            });
          }
        }
      }
    };

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('pageshow', syncVisibility);
    window.addEventListener('focus', syncVisibility);

    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('pageshow', syncVisibility);
      window.removeEventListener('focus', syncVisibility);
    };
  }, []);

  // Sync Media Session metadata (lock screen & Android/iOS notification shade)
  useEffect(() => {
    syncMediaSessionMetadata(currentTrack, roomName);
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.thumbnailUrl, roomName]);

  // Sync Media Session playback state
  useEffect(() => {
    if (!currentTrack) {
      syncMediaSessionPlaybackState('none');
    } else if (playback.isPlaying && audioUnlocked) {
      syncMediaSessionPlaybackState('playing');
    } else {
      syncMediaSessionPlaybackState('paused');
    }
  }, [currentTrack?.id, playback.isPlaying, audioUnlocked]);

  // Sync Media Session position state on playback changes and throttled interval
  useEffect(() => {
    if (!currentTrack) return;
    const updatePosition = () => {
      const audioEl = nativeAudioRef.current;
      const videoEl = directVideoRef.current;
      const yt = playerRef.current;
      let dur = currentTrack.durationSec || 0;
      if (!dur && activeEngineRef.current === 'direct' && videoEl && Number.isFinite(videoEl.duration)) {
        dur = videoEl.duration;
      } else if (!dur && activeEngineRef.current === 'audio' && audioEl && Number.isFinite(audioEl.duration)) {
        dur = audioEl.duration;
      } else if (!dur && yt) {
        try {
          dur = yt.getDuration() || 0;
        } catch {
          dur = 0;
        }
      }
      if (dur <= 0) return;
      const pos = computeServerExpectedSec(dur);
      syncMediaSessionPositionState({
        durationSec: dur,
        positionSec: pos,
        playbackRate: sanitizePlaybackRate(playbackRef.current.playbackRate ?? 1),
      });
    };

    updatePosition();
    const timer = window.setInterval(updatePosition, 5000);
    return () => window.clearInterval(timer);
  }, [
    currentTrack?.id,
    currentTrack?.durationSec,
    playback.isPlaying,
    playback.serverTimestamp,
    playback.playbackRate,
  ]);

  // Bind lock-screen / notification shade Media Session controls
  useEffect(() => {
    return bindMediaSessionHandlers(() => ({
      canControl: canSeekRef.current,
      getCurrentPositionSec: () => computeServerExpectedSec(),
      getDurationSec: () => {
        const cur = playbackRef.current.currentTrack;
        if (cur?.durationSec) return cur.durationSec;
        if (activeEngineRef.current === 'direct') {
          const videoDur = directVideoRef.current?.duration;
          if (videoDur && Number.isFinite(videoDur)) return videoDur;
        }
        const audioDur = nativeAudioRef.current?.duration;
        if (audioDur && Number.isFinite(audioDur)) return audioDur;
        return 0;
      },
      onPlay: () => {
        manualLocalPauseRef.current = false;
        callbacksRef.current.onUnlockAudio();
        callbacksRef.current.onPlay?.();
      },
      onPause: () => {
        callbacksRef.current.onPause?.();
      },
      onSkip: () => {
        callbacksRef.current.onSkip?.();
      },
      onSeek: (positionSec) => {
        callbacksRef.current.onSeekToTimestamp(positionSec);
      },
      onLocalResume: () => {
        manualLocalPauseRef.current = false;
        if (activeEngineRef.current === 'direct') {
          void directVideoRef.current?.play().catch(() => {});
        } else if (activeEngineRef.current === 'audio') {
          void nativeAudioRef.current?.play().catch(() => {});
        } else {
          try {
            playerRef.current?.playVideo();
          } catch {
            // ignore
          }
        }
      },
      onLocalPause: () => {
        manualLocalPauseRef.current = true;
        if (activeEngineRef.current === 'direct') {
          directVideoRef.current?.pause();
        } else if (activeEngineRef.current === 'audio') {
          nativeAudioRef.current?.pause();
        } else {
          try {
            playerRef.current?.pauseVideo();
          } catch {
            // ignore
          }
        }
      },
    }));
  }, []);

  // Silent first-party <audio> keep-alive ONLY when YouTube IFrame is the active engine & playing
  useEffect(() => {
    const keepAlive = keepAliveAudioRef.current;
    if (!keepAlive) return;

    const shouldRunKeepAlive =
      hasTrack && playback.isPlaying && audioUnlocked && activeEngine === 'youtube';

    if (shouldRunKeepAlive) {
      if (!keepAlive.src) {
        keepAlive.src = getSilentKeepAliveWavDataUrl();
      }
      keepAlive.volume = 0.01;
      if (keepAlive.paused) {
        void keepAlive.play().catch(() => {
          // Ignore autoplay restriction until next gesture
        });
      }
    } else if (!keepAlive.paused) {
      keepAlive.pause();
    }
  }, [hasTrack, playback.isPlaying, audioUnlocked, activeEngine]);

  // Mount YouTube IFrame Player once (used for Video mode and seamless fallback)
  useEffect(() => {
    let disposed = false;

    const clearResumeTimer = () => {
      if (ytResumeTimerRef.current !== null) {
        window.clearTimeout(ytResumeTimerRef.current);
        ytResumeTimerRef.current = null;
      }
    };

    loadYouTubeIframeApi().then(() => {
      if (disposed || !containerRef.current || !window.YT?.Player) return;

      const mountEl = document.createElement('div');
      mountEl.className = 'h-full w-full';
      containerRef.current.innerHTML = '';
      containerRef.current.appendChild(mountEl);

      playerRef.current = new window.YT.Player(mountEl, {
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (e) => {
            if (disposed) return;
            e.target.setVolume(volumeRef.current);
            if (mutedRef.current) e.target.mute();
            try {
              e.target.setPlaybackQuality?.(mapQualityToYouTubeLevel(qualityRef.current));
            } catch {
              // ignore
            }
            setPlayerReady(true);
          },
          onStateChange: (e) => {
            if (disposed) return;
            // Ignore iframe state changes when native <audio> is the active engine
            if (activeEngineRef.current !== 'youtube') return;

            const state = e.data;
            const YTState = window.YT?.PlayerState;
            if (!YTState) return;

            updateBuffering(state === YTState.BUFFERING);

            if (state === YTState.CUED) {
              const current = playbackRef.current;
              const dur = e.target.getDuration();
              if (current.currentTrack && dur > 0 && current.currentTrack.durationSec === 0) {
                callbacksRef.current.onDurationDiscovered(current.currentTrack.id, dur);
              }
              try {
                e.target.setPlaybackQuality?.(mapQualityToYouTubeLevel(qualityRef.current));
              } catch {
                // ignore
              }
            }

            if (state === YTState.PLAYING) {
              clearResumeTimer();
              ytResumeAttemptsRef.current = 0;
              updateBuffering(false, true);

              const current = playbackRef.current;
              if (current.currentTrack) {
                const dur = e.target.getDuration();
                if (dur > 0 && current.currentTrack.durationSec === 0) {
                  callbacksRef.current.onDurationDiscovered(current.currentTrack.id, dur);
                }
                const ytTargetRate = Math.min(2, sanitizePlaybackRate(current.playbackRate ?? 1));
                try {
                  if (e.target.getPlaybackRate() !== ytTargetRate) {
                    e.target.setPlaybackRate(ytTargetRate);
                  }
                  e.target.setPlaybackQuality?.(mapQualityToYouTubeLevel(qualityRef.current));
                  const activeLabel = formatYouTubeQualityLabel(e.target.getPlaybackQuality?.());
                  callbacksRef.current.onQualityStatusChange?.({
                    activeLabel,
                    fallbackNote: null,
                  });
                } catch {
                  // ignore
                }
                const expected = computeExpectedPositionSec({
                  isPlaying: current.isPlaying,
                  positionAtTimestamp: current.positionAtTimestamp,
                  serverTimestamp: current.serverTimestamp,
                  estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
                  durationSec: current.currentTrack.durationSec || dur,
                  playbackRate: current.playbackRate,
                });
                const actual = e.target.getCurrentTime();
                const nowMs = Date.now();
                const seekThreshold = Math.max(4.5, 2.0 * ytTargetRate);
                if (
                  Math.abs(expected - actual) > seekThreshold &&
                  nowMs - lastYtAutoSeekAtRef.current >= AUTO_HARD_SEEK_COOLDOWN_MS
                ) {
                  lastYtAutoSeekAtRef.current = nowMs;
                  e.target.seekTo(expected, true);
                }
              }
            }

            // If YouTube iframe unexpectedly auto-pauses (e.g., tab transition) while room is playing, retry resume
            if (state === YTState.PAUSED) {
              const current = playbackRef.current;
              const retryDelay = getBackgroundResumeRetryDelayMs({
                isPlaying: current.isPlaying,
                audioUnlocked: audioUnlockedRef.current,
                attemptsSoFar: ytResumeAttemptsRef.current,
              });
              if (retryDelay !== null && current.currentTrack) {
                ytResumeAttemptsRef.current += 1;
                clearResumeTimer();
                ytResumeTimerRef.current = window.setTimeout(() => {
                  ytResumeTimerRef.current = null;
                  if (
                    disposed ||
                    activeEngineRef.current !== 'youtube' ||
                    !playbackRef.current.isPlaying ||
                    !audioUnlockedRef.current
                  ) {
                    return;
                  }
                  try {
                    playerRef.current?.playVideo();
                  } catch {
                    // ignore
                  }
                }, retryDelay);
              }
            }

            // Natural track end -> notify server (idempotently guarded by trackId)
            if (state === YTState.ENDED) {
              const currentTrackNow = playbackRef.current.currentTrack;
              if (currentTrackNow && playbackRef.current.isPlaying) {
                callbacksRef.current.onTrackEnded(currentTrackNow.id);
              }
            }
          },
          onError: (e) => {
            if (disposed) return;
            if (activeEngineRef.current !== 'youtube') return;
            // YouTube error codes: 100 = unavailable/removed, 101 & 150 = embed blocked by owner
            if (e.data === 100 || e.data === 101 || e.data === 150) {
              const currentTrackNow = playbackRef.current.currentTrack;
              if (currentTrackNow) {
                if (
                  (e.data === 101 || e.data === 150) &&
                  failedStreamVideoIdRef.current !== currentTrackNow.youtubeId
                ) {
                  // Video embed is blocked by the owner, but native audio can still play the track
                  setEmbedBlockedVideoId(currentTrackNow.youtubeId);
                  return;
                }
                callbacksRef.current.onEmbedError(currentTrackNow.id);
              }
            }
          },
        },
      });
    });

    return () => {
      disposed = true;
      clearResumeTimer();
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore cleanup error
      }
      playerRef.current = null;
      loadedYtTrackIdRef.current = null;
      loadedYtVideoIdRef.current = null;
    };
  }, []);

  // Wire native HTML5 <audio> events (duration discovery, seek-on-load, ended, fallback on stream error)
  useEffect(() => {
    const audioEl = nativeAudioRef.current;
    if (!audioEl) return;

    // Keep pitch natural during subtle 0.98x / 1.02x drift correction
    const audioWithPitch = audioEl as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in audioWithPitch) audioWithPitch.preservesPitch = true;
    if ('webkitPreservesPitch' in audioWithPitch) audioWithPitch.webkitPreservesPitch = true;

    const applyPendingSeekAndPlay = () => {
      if (activeEngineRef.current !== 'audio') return;
      const current = playbackRef.current;
      if (!current.currentTrack) return;

      const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
      if (dur > 0 && current.currentTrack.durationSec === 0) {
        callbacksRef.current.onDurationDiscovered(current.currentTrack.id, Math.round(dur));
      }

      audioEl.playbackRate = sanitizePlaybackRate(current.playbackRate ?? 1);

      // Only apply an explicit pending initial/server seek once; never re-seek on every canplay
      if (pendingAudioSeekRef.current !== null && audioEl.readyState >= 1) {
        const targetSec = pendingAudioSeekRef.current;
        pendingAudioSeekRef.current = null;
        if (Number.isFinite(targetSec) && targetSec >= 0) {
          const clamped = dur > 0 ? Math.min(Math.max(0, dur - 0.25), targetSec) : targetSec;
          if (Math.abs(audioEl.currentTime - clamped) > 0.75) {
            try {
              lastAudioAutoSeekAtRef.current = Date.now();
              audioEl.currentTime = clamped;
            } catch {
              // ignore seek error while not seekable yet
            }
          }
        }
      }

      if (current.isPlaying && audioUnlockedRef.current && audioEl.paused) {
        void audioEl.play().catch(() => {
          // Will retry on next sync tick or user gesture
        });
      }
    };

    const handleLoadedMetadata = () => {
      applyPendingSeekAndPlay();
    };

    const handleCanPlay = () => {
      if (activeEngineRef.current === 'audio') {
        updateBuffering(false, true);
        applyPendingSeekAndPlay();
      }
    };

    const handleCanPlayThrough = () => {
      if (activeEngineRef.current === 'audio') {
        updateBuffering(false, true);
      }
    };

    const clearAudioResumeTimer = () => {
      if (audioResumeTimerRef.current !== null) {
        window.clearTimeout(audioResumeTimerRef.current);
        audioResumeTimerRef.current = null;
      }
    };

    const handlePlaying = () => {
      if (activeEngineRef.current === 'audio') {
        clearAudioResumeTimer();
        audioResumeAttemptsRef.current = 0;
        if (audioStreamRetryRef.current.timer !== null) {
          window.clearTimeout(audioStreamRetryRef.current.timer);
          audioStreamRetryRef.current.timer = null;
        }
        audioStreamRetryRef.current.count = 0;
        updateBuffering(false, true);
      }
    };

    const handleTimeUpdate = () => {
      if (activeEngineRef.current === 'audio' && !audioEl.paused && audioEl.readyState >= 3) {
        updateBuffering(false, true);
      }
    };

    const handlePause = () => {
      if (activeEngineRef.current !== 'audio') return;
      if (manualLocalPauseRef.current) return;
      if (audioEl.ended) return;
      const current = playbackRef.current;
      const retryDelay = getBackgroundResumeRetryDelayMs({
        isPlaying: current.isPlaying,
        audioUnlocked: audioUnlockedRef.current,
        attemptsSoFar: audioResumeAttemptsRef.current,
      });
      if (retryDelay !== null && current.currentTrack) {
        audioResumeAttemptsRef.current += 1;
        clearAudioResumeTimer();
        audioResumeTimerRef.current = window.setTimeout(() => {
          audioResumeTimerRef.current = null;
          if (
            activeEngineRef.current !== 'audio' ||
            manualLocalPauseRef.current ||
            !playbackRef.current.isPlaying ||
            !audioUnlockedRef.current ||
            !audioEl.paused ||
            audioEl.ended
          ) {
            return;
          }
          void audioEl.play().catch(() => {
            // ignore
          });
        }, retryDelay);
      }
    };

    const handleWaiting = () => {
      if (activeEngineRef.current === 'audio' && playbackRef.current.isPlaying && audioUnlockedRef.current) {
        updateBuffering(true);
      }
    };

    const handleEnded = () => {
      if (activeEngineRef.current !== 'audio') return;
      const currentTrackNow = playbackRef.current.currentTrack;
      // Ignore ended events from primed silent WAV
      if (!currentTrackNow || !loadedAudioTrackIdRef.current) return;
      if (playbackRef.current.isPlaying) {
        callbacksRef.current.onTrackEnded(currentTrackNow.id);
      }
    };

    const handleError = () => {
      if (activeEngineRef.current !== 'audio') return;
      const currentTrackNow = playbackRef.current.currentTrack;
      if (!currentTrackNow) return;
      // Ignore empty src errors during teardown
      if (!audioEl.getAttribute('src')?.includes('/api/music/stream/')) return;
      clearAudioResumeTimer();

      const retryState = audioStreamRetryRef.current;
      if (retryState.trackId !== currentTrackNow.id) {
        retryState.trackId = currentTrackNow.id;
        retryState.count = 0;
      }
      if (retryState.count < 1) {
        retryState.count += 1;
        if (retryState.timer !== null) {
          window.clearTimeout(retryState.timer);
        }
        retryState.timer = window.setTimeout(() => {
          retryState.timer = null;
          const latest = playbackRef.current;
          if (
            activeEngineRef.current !== 'audio' ||
            latest.currentTrack?.id !== currentTrackNow.id
          ) {
            return;
          }
          loadedAudioTrackIdRef.current = currentTrackNow.id;
          loadedAudioVideoIdRef.current = currentTrackNow.youtubeId;
          pendingAudioSeekRef.current = computeServerExpectedSec();
          audioEl.src = buildAudioStreamUrl(currentTrackNow);
          audioEl.load();
          if (latest.isPlaying && audioUnlockedRef.current) {
            void audioEl.play().catch(() => {});
          }
        }, 700);
        return;
      }

      updateBuffering(false, true);
      loadedAudioTrackIdRef.current = null;
      loadedAudioVideoIdRef.current = null;
      setFailedStreamVideoId(currentTrackNow.youtubeId);
    };

    audioEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    audioEl.addEventListener('canplay', handleCanPlay);
    audioEl.addEventListener('canplaythrough', handleCanPlayThrough);
    audioEl.addEventListener('playing', handlePlaying);
    audioEl.addEventListener('timeupdate', handleTimeUpdate);
    audioEl.addEventListener('pause', handlePause);
    audioEl.addEventListener('waiting', handleWaiting);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('error', handleError);

    return () => {
      clearAudioResumeTimer();
      if (audioStreamRetryRef.current.timer !== null) {
        window.clearTimeout(audioStreamRetryRef.current.timer);
        audioStreamRetryRef.current.timer = null;
      }
      audioEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audioEl.removeEventListener('canplay', handleCanPlay);
      audioEl.removeEventListener('canplaythrough', handleCanPlayThrough);
      audioEl.removeEventListener('playing', handlePlaying);
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
      audioEl.removeEventListener('pause', handlePause);
      audioEl.removeEventListener('waiting', handleWaiting);
      audioEl.removeEventListener('ended', handleEnded);
      audioEl.removeEventListener('error', handleError);
    };
  }, []);

  // Wire native HTML5 <video> events for direct MP4/WebM/audio URLs
  useEffect(() => {
    const videoEl = directVideoRef.current;
    if (!videoEl) return;

    const videoWithPitch = videoEl as HTMLVideoElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in videoWithPitch) videoWithPitch.preservesPitch = true;
    if ('webkitPreservesPitch' in videoWithPitch) videoWithPitch.webkitPreservesPitch = true;

    const clearDirectResumeTimer = () => {
      if (directResumeTimerRef.current !== null) {
        window.clearTimeout(directResumeTimerRef.current);
        directResumeTimerRef.current = null;
      }
    };

    const applyPendingSeekAndPlay = () => {
      if (activeEngineRef.current !== 'direct') return;
      const current = playbackRef.current;
      if (!current.currentTrack) return;

      const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
      if (dur > 0 && current.currentTrack.durationSec === 0) {
        callbacksRef.current.onDurationDiscovered(current.currentTrack.id, Math.round(dur));
      }

      videoEl.playbackRate = sanitizePlaybackRate(current.playbackRate ?? 1);

      // Only apply an explicit pending initial/server seek once; never re-seek on every canplay
      if (pendingDirectSeekRef.current !== null && videoEl.readyState >= 1) {
        const targetSec = pendingDirectSeekRef.current;
        pendingDirectSeekRef.current = null;
        if (Number.isFinite(targetSec) && targetSec >= 0) {
          const compat = getActiveCompatForTrack(current.currentTrack.id);
          const localTarget =
            compat && !compat.isStatic ? Math.max(0, targetSec - compat.offsetSec) : targetSec;
          const clamped = dur > 0 ? Math.min(Math.max(0, dur - 0.25), localTarget) : localTarget;
          // On freshly opened live fMP4 streams starting within 1.5s of the requested bucket, skip seeking at 0
          const skipTinyLiveSeek = Boolean(compat && !compat.isStatic && clamped < 1.5);
          if (!skipTinyLiveSeek && Math.abs(videoEl.currentTime - clamped) > 0.75) {
            try {
              lastDirectAutoSeekAtRef.current = Date.now();
              videoEl.currentTime = clamped;
            } catch {
              // ignore seek error while not seekable yet
            }
          }
        }
      }

      if (current.isPlaying && audioUnlockedRef.current && videoEl.paused) {
        void videoEl.play().catch(() => {
          // Will retry on next sync tick or user gesture
        });
      }
    };

    const maybeAutoSwitchToH264Compat = (): boolean => {
      if (activeEngineRef.current !== 'direct') return false;
      const current = playbackRef.current;
      const track = current.currentTrack;
      if (!track) return false;
      const dur =
        Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : track.durationSec || 0;
      const shouldSwitch = shouldAutoSwitchToH264Compat({
        isVideoTrack: track.mediaKind !== 'audio',
        isUploadedMedia: isUploadedMediaId(track.youtubeId),
        alreadyUsingCompat: h264CompatRef.current?.trackId === track.id,
        readyState: videoEl.readyState,
        durationSec: dur,
        videoWidth: videoEl.videoWidth,
        videoHeight: videoEl.videoHeight,
      });
      if (shouldSwitch) {
        void activateH264CompatRef.current(computeServerExpectedSec(dur), 'auto');
        return true;
      }
      return false;
    };

    const handleLoadedMetadata = () => {
      setDirectMediaError(null);
      const current = playbackRef.current;
      if (current.currentTrack) {
        const activeLabel =
          formatVideoHeightAsQuality(videoEl.videoHeight) ||
          detectDirectUrlResolution(
            loadedDirectUrlRef.current || current.currentTrack.sourceUrl || ''
          );
        const pref = qualityRef.current;
        const hadFallback =
          directQualityFallbackRef.current?.trackId === current.currentTrack.id &&
          directQualityFallbackRef.current.failedQuality === pref;
        const variantDiffers =
          pref !== 'auto' &&
          Boolean(current.currentTrack.sourceUrl) &&
          buildDirectQualityVariantUrl(current.currentTrack.sourceUrl || '', pref) !==
            current.currentTrack.sourceUrl;
        let fallbackNote: string | null = null;
        if (hadFallback) {
          fallbackNote = `${pref} unavailable for this link — playing ${activeLabel || 'original'}`;
        } else if (
          pref !== 'auto' &&
          !variantDiffers &&
          activeLabel &&
          activeLabel.toLowerCase() !== pref.toLowerCase()
        ) {
          fallbackNote = `This direct link provides a single stream (${activeLabel})`;
        }
        callbacksRef.current.onQualityStatusChange?.({
          activeLabel,
          fallbackNote,
        });

        // If browser decoded audio metadata for an uploaded video but reported 0x0 video dimensions
        // (classic 10-bit HEVC/x265 blank black screen), schedule a short check and auto-switch to H.264.
        if (
          videoEl.videoWidth === 0 &&
          current.currentTrack.mediaKind !== 'audio' &&
          isUploadedMediaId(current.currentTrack.youtubeId) &&
          h264CompatRef.current?.trackId !== current.currentTrack.id
        ) {
          if (blackVideoCheckTimerRef.current !== null) {
            window.clearTimeout(blackVideoCheckTimerRef.current);
          }
          const trackIdAtCheck = current.currentTrack.id;
          blackVideoCheckTimerRef.current = window.setTimeout(() => {
            blackVideoCheckTimerRef.current = null;
            if (playbackRef.current.currentTrack?.id === trackIdAtCheck) {
              maybeAutoSwitchToH264Compat();
            }
          }, 600);
        }
      }
      applyPendingSeekAndPlay();
    };

    const handleLoadedData = () => {
      if (activeEngineRef.current === 'direct') {
        if (maybeAutoSwitchToH264Compat()) return;
      }
    };

    const handleCanPlay = () => {
      if (activeEngineRef.current === 'direct') {
        if (maybeAutoSwitchToH264Compat()) return;
        updateBuffering(false, true);
        setDirectMediaError(null);
        applyPendingSeekAndPlay();
      }
    };

    const handleCanPlayThrough = () => {
      if (activeEngineRef.current === 'direct') {
        updateBuffering(false, true);
      }
    };

    const handlePlaying = () => {
      if (activeEngineRef.current === 'direct') {
        if (maybeAutoSwitchToH264Compat()) return;
        clearDirectResumeTimer();
        directResumeAttemptsRef.current = 0;
        updateBuffering(false, true);
        setDirectMediaError(null);
      }
    };

    const handleTimeUpdate = () => {
      if (activeEngineRef.current === 'direct' && !videoEl.paused && videoEl.readyState >= 3) {
        updateBuffering(false, true);
      }
    };

    const handlePause = () => {
      if (activeEngineRef.current !== 'direct') return;
      if (manualLocalPauseRef.current) return;
      if (videoEl.ended) return;
      const current = playbackRef.current;
      const retryDelay = getBackgroundResumeRetryDelayMs({
        isPlaying: current.isPlaying,
        audioUnlocked: audioUnlockedRef.current,
        attemptsSoFar: directResumeAttemptsRef.current,
      });
      if (retryDelay !== null && current.currentTrack) {
        directResumeAttemptsRef.current += 1;
        clearDirectResumeTimer();
        directResumeTimerRef.current = window.setTimeout(() => {
          directResumeTimerRef.current = null;
          if (
            activeEngineRef.current !== 'direct' ||
            manualLocalPauseRef.current ||
            !playbackRef.current.isPlaying ||
            !audioUnlockedRef.current ||
            !videoEl.paused ||
            videoEl.ended
          ) {
            return;
          }
          void videoEl.play().catch(() => {
            // ignore
          });
        }, retryDelay);
      }
    };

    const maybeReleaseRebufferCushion = () => {
      if (!rebufferCushionActiveRef.current) return;
      const current = playbackRef.current;
      if (!current.isPlaying || !audioUnlockedRef.current || manualLocalPauseRef.current) {
        rebufferCushionActiveRef.current = false;
        return;
      }
      const baseRate = sanitizePlaybackRate(current.playbackRate ?? 1);
      const ahead = readMediaBufferedAheadSec(videoEl);
      const threshold = computeRebufferResumeThresholdSec(baseRate);
      const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
      const nearEnd = dur > 0 && videoEl.currentTime >= Math.max(0, dur - 3);
      const waitedLongEnough = Date.now() - rebufferCushionStartedAtRef.current >= 7_000;

      if (ahead >= threshold || videoEl.readyState >= 4 || nearEnd || waitedLongEnough) {
        rebufferCushionActiveRef.current = false;
        updateBuffering(false, true);
        if (videoEl.paused) {
          void videoEl.play().catch(() => {
            // ignore
          });
        }
      }
    };

    const handleProgress = () => {
      if (activeEngineRef.current === 'direct') {
        maybeReleaseRebufferCushion();
      }
    };

    const handleWaiting = () => {
      if (
        activeEngineRef.current === 'direct' &&
        playbackRef.current.isPlaying &&
        audioUnlockedRef.current
      ) {
        updateBuffering(true);
        // At 1.2x+ on network streams — OR on live on-the-fly H.264 streams — hold briefly on a stall
        // to accumulate a 2.5s-3s forward cushion instead of micro-stuttering every 0.3s.
        const baseRate = sanitizePlaybackRate(playbackRef.current.playbackRate ?? 1);
        const isLocalBlob = loadedDirectUrlRef.current?.startsWith('blob:') ?? false;
        const activeTrackId = playbackRef.current.currentTrack?.id;
        const isLiveH264Compat = Boolean(
          activeTrackId &&
            h264CompatRef.current?.trackId === activeTrackId &&
            !h264CompatRef.current.isStatic
        );
        if (!isLocalBlob && (baseRate >= 1.2 || isLiveH264Compat) && !rebufferCushionActiveRef.current) {
          rebufferCushionActiveRef.current = true;
          rebufferCushionStartedAtRef.current = Date.now();
          if (!videoEl.paused) {
            videoEl.pause();
          }
          window.setTimeout(() => {
            maybeReleaseRebufferCushion();
          }, 7_100);
        }
      }
    };

    const handleEnded = () => {
      if (activeEngineRef.current !== 'direct') return;
      rebufferCushionActiveRef.current = false;
      const currentTrackNow = playbackRef.current.currentTrack;
      if (!currentTrackNow || !loadedDirectTrackIdRef.current) return;
      const compat = getActiveCompatForTrack(currentTrackNow.id);
      if (compat && !compat.isStatic) {
        const effective = getDirectEffectiveTimeSec(videoEl, currentTrackNow.id);
        const knownDur = currentTrackNow.durationSec || 0;
        if (knownDur > 0 && effective < knownDur - 8) {
          // Live H.264 stream closed before movie end — resume cleanly instead of skipping track
          void activateH264CompatRef.current(effective, compat.reason);
          return;
        }
      }
      if (playbackRef.current.isPlaying) {
        callbacksRef.current.onTrackEnded(currentTrackNow.id);
      }
    };

    const handleError = () => {
      if (activeEngineRef.current !== 'direct') return;
      if (!videoEl.getAttribute('src')) return;
      rebufferCushionActiveRef.current = false;
      const current = playbackRef.current;
      const track = current.currentTrack;
      if (track && h264CompatRef.current?.trackId === track.id) {
        clearDirectResumeTimer();
        updateBuffering(false, true);
        setDirectMediaError(
          'H.264 compatibility video stream interrupted. Click Fix black video again or reload the page.'
        );
        h264CompatRef.current = null;
        setH264CompatState(null);
        return;
      }
      // If a local blob URL or user-requested quality variant URL failed, seamlessly fall back to proxied original URL
      if (
        track?.sourceUrl &&
        loadedDirectUrlRef.current &&
        loadedDirectUrlRef.current !== track.sourceUrl
      ) {
        const wasLocalBlob = loadedDirectUrlRef.current.startsWith('blob:');
        const proxiedBaseUrl = isAllowedExternalProxyUrl(track.sourceUrl)
          ? buildExternalProxyStreamUrl(track.sourceUrl)
          : track.sourceUrl;
        const nextFallbackUrl =
          loadedDirectUrlRef.current !== proxiedBaseUrl ? proxiedBaseUrl : track.sourceUrl;

        if (wasLocalBlob) {
          clearLocalUploadedMedia(track.youtubeId);
          if (isLocalFileMediaId(track.youtubeId)) {
            loadedDirectUrlRef.current = null;
            videoEl.pause();
            videoEl.removeAttribute('src');
            videoEl.load();
            updateBuffering(false, true);
            setDirectMediaError(
              'This browser could not decode the selected file. Try an MP4 (H.264/AAC) or WebM copy.'
            );
            return;
          }
        } else if (loadedDirectUrlRef.current !== proxiedBaseUrl) {
          const failedQuality = qualityRef.current;
          directQualityFallbackRef.current = {
            trackId: track.id,
            failedQuality,
          };
          const origLabel = detectDirectUrlResolution(track.sourceUrl);
          callbacksRef.current.onQualityStatusChange?.({
            activeLabel: origLabel,
            fallbackNote: `${failedQuality} unavailable for this link — playing ${origLabel || 'original'}`,
          });
        }
        const expected = computeServerExpectedSec();
        loadedDirectUrlRef.current = nextFallbackUrl;
        pendingDirectSeekRef.current = expected;
        lastDirectAutoSeekAtRef.current = Date.now();
        videoEl.playbackRate = sanitizePlaybackRate(current.playbackRate ?? 1);
        videoEl.src = nextFallbackUrl;
        videoEl.load();
        if (current.isPlaying && audioUnlockedRef.current) {
          void videoEl.play().catch(() => {
            // handled on canplay
          });
        }
        return;
      }

      clearDirectResumeTimer();
      updateBuffering(false, true);
      setDirectMediaError(
        'Unable to load this video link. The host may be offline, expired, or blocking playback.'
      );
    };

    videoEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    videoEl.addEventListener('loadeddata', handleLoadedData);
    videoEl.addEventListener('canplay', handleCanPlay);
    videoEl.addEventListener('canplaythrough', handleCanPlayThrough);
    videoEl.addEventListener('playing', handlePlaying);
    videoEl.addEventListener('timeupdate', handleTimeUpdate);
    videoEl.addEventListener('progress', handleProgress);
    videoEl.addEventListener('pause', handlePause);
    videoEl.addEventListener('waiting', handleWaiting);
    videoEl.addEventListener('ended', handleEnded);
    videoEl.addEventListener('error', handleError);

    return () => {
      videoEl.removeEventListener('progress', handleProgress);
      clearDirectResumeTimer();
      videoEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      videoEl.removeEventListener('loadeddata', handleLoadedData);
      videoEl.removeEventListener('canplay', handleCanPlay);
      videoEl.removeEventListener('canplaythrough', handleCanPlayThrough);
      videoEl.removeEventListener('playing', handlePlaying);
      videoEl.removeEventListener('timeupdate', handleTimeUpdate);
      videoEl.removeEventListener('pause', handlePause);
      videoEl.removeEventListener('waiting', handleWaiting);
      videoEl.removeEventListener('ended', handleEnded);
      videoEl.removeEventListener('error', handleError);
    };
  }, []);

  // Apply local volume & mute independently across all engines
  useEffect(() => {
    const normalizedVol = Math.min(1, Math.max(0, volume / 100));
    const audioEl = nativeAudioRef.current;
    if (audioEl) {
      audioEl.volume = normalizedVol;
      audioEl.muted = muted;
    }

    const videoEl = directVideoRef.current;
    if (videoEl) {
      videoEl.volume = normalizedVol;
      videoEl.muted = muted;
    }

    const player = playerRef.current;
    if (playerReady && player) {
      try {
        player.setVolume(volume);
        if (muted || activeEngine !== 'youtube') {
          player.mute();
        } else {
          player.unMute();
        }
      } catch {
        // ignore if player is transitioning
      }
    }
  }, [playerReady, volume, muted, activeEngine]);

  // Apply local quality updates cleanly on YouTube IFrame and Audio engine status
  useEffect(() => {
    if (!currentTrack) {
      callbacksRef.current.onQualityStatusChange?.({ activeLabel: null, fallbackNote: null });
      return;
    }

    if (activeEngine === 'audio') {
      callbacksRef.current.onQualityStatusChange?.({
        activeLabel: 'Audio',
        fallbackNote:
          quality === 'auto'
            ? null
            : 'Audio mode streams optimal audio quality automatically. Switch to Video mode to adjust resolution.',
      });
      return;
    }

    if (activeEngine === 'youtube' && playerReady && playerRef.current) {
      try {
        playerRef.current.setPlaybackQuality?.(mapQualityToYouTubeLevel(quality));
        const activeLabel = formatYouTubeQualityLabel(playerRef.current.getPlaybackQuality?.());
        callbacksRef.current.onQualityStatusChange?.({
          activeLabel,
          fallbackNote: null,
        });
      } catch {
        // ignore
      }
    }
  }, [activeEngine, playerReady, quality, currentTrack?.id]);

  // Synchronize active playback engine (and guarantee inactive engines are paused so audio never doubles)
  useEffect(() => {
    const audioEl = nativeAudioRef.current;
    const videoEl = directVideoRef.current;
    const ytPlayer = playerRef.current;
    const currentPlayback = playbackRef.current;
    const track = currentPlayback.currentTrack;

    if (!track) {
      loadedYtTrackIdRef.current = null;
      loadedYtVideoIdRef.current = null;
      loadedAudioTrackIdRef.current = null;
      loadedAudioVideoIdRef.current = null;
      loadedDirectTrackIdRef.current = null;
      loadedDirectUrlRef.current = null;
      directQualityFallbackRef.current = null;
      lastAppliedServerTsRef.current = 0;
      updateBuffering(false, true);
      if (audioEl) {
        audioEl.pause();
        audioEl.removeAttribute('src');
        audioEl.load();
      }
      if (videoEl) {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
      }
      if (playerReady && ytPlayer) {
        try {
          ytPlayer.pauseVideo();
        } catch {
          // ignore
        }
      }
      return;
    }

    const serverStateChanged = lastAppliedServerTsRef.current !== currentPlayback.serverTimestamp;
    lastAppliedServerTsRef.current = currentPlayback.serverTimestamp;

    const baseRate = sanitizePlaybackRate(currentPlayback.playbackRate ?? 1);
    const expectedSec = computeExpectedPositionSec({
      isPlaying: currentPlayback.isPlaying,
      positionAtTimestamp: currentPlayback.positionAtTimestamp,
      serverTimestamp: currentPlayback.serverTimestamp,
      estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
      durationSec: track.durationSec,
      playbackRate: baseRate,
    });

    if (activeEngine === 'direct') {
      // Ensure YouTube IFrame & native audio stay paused while direct HTML5 <video> owns playback
      if (playerReady && ytPlayer) {
        try {
          ytPlayer.pauseVideo();
          ytPlayer.mute();
        } catch {
          // ignore
        }
      }
      if (audioEl && !audioEl.paused) {
        audioEl.pause();
      }

      if (!videoEl) return;
      if (!isSafeDirectMediaUrl(track.sourceUrl)) {
        setDirectMediaError('This media link is not allowed.');
        return;
      }

      const resolvedDirectUrl = resolveDirectMediaUrl(track, quality);
      // Local Movie Sync track: wait cleanly until this listener selects their own downloaded copy
      if (isLocalFileMediaId(track.youtubeId) && !resolvedDirectUrl) {
        if (loadedDirectUrlRef.current) {
          loadedDirectTrackIdRef.current = null;
          loadedDirectUrlRef.current = null;
          videoEl.pause();
          videoEl.removeAttribute('src');
          videoEl.load();
        }
        updateBuffering(false, true);
        return;
      }

      const isTrustedLocalBlob =
        Boolean(resolvedDirectUrl) &&
        resolvedDirectUrl === getLocalUploadedMediaUrl(track.youtubeId);
      if (!isTrustedLocalBlob && !isSafeDirectMediaUrl(resolvedDirectUrl)) {
        setDirectMediaError('This media link is not allowed.');
        return;
      }

      const directTrackChanged =
        loadedDirectTrackIdRef.current !== track.id ||
        loadedDirectUrlRef.current !== resolvedDirectUrl;

      if (currentPlayback.isPlaying && manualLocalPauseRef.current) {
        return;
      }
      if (!currentPlayback.isPlaying) {
        manualLocalPauseRef.current = false;
      }

      if (directTrackChanged) {
        if (loadedDirectTrackIdRef.current !== track.id) {
          directQualityFallbackRef.current = null;
        }
        manualLocalPauseRef.current = false;
        loadedDirectTrackIdRef.current = track.id;
        loadedDirectUrlRef.current = resolvedDirectUrl;
        pendingDirectSeekRef.current = expectedSec;
        lastDirectAutoSeekAtRef.current = Date.now();
        videoEl.playbackRate = baseRate;
        videoEl.volume = Math.min(1, Math.max(0, volumeRef.current / 100));
        videoEl.muted = mutedRef.current;
        videoEl.src = resolvedDirectUrl;
        videoEl.load();
        if (currentPlayback.isPlaying && audioUnlocked) {
          updateBuffering(true);
          void videoEl.play().catch(() => {
            // Will resume on canplay
          });
        }
        return;
      }

      // If quality changed on a single-stream URL (same URL), refresh the note immediately
      if (videoEl.readyState >= 1) {
        const activeLabel =
          formatVideoHeightAsQuality(videoEl.videoHeight) ||
          detectDirectUrlResolution(resolvedDirectUrl);
        const hadFallback =
          directQualityFallbackRef.current?.trackId === track.id &&
          directQualityFallbackRef.current.failedQuality === quality;
        const variantDiffers =
          quality !== 'auto' &&
          buildDirectQualityVariantUrl(track.sourceUrl || '', quality) !== track.sourceUrl;
        let fallbackNote: string | null = null;
        if (hadFallback) {
          fallbackNote = `${quality} unavailable for this link — playing ${activeLabel || 'original'}`;
        } else if (
          quality !== 'auto' &&
          !variantDiffers &&
          activeLabel &&
          activeLabel.toLowerCase() !== quality.toLowerCase()
        ) {
          fallbackNote = `This direct link provides a single stream (${activeLabel})`;
        }
        callbacksRef.current.onQualityStatusChange?.({
          activeLabel,
          fallbackNote,
        });
      }

      if (!audioUnlocked) {
        if (!videoEl.paused) videoEl.pause();
        return;
      }

      const actual = getDirectEffectiveTimeSec(videoEl, track.id);
      const nowMs = Date.now();
      const decision = serverStateChanged
        ? evaluateDriftCorrection(actual, expectedSec, currentPlayback.isPlaying, baseRate)
        : decideSmoothSyncAction({
            actualPositionSec: actual,
            expectedPositionSec: expectedSec,
            isPlaying: currentPlayback.isPlaying,
            basePlaybackRate: baseRate,
            readyState: videoEl.readyState,
            isSeeking: videoEl.seeking,
            bufferedAheadSec: readMediaBufferedAheadSec(videoEl),
            nowMs,
            lastAutoSeekAtMs: lastDirectAutoSeekAtRef.current,
          });

      if (currentPlayback.isPlaying) {
        if (decision.action === 'seek') {
          videoEl.playbackRate = baseRate;
          if (videoEl.readyState >= 1) {
            lastDirectAutoSeekAtRef.current = nowMs;
            seekDirectVideoToAbsolute(videoEl, track.id, decision.targetPositionSec);
          } else {
            pendingDirectSeekRef.current = decision.targetPositionSec;
          }
        } else {
          videoEl.playbackRate = decision.playbackRate;
        }
        if (videoEl.paused) {
          void videoEl.play().catch(() => {
            // ignore
          });
        }
      } else {
        videoEl.playbackRate = baseRate;
        if (Math.abs(expectedSec - actual) > 0.35 && videoEl.readyState >= 1 && !videoEl.seeking) {
          seekDirectVideoToAbsolute(videoEl, track.id, expectedSec);
        }
        if (!videoEl.paused) {
          videoEl.pause();
        }
        updateBuffering(false, true);
      }
      return;
    }

    // Active engine is NOT 'direct': stop and clear direct <video> if previously active
    if (videoEl && loadedDirectTrackIdRef.current) {
      loadedDirectTrackIdRef.current = null;
      loadedDirectUrlRef.current = null;
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }

    if (activeEngine === 'audio') {
      // Ensure YouTube IFrame stays paused & muted while native <audio> owns playback
      if (playerReady && ytPlayer) {
        try {
          ytPlayer.pauseVideo();
          ytPlayer.mute();
        } catch {
          // ignore
        }
      }

      if (!audioEl) return;

      const streamUrl = buildAudioStreamUrl(track);
      const audioTrackChanged =
        loadedAudioTrackIdRef.current !== track.id ||
        loadedAudioVideoIdRef.current !== track.youtubeId ||
        !audioEl.getAttribute('src')?.includes(track.youtubeId);

      if (!audioUnlocked) {
        // Cue src lazily only once unlocked or if already loaded; pause while waiting for unlock
        if (!audioEl.paused) audioEl.pause();
        return;
      }

      if (currentPlayback.isPlaying && manualLocalPauseRef.current) {
        return;
      }
      if (!currentPlayback.isPlaying) {
        manualLocalPauseRef.current = false;
      }

      if (audioTrackChanged) {
        manualLocalPauseRef.current = false;
        loadedAudioTrackIdRef.current = track.id;
        loadedAudioVideoIdRef.current = track.youtubeId;
        pendingAudioSeekRef.current = expectedSec;
        lastAudioAutoSeekAtRef.current = Date.now();
        audioEl.playbackRate = baseRate;
        audioEl.src = streamUrl;
        audioEl.load();
        if (currentPlayback.isPlaying) {
          updateBuffering(true);
          void audioEl.play().catch(() => {
            // Will resume on canplay
          });
        }
        return;
      }

      const actual = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      const nowMs = Date.now();
      const decision = serverStateChanged
        ? evaluateDriftCorrection(actual, expectedSec, currentPlayback.isPlaying, baseRate)
        : decideSmoothSyncAction({
            actualPositionSec: actual,
            expectedPositionSec: expectedSec,
            isPlaying: currentPlayback.isPlaying,
            basePlaybackRate: baseRate,
            readyState: audioEl.readyState,
            isSeeking: audioEl.seeking,
            bufferedAheadSec: readMediaBufferedAheadSec(audioEl),
            nowMs,
            lastAutoSeekAtMs: lastAudioAutoSeekAtRef.current,
          });

      if (currentPlayback.isPlaying) {
        if (decision.action === 'seek') {
          audioEl.playbackRate = baseRate;
          if (audioEl.readyState >= 1) {
            try {
              lastAudioAutoSeekAtRef.current = nowMs;
              audioEl.currentTime = decision.targetPositionSec;
            } catch {
              pendingAudioSeekRef.current = decision.targetPositionSec;
            }
          } else {
            pendingAudioSeekRef.current = decision.targetPositionSec;
          }
        } else {
          audioEl.playbackRate = decision.playbackRate;
        }
        if (audioEl.paused) {
          void audioEl.play().catch(() => {
            // ignore
          });
        }
      } else {
        audioEl.playbackRate = baseRate;
        if (Math.abs(expectedSec - actual) > 0.35 && audioEl.readyState >= 1 && !audioEl.seeking) {
          try {
            audioEl.currentTime = expectedSec;
          } catch {
            // ignore
          }
        }
        if (!audioEl.paused) {
          audioEl.pause();
        }
        updateBuffering(false, true);
      }
      return;
    }

    // Active engine is 'youtube' (visible Video mode OR fallback when native stream is unavailable)
    if (audioEl && !audioEl.paused) {
      audioEl.pause();
    }

    if (!playerReady || !ytPlayer) return;

    const ytTrackChanged =
      loadedYtTrackIdRef.current !== track.id || loadedYtVideoIdRef.current !== track.youtubeId;
    const ytBaseRate = Math.min(2, baseRate);

    try {
      if (!mutedRef.current) ytPlayer.unMute();
      ytPlayer.setVolume(volumeRef.current);
      ytPlayer.setPlaybackQuality?.(mapQualityToYouTubeLevel(quality));

      if (ytTrackChanged) {
        loadedYtTrackIdRef.current = track.id;
        loadedYtVideoIdRef.current = track.youtubeId;
        lastYtAutoSeekAtRef.current = Date.now();
        ytPlayer.setPlaybackRate(ytBaseRate);
        if (currentPlayback.isPlaying && audioUnlocked) {
          ytPlayer.loadVideoById({ videoId: track.youtubeId, startSeconds: expectedSec });
        } else {
          ytPlayer.cueVideoById({ videoId: track.youtubeId, startSeconds: expectedSec });
        }
        return;
      }

      if (!audioUnlocked) {
        ytPlayer.pauseVideo();
        return;
      }

      const actual = ytPlayer.getCurrentTime();
      const ytState = ytPlayer.getPlayerState();
      const YTState = window.YT?.PlayerState;
      const nowMs = Date.now();
      const decision = serverStateChanged
        ? evaluateDriftCorrection(actual, expectedSec, currentPlayback.isPlaying, ytBaseRate)
        : decideSmoothSyncAction({
            actualPositionSec: actual,
            expectedPositionSec: expectedSec,
            isPlaying: currentPlayback.isPlaying,
            basePlaybackRate: ytBaseRate,
            readyState: YTState && ytState === YTState.BUFFERING ? 1 : 4,
            isSeeking: false,
            bufferedAheadSec: YTState && ytState === YTState.BUFFERING ? 0 : 6,
            nowMs,
            lastAutoSeekAtMs: lastYtAutoSeekAtRef.current,
          });

      if (currentPlayback.isPlaying) {
        if (decision.action === 'seek') {
          lastYtAutoSeekAtRef.current = nowMs;
          ytPlayer.setPlaybackRate(ytBaseRate);
          ytPlayer.seekTo(decision.targetPositionSec, true);
        } else {
          ytPlayer.setPlaybackRate(Math.min(2, decision.playbackRate));
        }
        if (ytState !== window.YT?.PlayerState.PLAYING) {
          ytPlayer.playVideo();
        }
      } else {
        ytPlayer.setPlaybackRate(ytBaseRate);
        if (Math.abs(expectedSec - actual) > 0.35) {
          ytPlayer.seekTo(expectedSec, true);
        }
        ytPlayer.pauseVideo();
      }
    } catch {
      // Player might still be initializing
    }
  }, [
    playerReady,
    playback.currentTrack?.id,
    playback.currentTrack?.youtubeId,
    playback.currentTrack?.sourceUrl,
    playback.currentTrack?.durationSec,
    playback.isPlaying,
    playback.positionAtTimestamp,
    playback.serverTimestamp,
    playback.playbackRate,
    audioUnlocked,
    activeEngine,
    quality,
    localMediaRev,
  ]);

  // Buffer-aware periodic drift correction every 3.5 seconds + immediate resync on foreground/online return
  useEffect(() => {
    if (!audioUnlocked) return;

    const runDriftCheck = () => {
      const current = playbackRef.current;
      if (!current.currentTrack || !audioUnlockedRef.current) return;
      const baseRate = sanitizePlaybackRate(current.playbackRate ?? 1);
      const nowMs = Date.now();

      if (activeEngineRef.current === 'direct') {
        const videoEl = directVideoRef.current;
        if (!videoEl || videoEl.readyState < 1) return;

        // Never disturb an element that is currently seeking or actively buffering
        if (current.isPlaying && (videoEl.seeking || videoEl.readyState < 3)) {
          return;
        }

        const dur =
          current.currentTrack.durationSec ||
          (Number.isFinite(videoEl.duration) ? videoEl.duration : 0);
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
          playbackRate: baseRate,
        });
        const actual = getDirectEffectiveTimeSec(videoEl, current.currentTrack.id);
        const decision = decideSmoothSyncAction({
          actualPositionSec: actual,
          expectedPositionSec: expected,
          isPlaying: current.isPlaying,
          basePlaybackRate: baseRate,
          readyState: videoEl.readyState,
          isSeeking: videoEl.seeking,
          bufferedAheadSec: readMediaBufferedAheadSec(videoEl),
          nowMs,
          lastAutoSeekAtMs: lastDirectAutoSeekAtRef.current,
        });

        if (!current.isPlaying) {
          if (!videoEl.paused) videoEl.pause();
          if (decision.action === 'seek') {
            seekDirectVideoToAbsolute(videoEl, current.currentTrack.id, decision.targetPositionSec);
          }
          return;
        }

        if (decision.action === 'seek') {
          lastDirectAutoSeekAtRef.current = nowMs;
          if (videoEl.playbackRate !== baseRate) videoEl.playbackRate = baseRate;
          seekDirectVideoToAbsolute(videoEl, current.currentTrack.id, decision.targetPositionSec);
        } else if (decision.action === 'gentle') {
          if (videoEl.playbackRate !== decision.playbackRate) {
            videoEl.playbackRate = decision.playbackRate;
          }
        } else if (videoEl.playbackRate !== baseRate) {
          videoEl.playbackRate = baseRate;
        }

        if (videoEl.paused && !videoEl.ended && videoEl.readyState >= 3) {
          void videoEl.play().catch(() => {
            // ignore
          });
        }
        return;
      }

      if (activeEngineRef.current === 'audio') {
        const audioEl = nativeAudioRef.current;
        if (!audioEl || audioEl.readyState < 1) return;

        // Never disturb an audio stream that is currently seeking or actively buffering
        if (current.isPlaying && (audioEl.seeking || audioEl.readyState < 3)) {
          return;
        }

        const dur =
          current.currentTrack.durationSec ||
          (Number.isFinite(audioEl.duration) ? audioEl.duration : 0);
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
          playbackRate: baseRate,
        });
        const actual = audioEl.currentTime;
        const decision = decideSmoothSyncAction({
          actualPositionSec: actual,
          expectedPositionSec: expected,
          isPlaying: current.isPlaying,
          basePlaybackRate: baseRate,
          readyState: audioEl.readyState,
          isSeeking: audioEl.seeking,
          bufferedAheadSec: readMediaBufferedAheadSec(audioEl),
          nowMs,
          lastAutoSeekAtMs: lastAudioAutoSeekAtRef.current,
        });

        if (!current.isPlaying) {
          if (!audioEl.paused) audioEl.pause();
          if (decision.action === 'seek') {
            try {
              audioEl.currentTime = decision.targetPositionSec;
            } catch {
              // ignore
            }
          }
          return;
        }

        if (decision.action === 'seek') {
          lastAudioAutoSeekAtRef.current = nowMs;
          if (audioEl.playbackRate !== baseRate) audioEl.playbackRate = baseRate;
          try {
            audioEl.currentTime = decision.targetPositionSec;
          } catch {
            // ignore
          }
        } else if (decision.action === 'gentle') {
          if (audioEl.playbackRate !== decision.playbackRate) {
            audioEl.playbackRate = decision.playbackRate;
          }
        } else if (audioEl.playbackRate !== baseRate) {
          audioEl.playbackRate = baseRate;
        }

        if (audioEl.paused && !audioEl.ended && audioEl.readyState >= 3) {
          void audioEl.play().catch(() => {
            // ignore
          });
        }
        return;
      }

      // YouTube engine drift check
      const player = playerRef.current;
      if (!player) return;

      try {
        const state = player.getPlayerState();
        const YTState = window.YT?.PlayerState;
        if (YTState && state === YTState.BUFFERING) return;

        const ytBaseRate = Math.min(2, baseRate);
        const dur = current.currentTrack.durationSec || player.getDuration();
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
          playbackRate: baseRate,
        });

        const actual = player.getCurrentTime();
        const decision = decideSmoothSyncAction({
          actualPositionSec: actual,
          expectedPositionSec: expected,
          isPlaying: current.isPlaying,
          basePlaybackRate: ytBaseRate,
          readyState: YTState && state === YTState.PLAYING ? 4 : 2,
          isSeeking: false,
          bufferedAheadSec: 6,
          nowMs,
          lastAutoSeekAtMs: lastYtAutoSeekAtRef.current,
        });

        if (!current.isPlaying) {
          if (YTState && state === YTState.PLAYING) {
            player.pauseVideo();
          }
          if (decision.action === 'seek') {
            player.seekTo(decision.targetPositionSec, true);
          }
          return;
        }

        if (decision.action === 'seek') {
          lastYtAutoSeekAtRef.current = nowMs;
          if (player.getPlaybackRate() !== ytBaseRate) player.setPlaybackRate(ytBaseRate);
          player.seekTo(decision.targetPositionSec, true);
        } else if (decision.action === 'gentle') {
          const gentleYtRate = Math.min(2, decision.playbackRate);
          if (player.getPlaybackRate() !== gentleYtRate) {
            player.setPlaybackRate(gentleYtRate);
          }
        } else if (player.getPlaybackRate() !== ytBaseRate) {
          player.setPlaybackRate(ytBaseRate);
        }

        if (YTState && state !== YTState.PLAYING && state !== YTState.ENDED) {
          player.playVideo();
        }
      } catch {
        // Non-fatal drift check error
      }
    };

    const interval = window.setInterval(runDriftCheck, 3500);
    const handleResumeEvent = () => {
      if (document.visibilityState === 'visible') {
        runDriftCheck();
      }
    };

    document.addEventListener('visibilitychange', handleResumeEvent);
    window.addEventListener('focus', handleResumeEvent);
    window.addEventListener('online', handleResumeEvent);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleResumeEvent);
      window.removeEventListener('focus', handleResumeEvent);
      window.removeEventListener('online', handleResumeEvent);
    };
  }, [playerReady, audioUnlocked]);

  const handleTapJoin = () => {
    manualLocalPauseRef.current = false;
    onUnlockAudio();
    const current = playbackRef.current;

    const baseRate = sanitizePlaybackRate(current.playbackRate ?? 1);

    // If playing a direct video/audio URL, prime & play <video> synchronously inside the tap gesture
    const videoEl = directVideoRef.current;
    if (
      videoEl &&
      current.currentTrack &&
      activeEngineRef.current === 'direct' &&
      isSafeDirectMediaUrl(current.currentTrack.sourceUrl)
    ) {
      const targetUrl = resolveDirectMediaUrl(current.currentTrack, qualityRef.current);
      if (!targetUrl && isLocalFileMediaId(current.currentTrack.youtubeId)) {
        return;
      }
      const expected = computeServerExpectedSec();
      const needsLoad =
        loadedDirectTrackIdRef.current !== current.currentTrack.id ||
        loadedDirectUrlRef.current !== targetUrl;
      videoEl.volume = Math.min(1, Math.max(0, volume / 100));
      videoEl.muted = muted;
      videoEl.playbackRate = baseRate;
      const isTrustedLocalBlob =
        Boolean(targetUrl) &&
        targetUrl === getLocalUploadedMediaUrl(current.currentTrack.youtubeId);
      if (needsLoad && (isTrustedLocalBlob || isSafeDirectMediaUrl(targetUrl))) {
        loadedDirectTrackIdRef.current = current.currentTrack.id;
        loadedDirectUrlRef.current = targetUrl;
        pendingDirectSeekRef.current = expected;
        lastDirectAutoSeekAtRef.current = Date.now();
        videoEl.src = targetUrl;
        videoEl.load();
      } else if (
        videoEl.readyState >= 1 &&
        Math.abs(getDirectEffectiveTimeSec(videoEl, current.currentTrack.id) - expected) > 1.0
      ) {
        lastDirectAutoSeekAtRef.current = Date.now();
        seekDirectVideoToAbsolute(videoEl, current.currentTrack.id, expected);
      }
      if (current.isPlaying) {
        updateBuffering(true);
        void videoEl.play().catch(() => {
          // handled by canplay
        });
      }
      return;
    }

    // Prime the native <audio> element synchronously inside the tap gesture so mobile Chrome
    // and iOS Safari allow continuous background playback & track transitions with screen off
    const audioEl = nativeAudioRef.current;
    if (audioEl) {
      if (current.currentTrack && activeEngineRef.current === 'audio') {
        const expected = computeServerExpectedSec();
        loadedAudioTrackIdRef.current = current.currentTrack.id;
        loadedAudioVideoIdRef.current = current.currentTrack.youtubeId;
        pendingAudioSeekRef.current = expected;
        lastAudioAutoSeekAtRef.current = Date.now();
        audioEl.volume = Math.min(1, Math.max(0, volume / 100));
        audioEl.muted = muted;
        audioEl.playbackRate = baseRate;
        audioEl.src = buildAudioStreamUrl(current.currentTrack);
        audioEl.load();
        if (current.isPlaying) {
          updateBuffering(true);
          void audioEl.play().catch(() => {
            // handled by canplay
          });
        }
      } else {
        primeAudioElementInGesture(audioEl);
      }
    }

    // Prime silent keep-alive element as well in case user watches Video mode
    primeAudioElementInGesture(keepAliveAudioRef.current);

    const player = playerRef.current;
    if (player && current.currentTrack && activeEngineRef.current === 'youtube') {
      try {
        const expected = computeServerExpectedSec();
        if (!muted) player.unMute();
        player.setVolume(volume);
        player.setPlaybackRate(Math.min(2, baseRate));
        player.setPlaybackQuality?.(mapQualityToYouTubeLevel(qualityRef.current));
        if (current.isPlaying) {
          player.loadVideoById({
            videoId: current.currentTrack.youtubeId,
            startSeconds: expected,
          });
        }
      } catch {
        // handled by effect
      }
    }
  };

  const handleToggleDirectFullscreen = () => {
    const videoEl = directVideoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (!videoEl) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (typeof videoEl.requestFullscreen === 'function') {
      void videoEl.requestFullscreen().catch(() => {});
    } else if (typeof videoEl.webkitEnterFullscreen === 'function') {
      videoEl.webkitEnterFullscreen();
    }
  };

  const handleAttachLocalFile = async (file: File | null) => {
    const track = playbackRef.current.currentTrack;
    if (!file || !track) return;
    setPrebufferError(null);
    setDirectMediaError(null);

    const descriptor = resolveUploadedMediaDescriptor(file.name);
    if (!descriptor) {
      setPrebufferError(
        'Unsupported file type. Pick an MP4, WebM, MOV, M4V, OGV, MP3, M4A, WAV, OGG, FLAC, or AAC file.'
      );
      return;
    }
    if (file.size === 0) {
      setPrebufferError('Selected file appears to be empty.');
      return;
    }

    if (prebufferAbortRef.current) {
      prebufferAbortRef.current.abort();
      prebufferAbortRef.current = null;
      setPrebuffering(false);
    }

    // Register immediately so playback snaps into 0% buffer sync with zero delay
    registerLocalUploadedMedia(track.youtubeId, file, {
      kind: 'file',
      filename: file.name,
      sizeBytes: file.size,
    });

    // Picking a file is an explicit user gesture; unlock audio so movie sync starts right away
    if (!audioUnlockedRef.current) {
      manualLocalPauseRef.current = false;
      callbacksRef.current.onUnlockAudio();
    }

    // Check file match (size & duration) in background to warn gently if a friend picked a different cut
    const initialMatch = describeLocalFileMatch(
      {
        name: file.name,
        sizeBytes: file.size,
      },
      {
        originalFilename: track.originalFilename,
        fileSizeBytes: track.fileSizeBytes,
        durationSec: track.durationSec,
      }
    );
    setLocalMatchNote(initialMatch);

    const detectedDuration = await probeLocalMediaDurationSec(file);
    if (detectedDuration > 0 && playbackRef.current.currentTrack?.id === track.id) {
      setLocalMatchNote(
        describeLocalFileMatch(
          {
            name: file.name,
            sizeBytes: file.size,
            durationSec: detectedDuration,
          },
          {
            originalFilename: track.originalFilename,
            fileSizeBytes: track.fileSizeBytes,
            durationSec: track.durationSec,
          }
        )
      );
    }
  };

  const handleStartPrebuffer = async () => {
    const track = playbackRef.current.currentTrack;
    if (!track || prebuffering || isLocalFileMediaId(track.youtubeId)) return;

    const activeCompat = getActiveCompatForTrack(track.id);
    const isH264CompatPrebuffer = Boolean(activeCompat && isUploadedMediaId(track.youtubeId));

    let fetchUrl = '';
    if (isH264CompatPrebuffer) {
      fetchUrl = buildUploadedH264CompatUrl(track.youtubeId, 0);
    } else if (isUploadedMediaId(track.youtubeId)) {
      fetchUrl = track.sourceUrl || '';
    } else {
      const remoteUrl = resolveExternalRemoteUrl(track, qualityRef.current);
      fetchUrl = isAllowedExternalProxyUrl(remoteUrl)
        ? buildExternalProxyStreamUrl(remoteUrl)
        : remoteUrl;
    }

    if (!fetchUrl || !isSafeDirectMediaUrl(fetchUrl)) {
      setPrebufferError('Unable to pre-buffer this media source.');
      return;
    }

    if (prebufferAbortRef.current) {
      prebufferAbortRef.current.abort();
    }
    const controller = new AbortController();
    prebufferAbortRef.current = controller;
    setPrebuffering(true);
    setPrebufferError(null);
    const initialExpectedTotal =
      isH264CompatPrebuffer && !activeCompat?.isStatic
        ? 0
        : track.fileSizeBytes || externalCacheStatus?.totalBytes || 0;
    setPrebufferProgress({
      loaded: 0,
      total: initialExpectedTotal,
    });

    try {
      await prebufferMediaUrlToLocalCache(track.youtubeId, fetchUrl, {
        signal: controller.signal,
        onProgress: (loaded, total) => {
          setPrebufferProgress({
            loaded,
            total: total || initialExpectedTotal,
          });
        },
      });
      // Once the compatible H.264 copy is 100% buffered in browser memory, hand over cleanly to the local blob
      // while remembering this track uses the H.264 compatibility copy (offset 0, static) so Fix black video
      // stays hidden and Download continues pointing to the compatible H.264 MP4.
      if (isH264CompatPrebuffer && playbackRef.current.currentTrack?.id === track.id) {
        const staticCompat = {
          trackId: track.id,
          mediaId: track.youtubeId,
          url: fetchUrl,
          offsetSec: 0,
          isStatic: true,
          reason: activeCompat?.reason ?? ('auto' as const),
        };
        h264CompatRef.current = staticCompat;
        setH264CompatState(staticCompat);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Could not pre-buffer this video. Try Load local copy instead.';
      setPrebufferError(
        /failed to fetch|networkerror|load failed/i.test(message)
          ? 'Could not reach server cache — try Load local copy instead.'
          : message
      );
    } finally {
      if (prebufferAbortRef.current === controller) {
        prebufferAbortRef.current = null;
      }
      setPrebuffering(false);
    }
  };

  const handleCancelPrebuffer = () => {
    if (prebufferAbortRef.current) {
      prebufferAbortRef.current.abort();
      prebufferAbortRef.current = null;
    }
    setPrebuffering(false);
    setPrebufferProgress({ loaded: 0, total: 0 });
  };

  const showVideoSurface = shouldShowVideoSurface(viewMode, hasTrack);
  const showAudioStage = shouldShowAudioArtworkStage(viewMode, hasTrack);
  const showLyricsStage = shouldShowLyricsStage(viewMode, hasTrack);
  const isActivelyPlaying = hasTrack && playback.isPlaying && audioUnlocked;

  return (
    <div className="space-y-2">
      <input
        ref={attachLocalFileInputRef}
        type="file"
        accept={UPLOAD_ACCEPT_ATTR}
        data-testid="attach-local-file-input"
        onChange={(e) => {
          const picked = e.target.files?.[0] ?? null;
          void handleAttachLocalFile(picked);
          e.target.value = '';
        }}
        className="sr-only"
      />
      <div
        data-testid="player-stage"
        data-player-mode={viewMode}
        data-active-engine={activeEngine}
        className={`relative w-full overflow-hidden rounded-xl bg-[#0B0E14] ${
          viewMode === 'video'
            ? theaterMode
              ? 'aspect-video max-h-[78dvh]'
              : 'aspect-video'
            : viewMode === 'lyrics'
            ? 'h-[340px] sm:h-[420px]'
            : 'h-[240px] sm:h-[290px]'
        }`}
      >
      {/* First-party native HTML5 <audio> for uninterrupted mobile background & screen-off playback */}
      <audio
        ref={nativeAudioRef}
        data-testid="native-audio-player"
        preload="auto"
        playsInline
        className="sr-only"
      />

      {/* Silent keep-alive <audio> anchor used strictly during YouTube IFrame fallback */}
      <audio
        ref={keepAliveAudioRef}
        data-testid="keepalive-audio-anchor"
        loop
        playsInline
        aria-hidden="true"
        className="sr-only"
      />

      {/* Native HTML5 <video> for synchronized direct MP4/WebM/audio URL playback */}
      <video
        ref={directVideoRef}
        data-testid="direct-video-player"
        playsInline
        preload="auto"
        aria-hidden={!(showVideoSurface && isDirectTrack)}
        className={
          showVideoSurface && isDirectTrack
            ? 'absolute inset-0 z-10 h-full w-full bg-black object-contain'
            : 'pointer-events-none sr-only'
        }
      />

      {/* Fullscreen button for synchronized direct video viewing */}
      {showVideoSurface && isDirectTrack && audioUnlocked && !directMediaError && (
        <button
          type="button"
          data-testid="direct-video-fullscreen-btn"
          onClick={handleToggleDirectFullscreen}
          aria-label="Fullscreen video"
          title="Fullscreen video"
          className="absolute bottom-3 right-3 z-20 flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-slate-950/75 text-slate-100 backdrop-blur-sm transition-colors hover:bg-slate-900"
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
      )}

      {/* Inline error state if a third-party direct media URL fails to load */}
      {hasTrack && isDirectTrack && directMediaError && (
        <div
          data-testid="direct-video-error"
          className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/90 p-5 text-center"
        >
          <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <AlertCircle className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-slate-100">Could not play video link</p>
          <p className="mt-1 max-w-sm text-xs text-slate-400">{directMediaError}</p>
        </div>
      )}

      {/* Official YouTube IFrame Player mount (visible in Video mode for YouTube tracks) */}
      <div
        ref={containerRef}
        data-testid="youtube-iframe-host"
        aria-hidden={!(showVideoSurface && !isDirectTrack)}
        className={`h-full w-full transition-opacity duration-200 ${
          showVideoSurface && !isDirectTrack ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />

      {/* Lyrics Stage (covers hidden YouTube iframe cleanly while audio continues playing) */}
      {showLyricsStage && currentTrack && (
        <LyricsStage
          track={currentTrack}
          displayPosSec={displayPosSec}
          canSeek={canSeek}
          onSeekToTimestamp={onSeekToTimestamp}
          onTagVerse={onTagVerse}
        />
      )}

      {/* Audio-only Album Artwork Stage (covers hidden YouTube iframe cleanly when Video is off) */}
      {showAudioStage && currentTrack && (
        <div
          data-testid="audio-only-stage"
          className="absolute inset-0 z-10 overflow-hidden bg-[#0D111A]"
        >
          {currentTrack.thumbnailUrl && !artworkFailed && (
            <img
              src={currentTrack.thumbnailUrl}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              onError={() => setArtworkFailed(true)}
              className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-30 blur-2xl"
            />
          )}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#0B0E14]/85 via-[#0F1522]/70 to-[#0B0E14]/90"
          />

          <div className="relative flex h-full w-full items-center gap-4 px-5 py-5 sm:gap-6 sm:px-7">
            <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-xl bg-[#161D2B] shadow-2xl ring-1 ring-white/15 sm:h-36 sm:w-36">
              {currentTrack.thumbnailUrl && !artworkFailed ? (
                <img
                  src={currentTrack.thumbnailUrl}
                  alt={currentTrack.title}
                  referrerPolicy="no-referrer"
                  onError={() => setArtworkFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1C2436] to-[#0E131E] text-slate-400">
                  <Disc3 className="h-10 w-10 sm:h-12 sm:w-12" aria-hidden="true" />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="mb-2 flex items-center gap-2 text-xs text-slate-300">
                <span
                  aria-hidden="true"
                  className="inline-flex h-3.5 items-end gap-[2.5px]"
                >
                  {[
                    { delay: '0ms', idleHeight: 'scale-y-[0.35]' },
                    { delay: '160ms', idleHeight: 'scale-y-[0.65]' },
                    { delay: '320ms', idleHeight: 'scale-y-[0.45]' },
                    { delay: '480ms', idleHeight: 'scale-y-[0.75]' },
                  ].map((bar, idx) => (
                    <span
                      key={idx}
                      style={isActivelyPlaying ? { animationDelay: bar.delay } : undefined}
                      className={`h-full w-[2.5px] rounded-full bg-orange-400 transition-transform ${
                        isActivelyPlaying ? 'animate-eq-bar' : bar.idleHeight
                      }`}
                    />
                  ))}
                </span>
                <span className="font-medium text-slate-200">
                  {isActivelyPlaying
                    ? activeEngine === 'direct'
                      ? 'Playing direct link · Synced'
                      : activeEngine === 'audio'
                      ? 'Playing audio · Background ready'
                      : 'Playing via YouTube'
                    : playback.isPlaying
                    ? 'Ready to listen'
                    : playback.autoPausedReason
                    ? 'Auto-paused'
                    : 'Paused'}
                </span>
              </div>

              <p className="line-clamp-2 font-display text-base font-semibold leading-snug text-white sm:text-xl">
                {currentTrack.title}
              </p>
              <p className="mt-1 truncate text-xs text-slate-300 sm:text-sm">
                {currentTrack.artist}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Empty Stage when queue has no active track */}
      {!hasTrack && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-gradient-to-br from-[#131822] via-[#0F131C] to-[#0B0E14] p-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1A202E] text-slate-400 sm:h-14 sm:w-14">
            <Disc3 className="h-6 w-6 sm:h-7 sm:w-7" aria-hidden="true" />
          </div>
          <p className="font-display text-base font-semibold text-slate-100">
            Nothing playing yet
          </p>
          <p className="mt-1 max-w-xs text-xs text-slate-400">
            Add a YouTube link, Spotify track, or playlist to start listening together.
          </p>
        </div>
      )}

      {/* Local Movie Sync prompt when a friend needs to pick their downloaded copy */}
      {hasTrack && needsLocalFile && (
        <div
          data-testid="local-sync-needed-overlay"
          className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-slate-950/92 p-5 text-center backdrop-blur-sm"
        >
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
            <Film className="h-6 w-6" aria-hidden="true" />
          </div>
          <p className="font-display text-base font-semibold text-white">
            Load your copy to watch buffer-free
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-300">
            {currentTrack?.originalFilename || currentTrack?.title}
            {currentTrack?.fileSizeBytes ? ` · ${formatFileSize(currentTrack.fileSizeBytes)}` : ''}
            {currentTrack?.durationSec ? ` · ${formatDuration(currentTrack.durationSec)}` : ''}
          </p>
          <p className="mt-1 max-w-sm text-[11px] text-slate-400">
            Select your downloaded movie file to sync play, pause, speed, and seeking with the room at 0% buffering.
          </p>
          <button
            type="button"
            data-testid="local-sync-pick-btn"
            onClick={() => attachLocalFileInputRef.current?.click()}
            className="mt-4 inline-flex h-11 items-center gap-2 rounded-xl bg-orange-600 px-5 text-sm font-semibold text-white shadow-lg shadow-orange-950/40 transition-colors hover:bg-orange-500"
          >
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            Select movie file
          </button>
        </div>
      )}

      {/* One-time Autoplay Unlock Overlay ("Tap to join the music") */}
      {hasTrack && !audioUnlocked && !showLyricsStage && !needsLocalFile && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/75 p-5 text-center backdrop-blur-sm">
          {currentTrack?.thumbnailUrl && !artworkFailed && viewMode === 'video' && (
            <img
              src={currentTrack.thumbnailUrl}
              alt={currentTrack.title}
              referrerPolicy="no-referrer"
              onError={() => setArtworkFailed(true)}
              className="mb-4 h-20 w-36 rounded-lg object-cover opacity-90 shadow-lg"
            />
          )}
          {!playback.isPlaying && playback.autoPausedReason && (
            <p
              data-testid="autopause-status-banner"
              className="mb-3 rounded-lg border border-amber-400/30 bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-200"
            >
              {getAutoPauseStatusLabel(playback.autoPausedReason)}
            </p>
          )}
          <button
            type="button"
            data-testid="tap-join-music-btn"
            onClick={handleTapJoin}
            className="inline-flex h-12 items-center gap-2.5 rounded-xl bg-orange-600 px-6 text-sm font-semibold text-white shadow-lg shadow-orange-950/40 transition-transform hover:bg-orange-500 active:scale-[0.98]"
          >
            <Headphones className="h-4 w-4" aria-hidden="true" />
            {!playback.isPlaying && playback.autoPausedReason
              ? 'Tap to join & resume music'
              : 'Tap to join the music'}
          </button>
          <p className="mt-2.5 text-xs text-slate-300">
            {!playback.isPlaying && playback.autoPausedReason
              ? 'Playback stays paused until someone joins the music.'
              : 'Unlocks background-ready audio and syncs straight to the room’s live position.'}
          </p>
        </div>
      )}

      {/* Non-blocking compact audio unlock prompt in Lyrics mode so verses remain readable & taggable */}
      {hasTrack && !audioUnlocked && showLyricsStage && !needsLocalFile && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
          <button
            type="button"
            data-testid="lyrics-unlock-audio-btn"
            onClick={handleTapJoin}
            className="pointer-events-auto inline-flex h-9 items-center gap-2 rounded-xl border border-orange-400/40 bg-orange-600/95 px-4 text-xs font-semibold text-white shadow-lg shadow-slate-950/60 backdrop-blur-md transition-colors hover:bg-orange-500"
          >
            <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
            {!playback.isPlaying && playback.autoPausedReason
              ? 'Auto-paused · Tap to join & resume'
              : 'Tap to unlock audio & sync'}
          </button>
        </div>
      )}

      {/* Local buffering indicator (never pauses other listeners) */}
      {hasTrack && audioUnlocked && buffering && !needsLocalFile && (
        <div className="pointer-events-none absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-lg bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-200 backdrop-blur-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-400" aria-hidden="true" />
          <span>Re-syncing buffer</span>
        </div>
      )}
    </div>

      {/* Zero-Buffer Friend Bar for Direct, Uploaded, and Local-Sync Movies */}
      {hasTrack && isDirectTrack && currentTrack && (
        <div
          data-testid="zero-buffer-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-[#242C3D] dark:bg-[#0D111A]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {localMediaEntry ? (
              <span
                data-testid="zero-buffer-active-badge"
                className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {localMediaEntry.kind === 'prebuffered'
                    ? 'Fully buffered locally · 0% buffer'
                    : 'Local file · 0% buffer'}
                  {localMatchNote?.status === 'mismatch' ? ` (${localMatchNote.note})` : ''}
                </span>
              </span>
            ) : prebuffering ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-orange-500" />
                <span className="truncate font-medium text-slate-700 tabular-nums dark:text-slate-200">
                  Pre-buffering{' '}
                  {prebufferProgress.total > 0
                    ? `${Math.min(100, Math.round((prebufferProgress.loaded / prebufferProgress.total) * 100))}%`
                    : 'H.264'}{' '}
                  ({formatFileSize(prebufferProgress.loaded)}
                  {prebufferProgress.total > 0 ? ` / ${formatFileSize(prebufferProgress.total)}` : ''})
                </span>
              </div>
            ) : h264CompatState?.trackId === currentTrack.id ? (
              <span
                data-testid="h264-compat-badge"
                className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  H.264 compatibility video active
                  {h264CompatState.isStatic ? ' · cached' : ' · live'}
                </span>
              </span>
            ) : needsLocalFile ? (
              <span className="truncate text-amber-600 dark:text-amber-400">
                Waiting for your local copy of this movie
              </span>
            ) : isExternalDirectTrack && externalCacheStatus ? (
              <div
                data-testid="external-server-boost-status"
                className="flex min-w-0 flex-1 items-center gap-2"
              >
                {externalCacheStatus.state === 'ready' ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">100% cached on server · 0% buffer for all friends</span>
                  </span>
                ) : externalCacheStatus.state === 'error' ? (
                  <span className="truncate text-amber-600 dark:text-amber-400">
                    Server cache fallback · {externalCacheStatus.error || 'streaming direct'}
                  </span>
                ) : (
                  <>
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500" />
                    <span className="truncate font-medium text-slate-700 tabular-nums dark:text-slate-200">
                      Turbo {externalCacheStatus.workers > 0 ? externalCacheStatus.workers : 16}x ·{' '}
                      {externalCacheStatus.percent >= 1
                        ? `${externalCacheStatus.percent}%`
                        : externalCacheStatus.cachedBytes > 0
                          ? formatFileSize(externalCacheStatus.cachedBytes)
                          : 'starting'}
                      {externalCacheStatus.speedBytesPerSec > 0
                        ? ` · ${(
                            (externalCacheStatus.speedBytesPerSec * 8) /
                            1_000_000
                          ).toFixed(1)} Mbps`
                        : ''}
                      {prebufferError ? ` · ${prebufferError}` : ''}
                    </span>
                  </>
                )}
              </div>
            ) : (
              <span className="truncate text-slate-500 dark:text-slate-400">
                {isUploadedTrack ? 'Streaming from room server' : 'Boosting link via server (16x)...'}
                {prebufferError ? ` · ${prebufferError}` : ''}
              </span>
            )}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {prebuffering ? (
              <button
                type="button"
                onClick={handleCancelPrebuffer}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1E2636]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Cancel
              </button>
            ) : (
              <>
                {isUploadedTrack &&
                  currentTrack.mediaKind !== 'audio' &&
                  h264CompatState?.trackId !== currentTrack.id && (
                    <button
                      type="button"
                      data-testid="fix-black-video-btn"
                      onClick={() => void activateH264CompatRef.current(computeServerExpectedSec(), 'manual')}
                      title="Switch to universal 8-bit H.264 video if this browser shows a black screen on HEVC/10-bit video"
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 text-[11px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/25 dark:text-amber-300"
                    >
                      <Wrench className="h-3 w-3" aria-hidden="true" />
                      Fix black video
                    </button>
                  )}

                {!localMediaEntry && !isLocalSyncTrack && (
                  <button
                    type="button"
                    data-testid="prebuffer-media-btn"
                    onClick={() => void handleStartPrebuffer()}
                    title={
                      h264CompatState?.trackId === currentTrack.id
                        ? 'Download the H.264 copy into browser memory for 0% buffering and instant seeking'
                        : 'Download the full movie into browser memory so it plays with 0% buffering'
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-500"
                  >
                    <HardDriveDownload className="h-3 w-3" aria-hidden="true" />
                    Pre-buffer (0% buffer)
                  </button>
                )}

                <button
                  type="button"
                  data-testid="swap-local-file-btn"
                  onClick={() => attachLocalFileInputRef.current?.click()}
                  title="Pick your own downloaded copy of this movie for instant 0% buffering"
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1E2636]"
                >
                  <FolderOpen className="h-3 w-3" aria-hidden="true" />
                  {localMediaEntry ? 'Change file' : 'Load local copy'}
                </button>

                {(isUploadedTrack || isExternalDirectTrack) && currentTrack.sourceUrl && (
                  <a
                    href={
                      isUploadedTrack
                        ? h264CompatState?.trackId === currentTrack.id
                          ? `${buildUploadedH264CompatUrl(currentTrack.youtubeId, 0)}?download=1`
                          : `${currentTrack.sourceUrl}?download=1`
                        : buildExternalProxyStreamUrl(currentTrack.sourceUrl, { download: true })
                    }
                    download
                    data-testid="download-uploaded-media-link"
                    title="Download a copy to your device"
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1E2636]"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    Download
                  </a>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
