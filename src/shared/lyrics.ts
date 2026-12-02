import type { ChatLyricTag, LyricLine, LyricVerse } from './types';

const YOUTUBE_CLUTTER_PAREN_RE =
  /\(([^)]*(?:official|video|audio|music|lyrics?|visuali[sz]er|hd|hq|uhd|4k|8k|m\/?v|remaster(?:ed)?|explicit|clean|radio\s*edit|single|album|full|song|track|from\b|ost\b|soundtrack|live|acoustic|unplugged|slowed|reverb|sped\s*up|speed\s*up|nightcore|8d|bass|instrumental|karaoke|cover|remix|version|ver\.?|extended|clip|session|vevo|topic|ft\.?|feat\.?|featuring|prod\.?|with\s+lyrics|19\d\d|20\d\d)[^)]*)\)/gi;

const STANDALONE_CLUTTER_RE =
  /\b(official\s+music\s+video|official\s+lyric\s+video|official\s+video|official\s+audio|official\s+visuali[sz]er|official\s+mv|lyric\s+video|lyrics\s+video|with\s+lyrics|full\s+video\s+song|full\s+audio|full\s+song|music\s+video|audio\s+only|slowed\s*(?:\+|&|and)?\s*reverb|sped\s*up|nightcore|remastered|remaster|visuali[sz]er|lyrics|official|audio|video|4k|hd|hq|mv)\b/gi;

const INLINE_FEAT_RE =
  /\b(?:ft\.?|feat\.?|featuring|prod\.?\s*by|produced\s+by)\b[^|\-—–()[\]]*/gi;

const GENERIC_UPLOADER_RE =
  /\b(7clouds|lyrics?|vibes?|music|records|entertainment|vevo|t-series|sony\s+music|zee\s+music|tips|saregama|channel|tv|media|hub|tracks|tunes|chill|nightcore|slowed|radio|worldwide|studios?)\b/i;

const LRC_TIMESTAMP_RE = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
const LRC_META_TAG_RE = /^\[(ar|ti|al|au|by|re|ve|length|offset):[^\]]*\]$/i;

export interface LyricsSearchCandidate {
  trackName: string;
  artistName: string;
}

