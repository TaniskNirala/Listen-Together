import { useCallback, useEffect, useState } from 'react';
import { Award, Disc3, RefreshCw, Trophy } from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import { computeMilestoneProgress, formatOrdinal } from '../shared/milestones';
import { formatDuration } from '../shared/sync';
import type { MilestonesResponse, SongMilestoneRecord } from '../shared/types';

interface StatsMilestonesPanelProps {
  preferredRoomCode: string | null;
  onJumpToRoom: (code: string) => void;
}

function formatMilestoneDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function MilestoneRow({
  milestone,
  showRoomLink,
  onJumpToRoom,
}: {
  milestone: SongMilestoneRecord;
  showRoomLink: boolean;
  onJumpToRoom: (code: string) => void;
}) {
  return (
    <li
      data-testid={`${milestone.scopeType}-milestone-row-${milestone.milestoneNumber}`}
      className="flex items-center gap-3.5 py-3 first:pt-0 last:pb-0"
    >
      <div className="flex w-14 shrink-0 flex-col items-center justify-center rounded-xl border border-orange-500/25 bg-orange-500/10 py-1.5 text-center dark:border-orange-500/30 dark:bg-orange-500/15">
        <span className="font-mono text-xs font-bold text-orange-700 tabular-nums dark:text-orange-300">
          {formatOrdinal(milestone.milestoneNumber)}
        </span>
        <span className="text-[10px] font-medium text-orange-600/80 dark:text-orange-400/80">
          song
        </span>
      </div>

      <img
        src={milestone.thumbnailUrl}
        alt=""
        loading="lazy"
        className="h-11 w-11 shrink-0 rounded-lg bg-slate-200 object-cover dark:bg-[#1E2636]"
      />

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
          {milestone.title}
        </p>
        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
          {milestone.artist}
          {milestone.durationSec > 0 && (
            <>
              <span aria-hidden="true"> · </span>
              <span className="font-mono tabular-nums">{formatDuration(milestone.durationSec)}</span>
            </>
          )}
          {showRoomLink && milestone.roomCode && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                onClick={() => onJumpToRoom(milestone.roomCode!)}
                className="font-medium text-slate-700 underline decoration-slate-300 underline-offset-2 hover:text-orange-600 dark:text-slate-300 dark:decoration-slate-600 dark:hover:text-orange-400"
              >
                {milestone.roomName || milestone.roomCode}
              </button>
            </>
          )}
          {!showRoomLink && milestone.addedByUsername && (
            <>
              <span aria-hidden="true"> · </span>
              <span>Added by {milestone.addedByUsername}</span>
            </>
          )}
        </p>
      </div>

      <span className="hidden shrink-0 text-right text-[11px] text-slate-400 tabular-nums sm:block dark:text-slate-500">
        {formatMilestoneDate(milestone.reachedAt)}
      </span>
    </li>
  );
}

