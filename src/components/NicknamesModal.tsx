import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Loader2, RotateCcw, Search, Tag, Users, X } from 'lucide-react';
import { MAX_NICKNAME_LENGTH, validateNickname } from '../shared/nicknames';
import type { AuthUser, NicknameEntry, NicknamePeer } from '../shared/types';
import type { NicknameModalTab } from '../contexts/NicknameContext';

interface NicknamesModalProps {
  currentUser: AuthUser;
  seenByMe: Record<number, NicknameEntry>;
  howOthersSeeMe: Record<number, NicknameEntry>;
  peers: NicknamePeer[];
  initialTab: NicknameModalTab;
  focusUserId: number | null;
  focusFallbackUsername?: string | null;
  onSaveNickname: (viewerId: number, targetId: number, nickname: string) => Promise<boolean>;
  onClose: () => void;
}

interface PairRowEditorProps {
  testIdPrefix: string;
  title: string;
  subtitle: string;
  placeholder: string;
  currentEntry?: NicknameEntry;
  defaultDisplayName: string;
  busy: boolean;
  onSave: (value: string) => Promise<void>;
  onClear: () => Promise<void>;
}

function PairRowEditor({
  testIdPrefix,
  title,
  subtitle,
  placeholder,
  currentEntry,
  defaultDisplayName,
  busy,
  onSave,
  onClear,
}: PairRowEditorProps) {
  const savedNick = currentEntry?.nickname ?? '';
  const [draft, setDraft] = useState(savedNick);
  const [localError, setLocalError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    setDraft(savedNick);
  }, [savedNick]);

  const trimmedDraft = draft.trim().replace(/\s+/g, ' ');
  const isDirty = trimmedDraft !== savedNick;
  const hasCustom = Boolean(savedNick);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const check = validateNickname(draft);
    if (!check.valid) {
      setLocalError(check.error || 'Invalid nickname.');
      return;
    }
    await onSave(check.cleaned);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1400);
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-testid={`${testIdPrefix}-form`}
      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-[#1E2636] dark:bg-[#0B0E14]/70"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>
        <div className="shrink-0 text-right">
          <span
            data-testid={`${testIdPrefix}-active-label`}
            className={`inline-block max-w-[140px] truncate rounded-md px-2 py-0.5 text-[11px] font-semibold ${
              hasCustom
                ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300'
                : 'bg-slate-200/70 text-slate-600 dark:bg-[#1E2636] dark:text-slate-400'
            }`}
          >
            {hasCustom ? savedNick : defaultDisplayName}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <input
          type="text"
          data-testid={`${testIdPrefix}-input`}
          maxLength={MAX_NICKNAME_LENGTH}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (localError) setLocalError(null);
          }}
          placeholder={placeholder}
          aria-label={title}
          className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#131822] dark:text-slate-100"
        />

        <button
          type="submit"
          data-testid={`${testIdPrefix}-save-btn`}
          disabled={busy || !isDirty}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-orange-500 disabled:cursor-default disabled:opacity-45"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : justSaved ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : null}
          {justSaved ? 'Saved' : 'Save'}
        </button>

        {hasCustom && (
          <button
            type="button"
            data-testid={`${testIdPrefix}-reset-btn`}
            disabled={busy}
            onClick={() => void onClear()}
            title="Reset to username"
            aria-label={`Reset ${title} to default username`}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {localError ? (
        <p className="mt-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
          {localError}
        </p>
      ) : currentEntry?.updatedByUsername ? (
        <p className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
          Last edited by {currentEntry.updatedByUsername} · editable by both sides
        </p>
      ) : null}
    </form>
  );
}

