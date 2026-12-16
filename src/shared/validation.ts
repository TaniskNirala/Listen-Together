export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 32;
export const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

export type UsernameValidationResult =
  | { ok: true; username: string; usernameLower: string }
  | { ok: false; error: string };

export function validateUsername(raw: string): UsernameValidationResult {
  const trimmed = raw.trim();
  if (trimmed.length < USERNAME_MIN_LENGTH) {
    return {
      ok: false,
      error: `Username must be at least ${USERNAME_MIN_LENGTH} characters.`,
    };
  }
  if (trimmed.length > USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Username must be ${USERNAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (!USERNAME_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: 'Username may only contain letters, numbers, dots, underscores, or hyphens.',
    };
  }
  return {
    ok: true,
    username: trimmed,
    usernameLower: trimmed.toLowerCase(),
  };
}

export const ROOM_NAME_MIN_LENGTH = 2;
export const ROOM_NAME_MAX_LENGTH = 60;

export type RoomNameValidationResult =
  | { ok: true; name: string }
  | { ok: false; error: string };

export function validateRoomName(raw: string): RoomNameValidationResult {
  const normalized = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length < ROOM_NAME_MIN_LENGTH) {
    return {
      ok: false,
      error: `Room name must be at least ${ROOM_NAME_MIN_LENGTH} characters.`,
    };
  }
  if (normalized.length > ROOM_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Room name must be ${ROOM_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name: normalized };
}

export const QUICK_REACTION_EMOJIS = ['🔥', '❤️', '😂', '👏', '🎵', '😭'] as const;

export type SpecialReactionId =
  | 'love_you'
  | 'us'
  | 'relatable'
  | 'dikho_seekho_kuch'
  | 'aap'
  | 'tu'
  | 'kya_baat'
  | 'dil_se'
  | 'welcome'
  | 'bye'
  | 'ek_number'
  | 'vibe_hai'
  | 'miss_you'
  | 'banger'
  | 'iconic'
  | 'cheers';

export type SpecialReactionToken =
  | '❤️ I Love You'
  | '🫶 Us'
  | '🎯 Relatable'
  | '👀 Dikho Seekho Kuch'
  | '🙏 Aap'
  | '👉 Tu'
  | '🔥 Kya Baat'
  | '🤍 Dil Se'
  | '👋 Welcome'
  | '✌️ Bye'
  | '💯 Ek Number'
  | '🎧 Vibe Hai'
  | '🥹 Miss You'
  | '💥 Banger'
  | '👑 Iconic'
  | '🥂 Cheers';

export interface SpecialReactionDefinition {
  id: SpecialReactionId;
  token: SpecialReactionToken;
  label: string;
  shortLabel: string;
  emoji: string;
  accentEmoji: string;
}

export const SPECIAL_REACTIONS: readonly SpecialReactionDefinition[] = [
  {
    id: 'love_you',
    token: '❤️ I Love You',
    label: 'I Love You',
    shortLabel: 'ILY',
    emoji: '❤️',
    accentEmoji: '💘',
  },
  {
    id: 'us',
    token: '🫶 Us',
    label: 'Us',
    shortLabel: 'Us',
    emoji: '🫶',
    accentEmoji: '♾️',
  },
  {
    id: 'relatable',
    token: '🎯 Relatable',
    label: 'Relatable',
    shortLabel: 'Relatable',
    emoji: '🥹',
    accentEmoji: '🎯',
  },
  {
    id: 'dikho_seekho_kuch',
    token: '👀 Dikho Seekho Kuch',
    label: 'Dikho Seekho Kuch',
    shortLabel: 'Seekho',
    emoji: '👀',
    accentEmoji: '💡',
  },
  {
    id: 'aap',
    token: '🙏 Aap',
    label: 'Aap',
    shortLabel: 'Aap',
    emoji: '🙏',
    accentEmoji: '✨',
  },
  {
    id: 'tu',
    token: '👉 Tu',
    label: 'Tu',
    shortLabel: 'Tu',
    emoji: '👉',
    accentEmoji: '😏',
  },
  {
    id: 'kya_baat',
    token: '🔥 Kya Baat',
    label: 'Kya Baat',
    shortLabel: 'Kya Baat',
    emoji: '👏',
    accentEmoji: '🔥',
  },
  {
    id: 'dil_se',
    token: '🤍 Dil Se',
    label: 'Dil Se',
    shortLabel: 'Dil Se',
    emoji: '🫂',
    accentEmoji: '🤍',
  },
  {
    id: 'welcome',
    token: '👋 Welcome',
    label: 'Welcome',
    shortLabel: 'Welcome',
    emoji: '👋',
    accentEmoji: '🎉',
  },
  {
    id: 'bye',
    token: '✌️ Bye',
    label: 'Bye',
    shortLabel: 'Bye',
    emoji: '✌️',
    accentEmoji: '🌙',
  },
  {
    id: 'ek_number',
    token: '💯 Ek Number',
    label: 'Ek Number',
    shortLabel: '1 No.',
    emoji: '💯',
    accentEmoji: '🤌',
  },
  {
    id: 'vibe_hai',
    token: '🎧 Vibe Hai',
    label: 'Vibe Hai',
    shortLabel: 'Vibe',
    emoji: '🎧',
    accentEmoji: '✨',
  },
  {
    id: 'miss_you',
    token: '🥹 Miss You',
    label: 'Miss You',
    shortLabel: 'Miss U',
    emoji: '🥹',
    accentEmoji: '🩷',
  },
  {
    id: 'banger',
    token: '💥 Banger',
    label: 'Banger',
    shortLabel: 'Banger',
    emoji: '💥',
    accentEmoji: '🔥',
  },
  {
    id: 'iconic',
    token: '👑 Iconic',
    label: 'Iconic',
    shortLabel: 'Iconic',
    emoji: '👑',
    accentEmoji: '💎',
  },
  {
    id: 'cheers',
    token: '🥂 Cheers',
    label: 'Cheers',
    shortLabel: 'Cheers',
    emoji: '🥂',
    accentEmoji: '🎉',
  },
] as const;

export const REACTION_GROUPS = [
  {
    id: 'hype',
    label: 'Hype',
    emojis: [
      '🔥', '🎉', '🚀', '⚡', '💯', '🙌',
      '🤩', '🥳', '💥', '👑', '🫡', '🤌',
      '🏆', '🥇', '🧨', '🪄', '📢', '😤',
      '💪',
    ],
  },
  {
    id: 'vibe',
    label: 'Vibe',
    emojis: [
      '🎵', '🎶', '🎧', '💃', '🕺', '✨',
      '🌙', '👏', '🎸', '🥁', '🪩', '🎹',
      '🎤', '🎷', '🌊', '🌌', '🕯️', '🌈',
    ],
  },
  {
    id: 'laugh',
    label: 'Laugh & Shock',
    emojis: [
      '😂', '🤣', '😭', '💀', '🤯', '😱',
      '😮', '😳', '🫣', '👀', '🤭', '🤨',
      '😜', '🤪', '😝', '🙃', '🤠', '😵‍💫',
      '🥲', '🤧', '🤐', '😫',
    ],
  },
  {
    id: 'feels',
    label: 'Love & Feels',
    emojis: [
      '❤️', '🩷', '🧡', '💜', '💙', '🩵',
      '🤍', '❤️‍🔥', '💖', '💘', '💝', '😍',
      '🥹', '🥰', '😘', '🥺', '💔', '🫂',
      '😉',
    ],
  },
  {
    id: 'cute',
    label: 'Mood & Cute',
    emojis: [
      '😊', '😌', '🤗', '🫶', '🤝', '🌸',
      '🌹', '🦋', '🐣', '🧸', '🍓', '☁️',
      '🫧', '🫠', '😴', '🤔', '🙄', '😈',
      '😋', '👻',
    ],
  },
  {
    id: 'cinema',
    label: 'Cinema & Chill',
    emojis: [
      '🍿', '🎬', '📽️', '🎟️', '😎', '🥶',
      '🥵', '🤡', '👍', '👎', '✌️', '🤞',
      '🤙', '🥂', '☕', '🍕', '🌟', '💎',
      '🍦', '🍨', '🔫', '🔪',
    ],
  },
] as const;

export const REACTION_EMOJIS = [
  ...REACTION_GROUPS.flatMap((group) => [...group.emojis]),
  ...SPECIAL_REACTIONS.map((special) => special.token),
] as const;

export type ReactionEmoji =
  | (typeof REACTION_GROUPS)[number]['emojis'][number]
  | SpecialReactionDefinition['token'];

const ALLOWED_REACTION_SET = new Set<string>(REACTION_EMOJIS);

const SPECIAL_REACTION_BY_TOKEN = new Map<string, SpecialReactionDefinition>(
  SPECIAL_REACTIONS.map((special) => [special.token, special])
);

const REACTION_ALIAS_MAP: Record<string, ReactionEmoji> = {
  '❤': '❤️',
  '❤️': '❤️',
  '❤‍🔥': '❤️‍🔥',
  '❤️‍🔥': '❤️‍🔥',
  '⚡️': '⚡',
  '✨️': '✨',
  '✌': '✌️',
  '✌️': '✌️',
  '☕️': '☕',
  '☠️': '💀',
  '☁': '☁️',
  '📽': '📽️',
  '🎟': '🎟️',
  '🕯': '🕯️',
  'i love you': '❤️ I Love You',
  'ily': '❤️ I Love You',
  '❤ i love you': '❤️ I Love You',
  '❤️ i love you': '❤️ I Love You',
  'us': '🫶 Us',
  '🫶 us': '🫶 Us',
  'relatable': '🎯 Relatable',
  '🎯 relatable': '🎯 Relatable',
  'dikho seekho kuch': '👀 Dikho Seekho Kuch',
  'dekho seekho kuch': '👀 Dikho Seekho Kuch',
  'dikho seekho': '👀 Dikho Seekho Kuch',
  '👀 dikho seekho kuch': '👀 Dikho Seekho Kuch',
  'aap': '🙏 Aap',
  '🙏 aap': '🙏 Aap',
  'tu': '👉 Tu',
  '👉 tu': '👉 Tu',
  'kya baat': '🔥 Kya Baat',
  '🔥 kya baat': '🔥 Kya Baat',
  'dil se': '🤍 Dil Se',
  '🤍 dil se': '🤍 Dil Se',
  'welcome': '👋 Welcome',
  '👋 welcome': '👋 Welcome',
  'bye': '✌️ Bye',
  'bye bye': '✌️ Bye',
  'goodbye': '✌️ Bye',
  '✌️ bye': '✌️ Bye',
  '👋 bye': '✌️ Bye',
  'ek number': '💯 Ek Number',
  '1 number': '💯 Ek Number',
  '💯 ek number': '💯 Ek Number',
  'vibe hai': '🎧 Vibe Hai',
  '🎧 vibe hai': '🎧 Vibe Hai',
  'miss you': '🥹 Miss You',
  'miss u': '🥹 Miss You',
  '🥹 miss you': '🥹 Miss You',
  'banger': '💥 Banger',
  '💥 banger': '💥 Banger',
  '🔥 banger': '💥 Banger',
  'iconic': '👑 Iconic',
  '👑 iconic': '👑 Iconic',
  'cheers': '🥂 Cheers',
  '🥂 cheers': '🥂 Cheers',
};

export type ReactionAnimationVariant =
  | 'laugh'
  | 'fire'
  | 'love'
  | 'sob'
  | 'party'
  | 'shock'
  | 'ghost'
  | 'icecream'
  | 'welcome'
  | 'bye';

const LAUGH_ANIMATED_EMOJIS = new Set(['😂', '🤣', '😜', '🤪', '😝', '🤭', '🙃']);
const FIRE_ANIMATED_EMOJIS = new Set(['🔥', '⚡', '💥', '🚀', '💯', '🧨']);
const LOVE_ANIMATED_EMOJIS = new Set([
  '❤️', '🩷', '💖', '💘', '💝', '❤️‍🔥', '😍', '🥰', '🥹', '🫶', '🫂', '😘',
]);
const SOB_ANIMATED_EMOJIS = new Set(['😭', '🥺', '🥲', '💔', '😫', '🤧']);
const PARTY_ANIMATED_EMOJIS = new Set([
  '👏', '🙌', '🎉', '🥳', '🤩', '🎵', '🎶', '💃', '🕺', '✨', '🫡', '🙏',
]);
const SHOCK_ANIMATED_EMOJIS = new Set(['🤯', '😱', '💀', '👀', '😈']);
const GHOST_ANIMATED_EMOJIS = new Set(['👻']);
const ICECREAM_ANIMATED_EMOJIS = new Set(['🍦', '🍨']);

/**
 * Maps popular and personalised reactions to dedicated CSS motion styles
 * (chuckle shake for 😂/🤣, heartbeat for ❤️/💖, spectral float for 👻, frosty bounce for 🍦, etc.).
 */
export function getReactionAnimationVariant(raw: string): ReactionAnimationVariant | null {
  const canonical = normalizeReactionEmoji(raw) ?? raw.trim();
  const special = getSpecialReaction(canonical);
  if (special) {
    switch (special.id) {
      case 'love_you':
      case 'us':
      case 'dil_se':
      case 'miss_you':
        return 'love';
      case 'relatable':
        return 'sob';
      case 'dikho_seekho_kuch':
      case 'banger':
        return 'shock';
      case 'aap':
      case 'kya_baat':
      case 'vibe_hai':
      case 'iconic':
      case 'cheers':
        return 'party';
      case 'ek_number':
        return 'fire';
      case 'tu':
        return 'laugh';
      case 'welcome':
        return 'welcome';
      case 'bye':
        return 'bye';
    }
  }
  if (LAUGH_ANIMATED_EMOJIS.has(canonical)) return 'laugh';
  if (FIRE_ANIMATED_EMOJIS.has(canonical)) return 'fire';
  if (LOVE_ANIMATED_EMOJIS.has(canonical)) return 'love';
  if (SOB_ANIMATED_EMOJIS.has(canonical)) return 'sob';
  if (PARTY_ANIMATED_EMOJIS.has(canonical)) return 'party';
  if (SHOCK_ANIMATED_EMOJIS.has(canonical)) return 'shock';
  if (GHOST_ANIMATED_EMOJIS.has(canonical)) return 'ghost';
  if (ICECREAM_ANIMATED_EMOJIS.has(canonical)) return 'icecream';
  return null;
}

export function getSpecialReaction(raw: string): SpecialReactionDefinition | null {
  return SPECIAL_REACTION_BY_TOKEN.get(raw) ?? null;
}

/**
 * Normalizes variation selectors (e.g., plain ❤ -> ❤️) and validates against the allowed reaction set.
 */
export function normalizeReactionEmoji(raw: string): ReactionEmoji | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const canonical =
    REACTION_ALIAS_MAP[trimmed] || REACTION_ALIAS_MAP[trimmed.toLowerCase()] || trimmed;
  return ALLOWED_REACTION_SET.has(canonical) ? (canonical as ReactionEmoji) : null;
}

