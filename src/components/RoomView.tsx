import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ArrowLeft,
  Headphones,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  UserPlus,
  Users,
  Video,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import { primeAudioElementInGesture } from '../lib/backgroundAudio';
import { isLocalFileMediaId, isUploadedMediaId } from '../shared/directMedia';
import { summarizeRoomLikeStats, summarizeTrackLikes } from '../shared/likesAndInvites';
import {
  MEDIA_QUALITY_STORAGE_KEY,
  parseMediaQualityPreference,
  type MediaQualityPreference,
} from '../shared/mediaQuality';
import {
  getPlayerViewModeSummary,
  parsePlayerViewMode,
  PLAYER_VIEW_MODE_STORAGE_KEY,
  toggleLyricsViewMode,
  togglePlayerViewMode,
  type PlayerViewMode,
} from '../shared/playerViewMode';
import { resolveClientPresence, type PresenceSnapshot } from '../shared/presence';
import { computeExpectedPositionSec, formatDuration } from '../shared/sync';
import { getSpecialReaction } from '../shared/validation';
import type {
  AuthUser,
  AutoplayConfig,
  ChatLyricTag,
  ControlMode,
  PlaylistImportProgress,
  ReactionEvent,
  RepeatMode,
  RoomFullState,
  RoomJoinRequest,
  Track,
} from '../shared/types';
import { AddMusicModal } from './AddMusicModal';
import { AutoplaySettingsModal } from './AutoplaySettingsModal';
import { ChatPanel } from './ChatPanel';
import { InviteRoomModal } from './InviteRoomModal';
import { ListenersPanel } from './ListenersPanel';
import { PlaybackControlsPopover } from './PlaybackControlsPopover';
import { QueuePanel } from './QueuePanel';
import { EmojiGlyph } from './EmojiGlyph';
import { ReactionPicker } from './ReactionPicker';
import { getReactionBurstVisuals, getSpecialReactionTheme } from './reactionStyles';
import { RenameRoomModal } from './RenameRoomModal';
import { SendToRoomModal } from './SendToRoomModal';
import { YouTubeSyncPlayer } from './YouTubeSyncPlayer';

const DESKTOP_REACTION_LANES = [
  'right-6 reaction-sway-left',
  'left-8 reaction-sway-right',
  'right-44 reaction-sway-mid',
  'left-44 reaction-sway-left',
  'right-80 reaction-sway-right',
  'left-80 reaction-sway-mid',
] as const;

const MOBILE_REACTION_LANES = [
  'right-2 reaction-sway-left',
  'right-28 reaction-sway-right',
  'right-14 reaction-sway-mid',
] as const;

function reactionLaneIndex(id: string, totalLanes: number): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return hash % totalLanes;
}