export function NicknamesModal({
  currentUser,
  seenByMe,
  howOthersSeeMe,
  peers,
  initialTab,
  focusUserId,
  focusFallbackUsername,
  onSaveNickname,
  onClose,
}: NicknamesModalProps) {
  const [tab, setTab] = useState<NicknameModalTab>(initialTab);
  const [focusedId, setFocusedId] = useState<number | null>(focusUserId);
  const [search, setSearch] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Merge peers list with any known nickname entries or focused user fallback
  const mergedPeers = useMemo(() => {
    const byId = new Map<number, NicknamePeer>();
    for (const p of peers) {
      if (p.id !== currentUser.id) byId.set(p.id, p);
    }
    for (const entry of Object.values(seenByMe)) {
      if (entry.targetId !== currentUser.id && !byId.has(entry.targetId)) {
        byId.set(entry.targetId, { id: entry.targetId, username: entry.targetUsername });
      }
    }
    for (const entry of Object.values(howOthersSeeMe)) {
      if (entry.viewerId !== currentUser.id && !byId.has(entry.viewerId)) {
        byId.set(entry.viewerId, { id: entry.viewerId, username: entry.viewerUsername });
      }
    }
    if (
      focusedId &&
      focusedId !== currentUser.id &&
      !byId.has(focusedId) &&
      focusFallbackUsername
    ) {
      byId.set(focusedId, { id: focusedId, username: focusFallbackUsername });
    }
    return Array.from(byId.values()).sort((a, b) =>
      a.username.toLowerCase().localeCompare(b.username.toLowerCase())
    );
  }, [peers, seenByMe, howOthersSeeMe, currentUser.id, focusedId, focusFallbackUsername]);

  const focusedPeer = useMemo(
    () => (focusedId ? mergedPeers.find((p) => p.id === focusedId) ?? null : null),
    [focusedId, mergedPeers]
  );

  const filteredPeers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return mergedPeers;
    return mergedPeers.filter((peer) => {
      const seenNick = seenByMe[peer.id]?.nickname?.toLowerCase() ?? '';
      const otherNick = howOthersSeeMe[peer.id]?.nickname?.toLowerCase() ?? '';
      return (
        peer.username.toLowerCase().includes(q) ||
        seenNick.includes(q) ||
        otherNick.includes(q)
      );
    });
  }, [mergedPeers, search, seenByMe, howOthersSeeMe]);

  const handleSave = async (viewerId: number, targetId: number, value: string) => {
    const key = `${viewerId}:${targetId}`;
    setSavingKey(key);
    try {
      await onSaveNickname(viewerId, targetId, value);
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="nicknames-modal-title"
      data-testid="nicknames-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-[#1E2636]">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400">
              <Tag className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="nicknames-modal-title"
                className="truncate font-display text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                {focusedPeer ? `Nicknames with ${focusedPeer.username}` : 'Custom Nicknames'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Set per-person display names — editable by both sides.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close nicknames modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Focused Two-Way Pair View OR Full Directory Tabs */}
        {focusedPeer ? (
          <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            <PairRowEditor
              testIdPrefix="pair-seen-by-me"
              title={`How you see ${focusedPeer.username}`}
              subtitle={`Shown to you in chat, rooms, and online members. ${focusedPeer.username} can also edit this.`}
              placeholder={`Custom name for ${focusedPeer.username}...`}
              currentEntry={seenByMe[focusedPeer.id]}
              defaultDisplayName={focusedPeer.username}
              busy={savingKey === `${currentUser.id}:${focusedPeer.id}`}
              onSave={(val) => handleSave(currentUser.id, focusedPeer.id, val)}
              onClear={() => handleSave(currentUser.id, focusedPeer.id, '')}
            />

            <PairRowEditor
              testIdPrefix="pair-how-they-see-me"
              title={`How ${focusedPeer.username} sees you`}
              subtitle={`Displayed as your name only to ${focusedPeer.username}. They can also edit this.`}
              placeholder={`Name ${focusedPeer.username} sees for you...`}
              currentEntry={howOthersSeeMe[focusedPeer.id]}
              defaultDisplayName={currentUser.username}
              busy={savingKey === `${focusedPeer.id}:${currentUser.id}`}
              onSave={(val) => handleSave(focusedPeer.id, currentUser.id, val)}
              onClear={() => handleSave(focusedPeer.id, currentUser.id, '')}
            />

            <div className="pt-1 text-center">
              <button
                type="button"
                data-testid="nicknames-view-all-btn"
                onClick={() => setFocusedId(null)}
                className="text-xs font-medium text-orange-600 hover:text-orange-500 dark:text-orange-400 dark:hover:text-orange-300"
              >
                Manage nicknames for all members
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Segmented Mode Tabs */}
            <div className="border-b border-slate-200 px-5 pt-3 pb-3 dark:border-[#1E2636]">
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-[#0B0E14]">
                <button
                  type="button"
                  data-testid="nicknames-tab-seen-by-me"
                  onClick={() => setTab('seen_by_me')}
                  className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                    tab === 'seen_by_me'
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Names I see
                </button>
                <button
                  type="button"
                  data-testid="nicknames-tab-how-others-see-me"
                  onClick={() => setTab('how_others_see_me')}
                  className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                    tab === 'how_others_see_me'
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E2636] dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  How others see me
                </button>
              </div>

              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {tab === 'seen_by_me'
                  ? 'Customize how each member appears to you. They can also edit the name you see for them.'
                  : 'Choose a different display name for yourself for each person. They can also edit it on their side.'}
              </p>

              {mergedPeers.length > 4 && (
                <div className="relative mt-2.5">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter members..."
                    aria-label="Filter members"
                    className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:bg-white focus:outline-none dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-100"
                  />
                </div>
              )}
            </div>

            {/* Member Rows */}
            <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
              {filteredPeers.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-center">
                  <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-[#1A202E]">
                    <Users className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {mergedPeers.length === 0
                      ? 'No other members yet'
                      : 'No matching members found'}
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">
                    {mergedPeers.length === 0
                      ? 'Once other members join PulseRoom, you can set custom nicknames for each other here.'
                      : 'Try searching with a different username or nickname.'}
                  </p>
                </div>
              ) : (
                filteredPeers.map((peer) => {
                  if (tab === 'seen_by_me') {
                    return (
                      <PairRowEditor
                        key={`seen-${peer.id}`}
                        testIdPrefix={`nick-seen-${peer.id}`}
                        title={peer.username}
                        subtitle={`How ${peer.username} appears to you`}
                        placeholder={`Nickname for ${peer.username}...`}
                        currentEntry={seenByMe[peer.id]}
                        defaultDisplayName={peer.username}
                        busy={savingKey === `${currentUser.id}:${peer.id}`}
                        onSave={(val) => handleSave(currentUser.id, peer.id, val)}
                        onClear={() => handleSave(currentUser.id, peer.id, '')}
                      />
                    );
                  }
                  return (
                    <PairRowEditor
                      key={`other-${peer.id}`}
                      testIdPrefix={`nick-for-${peer.id}`}
                      title={`Shown to ${peer.username}`}
                      subtitle={`How ${peer.username} sees your name`}
                      placeholder={`Your name for ${peer.username}...`}
                      currentEntry={howOthersSeeMe[peer.id]}
                      defaultDisplayName={currentUser.username}
                      busy={savingKey === `${peer.id}:${currentUser.id}`}
                      onSave={(val) => handleSave(peer.id, currentUser.id, val)}
                      onClear={() => handleSave(peer.id, currentUser.id, '')}
                    />
                  );
                })
              )}
            </div>
          </>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-200 px-5 py-3 dark:border-[#1E2636]">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 items-center rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-[#242C3D] dark:bg-[#1A202E] dark:text-slate-200 dark:hover:bg-[#242C3D]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