/**
 * Collapses whitespace and truncates a replied-to chat message for compact quote previews.
 */
export function buildReplySnippet(body: string, maxLength = 120): string {
  const normalized = body.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export const EXTRA_BURST_EMOJIS = [
  '💘',
  '♾️',
  '🎯',
  '💡',
  '🙏',
  '👉',
  '😏',
  '😆',
  '💕',
  '💧',
  '👋',
  '🌫️',
  '❄️',
  '🧊',
] as const;

const BUNDLED_EMOJI_SET = new Set<string>([
  ...REACTION_GROUPS.flatMap((group) => [...group.emojis]),
  ...SPECIAL_REACTIONS.flatMap((special) => [special.emoji, special.accentEmoji]),
  ...EXTRA_BURST_EMOJIS,
]);

/**
 * Converts an emoji sequence into its Twemoji SVG filename (retaining FE0F only inside ZWJ sequences).
 */
export function emojiToTwemojiFilename(emoji: string): string {
  const hasZwj = emoji.includes('\u200d');
  const codepoints: string[] = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (!hasZwj && cp === 0xfe0f) continue;
    codepoints.push(cp.toString(16));
  }
  return `${codepoints.join('-')}.svg`;
}

/**
 * Returns the local static SVG path under /emojis/ for bundled Twemoji assets, or null if not bundled.
 */
