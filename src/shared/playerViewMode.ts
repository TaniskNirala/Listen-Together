export type PlayerViewMode = 'audio' | 'video';

export const PLAYER_VIEW_MODE_STORAGE_KEY = 'pulseroom-player-view-mode';
export const DEFAULT_PLAYER_VIEW_MODE: PlayerViewMode = 'audio';

export function parsePlayerViewMode(raw: unknown): PlayerViewMode {
  return raw === 'video' ? 'video' : 'audio';
}

export function togglePlayerViewMode(current: PlayerViewMode): PlayerViewMode {
  return current === 'audio' ? 'video' : 'audio';
}

export function shouldShowVideoSurface(mode: PlayerViewMode, hasTrack: boolean): boolean {
  return hasTrack && mode === 'video';
}

export function shouldShowAudioArtworkStage(mode: PlayerViewMode, hasTrack: boolean): boolean {
  return hasTrack && mode === 'audio';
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
  return {
    label: 'Audio mode',
    helper: 'Playing without video',
  };
}