interface RoomViewProps {
  user: AuthUser;
  room: RoomFullState;
  reactions: ReactionEvent[];
  importProgress: PlaylistImportProgress | null;
  getEstimatedServerNowMs: () => number;
  onLeaveRoom: () => void;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (positionSec: number) => void;
  onChangePlaybackRate: (playbackRate: number) => void;
  onSkip: () => void;
  onTrackEnded: (trackId: string) => void;
  onEmbedError: (trackId: string) => void;
  onDurationDiscovered: (trackId: string, durationSec: number) => void;
  onPlayQueueItemNow: (trackId: string) => void;
  onRemoveQueueItem: (trackId: string) => void;
  onReorderQueue: (fromIndex: number, toIndex: number) => void;
  onPlayHistoryItem: (historyId: number) => void;
  onQueueHistoryItem: (historyId: number) => void;
  onRemoveHistoryItem: (historyId: number) => void;
  onClearHistory: () => void;
  onCycleRepeat: (nextMode: RepeatMode) => void;
  onToggleShuffle: (enabled: boolean) => void;
  onChangeControlMode: (mode: ControlMode) => void;
  togglingAllTimeHistory?: boolean;
  onToggleAllTimeHistory?: (enabled: boolean) => void;
  onChangeMemberRole: (targetUserId: number, role: 'dj' | 'listener') => void;
  onKickMember: (targetUserId: number) => void;
  onSendChat: (body: string, replyToId?: string, lyricTag?: ChatLyricTag | null) => void;
  onEditChat: (messageId: string, body: string) => void;
  onDeleteChat: (messageId: string) => void;
  loadingOlderChat?: boolean;
  onLoadOlderChat?: () => void;
  onSendReaction: (emoji: string) => void;
  onPresenceChange: (presence: PresenceSnapshot) => void;
  autoplayLoading: boolean;
  onUpdateAutoplay: (patch: Partial<AutoplayConfig>) => void;
  onDislikeTrack: (trackId: string, blockArtist?: boolean) => void;
  onToggleLikeTrack: (track: Pick<Track, 'youtubeId' | 'title' | 'artist' | 'durationSec'>) => void;
  joinRequests: RoomJoinRequest[];
  onApproveJoinRequest: (request: RoomJoinRequest) => void;
  onDeclineJoinRequest: (request: RoomJoinRequest) => void;
  notificationSoundEnabled: boolean;
  onToggleNotificationSound: () => void;
  onRenameRoom: (name: string) => Promise<void>;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

type SideTab = 'queue' | 'chat' | 'listeners';
type MobileTab = 'player' | 'queue' | 'chat' | 'listeners';

export function RoomView({
  user,
  room,
  reactions,
  importProgress,
  getEstimatedServerNowMs,
  onLeaveRoom,
  onPlay,
  onPause,
  onSeek,
  onChangePlaybackRate,
  onSkip,
  onTrackEnded,
  onEmbedError,
  onDurationDiscovered,
  onPlayQueueItemNow,
  onRemoveQueueItem,
  onReorderQueue,
  onPlayHistoryItem,
  onQueueHistoryItem,
  onRemoveHistoryItem,
  onClearHistory,
  onCycleRepeat,
  onToggleShuffle,
  onChangeControlMode,
  togglingAllTimeHistory,
  onToggleAllTimeHistory,
  onChangeMemberRole,
  onKickMember,
  onSendChat,
  onEditChat,
  onDeleteChat,
  loadingOlderChat = false,
  onLoadOlderChat,
  onSendReaction,
  onPresenceChange,
  autoplayLoading,
  onUpdateAutoplay,
  onDislikeTrack,
  onToggleLikeTrack,
  joinRequests,
  onApproveJoinRequest,
  onDeclineJoinRequest,
  notificationSoundEnabled,
  onToggleNotificationSound,
  onRenameRoom,
  onNotify,
}: RoomViewProps) {
  const { resolveName } = useNicknames();
  const [sideTab, setSideTab] = useState<SideTab>('queue');
  const [mobileTab, setMobileTab] = useState<MobileTab>('player');
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  const [showAddModal, setShowAddModal] = useState(false);
  const [showAutoplayModal, setShowAutoplayModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showRenameRoomModal, setShowRenameRoomModal] = useState(false);
  const [sendToRoomTrack, setSendToRoomTrack] = useState<Pick<
    Track,
    'youtubeId' | 'title' | 'artist' | 'durationSec' | 'thumbnailUrl'
  > | null>(null);
  const [pendingLyricTag, setPendingLyricTag] = useState<ChatLyricTag | null>(null);
  const lastSentPresenceRef = useRef<string | null>(null);
  const onPresenceChangeRef = useRef(onPresenceChange);
  onPresenceChangeRef.current = onPresenceChange;

  // Per-user local volume, player display mode (audio-only vs video), & autoplay unlock
  const [volume, setVolume] = useState<number>(() => {
    const saved = window.localStorage.getItem('pulseroom-volume');
    const parsed = saved ? Number.parseInt(saved, 10) : 80;
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : 80;
  });
  const [playerViewMode, setPlayerViewMode] = useState<PlayerViewMode>(() => {
    try {
      return parsePlayerViewMode(window.localStorage.getItem(PLAYER_VIEW_MODE_STORAGE_KEY));
    } catch {
      return 'audio';
    }
  });
  const [quality, setQuality] = useState<MediaQualityPreference>(() => {
    try {
      return parseMediaQualityPreference(window.localStorage.getItem(MEDIA_QUALITY_STORAGE_KEY));
    } catch {
      return 'auto';
    }
  });
  const [qualityStatus, setQualityStatus] = useState<{
    activeLabel: string | null;
    fallbackNote: string | null;
  }>({ activeLabel: null, fallbackNote: null });
  const [muted, setMuted] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [theaterMode, setTheaterMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('pulseroom-theater-mode') === '1';
    } catch {
      return false;
    }
  });

  // Smooth local seek bar display derived from server clock
  const [displayPos, setDisplayPos] = useState(0);
  const [draggingSeek, setDraggingSeek] = useState<number | null>(null);

  const canControl = useMemo(() => {
    if (room.myRole === 'host' || room.myRole === 'dj') return true;
    return room.controlMode === 'everyone';
  }, [room.myRole, room.controlMode]);

  const canManage = room.myRole === 'host' || user.role === 'admin';
  const currentTrack = room.playback.currentTrack;
  const lastAutoVideoTrackIdRef = useRef<string | null>(null);

  // Automatically reveal Video mode when a direct video URL (e.g. .mp4/.webm) starts playing
  useEffect(() => {
    if (
      currentTrack &&
      currentTrack.source === 'direct' &&
      currentTrack.mediaKind !== 'audio' &&
      lastAutoVideoTrackIdRef.current !== currentTrack.id
    ) {
      lastAutoVideoTrackIdRef.current = currentTrack.id;
      setPlayerViewMode('video');
    }
  }, [currentTrack?.id, currentTrack?.source, currentTrack?.mediaKind]);

  useEffect(() => {
    try {
      window.localStorage.setItem('pulseroom-volume', String(volume));
    } catch {
      // ignore
    }
  }, [volume]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PLAYER_VIEW_MODE_STORAGE_KEY, playerViewMode);
    } catch {
      // ignore
    }
  }, [playerViewMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MEDIA_QUALITY_STORAGE_KEY, quality);
    } catch {
      // ignore
    }
  }, [quality]);

  useEffect(() => {
    try {
      window.localStorage.setItem('pulseroom-theater-mode', theaterMode ? '1' : '0');
    } catch {
      // ignore
    }
  }, [theaterMode]);

  // Track responsive breakpoint so we know accurately whether Chat is visible on screen
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const syncBreakpoint = () => setIsDesktop(mq.matches);
    syncBreakpoint();
    mq.addEventListener('change', syncBreakpoint);
    return () => mq.removeEventListener('change', syncBreakpoint);
  }, []);

  const isChatOpen = isDesktop ? sideTab === 'chat' : mobileTab === 'chat';

  // Report live foreground tab visibility, active chat presence, and audio-joined status to the room
  useEffect(() => {
    const publishPresence = () => {
      const next = resolveClientPresence({
        visibilityState: document.visibilityState,
        isChatOpen,
        audioJoined: audioUnlocked,
      });
      const key = `${room.code}:${next.tabActive ? 1 : 0}:${next.inChat ? 1 : 0}:${next.audioJoined ? 1 : 0}`;
      if (lastSentPresenceRef.current === key) return;
      lastSentPresenceRef.current = key;
      onPresenceChangeRef.current(next);
    };

    const handlePageHide = () => {
      const key = `${room.code}:0:0:${audioUnlocked ? 1 : 0}`;
      if (lastSentPresenceRef.current === key) return;
      lastSentPresenceRef.current = key;
      onPresenceChangeRef.current({
        tabActive: false,
        inChat: false,
        audioJoined: audioUnlocked,
      });
    };

    publishPresence();
    document.addEventListener('visibilitychange', publishPresence);
    window.addEventListener('focus', publishPresence);
    window.addEventListener('pageshow', publishPresence);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      document.removeEventListener('visibilitychange', publishPresence);
      window.removeEventListener('focus', publishPresence);
      window.removeEventListener('pageshow', publishPresence);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [room.code, isChatOpen, audioUnlocked]);

  // Update seek bar readout every 250ms purely in client UI (never writes to DB)
  useEffect(() => {
    const computeNow = () => {
      if (!room.playback.currentTrack) {
        setDisplayPos(0);
        return;
      }
      const pos = computeExpectedPositionSec({
        isPlaying: room.playback.isPlaying,
        positionAtTimestamp: room.playback.positionAtTimestamp,
        serverTimestamp: room.playback.serverTimestamp,
        estimatedServerNowMs: getEstimatedServerNowMs(),
        durationSec: room.playback.currentTrack.durationSec,
        playbackRate: room.playback.playbackRate,
      });
      setDisplayPos(pos);
    };

    computeNow();
    const timer = window.setInterval(computeNow, 250);
    return () => window.clearInterval(timer);
  }, [room.playback, getEstimatedServerNowMs]);

  // Keyboard shortcuts: Space = Play/Pause, N = Next track, V = Toggle Audio/Video
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (showAddModal || showInviteModal || showAutoplayModal || showRenameRoomModal) return;

      if ((e.key === 'v' || e.key === 'V') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setPlayerViewMode((prev) => togglePlayerViewMode(prev));
        return;
      }

      if ((e.key === 'l' || e.key === 'L') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setPlayerViewMode((prev) => toggleLyricsViewMode(prev));
        return;
      }

      if ((e.key === 't' || e.key === 'T') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setTheaterMode((prev) => !prev);
        return;
      }

      if (!canControl) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (room.playback.isPlaying) {
          onPause();
        } else {
          setAudioUnlocked(true);
          onPlay();
        }
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        onSkip();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canControl,
    showAddModal,
    showInviteModal,
    showAutoplayModal,
    showRenameRoomModal,
    room.playback.isPlaying,
    onPlay,
    onPause,
    onSkip,
  ]);

  const currentTrackLikes = useMemo(
    () =>
      summarizeTrackLikes(
        room.likes ?? [],
        currentTrack?.youtubeId ?? '',
        user.id
      ),
    [room.likes, currentTrack, user.id]
  );

  const roomLikeStats = useMemo(
    () => summarizeRoomLikeStats(room.likes ?? []),
    [room.likes]
  );

  const nextRepeatMode = (): RepeatMode => {
    if (room.playback.repeatMode === 'off') return 'all';
    if (room.playback.repeatMode === 'all') return 'one';
    return 'off';
  };

  const durationSec = currentTrack?.durationSec || 0;
  const effectiveSeekVal = draggingSeek !== null ? draggingSeek : displayPos;

  return (
    <main className="mx-auto max-w-[1680px] px-2.5 pb-20 pt-3 sm:px-5 lg:pb-6 lg:pt-5">
      {/* Room Header Strip */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room and return to lobby"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-300 dark:hover:bg-[#1A202E]"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1
                data-testid="room-header-name"
                className="truncate font-display text-lg font-bold text-slate-900 sm:text-xl dark:text-slate-100"
              >
                {room.name}
              </h1>
              {canManage && (
                <button
                  type="button"
                  data-testid="room-rename-btn"
                  onClick={() => setShowRenameRoomModal(true)}
                  aria-label="Rename room"
                  title="Rename room"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-orange-600 dark:text-slate-500 dark:hover:bg-[#1E2636] dark:hover:text-orange-400"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                {room.code}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {room.listeners.length} {room.listeners.length === 1 ? 'listener' : 'listeners'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">Your role: {room.myRole}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {canManage && (
            <button
              type="button"
              data-testid="open-invite-modal-btn"
              onClick={() => setShowInviteModal(true)}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1A202E]"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Invite
            </button>
          )}

          {canControl && (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-orange-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-orange-500"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add music
            </button>
          )}
        </div>
      </div>

      {/* Main 2-Column Studio Grid on Desktop (or Cinema Theater Stack), Tabbed Views on Mobile */}
      <div
        className={`grid gap-4 lg:gap-5 ${
          theaterMode
            ? 'lg:grid-cols-1'
            : 'lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_400px] lg:items-stretch'
        }`}
      >
        {/* Left / Main: Now Playing Stage & Controls */}
        <section
          aria-label="Now playing"
          className={`min-w-0 ${mobileTab === 'player' ? 'block' : 'hidden lg:block'}`}
        >
          <div className="h-full rounded-2xl border border-slate-200 bg-white p-2.5 sm:p-4 dark:border-[#242C3D] dark:bg-[#131822]">
            {/* Player Display Mode Toolbar (Audio / Video / Lyrics + Theater Expand) */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                  {getPlayerViewModeSummary(playerViewMode).label}
                </span>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                <span className="hidden truncate sm:inline">
                  {playerViewMode === 'video' && currentTrack?.source === 'direct'
                    ? isLocalFileMediaId(currentTrack.youtubeId)
                      ? 'Synced local movie'
                      : isUploadedMediaId(currentTrack.youtubeId)
                        ? 'Playing uploaded video'
                        : 'Showing direct video'
                    : getPlayerViewModeSummary(playerViewMode).helper}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  data-testid="toggle-theater-view-btn"
                  aria-pressed={theaterMode}
                  onClick={() => setTheaterMode((prev) => !prev)}
                  title={theaterMode ? 'Return to split view (T)' : 'Expand video viewing area (T)'}
                  className={`hidden h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold transition-colors lg:inline-flex ${
                    theaterMode
                      ? 'border-orange-500/40 bg-orange-500/15 text-orange-600 hover:bg-orange-500/20 dark:text-orange-400'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
                  }`}
                >
                  {theaterMode ? (
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{theaterMode ? 'Split view' : 'Expand'}</span>
                </button>

                <div
                  role="group"
                  aria-label="Player display mode"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-xl border border-slate-200/80 bg-slate-100 p-1 dark:border-[#242C3D] dark:bg-[#0B0E14]"
                >
                  <button
                    type="button"
                    data-testid="player-mode-audio"
                    aria-pressed={playerViewMode === 'audio'}
                    onClick={() => setPlayerViewMode('audio')}
                    title="Play audio without showing video (V)"
                    className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors sm:h-8 sm:px-3 ${
                      playerViewMode === 'audio'
                        ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/70 dark:bg-[#232C3F] dark:text-white dark:ring-white/10'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    <Headphones
                      className={`h-3.5 w-3.5 ${
                        playerViewMode === 'audio' ? 'text-orange-600 dark:text-orange-400' : ''
                      }`}
                      aria-hidden="true"
                    />
                    Audio
                  </button>
                  <button
                    type="button"
                    data-testid="player-mode-video"
                    aria-pressed={playerViewMode === 'video'}
                    onClick={() => setPlayerViewMode('video')}
                    title="Show YouTube video (V)"
                    className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors sm:h-8 sm:px-3 ${
                      playerViewMode === 'video'
                        ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/70 dark:bg-[#232C3F] dark:text-white dark:ring-white/10'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    <Video
                      className={`h-3.5 w-3.5 ${
                        playerViewMode === 'video' ? 'text-orange-600 dark:text-orange-400' : ''
                      }`}
                      aria-hidden="true"
                    />
                    Video
                  </button>
                  <button
                    type="button"
                    data-testid="player-mode-lyrics"
                    aria-pressed={playerViewMode === 'lyrics'}
                    onClick={() => setPlayerViewMode('lyrics')}
                    title="Show song lyrics and tag verses in chat (L)"
                    className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors sm:h-8 sm:px-3 ${
                      playerViewMode === 'lyrics'
                        ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/70 dark:bg-[#232C3F] dark:text-white dark:ring-white/10'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    <AlignLeft
                      className={`h-3.5 w-3.5 ${
                        playerViewMode === 'lyrics' ? 'text-orange-600 dark:text-orange-400' : ''
                      }`}
                      aria-hidden="true"
                    />
                    Lyrics
                  </button>
                </div>
              </div>
            </div>

            {/* Video / Audio / Lyrics Stage + Floating Emoji Reactions */}
            <div className="relative">
              <YouTubeSyncPlayer
                roomName={room.name}
                playback={room.playback}
                viewMode={playerViewMode}
                theaterMode={theaterMode}
                displayPosSec={effectiveSeekVal}
                canSeek={canControl}
                volume={volume}
                muted={muted}
                quality={quality}
                audioUnlocked={audioUnlocked}
                getEstimatedServerNowMs={getEstimatedServerNowMs}
                onUnlockAudio={() => setAudioUnlocked(true)}
                onPlay={onPlay}
                onPause={onPause}
                onSkip={onSkip}
                onTrackEnded={onTrackEnded}
                onEmbedError={onEmbedError}
                onDurationDiscovered={onDurationDiscovered}
                onSeekToTimestamp={onSeek}
                onQualityStatusChange={setQualityStatus}
                onTagVerse={(tag) => {
                  setPendingLyricTag(tag);
                  setSideTab('chat');
                  setMobileTab('chat');
                }}
              />

              {/* Floating Reaction Bursts (Desktop: staggered lanes across full 16:9 stage) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 hidden overflow-hidden lg:block"
              >
                {reactions.map((r, idx) => {
                  const laneClass =
                    DESKTOP_REACTION_LANES[
                      (reactionLaneIndex(r.id, DESKTOP_REACTION_LANES.length) + idx) %
                        DESKTOP_REACTION_LANES.length
                    ];
                  const special = getSpecialReaction(r.emoji);
                  const visuals = getReactionBurstVisuals(r.emoji);
                  const leftParticleClass = visuals.isTearDrop
                    ? 'animate-burst-tear-left'
                    : 'animate-burst-particle-left';
                  const rightParticleClass = visuals.isTearDrop
                    ? 'animate-burst-tear-right'
                    : 'animate-burst-particle-right';
                  if (special) {
                    const theme = getSpecialReactionTheme(special.id);
                    return (
                      <div
                        key={r.id}
                        data-testid={`reaction-burst-special-${special.id}`}
                        className={`animate-reaction-float-special absolute bottom-4 flex min-w-[126px] flex-col items-center rounded-2xl border px-3.5 py-2.5 text-center text-white backdrop-blur-md ${theme.burstCardClass} ${laneClass}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`animate-burst-ring pointer-events-none absolute -inset-1 rounded-2xl border-2 ${visuals.ringClass}`}
                        />
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute left-2 top-1 leading-none ${leftParticleClass}`}
                        >
                          <EmojiGlyph emoji={special.accentEmoji} className="h-3.5 w-3.5" decorative />
                        </span>
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute right-2 top-1 leading-none ${rightParticleClass}`}
                        >
                          <EmojiGlyph emoji={visuals.rightParticle} className="h-3.5 w-3.5" decorative />
                        </span>
                        {r.comboCount && r.comboCount >= 2 && (
                          <span className={`absolute -right-2 -top-2 rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow-sm tabular-nums ${theme.burstBadgeClass}`}>
                            ×{r.comboCount}
                          </span>
                        )}
                        <div className="relative flex items-center gap-1.5 leading-none drop-shadow-sm">
                          <span className={visuals.heroAnimClass}>
                            <EmojiGlyph emoji={special.emoji} className="h-6 w-6" decorative />
                          </span>
                          <EmojiGlyph emoji={special.accentEmoji} className="h-5 w-5" decorative />
                        </div>
                        <span className="mt-1 font-display text-xs font-bold tracking-wide text-white drop-shadow-sm">
                          {special.label}
                        </span>
                        <span className="mt-0.5 max-w-[116px] truncate text-[10px] font-medium text-white/90">
                          {r.username}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={r.id}
                      data-testid="reaction-burst"
                      className={`animate-reaction-float absolute bottom-4 flex flex-col items-center rounded-2xl border px-3 py-2 text-center backdrop-blur-md ${
                        visuals.cardClass || 'border-white/15 bg-slate-950/85 shadow-xl'
                      } ${laneClass}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`animate-burst-ring pointer-events-none absolute inset-0 rounded-2xl border-2 ${visuals.ringClass}`}
                      />
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute left-1 top-1 leading-none ${leftParticleClass}`}
                      >
                        <EmojiGlyph emoji={visuals.leftParticle} className="h-3 w-3" decorative />
                      </span>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute right-1 top-1 leading-none ${rightParticleClass}`}
                      >
                        <EmojiGlyph emoji={visuals.rightParticle} className="h-3 w-3" decorative />
                      </span>
                      {r.comboCount && r.comboCount >= 2 && (
                        <span className="absolute -right-2 -top-2 rounded-full bg-orange-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white shadow-sm tabular-nums">
                          ×{r.comboCount}
                        </span>
                      )}
                      <span className={`relative leading-none drop-shadow-sm ${visuals.heroAnimClass}`}>
                        <EmojiGlyph emoji={r.emoji} className="h-7 w-7" decorative />
                      </span>
                      <span className="mt-1 max-w-[96px] truncate text-[10px] font-medium text-slate-100">
                        {r.username}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Track Metadata */}
            <div className="mt-4 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="truncate font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {currentTrack
                    ? currentTrack.title
                    : autoplayLoading
                    ? 'Finding next track...'
                    : 'Ready to play'}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    {currentTrack
                      ? currentTrack.artist
                      : autoplayLoading
                      ? 'Autoplay is picking from your history'
                      : 'Add a link or search YouTube'}
                  </span>
                  {currentTrack && !currentTrack.autoplay && (() => {
                    const queuedBy = resolveName(
                      currentTrack.addedByUserId,
                      currentTrack.addedByUsername
                    );
                    return (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          title={queuedBy.isCustom ? `@${currentTrack.addedByUsername}` : undefined}
                        >
                          Queued by {queuedBy.displayName}
                        </span>
                      </>
                    );
                  })()}
                  {currentTrack?.autoplay && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="autoplay-track-badge"
                        className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400"
                      >
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        {currentTrack.autoplayReason || 'Autoplay'}
                      </span>
                    </>
                  )}
                  {currentTrack?.source === 'spotify' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        Playing via YouTube
                      </span>
                    </>
                  )}
                  {currentTrack?.source === 'direct' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="direct-media-badge"
                        className={`font-medium ${
                          isLocalFileMediaId(currentTrack.youtubeId) ||
                          isUploadedMediaId(currentTrack.youtubeId)
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        {isLocalFileMediaId(currentTrack.youtubeId)
                          ? 'Local file sync'
                          : isUploadedMediaId(currentTrack.youtubeId)
                            ? currentTrack.mediaKind === 'audio'
                              ? 'Uploaded audio'
                              : 'Uploaded video'
                            : currentTrack.mediaKind === 'audio'
                              ? 'Direct audio'
                              : 'Direct video'}
                      </span>
                    </>
                  )}
                  {currentTrack && currentTrackLikes.label && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="current-track-likes-label"
                        className="font-medium text-rose-600 dark:text-rose-400"
                      >
                        {currentTrackLikes.label}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {currentTrack && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="current-track-like-btn"
                    aria-pressed={currentTrackLikes.likedByMe}
                    aria-label={
                      currentTrackLikes.likedByMe
                        ? `Unlike ${currentTrack.title}`
                        : `Like ${currentTrack.title}`
                    }
                    onClick={() =>
                      onToggleLikeTrack({
                        youtubeId: currentTrack.youtubeId,
                        title: currentTrack.title,
                        artist: currentTrack.artist,
                        durationSec: currentTrack.durationSec,
                      })
                    }
                    title={
                      currentTrackLikes.label ||
                      'Like this song individually so Autoplay learns your taste'
                    }
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium tabular-nums transition-colors ${
                      currentTrackLikes.likedByMe
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15 dark:text-rose-400'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-300'
                    }`}
                  >
                    <Heart
                      className={`h-3.5 w-3.5 ${currentTrackLikes.likedByMe ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{currentTrackLikes.count > 0 ? currentTrackLikes.count : 'Like'}</span>
                  </button>

                  {currentTrack.autoplay && canControl && (
                    <button
                      type="button"
                      data-testid="autoplay-dislike-btn"
                      disabled={autoplayLoading}
                      onClick={() => onDislikeTrack(currentTrack.id)}
                      title="Skip this autoplayed song and steer Autoplay away from similar tracks"
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                    >
                      <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Not interested</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Seek Bar */}
            <div className="mt-5">
              <label htmlFor="room-seek-slider" className="sr-only">
                Playback position
              </label>
              <input
                id="room-seek-slider"
                type="range"
                min={0}
                max={durationSec > 0 ? durationSec : 100}
                step={1}
                disabled={!currentTrack || !canControl || durationSec === 0}
                value={
                  durationSec > 0
                    ? Math.min(durationSec, Math.floor(effectiveSeekVal))
                    : 0
                }
                onChange={(e) => setDraggingSeek(Number(e.target.value))}
                onMouseUp={() => {
                  if (draggingSeek !== null) {
                    onSeek(draggingSeek);
                    setDraggingSeek(null);
                  }
                }}
                onTouchEnd={() => {
                  if (draggingSeek !== null) {
                    onSeek(draggingSeek);
                    setDraggingSeek(null);
                  }
                }}
                onKeyUp={(e) => {
                  if (
                    draggingSeek !== null &&
                    (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                  ) {
                    onSeek(draggingSeek);
                    setDraggingSeek(null);
                  }
                }}
                className="h-2 w-full cursor-pointer accent-orange-600 disabled:cursor-default disabled:opacity-60"
              />
              <div className="mt-1 flex items-center justify-between font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                <span>{formatDuration(effectiveSeekVal)}</span>
                <span>{durationSec > 0 ? formatDuration(durationSec) : '--:--'}</span>
              </div>
            </div>

            {/* Transport Controls + Local Volume */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4 dark:border-[#1E2636]">
              {/* Playback Controls */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => onToggleShuffle(!room.playback.shuffleEnabled)}
                  aria-label={room.playback.shuffleEnabled ? 'Disable shuffle' : 'Enable shuffle'}
                  aria-pressed={room.playback.shuffleEnabled}
                  title="Shuffle"
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors disabled:opacity-40 ${
                    room.playback.shuffleEnabled
                      ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
                  }`}
                >
                  <Shuffle className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  disabled={!canControl || (!currentTrack && room.playback.queue.length === 0)}
                  onClick={() => {
                    if (room.playback.isPlaying) {
                      onPause();
                    } else {
                      primeAudioElementInGesture(
                        document.querySelector<HTMLAudioElement>('[data-testid="native-audio-player"]')
                      );
                      setAudioUnlocked(true);
                      onPlay();
                    }
                  }}
                  aria-label={room.playback.isPlaying ? 'Pause playback' : 'Play playback'}
                  title="Play / Pause (Space)"
                  className="flex h-12 w-12 items-center justify-center rounded-xl bg-orange-600 text-white transition-colors hover:bg-orange-500 disabled:opacity-40"
                >
                  {room.playback.isPlaying ? (
                    <Pause className="h-5 w-5" />
                  ) : (
                    <Play className="h-5 w-5 translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={!canControl || (!currentTrack && room.playback.queue.length === 0)}
                  onClick={onSkip}
                  aria-label="Skip to next track"
                  title="Next track (N)"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100"
                >
                  <SkipForward className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => onCycleRepeat(nextRepeatMode())}
                  aria-label={`Repeat mode: ${room.playback.repeatMode}`}
                  title={`Repeat: ${room.playback.repeatMode}`}
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors disabled:opacity-40 ${
                    room.playback.repeatMode !== 'off'
                      ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
                  }`}
                >
                  {room.playback.repeatMode === 'one' ? (
                    <Repeat1 className="h-4 w-4" />
                  ) : (
                    <Repeat className="h-4 w-4" />
                  )}
                </button>

                <span
                  aria-hidden="true"
                  className="mx-1 h-5 w-px bg-slate-200 dark:bg-[#242C3D]"
                />

                <button
                  type="button"
                  data-testid="autoplay-toggle"
                  disabled={!canControl}
                  onClick={() => onUpdateAutoplay({ enabled: !room.autoplay.enabled })}
                  aria-pressed={room.autoplay.enabled}
                  aria-label={room.autoplay.enabled ? 'Disable Autoplay' : 'Enable Autoplay'}
                  title={
                    room.autoplay.enabled
                      ? `Autoplay on (${room.autoplay.mode === 'similar' ? 'Similar vibe' : room.autoplay.mode === 'discovery' ? 'Explore new' : room.autoplay.mode === 'liked' ? 'Liked songs' : 'History favorites'}) — click to turn off`
                      : 'Turn on Autoplay to play music automatically from room history'
                  }
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                    room.autoplay.enabled
                      ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
                  }`}
                >
                  {autoplayLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">Autoplay</span>
                </button>

                <button
                  type="button"
                  data-testid="autoplay-settings-btn"
                  onClick={() => setShowAutoplayModal(true)}
                  aria-label="Customize Autoplay settings"
                  title="Customize Autoplay"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100"
                >
                  <SlidersHorizontal className="h-4 w-4" />
                </button>
              </div>

              {/* Speed, Quality & Independent Per-User Local Volume */}
              <div className="flex flex-wrap items-center gap-2">
                <PlaybackControlsPopover
                  playbackRate={room.playback.playbackRate ?? 1}
                  canControl={canControl}
                  isYouTubeVideoMode={playerViewMode === 'video' && currentTrack?.source !== 'direct'}
                  quality={quality}
                  activeQualityLabel={qualityStatus.activeLabel}
                  qualityFallbackNote={qualityStatus.fallbackNote}
                  onChangePlaybackRate={onChangePlaybackRate}
                  onChangeQuality={setQuality}
                />

                <span
                  aria-hidden="true"
                  className="hidden h-5 w-px bg-slate-200 sm:inline-block dark:bg-[#242C3D]"
                />

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    aria-label={muted ? 'Unmute local audio' : 'Mute local audio'}
                    className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1A202E]"
                  >
                    {muted || volume === 0 ? (
                      <VolumeX className="h-4 w-4" />
                    ) : (
                      <Volume2 className="h-4 w-4" />
                    )}
                  </button>
                  <label htmlFor="local-volume-slider" className="sr-only">
                    Local volume
                  </label>
                  <input
                    id="local-volume-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : volume}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setVolume(next);
                      if (next > 0 && muted) setMuted(false);
                    }}
                    className="h-1.5 w-24 cursor-pointer accent-orange-600 sm:w-28"
                  />
                  <span className="w-8 text-right font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {muted ? 0 : volume}%
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Reactions + Expanded Picker + Keyboard shortcuts hint */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-[#1E2636]/70">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  React
                </span>
                <ReactionPicker onSendReaction={onSendReaction} align="left" />
              </div>

              <p className="hidden text-[11px] text-slate-400 lg:block dark:text-slate-500">
                {canControl
                  ? 'Space: play/pause · N: skip · V: video · L: lyrics · T: expand'
                  : 'V: video · L: lyrics · T: expand'}
              </p>
            </div>
          </div>
        </section>

        {/* Right / Bottom: Tabbed Queue / Chat / Listeners Panel */}
        <aside
          aria-label="Room queue, chat, and listeners"
          className={`min-w-0 h-[calc(100dvh-16.5rem)] min-h-[380px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-[#242C3D] dark:bg-[#131822] ${
            theaterMode
              ? 'lg:h-[520px]'
              : 'lg:relative lg:h-auto lg:min-h-[560px]'
          } ${mobileTab !== 'player' ? 'flex' : 'hidden lg:flex'}`}
        >
          <div
            className={`flex min-h-0 flex-1 flex-col ${
              theaterMode ? '' : 'lg:absolute lg:inset-0'
            }`}
          >
            {/* Desktop Panel Tabs */}
            <div
              role="tablist"
              aria-label="Room sidebar sections"
              className="hidden grid-cols-3 border-b border-slate-200 p-1.5 lg:grid dark:border-[#1E2636]"
            >
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'queue'}
              onClick={() => setSideTab('queue')}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
                sideTab === 'queue'
                  ? 'bg-slate-100 text-slate-900 dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <ListMusic className="h-4 w-4" aria-hidden="true" />
              Queue
              <span className="font-mono text-[11px] tabular-nums opacity-75">
                {room.playback.queue.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'chat'}
              onClick={() => setSideTab('chat')}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
                sideTab === 'chat'
                  ? 'bg-slate-100 text-slate-900 dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              Chat
              <span
                data-testid="room-chat-count"
                className="font-mono text-[11px] tabular-nums opacity-75"
              >
                {Math.max(room.chat.length, room.chatTotalCount ?? 0)}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'listeners'}
              onClick={() => setSideTab('listeners')}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
                sideTab === 'listeners'
                  ? 'bg-slate-100 text-slate-900 dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              People
              <span className="font-mono text-[11px] tabular-nums opacity-75">
                {room.listeners.length}
              </span>
            </button>
          </div>

          <div className="min-h-0 flex-1">
            {(mobileTab === 'queue' || (mobileTab === 'player' && sideTab === 'queue')) && (
              <QueuePanel
                currentTrack={currentTrack}
                isPlaying={room.playback.isPlaying}
                autoPausedReason={room.playback.autoPausedReason ?? null}
                queue={room.playback.queue}
                history={room.history}
                likes={room.likes || []}
                currentUserId={user.id}
                autoplay={room.autoplay}
                autoplayLoading={autoplayLoading}
                canControl={canControl}
                onOpenAddModal={() => setShowAddModal(true)}
                onToggleAutoplay={() => onUpdateAutoplay({ enabled: !room.autoplay.enabled })}
                onOpenAutoplaySettings={() => setShowAutoplayModal(true)}
                onPlayNow={onPlayQueueItemNow}
                onRemove={onRemoveQueueItem}
                onReorder={onReorderQueue}
                onPlayHistoryItem={onPlayHistoryItem}
                onQueueHistoryItem={onQueueHistoryItem}
                onRemoveHistoryItem={onRemoveHistoryItem}
                onClearHistory={onClearHistory}
                onToggleLikeTrack={onToggleLikeTrack}
                onSendToOtherRoom={(track) => setSendToRoomTrack(track)}
              />
            )}
            {(mobileTab === 'chat' || (mobileTab === 'player' && sideTab === 'chat')) && (
              <ChatPanel
                messages={room.chat}
                hasMoreMessages={Boolean(room.chatHasMore)}
                loadingOlderMessages={loadingOlderChat}
                onLoadOlderMessages={onLoadOlderChat}
                listeners={room.listeners}
                currentUserId={user.id}
                currentUsername={user.username}
                currentGlobalRole={user.role}
                currentRoomRole={room.myRole}
                currentTrackYoutubeId={currentTrack?.youtubeId ?? null}
                canSeek={canControl}
                onSeekToTimestamp={onSeek}
                pendingLyricTag={pendingLyricTag}
                onClearLyricTag={() => setPendingLyricTag(null)}
                soundEnabled={notificationSoundEnabled}
                onToggleSound={onToggleNotificationSound}
                onSendMessage={onSendChat}
                onEditMessage={onEditChat}
                onDeleteMessage={onDeleteChat}
                onSendReaction={onSendReaction}
              />
            )}
            {(mobileTab === 'listeners' || (mobileTab === 'player' && sideTab === 'listeners')) && (
              <ListenersPanel
                listeners={room.listeners}
                offlineMembers={room.offlineMembers ?? []}
                joinRequests={joinRequests}
                currentUserId={user.id}
                isAdmin={user.role === 'admin'}
                controlMode={room.controlMode}
                storeAllTimeHistory={Boolean(room.storeAllTimeHistory)}
                togglingAllTimeHistory={togglingAllTimeHistory}
                canManage={canManage}
                onOpenInviteModal={() => setShowInviteModal(true)}
                onApproveJoinRequest={onApproveJoinRequest}
                onDeclineJoinRequest={onDeclineJoinRequest}
                onChangeControlMode={onChangeControlMode}
                onToggleAllTimeHistory={onToggleAllTimeHistory}
                onChangeMemberRole={onChangeMemberRole}
                onKickMember={onKickMember}
              />
            )}
            </div>
          </div>
        </aside>
      </div>

      {/* Mobile Bottom Thumb-Zone Navigation Bar (compact h-14, keeps sticky surfaces <15%) */}
      <nav
        aria-label="Room mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-4 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe lg:hidden dark:border-[#1E2636] dark:bg-[#0B0E14]/95"
      >
        {(
          [
            { id: 'player', label: 'Player', icon: Radio },
            { id: 'queue', label: 'Queue', icon: ListMusic },
            { id: 'chat', label: 'Chat', icon: MessageSquare },
            { id: 'listeners', label: 'People', icon: Users },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = mobileTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setMobileTab(item.id);
                if (item.id !== 'player') setSideTab(item.id);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                active
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Floating Reaction Bursts (Mobile: staggered lanes visible over all room tabs) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed bottom-28 right-0 z-40 h-72 w-64 lg:hidden"
      >
        {reactions.map((r, idx) => {
          const laneClass =
            MOBILE_REACTION_LANES[
              (reactionLaneIndex(r.id, MOBILE_REACTION_LANES.length) + idx) %
                MOBILE_REACTION_LANES.length
            ];
          const special = getSpecialReaction(r.emoji);
          const visuals = getReactionBurstVisuals(r.emoji);
          const leftParticleClass = visuals.isTearDrop
            ? 'animate-burst-tear-left'
            : 'animate-burst-particle-left';
          const rightParticleClass = visuals.isTearDrop
            ? 'animate-burst-tear-right'
            : 'animate-burst-particle-right';
          if (special) {
            const theme = getSpecialReactionTheme(special.id);
            return (
              <div
                key={r.id}
                data-testid={`reaction-burst-mobile-special-${special.id}`}
                className={`animate-reaction-float-special absolute bottom-0 flex min-w-[108px] flex-col items-center rounded-2xl border px-3 py-2 text-center text-white backdrop-blur-md ${theme.burstMobileCardClass} ${laneClass}`}
              >
                <span
                  aria-hidden="true"
                  className={`animate-burst-ring pointer-events-none absolute -inset-1 rounded-2xl border-2 ${visuals.ringClass}`}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-1.5 top-1 leading-none ${leftParticleClass}`}
                >
                  <EmojiGlyph emoji={special.accentEmoji} className="h-3 w-3" decorative />
                </span>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute right-1.5 top-1 leading-none ${rightParticleClass}`}
                >
                  <EmojiGlyph emoji={visuals.rightParticle} className="h-3 w-3" decorative />
                </span>
                {r.comboCount && r.comboCount >= 2 && (
                  <span className={`absolute -right-2 -top-2 rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow-sm tabular-nums ${theme.burstBadgeClass}`}>
                    ×{r.comboCount}
                  </span>
                )}
                <div className="relative flex items-center gap-1 leading-none">
                  <span className={visuals.heroAnimClass}>
                    <EmojiGlyph emoji={special.emoji} className="h-5 w-5" decorative />
                  </span>
                  <EmojiGlyph emoji={special.accentEmoji} className="h-4 w-4" decorative />
                </div>
                <span className="mt-1 font-display text-[11px] font-bold tracking-wide text-white">
                  {special.label}
                </span>
                <span className="mt-0.5 max-w-[96px] truncate text-[10px] font-medium text-white/90">
                  {r.username}
                </span>
              </div>
            );
          }
          return (
            <div
              key={r.id}
              data-testid="reaction-burst-mobile"
              className={`animate-reaction-float absolute bottom-0 flex flex-col items-center rounded-2xl border px-2.5 py-1.5 text-center backdrop-blur-md ${
                visuals.cardClass || 'border-white/15 bg-slate-950/85 shadow-xl'
              } ${laneClass}`}
            >
              <span
                aria-hidden="true"
                className={`animate-burst-ring pointer-events-none absolute inset-0 rounded-2xl border-2 ${visuals.ringClass}`}
              />
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute left-1 top-1 leading-none ${leftParticleClass}`}
              >
                <EmojiGlyph emoji={visuals.leftParticle} className="h-3 w-3" decorative />
              </span>
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute right-1 top-1 leading-none ${rightParticleClass}`}
              >
                <EmojiGlyph emoji={visuals.rightParticle} className="h-3 w-3" decorative />
              </span>
              {r.comboCount && r.comboCount >= 2 && (
                <span className="absolute -right-2 -top-2 rounded-full bg-orange-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white shadow-sm tabular-nums">
                  ×{r.comboCount}
                </span>
              )}
              <span className={`relative leading-none ${visuals.heroAnimClass}`}>
                <EmojiGlyph emoji={r.emoji} className="h-6 w-6" decorative />
              </span>
              <span className="mt-1 max-w-[84px] truncate text-[10px] font-medium text-slate-100">
                {r.username}
              </span>
            </div>
          );
        })}
      </div>

      {/* Add Music Modal */}
      {showAddModal && (
        <AddMusicModal
          roomCode={room.code}
          roomName={room.name}
          importProgress={importProgress}
          onClose={() => setShowAddModal(false)}
          onNotify={onNotify}
        />
      )}

      {/* Send Track to Another Room Modal */}
      {sendToRoomTrack && (
        <SendToRoomModal
          currentRoomCode={room.code}
          track={sendToRoomTrack}
          onClose={() => setSendToRoomTrack(null)}
          onNotify={onNotify}
        />
      )}

      {/* Customize Autoplay Modal */}
      {showAutoplayModal && (
        <AutoplaySettingsModal
          config={room.autoplay}
          historyCount={room.history.length}
          likeCount={roomLikeStats.totalLikes}
          uniqueLikers={roomLikeStats.uniqueLikers}
          canControl={canControl}
          onSave={onUpdateAutoplay}
          onClose={() => setShowAutoplayModal(false)}
        />
      )}

      {/* Invite to Room Modal */}
      {showInviteModal && (
        <InviteRoomModal
          roomCode={room.code}
          roomName={room.name}
          onNotify={onNotify}
          onClose={() => setShowInviteModal(false)}
        />
      )}

      {/* Rename Room Modal */}
      {showRenameRoomModal && (
        <RenameRoomModal
          roomCode={room.code}
          currentName={room.name}
          onSave={onRenameRoom}
          onClose={() => setShowRenameRoomModal(false)}
        />
      )}
    </main>
  );
}
