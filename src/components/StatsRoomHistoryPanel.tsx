import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  History,
  RefreshCw,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import { apiFetch, ApiError } from '../lib/api';
import { formatOrdinal } from '../shared/milestones';
import { formatDuration } from '../shared/sync';
import type { RoomAllTimeHistoryResponse } from '../shared/types';

interface AvailableRoomOption {
  code: string;
  name: string;
  storeAllTimeHistory: boolean;
  totalSongsPlayed: number;
}

interface StatsRoomHistoryPanelProps {
  availableRooms: AvailableRoomOption[];
  preferredRoomCode: string | null;
  isAdmin: boolean;
  onToggleRoomAllTimeHistory?: (roomCode: string, enabled: boolean) => Promise<boolean>;
  onJumpToRoom: (code: string) => void;
  onRoomHistorySettingChanged?: (roomCode: string, enabled: boolean) => void;
}

function formatPlayedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function StatsRoomHistoryPanel({
  availableRooms,
  preferredRoomCode,
  isAdmin,
  onToggleRoomAllTimeHistory,
  onJumpToRoom,
  onRoomHistorySettingChanged,
}: StatsRoomHistoryPanelProps) {
  const { resolveName } = useNicknames();
  const [selectedRoomCode, setSelectedRoomCode] = useState<string>(() => {
    if (preferredRoomCode && availableRooms.some((r) => r.code === preferredRoomCode)) {
      return preferredRoomCode;
    }
    const recordingRoom = availableRooms.find((r) => r.storeAllTimeHistory);
    return recordingRoom?.code || availableRooms[0]?.code || '';
  });
  const [searchDraft, setSearchDraft] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<RoomAllTimeHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync default selection once availableRooms arrives
  useEffect(() => {
    if (!selectedRoomCode && availableRooms.length > 0) {
      if (preferredRoomCode && availableRooms.some((r) => r.code === preferredRoomCode)) {
        setSelectedRoomCode(preferredRoomCode);
      } else {
        const recording = availableRooms.find((r) => r.storeAllTimeHistory);
        setSelectedRoomCode(recording?.code || availableRooms[0].code);
      }
    }
  }, [availableRooms, preferredRoomCode, selectedRoomCode]);

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchDraft.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  const loadHistory = useCallback(
    async (roomCode: string, targetPage: number, query: string, silent = false) => {
      if (!roomCode) {
        setData(null);
        return;
      }
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const params = new URLSearchParams({
          roomCode,
          page: String(targetPage),
          limit: '25',
        });
        if (query) params.set('q', query);
        const resp = await apiFetch<RoomAllTimeHistoryResponse>(
          `/api/stats/room-history?${params.toString()}`
        );
        setData(resp);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load room all-time history.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadHistory(selectedRoomCode, page, debouncedQuery);
  }, [selectedRoomCode, page, debouncedQuery, loadHistory]);

  const handleAdminToggle = async () => {
    if (!data || !onToggleRoomAllTimeHistory) return;
    setToggling(true);
    try {
      const nextEnabled = !data.storeAllTimeHistory;
      const ok = await onToggleRoomAllTimeHistory(data.roomCode, nextEnabled);
      if (ok) {
        setData((prev) => (prev ? { ...prev, storeAllTimeHistory: nextEnabled } : prev));
        onRoomHistorySettingChanged?.(data.roomCode, nextEnabled);
      }
    } finally {
      setToggling(false);
    }
  };

  if (availableRooms.length === 0) {
    return (
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 dark:border-[#242C3D] dark:bg-[#131822]">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          No rooms available yet
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Join or create a listening room to browse its archived all-time song history here.
        </p>
      </section>
    );
  }

  return (
    <div className="mt-6 space-y-5">
      {/* Controls & Status Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-[#242C3D] dark:bg-[#131822]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <label htmlFor="history-room-select" className="sr-only">
                Select room for all-time history
              </label>
              <select
                id="history-room-select"
                data-testid="history-room-select"
                value={selectedRoomCode}
                onChange={(e) => {
                  setSelectedRoomCode(e.target.value);
                  setPage(1);
                }}
                className="h-10 max-w-[260px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-200"
              >
                {availableRooms.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.name} ({r.code}){r.storeAllTimeHistory ? ' · Recording' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative flex-1 sm:w-64 sm:flex-none">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                data-testid="history-search-input"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                placeholder="Search title, artist, or user..."
                aria-label="Search archived room songs"
                className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-8 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-100"
              />
              {searchDraft && (
                <button
                  type="button"
                  onClick={() => setSearchDraft('')}
                  aria-label="Clear history search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => void loadHistory(selectedRoomCode, page, debouncedQuery, true)}
              disabled={loading || refreshing}
              aria-label="Refresh room all-time history"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-300 dark:hover:bg-[#1A202E]"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>

          {/* Admin-only toggle or read-only recording status */}
          {data && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  {data.totalArchived.toLocaleString()}
                </strong>{' '}
                {debouncedQuery ? 'matching' : 'archived'} ·{' '}
                <span>{data.totalSongsPlayed.toLocaleString()} total plays</span>
              </div>

              {isAdmin && onToggleRoomAllTimeHistory ? (
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-[#242C3D] dark:bg-[#0B0E14]">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    All-time history
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={data.storeAllTimeHistory}
                    aria-label={`Toggle all-time history for ${data.roomName}`}
                    data-testid="stats-room-history-toggle"
                    disabled={toggling}
                    onClick={() => void handleAdminToggle()}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-50 ${
                      data.storeAllTimeHistory ? 'bg-orange-600' : 'bg-slate-300 dark:bg-[#2A3347]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
                        data.storeAllTimeHistory ? 'translate-x-4.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              ) : (
                <span
                  data-testid="stats-room-history-status"
                  className={`text-xs font-medium ${
                    data.storeAllTimeHistory
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {data.storeAllTimeHistory ? 'Recording all plays' : 'Recording off (admin only)'}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Notice when recording is disabled */}
        {data && !data.storeAllTimeHistory && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
            <span>
              All-time history archiving is currently off for <strong>{data.roomName}</strong>.{' '}
              {isAdmin
                ? 'Switch the toggle above to start saving every song played in this room permanently.'
                : 'Only an administrator can turn on full room archiving. Song milestones (1st, 10th, 100th, ...) are still saved in the Milestones tab.'}
            </span>
          </div>
        )}
      </section>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadHistory(selectedRoomCode, page, debouncedQuery)}
            className="h-9 shrink-0 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500"
          >
            Try again
          </button>
        </div>
      )}

      {/* History List */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-[#242C3D] dark:bg-[#131822]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            <History className="h-4 w-4 text-orange-500" aria-hidden="true" />
            {data ? `${data.roomName} — All-Time Song History` : 'All-Time Song History'}
          </h2>
          {data && (
            <button
              type="button"
              onClick={() => onJumpToRoom(data.roomCode)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:text-slate-200 dark:hover:bg-[#1A202E]"
            >
              Open room
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {loading && !data ? (
          <div className="space-y-3" aria-busy="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-[#1A202E]"
              />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {debouncedQuery
                ? `No archived songs matched "${debouncedQuery}".`
                : 'No archived songs recorded for this room yet.'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {debouncedQuery
                ? 'Try a different song title, artist, or username.'
                : data?.storeAllTimeHistory
                ? 'Songs played in this room from now on will appear here permanently.'
                : 'Ask an administrator to enable All-Time History for this room to begin archiving every play.'}
            </p>
          </div>
        ) : (
          <>
            <ol
              data-testid="room-all-time-history-list"
              className="divide-y divide-slate-100 dark:divide-[#1E2636]"
            >
              {data.items.map((item) => {
                const adder = item.addedByUsername
                  ? resolveName(item.addedByUserId, item.addedByUsername)
                  : null;
                return (
                  <li
                    key={item.id}
                    data-testid={`room-history-row-${item.playNumber}`}
                    className="flex items-center gap-3.5 py-3 first:pt-0 last:pb-0"
                  >
                    <span
                      className={`w-12 shrink-0 font-mono text-xs tabular-nums ${
                        item.isMilestone
                          ? 'font-bold text-orange-600 dark:text-orange-400'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      #{item.playNumber}
                    </span>

                    <img
                      src={item.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      className="h-10 w-10 shrink-0 rounded-lg bg-slate-200 object-cover dark:bg-[#1E2636]"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                          {item.title}
                        </p>
                        {item.isMilestone && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-orange-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 dark:text-orange-300">
                            <Trophy className="h-2.5 w-2.5" aria-hidden="true" />
                            {formatOrdinal(item.playNumber)} song
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                        {item.artist}
                        {adder && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span title={adder.isCustom ? `@${item.addedByUsername}` : undefined}>
                              Added by {adder.displayName}
                            </span>
                          </>
                        )}
                        {item.durationSec > 0 && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono tabular-nums">
                              {formatDuration(item.durationSec)}
                            </span>
                          </>
                        )}
                      </p>
                    </div>

                    <span className="hidden shrink-0 text-right text-[11px] text-slate-400 tabular-nums sm:block dark:text-slate-500">
                      {formatPlayedAt(item.playedAt)}
                    </span>
                  </li>
                );
              })}
            </ol>

            {/* Pagination Footer */}
            {data.totalPages > 1 && (
              <div className="mt-5 flex items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-[#1E2636]">
                <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  Page {data.page} of {data.totalPages} ({data.totalArchived.toLocaleString()} total)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={data.page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-[#242C3D] dark:text-slate-200 dark:hover:bg-[#1A202E]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={data.page >= data.totalPages || loading}
                    onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-[#242C3D] dark:text-slate-200 dark:hover:bg-[#1A202E]"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
