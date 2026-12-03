import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Eye, EyeOff, Tag, UserPen, X } from 'lucide-react';
import { getAvailabilityMeta, sanitizeCustomStatusText } from '../shared/userStatus';
import type { AuthUser, UserAvailability, UserStatusPreference } from '../shared/types';

interface UserStatusPopoverProps {
  user: AuthUser;
  status: UserStatusPreference;
  onUpdateStatus: (patch: Partial<UserStatusPreference>) => void;
  onOpenNicknames: () => void;
  onOpenRename: () => void;
}

const AVAILABILITY_OPTIONS: UserAvailability[] = ['online', 'idle', 'dnd', 'invisible'];

export function UserStatusPopover({
  user,
  status,
  onUpdateStatus,
  onOpenNicknames,
  onOpenRename,
}: UserStatusPopoverProps) {
  const [open, setOpen] = useState(false);
  const [draftText, setDraftText] = useState(status.customText);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraftText(status.customText);
  }, [status.customText]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const meta = getAvailabilityMeta(status.availability);

  const handleSaveCustomText = (e: FormEvent) => {
    e.preventDefault();
    onUpdateStatus({ customText: sanitizeCustomStatusText(draftText) });
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="status-picker-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Account and status (${user.username} — ${meta.label})`}
        title={`${user.username} · ${meta.label}${status.customText ? ` · ${status.customText}` : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 sm:h-10 sm:px-3 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1A202E]"
      >
        <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-100 font-display text-[11px] font-bold text-slate-700 uppercase dark:bg-[#1E2636] dark:text-slate-200">
          {user.username.slice(0, 1)}
          <span
            aria-hidden="true"
            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-[#131822] ${meta.dotClass}`}
          />
        </span>
        <span className="hidden max-w-[110px] truncate sm:inline">{user.username}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="User status settings"
          data-testid="status-picker-popover"
          className="absolute right-0 top-full z-50 mt-2 w-72 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]"
        >
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-slate-200 pb-2.5 dark:border-[#1E2636]">
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                {user.username}
              </p>
              <p className={`text-xs font-medium ${meta.textClass}`}>{meta.label}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close status menu"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1E2636] dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Availability Options */}
          <div className="space-y-1" role="radiogroup" aria-label="Availability status">
            {AVAILABILITY_OPTIONS.map((option) => {
              const info = getAvailabilityMeta(option);
              const selected = status.availability === option;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`status-option-${option}`}
                  onClick={() => onUpdateStatus({ availability: option })}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? 'bg-slate-100 text-slate-900 dark:bg-[#1E2636] dark:text-slate-100'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-[#1A202E]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${info.dotClass}`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold">{info.label}</p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {info.description}
                      </p>
                    </div>
                  </div>
                  {selected && (
                    <Check
                      className="h-3.5 w-3.5 shrink-0 text-orange-600 dark:text-orange-400"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Custom Status Message */}
          <form
            onSubmit={handleSaveCustomText}
            className="mt-3 border-t border-slate-200 pt-3 dark:border-[#1E2636]"
          >
            <label
              htmlFor="custom-status-input"
              className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-slate-400"
            >
              Custom status
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="custom-status-input"
                data-testid="custom-status-input"
                type="text"
                maxLength={60}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder="e.g. Chilling with lo-fi"
                className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
              />
              <button
                type="submit"
                data-testid="save-custom-status-btn"
                className="inline-flex h-9 shrink-0 items-center rounded-lg bg-orange-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-orange-500"
              >
                Save
              </button>
            </div>
            {status.customText && (
              <button
                type="button"
                onClick={() => {
                  setDraftText('');
                  onUpdateStatus({ customText: '' });
                }}
                className="mt-1.5 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              >
                Clear custom status
              </button>
            )}
          </form>

          {/* Share Current Room Toggle */}
          <div className="mt-3 border-t border-slate-200 pt-2.5 dark:border-[#1E2636]">
            <button
              type="button"
              role="switch"
              aria-checked={status.showRoomActivity}
              data-testid="toggle-room-activity-btn"
              onClick={() => onUpdateStatus({ showRoomActivity: !status.showRoomActivity })}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-slate-700 transition-colors hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-[#1A202E]"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                {status.showRoomActivity ? (
                  <Eye className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                )}
                Show my current room
              </span>
              <span
                className={`text-[11px] font-semibold ${
                  status.showRoomActivity
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {status.showRoomActivity ? 'On' : 'Off'}
              </span>
            </button>

            <button
              type="button"
              data-testid="open-nicknames-btn"
              onClick={() => {
                setOpen(false);
                onOpenNicknames();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-[#1A202E]"
            >
              <Tag className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
              Nicknames
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenRename();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-[#1A202E]"
            >
              <UserPen className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              Change username
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
