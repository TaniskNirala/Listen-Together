import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { apiFetch, ApiError } from './lib/api';
import { disconnectSocket, getSocket } from './lib/socket';
import {
  installAudioUnlock,
  playSubtleNotificationSound,
  readNotificationSoundPreference,
  writeNotificationSoundPreference,
} from './lib/sound';
import {
  resolveChatNotificationTone,
  shouldPlayNotificationSound,
} from './shared/notificationSound';
import {
  DEFAULT_USER_STATUS,
  sanitizeUserStatusPreference,
  USER_STATUS_STORAGE_KEY,
} from './shared/userStatus';
import {
  appendLiveChatMessage,
  applyChatMessageDelete,
  applyChatMessageEdit,
  mergeOlderChatMessages,
} from './shared/chatActions';
import { applyNicknameUpdate, resolveDisplayName } from './shared/nicknames';
import { getSpecialReaction } from './shared/validation';
import {
  NicknameContext,
  type NicknameModalTab,
  type OpenNicknameModalOptions,
} from './contexts/NicknameContext';
import { useTheme } from './hooks/useTheme';
import { useClockSync } from './hooks/useClockSync';
import { TopBar, type AppView } from './components/TopBar';
import { AuthView } from './components/AuthView';
import { LobbyView } from './components/LobbyView';
import { AdminPanel } from './components/AdminPanel';
import { RoomView } from './components/RoomView';
import { StatsView } from './components/StatsView';
import { ChangeUsernameModal } from './components/ChangeUsernameModal';
import { NicknamesModal } from './components/NicknamesModal';
import { InviteNotificationBanner } from './components/InviteNotificationBanner';
import { JoinRequestNotificationBanner } from './components/JoinRequestNotificationBanner';
import { ReconnectingOverlay } from './components/ReconnectingOverlay';
import { ToastContainer, type ToastItem } from './components/ToastContainer';
import type {
  AuthUser,
  AutoplayConfig,
  ChatMessage,
  ControlMode,
  HistoryItem,
  NicknameEntry,
  NicknamePeer,
  NicknamesListResponse,
  NicknameUpdateEvent,
  OnlineMemberPresence,
  PlaylistImportProgress,
  ReactionEvent,
  RepeatMode,
  RoomFullState,
  RoomInvite,
  RoomJoinRequest,
  RoomListener,
  RoomPlaybackState,
  RoomRole,
  Track,
  TrackLikeRecord,
  UserStatusPreference,
} from './shared/types';

function readRoomCodeFromUrl(): string | null {
  const match = /^\/room\/([a-zA-Z0-9_-]{3,16})\/?$/.exec(window.location.pathname);
  return match ? match[1].toUpperCase() : null;
}

