import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  Loader2,
  Search,
  Send,
  Share2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import { buildRoomInviteUrl } from '../shared/likesAndInvites';
import type { InvitableUser } from '../shared/types';

interface InviteRoomModalProps {
  roomCode: string;
  roomName: string;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
  onClose: () => void;
}

export function InviteRoomModal({
  roomCode,
  roomName,
  onNotify,
  onClose,
}: InviteRoomModalProps) {
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<InvitableUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [sendingUserId, setSendingUserId] = useState<number | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const inviteUrl = useMemo(
    () => buildRoomInviteUrl(window.location.origin, roomCode),
    [roomCode]
  );

  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingUsers(true);
      try {
        const params = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
        const data = await apiFetch<{ users: InvitableUser[] }>(
          `/api/rooms/${encodeURIComponent(roomCode)}/invitable-users${params}`
        );
        if (!cancelled) {
          setUsers(data.users);
        }
      } catch (err) {
        if (!cancelled) {
          onNotify(err instanceof ApiError ? err.message : 'Failed to load members.', 'error');
        }
      } finally {
        if (!cancelled) setLoadingUsers(false);
      }
    }, query ? 180 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [roomCode, query, onNotify]);

  const handleCopyText = async (text: string, type: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(text);
      if (type === 'link') {
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 1800);
        onNotify('Invite link copied to clipboard.', 'success');
      } else {
        setCopiedCode(true);
        window.setTimeout(() => setCopiedCode(false), 1800);
        onNotify(`Room code ${roomCode} copied.`, 'success');
      }
    } catch {
      onNotify(`Share room code: ${roomCode}`, 'info');
    }
  };

  const handleNativeShare = async () => {
    if (!canNativeShare) return;
    try {
      await navigator.share({
        title: `Join "${roomName}" on PulseRoom`,
        text: `Listen together in "${roomName}" (Room code: ${roomCode})`,
        url: inviteUrl,
      });
    } catch {
      // User dismissed share sheet
    }
  };

  const handleSendInvite = async (target: InvitableUser) => {
    setSendingUserId(target.id);
    try {
      await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/invites`, {
        method: 'POST',
        body: JSON.stringify({ targetUserId: target.id }),
      });
      setUsers((prev) =>
        prev.map((u) => (u.id === target.id ? { ...u, alreadyInvited: true } : u))
      );
      onNotify(`Invited ${target.username} to "${roomName}".`, 'success');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not send invite.', 'error');
    } finally {
      setSendingUserId(null);
    }
  };

  const handleRevokeInvite = async (target: InvitableUser) => {
    setSendingUserId(target.id);
    try {
      await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/invites/${target.id}`, {
        method: 'DELETE',
      });
      setUsers((prev) =>
        prev.map((u) => (u.id === target.id ? { ...u, alreadyInvited: false } : u))
      );
      onNotify(`Revoked invite for ${target.username}.`, 'info');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not revoke invite.', 'error');
    } finally {
      setSendingUserId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="invite-room-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-[#1E2636]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400">
              <UserPlus className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="invite-room-modal-title"
                className="truncate font-display text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Invite to room
              </h2>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {roomName} · {roomCode}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invite modal"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Section 1: Invite PulseRoom Members Directly */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="invite-member-search"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Invite people directly
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Invite-only by creator
              </span>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="invite-member-search"
                data-testid="invite-member-search"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by username..."
                className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
              />
            </div>

            <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 dark:border-[#1E2636] dark:bg-[#0B0E14]/60">
              {loadingUsers ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500 dark:text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Loading members...
                </div>
              ) : users.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {query.trim()
                    ? `No accounts match "${query.trim()}".`
                    : 'No other accounts yet — share the invite link below!'}
                </div>
              ) : (
                <ul className="divide-y divide-slate-200/70 dark:divide-[#1E2636]">
                  {users.map((member) => {
                    const isSending = sendingUserId === member.id;
                    return (
                      <li
                        key={member.id}
                        data-testid={`invitable-user-${member.username}`}
                        className="flex items-center justify-between gap-3 px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              member.online
                                ? 'bg-emerald-500'
                                : 'bg-slate-300 dark:bg-slate-600'
                            }`}
                            title={member.online ? 'Online' : 'Offline'}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {member.username}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {member.alreadyInRoom
                                ? 'In this room'
                                : member.online
                                ? 'Online now'
                                : 'Offline'}
                            </p>
                          </div>
                        </div>

                        {member.alreadyInRoom ? (
                          <span className="shrink-0 text-xs font-medium text-slate-400 dark:text-slate-500">
                            Joined
                          </span>
                        ) : member.alreadyInvited ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              data-testid={`invite-user-btn-${member.username}`}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Invited
                            </span>
                            <button
                              type="button"
                              disabled={isSending}
                              onClick={() => void handleRevokeInvite(member)}
                              data-testid={`revoke-invite-btn-${member.username}`}
                              aria-label={`Revoke invite for ${member.username}`}
                              className="inline-flex h-8 items-center rounded-lg border border-slate-200 px-2 text-xs font-medium text-slate-600 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                            >
                              Revoke
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isSending}
                            onClick={() => void handleSendInvite(member)}
                            data-testid={`invite-user-btn-${member.username}`}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-orange-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-50"
                          >
                            {isSending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Send className="h-3 w-3" aria-hidden="true" />
                            )}
                            Invite
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Section 2: Shareable Invite Link & Room Code */}
          <div className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-[#1E2636]">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              Share invite link or code
            </p>

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={inviteUrl}
                aria-label="Room invite link"
                onFocus={(e) => e.currentTarget.select()}
                className="h-9 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-700 focus:border-orange-500 focus:outline-none dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-300"
              />
              <button
                type="button"
                data-testid="copy-invite-link-btn"
                onClick={() => void handleCopyText(inviteUrl, 'link')}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
              >
                {copiedLink ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copiedLink ? 'Copied' : 'Copy link'}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-[#1E2636] dark:bg-[#0B0E14]/60">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Room code</span>
                <span className="font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-slate-100">
                  {roomCode}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="copy-invite-code-btn"
                  onClick={() => void handleCopyText(roomCode, 'code')}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
                >
                  {copiedCode ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {copiedCode ? 'Copied' : 'Copy code'}
                </button>
                {canNativeShare && (
                  <button
                    type="button"
                    onClick={() => void handleNativeShare()}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
                  >
                    <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Share
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
