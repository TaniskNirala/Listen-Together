import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Film,
  GripVertical,
  Heart,
  History,
  ListMusic,
  ListPlus,
  Loader2,
  Pause,
  Play,
  Plus,
  Radio,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import { formatDuration } from '../shared/sync';
import { isLocalFileMediaId, isUploadedMediaId } from '../shared/directMedia';
import { parseOneBasedQueuePosition } from '../shared/queueOrder';
import { summarizeTrackLikes } from '../shared/likesAndInvites';
import type {
  AutoPauseReason,
  AutoplayConfig,
  HistoryItem,
  Track,
  TrackLikeRecord,
} from '../shared/types';

interface QueuePanelProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  autoPausedReason?: AutoPauseReason | null;
  queue: Track[];
  history: HistoryItem[];
  likes: TrackLikeRecord[];
  currentUserId: number;
  autoplay: AutoplayConfig;
  autoplayLoading: boolean;
  canControl: boolean;
  onOpenAddModal: () => void;
  onToggleAutoplay: () => void;
  onOpenAutoplaySettings: () => void;
  onPlayNow: (trackId: string) => void;
  onRemove: (trackId: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onPlayHistoryItem: (historyId: number) => void;
  onQueueHistoryItem: (historyId: number) => void;
  onRemoveHistoryItem: (historyId: number) => void;
  onClearHistory: () => void;
  onToggleLikeTrack: (track: Pick<Track, 'youtubeId' | 'title' | 'artist' | 'durationSec'>) => void;
  onSendToOtherRoom?: (
    track: Pick<Track, 'youtubeId' | 'title' | 'artist' | 'durationSec' | 'thumbnailUrl'>
  ) => void;
}

