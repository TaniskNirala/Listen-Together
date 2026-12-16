import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronUp,
  CornerDownRight,
  Loader2,
  MessageSquareQuote,
  Pencil,
  Reply,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useNicknames } from '../contexts/NicknameContext';
import {
  canDeleteChatMessage,
  canEditChatMessage,
  DELETED_REPLY_PLACEHOLDER,
  formatChatDateDividerLabel,
  formatChatFullDateTime,
  shouldShowChatDateDivider,
  validateEditedChatBody,
} from '../shared/chatActions';
import { formatDuration } from '../shared/sync';
import { buildReplySnippet } from '../shared/validation';
import type { ChatLyricTag, ChatMessage, GlobalRole, RoomListener, RoomRole } from '../shared/types';
import { EmojiText } from './EmojiGlyph';
import {
  ReactionPicker,
  ReactionTrayContent,
  useReactionPickerState,
} from './ReactionPicker';

interface ChatPanelProps {
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
  loadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => void;
  listeners: RoomListener[];
  currentUserId: number;
  currentUsername: string;
  currentGlobalRole: GlobalRole;
  currentRoomRole: RoomRole;
  currentTrackYoutubeId?: string | null;
  canSeek?: boolean;
  onSeekToTimestamp?: (sec: number) => void;
  pendingLyricTag: ChatLyricTag | null;
  onClearLyricTag: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onSendMessage: (body: string, replyToId?: string, lyricTag?: ChatLyricTag | null) => void;
  onEditMessage: (messageId: string, body: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onSendReaction: (emoji: string) => void;
}

export function ChatPanel({
  messages,
  hasMoreMessages = false,
  loadingOlderMessages = false,
  onLoadOlderMessages,
  listeners,
  currentUserId,
  currentUsername,
  currentGlobalRole,
  currentRoomRole,
  currentTrackYoutubeId = null,
  canSeek = false,
  onSeekToTimestamp,
  pendingLyricTag,
  onClearLyricTag,
  soundEnabled,
  onToggleSound,
  onSendMessage,
  onEditMessage,
  onDeleteMessage,
  onSendReaction,
}: ChatPanelProps) {
  const { resolveName } = useNicknames();
  const [draft, setDraft] = useState('');
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const msgRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef<number>(0);
  const didInitialScrollRef = useRef<boolean>(false);
  const isNearBottomRef = useRef<boolean>(true);
  const reactionContainerRef = useRef<HTMLDivElement | null>(null);
  const reactionController = useReactionPickerState(onSendReaction);

  const messagesById = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  const listenerById = useMemo(() => {
    const map = new Map<number, RoomListener>();
    for (const l of listeners) map.set(l.userId, l);
    return map;
  }, [listeners]);

  const listenerByName = useMemo(() => {
    const map = new Map<string, RoomListener>();
    for (const l of listeners) map.set(l.username.toLowerCase(), l);
    return map;
  }, [listeners]);

  const { inChatListeners, onScreenListeners, backgroundListeners } = useMemo(() => {
    const inChat: RoomListener[] = [];
    const onScreen: RoomListener[] = [];
    const background: RoomListener[] = [];
    for (const l of listeners) {
      if (l.inChat) inChat.push(l);
      else if (l.tabActive) onScreen.push(l);
      else background.push(l);
    }
    return {
      inChatListeners: inChat,
      onScreenListeners: onScreen,
      backgroundListeners: background,
    };
  }, [listeners]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    const firstId = messages[0]?.id ?? null;
    const lastId = messages[messages.length - 1]?.id ?? null;
    const prevFirstId = prevFirstMsgIdRef.current;
    const prevLastId = prevLastMsgIdRef.current;

    if (!listEl) {
      prevFirstMsgIdRef.current = firstId;
      prevLastMsgIdRef.current = lastId;
      return;
    }

    if (!didInitialScrollRef.current && messages.length > 0) {
      didInitialScrollRef.current = true;
      listEl.scrollTop = listEl.scrollHeight;
    } else if (
      prevFirstId &&
      firstId &&
      firstId !== prevFirstId &&
      lastId === prevLastId
    ) {
      // Older messages were prepended at the top — keep the user anchored on the same message
      const delta = listEl.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) {
        listEl.scrollTop += delta;
      }
    } else if (lastId && lastId !== prevLastId) {
      // New message arrived at the bottom — auto-scroll if near the bottom or sent by current user
      const lastMsg = messages[messages.length - 1];
      const isMine =
        Boolean(lastMsg) &&
        (lastMsg.userId === currentUserId ||
          lastMsg.username.toLowerCase() === currentUsername.toLowerCase());
      const distanceFromBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      if (isMine || distanceFromBottom < 180) {
        endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }

    prevFirstMsgIdRef.current = firstId;
    prevLastMsgIdRef.current = lastId;
    prevScrollHeightRef.current = listEl.scrollHeight;
    isNearBottomRef.current =
      listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 180;
  }, [messages, currentUserId, currentUsername]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || !reactionController.open) return;
    if (isNearBottomRef.current) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  }, [reactionController.open]);

  const handleRequestOlder = () => {
    if (!hasMoreMessages || loadingOlderMessages || !onLoadOlderMessages) return;
    if (listRef.current) {
      prevScrollHeightRef.current = listRef.current.scrollHeight;
    }
    onLoadOlderMessages();
  };

  const handleListScroll = () => {
    const listEl = listRef.current;
    if (!listEl) return;
    isNearBottomRef.current =
      listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 180;
    if (listEl.scrollTop <= 48 && hasMoreMessages && !loadingOlderMessages && onLoadOlderMessages) {
      prevScrollHeightRef.current = listEl.scrollHeight;
      onLoadOlderMessages();
    }
  };

  useEffect(() => {
    if (pendingLyricTag) {
      inputRef.current?.focus();
    }
  }, [pendingLyricTag]);

  useEffect(() => {
    if (editingMessageId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingMessageId]);

  useEffect(() => {
    if (editingMessageId && !messagesById.has(editingMessageId)) {
      setEditingMessageId(null);
      setEditDraft('');
      setEditError(null);
    }
    if (confirmDeleteId && !messagesById.has(confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
    if (replyingTo && !messagesById.has(replyingTo.id)) {
      setReplyingTo(null);
    }
  }, [messagesById, editingMessageId, confirmDeleteId, replyingTo]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const handleStartReply = (msg: ChatMessage) => {
    setConfirmDeleteId(null);
    setReplyingTo(msg);
    inputRef.current?.focus();
  };

  const handleStartEdit = (msg: ChatMessage) => {
    setConfirmDeleteId(null);
    setEditingMessageId(msg.id);
    setEditDraft(msg.body);
    setEditError(null);
  };

  const handleCancelEdit = () => {
    setEditingMessageId(null);
    setEditDraft('');
    setEditError(null);
  };

  const handleSubmitEdit = (e: FormEvent, msg: ChatMessage) => {
    e.preventDefault();
    const validation = validateEditedChatBody(editDraft, Boolean(msg.lyricTag));
    if (!validation.ok) {
      setEditError(validation.error);
      return;
    }
    if (validation.body !== msg.body) {
      onEditMessage(msg.id, validation.body);
    }
    handleCancelEdit();
  };

  const handleConfirmDelete = (messageId: string) => {
    if (editingMessageId === messageId) {
      handleCancelEdit();
    }
    if (replyingTo?.id === messageId) {
      setReplyingTo(null);
    }
    setConfirmDeleteId(null);
    onDeleteMessage(messageId);
  };

  const handleJumpToMessage = (targetId: string) => {
    const el = msgRefs.current.get(targetId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(targetId);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedId(null), 1650);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned && !pendingLyricTag) return;
    onSendMessage(cleaned, replyingTo?.id, pendingLyricTag);
    setDraft('');
    setReplyingTo(null);
    if (pendingLyricTag) {
      onClearLyricTag();
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (replyingTo) {
        e.preventDefault();
        setReplyingTo(null);
      } else if (pendingLyricTag) {
        e.preventDefault();
        onClearLyricTag();
      }
    }
  };

  const visibleActiveUsers = [...inChatListeners, ...onScreenListeners];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Live On-Screen Chat Presence Bar */}
      <div
        data-testid="chat-presence-bar"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-2 text-[11px] dark:border-[#1E2636]"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              inChatListeners.length > 0
                ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]'
                : visibleActiveUsers.length > 0
                ? 'bg-emerald-400/70'
                : 'bg-slate-400 dark:bg-slate-600'
            }`}
            aria-hidden="true"
          />
          <span className="truncate font-medium text-slate-700 dark:text-slate-200">
            {inChatListeners.length > 0 ? (
              <>
                <span className="text-emerald-600 dark:text-emerald-400">
                  {inChatListeners.length} in chat
                </span>
                <span className="text-slate-400 dark:text-slate-500"> · </span>
                <span className="text-slate-600 dark:text-slate-300">
                  {inChatListeners
                    .slice(0, 3)
                    .map((u) => resolveName(u.userId, u.username).displayName)
                    .join(', ')}
                  {inChatListeners.length > 3 ? ` +${inChatListeners.length - 3}` : ''}
                </span>
              </>
            ) : visibleActiveUsers.length > 0 ? (
              <span className="text-slate-600 dark:text-slate-300">
                {visibleActiveUsers.length} on screen
              </span>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">No one active on screen</span>
            )}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
          {onScreenListeners.length > 0 && inChatListeners.length > 0 && (
            <span title="Tab open on screen (Player/Queue)">
              {onScreenListeners.length} on player
            </span>
          )}
          {backgroundListeners.length > 0 && (
            <span
              className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500"
              title={backgroundListeners
                .map((u) => `${resolveName(u.userId, u.username).displayName} (background tab)`)
                .join(', ')}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400 dark:bg-slate-600" aria-hidden="true" />
              {backgroundListeners.length} away
            </span>
          )}
          <button
            type="button"
            data-testid="chat-sound-toggle"
            onClick={onToggleSound}
            aria-pressed={soundEnabled}
            aria-label={soundEnabled ? 'Mute notification sound' : 'Unmute notification sound'}
            title={
              soundEnabled
                ? 'Subtle notification sound on (click to mute)'
                : 'Notification sound muted (click to turn on)'
            }
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              soundEnabled
                ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#1E2636] dark:hover:text-slate-100'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-600 dark:hover:bg-[#1E2636] dark:hover:text-slate-300'
            }`}
          >
            {soundEnabled ? (
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Messages */}
      <div
        ref={listRef}
        data-testid="chat-message-list"
        onScroll={handleListScroll}
        className="flex-1 space-y-2 overflow-y-auto px-3 py-3"
      >
        {messages.length > 0 && (
          <div className="flex justify-center pb-1">
            {hasMoreMessages ? (
              <button
                type="button"
                data-testid="chat-load-older-btn"
                disabled={loadingOlderMessages}
                onClick={handleRequestOlder}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-wait disabled:opacity-60 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100"
              >
                {loadingOlderMessages ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Loading earlier messages...
                  </>
                ) : (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    Load earlier messages
                  </>
                )}
              </button>
            ) : (
              <span
                data-testid="chat-history-start"
                className="text-[11px] text-slate-400 dark:text-slate-500"
              >
                Beginning of chat history
              </span>
            )}
          </div>
        )}
        {messages.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
            No messages yet. Say hello to the room.
          </div>
        ) : (
          messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const showDateDivider = shouldShowChatDateDivider(prevMsg?.createdAt, msg.createdAt);
            const dateDividerLabel = showDateDivider
              ? formatChatDateDividerLabel(msg.createdAt)
              : '';
            const isMine = msg.username.toLowerCase() === currentUsername.toLowerCase();
            const createdDate = new Date(msg.createdAt);
            const time = Number.isNaN(createdDate.getTime())
              ? ''
              : createdDate.toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                });
            const fullDateTime = formatChatFullDateTime(msg.createdAt);
            const isHighlighted = highlightedId === msg.id;
            const liveReplyTarget = msg.replyTo ? messagesById.get(msg.replyTo.id) : undefined;
            const rawReplyUsername = liveReplyTarget?.username || msg.replyTo?.username || '';
            const replyTargetUserId =
              liveReplyTarget?.userId ??
              listenerByName.get(rawReplyUsername.toLowerCase())?.userId ??
              null;
            const replyResolved = resolveName(replyTargetUserId, rawReplyUsername);
            const replyUsername = replyResolved.displayName;
            const replySnippet = msg.replyTo?.body || '';
            const senderListener =
              (msg.userId !== null ? listenerById.get(msg.userId) : undefined) ||
              listenerByName.get(msg.username.toLowerCase());
            const senderResolved = resolveName(
              msg.userId ?? senderListener?.userId ?? null,
              msg.username
            );
            const statusDotClass = !senderListener
              ? null
              : senderListener.inChat
              ? 'bg-emerald-500'
              : senderListener.tabActive
              ? 'bg-emerald-400/70'
              : 'bg-slate-400 dark:bg-slate-600';
            const statusLabel = !senderListener
              ? undefined
              : senderListener.inChat
              ? 'Active in chat (tab open on screen)'
              : senderListener.tabActive
              ? 'Tab open on screen'
              : 'Tab in background';

            const canEdit = canEditChatMessage(msg, { userId: currentUserId });
            const canDelete = canDeleteChatMessage(msg, {
              userId: currentUserId,
              globalRole: currentGlobalRole,
              roomRole: currentRoomRole,
            });
            const isEditing = editingMessageId === msg.id;
            const isConfirmingDelete = confirmDeleteId === msg.id;
            const isDeletedReply = replySnippet === DELETED_REPLY_PLACEHOLDER;

            return (
              <div key={msg.id}>
                {showDateDivider && dateDividerLabel && (
                  <div
                    data-testid="chat-date-divider"
                    role="separator"
                    aria-label={dateDividerLabel}
                    className="my-2 flex items-center gap-2.5 px-1"
                  >
                    <span
                      className="h-px flex-1 bg-slate-200 dark:bg-[#1E2636]"
                      aria-hidden="true"
                    />
                    <span
                      title={fullDateTime || dateDividerLabel}
                      className="shrink-0 rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-slate-500 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-400"
                    >
                      {dateDividerLabel}
                    </span>
                    <span
                      className="h-px flex-1 bg-slate-200 dark:bg-[#1E2636]"
                      aria-hidden="true"
                    />
                  </div>
                )}
                <div
                  data-testid={`chat-msg-${msg.id}`}
                  ref={(node) => {
                    if (node) msgRefs.current.set(msg.id, node);
                    else msgRefs.current.delete(msg.id);
                  }}
                  className={`group rounded-xl px-2 py-1.5 transition-colors hover:bg-slate-50 dark:hover:bg-[#1A202E]/60 ${
                    isHighlighted ? 'animate-chat-highlight ring-1 ring-orange-500/40' : ''
                  }`}
                >
                {msg.replyTo && (
                  <button
                    type="button"
                    onClick={() => handleJumpToMessage(msg.replyTo!.id)}
                    aria-label={`Jump to message from ${replyUsername}`}
                    className="mb-1 flex w-full items-center gap-1.5 rounded-lg border-l-2 border-orange-500/75 bg-slate-100/80 px-2 py-1 text-left text-[11px] text-slate-600 transition-colors hover:bg-slate-200/70 dark:bg-[#0B0E14]/80 dark:text-slate-400 dark:hover:bg-[#1E2636]"
                  >
                    <CornerDownRight className="h-3 w-3 shrink-0 text-orange-500" aria-hidden="true" />
                    <span className="shrink-0 font-semibold text-slate-800 dark:text-slate-200">
                      {replyUsername}
                    </span>
                    <span
                      className={`min-w-0 truncate ${
                        isDeletedReply ? 'italic text-slate-400 dark:text-slate-500' : ''
                      }`}
                    >
                      {replySnippet}
                    </span>
                  </button>
                )}

                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <div className="flex min-w-0 items-center gap-1.5 text-xs">
                    {statusDotClass && (
                      <span
                        title={statusLabel}
                        aria-label={statusLabel}
                        className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                      />
                    )}
                    <span
                      data-testid={`chat-msg-author-${msg.id}`}
                      title={senderResolved.isCustom ? `@${msg.username}` : undefined}
                      className={`truncate font-semibold ${
                        isMine
                          ? 'text-orange-600 dark:text-orange-400'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {senderResolved.displayName}
                    </span>
                    <time
                      dateTime={msg.createdAt}
                      title={fullDateTime || undefined}
                      className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums dark:text-slate-500"
                    >
                      {time}
                    </time>
                    {msg.editedAt && (
                      <span
                        data-testid="chat-edited-badge"
                        title={`Edited ${formatChatFullDateTime(msg.editedAt)}`}
                        className="shrink-0 text-[10px] italic text-slate-400 dark:text-slate-500"
                      >
                        (edited)
                      </span>
                    )}
                  </div>

                  {isConfirmingDelete ? (
                    <div
                      role="group"
                      aria-label="Confirm delete message"
                      className="flex shrink-0 items-center gap-1"
                    >
                      <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                        Delete?
                      </span>
                      <button
                        type="button"
                        data-testid="chat-delete-confirm-btn"
                        onClick={() => handleConfirmDelete(msg.id)}
                        className="inline-flex h-6 items-center rounded-md bg-rose-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-rose-500"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        data-testid="chat-delete-cancel-btn"
                        onClick={() => setConfirmDeleteId(null)}
                        className="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-90 transition-opacity focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => handleStartReply(msg)}
                        aria-label={`Reply to ${msg.username}`}
                        title={`Reply to ${msg.username}`}
                        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100"
                      >
                        <Reply className="h-3 w-3" aria-hidden="true" />
                        <span className="hidden sm:inline">Reply</span>
                      </button>
                      {canEdit && !isEditing && (
                        <button
                          type="button"
                          data-testid="chat-edit-btn"
                          onClick={() => handleStartEdit(msg)}
                          aria-label={`Edit message from ${msg.username}`}
                          title="Edit message"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#242C3D] dark:hover:text-slate-100"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          data-testid="chat-delete-btn"
                          onClick={() => {
                            if (isEditing) handleCancelEdit();
                            setConfirmDeleteId(msg.id);
                          }}
                          aria-label={`Delete message from ${msg.username}`}
                          title="Delete message"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-rose-500/15 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {msg.lyricTag && (() => {
                  const tag = msg.lyricTag;
                  const tagTimestamp =
                    typeof tag.timestampSec === 'number' ? tag.timestampSec : null;
                  const canJumpToTimestamp =
                    canSeek &&
                    Boolean(onSeekToTimestamp) &&
                    tagTimestamp !== null &&
                    (!tag.youtubeId || tag.youtubeId === currentTrackYoutubeId);
                  return (
                    <div
                      data-testid="chat-message-lyric-tag"
                      className="mt-1.5 rounded-xl border border-slate-200/80 border-l-2 border-l-orange-500 bg-slate-100/85 px-3 py-2 dark:border-[#242C3D] dark:border-l-orange-500 dark:bg-[#0B0E14]/90"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex min-w-0 items-center gap-1 font-semibold text-orange-600 dark:text-orange-400">
                          <MessageSquareQuote className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{tag.verseLabel || 'Lyrics'}</span>
                        </span>
                        {tagTimestamp !== null &&
                          (canJumpToTimestamp ? (
                            <button
                              type="button"
                              data-testid="chat-lyric-timestamp-btn"
                              onClick={() => onSeekToTimestamp!(tagTimestamp)}
                              title={`Jump to ${formatDuration(tagTimestamp)}`}
                              className="shrink-0 rounded-md bg-orange-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-orange-700 tabular-nums transition-colors hover:bg-orange-500/25 dark:text-orange-300"
                            >
                              {formatDuration(tagTimestamp)}
                            </button>
                          ) : (
                            <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums dark:text-slate-500">
                              {formatDuration(tagTimestamp)}
                            </span>
                          ))}
                      </div>
                      <p className="whitespace-pre-line break-words text-xs font-medium leading-relaxed text-slate-800 dark:text-slate-100">
                        {tag.verseText}
                      </p>
                      <p className="mt-1.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {tag.trackTitle}
                        {tag.trackArtist ? ` · ${tag.trackArtist}` : ''}
                      </p>
                    </div>
                  );
                })()}

                {isEditing ? (
                  <form
                    data-testid="chat-edit-form"
                    onSubmit={(e) => handleSubmitEdit(e, msg)}
                    className="mt-1.5 space-y-1.5"
                  >
                    <label htmlFor={`edit-chat-input-${msg.id}`} className="sr-only">
                      Edit message
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={editInputRef}
                        id={`edit-chat-input-${msg.id}`}
                        data-testid="chat-edit-input"
                        type="text"
                        maxLength={500}
                        value={editDraft}
                        onChange={(e) => {
                          setEditDraft(e.target.value);
                          if (editError) setEditError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            handleCancelEdit();
                          }
                        }}
                        placeholder={
                          msg.lyricTag ? 'Edit comment (leave blank for verse only)...' : 'Edit message...'
                        }
                        className="h-9 min-w-0 flex-1 rounded-lg border border-orange-500/60 bg-white px-2.5 text-sm text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:bg-[#0B0E14] dark:text-slate-100"
                      />
                      <button
                        type="submit"
                        data-testid="chat-edit-save-btn"
                        aria-label="Save edited message"
                        title="Save (Enter)"
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-orange-500"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        data-testid="chat-edit-cancel-btn"
                        onClick={handleCancelEdit}
                        aria-label="Cancel editing"
                        title="Cancel (Esc)"
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-[#2A3347] dark:text-slate-300 dark:hover:bg-[#1E2636]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    {editError ? (
                      <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400">
                        {editError}
                      </p>
                    ) : (
                      <p className="hidden text-[10px] text-slate-400 sm:block dark:text-slate-500">
                        Enter to save · Esc to cancel
                      </p>
                    )}
                  </form>
                ) : (
                  msg.body && (
                    <p
                      data-testid="chat-msg-body"
                      className="mt-1 break-words text-sm leading-snug text-slate-700 dark:text-slate-300"
                    >
                      <EmojiText text={msg.body} />
                    </p>
                  )
                )}
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      {/* Docked Reactions Tray + Quick Reactions (keeps new messages visible above) */}
      <div ref={reactionContainerRef} className="shrink-0">
        {reactionController.open && (
          <div
            role="dialog"
            aria-label="All reactions"
            data-testid="reactions-docked-tray"
            className="border-t border-slate-200 bg-slate-50/95 p-2.5 dark:border-[#1E2636] dark:bg-[#131822]"
          >
            <ReactionTrayContent controller={reactionController} docked />
          </div>
        )}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 dark:border-[#1E2636]">
          <span className="hidden text-[11px] font-medium text-slate-500 sm:inline dark:text-slate-400">
            React
          </span>
          <div className="flex flex-1 justify-end">
            <ReactionPicker
              onSendReaction={onSendReaction}
              controller={reactionController}
              containerRef={reactionContainerRef}
              hidePopover
              compact
            />
          </div>
        </div>
      </div>

      {/* Active Reply Banner */}
      {replyingTo && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 border-t border-orange-500/25 bg-orange-500/10 px-3 py-2 text-xs dark:bg-orange-500/10"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 font-semibold text-orange-700 dark:text-orange-300">
              <Reply className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Replying to{' '}
                {resolveName(replyingTo.userId, replyingTo.username).displayName}
              </span>
            </div>
            <p className="truncate text-[11px] text-slate-600 dark:text-slate-300">
              {buildReplySnippet(
                replyingTo.body ||
                  (replyingTo.lyricTag ? `♪ ${replyingTo.lyricTag.verseText}` : ''),
                90
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReplyingTo(null)}
            aria-label="Cancel reply"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#1E2636]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Active Tagged Verse Banner */}
      {pendingLyricTag && (
        <div
          data-testid="chat-tagged-verse-draft"
          role="status"
          aria-live="polite"
          className="flex items-start justify-between gap-2 border-t border-orange-500/30 bg-orange-500/10 px-3 py-2 text-xs dark:bg-orange-500/10"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 font-semibold text-orange-700 dark:text-orange-300">
              <MessageSquareQuote className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {pendingLyricTag.verseLabel || 'Tagged verse'} · {pendingLyricTag.trackTitle}
              </span>
              {typeof pendingLyricTag.timestampSec === 'number' && (
                <span className="shrink-0 font-mono text-[10px] font-medium opacity-80 tabular-nums">
                  {formatDuration(pendingLyricTag.timestampSec)}
                </span>
              )}
            </div>
            <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-[11px] leading-snug text-slate-700 dark:text-slate-200">
              {pendingLyricTag.verseText}
            </p>
          </div>
          <button
            type="button"
            data-testid="clear-tagged-verse-btn"
            onClick={onClearLyricTag}
            aria-label="Remove tagged verse"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#1E2636]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Message Composer */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-slate-200 p-3 dark:border-[#1E2636]"
      >
        <label htmlFor="room-chat-input" className="sr-only">
          Chat message
        </label>
        <input
          ref={inputRef}
          id="room-chat-input"
          type="text"
          maxLength={500}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={
            pendingLyricTag
              ? 'Add a comment about this verse (optional)...'
              : replyingTo
              ? `Reply to ${replyingTo.username}...`
              : 'Message the room...'
          }
          className="h-10 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
        />
        <button
          type="submit"
          data-testid="chat-send-btn"
          aria-label="Send message"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-600 text-white transition-colors hover:bg-orange-500"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
