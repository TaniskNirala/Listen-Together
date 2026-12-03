import { ArrowRight, Lock, UserPlus, X } from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import type { RoomInvite } from '../shared/types';

interface InviteNotificationBannerProps {
  invites: RoomInvite[];
  activeRoomCode: string | null;
  onAccept: (invite: RoomInvite) => void;
  onDecline: (invite: RoomInvite) => void;
}

export function InviteNotificationBanner({
  invites,
  activeRoomCode,
  onAccept,
  onDecline,
}: InviteNotificationBannerProps) {
  const { resolveName } = useNicknames();
  const visibleInvites = invites.filter((inv) => inv.roomCode !== activeRoomCode).slice(0, 2);
  if (visibleInvites.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed left-4 top-20 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2.5 sm:left-auto sm:right-4"
    >
      {visibleInvites.map((invite) => {
        const inviter = resolveName(invite.inviterUserId, invite.inviterUsername);
        return (
        <div
          key={invite.id}
          data-testid={`room-invite-banner-${invite.roomCode}`}
          className="pointer-events-auto rounded-2xl border border-orange-500/35 bg-white p-3.5 shadow-2xl dark:border-orange-500/35 dark:bg-[#131822]"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400">
              <UserPlus className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                <span
                  title={inviter.isCustom ? `@${invite.inviterUsername}` : undefined}
                  className="font-semibold text-slate-900 dark:text-slate-100"
                >
                  {inviter.displayName}
                </span>{' '}
                invited you to join
              </p>
              <div className="mt-0.5 flex items-center gap-1.5">
                <p className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {invite.roomName}
                </p>
                {invite.hasPassword && (
                  <Lock
                    className="h-3 w-3 shrink-0 text-slate-400"
                    aria-label="Password protected (skipped via invite)"
                  />
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  data-testid={`accept-invite-btn-${invite.roomCode}`}
                  onClick={() => onAccept(invite)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-orange-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-orange-500"
                >
                  Join room
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid={`decline-invite-btn-${invite.roomCode}`}
                  onClick={() => onDecline(invite)}
                  className="inline-flex h-8 items-center rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-[#1A202E]"
                >
                  Decline
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDecline(invite)}
              aria-label={`Dismiss invite to ${invite.roomName}`}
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