function cleanSegment(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(YOUTUBE_CLUTTER_PAREN_RE, ' ')
    .replace(INLINE_FEAT_RE, ' ')
    .replace(STANDALONE_CLUTTER_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanArtistForLyrics(artist: string): string {
  return artist
    .replace(/\s*-\s*topic\b/gi, '')
    .replace(/vevo\b/gi, '')
    .replace(/\b(official|music|records|channel)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates ordered { trackName, artistName } candidates from raw YouTube title/channel metadata
 * so lyrics lookups succeed cleanly across Official Videos, Topic tracks, and 3rd-party lyric uploads.
 */
export function buildLyricsSearchCandidates(
  rawTitle: string,
  rawArtist: string
): LyricsSearchCandidate[] {
  const cleanedChannel = cleanArtistForLyrics(rawArtist || '');
  const pipeParts = (rawTitle || '')
    .split(/\s*(?:\||•|·|\/\/)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const primaryTitle = cleanSegment(pipeParts[0] || rawTitle || '');
  const dashParts = primaryTitle
    .split(/\s+[-–—]\s+/)
    .map((p) => cleanSegment(p))
    .filter(Boolean);

  const candidates: LyricsSearchCandidate[] = [];
  const seen = new Set<string>();
  const push = (trackName: string, artistName: string) => {
    const t = trackName.replace(/\s+/g, ' ').trim().slice(0, 140);
    const a = artistName.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!t) return;
    const key = `${t.toLowerCase()}::${a.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ trackName: t, artistName: a });
  };

  if (dashParts.length >= 2) {
    const [left, right] = dashParts;
    const channelMatchesLeft =
      Boolean(cleanedChannel) &&
      (left.toLowerCase().includes(cleanedChannel.toLowerCase()) ||
        cleanedChannel.toLowerCase().includes(left.toLowerCase()));
    const channelMatchesRight =
      Boolean(cleanedChannel) &&
      (right.toLowerCase().includes(cleanedChannel.toLowerCase()) ||
        cleanedChannel.toLowerCase().includes(right.toLowerCase()));

    if (channelMatchesLeft) {
      push(right, cleanedChannel);
      push(right, left);
    } else if (channelMatchesRight) {
      push(left, cleanedChannel);
      push(left, right);
    } else {
      // Standard "Artist - Song" first (e.g. 7clouds: "The Weeknd - Blinding Lights")
      push(right, left);
      // Reversed "Song - Artist" / "Song - Movie" second
      push(left, right);
      if (cleanedChannel && !GENERIC_UPLOADER_RE.test(cleanedChannel)) {
        push(right, cleanedChannel);
        push(left, cleanedChannel);
      }
    }
    push(right, '');
    push(left, '');
  } else if (primaryTitle) {
    if (cleanedChannel && !GENERIC_UPLOADER_RE.test(cleanedChannel)) {
      push(primaryTitle, cleanedChannel);
    }
    push(primaryTitle, '');
    if (cleanedChannel) {
      push(primaryTitle, cleanedChannel);
    }
  }

  return candidates.slice(0, 5);
}

/**
 * Parses standard synced LRC text (`[mm:ss.xx] Line`) into chronologically sorted LyricLine entries.
 */
export function parseSyncedLrc(lrc: string): LyricLine[] {
  if (!lrc || typeof lrc !== 'string') return [];

  const parsed: LyricLine[] = [];
  const rawLines = lrc.replace(/\r\n?/g, '\n').split('\n');

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_META_TAG_RE.test(trimmed)) continue;

    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    LRC_TIMESTAMP_RE.lastIndex = 0;
    while ((match = LRC_TIMESTAMP_RE.exec(trimmed)) !== null) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseInt(match[2], 10);
      const fracRaw = match[3] || '0';
      const fracSec =
        fracRaw.length === 1
          ? Number.parseInt(fracRaw, 10) / 10
          : fracRaw.length === 2
          ? Number.parseInt(fracRaw, 10) / 100
          : Number.parseInt(fracRaw.slice(0, 3), 10) / 1000;
      const totalSec = minutes * 60 + seconds + fracSec;
      if (Number.isFinite(totalSec) && totalSec >= 0) {
        timestamps.push(Math.round(totalSec * 100) / 100);
      }
    }

    const text = trimmed.replace(LRC_TIMESTAMP_RE, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    if (timestamps.length > 0) {
      for (const timeSec of timestamps) {
        parsed.push({ timeSec, text });
      }
    }
  }

  parsed.sort((a, b) => (a.timeSec ?? 0) - (b.timeSec ?? 0));
  return parsed.slice(0, 400);
}

/**
 * Splits plain lyrics into line entries while preserving blank lines for stanza grouping.
 */
export function parsePlainLyrics(plain: string): LyricLine[] {
  if (!plain || typeof plain !== 'string') return [];
  return plain
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => ({ timeSec: null, text: line.trim() }))
    .slice(0, 500);
}

/**
 * Groups lyric lines into clean, taggable verses/stanzas (typically 2-4 lines each).
 * - For plain lyrics: splits on blank lines and subdivides long blocks into 4-line verses.
 * - For synced lyrics: splits on natural musical pauses (>= 4.5s) or every 4 lines.
 */
export function groupLinesIntoVerses(lines: LyricLine[], synced: boolean): LyricVerse[] {
  const rawBlocks: LyricLine[][] = [];

  if (!synced) {
    let current: LyricLine[] = [];
    for (const line of lines) {
      if (!line.text) {
        if (current.length > 0) {
          rawBlocks.push(current);
          current = [];
        }
        continue;
      }
      current.push(line);
    }
    if (current.length > 0) rawBlocks.push(current);
  } else {
    const nonEmpty = lines.filter((l) => Boolean(l.text));
    let current: LyricLine[] = [];
    for (let i = 0; i < nonEmpty.length; i++) {
      const line = nonEmpty[i];
      const prev = current.length > 0 ? current[current.length - 1] : null;
      const gapSec =
        prev && prev.timeSec !== null && line.timeSec !== null
          ? line.timeSec - prev.timeSec
          : 0;

      if (current.length >= 4 || (current.length >= 2 && gapSec >= 4.5)) {
        rawBlocks.push(current);
        current = [];
      }
      current.push(line);
    }
    if (current.length > 0) rawBlocks.push(current);
  }

  // Subdivide any oversized stanza (> 5 lines) into crisp 4-line taggable verses
  const verses: LyricVerse[] = [];
  for (const block of rawBlocks) {
    for (let offset = 0; offset < block.length; offset += 4) {
      const chunk = block.slice(offset, offset + 4);
      if (chunk.length === 0) continue;
      const idx = verses.length;
      verses.push({
        id: `verse-${idx + 1}`,
        index: idx,
        label: `Verse ${idx + 1}`,
        startSec: chunk[0].timeSec,
        lines: chunk,
        text: chunk.map((l) => l.text).join('\n'),
      });
    }
  }

  return verses;
}

/**
 * Returns the active synced lyric line index for the current playback position, or -1 if before line 0.
 */
export function findActiveLyricLineIndex(lines: LyricLine[], currentSec: number): number {
  if (!Number.isFinite(currentSec) || lines.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].timeSec;
    if (t === null) continue;
    if (t <= currentSec + 0.35) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Sanitizes and bounds a tagged lyric verse payload before persisting or displaying in chat.
 */
export function sanitizeChatLyricTag(raw: unknown): ChatLyricTag | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawVerse = typeof obj.verseText === 'string' ? obj.verseText : '';
  const cleanedLines = rawVerse
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 4);

  const verseText = cleanedLines.join('\n').slice(0, 320).trim();
  const trackTitle =
    typeof obj.trackTitle === 'string'
      ? obj.trackTitle.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160)
      : '';
  const trackArtist =
    typeof obj.trackArtist === 'string'
      ? obj.trackArtist.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
      : '';

  if (!verseText || !trackTitle) return null;

  const youtubeIdRaw = typeof obj.youtubeId === 'string' ? obj.youtubeId.trim() : '';
  const youtubeId = /^[a-zA-Z0-9_-]{11}$/.test(youtubeIdRaw) ? youtubeIdRaw : null;

  const timestampSec =
    typeof obj.timestampSec === 'number' &&
    Number.isFinite(obj.timestampSec) &&
    obj.timestampSec >= 0 &&
    obj.timestampSec <= 86_400
      ? Math.floor(obj.timestampSec)
      : null;

  const verseLabel =
    typeof obj.verseLabel === 'string'
      ? obj.verseLabel.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || null
      : null;

  return {
    verseText,
    trackTitle,
    trackArtist: trackArtist || 'Unknown artist',
    youtubeId,
    timestampSec,
    verseLabel,
  };
}