export function QueuePanel({
  currentTrack,
  isPlaying,
  autoPausedReason = null,
  queue,
  history,
  likes,
  currentUserId,
  autoplay,
  autoplayLoading,
  canControl,
  onOpenAddModal,
  onToggleAutoplay,
  onOpenAutoplaySettings,
  onPlayNow,
  onRemove,
  onReorder,
  onPlayHistoryItem,
  onQueueHistoryItem,
  onRemoveHistoryItem,
  onClearHistory,
  onToggleLikeTrack,
  onSendToOtherRoom,
}: QueuePanelProps) {
  const { resolveName } = useNicknames();
  const [subTab, setSubTab] = useState<'upnext' | 'history'>('upnext');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [queuedFeedbackId, setQueuedFeedbackId] = useState<number | null>(null);
  const queuedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (queuedTimerRef.current !== null) {
        window.clearTimeout(queuedTimerRef.current);
      }
    };
  }, []);

  const handleQueueHistoryClick = (historyId: number) => {
    onQueueHistoryItem(historyId);
    setQueuedFeedbackId(historyId);
    if (queuedTimerRef.current !== null) {
      window.clearTimeout(queuedTimerRef.current);
    }
    queuedTimerRef.current = window.setTimeout(() => {
      setQueuedFeedbackId((prev) => (prev === historyId ? null : prev));
    }, 1400);
  };

  const firstAutoplayIdx = queue.findIndex((t) => Boolean(t.autoplay));
  const currentTrackLikeInfo = currentTrack
    ? summarizeTrackLikes(likes, currentTrack.youtubeId, currentUserId)
    : null;

  return (
    <div className="flex h-full flex-col">
      {/* Sub-header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#1E2636]">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-[#0B0E14]">
          <button
            type="button"
            onClick={() => setSubTab('upnext')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
              subTab === 'upnext'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <ListMusic className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Up Next</span>
            <span className="font-mono text-[11px] tabular-nums opacity-75">{queue.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('history')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
              subTab === 'history'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>History</span>
            <span className="font-mono text-[11px] tabular-nums opacity-75">{history.length}</span>
          </button>
        </div>

        {subTab === 'upnext' && canControl && (queue.length > 0 || currentTrack) && (
          <button
            type="button"
            onClick={onOpenAddModal}
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add
          </button>
        )}

        {subTab === 'history' && canControl && history.length > 0 && (
          <button
            type="button"
            data-testid="clear-history-btn"
            onClick={onClearHistory}
            title="Clear all room play history"
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-600 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-300 dark:hover:border-red-500/40 dark:hover:bg-red-950/40 dark:hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear
          </button>
        )}
      </div>

      {/* Queue List */}
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {subTab === 'upnext' ? (
          <div className="space-y-3">
            {/* Now Playing Section */}
            {currentTrack && (
              <div
                data-testid="queue-now-playing"
                className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-2.5 dark:border-orange-500/25 dark:bg-orange-500/10"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-orange-600 dark:text-orange-400">
                    {isPlaying ? (
                      <Radio className="h-3 w-3 animate-pulse" aria-hidden="true" />
                    ) : (
                      <Pause className="h-3 w-3" aria-hidden="true" />
                    )}
                    Now Playing
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {isPlaying
                      ? 'Live'
                      : autoPausedReason === 'no_audio_listeners'
                      ? 'Auto-paused'
                      : 'Paused'}
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  {currentTrack.thumbnailUrl ? (
                    <img
                      src={currentTrack.thumbnailUrl}
                      alt={currentTrack.title}
                      referrerPolicy="no-referrer"
                      className="h-10 w-14 shrink-0 rounded-lg bg-slate-200 object-cover dark:bg-[#1A202E]"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="flex h-10 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-500 dark:bg-[#1A202E] dark:text-slate-400"
                    >
                      <Film className="h-4 w-4" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {currentTrack.title}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <span className="max-w-[120px] truncate">{currentTrack.artist}</span>
                      {currentTrack.durationSec > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDuration(currentTrack.durationSec)}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      {currentTrack.autoplay ? (
                        <span className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                          <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            {currentTrack.autoplayReason || 'Autoplay'}
                          </span>
                        </span>
                      ) : (() => {
                        const addedBy = resolveName(
                          currentTrack.addedByUserId,
                          currentTrack.addedByUsername
                        );
                        return (
                          <span
                            title={addedBy.isCustom ? `@${currentTrack.addedByUsername}` : undefined}
                            className="truncate"
                          >
                            Queued by {addedBy.displayName}
                          </span>
                        );
                      })()}
                    </div>
                  </div>

                  {currentTrackLikeInfo && (
                    <button
                      type="button"
                      data-testid="queue-now-playing-like-btn"
                      aria-pressed={currentTrackLikeInfo.likedByMe}
                      aria-label={
                        currentTrackLikeInfo.likedByMe
                          ? `Unlike ${currentTrack.title}`
                          : `Like ${currentTrack.title}`
                      }
                      title={
                        currentTrackLikeInfo.label ||
                        'Like this song so Autoplay learns your taste'
                      }
                      onClick={() =>
                        onToggleLikeTrack({
                          youtubeId: currentTrack.youtubeId,
                          title: currentTrack.title,
                          artist: currentTrack.artist,
                          durationSec: currentTrack.durationSec,
                        })
                      }
                      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium tabular-nums transition-colors ${
                        currentTrackLikeInfo.likedByMe
                          ? 'text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10'
                          : 'text-slate-400 hover:bg-slate-200/70 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-rose-400'
                      }`}
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${currentTrackLikeInfo.likedByMe ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                      {currentTrackLikeInfo.count > 0 && <span>{currentTrackLikeInfo.count}</span>}
                    </button>
                  )}
                  {onSendToOtherRoom && (
                    <button
                      type="button"
                      data-testid="queue-now-playing-send-room-btn"
                      onClick={() => onSendToOtherRoom(currentTrack)}
                      aria-label={`Add ${currentTrack.title} to another room's queue`}
                      title="Add to another room's queue"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-orange-600 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-orange-400"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Up Next Queue Items or Empty State */}
            {queue.length === 0 ? (
              autoplay.enabled && autoplayLoading ? (
                <div
                  data-testid="queue-autoplay-loading"
                  className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-orange-500/30 bg-orange-500/5 px-4 py-6 text-xs text-slate-600 dark:text-slate-300"
                >
                  <Loader2 className="h-4 w-4 animate-spin text-orange-500" aria-hidden="true" />
                  <span>Finding upcoming Autoplay songs...</span>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center px-4 py-8 text-center">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    {currentTrack ? 'Nothing queued up next' : 'Queue is empty'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {autoplay.enabled
                      ? `Autoplay (${autoplay.mode === 'similar' ? 'Similar vibe' : autoplay.mode === 'discovery' ? 'Explore new' : autoplay.mode === 'liked' ? 'Liked songs' : 'History favorites'}${autoplay.moodHint ? ` · ${autoplay.moodHint}` : ''}) will queue matching songs automatically.`
                      : canControl
                      ? 'Add a YouTube link, Spotify URL, or turn on Autoplay.'
                      : 'Waiting for a DJ or host to queue the next track.'}
                  </p>
                  {canControl && (
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={onOpenAddModal}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-[#2A3347] dark:bg-[#1A202E] dark:text-slate-100 dark:hover:bg-[#242C3D]"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add track
                      </button>
                      {autoplay.enabled ? (
                        <button
                          type="button"
                          onClick={onOpenAutoplaySettings}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-orange-500/30 bg-orange-500/10 px-3.5 text-xs font-semibold text-orange-600 hover:bg-orange-500/15 dark:text-orange-400"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          Customize Autoplay
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={onToggleAutoplay}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-300 dark:hover:bg-[#1A202E]"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
                          Enable Autoplay
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            ) : (
              <div>
                {firstAutoplayIdx !== 0 && (
                  <p className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    Up Next
                  </p>
                )}

                <ul className="space-y-1">
                  {queue.map((track, idx) => {
                    const isOver = dragOverIndex === idx && dragIndex !== idx;
                    const isFirstAutoplay = idx === firstAutoplayIdx;
                    const addedBy = !track.autoplay
                      ? resolveName(track.addedByUserId, track.addedByUsername)
                      : null;

                    return (
                      <li
                        key={track.id}
                        data-testid={track.autoplay ? 'queue-autoplay-item' : 'queue-manual-item'}
                        draggable={canControl}
                        onDragStart={() => setDragIndex(idx)}
                        onDragOver={(e) => {
                          if (!canControl) return;
                          e.preventDefault();
                          setDragOverIndex(idx);
                        }}
                        onDragLeave={() => {
                          if (dragOverIndex === idx) setDragOverIndex(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (canControl && dragIndex !== null && dragIndex !== idx) {
                            onReorder(dragIndex, idx);
                          }
                          setDragIndex(null);
                          setDragOverIndex(null);
                        }}
                        onDragEnd={() => {
                          setDragIndex(null);
                          setDragOverIndex(null);
                        }}
                      >
                        {isFirstAutoplay && (
                          <div className="mb-1.5 mt-2 flex items-center justify-between gap-2 px-2 first:mt-0">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-orange-600 dark:text-orange-400">
                              <Sparkles className="h-3 w-3" aria-hidden="true" />
                              Up Next · Autoplay
                              {autoplay.moodHint ? ` (${autoplay.moodHint})` : ''}
                            </span>
                            {canControl && (
                              <button
                                type="button"
                                onClick={onOpenAutoplaySettings}
                                className="text-[11px] font-medium text-slate-500 hover:text-orange-600 dark:text-slate-400 dark:hover:text-orange-400"
                              >
                                Customize
                              </button>
                            )}
                          </div>
                        )}

                        <div
                          className={`group flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors ${
                            isOver
                              ? 'bg-orange-500/10 ring-1 ring-orange-500/50'
                              : track.autoplay
                              ? 'bg-slate-50/70 hover:bg-slate-100/90 dark:bg-[#0E131D]/70 dark:hover:bg-[#1A202E]'
                              : 'hover:bg-slate-100/80 dark:hover:bg-[#1A202E]'
                          }`}
                        >
                          {canControl && (
                            <span
                              className="hidden cursor-grab text-slate-400 active:cursor-grabbing sm:inline-flex"
                              title="Drag to reorder"
                              aria-hidden="true"
                            >
                              <GripVertical className="h-4 w-4" />
                            </span>
                          )}

                          {/* Direct 1-based Queue Position Selector (works on desktop & mobile touch) */}
                          {canControl && queue.length > 1 ? (
                            <select
                              data-testid={`queue-pos-select-${idx}`}
                              aria-label={`Change queue position for ${track.title}`}
                              title="Change queue position"
                              value={idx + 1}
                              onChange={(e) => {
                                const targetIdx = parseOneBasedQueuePosition(
                                  Number(e.target.value),
                                  queue.length
                                );
                                if (targetIdx !== null && targetIdx !== idx) {
                                  onReorder(idx, targetIdx);
                                }
                              }}
                              className={`h-7 w-11 shrink-0 cursor-pointer rounded-lg border px-1 text-center font-mono text-[11px] font-semibold tabular-nums transition-colors focus:border-orange-500 focus:outline-none ${
                                idx === 0
                                  ? 'border-orange-500/35 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-300'
                              }`}
                            >
                              {queue.map((_, posIdx) => (
                                <option key={posIdx} value={posIdx + 1}>
                                  #{posIdx + 1}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span
                              className="inline-flex h-7 w-8 shrink-0 items-center justify-center font-mono text-[11px] font-semibold text-slate-400 tabular-nums dark:text-slate-500"
                              aria-label={`Queue position ${idx + 1}`}
                            >
                              #{idx + 1}
                            </span>
                          )}

                          {track.thumbnailUrl ? (
                            <img
                              src={track.thumbnailUrl}
                              alt={track.title}
                              referrerPolicy="no-referrer"
                              className="h-10 w-14 shrink-0 rounded-lg bg-slate-200 object-cover dark:bg-[#1A202E]"
                            />
                          ) : (
                            <div
                              aria-hidden="true"
                              className="flex h-10 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-500 dark:bg-[#1A202E] dark:text-slate-400"
                            >
                              <Film className="h-4 w-4" />
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {track.title}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400">
                              <span className="max-w-[120px] truncate">{track.artist}</span>
                              {track.durationSec > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums">
                                    {formatDuration(track.durationSec)}
                                  </span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              {track.autoplay ? (
                                <span className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                                  <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span className="truncate">
                                    {track.autoplayReason || 'Autoplay'}
                                  </span>
                                </span>
                              ) : (
                                <span
                                  title={
                                    addedBy?.isCustom ? `@${track.addedByUsername}` : undefined
                                  }
                                  className="truncate"
                                >
                                  Added by {addedBy?.displayName ?? track.addedByUsername}
                                </span>
                              )}
                              {track.source === 'spotify' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    Playing via YouTube
                                  </span>
                                </>
                              )}
                              {track.source === 'direct' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      isLocalFileMediaId(track.youtubeId) ||
                                      isUploadedMediaId(track.youtubeId)
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-sky-600 dark:text-sky-400'
                                    }
                                  >
                                    {isLocalFileMediaId(track.youtubeId)
                                      ? 'Local file sync'
                                      : isUploadedMediaId(track.youtubeId)
                                        ? track.mediaKind === 'audio'
                                          ? 'Uploaded audio'
                                          : 'Uploaded video'
                                        : track.mediaKind === 'audio'
                                          ? 'Direct audio'
                                          : 'Direct video'}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5">
                            {(() => {
                              const likeInfo = summarizeTrackLikes(
                                likes,
                                track.youtubeId,
                                currentUserId
                              );
                              return (
                                <button
                                  type="button"
                                  data-testid={`queue-like-btn-${idx}`}
                                  aria-pressed={likeInfo.likedByMe}
                                  aria-label={
                                    likeInfo.likedByMe
                                      ? `Unlike ${track.title}`
                                      : `Like ${track.title}`
                                  }
                                  title={
                                    likeInfo.label ||
                                    'Like this song so Autoplay learns your taste'
                                  }
                                  onClick={() =>
                                    onToggleLikeTrack({
                                      youtubeId: track.youtubeId,
                                      title: track.title,
                                      artist: track.artist,
                                      durationSec: track.durationSec,
                                    })
                                  }
                                  className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium tabular-nums transition-colors ${
                                    likeInfo.likedByMe
                                      ? 'text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10'
                                      : 'text-slate-400 hover:bg-slate-200 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-[#242C3D] dark:hover:text-rose-400'
                                  }`}
                                >
                                  <Heart
                                    className={`h-3.5 w-3.5 ${likeInfo.likedByMe ? 'fill-current' : ''}`}
                                    aria-hidden="true"
                                  />
                                  {likeInfo.count > 0 && <span>{likeInfo.count}</span>}
                                </button>
                              );
                            })()}

                            {onSendToOtherRoom && (
                              <button
                                type="button"
                                data-testid={`queue-send-room-btn-${idx}`}
                                onClick={() => onSendToOtherRoom(track)}
                                aria-label={`Add ${track.title} to another room's queue`}
                                title="Add to another room's queue"
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200 hover:text-orange-600 dark:text-slate-500 dark:hover:bg-[#242C3D] dark:hover:text-orange-400"
                              >
                                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}

                            {canControl && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onPlayNow(track.id)}
                                  aria-label={`Play ${track.title} now`}
                                  title="Play now"
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-orange-600 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-orange-400"
                                >
                                  <Play className="h-3.5 w-3.5" />
                                </button>
                                {idx > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => onReorder(idx, idx - 1)}
                                    aria-label={`Move ${track.title} up`}
                                    title="Move up"
                                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100"
                                  >
                                    <ArrowUp className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {idx < queue.length - 1 && (
                                  <button
                                    type="button"
                                    onClick={() => onReorder(idx, idx + 1)}
                                    aria-label={`Move ${track.title} down`}
                                    title="Move down"
                                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100"
                                  >
                                    <ArrowDown className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onRemove(track.id)}
                                  aria-label={`Remove ${track.title} from queue`}
                                  title="Remove"
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {autoplay.enabled && autoplayLoading && (
                  <div className="mt-2 flex items-center justify-center gap-2 py-2 text-xs text-slate-500 dark:text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" aria-hidden="true" />
                    <span>Loading more Autoplay songs...</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : history.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
            Played tracks will appear here.
          </div>
        ) : (
          <ul className="divide-y divide-slate-200/70 dark:divide-[#1E2636]">
            {history.map((item) => {
              const likeInfo = summarizeTrackLikes(likes, item.track.youtubeId, currentUserId);
              const queuedBy = item.track.autoplay
                ? null
                : resolveName(item.track.addedByUserId, item.addedByUsername);
              return (
                <li
                  key={item.id}
                  data-testid={`history-item-${item.id}`}
                  className="group flex items-center gap-3 px-2 py-2.5"
                >
                  {item.track.thumbnailUrl ? (
                    <img
                      src={item.track.thumbnailUrl}
                      alt={item.track.title}
                      referrerPolicy="no-referrer"
                      className="h-9 w-12 shrink-0 rounded-md bg-slate-200 object-cover opacity-80 dark:bg-[#1A202E]"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="flex h-9 w-12 shrink-0 items-center justify-center rounded-md bg-slate-200 text-slate-500 opacity-80 dark:bg-[#1A202E] dark:text-slate-400"
                    >
                      <Film className="h-4 w-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-slate-800 dark:text-slate-200">
                      {item.track.title}
                    </p>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {item.track.artist} ·{' '}
                      {item.track.autoplay
                        ? item.track.autoplayReason || 'Autoplay'
                        : `Queued by ${queuedBy?.displayName ?? item.addedByUsername}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {canControl && (
                      <>
                        <button
                          type="button"
                          data-testid={`history-play-btn-${item.id}`}
                          onClick={() => onPlayHistoryItem(item.id)}
                          aria-label={`Play ${item.track.title} now`}
                          title="Play now"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200 hover:text-orange-600 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-orange-400"
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`history-queue-btn-${item.id}`}
                          onClick={() => handleQueueHistoryClick(item.id)}
                          aria-label={`Add ${item.track.title} to queue`}
                          title={queuedFeedbackId === item.id ? 'Added to queue' : 'Add to queue'}
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            queuedFeedbackId === item.id
                              ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                              : 'text-slate-500 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100'
                          }`}
                        >
                          {queuedFeedbackId === item.id ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      data-testid={`history-like-btn-${item.id}`}
                      aria-pressed={likeInfo.likedByMe}
                      aria-label={
                        likeInfo.likedByMe
                          ? `Unlike ${item.track.title}`
                          : `Like ${item.track.title}`
                      }
                      title={
                        likeInfo.label || 'Like this song so Autoplay learns your taste'
                      }
                      onClick={() =>
                        onToggleLikeTrack({
                          youtubeId: item.track.youtubeId,
                          title: item.track.title,
                          artist: item.track.artist,
                          durationSec: item.track.durationSec,
                        })
                      }
                      className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium tabular-nums transition-colors ${
                        likeInfo.likedByMe
                          ? 'text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10'
                          : 'text-slate-400 hover:bg-slate-200 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-[#242C3D] dark:hover:text-rose-400'
                      }`}
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${likeInfo.likedByMe ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                      {likeInfo.count > 0 && <span>{likeInfo.count}</span>}
                    </button>
                    {onSendToOtherRoom && (
                      <button
                        type="button"
                        data-testid={`history-send-room-btn-${item.id}`}
                        onClick={() => onSendToOtherRoom(item.track)}
                        aria-label={`Add ${item.track.title} to another room's queue`}
                        title="Add to another room's queue"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-200 hover:text-orange-600 dark:text-slate-500 dark:hover:bg-[#242C3D] dark:hover:text-orange-400"
                      >
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                    {canControl && (
                      <button
                        type="button"
                        data-testid="delete-history-item"
                        onClick={() => onRemoveHistoryItem(item.id)}
                        aria-label={`Delete ${item.track.title} from history`}
                        title="Delete from history"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-slate-500 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

