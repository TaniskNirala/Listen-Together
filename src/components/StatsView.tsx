import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BarChart3, History, RefreshCw, Trophy } from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import { apiFetch, ApiError } from '../lib/api';
import { formatListeningDuration } from '../shared/listeningStats';
import { StatsMilestonesPanel } from './StatsMilestonesPanel';
import { StatsRoomHistoryPanel } from './StatsRoomHistoryPanel';
import type {
  ListeningStatsResponse,
  ListeningStatsTimelinePoint,
  StatsTimeframe,
} from '../shared/types';

type StatsSubTab = 'overview' | 'milestones' | 'history';

interface StatsViewProps {
  activeRoomCode: string | null;
  isAdmin: boolean;
  onToggleRoomAllTimeHistory?: (roomCode: string, enabled: boolean) => Promise<boolean>;
  onJumpToRoom: (code: string) => void;
  onOpenLobby: () => void;
  onNotify?: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

const TIMEFRAME_OPTIONS: ReadonlyArray<{
  value: StatsTimeframe;
  label: string;
  heading: string;
}> = [
  { value: 'daily', label: 'Today', heading: 'Today vs. last 7 days' },
  { value: 'weekly', label: 'Weekly', heading: 'Last 7 days' },
  { value: 'monthly', label: 'Monthly', heading: 'Last 30 days' },
  { value: 'all', label: 'All time', heading: 'Last 12 months' },
];

export function StatsView({
  activeRoomCode,
  isAdmin,
  onToggleRoomAllTimeHistory,
  onJumpToRoom,
  onOpenLobby,
}: StatsViewProps) {
  const { resolveName } = useNicknames();
  const [activeTab, setActiveTab] = useState<StatsSubTab>('overview');
  const [timeframe, setTimeframe] = useState<StatsTimeframe>('daily');
  const [roomFilter, setRoomFilter] = useState<string>('');
  const [stats, setStats] = useState<ListeningStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedBarKey, setSelectedBarKey] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadStats = useCallback(
    async (range: StatsTimeframe, roomCode: string, silent = false) => {
      const seq = ++requestSeqRef.current;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const params = new URLSearchParams({ range });
        if (roomCode) params.set('roomCode', roomCode);
        const data = await apiFetch<ListeningStatsResponse>(`/api/stats?${params.toString()}`);
        if (seq !== requestSeqRef.current) return;
        setStats(data);
        setSelectedBarKey(null);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load listening stats.');
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadStats(timeframe, roomFilter);
  }, [timeframe, roomFilter, loadStats]);

  const activeTimeframeMeta =
    TIMEFRAME_OPTIONS.find((opt) => opt.value === (stats?.timeframe ?? timeframe)) ??
    TIMEFRAME_OPTIONS[0];

  const maxTimelineSec = useMemo(() => {
    if (!stats || stats.timeline.length === 0) return 0;
    return stats.timeline.reduce((max, pt) => Math.max(max, pt.listenedSec), 0);
  }, [stats]);

  const inspectedBar: ListeningStatsTimelinePoint | null = useMemo(() => {
    if (!stats || stats.timeline.length === 0) return null;
    if (selectedBarKey) {
      const found = stats.timeline.find((pt) => pt.key === selectedBarKey);
      if (found) return found;
    }
    const current = stats.timeline.find((pt) => pt.isCurrent);
    return current ?? stats.timeline[stats.timeline.length - 1];
  }, [stats, selectedBarKey]);

  const maxBuddySec = useMemo(() => {
    if (!stats || stats.buddies.length === 0) return 0;
    return stats.buddies[0].togetherSec;
  }, [stats]);

  const hasAnyActivity = Boolean(
    stats && (stats.summary.totalListenedSec > 0 || stats.summary.tracksPlayed > 0)
  );

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Header & Controls */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-slate-100">
            Listening Stats
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {activeTab === 'milestones'
              ? 'Permanent 1st, 10th, 25th, 50th, 100th (and beyond) songs for you and your rooms.'
              : activeTab === 'history'
              ? 'Full archived room song history for rooms with all-time recording enabled.'
              : stats?.selectedRoomName
              ? `Showing your listening activity in ${stats.selectedRoomName}.`
              : 'Your daily, weekly, monthly, and all-time sessions — solo and together.'}
          </p>
        </div>

