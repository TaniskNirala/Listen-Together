import { Check, Crown, Disc3, DoorOpen, History, Shield, Tag, UserMinus, UserPlus, X } from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import { getAvailabilityMeta } from '../shared/userStatus';
import type { ControlMode, RoomJoinRequest, RoomListener, RoomOfflineMember } from '../shared/types';

interface ListenersPanelProps {
  listeners: RoomListener[];
  offlineMembers?: RoomOfflineMember[];
  joinRequests: RoomJoinRequest[];
  currentUserId: number;
  isAdmin: boolean;
  controlMode: ControlMode;
  storeAllTimeHistory: boolean;
  togglingAllTimeHistory?: boolean;
  canManage: boolean;
  onOpenInviteModal: () => void;
  onApproveJoinRequest: (request: RoomJoinRequest) => void;
  onDeclineJoinRequest: (request: RoomJoinRequest) => void;
  onChangeControlMode: (mode: ControlMode) => void;
  onToggleAllTimeHistory?: (enabled: boolean) => void;
  onChangeMemberRole: (targetUserId: number, role: 'dj' | 'listener') => void;
  onKickMember: (targetUserId: number) => void;
}

export function ListenersPanel({
  listeners,
  offlineMembers = [],
  joinRequests,
  currentUserId,
  isAdmin,
  controlMode,
  storeAllTimeHistory,
  togglingAllTimeHistory = false,
  canManage,
  onOpenInviteModal,
  onApproveJoinRequest,
  onDeclineJoinRequest,
  onChangeControlMode,
  onToggleAllTimeHistory,
  onChangeMemberRole,
  onKickMember,
}: ListenersPanelProps) {
  const { resolveName, openNicknameModal } = useNicknames();
  return (
    <div className="flex h-full flex-col">
      {/* Room Control Mode Setting (visible to all, editable by host/admin) */}
      <div className="border-b border-slate-200 px-4 py-3 dark:border-[#1E2636]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
            Playback controls
          </span>
          {!canManage && (
            <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
              {controlMode === 'dj_only' ? 'Host & DJs only' : 'Everyone'}
            </span>
          )}
        </div>

        {canManage && (
          <div className="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-[#0B0E14]">
            <button
              type="button"
              onClick={() => onChangeControlMode('everyone')}
              className={`h-9 rounded-lg text-xs font-medium transition-colors ${
                controlMode === 'everyone'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Everyone
            </button>
            <button
              type="button"
              onClick={() => onChangeControlMode('dj_only')}
              className={`h-9 rounded-lg text-xs font-medium transition-colors ${
                controlMode === 'dj_only'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Host & DJs only
            </button>
          </div>
        )}

        {/* Admin-Only All-Time Song History Toggle */}
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-[#1E2636]/80">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
              <History className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
              <span>All-time song history</span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {storeAllTimeHistory
                ? 'Archiving every song played in this room for Stats.'
                : isAdmin
                ? 'Enable to archive every song played in this room.'
                : 'Recent 50 plays only (admin managed).'}
            </p>
          </div>
          {isAdmin && onToggleAllTimeHistory ? (
            <button
              type="button"
              role="switch"
              aria-checked={storeAllTimeHistory}
              aria-label="Toggle all-time song history for this room"
              data-testid="room-all-time-history-toggle"
              disabled={togglingAllTimeHistory}
              onClick={() => onToggleAllTimeHistory(!storeAllTimeHistory)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-50 ${
                storeAllTimeHistory
                  ? 'bg-orange-600'
                  : 'bg-slate-300 dark:bg-[#2A3347]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                  storeAllTimeHistory ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          ) : (
            <span
              data-testid="room-all-time-history-status"
              className={`shrink-0 text-[11px] font-medium ${
                storeAllTimeHistory
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {storeAllTimeHistory ? 'Recording' : 'Off'}
            </span>
          )}
        </div>
      </div>

      {/* Pending Join Requests */}
      {joinRequests.length > 0 && (
        <div
          data-testid="room-pending-join-requests"
          className="border-b border-emerald-500/25 bg-emerald-500/5 px-4 py-3 dark:bg-emerald-500/10"
        >
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            <DoorOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Join requests ({joinRequests.length})</span>
          </div>
          <ul className="space-y-2">
            {joinRequests.map((req) => {
              const requesterResolved = resolveName(req.requesterUserId, req.requesterUsername);
              return (
              <li
                key={req.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-[#242C3D] dark:bg-[#131822]"
              >
                <span
                  title={requesterResolved.isCustom ? `@${req.requesterUsername}` : undefined}
                  className="truncate text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  {requesterResolved.displayName}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onApproveJoinRequest(req)}
                    aria-label={`Approve ${req.requesterUsername} to join`}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-500"
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeclineJoinRequest(req)}
                    aria-label={`Decline ${req.requesterUsername}`}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-[#1E2636]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Online Listeners List */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {listeners.length} {listeners.length === 1 ? 'listener' : 'listeners'} in room
          </p>
          {canManage && (
            <button
              type="button"
              data-testid="listeners-invite-btn"
              onClick={onOpenInviteModal}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
            >
              <UserPlus className="h-3 w-3" aria-hidden="true" />
              Invite
            </button>
          )}
        </div>

        <ul className="divide-y divide-slate-200/70 dark:divide-[#1E2636]">
          {listeners.map((member) => {
            const isSelf = member.userId === currentUserId;
            const resolved = resolveName(member.userId, member.username);
            const roleLabel =
              member.role === 'host' ? 'Host' : member.role === 'dj' ? 'DJ' : 'Listener';
            const canModerate = canManage && !isSelf && member.role !== 'host';
            const availabilityMeta = getAvailabilityMeta(member.availability || 'online');
            const dotClass =
              member.availability && member.availability !== 'online'
                ? availabilityMeta.dotClass
                : member.inChat
                ? 'bg-emerald-500'
                : member.tabActive
                ? 'bg-emerald-400/80'
                : 'bg-slate-400 dark:bg-slate-600';

            return (
              <li
                key={member.userId}
                data-testid={`room-listener-${member.userId}`}
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`}
                      title={`${availabilityMeta.label} · ${
                        member.inChat
                          ? 'Active in chat (tab open on screen)'
                          : member.tabActive
                          ? 'Tab open on screen'
                          : 'Tab in background'
                      }`}
                      aria-hidden="true"
                    />
                    <span
                      data-testid={`room-listener-name-${member.userId}`}
                      className="truncate text-sm font-medium text-slate-900 dark:text-slate-100"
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
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {member.role === 'host' ? (
                      <Crown className="h-3 w-3 text-orange-500" aria-hidden="true" />
                    ) : member.role === 'dj' ? (
                      <Disc3 className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                    ) : null}
                    <span>{roleLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        member.inChat
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : member.tabActive
                          ? 'text-slate-600 dark:text-slate-300'
                          : 'text-slate-400 dark:text-slate-500'
                      }
                    >
                      {member.inChat ? 'In chat' : member.tabActive ? 'On screen' : 'Background'}
                    </span>
                    {member.availability && member.availability !== 'online' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className={availabilityMeta.textClass}>{availabilityMeta.label}</span>
                      </>
                    )}
                  </div>
                  {member.customText && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {member.customText}
                    </p>
                  )}
                </div>

                {!isSelf && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid={`room-edit-nickname-btn-${member.userId}`}
                      onClick={() =>
                        openNicknameModal({
                          focusUserId: member.userId,
                          fallbackUsername: member.username,
                        })
                      }
                      aria-label={`Edit nicknames with ${member.username}`}
                      title="Edit nicknames between you and this user"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-orange-600 dark:text-slate-500 dark:hover:bg-[#1E2636] dark:hover:text-orange-400"
                    >
                      <Tag className="h-3.5 w-3.5" />
                    </button>

                    {canModerate && (
                      <>
                        {member.role === 'listener' ? (
                          <button
                            type="button"
                            onClick={() => onChangeMemberRole(member.userId, 'dj')}
                            aria-label={`Promote ${member.username} to DJ`}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-[#242C3D] dark:text-slate-200 dark:hover:bg-[#1E2636]"
                          >
                            <Shield className="h-3 w-3" aria-hidden="true" />
                            Make DJ
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onChangeMemberRole(member.userId, 'listener')}
                            aria-label={`Demote ${member.username} to listener`}
                            className="inline-flex h-8 items-center rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-[#1E2636]"
                          >
                            Demote
                          </button>
                        )}

                        <button
                          type="button"
                          data-testid={`kick-member-btn-${member.userId}`}
                          onClick={() => onKickMember(member.userId)}
                          aria-label={`Kick ${member.username}`}
                          title="Kick from room"
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 px-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-950/40"
                        >
                          <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Kick</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {canManage && offlineMembers.length > 0 && (
          <div
            data-testid="room-offline-members"
            className="mt-4 border-t border-slate-200 pt-3 dark:border-[#1E2636]"
          >
            <p className="mb-2 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Joined earlier · Offline ({offlineMembers.length})
            </p>
            <ul className="divide-y divide-slate-200/70 dark:divide-[#1E2636]">
              {offlineMembers.map((member) => {
                const isSelf = member.userId === currentUserId;
                const resolved = resolveName(member.userId, member.username);
                const roleLabel =
                  member.role === 'host' ? 'Host' : member.role === 'dj' ? 'DJ' : 'Listener';
                const canKickOffline = !isSelf && member.role !== 'host';

                return (
                  <li
                    key={`offline-${member.userId}`}
                    data-testid={`room-offline-member-${member.userId}`}
                    className="flex items-center justify-between gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600"
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-medium text-slate-700 dark:text-slate-300">
                          {resolved.displayName}
                        </span>
                        {resolved.isCustom && (
                          <span className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                            @{member.username}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {roleLabel} · Offline
                      </p>
                    </div>

                    {canKickOffline && (
                      <button
                        type="button"
                        data-testid={`kick-member-btn-${member.userId}`}
                        onClick={() => onKickMember(member.userId)}
                        aria-label={`Kick ${member.username}`}
                        title="Kick from room"
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-red-200 px-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Kick</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
