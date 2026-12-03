import { createContext, useContext } from 'react';
import { resolveDisplayName, type ResolvedDisplayName } from '../shared/nicknames';
import type { NicknameEntry, NicknamePeer } from '../shared/types';

export type NicknameModalTab = 'seen_by_me' | 'how_others_see_me';

export interface OpenNicknameModalOptions {
  tab?: NicknameModalTab;
  focusUserId?: number;
  fallbackUsername?: string;
}

export interface NicknameContextValue {
  seenByMe: Record<number, NicknameEntry>;
  howOthersSeeMe: Record<number, NicknameEntry>;
  peers: NicknamePeer[];
  resolveName: (
    targetUserId: number | null | undefined,
    fallbackUsername: string
  ) => ResolvedDisplayName;
  openNicknameModal: (options?: OpenNicknameModalOptions) => void;
  saveNickname: (viewerId: number, targetId: number, nickname: string) => Promise<boolean>;
  refreshNicknames: () => Promise<void>;
}

const defaultContextValue: NicknameContextValue = {
  seenByMe: {},
  howOthersSeeMe: {},
  peers: [],
  resolveName: (targetUserId, fallbackUsername) =>
    resolveDisplayName({}, targetUserId, fallbackUsername),
  openNicknameModal: () => {},
  saveNickname: async () => false,
  refreshNicknames: async () => {},
};

export const NicknameContext = createContext<NicknameContextValue>(defaultContextValue);

export function useNicknames(): NicknameContextValue {
  return useContext(NicknameContext);
}
