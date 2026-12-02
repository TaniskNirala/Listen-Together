import { useEffect, useRef, useState } from 'react';
import { Disc3, Headphones, Loader2 } from 'lucide-react';
import { getAutoPauseStatusLabel } from '../shared/autoPause';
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

interface YouTubeSyncPlayerProps {
  playback: RoomPlaybackState;
  viewMode: PlayerViewMode;
  displayPosSec: number;
  canSeek: boolean;
  volume: number;
  muted: boolean;
  audioUnlocked: boolean;
  getEstimatedServerNowMs: () => number;
  onUnlockAudio: () => void;
  onTrackEnded: (trackId: string) => void;
  onEmbedError: (trackId: string) => void;
  onDurationDiscovered: (trackId: string, durationSec: number) => void;
  onSeekToTimestamp: (positionSec: number) => void;
  onTagVerse: (tag: ChatLyricTag) => void;
}

export function YouTubeSyncPlayer({
  playback,
  viewMode,
  displayPosSec,
  canSeek,
  volume,
  muted,
  audioUnlocked,
  getEstimatedServerNowMs,
  onUnlockAudio,
  onTrackEnded,
  onEmbedError,
  onDurationDiscovered,
  onSeekToTimestamp,
  onTagVerse,
}: YouTubeSyncPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadedVideoIdRef = useRef<string | null>(null);
  const playbackRef = useRef(playback);
  const audioUnlockedRef = useRef(audioUnlocked);
  const callbacksRef = useRef({
    getEstimatedServerNowMs,
    onTrackEnded,
    onEmbedError,
    onDurationDiscovered,
  });

  const [playerReady, setPlayerReady] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [artworkFailed, setArtworkFailed] = useState(false);

  useEffect(() => {
    setArtworkFailed(false);
  }, [playback.currentTrack?.thumbnailUrl]);

  playbackRef.current = playback;
  audioUnlockedRef.current = audioUnlocked;
  callbacksRef.current = {
    getEstimatedServerNowMs,
    onTrackEnded,
    onEmbedError,
    onDurationDiscovered,
  };

  // Mount YouTube IFrame Player once
  useEffect(() => {
    let disposed = false;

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
            e.target.setVolume(volume);
            if (muted) e.target.mute();
            setPlayerReady(true);
          },
          onStateChange: (e) => {
            if (disposed) return;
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

            // When buffering finishes and playback resumes, re-sync locally without pausing others
            if (state === YTState.PLAYING) {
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

            // Natural track end -> notify server (idempotently guarded by trackId)
            if (state === YTState.ENDED) {
              const currentTrack = playbackRef.current.currentTrack;
              if (currentTrack && playbackRef.current.isPlaying) {
                callbacksRef.current.onTrackEnded(currentTrack.id);
              }
            }
          },
          onError: (e) => {
            if (disposed) return;
            // YouTube error codes: 100 = unavailable/removed, 101 & 150 = embed blocked by owner
            if (e.data === 100 || e.data === 101 || e.data === 150) {
              const currentTrack = playbackRef.current.currentTrack;
              if (currentTrack) {
                callbacksRef.current.onEmbedError(currentTrack.id);
              }
            }
          },
        },
      });
    });

    return () => {
      disposed = true;
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore cleanup error
      }
      playerRef.current = null;
      loadedTrackIdRef.current = null;
      loadedVideoIdRef.current = null;
    };
  }, []);

  // Apply local volume & mute independently per listener
  useEffect(() => {
    const player = playerRef.current;
    if (!playerReady || !player) return;
    try {
      player.setVolume(volume);
      if (muted) {
        player.mute();
      } else {
        player.unMute();
      }
    } catch {
      // ignore if player is transitioning
    }
  }, [playerReady, volume, muted]);

  // Synchronize whenever authoritative server playback state changes OR audio is unlocked
  useEffect(() => {
    const player = playerRef.current;
    if (!playerReady || !player) return;

    const track = playback.currentTrack;
    if (!track) {
      loadedTrackIdRef.current = null;
      loadedVideoIdRef.current = null;
      try {
        player.pauseVideo();
      } catch {
        // ignore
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

    const trackChanged =
      loadedTrackIdRef.current !== track.id || loadedVideoIdRef.current !== track.youtubeId;

    try {
      if (trackChanged) {
        loadedTrackIdRef.current = track.id;
        loadedVideoIdRef.current = track.youtubeId;
        player.setPlaybackRate(1);
        if (playback.isPlaying && audioUnlocked) {
          player.loadVideoById({ videoId: track.youtubeId, startSeconds: expectedSec });
        } else {
          player.cueVideoById({ videoId: track.youtubeId, startSeconds: expectedSec });
        }
        return;
      }

      if (!audioUnlocked) {
        player.pauseVideo();
        return;
      }

      const actual = player.getCurrentTime();
      const decision = evaluateDriftCorrection(actual, expectedSec, playback.isPlaying);

      if (playback.isPlaying) {
        if (decision.action === 'seek') {
          player.setPlaybackRate(1);
          player.seekTo(decision.targetPositionSec, true);
        } else {
          player.setPlaybackRate(decision.playbackRate);
        }
        if (player.getPlayerState() !== window.YT?.PlayerState.PLAYING) {
          player.playVideo();
        }
      } else {
        player.setPlaybackRate(1);
        if (Math.abs(expectedSec - actual) > 0.35) {
          player.seekTo(expectedSec, true);
        }
        player.pauseVideo();
      }
    } catch {
      // Player might still be initializing
    }
  }, [playerReady, playback, audioUnlocked]);

  // Periodic drift correction every 2.5 seconds (strictly follows <300ms / 300ms-2s / >2s rules)
  useEffect(() => {
    if (!playerReady || !audioUnlocked) return;

    const interval = window.setInterval(() => {
      const player = playerRef.current;
      const current = playbackRef.current;
      if (!player || !current.currentTrack || !audioUnlockedRef.current) return;

      try {
        const state = player.getPlayerState();
        const YTState = window.YT?.PlayerState;
        // Do not fight YouTube while buffering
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
    }, 2500);

    return () => window.clearInterval(interval);
  }, [playerReady, audioUnlocked]);

  const handleTapJoin = () => {
    onUnlockAudio();
    const player = playerRef.current;
    const current = playbackRef.current;
    if (player && current.currentTrack) {
      try {
        const expected = computeExpectedPositionSec({
          isPlaying: current.isPlaying,
          positionAtTimestamp: current.positionAtTimestamp,
          serverTimestamp: current.serverTimestamp,
          estimatedServerNowMs: callbacksRef.current.getEstimatedServerNowMs(),
          durationSec: current.currentTrack.durationSec,
        });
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

  const currentTrack = playback.currentTrack;
  const hasTrack = Boolean(currentTrack);
  const showVideoSurface = shouldShowVideoSurface(viewMode, hasTrack);
  const showAudioStage = shouldShowAudioArtworkStage(viewMode, hasTrack);
  const showLyricsStage = shouldShowLyricsStage(viewMode, hasTrack);
  const isActivelyPlaying = hasTrack && playback.isPlaying && audioUnlocked;

  return (
    <div
      data-testid="player-stage"
      data-player-mode={viewMode}
      className={`relative w-full overflow-hidden rounded-xl bg-[#0B0E14] ${
        viewMode === 'video'
          ? 'aspect-video'
          : viewMode === 'lyrics'
          ? 'h-[320px] sm:h-[368px]'
          : 'h-[236px] sm:h-[268px]'
      }`}
    >
      {/* Official YouTube IFrame Player mount — kept mounted across Audio/Video/Lyrics switches for zero-gap playback */}
      <div
        ref={containerRef}
        data-testid="youtube-iframe-host"
        aria-hidden={!showVideoSurface}
        className={`h-full w-full transition-opacity duration-200 ${
          showVideoSurface ? 'opacity-100' : 'pointer-events-none opacity-0'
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
                    ? 'Playing audio'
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
              : 'Unlocks browser audio and syncs straight to the room’s live position.'}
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
