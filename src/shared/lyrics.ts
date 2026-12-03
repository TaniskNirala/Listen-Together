import type {
  ChatLyricTag,
  LyricLine,
  LyricsLanguageCode,
  LyricsPayload,
  LyricVerse,
} from './types';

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

export const LYRICS_LANGUAGE_STORAGE_KEY = 'pulseroom-lyrics-lang';

export const LYRICS_LANGUAGE_CODES = [
  'auto',
  'original',
  'hinglish',
  'en',
  'hi',
  'es',
  'fr',
  'ko',
  'ja',
  'ar',
  'pt',
  'de',
  'pa',
  'ta',
  'te',
  'zh',
  'ru',
  'it',
  'tr',
  'id',
] as const satisfies readonly LyricsLanguageCode[];

export interface LyricsLanguageOption {
  code: LyricsLanguageCode;
  label: string;
  nativeLabel: string;
}

export const LYRICS_LANGUAGE_OPTIONS: LyricsLanguageOption[] = [
  { code: 'auto', label: 'Auto', nativeLabel: 'Eng / Hindi / Hinglish' },
  { code: 'original', label: 'Original', nativeLabel: 'Original' },
  { code: 'hinglish', label: 'Hinglish', nativeLabel: 'Roman Hindi' },
  { code: 'en', label: 'English', nativeLabel: 'English' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी' },
  { code: 'es', label: 'Spanish', nativeLabel: 'Español' },
  { code: 'fr', label: 'French', nativeLabel: 'Français' },
  { code: 'ko', label: 'Korean', nativeLabel: '한국어' },
  { code: 'ja', label: 'Japanese', nativeLabel: '日本語' },
  { code: 'ar', label: 'Arabic', nativeLabel: 'العربية' },
  { code: 'pt', label: 'Portuguese', nativeLabel: 'Português' },
  { code: 'de', label: 'German', nativeLabel: 'Deutsch' },
  { code: 'pa', label: 'Punjabi', nativeLabel: 'ਪੰਜਾਬੀ' },
  { code: 'ta', label: 'Tamil', nativeLabel: 'தமிழ்' },
  { code: 'te', label: 'Telugu', nativeLabel: 'తెలుగు' },
  { code: 'zh', label: 'Chinese', nativeLabel: '中文' },
  { code: 'ru', label: 'Russian', nativeLabel: 'Русский' },
  { code: 'it', label: 'Italian', nativeLabel: 'Italiano' },
  { code: 'tr', label: 'Turkish', nativeLabel: 'Türkçe' },
  { code: 'id', label: 'Indonesian', nativeLabel: 'Bahasa Indonesia' },
];

const LYRICS_LANGUAGE_SET = new Set<string>(LYRICS_LANGUAGE_CODES);

export function parseLyricsLanguage(raw: unknown): LyricsLanguageCode {
  if (typeof raw !== 'string') return 'auto';
  const normalized = raw.trim().toLowerCase();
  return LYRICS_LANGUAGE_SET.has(normalized) ? (normalized as LyricsLanguageCode) : 'auto';
}

export function getLyricsLanguageLabel(code: LyricsLanguageCode): string {
  return LYRICS_LANGUAGE_OPTIONS.find((opt) => opt.code === code)?.label || 'Auto';
}

/**
 * Detects clearly identifiable non-Latin scripts in lyric lines so we can pass an
 * accurate source language to translation and skip redundant self-translations.
 * Returns null for Latin/mixed scripts so translation uses autodetect.
 */
export function detectLyricsScriptLanguage(lines: LyricLine[]): string | null {
  const sample = lines
    .map((l) => l.text)
    .filter(Boolean)
    .slice(0, 40)
    .join(' ');
  if (!sample) return null;

  let totalLetters = 0;
  const counts: Record<string, number> = {
    hi: 0,
    pa: 0,
    ta: 0,
    te: 0,
    ko: 0,
    ja: 0,
    ar: 0,
    ru: 0,
    zh: 0,
  };

  for (const ch of sample) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x0900 && cp <= 0x097f) {
      counts.hi += 1;
      totalLetters += 1;
    } else if (cp >= 0x0a00 && cp <= 0x0a7f) {
      counts.pa += 1;
      totalLetters += 1;
    } else if (cp >= 0x0b80 && cp <= 0x0bff) {
      counts.ta += 1;
      totalLetters += 1;
    } else if (cp >= 0x0c00 && cp <= 0x0c7f) {
      counts.te += 1;
      totalLetters += 1;
    } else if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff)) {
      counts.ko += 1;
      totalLetters += 1;
    } else if (cp >= 0x3040 && cp <= 0x30ff) {
      counts.ja += 1;
      totalLetters += 1;
    } else if (cp >= 0x0600 && cp <= 0x06ff) {
      counts.ar += 1;
      totalLetters += 1;
    } else if (cp >= 0x0400 && cp <= 0x04ff) {
      counts.ru += 1;
      totalLetters += 1;
    } else if (cp >= 0x4e00 && cp <= 0x9fff) {
      counts.zh += 1;
      totalLetters += 1;
    } else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0x024f)) {
      totalLetters += 1;
    }
  }

  if (totalLetters < 6) return null;

  // Japanese mixes Hiragana/Katakana with Kanji (CJK)
  if (counts.ja >= 4 && (counts.ja + counts.zh) / totalLetters >= 0.25) {
    return 'ja';
  }

  let bestCode: string | null = null;
  let bestCount = 0;
  for (const [code, count] of Object.entries(counts)) {
    if (count > bestCount) {
      bestCode = code;
      bestCount = count;
    }
  }

  if (bestCode && bestCount >= 6 && bestCount / totalLetters >= 0.25) {
    return bestCode;
  }

  return null;
}

