import { useEffect, useState } from 'react';
import { Check, Loader2, Lock, Send, Users, X } from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import type { RoomSummary, Track } from '../shared/types';

interface SendToRoomModalProps {
  currentRoomCode: string;
  track: Pick<Track, 'youtubeId' | 'title' | 'artist' | 'durationSec' | 'thumbnailUrl'>;
  onClose: () => void;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

export function SendToRoomModal({
  currentRoomCode,
  track,
  onClose,
  onNotify,
}: SendToRoomModalProps) {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [sendingCode, setSendingCode] = useState<string | null>(null);
  const [sentCodes, setSentCodes] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const data = await apiFetch<{ rooms: RoomSummary[] }>('/api/rooms');
        if (!cancelled) {
          const otherEligible = data.rooms.filter(
            (r) => r.code !== currentRoomCode && r.canAddToQueue !== false
          );
          setRooms(otherEligible);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Could not load rooms.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [currentRoomCode]);

  const handleSend = async (target: RoomSummary) => {
    setSendingCode(target.code);
    setError(null);
    try {
      await apiFetch(`/api/rooms/${encodeURIComponent(target.code)}/tracks`, {
        method: 'POST',
        body: JSON.stringify({
          playNow: false,
          resolvedTrack: {
            youtubeId: track.youtubeId,
            title: track.title,
            artist: track.artist,
            durationSec: track.durationSec,
            thumbnailUrl: track.thumbnailUrl,
          },
        }),
      });
      setSentCodes((prev) => {
        const next = new Set(prev);
        next.add(target.code);
        return next;
      });
      onNotify(`Added "${track.title}" to ${target.name}'s queue.`, 'success');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add track to that room.');
    } finally {
      setSendingCode(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="send-to-room-title"
      data-testid="send-to-room-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div className="flex max-h-[82vh] w-full max-w-md flex-col rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-[#242C3D] dark:bg-[#131822]">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-[#1E2636]">
          <div className="min-w-0">
            <h2
              id="send-to-room-title"
              className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Add to Another Room&apos;s Queue
            </h2>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {track.title} · {track.artist}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close send to room dialog"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {error && (
            <div
              role="alert"
              className="mb-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
            >
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-orange-500" aria-hidden="true" />
              <span>Loading rooms...</span>
            </div>
          ) : rooms.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No other rooms available to queue into
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Create another room or join a password-protected room to queue tracks there.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {rooms.map((target) => {
                const isSending = sendingCode === target.code;
                const isSent = sentCodes.has(target.code);
                return (
                  <li
                    key={target.code}
                    data-testid={`send-to-room-option-${target.code}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-[#242C3D] dark:bg-[#0B0E14]/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {target.name}
                        </span>
                        {target.hasPassword && (
                          <Lock className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-mono">{target.code}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Users className="h-3 w-3" aria-hidden="true" />
                          {target.onlineCount} online
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isSending}
                      data-testid={`send-to-room-submit-${target.code}`}
                      onClick={() => void handleSend(target)}
                      className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        isSent
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-orange-600 text-white hover:bg-orange-500'
                      }`}
                    >
                      {isSending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : isSent ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {isSent ? 'Added' : 'Add'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
