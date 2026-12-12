import { useEffect, useMemo, useRef, useState } from 'react';
import { SmilePlus, Sparkles, X } from 'lucide-react';
import {
  QUICK_REACTION_EMOJIS,
  REACTION_EMOJIS,
  REACTION_GROUPS,
  SPECIAL_REACTIONS,
  getSpecialReaction,
  normalizeReactionEmoji,
  type SpecialReactionDefinition,
} from '../shared/validation';

const RECENT_REACTIONS_STORAGE_KEY = 'pulseroom-recent-reactions';
const MAX_RECENT_REACTIONS = 6;

interface ReactionPickerProps {
  onSendReaction: (emoji: string) => void;
  align?: 'left' | 'right';
  compact?: boolean;
}

function SpecialReactionCard({
  special,
  popped,
  fullWidth = false,
  onSelect,
}: {
  special: SpecialReactionDefinition;
  popped: boolean;
  fullWidth?: boolean;
  onSelect: () => void;
}) {
  const toneClass =
    special.id === 'love_you'
      ? 'border-rose-400/40 bg-gradient-to-br from-rose-500/15 via-pink-500/15 to-red-500/15 hover:border-rose-400/70 hover:from-rose-500/25 hover:to-red-500/25 dark:border-rose-400/35'
      : special.id === 'us'
      ? 'border-fuchsia-400/40 bg-gradient-to-br from-fuchsia-500/15 via-rose-500/15 to-amber-500/15 hover:border-amber-400/70 hover:from-fuchsia-500/25 hover:to-amber-500/25 dark:border-amber-400/35'
      : 'border-indigo-400/40 bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-cyan-500/15 hover:border-cyan-400/70 hover:from-indigo-500/25 hover:to-cyan-500/25 dark:border-cyan-400/35';

  const labelToneClass =
    special.id === 'love_you'
      ? 'text-rose-700 dark:text-rose-200'
      : special.id === 'us'
      ? 'text-fuchsia-700 dark:text-amber-200'
      : 'text-indigo-700 dark:text-cyan-200';

  return (
    <button
      type="button"
      data-testid={`special-reaction-${special.id}`}
      onClick={onSelect}
      aria-label={`Send special ${special.label} reaction`}
      className={`group relative flex items-center gap-2.5 overflow-hidden rounded-xl border px-3 py-2 text-left transition-all active:scale-95 ${toneClass} ${
        fullWidth ? 'sm:col-span-2' : ''
      } ${popped ? 'scale-105 ring-2 ring-rose-400/60' : ''}`}
    >
      <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/75 text-lg shadow-sm dark:bg-slate-950/60">
        {special.emoji}
        <span className="absolute -right-1 -top-1 text-[11px] leading-none">
          {special.accentEmoji}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-xs font-bold ${labelToneClass}`}>
          {special.label}
        </span>
        <span className="block truncate text-[10px] text-slate-600 dark:text-slate-400">
          {special.subtitle}
        </span>
      </span>
    </button>
  );
}

export function ReactionPicker({
  onSendReaction,
  align = 'left',
  compact = false,
}: ReactionPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState<string>('all');
  const [lastPopped, setLastPopped] = useState<string | null>(null);
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(RECENT_REACTIONS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((item) => (typeof item === 'string' ? normalizeReactionEmoji(item) : null))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .slice(0, MAX_RECENT_REACTIONS);
    } catch {
      return [];
    }
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (popTimerRef.current) window.clearTimeout(popTimerRef.current);
    };
  }, []);

  const triggerReaction = (emoji: string) => {
    onSendReaction(emoji);
    setLastPopped(emoji);
    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, MAX_RECENT_REACTIONS);
      try {
        window.localStorage.setItem(RECENT_REACTIONS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    if (popTimerRef.current) window.clearTimeout(popTimerRef.current);
    popTimerRef.current = window.setTimeout(() => setLastPopped(null), 220);
  };

  const visibleGroups = useMemo(() => {
    if (activeGroupId === 'special') return [];
    if (activeGroupId === 'all') return REACTION_GROUPS;
    return REACTION_GROUPS.filter((g) => g.id === activeGroupId);
  }, [activeGroupId]);

  const showSpecialSpotlight = activeGroupId === 'all' || activeGroupId === 'special';

  const buttonSize = compact ? 'h-7 w-7 text-[15px] sm:h-8 sm:w-8 sm:text-base' : 'h-8 w-8 text-base';

  return (
    <div
      ref={rootRef}
      className="relative flex flex-wrap items-center gap-0.5 sm:gap-1"
      role="group"
      aria-label="Quick reactions"
    >
      {QUICK_REACTION_EMOJIS.map((emoji, idx) => (
        <button
          key={emoji}
          type="button"
          onClick={() => triggerReaction(emoji)}
          aria-label={`React with ${emoji}`}
          className={`${compact && idx >= 4 ? 'hidden sm:flex' : 'flex'} ${buttonSize} items-center justify-center rounded-lg transition-transform hover:bg-slate-100 active:scale-125 dark:hover:bg-[#1A202E] ${
            lastPopped === emoji ? 'scale-125 bg-orange-500/15' : ''
          }`}
        >
          {emoji}
        </button>
      ))}

      {SPECIAL_REACTIONS.map((special) => {
        const toneClass =
          special.id === 'love_you'
            ? 'border-rose-400/35 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 dark:border-rose-400/30 dark:text-rose-300'
            : special.id === 'us'
            ? 'border-amber-400/35 bg-gradient-to-r from-fuchsia-500/10 to-amber-500/10 text-fuchsia-700 hover:from-fuchsia-500/20 hover:to-amber-500/20 dark:border-amber-400/30 dark:text-amber-200'
            : 'border-cyan-400/35 bg-gradient-to-r from-indigo-500/10 to-cyan-500/10 text-indigo-700 hover:from-indigo-500/20 hover:to-cyan-500/20 dark:border-cyan-400/30 dark:text-cyan-200';
        return (
          <button
            key={special.id}
            type="button"
            data-testid={`quick-special-${special.id}`}
            onClick={() => triggerReaction(special.token)}
            aria-label={`Send special ${special.label} reaction`}
            title={`Send special "${special.label}" reaction`}
            className={`flex items-center gap-1 rounded-lg border px-1.5 font-semibold transition-all active:scale-110 ${
              compact ? 'h-7 text-[11px] sm:h-8 sm:px-2' : 'h-8 px-2 text-xs'
            } ${toneClass} ${lastPopped === special.token ? 'scale-110 ring-1 ring-rose-400/60' : ''}`}
          >
            <span className="leading-none">{special.accentEmoji}</span>
            <span>{compact ? special.shortLabel : special.label}</span>
          </button>
        );
      })}

      <button
        type="button"
        data-testid="more-reactions-btn"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={open ? 'Close more reactions' : 'More reactions'}
        aria-expanded={open}
        title={`More reactions (${REACTION_EMOJIS.length})`}
        className={`flex ${buttonSize} items-center justify-center rounded-lg transition-colors ${
          open
            ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
            : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
        }`}
      >
        <SmilePlus className="h-4 w-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="All reactions"
          data-testid="reactions-popover"
          className={`absolute bottom-full z-40 mb-2 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl sm:w-[368px] dark:border-[#2A3347] dark:bg-[#131822] ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Reactions
              </span>
              <span className="font-mono text-[10px] font-medium text-slate-400 tabular-nums dark:text-slate-500">
                {REACTION_EMOJIS.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close reactions tray"
              className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1E2636] dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Category filter bar */}
          <div
            role="tablist"
            aria-label="Reaction categories"
            className="mb-2.5 flex flex-wrap items-center gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeGroupId === 'all'}
              onClick={() => setActiveGroupId('all')}
              className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                activeGroupId === 'all'
                  ? 'bg-orange-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-[#1A202E] dark:text-slate-300 dark:hover:bg-[#232B3D]'
              }`}
            >
              All
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeGroupId === 'special'}
              onClick={() => setActiveGroupId('special')}
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                activeGroupId === 'special'
                  ? 'bg-gradient-to-r from-rose-600 to-fuchsia-600 text-white'
                  : 'bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 dark:text-rose-300'
              }`}
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Special
            </button>
            {REACTION_GROUPS.map((group) => (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={activeGroupId === group.id}
                onClick={() => setActiveGroupId(group.id)}
                className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                  activeGroupId === group.id
                    ? 'bg-orange-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-[#1A202E] dark:text-slate-300 dark:hover:bg-[#232B3D]'
                }`}
              >
                {group.label}
              </button>
            ))}
          </div>

          <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
            {showSpecialSpotlight && (
              <div>
                <p className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-rose-500 dark:text-rose-300">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  Special Reactions
                </p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {SPECIAL_REACTIONS.map((special) => (
                    <SpecialReactionCard
                      key={special.id}
                      special={special}
                      fullWidth={special.id === 'relatable'}
                      popped={lastPopped === special.token}
                      onSelect={() => triggerReaction(special.token)}
                    />
                  ))}
                </div>
              </div>
            )}

            {activeGroupId === 'all' && recentEmojis.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Recent
                </p>
                <div className="grid grid-cols-6 gap-1">
                  {recentEmojis.map((emoji) => {
                    const special = getSpecialReaction(emoji);
                    if (special) {
                      const recentToneClass =
                        special.id === 'love_you'
                          ? 'border-rose-400/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                          : special.id === 'us'
                          ? 'border-amber-400/35 bg-fuchsia-500/10 text-fuchsia-700 dark:text-amber-200'
                          : 'border-cyan-400/35 bg-indigo-500/10 text-indigo-700 dark:text-cyan-200';
                      return (
                        <button
                          key={`recent-${emoji}`}
                          type="button"
                          onClick={() => triggerReaction(emoji)}
                          aria-label={`React with recent ${special.label}`}
                          title={special.label}
                          className={`flex h-10 w-10 flex-col items-center justify-center rounded-lg border transition-transform hover:scale-105 active:scale-115 ${recentToneClass} ${
                            lastPopped === emoji ? 'scale-110 ring-1 ring-rose-400' : ''
                          }`}
                        >
                          <span className="text-sm leading-none">{special.accentEmoji}</span>
                          <span className="mt-0.5 max-w-[36px] truncate text-[8px] font-bold leading-none">
                            {special.shortLabel}
                          </span>
                        </button>
                      );
                    }
                    return (
                      <button
                        key={`recent-${emoji}`}
                        type="button"
                        onClick={() => triggerReaction(emoji)}
                        aria-label={`React with recent ${emoji}`}
                        className={`flex h-10 w-10 items-center justify-center rounded-lg text-xl transition-transform hover:scale-110 hover:bg-slate-100 active:scale-125 dark:hover:bg-[#1E2636] ${
                          lastPopped === emoji ? 'scale-125 bg-orange-500/20' : ''
                        }`}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {visibleGroups.map((group) => (
              <div key={group.id}>
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group.label}
                </p>
                <div className="grid grid-cols-6 gap-1">
                  {group.emojis.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => triggerReaction(emoji)}
                      aria-label={`React with ${emoji}`}
                      className={`flex h-10 w-10 items-center justify-center rounded-lg text-xl transition-transform hover:scale-110 hover:bg-slate-100 active:scale-125 dark:hover:bg-[#1E2636] ${
                        lastPopped === emoji ? 'scale-125 bg-orange-500/20' : ''
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
