import { useMemo } from 'react';
import {
  ArrowRight,
  Clock,
  EyeOff,
  Headphones,
  Lock,
  Radio,
  Tag,
  UserPlus,
  Users,
} from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import {
  canRequestJoinMemberRoom,
  formatMemberActivityLine,
  getAvailabilityMeta,
  sortOnlineMembers,
} from '../shared/userStatus';
import type { OnlineMemberPresence, UserStatusPreference } from '../shared/types';

interface OnlineMembersPanelProps {
  members: OnlineMemberPresence[];
  currentUserId: number;
  activeRoomCode: string | null;
  myStatus: UserStatusPreference;
  outgoingJoinRequestCodes: string[];
  onRequestJoinRoom: (roomCode: string, targetUserId: number) => void;
  onEnterRoom: (roomCode: string) => void;
  onGoOnline: () => void;
}

export function OnlineMembersPanel({
  members,
  currentUserId,
  activeRoomCode,
  myStatus,
  outgoingJoinRequestCodes,
  onRequestJoinRoom,
  onEnterRoom,
  onGoOnline,
}: OnlineMembersPanelProps) {
  const { resolveName, openNicknameModal } = useNicknames();
  const sortedMembers = useMemo(
    () => sortOnlineMembers(members, currentUserId),
    [members, currentUserId]
  );

  const pendingCodeSet = useMemo(
    () => new Set(outgoingJoinRequestCodes.map((c) => c.toUpperCase())),
    [outgoingJoinRequestCodes]
  );

  return (
    <section
      aria-labelledby="online-members-heading"
      data-testid="online-members-panel"
      className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-[#242C3D] dark:bg-[#131822]"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2
            id="online-members-heading"
            className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
          >
            Online Members
          </h2>
          <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
            · {sortedMembers.length} online
          </span>
        </div>

        {myStatus.availability === 'invisible' && (
          <button
            type="button"
            onClick={onGoOnline}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
          >
            <EyeOff className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            Invisible · Go online
          </button>
        )}
      </div>

      {sortedMembers.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-[#1A202E] dark:text-slate-400">
            <Users className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            {myStatus.availability === 'invisible'
              ? 'You are currently invisible'
              : 'No other members online right now'}
          </p>
          <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">
            When members come online or enter a room, their live activity appears here.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-200 dark:divide-[#1E2636]">
          {sortedMembers.map((member) => {
            const isSelf = member.userId === currentUserId;
            const resolved = resolveName(member.userId, member.username);
            const statusMeta = getAvailabilityMeta(member.availability);
            const activity = formatMemberActivityLine(member);
            const roomCode = member.room?.code ?? null;
            const requestEligibility = canRequestJoinMemberRoom({
              viewerUserId: currentUserId,
              member,
              viewerCurrentRoomCode: activeRoomCode,
            });
            const isRequested = Boolean(roomCode && pendingCodeSet.has(roomCode.toUpperCase()));
            const isViewerInSameRoom = Boolean(
              roomCode && activeRoomCode && roomCode.toUpperCase() === activeRoomCode.toUpperCase()
            );

            return (
              <li
                key={member.userId}
                data-testid={`online-member-${member.username}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0.5 last:pb-0.5"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {/* Avatar + Discord-style bottom-right status indicator */}
                  <div className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 font-display text-sm font-bold text-slate-700 uppercase dark:bg-[#1E2636] dark:text-slate-200">
                    {resolved.displayName.slice(0, 1)}
                    <span
                      title={statusMeta.label}
                      aria-hidden="true"
                      className={`absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-white dark:ring-[#131822] ${statusMeta.dotClass}`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span
                        data-testid={`online-member-name-${member.userId}`}
                        className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100"
                      >
                        {resolved.displayName}
                      </span>
                      {resolved.isCustom && (
                        <span className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                          @{member.username}
                        </span>
                      )}
                      {isSelf && (
                        <span className="text-xs text-slate-400 dark:text-slate-500">(you)</span>
                      )}
                      {!isSelf && (
                        <button
                          type="button"
                          data-testid={`edit-nickname-btn-${member.userId}`}
                          onClick={() =>
                            openNicknameModal({
                              focusUserId: member.userId,
                              fallbackUsername: member.username,
                            })
                          }
                          aria-label={`Edit nicknames with ${member.username}`}
                          title="Edit nicknames between you and this user"
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-orange-600 dark:text-slate-500 dark:hover:bg-[#1E2636] dark:hover:text-orange-400"
                        >
                          <Tag className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                      <span aria-hidden="true" className="text-xs text-slate-300 dark:text-slate-600">
                        ·
                      </span>
                      <span className={`text-xs font-medium ${statusMeta.textClass}`}>
                        {statusMeta.label}
                      </span>
                    </div>

                    {member.customText && (
                      <p className="mt-0.5 truncate text-xs text-slate-600 dark:text-slate-300">
                        {member.customText}
                      </p>
                    )}

                    {/* Room Activity Row */}
                    {member.room ? (
                      <div className="mt-1 min-w-0 space-y-0.5 text-xs">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="inline-flex min-w-0 items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                            {member.room.isPlaying ? (
                              <Headphones className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span className="truncate">{activity.primary}</span>
                          </span>
                          {member.room.hasPassword && (
                            <Lock
                              className="h-3 w-3 shrink-0 text-slate-400"
                              aria-label="Password protected room"
                            />
                          )}
                        </div>
                        {activity.secondary && (
                          <p className="truncate text-slate-500 dark:text-slate-400">
                            {activity.secondary}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">
                        {activity.primary}
                      </p>
                    )}
                  </div>
                </div>

                {/* Request to Join / Return to Room CTA */}
                <div className="flex shrink-0 items-center gap-2">
                  {member.room && requestEligibility.allowed && (
                    <button
                      type="button"
                      disabled={isRequested}
                      data-testid={
                        isRequested
                          ? `request-join-pending-${member.room.code}`
                          : `request-join-btn-${member.room.code}`
                      }
                      onClick={() => onRequestJoinRoom(member.room!.code, member.userId)}
                      aria-label={
                        isRequested
                          ? `Join request pending for ${member.room.name}`
                          : `Request to join ${member.username} in ${member.room.name}`
                      }
                      className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-xs font-semibold transition-colors ${
                        isRequested
                          ? 'cursor-default border border-slate-200 bg-slate-50 text-slate-500 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-400'
                          : 'border border-orange-500/40 bg-orange-500/10 text-orange-700 hover:bg-orange-500/20 dark:text-orange-300 dark:hover:bg-orange-500/20'
                      }`}
                    >
                      {isRequested ? (
                        <>
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          Requested
                        </>
                      ) : (
                        <>
                          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          Request to join
                        </>
                      )}
                    </button>
                  )}

                  {member.room && isViewerInSameRoom && (
                    <button
                      type="button"
                      onClick={() => onEnterRoom(member.room!.code)}
                      className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
                    >
                      Open room
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