const ENGLISH_HINT_WORDS = new Set([
  'the',
  'and',
  'you',
  'your',
  'that',
  'this',
  'with',
  'for',
  'are',
  'was',
  'were',
  'have',
  'has',
  'not',
  'but',
  'from',
  'they',
  'what',
  'when',
  'where',
  'will',
  'would',
  'could',
  'should',
  'just',
  'like',
  'know',
  'never',
  'gonna',
  'give',
  'down',
  'away',
  'heart',
  'night',
  'time',
  'feel',
  'want',
  'need',
  'dont',
  'cant',
  'wont',
  'im',
  'youre',
  'were',
  'ive',
  'been',
  'into',
  'over',
  'about',
  'because',
  'through',
  'before',
  'after',
]);

const HINGLISH_HINT_WORDS = new Set([
  'hai',
  'hain',
  'ho',
  'hua',
  'hui',
  'huye',
  'hoon',
  'hun',
  'tera',
  'teri',
  'tere',
  'mera',
  'meri',
  'mere',
  'tum',
  'tumhe',
  'tumhara',
  'hum',
  'humko',
  'hamko',
  'dil',
  'ishq',
  'pyaar',
  'pyar',
  'mohabbat',
  'nahi',
  'nahin',
  'na',
  'kya',
  'kyun',
  'kyon',
  'jab',
  'tab',
  'toh',
  'bhi',
  'mein',
  'main',
  'tujhe',
  'mujhe',
  'tujhse',
  'mujhse',
  'saath',
  'bina',
  'jaan',
  'yaar',
  'zindagi',
  'raat',
  'khwab',
  'dard',
  'aaj',
  'kal',
  'wala',
  'wali',
  'kuch',
  'kuchh',
  'zyada',
  'jyada',
  'bahut',
  'sanam',
  'rab',
  'khuda',
  'deewana',
  'aankhon',
  'pata',
  'khabar',
]);

const OTHER_LATIN_HINT_WORDS = new Set([
  'que',
  'por',
  'para',
  'con',
  'una',
  'como',
  'pero',
  'quiero',
  'amor',
  'corazon',
  'noche',
  'vida',
  'siempre',
  'cuando',
  'porque',
  'mas',
  'sin',
  'estoy',
  'eres',
  'contigo',
  'je',
  'dans',
  'pour',
  'avec',
  'mais',
  'nous',
  'vous',
  'cest',
  'tout',
  'mon',
  'ton',
  'ich',
  'und',
  'nicht',
  'der',
  'die',
  'das',
  'ein',
  'eine',
  'wir',
  'dich',
  'mich',
  'che',
  'non',
  'per',
  'sono',
  'tutto',
  'sempre',
  'nao',
  'voce',
  'com',
  'meu',
  'minha',
  'aku',
  'kamu',
  'yang',
  'tidak',
  'cinta',
  'hati',
  'seni',
  'benim',
  'icin',
  'gibi',
]);

