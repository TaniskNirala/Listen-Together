export type PlayerViewMode = 'audio' | 'video' | 'lyrics';

export const PLAYER_VIEW_MODE_STORAGE_KEY = 'pulseroom-player-view-mode';
export const DEFAULT_PLAYER_VIEW_MODE: PlayerViewMode = 'audio';

export function parsePlayerViewMode(raw: unknown): PlayerViewMode {
  if (raw === 'video' || raw === 'lyrics') return raw;
  return 'audio';
}

export function togglePlayerViewMode(current: PlayerViewMode): PlayerViewMode {
  return current === 'video' ? 'audio' : 'video';
}

export function toggleLyricsViewMode(current: PlayerViewMode): PlayerViewMode {
  return current === 'lyrics' ? 'audio' : 'lyrics';
}

export function shouldShowVideoSurface(mode: PlayerViewMode, hasTrack: boolean): boolean {
  return hasTrack && mode === 'video';
}

export function shouldShowAudioArtworkStage(mode: PlayerViewMode, hasTrack: boolean): boolean {
  return hasTrack && mode === 'audio';
}

export function shouldShowLyricsStage(mode: PlayerViewMode, hasTrack: boolean): boolean {
  return hasTrack && mode === 'lyrics';
}

export function getPlayerViewModeSummary(mode: PlayerViewMode): {
  label: string;
  helper: string;
} {
  if (mode === 'video') {
    return {
      label: 'Video mode',
      helper: 'Showing YouTube video',
    };
  }
  if (mode === 'lyrics') {
    return {
      label: 'Lyrics',
      helper: 'Follow along & tag verses in chat',
    };
  }
  return {
    label: 'Audio mode',
    helper: 'Playing without video',
  };
}
