export interface PresenceSnapshot {
  tabActive: boolean;
  inChat: boolean;
  audioJoined?: boolean;
}

/**
 * Computes whether a client tab is actively open on screen (not backgrounded)
 * and whether the user currently has the room chat open on screen.
 */
export function resolveClientPresence(params: {
  visibilityState: string;
  isChatOpen: boolean;
  audioJoined?: boolean;
}): PresenceSnapshot {
  const tabActive = params.visibilityState === 'visible';
  return {
    tabActive,
    inChat: tabActive && params.isChatOpen,
    ...(typeof params.audioJoined === 'boolean' ? { audioJoined: params.audioJoined } : {}),
  };
}

/**
 * Aggregates presence across multiple open tabs/sockets belonging to the same user in a room.
 * A user is considered active on screen if at least one tab is visible, in chat if at least
 * one visible tab currently has chat open, and audioJoined if at least one tab joined the music.
 */
export function aggregateUserPresence(sockets: PresenceSnapshot[]): PresenceSnapshot {
  let tabActive = false;
  let inChat = false;
  let audioJoined = false;
  let hasAudioField = false;

  for (const s of sockets) {
    if (s.tabActive) {
      tabActive = true;
      if (s.inChat) {
        inChat = true;
      }
    }
    if (typeof s.audioJoined === 'boolean') {
      hasAudioField = true;
      if (s.audioJoined) {
        audioJoined = true;
      }
    }
  }

  return hasAudioField ? { tabActive, inChat, audioJoined } : { tabActive, inChat };
}