/**
 * Classifies lyric lines into a broad language hint so `auto` mode knows whether
 * English or Hindi is already natively present vs another language that should
 * default to Hinglish.
 */
export function detectLyricsLanguageHint(lines: LyricLine[]): string | null {
  const scriptLang = detectLyricsScriptLanguage(lines);
  if (scriptLang) return scriptLang;

  const sample = lines
    .map((l) => l.text)
    .filter(Boolean)
    .slice(0, 45)
    .join(' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const words = sample
    .replace(/['’]/g, '')
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 2);
  if (words.length < 4) return null;

  let enHits = 0;
  let hinglishHits = 0;
  let otherLatinHits = 0;

  for (const w of words) {
    if (HINGLISH_HINT_WORDS.has(w)) hinglishHits += 1;
    if (ENGLISH_HINT_WORDS.has(w)) enHits += 1;
    if (OTHER_LATIN_HINT_WORDS.has(w)) otherLatinHits += 1;
  }

  if (hinglishHits >= 3 && hinglishHits >= enHits * 0.75 && hinglishHits >= otherLatinHits) {
    return 'hinglish';
  }
  if (otherLatinHits >= 3 && otherLatinHits > enHits && otherLatinHits > hinglishHits) {
    return 'other_latin';
  }
  if (enHits >= 3 && enHits >= otherLatinHits) {
    return 'en';
  }
  if (hinglishHits >= 2) {
    return 'hinglish';
  }
  return null;
}

export function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

const DEVA_INDEPENDENT_VOWELS: Record<string, string> = {
  '\u0905': 'a', // अ
  '\u0906': 'aa', // आ
  '\u0907': 'i', // इ
  '\u0908': 'ee', // ई
  '\u0909': 'u', // उ
  '\u090A': 'oo', // ऊ
  '\u090B': 'ri', // ऋ
  '\u090F': 'e', // ए
  '\u0910': 'ai', // ऐ
  '\u0913': 'o', // ओ
  '\u0914': 'au', // औ
  '\u090D': 'e', // ऍ
  '\u0911': 'o', // ऑ
};

const DEVA_CONSONANTS: Record<string, string> = {
  '\u0915': 'k', // क
  '\u0916': 'kh', // ख
  '\u0917': 'g', // ग
  '\u0918': 'gh', // घ
  '\u0919': 'ng', // ङ
  '\u091A': 'ch', // च
  '\u091B': 'chh', // छ
  '\u091C': 'j', // ज
  '\u091D': 'jh', // झ
  '\u091E': 'ny', // ञ
  '\u091F': 't', // ट
  '\u0920': 'th', // ठ
  '\u0921': 'd', // ड
  '\u0922': 'dh', // ढ
  '\u0923': 'n', // ण
  '\u0924': 't', // त
  '\u0925': 'th', // थ
  '\u0926': 'd', // द
  '\u0927': 'dh', // ध
  '\u0928': 'n', // न
  '\u0929': 'n', // ऩ
  '\u092A': 'p', // प
  '\u092B': 'ph', // फ
  '\u092C': 'b', // ब
  '\u092D': 'bh', // भ
  '\u092E': 'm', // म
  '\u092F': 'y', // य
  '\u0930': 'r', // र
  '\u0931': 'r', // ऱ
  '\u0932': 'l', // ल
  '\u0933': 'l', // ळ
  '\u0935': 'v', // व
  '\u0936': 'sh', // श
  '\u0937': 'sh', // ष
  '\u0938': 's', // स
  '\u0939': 'h', // ह
  // Precomposed nukta consonants
  '\u0958': 'q', // क़
  '\u0959': 'kh', // ख़
  '\u095A': 'gh', // ग़
  '\u095B': 'z', // ज़
  '\u095C': 'd', // ड़
  '\u095D': 'dh', // ढ़
  '\u095E': 'f', // फ़
  '\u095F': 'y', // य़
};

const DEVA_NUKTA_MAP: Record<string, string> = {
  '\u0915': 'q', // क + ़ -> q
  '\u0916': 'kh', // ख + ़ -> kh
  '\u0917': 'gh', // ग + ़ -> gh
  '\u091C': 'z', // ज + ़ -> z
  '\u0921': 'd', // ड + ़ -> d
  '\u0922': 'dh', // ढ + ़ -> dh
  '\u092B': 'f', // फ + ़ -> f
  '\u092F': 'y', // य + ़ -> y
};

const DEVA_MATRAS: Record<string, string> = {
  '\u093E': 'a', // ा
  '\u093F': 'i', // ि
  '\u0940': 'i', // ी
  '\u0941': 'u', // ु
  '\u0942': 'oo', // ू
  '\u0943': 'ri', // ृ
  '\u0945': 'e', // ॅ
  '\u0947': 'e', // े
  '\u0948': 'ai', // ै
  '\u0949': 'o', // ॉ
  '\u094B': 'o', // ो
  '\u094C': 'au', // ौ
};

const DEVA_LABIALS = new Set(['\u092A', '\u092B', '\u092C', '\u092D', '\u092E']);
const DEVA_HALANT = '\u094D';
const DEVA_NUKTA = '\u093C';
const DEVA_ANUSVARA = '\u0902';
const DEVA_CHANDRABINDU = '\u0901';
const DEVA_VISARGA = '\u0903';

const HINGLISH_WORD_OVERRIDES: Record<string, string> = {
  'इश्क़': 'ishq',
  'इश्क': 'ishq',
  'वाला': 'wala',
  'वाली': 'wali',
  'वाले': 'wale',
  'वैसे': 'waise',
  'वैसा': 'waisa',
  'वक्त': 'waqt',
  'वक़्त': 'waqt',
  'हमको': 'hamko',
  'तुमको': 'tumko',
  'मुझको': 'mujhko',
  'तुझको': 'tujhko',
  'कुछ': 'kuch',
  'ज़्यादा': 'zyada',
  'ज्यादा': 'zyada',
  'ज़िंदगी': 'zindagi',
  'ज़िन्दगी': 'zindagi',
  'जिंदगी': 'zindagi',
  'मोहब्बत': 'mohabbat',
  'मुहब्बत': 'mohabbat',
  'प्यार': 'pyaar',
  'ख़बर': 'khabar',
  'खबर': 'khabar',
  'ख़्वाब': 'khwaab',
  'ख्वाब': 'khwaab',
  'सुर्ख़': 'surkh',
  'सुर्ख': 'surkh',
  'सोज़': 'soz',
  'फ़ैज़': 'faiz',
  'फ़िर': 'phir',
  'फिर': 'phir',
  'क्यों': 'kyun',
  'क्योंकि': 'kyunki',
  'नहीं': 'nahi',
  'नहि': 'nahi',
  'मैं': 'main',
  'में': 'mein',
  'हूँ': 'hoon',
  'हूं': 'hoon',
  'हैं': 'hain',
  'है': 'hai',
  'ये': 'ye',
  'यह': 'yeh',
  'वो': 'wo',
  'वह': 'woh',
  'यही': 'yahi',
  'वही': 'wahi',
  'क्या': 'kya',
  'हुआ': 'hua',
  'हुई': 'hui',
  'हुए': 'hue',
  'होता': 'hota',
  'होती': 'hoti',
  'होते': 'hote',
  'अगर': 'agar',
  'मगर': 'magar',
  'मगरूर': 'magroor',
  'लेकिन': 'lekin',
  'सिर्फ़': 'sirf',
  'सिर्फ': 'sirf',
  'वजह': 'wajah',
  'दिल': 'dil',
  'चाँद': 'chaand',
  'चांद': 'chaand',
  'आँखें': 'aankhein',
  'आंखें': 'aankhein',
  'आँखों': 'aankhon',
  'आंखों': 'aankhon',
  'ख़ुदा': 'khuda',
  'खुदा': 'khuda',
  'ख़ुद': 'khud',
  'खुद': 'khud',
  'ख़ुशी': 'khushi',
  'खुशी': 'khushi',
  'आज': 'aaj',
  'कल': 'kal',
  'अभी': 'abhi',
  'कभी': 'kabhi',
  'सभी': 'sabhi',
  'तभी': 'tabhi',
  'जैसे': 'jaise',
  'कैसे': 'kaise',
  'ऐसे': 'aise',
  'तुम्हें': 'tumhein',
  'हमें': 'hamein',
  'उसे': 'use',
  'उसको': 'usko',
  'तुझे': 'tujhe',
  'मुझे': 'mujhe',
};

function transliterateDevanagariWord(word: string): string {
  const nfc = word.normalize('NFC');
  if (HINGLISH_WORD_OVERRIDES[nfc]) {
    return HINGLISH_WORD_OVERRIDES[nfc];
  }
  if (HINGLISH_WORD_OVERRIDES[word]) {
    return HINGLISH_WORD_OVERRIDES[word];
  }

  // Tokenize into Devanagari phonetic units (consonant + optional nukta + optional halant/matra + nasal)
  interface Unit {
    kind: 'vowel' | 'consonant';
    base: string;
    roman: string;
    hasHalant: boolean;
    matra: string | null;
    nasal: 'n' | 'm' | null;
    visarga: boolean;
  }

  const chars = Array.from(word);
  const units: Unit[] = [];

  for (let i = 0; i < chars.length; ) {
    const ch = chars[i];
    if (DEVA_INDEPENDENT_VOWELS[ch]) {
      let roman = DEVA_INDEPENDENT_VOWELS[ch];
      i += 1;
      let nasal: 'n' | 'm' | null = null;
      let visarga = false;
      if (chars[i] === DEVA_ANUSVARA || chars[i] === DEVA_CHANDRABINDU) {
        nasal = DEVA_LABIALS.has(chars[i + 1]) ? 'm' : 'n';
        i += 1;
      } else if (chars[i] === DEVA_VISARGA) {
        visarga = true;
        i += 1;
      }
      units.push({ kind: 'vowel', base: ch, roman, hasHalant: false, matra: null, nasal, visarga });
      continue;
    }

    if (DEVA_CONSONANTS[ch]) {
      let roman = DEVA_CONSONANTS[ch];
      const base = ch;
      i += 1;
      if (chars[i] === DEVA_NUKTA) {
        roman = DEVA_NUKTA_MAP[base] || roman;
        i += 1;
      }
      let hasHalant = false;
      let matra: string | null = null;
      if (chars[i] === DEVA_HALANT) {
        hasHalant = true;
        i += 1;
      } else if (chars[i] && DEVA_MATRAS[chars[i]]) {
        matra = DEVA_MATRAS[chars[i]];
        i += 1;
      }
      let nasal: 'n' | 'm' | null = null;
      let visarga = false;
      if (chars[i] === DEVA_ANUSVARA || chars[i] === DEVA_CHANDRABINDU) {
        nasal = DEVA_LABIALS.has(chars[i + 1]) ? 'm' : 'n';
        i += 1;
      } else if (chars[i] === DEVA_VISARGA) {
        visarga = true;
        i += 1;
      }
      // Natural 'w' for initial व followed by a/aa/ai (wala, waise, waqt)
      if (base === '\u0935' && units.length === 0 && (matra === 'a' || matra === 'ai' || !matra)) {
        roman = 'w';
      }
      units.push({ kind: 'consonant', base, roman, hasHalant, matra, nasal, visarga });
      continue;
    }

    // Stray combining or unknown Devanagari character
    i += 1;
  }

  if (units.length === 0) return word;

  let out = '';
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const prev = i > 0 ? units[i - 1] : null;
    const next = i + 1 < units.length ? units[i + 1] : null;

    if (u.kind === 'vowel') {
      out += u.roman;
      if (u.nasal) out += u.nasal;
      if (u.visarga) out += 'h';
      continue;
    }

    // Handle क्ष (ksh) and ज्ञ (gy) conjuncts naturally
    if (u.base === '\u0915' && u.hasHalant && next?.base === '\u0937') {
      out += 'ksh';
      if (next.matra) out += next.matra;
      else if (!next.hasHalant && i + 2 < units.length) out += 'a';
      if (next.nasal) out += next.nasal;
      i += 1;
      continue;
    }
    if (u.base === '\u091C' && u.hasHalant && next?.base === '\u091E') {
      out += 'gy';
      if (next.matra) out += next.matra;
      else if (!next.hasHalant && i + 2 < units.length) out += 'a';
      if (next.nasal) out += next.nasal;
      i += 1;
      continue;
    }

    out += u.roman;

    if (u.hasHalant) {
      continue;
    }

    if (u.matra !== null) {
      // Final long-i often reads nicely as 'i' (meri, teri, zindagi) and aa as 'a' (wala, zyada)
      out += u.matra;
    } else {
      // Inherent schwa ('a') deletion rules for natural conversational Hinglish:
      // 1. Drop trailing schwa on multi-unit words unless preceded by a halant conjunct
      const isLast = i === units.length - 1;
      const followedByFullVowelOrSchwaDeletedMedial =
        !isLast &&
        i > 0 &&
        prev &&
        !prev.hasHalant &&
        next &&
        next.kind === 'consonant' &&
        (next.matra !== null || i + 2 < units.length) &&
        !u.nasal &&
        units.length >= 3 &&
        i === units.length - 2 &&
        next.matra !== null;

      if (isLast && units.length > 1 && !(prev && prev.hasHalant)) {
        // Silent final schwa (e.g. दिल -> dil, दर्द -> dard, ख़बर -> khabar)
      } else if (followedByFullVowelOrSchwaDeletedMedial) {
        // Medial schwa syncope (e.g. हमको -> hamko, तुमको -> tumko, करना -> karna)
      } else {
        out += 'a';
      }
    }

    if (u.nasal) out += u.nasal;
    if (u.visarga) out += 'h';
  }

  return out;
}

/**
 * Deterministically converts Devanagari Hindi text into natural, readable Hinglish
 * (Roman Hindi) while leaving existing English words, numbers, and punctuation intact.
 */
export function transliterateDevanagariToHinglish(text: string): string {
  if (!text || !containsDevanagari(text)) return text;

  const converted = text
    .replace(/[\u0900-\u097F]+/g, (segment) => {
      // Map Devanagari digits and danda punctuation cleanly
      if (segment === '\u0964') return '.';
      if (segment === '\u0965') return '.';
      const mappedDigits = segment.replace(/[\u0966-\u096F]/g, (d) =>
        String((d.codePointAt(0) ?? 0x0966) - 0x0966)
      );
      if (!containsDevanagari(mappedDigits)) return mappedDigits;
      return transliterateDevanagariWord(mappedDigits);
    })
    .replace(/\s+([,?!.])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!converted) return text;
  return converted.charAt(0).toUpperCase() + converted.slice(1);
}

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Deduplicates non-empty lyric lines (choruses repeat!) and packs them into bounded
 * newline-delimited batches sized by UTF-8 byte length so non-Latin scripts like
 * Devanagari, Korean, Japanese, and Arabic never exceed translation API byte caps.
 */
export function buildTranslationBatches(
  lines: LyricLine[],
  maxBytes = 420,
  maxUniqueLines = 120
): string[][] {
  const unique: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const trimmed = (line.text || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
    if (unique.length >= maxUniqueLines) break;
  }

  const batches: string[][] = [];
  let current: string[] = [];
  let currentBytes = 0;

  for (const text of unique) {
    const lineBytes = utf8ByteLength(text);
    const addition = current.length === 0 ? lineBytes : lineBytes + 1;
    if (current.length > 0 && currentBytes + addition > maxBytes) {
      batches.push(current);
      current = [text];
      currentBytes = lineBytes;
    } else {
      current.push(text);
      currentBytes += addition;
    }
  }
  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

/**
 * Applies a map of original -> translated lyric lines onto a LyricsPayload while
 * preserving exact synced timestamps, verse grouping, and originalText fallback lines.
 */
export function applyTranslatedLinesToPayload(
  base: LyricsPayload,
  translations: Map<string, string>,
  targetLang: LyricsLanguageCode,
  detectedLanguage?: string | null
): LyricsPayload {
  let anyChanged = false;

  const mapLine = (line: LyricLine): LyricLine => {
    const original = (line.text || '').trim();
    const translated = translations.get(original)?.trim();
    if (translated && translated.toLowerCase() !== original.toLowerCase()) {
      anyChanged = true;
      return {
        timeSec: line.timeSec,
        text: translated,
        originalText: original,
      };
    }
    return {
      timeSec: line.timeSec,
      text: line.text,
      originalText: null,
    };
  };

  const verses: LyricVerse[] = base.verses.map((verse) => {
    const mappedLines = verse.lines.map(mapLine);
    return {
      ...verse,
      lines: mappedLines,
      text: mappedLines.map((l) => l.text).join('\n'),
    };
  });

  const lines: LyricLine[] = base.lines.map(mapLine);

  return {
    ...base,
    verses,
    lines,
    language: targetLang,
    detectedLanguage: detectedLanguage ?? null,
    translated: anyChanged,
  };
}
