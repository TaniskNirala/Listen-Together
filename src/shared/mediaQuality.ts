import { isSafeDirectMediaUrl } from './directMedia';

export type MediaQualityPreference = 'auto' | '1080p' | '720p' | '480p' | '360p' | '240p';

export const MEDIA_QUALITY_STORAGE_KEY = 'pulseroom-media-quality';
export const DEFAULT_MEDIA_QUALITY: MediaQualityPreference = 'auto';

export interface MediaQualityOption {
  id: MediaQualityPreference;
  label: string;
  detail: string;
  ytLevel: string;
  height: number | null;
}

export const MEDIA_QUALITY_OPTIONS: readonly MediaQualityOption[] = [
  { id: 'auto', label: 'Auto', detail: 'Best for connection', ytLevel: 'default', height: null },
  { id: '1080p', label: '1080p', detail: 'Full HD', ytLevel: 'hd1080', height: 1080 },
  { id: '720p', label: '720p', detail: 'HD', ytLevel: 'hd720', height: 720 },
  { id: '480p', label: '480p', detail: 'Standard', ytLevel: 'large', height: 480 },
  { id: '360p', label: '360p', detail: 'Data saver', ytLevel: 'medium', height: 360 },
  { id: '240p', label: '240p', detail: 'Low bandwidth', ytLevel: 'small', height: 240 },
] as const;

const VALID_QUALITY_SET = new Set<string>(MEDIA_QUALITY_OPTIONS.map((o) => o.id));

const YT_LEVEL_TO_LABEL: Record<string, string> = {
  highres: '4K',
  hd2160: '2160p',
  hd1440: '1440p',
  hd1080: '1080p',
  hd720: '720p',
  large: '480p',
  medium: '360p',
  small: '240p',
  tiny: '144p',
  default: 'Auto',
};

const DIRECT_RES_PATTERN = /([_\-/])(240|360|480|720|1080)p(\.[a-z0-9]{2,5})$/i;

export function parseMediaQualityPreference(raw: unknown): MediaQualityPreference {
  if (typeof raw === 'string' && VALID_QUALITY_SET.has(raw)) {
    return raw as MediaQualityPreference;
  }
  return DEFAULT_MEDIA_QUALITY;
}

export function mapQualityToYouTubeLevel(pref: MediaQualityPreference): string {
  const found = MEDIA_QUALITY_OPTIONS.find((o) => o.id === pref);
  return found?.ytLevel ?? 'default';
}

export function formatYouTubeQualityLabel(ytLevel: string | null | undefined): string | null {
  if (!ytLevel) return null;
  return YT_LEVEL_TO_LABEL[ytLevel.toLowerCase()] ?? null;
}

/**
 * Detects a resolution token like `_720p.mp4` or `-480p.webm` at the end of a direct video URL path.
 */
export function detectDirectUrlResolution(
  sourceUrl: string | null | undefined
): Exclude<MediaQualityPreference, 'auto'> | null {
  if (!sourceUrl || !isSafeDirectMediaUrl(sourceUrl)) return null;
  try {
    const parsed = new URL(sourceUrl.trim());
    const match = DIRECT_RES_PATTERN.exec(parsed.pathname);
    if (!match) return null;
    const candidate = `${match[2]}p` as Exclude<MediaQualityPreference, 'auto'>;
    return VALID_QUALITY_SET.has(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Builds a candidate direct-video URL for a requested quality when the original URL
 * follows a standard `_720p.mp4` / `-480p.webm` naming convention. Always returns the
 * original URL if `pref === 'auto'` or if the URL does not contain a resolution token.
 */
export function buildDirectQualityVariantUrl(
  sourceUrl: string,
  pref: MediaQualityPreference
): string {
  if (pref === 'auto' || !isSafeDirectMediaUrl(sourceUrl)) {
    return sourceUrl;
  }
  try {
    const parsed = new URL(sourceUrl.trim());
    if (!DIRECT_RES_PATTERN.test(parsed.pathname)) {
      return sourceUrl;
    }
    const targetNum = pref.replace(/p$/i, '');
    parsed.pathname = parsed.pathname.replace(DIRECT_RES_PATTERN, `$1${targetNum}p$3`);
    const candidate = parsed.toString();
    return isSafeDirectMediaUrl(candidate) ? candidate : sourceUrl;
  } catch {
    return sourceUrl;
  }
}

export function formatVideoHeightAsQuality(height: number | null | undefined): string | null {
  if (!height || !Number.isFinite(height) || height <= 0) return null;
  if (height >= 2000) return '2160p';
  if (height >= 1400) return '1440p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 460) return '480p';
  if (height >= 340) return '360p';
  return '240p';
}