export default function App() {
  const { theme, toggleTheme } = useTheme();

  const [booting, setBooting] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeView, setActiveView] = useState<AppView>('lobby');

  // Room & Socket state
  const [socketConnected, setSocketConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [nextRetrySec, setNextRetrySec] = useState(0);

  const [activeRoom, setActiveRoom] = useState<RoomFullState | null>(null);
  const [pendingRoomCode, setPendingRoomCode] = useState<string | null>(() => readRoomCodeFromUrl());
  const [passwordPromptCode, setPasswordPromptCode] = useState<string | null>(null);
  const [roomPasswordDraft, setRoomPasswordDraft] = useState('');
  const [reactions, setReactions] = useState<ReactionEvent[]>([]);
  const [importProgress, setImportProgress] = useState<PlaylistImportProgress | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [nicknameModalState, setNicknameModalState] = useState<{
    open: boolean;
    tab: NicknameModalTab;
    focusUserId: number | null;
    fallbackUsername: string | null;
  }>({ open: false, tab: 'seen_by_me', focusUserId: null, fallbackUsername: null });
  const [nicknamesSeenByMe, setNicknamesSeenByMe] = useState<Record<number, NicknameEntry>>({});
  const [nicknamesHowOthersSeeMe, setNicknamesHowOthersSeeMe] = useState<
    Record<number, NicknameEntry>
  >({});
  const [nicknamePeers, setNicknamePeers] = useState<NicknamePeer[]>([]);
  const [autoplayLoading, setAutoplayLoading] = useState(false);
  const [togglingAllTimeHistory, setTogglingAllTimeHistory] = useState(false);
  const [loadingOlderChat, setLoadingOlderChat] = useState(false);
  const [pendingInvites, setPendingInvites] = useState<RoomInvite[]>([]);
  const [onlineMembers, setOnlineMembers] = useState<OnlineMemberPresence[]>([]);
  const [outgoingJoinRequestCodes, setOutgoingJoinRequestCodes] = useState<string[]>([]);
  const [incomingJoinRequests, setIncomingJoinRequests] = useState<RoomJoinRequest[]>([]);
  const [myStatus, setMyStatus] = useState<UserStatusPreference>(() => {
    try {
      const saved = window.localStorage.getItem(USER_STATUS_STORAGE_KEY);
      if (saved) return sanitizeUserStatusPreference(JSON.parse(saved));
    } catch {
      // ignore storage errors
    }
    return { ...DEFAULT_USER_STATUS };
  });
  const [notificationSoundEnabled, setNotificationSoundEnabled] = useState<boolean>(() =>
    readNotificationSoundPreference()
  );

  const activeRoomCodeRef = useRef<string | null>(null);
  const activeRoomPasswordRef = useRef<string | undefined>(undefined);
  const latestPresenceRef = useRef<{ tabActive: boolean; inChat: boolean; audioJoined?: boolean }>({
    tabActive: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
    inChat: false,
    audioJoined: false,
  });
  const currentUserRef = useRef<AuthUser | null>(null);
  const myStatusRef = useRef<UserStatusPreference>(myStatus);
  const notificationSoundEnabledRef = useRef<boolean>(notificationSoundEnabled);
  const lastSoundAtRef = useRef<number | null>(null);
  const seenChatIdsRef = useRef<Set<string>>(new Set());
  const reactionTimersRef = useRef<Set<number>>(new Set());
  const reactionComboRef = useRef<Map<string, { count: number; lastAt: number }>>(new Map());
  const loadingOlderChatRef = useRef<boolean>(false);
  const activeRoomRef = useRef<RoomFullState | null>(null);
  activeRoomRef.current = activeRoom;
  activeRoomCodeRef.current = activeRoom?.code ?? null;
  currentUserRef.current = user;
  myStatusRef.current = myStatus;
  notificationSoundEnabledRef.current = notificationSoundEnabled;
  const userId = user?.id ?? null;

  useEffect(() => {
    return installAudioUnlock();
  }, []);

  const refreshNicknames = useCallback(async () => {
    if (!currentUserRef.current) return;
    try {
      const data = await apiFetch<NicknamesListResponse>('/api/nicknames');
      const seenMap: Record<number, NicknameEntry> = {};
      for (const item of data.seenByMe || []) {
        seenMap[item.targetId] = item;
      }
      const otherMap: Record<number, NicknameEntry> = {};
      for (const item of data.howOthersSeeMe || []) {
        otherMap[item.viewerId] = item;
      }
      setNicknamesSeenByMe(seenMap);
      setNicknamesHowOthersSeeMe(otherMap);
      setNicknamePeers(data.peers || []);
    } catch {
      // Non-fatal: falls back to real usernames
    }
  }, []);

  useEffect(() => {
    if (!userId) {
      setNicknamesSeenByMe({});
      setNicknamesHowOthersSeeMe({});
      setNicknamePeers([]);
      return;
    }
    void refreshNicknames();
  }, [userId, refreshNicknames]);

  const notify = useCallback(
    (message: string, tone: ToastItem['tone'] = 'info') => {
      const id = crypto.randomUUID();
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const socket = user ? getSocket() : null;
  const { getEstimatedServerNowMs, refreshClock } = useClockSync(socket, socketConnected);

  // Initial session & setup-status bootstrap
  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const status = await apiFetch<{ needsAdminSetup: boolean }>('/api/auth/setup-status');
        if (cancelled) return;
        setNeedsAdminSetup(status.needsAdminSetup);
        if (!status.needsAdminSetup) {
          try {
            const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
            if (!cancelled) setUser(me.user);
          } catch {
            // Not signed in
          }
        }
      } catch (err) {
        if (!cancelled) {
          notify(
            err instanceof ApiError ? err.message : 'Unable to reach server.',
            'warning'
          );
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [notify]);

  const joinRoomViaSocket = useCallback(
    (code: string, password?: string, inviteId?: number) => {
      const s = getSocket();
      const normalized = code.trim().toUpperCase();
      activeRoomPasswordRef.current = password;

      if (!s.connected) {
        setPendingRoomCode(normalized);
        s.connect();
        return;
      }

      const isVisible =
        typeof document === 'undefined' ? true : document.visibilityState === 'visible';
      const isRejoiningSameRoom = activeRoomCodeRef.current === normalized;
      s.emit(
        'room:join',
        {
          code: normalized,
          password,
          inviteId,
          tabActive: isVisible,
          inChat: isVisible && isRejoiningSameRoom ? latestPresenceRef.current.inChat : false,
        },
        (resp?: { ok: boolean; state?: RoomFullState; code?: string; error?: string }) => {
          if (!resp) {
            notify('Timed out joining room. Retrying...', 'warning');
            return;
          }
          if (!resp.ok) {
            if (resp.code === 'PASSWORD_REQUIRED') {
              setPasswordPromptCode(normalized);
              setRoomPasswordDraft('');
              return;
            }
            notify(resp.error || 'Could not join room.', 'error');
            setPendingRoomCode(null);
            return;
          }
          if (resp.state) {
            setPasswordPromptCode(null);
            setPendingRoomCode(null);
            setActiveRoom(resp.state);
            setPendingInvites((prev) => prev.filter((inv) => inv.roomCode !== resp.state!.code));
            setActiveView('room');
            if (window.location.pathname !== `/room/${resp.state.code}`) {
              window.history.replaceState(null, '', `/room/${resp.state.code}`);
            }
            refreshClock();
          }
        }
      );
    },
    [notify, refreshClock]
  );

  // Load persisted pending room invitations whenever user signs in
  useEffect(() => {
    if (!userId) {
      setPendingInvites([]);
      return;
    }
    let cancelled = false;
    apiFetch<{ invites: RoomInvite[] }>('/api/invites')
      .then((data) => {
        if (!cancelled) setPendingInvites(data.invites || []);
      })
      .catch(() => {
        // Non-fatal on initial load
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Manage Socket.IO lifecycle, auto-reconnect, retry countdown, and room resync
  useEffect(() => {
    if (!userId) {
      disconnectSocket();
      setSocketConnected(false);
      setReconnecting(false);
      return;
    }

    const s = getSocket();
    let countdownTimer: number | null = null;

    const startCountdown = (attemptNum: number) => {
      const waitSec = Math.min(15, Math.max(1, Math.round(Math.pow(1.6, Math.min(attemptNum, 6)))));
      setNextRetrySec(waitSec);
      if (countdownTimer) window.clearInterval(countdownTimer);
      countdownTimer = window.setInterval(() => {
        setNextRetrySec((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    };

    const onConnect = () => {
      setSocketConnected(true);
      setReconnecting(false);
      setReconnectAttempt(0);
      setNextRetrySec(0);
      if (countdownTimer) window.clearInterval(countdownTimer);

      // Push persisted Discord-style status preference to server on connect & refresh directory
      s.emit('presence:set_status', myStatusRef.current);
      s.emit(
        'presence:get_directory',
        (resp?: {
          ok: boolean;
          members?: OnlineMemberPresence[];
          outgoingRoomCodes?: string[];
        }) => {
          if (resp?.ok) {
            if (Array.isArray(resp.members)) setOnlineMembers(resp.members);
            if (Array.isArray(resp.outgoingRoomCodes)) {
              setOutgoingJoinRequestCodes(resp.outgoingRoomCodes);
            }
          }
        }
      );

      // Automatically rejoin room & resync full state after reconnect / server cold-start
      const codeToJoin = activeRoomCodeRef.current || pendingRoomCode;
      if (codeToJoin) {
        joinRoomViaSocket(codeToJoin, activeRoomPasswordRef.current);
      }
    };

    const onDisconnect = (reason: string) => {
      setSocketConnected(false);
      if (reason !== 'io client disconnect') {
        setReconnecting(true);
        setReconnectAttempt((n) => n + 1);
        startCountdown(1);
      }
    };

    const onConnectError = (err: Error) => {
      setSocketConnected(false);
      if (err.message === 'UNAUTHORIZED') {
        setUser(null);
        setActiveRoom(null);
        setReconnecting(false);
        return;
      }
      setReconnecting(true);
      setReconnectAttempt((prev) => {
        const next = prev + 1;
        startCountdown(next);
        return next;
      });
    };

    const onPlaybackUpdate = (payload: {
      playback: RoomPlaybackState;
      history: HistoryItem[];
    }) => {
      setActiveRoom((prev) =>
        prev
          ? {
              ...prev,
              playback: payload.playback,
              history: payload.history,
            }
          : prev
      );
    };

    const onListenersUpdate = (payload: {
      listeners: RoomListener[];
      controlMode: ControlMode;
    }) => {
      setActiveRoom((prev) =>
        prev
          ? {
              ...prev,
              listeners: payload.listeners,
              controlMode: payload.controlMode,
            }
          : prev
      );
    };

    const onAutoplayUpdate = (payload: { autoplay: AutoplayConfig }) => {
      setActiveRoom((prev) => (prev ? { ...prev, autoplay: payload.autoplay } : prev));
    };

    const onAutoplayStatus = (payload: { loading: boolean }) => {
      setAutoplayLoading(Boolean(payload?.loading));
    };

    const onMyRole = (payload: { role: RoomRole }) => {
      setActiveRoom((prev) => (prev ? { ...prev, myRole: payload.role } : prev));
    };

    const onChatMessage = (msg: ChatMessage) => {
      const alreadySeen = seenChatIdsRef.current.has(msg.id);
      if (!alreadySeen) {
        seenChatIdsRef.current.add(msg.id);
        if (seenChatIdsRef.current.size > 200) {
          const oldest = seenChatIdsRef.current.values().next().value;
          if (oldest) seenChatIdsRef.current.delete(oldest);
        }
        const now = Date.now();
        const me = currentUserRef.current;
        const isOwnEvent =
          me !== null &&
          (msg.userId === me.id || msg.username.toLowerCase() === me.username.toLowerCase());
        if (
          myStatusRef.current.availability !== 'dnd' &&
          shouldPlayNotificationSound({
            enabled: notificationSoundEnabledRef.current,
            isOwnEvent,
            nowMs: now,
            lastPlayedAtMs: lastSoundAtRef.current,
          })
        ) {
          const tone = resolveChatNotificationTone({
            replyToUsername: msg.replyTo?.username,
            currentUsername: me?.username,
          });
          if (playSubtleNotificationSound(tone)) {
            lastSoundAtRef.current = now;
          }
        }
      }

      setActiveRoom((prev) => {
        if (!prev) return prev;
        const nextChat = appendLiveChatMessage(prev.chat, msg);
        if (nextChat === prev.chat) return prev;
        const nextTotal = Math.max(nextChat.length, (prev.chatTotalCount ?? prev.chat.length) + 1);
        return {
          ...prev,
          chat: nextChat,
          chatTotalCount: nextTotal,
        };
      });
    };

    const onChatMessageEdited = (payload: { message?: ChatMessage }) => {
      if (!payload?.message) return;
      const updated = payload.message;
      setActiveRoom((prev) =>
        prev
          ? {
              ...prev,
              chat: applyChatMessageEdit(prev.chat, updated),
            }
          : prev
      );
    };

    const onChatMessageDeleted = (payload: { messageId?: string }) => {
      if (!payload?.messageId) return;
      const deletedId = payload.messageId;
      setActiveRoom((prev) => {
        if (!prev) return prev;
        const nextChat = applyChatMessageDelete(prev.chat, deletedId);
        const nextTotal = Math.max(
          nextChat.length,
          Math.max(0, (prev.chatTotalCount ?? prev.chat.length) - 1)
        );
        return {
          ...prev,
          chat: nextChat,
          chatTotalCount: nextTotal,
          chatHasMore: prev.chatHasMore ? nextTotal > nextChat.length : false,
        };
      });
    };

    const onReactionBurst = (event: ReactionEvent) => {
      const now = Date.now();
      const comboKey = `${event.username}:${event.emoji}`;
      const prevCombo = reactionComboRef.current.get(comboKey);
      const nextCount = prevCombo && now - prevCombo.lastAt <= 2200 ? prevCombo.count + 1 : 1;
      reactionComboRef.current.set(comboKey, { count: nextCount, lastAt: now });
      if (reactionComboRef.current.size > 40) {
        for (const [key, val] of reactionComboRef.current.entries()) {
          if (now - val.lastAt > 4000) reactionComboRef.current.delete(key);
        }
      }

      const enriched: ReactionEvent = {
        ...event,
        comboCount: nextCount >= 2 ? nextCount : undefined,
      };
      setReactions((prev) => [...prev.slice(-15), enriched]);
      const holdMs = getSpecialReaction(event.emoji) ? 3850 : 2650;
      const timerId = window.setTimeout(() => {
        reactionTimersRef.current.delete(timerId);
        setReactions((prev) => prev.filter((r) => r.id !== event.id));
      }, holdMs);
      reactionTimersRef.current.add(timerId);
    };

    const onUserUpdated = (payload: { user?: AuthUser }) => {
      if (payload?.user) {
        setUser(payload.user);
      }
    };

    const onChatUserRenamed = (payload: { userId: number; username: string }) => {
      setActiveRoom((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          chat: prev.chat.map((msg) =>
            msg.userId === payload.userId ? { ...msg, username: payload.username } : msg
          ),
        };
      });
    };

    const onRoomToast = (payload: { message: string; tone?: ToastItem['tone'] }) => {
      notify(payload.message, payload.tone || 'info');
      const now = Date.now();
      if (
        myStatusRef.current.availability !== 'dnd' &&
        shouldPlayNotificationSound({
          enabled: notificationSoundEnabledRef.current,
          isOwnEvent: false,
          nowMs: now,
          lastPlayedAtMs: lastSoundAtRef.current,
        })
      ) {
        if (playSubtleNotificationSound('room')) {
          lastSoundAtRef.current = now;
        }
      }
    };

    const onRoomKicked = (payload: { reason?: string }) => {
      setActiveRoom(null);
      setActiveView('lobby');
      window.history.replaceState(null, '', '/');
      notify(payload.reason || 'You were removed from the room.', 'warning');
    };

    const onAuthRevoked = (payload: { reason?: string }) => {
      setUser(null);
      setActiveRoom(null);
      setActiveView('lobby');
      notify(payload.reason || 'Session ended.', 'warning');
    };

    const onRoomLikesUpdate = (payload: { likes: TrackLikeRecord[] }) => {
      setActiveRoom((prev) => (prev ? { ...prev, likes: payload.likes || [] } : prev));
    };

    const onRoomAllTimeHistoryUpdated = (payload: {
      roomCode?: string;
      storeAllTimeHistory?: boolean;
    }) => {
      if (!payload?.roomCode || typeof payload.storeAllTimeHistory !== 'boolean') return;
      const normalized = payload.roomCode.toUpperCase();
      setActiveRoom((prev) =>
        prev && prev.code === normalized
          ? { ...prev, storeAllTimeHistory: payload.storeAllTimeHistory! }
          : prev
      );
    };

    const onRoomInviteReceived = (payload: { invite?: RoomInvite }) => {
      const invite = payload?.invite;
      if (!invite) return;
      setPendingInvites((prev) => [
        invite,
        ...prev.filter((item) => item.id !== invite.id && item.roomCode !== invite.roomCode),
      ]);
      const now = Date.now();
      if (
        myStatusRef.current.availability !== 'dnd' &&
        shouldPlayNotificationSound({
          enabled: notificationSoundEnabledRef.current,
          isOwnEvent: false,
          nowMs: now,
          lastPlayedAtMs: lastSoundAtRef.current,
        })
      ) {
        if (playSubtleNotificationSound('room')) {
          lastSoundAtRef.current = now;
        }
      }
    };

    const onPresenceDirectory = (payload: { members?: OnlineMemberPresence[] }) => {
      if (Array.isArray(payload?.members)) {
        setOnlineMembers(payload.members);
      }
    };

    const onMyStatusSync = (payload: { status?: UserStatusPreference }) => {
      if (payload?.status) {
        const sanitized = sanitizeUserStatusPreference(payload.status);
        setMyStatus(sanitized);
        try {
          window.localStorage.setItem(USER_STATUS_STORAGE_KEY, JSON.stringify(sanitized));
        } catch {
          // ignore
        }
      }
    };

    const onOutgoingJoinRequests = (payload: { roomCodes?: string[] }) => {
      if (Array.isArray(payload?.roomCodes)) {
        setOutgoingJoinRequestCodes(payload.roomCodes);
      }
    };

    const onJoinRequestsSync = (payload: { requests?: RoomJoinRequest[] }) => {
      if (Array.isArray(payload?.requests)) {
        setIncomingJoinRequests(payload.requests);
      }
    };

    const onJoinRequestReceived = (payload: { request?: RoomJoinRequest }) => {
      const req = payload?.request;
      if (!req) return;
      setIncomingJoinRequests((prev) => [
        ...prev.filter((item) => item.id !== req.id),
        req,
      ]);
      const now = Date.now();
      if (
        myStatusRef.current.availability !== 'dnd' &&
        shouldPlayNotificationSound({
          enabled: notificationSoundEnabledRef.current,
          isOwnEvent: false,
          nowMs: now,
          lastPlayedAtMs: lastSoundAtRef.current,
        })
      ) {
        if (playSubtleNotificationSound('room')) {
          lastSoundAtRef.current = now;
        }
      }
    };

    const onJoinRequestResolved = (payload: { requestId?: string }) => {
      if (!payload?.requestId) return;
      setIncomingJoinRequests((prev) => prev.filter((item) => item.id !== payload.requestId));
    };

    const onJoinRequestResult = (payload: {
      roomCode?: string;
      roomName?: string;
      action?: 'approve' | 'decline';
      responderUsername?: string;
    }) => {
      if (!payload?.roomCode || !payload.action) return;
      setOutgoingJoinRequestCodes((prev) =>
        prev.filter((code) => code.toUpperCase() !== payload.roomCode!.toUpperCase())
      );
      if (payload.action === 'approve') {
        notify(
          `${payload.responderUsername || 'Host'} approved your request — joining ${
            payload.roomName || payload.roomCode
          }...`,
          'success'
        );
        joinRoomViaSocket(payload.roomCode);
      } else {
        notify(
          `Your request to join ${payload.roomName || payload.roomCode} was declined.`,
          'info'
        );
      }
    };

    const onImportProgress = (progress: PlaylistImportProgress) => {
      setImportProgress(progress);
      if (progress.stage === 'done' || progress.stage === 'error') {
        window.setTimeout(() => setImportProgress(null), 1500);
      }
    };

    const onNicknameUpdated = (event: NicknameUpdateEvent) => {
      const me = currentUserRef.current;
      if (!me) return;
      setNicknamesSeenByMe((prevSeen) => {
        const next = applyNicknameUpdate(
          { seenByMe: prevSeen, howOthersSeeMe: {} },
          me.id,
          event
        );
        return next.seenByMe;
      });
      setNicknamesHowOthersSeeMe((prevOther) => {
        const next = applyNicknameUpdate(
          { seenByMe: {}, howOthersSeeMe: prevOther },
          me.id,
          event
        );
        return next.howOthersSeeMe;
      });
      if (event.actorUserId !== me.id) {
        if (event.viewerId === me.id) {
          notify(
            event.entry
              ? `${event.actorUsername} updated how they appear to you ("${event.entry.nickname}").`
              : `${event.actorUsername} reset how they appear to you.`,
            'info'
          );
        } else if (event.targetId === me.id) {
          notify(
            event.entry
              ? `${event.actorUsername} set your nickname for them to "${event.entry.nickname}".`
              : `${event.actorUsername} reset your nickname for them.`,
            'info'
          );
        }
      }
    };

    s.on('connect', onConnect);
    s.on('disconnect', onDisconnect);
    s.on('connect_error', onConnectError);
    s.on('presence:directory', onPresenceDirectory);
    s.on('presence:my_status', onMyStatusSync);
    s.on('room:outgoing_join_requests', onOutgoingJoinRequests);
    s.on('room:join_requests_sync', onJoinRequestsSync);
    s.on('room:join_request_received', onJoinRequestReceived);
    s.on('room:join_request_resolved', onJoinRequestResolved);
    s.on('room:join_request_result', onJoinRequestResult);
    s.on('room:playback', onPlaybackUpdate);
    s.on('room:listeners', onListenersUpdate);
    s.on('room:autoplay', onAutoplayUpdate);
    s.on('room:autoplay_status', onAutoplayStatus);
    s.on('room:likes', onRoomLikesUpdate);
    s.on('room:all_time_history_updated', onRoomAllTimeHistoryUpdated);
    s.on('room:invite_received', onRoomInviteReceived);
    s.on('room:my_role', onMyRole);
    s.on('chat:message', onChatMessage);
    s.on('chat:message_edited', onChatMessageEdited);
    s.on('chat:message_deleted', onChatMessageDeleted);
    s.on('chat:user_renamed', onChatUserRenamed);
    s.on('reaction:burst', onReactionBurst);
    s.on('auth:user_updated', onUserUpdated);
    s.on('room:toast', onRoomToast);
    s.on('room:kicked', onRoomKicked);
    s.on('auth:revoked', onAuthRevoked);
    s.on('playlist:import_progress', onImportProgress);
    s.on('nicknames:updated', onNicknameUpdated);

    if (!s.connected) {
      s.connect();
    } else {
      onConnect();
    }

    return () => {
      if (countdownTimer) window.clearInterval(countdownTimer);
      for (const timerId of reactionTimersRef.current) {
        window.clearTimeout(timerId);
      }
      reactionTimersRef.current.clear();
      s.off('connect', onConnect);
      s.off('disconnect', onDisconnect);
      s.off('connect_error', onConnectError);
      s.off('presence:directory', onPresenceDirectory);
      s.off('presence:my_status', onMyStatusSync);
      s.off('room:outgoing_join_requests', onOutgoingJoinRequests);
      s.off('room:join_requests_sync', onJoinRequestsSync);
      s.off('room:join_request_received', onJoinRequestReceived);
      s.off('room:join_request_resolved', onJoinRequestResolved);
      s.off('room:join_request_result', onJoinRequestResult);
      s.off('room:playback', onPlaybackUpdate);
      s.off('room:listeners', onListenersUpdate);
      s.off('room:autoplay', onAutoplayUpdate);
      s.off('room:autoplay_status', onAutoplayStatus);
      s.off('room:likes', onRoomLikesUpdate);
      s.off('room:all_time_history_updated', onRoomAllTimeHistoryUpdated);
      s.off('room:invite_received', onRoomInviteReceived);
      s.off('room:my_role', onMyRole);
      s.off('chat:message', onChatMessage);
      s.off('chat:message_edited', onChatMessageEdited);
      s.off('chat:message_deleted', onChatMessageDeleted);
      s.off('chat:user_renamed', onChatUserRenamed);
      s.off('reaction:burst', onReactionBurst);
      s.off('auth:user_updated', onUserUpdated);
      s.off('room:toast', onRoomToast);
      s.off('room:kicked', onRoomKicked);
      s.off('auth:revoked', onAuthRevoked);
      s.off('playlist:import_progress', onImportProgress);
      s.off('nicknames:updated', onNicknameUpdated);
    };
  }, [userId, pendingRoomCode, joinRoomViaSocket, notify]);

  const emitWithAck = useCallback(
    (event: string, payload: Record<string, unknown> = {}) => {
      const s = getSocket();
      if (!s.connected) {
        notify('Reconnecting to server...', 'warning');
        return;
      }
      s.emit(event, payload, (resp?: { ok: boolean; error?: string }) => {
        if (resp && !resp.ok && resp.error) {
          notify(resp.error, 'error');
        }
      });
    },
    [notify]
  );

  const handleLoadOlderChat = useCallback(async () => {
    const current = activeRoomRef.current;
    if (!current || !current.chatHasMore || loadingOlderChatRef.current) return;
    const oldest = current.chat[0];
    if (!oldest) return;

    const roomCode = current.code;
    loadingOlderChatRef.current = true;
    setLoadingOlderChat(true);
    try {
      const params = new URLSearchParams({
        beforeCreatedAt: oldest.createdAt,
        beforeId: oldest.id,
        limit: '100',
      });
      const data = await apiFetch<{
        messages: ChatMessage[];
        hasMore: boolean;
        totalCount: number;
      }>(`/api/rooms/${encodeURIComponent(roomCode)}/chat?${params.toString()}`);

      setActiveRoom((prev) => {
        if (!prev || prev.code !== roomCode) return prev;
        const merged = mergeOlderChatMessages(prev.chat, data.messages);
        return {
          ...prev,
          chat: merged,
          chatHasMore: Boolean(data.hasMore),
          chatTotalCount: Math.max(merged.length, data.totalCount ?? merged.length),
        };
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load earlier messages.', 'error');
    } finally {
      loadingOlderChatRef.current = false;
      setLoadingOlderChat(false);
    }
  }, [notify]);

  const handlePresenceChange = useCallback(
    (presence: { tabActive: boolean; inChat: boolean; audioJoined?: boolean }) => {
      latestPresenceRef.current = presence;
      const s = getSocket();
      if (s.connected) {
        s.emit('presence:update', presence);
      }
    },
    []
  );

  const handleToggleNotificationSound = useCallback(() => {
    const next = !notificationSoundEnabledRef.current;
    notificationSoundEnabledRef.current = next;
    setNotificationSoundEnabled(next);
    writeNotificationSoundPreference(next);
    if (next) {
      playSubtleNotificationSound('chat');
      lastSoundAtRef.current = Date.now();
    }
  }, []);

  const handleUpdateMyStatus = useCallback(
    (patch: Partial<UserStatusPreference>) => {
      const next = sanitizeUserStatusPreference({
        ...myStatusRef.current,
        ...patch,
      });
      myStatusRef.current = next;
      setMyStatus(next);
      try {
        window.localStorage.setItem(USER_STATUS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      const s = getSocket();
      if (s.connected) {
        s.emit('presence:set_status', next, (resp?: { ok: boolean; error?: string }) => {
          if (resp && !resp.ok && resp.error) {
            notify(resp.error, 'error');
          }
        });
      }
    },
    [notify]
  );

  const handleRequestJoinRoom = useCallback(
    (roomCode: string, targetUserId: number) => {
      const s = getSocket();
      if (!s.connected) {
        notify('Reconnecting to server. Please wait a moment...', 'warning');
        return;
      }
      const normalized = roomCode.trim().toUpperCase();
      s.emit(
        'room:request_join',
        { roomCode: normalized, targetUserId },
        (resp?: {
          ok: boolean;
          error?: string;
          alreadyPending?: boolean;
          request?: RoomJoinRequest;
        }) => {
          if (!resp || !resp.ok) {
            notify(resp?.error || 'Could not send join request.', 'error');
            return;
          }
          setOutgoingJoinRequestCodes((prev) =>
            prev.includes(normalized) ? prev : [...prev, normalized]
          );
          notify(
            resp.alreadyPending
              ? `Join request for "${resp.request?.roomName || normalized}" is already pending.`
              : `Join request sent to "${resp.request?.roomName || normalized}".`,
            'success'
          );
        }
      );
    },
    [notify]
  );

  const handleRespondJoinRequest = useCallback(
    (request: RoomJoinRequest, action: 'approve' | 'decline') => {
      const s = getSocket();
      if (!s.connected) {
        notify('Reconnecting to server...', 'warning');
        return;
      }
      setIncomingJoinRequests((prev) => prev.filter((item) => item.id !== request.id));
      s.emit(
        'room:join_request_respond',
        { requestId: request.id, action },
        (resp?: { ok: boolean; error?: string }) => {
          if (resp && !resp.ok) {
            notify(resp.error || 'Could not handle join request.', 'error');
            return;
          }
          if (action === 'approve') {
            notify(`Approved ${request.requesterUsername} to join ${request.roomName}.`, 'success');
          }
        }
      );
    },
    [notify]
  );

  const handleLeaveRoom = () => {
    const s = getSocket();
    if (s.connected) s.emit('room:leave');
    setActiveRoom(null);
    setIncomingJoinRequests([]);
    setAutoplayLoading(false);
    setReactions([]);
    activeRoomPasswordRef.current = undefined;
    latestPresenceRef.current = {
      tabActive: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      inChat: false,
      audioJoined: false,
    };
    setActiveView('lobby');
    window.history.replaceState(null, '', '/');
  };

  const handleRenameSelf = async (nextUsername: string) => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/username', {
      method: 'PATCH',
      body: JSON.stringify({ username: nextUsername }),
    });
    setUser(data.user);
    notify(`Username updated to "${data.user.username}".`, 'success');
  };

  const handleAcceptInvite = useCallback(
    async (invite: RoomInvite) => {
      setPendingInvites((prev) => prev.filter((item) => item.id !== invite.id));
      try {
        await apiFetch(`/api/invites/${invite.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ action: 'accept' }),
        });
      } catch {
        // Still attempt socket join with inviteId in case invite was already accepted
      }
      joinRoomViaSocket(invite.roomCode, undefined, invite.id);
    },
    [joinRoomViaSocket]
  );

  const handleDeclineInvite = useCallback(
    async (invite: RoomInvite) => {
      setPendingInvites((prev) => prev.filter((item) => item.id !== invite.id));
      try {
        await apiFetch(`/api/invites/${invite.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ action: 'decline' }),
        });
      } catch {
        // Non-fatal
      }
    },
    []
  );

  const handleToggleLikeTrack = useCallback(
    (track: Pick<Track, 'youtubeId' | 'title' | 'artist' | 'durationSec'>) => {
      emitWithAck('track:toggle_like', {
        youtubeId: track.youtubeId,
        title: track.title,
        artist: track.artist,
        durationSec: track.durationSec,
      });
    },
    [emitWithAck]
  );

  const handleReplayHistoryItem = useCallback(
    (historyId: number, playNow: boolean) => {
      const s = getSocket();
      if (!s.connected) {
        notify('Reconnecting to server. Please wait a moment...', 'warning');
        return;
      }
      s.emit(
        'history:replay',
        { historyId, playNow, clientEventId: crypto.randomUUID() },
        (resp?: {
          ok: boolean;
          error?: string;
          trackTitle?: string;
          startedImmediately?: boolean;
        }) => {
          if (resp && !resp.ok) {
            notify(resp.error || 'Could not replay track from history.', 'error');
            return;
          }
          if (resp?.trackTitle) {
            notify(
              resp.startedImmediately
                ? `Now playing "${resp.trackTitle}".`
                : `Added "${resp.trackTitle}" to queue.`,
              'success'
            );
          }
        }
      );
    },
    [notify]
  );

  const handleToggleRoomAllTimeHistory = useCallback(
    async (roomCode: string, enabled: boolean): Promise<boolean> => {
      setTogglingAllTimeHistory(true);
      try {
        const resp = await apiFetch<{
          ok: boolean;
          roomCode: string;
          storeAllTimeHistory: boolean;
        }>(`/api/admin/rooms/${encodeURIComponent(roomCode)}/all-time-history`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled }),
        });
        setActiveRoom((prev) =>
          prev && prev.code === resp.roomCode
            ? { ...prev, storeAllTimeHistory: resp.storeAllTimeHistory }
            : prev
        );
        return true;
      } catch (err) {
        notify(
          err instanceof ApiError
            ? err.message
            : 'Only administrators can toggle all-time history for a room.',
          'error'
        );
        return false;
      } finally {
        setTogglingAllTimeHistory(false);
      }
    },
    [notify]
  );

  const handleSignOut = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // proceed with local signout regardless
    }
    disconnectSocket();
    setUser(null);
    setActiveRoom(null);
    setPendingInvites([]);
    setOnlineMembers([]);
    setOutgoingJoinRequestCodes([]);
    setIncomingJoinRequests([]);
    setReactions([]);
    setShowRenameModal(false);
    setNicknameModalState({
      open: false,
      tab: 'seen_by_me',
      focusUserId: null,
      fallbackUsername: null,
    });
    setNicknamesSeenByMe({});
    setNicknamesHowOthersSeeMe({});
    setNicknamePeers([]);
    setActiveView('lobby');
    window.history.replaceState(null, '', '/');
  };

  const handleOpenNicknameModal = useCallback(
    (options?: OpenNicknameModalOptions) => {
      void refreshNicknames();
      setNicknameModalState({
        open: true,
        tab: options?.tab ?? 'seen_by_me',
        focusUserId: options?.focusUserId ?? null,
        fallbackUsername: options?.fallbackUsername ?? null,
      });
    },
    [refreshNicknames]
  );

  const handleSaveNickname = useCallback(
    async (viewerId: number, targetId: number, nickname: string): Promise<boolean> => {
      try {
        const event = await apiFetch<NicknameUpdateEvent>('/api/nicknames', {
          method: 'PUT',
          body: JSON.stringify({ viewerId, targetId, nickname }),
        });
        const me = currentUserRef.current;
        if (me) {
          setNicknamesSeenByMe((prevSeen) =>
            applyNicknameUpdate({ seenByMe: prevSeen, howOthersSeeMe: {} }, me.id, event).seenByMe
          );
          setNicknamesHowOthersSeeMe((prevOther) =>
            applyNicknameUpdate({ seenByMe: {}, howOthersSeeMe: prevOther }, me.id, event)
              .howOthersSeeMe
          );
        }
        notify(
          event.entry
            ? `Saved nickname "${event.entry.nickname}".`
            : 'Reset nickname back to default username.',
          'success'
        );
        return true;
      } catch (err) {
        notify(
          err instanceof ApiError ? err.message : 'Unable to save nickname right now.',
          'error'
        );
        return false;
      }
    },
    [notify]
  );

  const nicknameContextValue = useMemo(
    () => ({
      seenByMe: nicknamesSeenByMe,
      howOthersSeeMe: nicknamesHowOthersSeeMe,
      peers: nicknamePeers,
      resolveName: (targetUserId: number | null | undefined, fallbackUsername: string) =>
        resolveDisplayName(nicknamesSeenByMe, targetUserId, fallbackUsername),
      openNicknameModal: handleOpenNicknameModal,
      saveNickname: handleSaveNickname,
      refreshNicknames,
    }),
    [
      nicknamesSeenByMe,
      nicknamesHowOthersSeeMe,
      nicknamePeers,
      handleOpenNicknameModal,
      handleSaveNickname,
      refreshNicknames,
    ]
  );

  const handlePasswordPromptSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!passwordPromptCode) return;
    joinRoomViaSocket(passwordPromptCode, roomPasswordDraft);
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] dark:bg-[#0B0E14]">
        <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-orange-500" aria-hidden="true" />
          <span>Loading PulseRoom...</span>
        </div>
      </div>
    );
  }

  return (
    <NicknameContext.Provider value={nicknameContextValue}>
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] dark:bg-[#0B0E14] dark:text-[#F1F5F9]">
      <TopBar
        user={user}
        myStatus={myStatus}
        activeView={activeView}
        activeRoomCode={activeRoom?.code ?? null}
        theme={theme}
        onToggleTheme={toggleTheme}
        onNavigate={(view) => {
          if (view === 'room' && !activeRoom) {
            setActiveView('lobby');
            return;
          }
          setActiveView(view);
        }}
        onUpdateStatus={handleUpdateMyStatus}
        onOpenNicknames={() => handleOpenNicknameModal({ tab: 'seen_by_me' })}
        onOpenRename={() => setShowRenameModal(true)}
        onSignOut={() => void handleSignOut()}
      />

      {!user ? (
        <AuthView
          needsAdminSetup={needsAdminSetup}
          onAuthenticated={(authedUser) => {
            setNeedsAdminSetup(false);
            setUser(authedUser);
            notify(`Signed in as ${authedUser.username}.`, 'success');
          }}
        />
      ) : activeView === 'stats' ? (
        <StatsView
          activeRoomCode={activeRoom?.code ?? null}
          isAdmin={user.role === 'admin'}
          onToggleRoomAllTimeHistory={
            user.role === 'admin' ? handleToggleRoomAllTimeHistory : undefined
          }
          onJumpToRoom={(code) => {
            if (activeRoom && activeRoom.code === code) {
              setActiveView('room');
              return;
            }
            joinRoomViaSocket(code);
          }}
          onOpenLobby={() => setActiveView('lobby')}
          onNotify={notify}
        />
      ) : activeView === 'admin' && user.role === 'admin' ? (
        <AdminPanel
          currentUser={user}
          onCurrentUserUpdated={setUser}
          onJumpToRoom={(code) => joinRoomViaSocket(code)}
          onNotify={notify}
        />
      ) : activeView === 'room' && activeRoom ? (
        <RoomView
          user={user}
          room={activeRoom}
          reactions={reactions}
          importProgress={importProgress}
          getEstimatedServerNowMs={getEstimatedServerNowMs}
          onLeaveRoom={handleLeaveRoom}
          onPlay={() => emitWithAck('playback:play', { clientEventId: crypto.randomUUID() })}
          onPause={() => emitWithAck('playback:pause', { clientEventId: crypto.randomUUID() })}
          onSeek={(positionSec) =>
            emitWithAck('playback:seek', { positionSec, clientEventId: crypto.randomUUID() })
          }
          onChangePlaybackRate={(playbackRate) =>
            emitWithAck('playback:rate', { playbackRate, clientEventId: crypto.randomUUID() })
          }
          onSkip={() => emitWithAck('playback:skip', { clientEventId: crypto.randomUUID() })}
          onTrackEnded={(trackId) => getSocket().emit('playback:track_ended', { trackId })}
          onEmbedError={(trackId) => getSocket().emit('playback:embed_error', { trackId })}
          onDurationDiscovered={(trackId, durationSec) =>
            getSocket().emit('playback:report_duration', { trackId, durationSec })
          }
          onPlayQueueItemNow={(trackId) =>
            emitWithAck('queue:play_now', { trackId, clientEventId: crypto.randomUUID() })
          }
          onRemoveQueueItem={(trackId) => emitWithAck('queue:remove', { trackId })}
          onReorderQueue={(fromIndex, toIndex) =>
            emitWithAck('queue:reorder', { fromIndex, toIndex })
          }
          onPlayHistoryItem={(historyId) => handleReplayHistoryItem(historyId, true)}
          onQueueHistoryItem={(historyId) => handleReplayHistoryItem(historyId, false)}
          onRemoveHistoryItem={(historyId) => emitWithAck('history:remove', { historyId })}
          onClearHistory={() => emitWithAck('history:clear', {})}
          onCycleRepeat={(repeatMode) => emitWithAck('queue:repeat', { repeatMode })}
          onToggleShuffle={(shuffleEnabled) => emitWithAck('queue:shuffle', { shuffleEnabled })}
          onChangeControlMode={(controlMode) => emitWithAck('room:control_mode', { controlMode })}
          togglingAllTimeHistory={togglingAllTimeHistory}
          onToggleAllTimeHistory={
            user.role === 'admin'
              ? (enabled) => void handleToggleRoomAllTimeHistory(activeRoom.code, enabled)
              : undefined
          }
          onChangeMemberRole={(targetUserId, role) =>
            emitWithAck('member:role', { targetUserId, role })
          }
          onKickMember={(targetUserId) => emitWithAck('member:kick', { targetUserId })}
          onSendChat={(body, replyToId, lyricTag) =>
            emitWithAck('chat:send', {
              body,
              replyToId,
              lyricTag: lyricTag ?? undefined,
              clientMessageId: crypto.randomUUID(),
            })
          }
          onEditChat={(messageId, body) => emitWithAck('chat:edit', { messageId, body })}
          onDeleteChat={(messageId) => emitWithAck('chat:delete', { messageId })}
          loadingOlderChat={loadingOlderChat}
          onLoadOlderChat={() => void handleLoadOlderChat()}
          onSendReaction={(emoji) => emitWithAck('reaction:send', { emoji })}
          onPresenceChange={handlePresenceChange}
          autoplayLoading={autoplayLoading}
          onUpdateAutoplay={(patch) => emitWithAck('autoplay:update', patch as Record<string, unknown>)}
          onDislikeTrack={(trackId, blockArtist) =>
            emitWithAck('autoplay:dislike', { trackId, blockArtist })
          }
          onToggleLikeTrack={handleToggleLikeTrack}
          joinRequests={incomingJoinRequests}
          onApproveJoinRequest={(req) => handleRespondJoinRequest(req, 'approve')}
          onDeclineJoinRequest={(req) => handleRespondJoinRequest(req, 'decline')}
          notificationSoundEnabled={notificationSoundEnabled}
          onToggleNotificationSound={handleToggleNotificationSound}
          onNotify={notify}
        />
      ) : (
        <LobbyView
          user={user}
          activeRoomCode={activeRoom?.code ?? null}
          myStatus={myStatus}
          onlineMembers={onlineMembers}
          outgoingJoinRequestCodes={outgoingJoinRequestCodes}
          invites={pendingInvites}
          onAcceptInvite={(invite) => void handleAcceptInvite(invite)}
          onDeclineInvite={(invite) => void handleDeclineInvite(invite)}
          onRequestJoinRoom={handleRequestJoinRoom}
          onUpdateStatus={handleUpdateMyStatus}
          onEnterRoom={(code, password) => joinRoomViaSocket(code, password)}
          onNotify={notify}
        />
      )}

      {/* Room Password Dialog */}
      {passwordPromptCode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="room-password-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-[#242C3D] dark:bg-[#131822]">
            <div className="mb-3 flex items-center gap-2.5">
              <Lock className="h-5 w-5 text-orange-500" aria-hidden="true" />
              <h2
                id="room-password-title"
                className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100"
              >
                Password required ({passwordPromptCode})
              </h2>
            </div>
            <form onSubmit={handlePasswordPromptSubmit} className="space-y-4">
              <div>
                <label htmlFor="prompt-room-pw" className="sr-only">
                  Room password
                </label>
                <input
                  id="prompt-room-pw"
                  type="password"
                  required
                  autoFocus
                  value={roomPasswordDraft}
                  onChange={(e) => setRoomPasswordDraft(e.target.value)}
                  placeholder="Enter room password"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-[#2A3347] dark:bg-[#0B0E14] dark:text-slate-100"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPasswordPromptCode(null)}
                  className="h-10 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-[#242C3D] dark:text-slate-300 dark:hover:bg-[#1A202E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-10 rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white hover:bg-orange-500"
                >
                  Unlock room
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Change Own Username Dialog */}
      {showRenameModal && user && (
        <ChangeUsernameModal
          title="Change username"
          description="Your new username updates immediately in rooms, chat, and sign-in."
          currentUsername={user.username}
          onSave={handleRenameSelf}
          onClose={() => setShowRenameModal(false)}
        />
      )}

      {/* Custom Per-Pair Nicknames Dialog */}
      {nicknameModalState.open && user && (
        <NicknamesModal
          currentUser={user}
          seenByMe={nicknamesSeenByMe}
          howOthersSeeMe={nicknamesHowOthersSeeMe}
          peers={nicknamePeers}
          initialTab={nicknameModalState.tab}
          focusUserId={nicknameModalState.focusUserId}
          focusFallbackUsername={nicknameModalState.fallbackUsername}
          onSaveNickname={handleSaveNickname}
          onClose={() =>
            setNicknameModalState((prev) => ({
              ...prev,
              open: false,
              focusUserId: null,
              fallbackUsername: null,
            }))
          }
        />
      )}

      {/* Server Waking Up / Reconnecting Overlay */}
      <ReconnectingOverlay
        visible={Boolean(user) && reconnecting}
        attempt={reconnectAttempt}
        nextRetryInSec={nextRetrySec}
        onRetryNow={() => {
          const s = getSocket();
          if (!s.connected) s.connect();
        }}
      />

      {user && (
        <InviteNotificationBanner
          invites={pendingInvites}
          activeRoomCode={activeRoom?.code ?? null}
          onAccept={(invite) => void handleAcceptInvite(invite)}
          onDecline={(invite) => void handleDeclineInvite(invite)}
        />
      )}

      {user && incomingJoinRequests.length > 0 && (
        <JoinRequestNotificationBanner
          requests={incomingJoinRequests}
          onApprove={(req) => handleRespondJoinRequest(req, 'approve')}
          onDecline={(req) => handleRespondJoinRequest(req, 'decline')}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
    </NicknameContext.Provider>
  );
}