function ProgressStrip({ totalPlayed }: { totalPlayed: number }) {
  const progress = computeMilestoneProgress(totalPlayed);
  const barWidth = Math.max(progress.progressPct, totalPlayed > 0 ? 4 : 0);
  return (
    <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5 dark:border-[#1E2636] dark:bg-[#0E131D]">
      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
        <span className="font-medium text-slate-700 dark:text-slate-300">
          {totalPlayed.toLocaleString()} {totalPlayed === 1 ? 'song' : 'songs'} played
        </span>
        <span className="text-slate-500 dark:text-slate-400">
          Next:{' '}
          <strong className="font-semibold text-orange-600 dark:text-orange-400">
            {formatOrdinal(progress.nextMilestone)}
          </strong>{' '}
          ({progress.remaining.toLocaleString()} to go)
        </span>
      </div>
      <svg
        viewBox="0 0 100 6"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
      >
        <rect
          x="0"
          y="0"
          width="100"
          height="6"
          rx="3"
          className="fill-slate-200 dark:fill-[#1E2636]"
        />
        <rect
          x="0"
          y="0"
          width={barWidth}
          height="6"
          rx="3"
          className="fill-orange-500"
        />
      </svg>
    </div>
  );
}

export function StatsMilestonesPanel({
  preferredRoomCode,
  onJumpToRoom,
}: StatsMilestonesPanelProps) {
  const [roomCode, setRoomCode] = useState<string>(preferredRoomCode || '');
  const [data, setData] = useState<MilestonesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMilestones = useCallback(async (targetRoomCode: string, silent = false) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const params = new URLSearchParams();
      if (targetRoomCode) params.set('roomCode', targetRoomCode);
      const qs = params.toString();
      const resp = await apiFetch<MilestonesResponse>(`/api/stats/milestones${qs ? `?${qs}` : ''}`);
      setData(resp);
      if (!targetRoomCode && resp.selectedRoomCode) {
        setRoomCode(resp.selectedRoomCode);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load song milestones.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadMilestones(roomCode);
  }, [roomCode, loadMilestones]);

  if (error) {
    return (
      <div
        role="alert"
        className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
      >
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadMilestones(roomCode)}
          className="h-9 shrink-0 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500"
        >
          Try again
        </button>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="mt-6 grid gap-6 lg:grid-cols-12" aria-busy="true">
        <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-6 dark:border-[#242C3D] dark:bg-[#131822]" />
        <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-6 dark:border-[#242C3D] dark:bg-[#131822]" />
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 dark:border-[#242C3D] dark:bg-[#131822]">
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Your <strong className="font-semibold text-slate-900 dark:text-slate-100">1st, 10th, 25th, 50th, 100th, 250th, 500th, 1000th</strong> (and beyond) songs are permanently preserved for both your account and every room — even if recent play history is cleared.
        </p>
        <button
          type="button"
          onClick={() => void loadMilestones(roomCode, true)}
          disabled={refreshing}
          aria-label="Refresh song milestones"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Personal User Milestones */}
        <section
          aria-labelledby="user-milestones-heading"
          data-testid="user-milestones-section"
          className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-6 dark:border-[#242C3D] dark:bg-[#131822]"
        >
          <div className="flex items-center justify-between gap-2">
            <h2
              id="user-milestones-heading"
              className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              <Trophy className="h-4 w-4 text-orange-500" aria-hidden="true" />
              Your song milestones
            </h2>
            <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {data.userMilestones.length} reached
            </span>
          </div>

          <ProgressStrip totalPlayed={data.userTotalSongsPlayed} />

          {data.userMilestones.length === 0 ? (
            <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
              Listen to your first song in any room to permanently record your 1st song milestone.
            </p>
          ) : (
            <ol className="mt-5 divide-y divide-slate-100 dark:divide-[#1E2636]">
              {data.userMilestones.map((m) => (
                <MilestoneRow
                  key={m.id}
                  milestone={m}
                  showRoomLink={true}
                  onJumpToRoom={onJumpToRoom}
                />
              ))}
            </ol>
          )}
        </section>

        {/* Room Milestones */}
        <section
          aria-labelledby="room-milestones-heading"
          data-testid="room-milestones-section"
          className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-6 dark:border-[#242C3D] dark:bg-[#131822]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="room-milestones-heading"
              className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              <Award className="h-4 w-4 text-orange-500" aria-hidden="true" />
              Room song milestones
            </h2>

            {data.availableRooms.length > 0 && (
              <div className="flex items-center gap-2">
                <label htmlFor="milestones-room-select" className="sr-only">
                  Select room for milestones
                </label>
                <select
                  id="milestones-room-select"
                  data-testid="milestones-room-select"
                  value={data.selectedRoomCode || ''}
                  onChange={(e) => setRoomCode(e.target.value)}
                  className="h-9 max-w-[200px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-200"
                >
                  {data.availableRooms.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {data.selectedRoomCode ? (
            <>
              <ProgressStrip totalPlayed={data.selectedRoomTotalSongsPlayed} />

              <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Disc3 className="h-3.5 w-3.5" aria-hidden="true" />
                  {data.selectedRoomName}
                </span>
                <span
                  className={
                    data.selectedRoomStoreAllTimeHistory
                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }
                >
                  {data.selectedRoomStoreAllTimeHistory
                    ? 'All-time history: Recording'
                    : 'All-time history: Off'}
                </span>
              </div>

              {data.roomMilestones.length === 0 ? (
                <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
                  No songs have been played in {data.selectedRoomName} yet. Play a track to capture
                  its 1st song milestone.
                </p>
              ) : (
                <ol className="mt-5 divide-y divide-slate-100 dark:divide-[#1E2636]">
                  {data.roomMilestones.map((m) => (
                    <MilestoneRow
                      key={m.id}
                      milestone={m}
                      showRoomLink={false}
                      onJumpToRoom={onJumpToRoom}
                    />
                  ))}
                </ol>
              )}
            </>
          ) : (
            <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
              Join or create a room to view room song milestones.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
