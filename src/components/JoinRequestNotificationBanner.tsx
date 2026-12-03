import { Check, DoorOpen, X } from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import type { RoomJoinRequest } from '../shared/types';

interface JoinRequestNotificationBannerProps {
  requests: RoomJoinRequest[];
  onApprove: (request: RoomJoinRequest) => void;
  onDecline: (request: RoomJoinRequest) => void;
}

export function JoinRequestNotificationBanner({
  requests,
  onApprove,
  onDecline,
}: JoinRequestNotificationBannerProps) {
  const { resolveName } = useNicknames();
  const visibleRequests = requests.slice(0, 3);
  if (visibleRequests.length === 0) return null;

  return (
    <div
      aria-live="polite"
      data-testid="join-request-banner-stack"
      className="pointer-events-none fixed left-4 top-20 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2.5 sm:left-auto sm:right-4"
    >
      {visibleRequests.map((req) => {
        const requester = resolveName(req.requesterUserId, req.requesterUsername);
        return (
        <div
          key={req.id}
          data-testid={`join-request-banner-${req.requesterUsername}`}
          className="pointer-events-auto rounded-2xl border border-emerald-500/35 bg-white p-3.5 shadow-2xl dark:border-emerald-500/35 dark:bg-[#131822]"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <DoorOpen className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                <span
                  title={requester.isCustom ? `@${req.requesterUsername}` : undefined}
                  className="font-semibold text-slate-900 dark:text-slate-100"
                >
                  {requester.displayName}
                </span>{' '}
                requested to join
              </p>
              <p className="mt-0.5 truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                {req.roomName}
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  data-testid={`approve-join-request-btn-${req.requesterUsername}`}
                  onClick={() => onApprove(req)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-500"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Approve
                </button>
                <button
                  type="button"
                  data-testid={`decline-join-request-btn-${req.requesterUsername}`}
                  onClick={() => onDecline(req)}
                  className="inline-flex h-8 items-center rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-[#1A202E]"
                >
                  Decline
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDecline(req)}
              aria-label={`Decline join request from ${req.requesterUsername}`}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1E2636] dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        );
      })}
    </div>
  );
}