        {activeTab === 'overview' && (
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Segmented Timeframe Selector */}
            <div
              role="tablist"
              aria-label="Listening stats timeframe"
              className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-[#242C3D] dark:bg-[#131822]"
            >
              {TIMEFRAME_OPTIONS.map((option) => {
                const active = timeframe === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`stats-timeframe-${option.value}`}
                    onClick={() => setTimeframe(option.value)}
                    className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-orange-600 text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {/* Room Scope Selector */}
            <div className="flex items-center gap-2">
              <label htmlFor="stats-room-filter" className="sr-only">
                Filter stats by room
              </label>
              <select
                id="stats-room-filter"
                data-testid="stats-room-filter"
                value={roomFilter}
                onChange={(e) => setRoomFilter(e.target.value)}
                className="h-10 max-w-[190px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-200"
              >
                <option value="">All rooms</option>
                {stats?.availableRooms.map((room) => (
                  <option key={room.code} value={room.code}>
                    {room.name} ({room.code})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void loadStats(timeframe, roomFilter, true)}
                disabled={loading || refreshing}
                aria-label="Refresh listening stats"
                title="Refresh listening stats"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-300 dark:hover:bg-[#1A202E]"
              >
                <RefreshCw
                  className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Stats Sub-Navigation Tabs: Overview | Milestones | Room History */}
      <div
        role="tablist"
        aria-label="Stats sections"
        className="mt-5 inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-[#242C3D] dark:bg-[#131822]"
      >
        {(
          [
            { id: 'overview', label: 'Overview', icon: BarChart3 },
            { id: 'milestones', label: 'Milestones', icon: Trophy },
            { id: 'history', label: 'Room History', icon: History },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`stats-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                isSelected
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${isSelected ? 'text-orange-600 dark:text-orange-400' : ''}`}
                aria-hidden="true"
              />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'milestones' ? (
        <StatsMilestonesPanel
          preferredRoomCode={roomFilter || activeRoomCode}
          onJumpToRoom={onJumpToRoom}
        />
      ) : activeTab === 'history' ? (
        <StatsRoomHistoryPanel
          availableRooms={stats?.availableRooms ?? []}
          preferredRoomCode={roomFilter || activeRoomCode}
          isAdmin={isAdmin}
          onToggleRoomAllTimeHistory={onToggleRoomAllTimeHistory}
          onJumpToRoom={onJumpToRoom}
          onRoomHistorySettingChanged={(code, enabled) => {
            setStats((prev) =>
              prev
                ? {
                    ...prev,
                    availableRooms: prev.availableRooms.map((r) =>
                      r.code === code ? { ...r, storeAllTimeHistory: enabled } : r
                    ),
                  }
                : prev
            );
          }}
        />
      ) : (
        <>
          {/* Error State */}
          {error && (
            <div
              role="alert"
              className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadStats(timeframe, roomFilter)}
                className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Try again
              </button>
            </div>
          )}

      {/* Loading Skeleton */}
      {loading && !stats ? (
        <div className="mt-6 space-y-6" aria-busy="true" aria-label="Loading listening statistics">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white p-5 dark:border-[#242C3D] dark:bg-[#131822]"
              />
            ))}
          </div>
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="h-72 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-7 dark:border-[#242C3D] dark:bg-[#131822]" />
            <div className="h-72 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-5 dark:border-[#242C3D] dark:bg-[#131822]" />
          </div>
        </div>
      ) : stats ? (
        <div className="mt-6 space-y-6">
          {/* 4-Column KPI Strip */}
          <section
            aria-label="Key listening metrics"
            className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 lg:grid-cols-4 dark:border-[#242C3D] dark:bg-[#242C3D]"
          >
            <div className="bg-white p-5 dark:bg-[#131822]" data-testid="stats-kpi-listened">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Total listened
              </p>
              <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl dark:text-slate-100">
                {formatListeningDuration(stats.summary.totalListenedSec)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {stats.summary.activeDays}{' '}
                {stats.summary.activeDays === 1 ? 'active day' : 'active days'}
                {stats.summary.soloListenedSec > 0
                  ? ` · ${formatListeningDuration(stats.summary.soloListenedSec)} solo`
                  : ''}
              </p>
            </div>

            <div className="bg-white p-5 dark:bg-[#131822]" data-testid="stats-kpi-together">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Listened together
              </p>
              <p className="mt-2 font-display text-2xl font-bold tabular-nums text-orange-600 sm:text-3xl dark:text-orange-400">
                {formatListeningDuration(stats.summary.togetherListenedSec)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {stats.summary.togetherPct}% of listening time
                {stats.buddies.length > 0
                  ? ` · ${stats.buddies.length} ${stats.buddies.length === 1 ? 'friend' : 'friends'}`
                  : ''}
              </p>
            </div>

            <div className="bg-white p-5 dark:bg-[#131822]" data-testid="stats-kpi-tracks">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Tracks played
              </p>
              <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl dark:text-slate-100">
                {stats.summary.tracksPlayed}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {stats.summary.togetherTracksPlayed} together · {stats.summary.likedTracksCount}{' '}
                liked
              </p>
            </div>

            <div className="bg-white p-5 dark:bg-[#131822]" data-testid="stats-kpi-streak">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Daily streak
              </p>
              <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl dark:text-slate-100">
                {stats.summary.currentStreakDays}{' '}
                <span className="text-base font-semibold text-slate-500 dark:text-slate-400">
                  {stats.summary.currentStreakDays === 1 ? 'day' : 'days'}
                </span>
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Best streak: {stats.summary.longestStreakDays}{' '}
                {stats.summary.longestStreakDays === 1 ? 'day' : 'days'}
              </p>
            </div>
          </section>

          {/* Empty State Callout when no data exists in selected scope */}
          {!hasAnyActivity && (
            <section className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center dark:border-[#242C3D] dark:bg-[#131822]">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  No listening activity recorded for this timeframe yet
                </h2>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  Play tracks in a room — solo or with friends — and your daily, weekly, monthly,
                  and all-time stats will update automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => (activeRoomCode ? onJumpToRoom(activeRoomCode) : onOpenLobby())}
                className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-orange-500"
              >
                {activeRoomCode ? 'Return to live room' : 'Open a room'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </section>
          )}

          {/* Primary Row: Activity Chart (7 cols) + Listened Together Buddies (5 cols) */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Activity Timeline Bar Chart */}
            <section
              aria-labelledby="activity-chart-heading"
              className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-7 dark:border-[#242C3D] dark:bg-[#131822]"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2
                    id="activity-chart-heading"
                    className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Listening activity
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {activeTimeframeMeta.heading}
                  </p>
                </div>

                <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-orange-500" aria-hidden="true" />
                    Together
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 rounded-sm bg-slate-300 dark:bg-slate-600"
                      aria-hidden="true"
                    />
                    Solo
                  </span>
                </div>
              </div>

              {/* Inspected Bar Readout */}
              {inspectedBar && (
                <div
                  data-testid="stats-chart-readout"
                  className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 pb-3 text-xs text-slate-600 tabular-nums dark:border-[#1E2636] dark:text-slate-300"
                >
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {inspectedBar.fullLabel}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Total: {formatListeningDuration(inspectedBar.listenedSec)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-orange-600 dark:text-orange-400">
                    Together: {formatListeningDuration(inspectedBar.togetherSec)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {inspectedBar.tracksPlayed}{' '}
                    {inspectedBar.tracksPlayed === 1 ? 'track' : 'tracks'}
                  </span>
                </div>
              )}

              {/* Stacked Bar Plot */}
              <div
                className="mt-5 flex h-48 items-stretch gap-1 sm:gap-2"
                role="list"
                aria-label="Listening activity timeline"
              >
                {stats.timeline.map((pt, idx) => {
                  const totalPct =
                    maxTimelineSec > 0 ? Math.round((pt.listenedSec / maxTimelineSec) * 100) : 0;
                  const barHeight = pt.listenedSec > 0 ? Math.max(8, totalPct) : 3;
                  const togetherHeight =
                    pt.listenedSec > 0
                      ? Math.min(barHeight, Math.round((pt.togetherSec / pt.listenedSec) * barHeight))
                      : 0;
                  const isSelected = inspectedBar?.key === pt.key;
                  const showAxisLabel =
                    stats.timeline.length <= 12 ||
                    idx === 0 ||
                    idx === stats.timeline.length - 1 ||
                    idx % 5 === 0;
                  const narrowBarClass =
                    stats.timeline.length <= 7
                      ? 'mx-auto w-full max-w-[40px]'
                      : stats.timeline.length <= 12
                        ? 'mx-auto w-full max-w-[26px]'
                        : 'w-full';

                  return (
                    <div
                      key={pt.key}
                      role="listitem"
                      className="flex min-w-0 flex-1 flex-col items-center gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedBarKey(pt.key)}
                        onMouseEnter={() => setSelectedBarKey(pt.key)}
                        onFocus={() => setSelectedBarKey(pt.key)}
                        aria-label={`${pt.fullLabel}: ${formatListeningDuration(pt.listenedSec)} total, ${formatListeningDuration(pt.togetherSec)} together`}
                        className={`flex min-h-0 flex-1 items-end rounded-t-md focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${narrowBarClass} ${
                          isSelected ? 'opacity-100' : 'opacity-80 hover:opacity-100'
                        }`}
                      >
                        <svg
                          viewBox="0 0 24 100"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                          className="h-full w-full"
                        >
                          <rect
                            x="1"
                            y={100 - barHeight}
                            width="22"
                            height={barHeight}
                            rx="3"
                            className={
                              pt.listenedSec === 0
                                ? 'fill-slate-100 dark:fill-[#1A202E]'
                                : 'fill-slate-300 dark:fill-slate-600'
                            }
                          />
                          {togetherHeight > 0 && (
                            <rect
                              x="1"
                              y={100 - togetherHeight}
                              width="22"
                              height={togetherHeight}
                              rx="3"
                              className="fill-orange-500"
                            />
                          )}
                        </svg>
                      </button>

                      <span
                        className={`h-4 shrink-0 whitespace-nowrap text-[11px] leading-4 tabular-nums ${
                          pt.isCurrent
                            ? 'font-semibold text-orange-600 dark:text-orange-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {showAxisLabel ? pt.label : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Listened Together With Buddies */}
            <section
              aria-labelledby="together-buddies-heading"
              className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-[#242C3D] dark:bg-[#131822]"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2
                  id="together-buddies-heading"
                  className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Listened together with
                </h2>
                <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {stats.buddies.length} {stats.buddies.length === 1 ? 'person' : 'people'}
                </span>
              </div>

              {stats.buddies.length === 0 ? (
                <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
                  Invite friends into a room and listen together to see your top co-listening
                  partners here.
                </p>
              ) : (
                <ol
                  data-testid="stats-buddies-list"
                  className="mt-4 divide-y divide-slate-100 dark:divide-[#1E2636]"
                >
                  {stats.buddies.map((buddy, index) => {
                    const widthPct =
                      maxBuddySec > 0
                        ? Math.max(8, Math.round((buddy.togetherSec / maxBuddySec) * 100))
                        : 0;
                    const resolvedBuddy = resolveName(buddy.userId, buddy.username);
                    return (
                      <li key={buddy.userId} className="py-3 first:pt-0 last:pb-0">
                        <div className="flex items-baseline justify-between gap-3">
                          <div className="flex min-w-0 items-baseline gap-2.5">
                            <span className="font-mono text-xs text-slate-400 tabular-nums dark:text-slate-500">
                              {String(index + 1).padStart(2, '0')}
                            </span>
                            <span
                              title={resolvedBuddy.isCustom ? `@${buddy.username}` : undefined}
                              className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100"
                            >
                              {resolvedBuddy.displayName}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-xs font-semibold text-orange-600 tabular-nums dark:text-orange-400">
                            {formatListeningDuration(buddy.togetherSec)}
                          </span>
                        </div>

                        <div className="mt-1.5 flex items-center gap-3 pl-6">
                          <svg
                            viewBox="0 0 100 6"
                            preserveAspectRatio="none"
                            aria-hidden="true"
                            className="h-1.5 flex-1 overflow-hidden rounded-full"
                          >
                            <rect
                              x="0"
                              y="0"
                              width="100"
                              height="6"
                              rx="3"
                              className="fill-slate-100 dark:fill-[#1A202E]"
                            />
                            <rect
                              x="0"
                              y="0"
                              width={widthPct}
                              height="6"
                              rx="3"
                              className="fill-orange-500"
                            />
                          </svg>
                          <span className="shrink-0 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                            {buddy.sharedRoomsCount}{' '}
                            {buddy.sharedRoomsCount === 1 ? 'room' : 'rooms'}
                            {buddy.lastRoomName ? ` · ${buddy.lastRoomName}` : ''}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          {/* Bottom Row: Top Songs (6 cols) + Top Artists & Rooms (6 cols) */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Top Songs */}
            <section
              aria-labelledby="top-songs-heading"
              className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-6 dark:border-[#242C3D] dark:bg-[#131822]"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2
                  id="top-songs-heading"
                  className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Top songs
                </h2>
                <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {stats.topSongs.length} {stats.topSongs.length === 1 ? 'track' : 'tracks'}
                </span>
              </div>

              {stats.topSongs.length === 0 ? (
                <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
                  Songs you listen to will rank here by plays and time listened.
                </p>
              ) : (
                <ol
                  data-testid="stats-top-songs-list"
                  className="mt-4 divide-y divide-slate-100 dark:divide-[#1E2636]"
                >
                  {stats.topSongs.map((song, idx) => (
                    <li
                      key={song.youtubeId}
                      className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex min-w-0 items-baseline gap-3">
                        <span className="font-mono text-xs text-slate-400 tabular-nums dark:text-slate-500">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {song.title}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                            {song.artist}
                            <span aria-hidden="true"> · </span>
                            <span className="tabular-nums">
                              {song.playCount} {song.playCount === 1 ? 'play' : 'plays'}
                            </span>
                            {song.togetherPlayCount > 0 && (
                              <>
                                <span aria-hidden="true"> · </span>
                                <span className="text-orange-600 tabular-nums dark:text-orange-400">
                                  {song.togetherPlayCount} together
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
                        {formatListeningDuration(song.listenedSec)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {/* Right Column: Top Artists + Top Rooms */}
            <div className="space-y-6 lg:col-span-6">
              <section
                aria-labelledby="top-artists-heading"
                className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-[#242C3D] dark:bg-[#131822]"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h2
                    id="top-artists-heading"
                    className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Top artists
                  </h2>
                  <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {stats.topArtists.length}{' '}
                    {stats.topArtists.length === 1 ? 'artist' : 'artists'}
                  </span>
                </div>

                {stats.topArtists.length === 0 ? (
                  <p className="mt-5 text-sm text-slate-500 dark:text-slate-400">
                    No artist listening history yet for this period.
                  </p>
                ) : (
                  <ol
                    data-testid="stats-top-artists-list"
                    className="mt-4 divide-y divide-slate-100 dark:divide-[#1E2636]"
                  >
                    {stats.topArtists.map((artist, idx) => (
                      <li
                        key={artist.artist}
                        className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                      >
                        <div className="flex min-w-0 items-baseline gap-3">
                          <span className="font-mono text-xs text-slate-400 tabular-nums dark:text-slate-500">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {artist.artist}
                          </span>
                        </div>
                        <span className="shrink-0 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                          {artist.playCount} {artist.playCount === 1 ? 'play' : 'plays'} ·{' '}
                          <span className="font-mono text-slate-700 dark:text-slate-200">
                            {formatListeningDuration(artist.listenedSec)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <section
                aria-labelledby="top-rooms-heading"
                className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-[#242C3D] dark:bg-[#131822]"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h2
                    id="top-rooms-heading"
                    className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Most active rooms
                  </h2>
                  <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {stats.topRooms.length} {stats.topRooms.length === 1 ? 'room' : 'rooms'}
                  </span>
                </div>

                {stats.topRooms.length === 0 ? (
                  <p className="mt-5 text-sm text-slate-500 dark:text-slate-400">
                    Rooms where you spend listening time will appear here.
                  </p>
                ) : (
                  <ul
                    data-testid="stats-top-rooms-list"
                    className="mt-4 divide-y divide-slate-100 dark:divide-[#1E2636]"
                  >
                    {stats.topRooms.map((room) => (
                      <li
                        key={room.roomId}
                        className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {room.roomName}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                            <span className="font-mono">{room.roomCode}</span>
                            <span aria-hidden="true"> · </span>
                            {formatListeningDuration(room.listenedSec)} total
                            <span aria-hidden="true"> · </span>
                            <span className="text-orange-600 dark:text-orange-400">
                              {formatListeningDuration(room.togetherSec)} together
                            </span>
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToRoom(room.roomCode)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:text-slate-200 dark:hover:bg-[#1A202E]"
                        >
                          Open
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      ) : null}
        </>
      )}
    </main>
  );
}
