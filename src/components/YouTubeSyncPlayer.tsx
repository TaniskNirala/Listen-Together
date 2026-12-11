import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Disc3, Headphones, Loader2, Maximize2 } from 'lucide-react';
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
import { isDirectMediaTrack, isSafeDirectMediaUrl } from '../shared/directMedia';
import {
  shouldShowAudioArtworkStage,
  shouldShowLyricsStage,
  shouldShowVideoSurface,
  type PlayerViewMode,
} from '../shared/playerViewMode';
import { computeExpectedPositionSec, evaluateDriftCorrection } from '../shared/sync';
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

interface YouTubeSyncPlayerProps {
  roomName?: string;
  playback: RoomPlaybackState;
  viewMode: PlayerViewMode;
  displayPosSec: number;
  canSeek: boolean;
  volume: number;
  muted: boolean;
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
}

export function YouTubeSyncPlayer({
  roomName,
  playback,
  viewMode,
  displayPosSec,
  canSeek,
  volume,
  muted,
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
  const pendingAudioSeekRef = useRef<number | null>(null);
  const pendingDirectSeekRef = useRef<number | null>(null);
  const ytResumeAttemptsRef = useRef(0);
  const ytResumeTimerRef = useRef<number | null>(null);
  const audioResumeAttemptsRef = useRef(0);
  const audioResumeTimerRef = useRef<number | null>(null);
  const directResumeAttemptsRef = useRef(0);
  const directResumeTimerRef = useRef<number | null>(null);
  const manualLocalPauseRef = useRef(false);
  const failedStreamVideoIdRef = useRef<string | null>(null);

  const playbackRef = useRef(playback);
  const audioUnlockedRef = useRef(audioUnlocked);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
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
  });

  const [playerReady, setPlayerReady] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [directMediaError, setDirectMediaError] = useState<string | null>(null);
  const [isDocumentHidden, setIsDocumentHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false
  );
  // Tracks the youtubeId if direct audio streaming failed for the current song so we fall back cleanly
  const [failedStreamVideoId, setFailedStreamVideoId] = useState<string | null>(null);
  // Tracks the youtubeId if YouTube blocked iframe video embedding (101/150) while native audio works
  const [embedBlockedVideoId, setEmbedBlockedVideoId] = useState<string | null>(null);

  const currentTrack = playback.currentTrack;
  const hasTrack = Boolean(currentTrack);
  const isDirectTrack = isDirectMediaTrack(currentTrack);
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
  }, [currentTrack?.id, currentTrack?.sourceUrl]);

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
  };

  const computeServerExpectedSec = (durationOverride?: number): number => {
    const current = playbackRef.current;
    if (!current.currentTrack) return 0;
    return computeExpectedPositionSec({
      isPlaying: current.isPlaying,
      positionAtTimestamp: current.positionAtTimestamp,
      serverTimestamp: current.serverTimestamp,
      estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
      durationSec: current.currentTrack.durationSec || durationOverride || 0,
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
            audioEl.src = streamUrl;
            audioEl.load();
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
        playbackRate: playbackRef.current.isPlaying ? 1 : 1,
      });
    };

    updatePosition();
    const timer = window.setInterval(updatePosition, 5000);
    return () => window.clearInterval(timer);
  }, [currentTrack?.id, currentTrack?.durationSec, playback.isPlaying, playback.serverTimestamp]);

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
            setPlayerReady(true);
          },
          onStateChange: (e) => {
            if (disposed) return;
            // Ignore iframe state changes when native <audio> is the active engine
            if (activeEngineRef.current !== 'youtube') return;

            const state = e.data;
            const YTState = window.YT?.PlayerState;
            if (!YTState) return;

            setBuffering(state === YTState.BUFFERING);

            if (state === YTState.CUED) {
              const current = playbackRef.current;
              const dur = e.target.getDuration();
              if (current.currentTrack && dur > 0 && current.currentTrack.durationSec === 0) {
                callbacksRef.current.onDurationDiscovered(current.currentTrack.id, dur);
              }
            }

            if (state === YTState.PLAYING) {
              clearResumeTimer();
              ytResumeAttemptsRef.current = 0;

              const current = playbackRef.current;
              if (current.currentTrack) {
                const dur = e.target.getDuration();
                if (dur > 0 && current.currentTrack.durationSec === 0) {
                  callbacksRef.current.onDurationDiscovered(current.currentTrack.id, dur);
                }
                const expected = computeExpectedPositionSec({
                  isPlaying: current.isPlaying,
                  positionAtTimestamp: current.positionAtTimestamp,
                  serverTimestamp: current.serverTimestamp,
                  estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
                  durationSec: current.currentTrack.durationSec || dur,
                });
                const actual = e.target.getCurrentTime();
                if (Math.abs(expected - actual) > 1.5) {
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

      const targetSec =
        pendingAudioSeekRef.current !== null
          ? pendingAudioSeekRef.current
          : computeExpectedPositionSec({
              isPlaying: current.isPlaying,
              positionAtTimestamp: current.positionAtTimestamp,
              serverTimestamp: current.serverTimestamp,
              estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
              durationSec: current.currentTrack.durationSec || dur,
            });
      pendingAudioSeekRef.current = null;

      if (Number.isFinite(targetSec) && targetSec >= 0) {
        const clamped = dur > 0 ? Math.min(Math.max(0, dur - 0.25), targetSec) : targetSec;
        if (Math.abs(audioEl.currentTime - clamped) > 0.6) {
          try {
            audioEl.currentTime = clamped;
          } catch {
            // ignore seek error while not seekable yet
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
        setBuffering(false);
        applyPendingSeekAndPlay();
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
        setBuffering(false);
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
        setBuffering(true);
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
      setBuffering(false);
      loadedAudioTrackIdRef.current = null;
      loadedAudioVideoIdRef.current = null;
      setFailedStreamVideoId(currentTrackNow.youtubeId);
    };

    audioEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    audioEl.addEventListener('canplay', handleCanPlay);
    audioEl.addEventListener('playing', handlePlaying);
    audioEl.addEventListener('pause', handlePause);
    audioEl.addEventListener('waiting', handleWaiting);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('error', handleError);

    return () => {
      clearAudioResumeTimer();
      audioEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audioEl.removeEventListener('canplay', handleCanPlay);
      audioEl.removeEventListener('playing', handlePlaying);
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

      const targetSec =
        pendingDirectSeekRef.current !== null
          ? pendingDirectSeekRef.current
          : computeExpectedPositionSec({
              isPlaying: current.isPlaying,
              positionAtTimestamp: current.positionAtTimestamp,
              serverTimestamp: current.serverTimestamp,
              estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
              durationSec: current.currentTrack.durationSec || dur,
            });
      pendingDirectSeekRef.current = null;

      if (Number.isFinite(targetSec) && targetSec >= 0) {
        const clamped = dur > 0 ? Math.min(Math.max(0, dur - 0.25), targetSec) : targetSec;
        if (Math.abs(videoEl.currentTime - clamped) > 0.6) {
          try {
            videoEl.currentTime = clamped;
          } catch {
            // ignore seek error while not seekable yet
          }
        }
      }

      if (current.isPlaying && audioUnlockedRef.current && videoEl.paused) {
        void videoEl.play().catch(() => {
          // Will retry on next sync tick or user gesture
        });
      }
    };

    const handleLoadedMetadata = () => {
      setDirectMediaError(null);
      applyPendingSeekAndPlay();
    };

    const handleCanPlay = () => {
      if (activeEngineRef.current === 'direct') {
        setBuffering(false);
        setDirectMediaError(null);
        applyPendingSeekAndPlay();
      }
    };

    const handlePlaying = () => {
      if (activeEngineRef.current === 'direct') {
        clearDirectResumeTimer();
        directResumeAttemptsRef.current = 0;
        setBuffering(false);
        setDirectMediaError(null);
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

    const handleWaiting = () => {
      if (
        activeEngineRef.current === 'direct' &&
        playbackRef.current.isPlaying &&
        audioUnlockedRef.current
      ) {
        setBuffering(true);
      }
    };

    const handleEnded = () => {
      if (activeEngineRef.current !== 'direct') return;
      const currentTrackNow = playbackRef.current.currentTrack;
      if (!currentTrackNow || !loadedDirectTrackIdRef.current) return;
      if (playbackRef.current.isPlaying) {
        callbacksRef.current.onTrackEnded(currentTrackNow.id);
      }
    };

    const handleError = () => {
      if (activeEngineRef.current !== 'direct') return;
      if (!videoEl.getAttribute('src')) return;
      clearDirectResumeTimer();
      setBuffering(false);
      setDirectMediaError(
        'Unable to load this video link. The host may be offline, expired, or blocking playback.'
      );
    };

    videoEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    videoEl.addEventListener('canplay', handleCanPlay);
    videoEl.addEventListener('playing', handlePlaying);
    videoEl.addEventListener('pause', handlePause);
    videoEl.addEventListener('waiting', handleWaiting);
    videoEl.addEventListener('ended', handleEnded);
    videoEl.addEventListener('error', handleError);

    return () => {
      clearDirectResumeTimer();
      videoEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      videoEl.removeEventListener('canplay', handleCanPlay);
      videoEl.removeEventListener('playing', handlePlaying);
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

  // Synchronize active playback engine (and guarantee inactive engines are paused so audio never doubles)
  useEffect(() => {
    const audioEl = nativeAudioRef.current;
    const videoEl = directVideoRef.current;
    const ytPlayer = playerRef.current;
    const track = playback.currentTrack;

    if (!track) {
      loadedYtTrackIdRef.current = null;
      loadedYtVideoIdRef.current = null;
      loadedAudioTrackIdRef.current = null;
      loadedAudioVideoIdRef.current = null;
      loadedDirectTrackIdRef.current = null;
      loadedDirectUrlRef.current = null;
      setBuffering(false);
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

    const expectedSec = computeExpectedPositionSec({
      isPlaying: playback.isPlaying,
      positionAtTimestamp: playback.positionAtTimestamp,
      serverTimestamp: playback.serverTimestamp,
      estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
      durationSec: track.durationSec,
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

      const directTrackChanged =
        loadedDirectTrackIdRef.current !== track.id ||
        loadedDirectUrlRef.current !== track.sourceUrl;

      if (playback.isPlaying && manualLocalPauseRef.current) {
        return;
      }
      if (!playback.isPlaying) {
        manualLocalPauseRef.current = false;
      }

      if (directTrackChanged) {
        manualLocalPauseRef.current = false;
        loadedDirectTrackIdRef.current = track.id;
        loadedDirectUrlRef.current = track.sourceUrl;
        pendingDirectSeekRef.current = expectedSec;
        videoEl.playbackRate = 1;
        videoEl.volume = Math.min(1, Math.max(0, volume / 100));
        videoEl.muted = muted;
        videoEl.src = track.sourceUrl;
        videoEl.load();
        if (playback.isPlaying && audioUnlocked) {
          setBuffering(true);
          void videoEl.play().catch(() => {
            // Will resume on canplay
          });
        }
        return;
      }

      if (!audioUnlocked) {
        if (!videoEl.paused) videoEl.pause();
        return;
      }

      const actual = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
      const decision = evaluateDriftCorrection(actual, expectedSec, playback.isPlaying);

      if (playback.isPlaying) {
        if (decision.action === 'seek') {
          videoEl.playbackRate = 1;
          if (videoEl.readyState >= 1) {
            try {
              videoEl.currentTime = decision.targetPositionSec;
            } catch {
              pendingDirectSeekRef.current = decision.targetPositionSec;
            }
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
        videoEl.playbackRate = 1;
        if (Math.abs(expectedSec - actual) > 0.35 && videoEl.readyState >= 1) {
          try {
            videoEl.currentTime = expectedSec;
          } catch {
            // ignore
          }
        }
        if (!videoEl.paused) {
          videoEl.pause();
        }
        setBuffering(false);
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

      if (playback.isPlaying && manualLocalPauseRef.current) {
        return;
      }
      if (!playback.isPlaying) {
        manualLocalPauseRef.current = false;
      }

      if (audioTrackChanged) {
        manualLocalPauseRef.current = false;
        loadedAudioTrackIdRef.current = track.id;
        loadedAudioVideoIdRef.current = track.youtubeId;
        pendingAudioSeekRef.current = expectedSec;
        audioEl.playbackRate = 1;
        audioEl.src = streamUrl;
        audioEl.load();
        if (playback.isPlaying) {
          setBuffering(true);
          void audioEl.play().catch(() => {
            // Will resume on canplay
          });
        }
        return;
      }

      const actual = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      const decision = evaluateDriftCorrection(actual, expectedSec, playback.isPlaying);

      if (playback.isPlaying) {
        if (decision.action === 'seek') {
          audioEl.playbackRate = 1;
          if (audioEl.readyState >= 1) {
            try {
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
        audioEl.playbackRate = 1;
        if (Math.abs(expectedSec - actual) > 0.35 && audioEl.readyState >= 1) {
          try {
            audioEl.currentTime = expectedSec;
          } catch {
            // ignore
          }
        }
        if (!audioEl.paused) {
          audioEl.pause();
        }
        setBuffering(false);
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

    try {
      if (!muted) ytPlayer.unMute();
      ytPlayer.setVolume(volume);

      if (ytTrackChanged) {
        loadedYtTrackIdRef.current = track.id;
        loadedYtVideoIdRef.current = track.youtubeId;
        ytPlayer.setPlaybackRate(1);
        if (playback.isPlaying && audioUnlocked) {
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
      const decision = evaluateDriftCorrection(actual, expectedSec, playback.isPlaying);

      if (playback.isPlaying) {
        if (decision.action === 'seek') {
          ytPlayer.setPlaybackRate(1);
          ytPlayer.seekTo(decision.targetPositionSec, true);
        } else {
          ytPlayer.setPlaybackRate(decision.playbackRate);
        }
        if (ytPlayer.getPlayerState() !== window.YT?.PlayerState.PLAYING) {
          ytPlayer.playVideo();
        }
      } else {
        ytPlayer.setPlaybackRate(1);
        if (Math.abs(expectedSec - actual) > 0.35) {
          ytPlayer.seekTo(expectedSec, true);
        }
        ytPlayer.pauseVideo();
      }
    } catch {
      // Player might still be initializing
    }
  }, [playerReady, playback, audioUnlocked, activeEngine, muted, volume]);

  // Periodic drift correction every 2.5 seconds + immediate resync on foreground/online return
  useEffect(() => {
    if (!audioUnlocked) return;

    const runDriftCheck = () => {
      const current = playbackRef.current;
      if (!current.currentTrack || !audioUnlockedRef.current) return;

      if (activeEngineRef.current === 'direct') {
        const videoEl = directVideoRef.current;
        if (!videoEl || videoEl.readyState < 1) return;

        const dur =
          current.currentTrack.durationSec ||
          (Number.isFinite(videoEl.duration) ? videoEl.duration : 0);
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
        });
        const actual = videoEl.currentTime;
        const decision = evaluateDriftCorrection(actual, expected, current.isPlaying);

        if (!current.isPlaying) {
          if (!videoEl.paused) videoEl.pause();
          if (decision.action === 'seek') {
            try {
              videoEl.currentTime = decision.targetPositionSec;
            } catch {
              // ignore
            }
          }
          return;
        }

        if (decision.action === 'seek') {
          if (videoEl.playbackRate !== 1) videoEl.playbackRate = 1;
          try {
            videoEl.currentTime = decision.targetPositionSec;
          } catch {
            // ignore
          }
        } else if (decision.action === 'gentle') {
          if (videoEl.playbackRate !== decision.playbackRate) {
            videoEl.playbackRate = decision.playbackRate;
          }
        } else if (videoEl.playbackRate !== 1) {
          videoEl.playbackRate = 1;
        }

        if (videoEl.paused && !videoEl.ended) {
          void videoEl.play().catch(() => {
            // ignore
          });
        }
        return;
      }

      if (activeEngineRef.current === 'audio') {
        const audioEl = nativeAudioRef.current;
        if (!audioEl || audioEl.readyState < 1) return;

        const dur =
          current.currentTrack.durationSec ||
          (Number.isFinite(audioEl.duration) ? audioEl.duration : 0);
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
        });
        const actual = audioEl.currentTime;
        const decision = evaluateDriftCorrection(actual, expected, current.isPlaying);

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
          if (audioEl.playbackRate !== 1) audioEl.playbackRate = 1;
          try {
            audioEl.currentTime = decision.targetPositionSec;
          } catch {
            // ignore
          }
        } else if (decision.action === 'gentle') {
          if (audioEl.playbackRate !== decision.playbackRate) {
            audioEl.playbackRate = decision.playbackRate;
          }
        } else if (audioEl.playbackRate !== 1) {
          audioEl.playbackRate = 1;
        }

        if (audioEl.paused && !audioEl.ended) {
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

        const dur = current.currentTrack.durationSec || player.getDuration();
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: dur,
        });

        const actual = player.getCurrentTime();
        const decision = evaluateDriftCorrection(actual, expected, current.isPlaying);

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
          if (player.getPlaybackRate() !== 1) player.setPlaybackRate(1);
          player.seekTo(decision.targetPositionSec, true);
        } else if (decision.action === 'gentle') {
          if (player.getPlaybackRate() !== decision.playbackRate) {
            player.setPlaybackRate(decision.playbackRate);
          }
        } else if (player.getPlaybackRate() !== 1) {
          player.setPlaybackRate(1);
        }

        if (YTState && state !== YTState.PLAYING && state !== YTState.ENDED) {
          player.playVideo();
        }
      } catch {
        // Non-fatal drift check error
      }
    };

    const interval = window.setInterval(runDriftCheck, 2500);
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

    // If playing a direct video/audio URL, prime & play <video> synchronously inside the tap gesture
    const videoEl = directVideoRef.current;
    if (
      videoEl &&
      current.currentTrack &&
      activeEngineRef.current === 'direct' &&
      isSafeDirectMediaUrl(current.currentTrack.sourceUrl)
    ) {
      const expected = computeServerExpectedSec();
      const needsLoad =
        loadedDirectTrackIdRef.current !== current.currentTrack.id ||
        loadedDirectUrlRef.current !== current.currentTrack.sourceUrl;
      videoEl.volume = Math.min(1, Math.max(0, volume / 100));
      videoEl.muted = muted;
      if (needsLoad) {
        loadedDirectTrackIdRef.current = current.currentTrack.id;
        loadedDirectUrlRef.current = current.currentTrack.sourceUrl;
        pendingDirectSeekRef.current = expected;
        videoEl.src = current.currentTrack.sourceUrl;
        videoEl.load();
      } else if (videoEl.readyState >= 1 && Math.abs(videoEl.currentTime - expected) > 0.6) {
        try {
          videoEl.currentTime = expected;
        } catch {
          pendingDirectSeekRef.current = expected;
        }
      }
      if (current.isPlaying) {
        setBuffering(true);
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
        audioEl.volume = Math.min(1, Math.max(0, volume / 100));
        audioEl.muted = muted;
        audioEl.src = buildAudioStreamUrl(current.currentTrack);
        audioEl.load();
        if (current.isPlaying) {
          setBuffering(true);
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

  const showVideoSurface = shouldShowVideoSurface(viewMode, hasTrack);
  const showAudioStage = shouldShowAudioArtworkStage(viewMode, hasTrack);
  const showLyricsStage = shouldShowLyricsStage(viewMode, hasTrack);
  const isActivelyPlaying = hasTrack && playback.isPlaying && audioUnlocked;

  return (
    <div
      data-testid="player-stage"
      data-player-mode={viewMode}
      data-active-engine={activeEngine}
      className={`relative w-full overflow-hidden rounded-xl bg-[#0B0E14] ${
        viewMode === 'video'
          ? 'aspect-video'
          : viewMode === 'lyrics'
          ? 'h-[320px] sm:h-[368px]'
          : 'h-[236px] sm:h-[268px]'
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
        preload="metadata"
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

      {/* One-time Autoplay Unlock Overlay ("Tap to join the music") */}
      {hasTrack && !audioUnlocked && !showLyricsStage && (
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
      {hasTrack && !audioUnlocked && showLyricsStage && (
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
      {hasTrack && audioUnlocked && buffering && (
        <div className="pointer-events-none absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-lg bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-200 backdrop-blur-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-400" aria-hidden="true" />
          <span>Re-syncing buffer</span>
        </div>
      )}
    </div>
  );
}