export function getBundledEmojiAssetPath(emoji: string): string | null {
  const trimmed = emoji.trim();
  if (!trimmed) return null;
  const canonical =
    REACTION_ALIAS_MAP[trimmed] || REACTION_ALIAS_MAP[trimmed.toLowerCase()] || trimmed;
  const target = BUNDLED_EMOJI_SET.has(canonical)
    ? canonical
    : BUNDLED_EMOJI_SET.has(trimmed)
    ? trimmed
    : null;
  if (!target) return null;
  return `/emojis/${emojiToTwemojiFilename(target)}`;
}

const BUNDLED_EMOJI_PATTERN_SOURCE = Array.from(BUNDLED_EMOJI_SET)
  .sort((a, b) => b.length - a.length)
  .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

export interface EmojiTextSegment {
  type: 'text' | 'emoji';
  value: string;
}

/**
 * Splits a chat string into text and bundled-emoji segments for reliable cross-OS vector emoji rendering.
 */
export function splitTextWithBundledEmojis(text: string): EmojiTextSegment[] {
  if (!text || !BUNDLED_EMOJI_PATTERN_SOURCE) {
    return [{ type: 'text', value: text }];
  }
  const regex = new RegExp(`(${BUNDLED_EMOJI_PATTERN_SOURCE})`, 'g');
  const parts = text.split(regex);
  const segments: EmojiTextSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (BUNDLED_EMOJI_SET.has(part)) {
      segments.push({ type: 'emoji', value: part });
    } else {
      segments.push({ type: 'text', value: part });
    }
  }
  return segments.length > 0 ? segments : [{ type: 'text', value: text }];
}
