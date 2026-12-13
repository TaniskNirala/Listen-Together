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

export const QUICK_REACTION_EMOJIS = ['🔥', '❤️', '😂', '👏', '🎵', '😭'] as const;

export type SpecialReactionId =
  | 'love_you'
  | 'us'
  | 'relatable'
  | 'dikho_seekho_kuch'
  | 'aap'
  | 'tu'
  | 'kya_baat'
  | 'dil_se';

export type SpecialReactionToken =
  | '❤️ I Love You'
  | '🫶 Us'
  | '🎯 Relatable'
  | '👀 Dikho Seekho Kuch'
  | '🙏 Aap'
  | '👉 Tu'
  | '🔥 Kya Baat'
  | '🤍 Dil Se';

export interface SpecialReactionDefinition {
  id: SpecialReactionId;
  token: SpecialReactionToken;
  label: string;
  shortLabel: string;
  emoji: string;
  accentEmoji: string;
  subtitle: string;
}

export const SPECIAL_REACTIONS: readonly SpecialReactionDefinition[] = [
  {
    id: 'love_you',
    token: '❤️ I Love You',
    label: 'I Love You',
    shortLabel: 'ILY',
    emoji: '❤️',
    accentEmoji: '💘',
    subtitle: 'Glowing love',
  },
  {
    id: 'us',
    token: '🫶 Us',
    label: 'Us',
    shortLabel: 'Us',
    emoji: '🫶',
    accentEmoji: '♾️',
    subtitle: 'Just the two of us',
  },
  {
    id: 'relatable',
    token: '🎯 Relatable',
    label: 'Relatable',
    shortLabel: 'Relatable',
    emoji: '🥹',
    accentEmoji: '🎯',
    subtitle: 'Hit right in the feels',
  },
  {
    id: 'dikho_seekho_kuch',
    token: '👀 Dikho Seekho Kuch',
    label: 'Dikho Seekho Kuch',
    shortLabel: 'Seekho',
    emoji: '👀',
    accentEmoji: '💡',
    subtitle: 'Take notes fr',
  },
  {
    id: 'aap',
    token: '🙏 Aap',
    label: 'Aap',
    shortLabel: 'Aap',
    emoji: '🙏',
    accentEmoji: '✨',
    subtitle: 'Full respect & pyaar',
  },
  {
    id: 'tu',
    token: '👉 Tu',
    label: 'Tu',
    shortLabel: 'Tu',
    emoji: '👉',
    accentEmoji: '😏',
    subtitle: 'Apna hi vibe',
  },
  {
    id: 'kya_baat',
    token: '🔥 Kya Baat',
    label: 'Kya Baat',
    shortLabel: 'Kya Baat',
    emoji: '👏',
    accentEmoji: '🔥',
    subtitle: 'Absolute perfection',
  },
  {
    id: 'dil_se',
    token: '🤍 Dil Se',
    label: 'Dil Se',
    shortLabel: 'Dil Se',
    emoji: '🫂',
    accentEmoji: '🤍',
    subtitle: 'From the heart',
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
      '🍦', '🔫', '🔪',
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
};

export type ReactionAnimationVariant = 'laugh' | 'fire' | 'love' | 'sob' | 'party' | 'shock';

const LAUGH_ANIMATED_EMOJIS = new Set(['😂', '🤣', '😜', '🤪', '😝', '🤭', '🙃']);
const FIRE_ANIMATED_EMOJIS = new Set(['🔥', '⚡', '💥', '🚀', '💯', '🧨']);
const LOVE_ANIMATED_EMOJIS = new Set([
  '❤️', '🩷', '💖', '💘', '💝', '❤️‍🔥', '😍', '🥰', '🥹', '🫶', '🫂', '😘',
]);
const SOB_ANIMATED_EMOJIS = new Set(['😭', '🥺', '🥲', '💔', '😫', '🤧']);
const PARTY_ANIMATED_EMOJIS = new Set([
  '👏', '🙌', '🎉', '🥳', '🤩', '🎵', '🎶', '💃', '🕺', '✨', '🫡', '🙏',
]);
const SHOCK_ANIMATED_EMOJIS = new Set(['🤯', '😱', '💀', '👀', '👻', '😈']);

/**
 * Maps popular and personalised reactions to dedicated CSS motion styles
 * (chuckle shake for 😂/🤣, heartbeat for ❤️/💖, flame pulse for 🔥, quiver for 😭, etc.).
 */
export function getReactionAnimationVariant(raw: string): ReactionAnimationVariant | null {
  const canonical = normalizeReactionEmoji(raw) ?? raw.trim();
  const special = getSpecialReaction(canonical);
  if (special) {
    switch (special.id) {
      case 'love_you':
      case 'us':
      case 'dil_se':
        return 'love';
      case 'relatable':
        return 'sob';
      case 'dikho_seekho_kuch':
        return 'shock';
      case 'aap':
      case 'kya_baat':
        return 'party';
      case 'tu':
        return 'laugh';
    }
  }
  if (LAUGH_ANIMATED_EMOJIS.has(canonical)) return 'laugh';
  if (FIRE_ANIMATED_EMOJIS.has(canonical)) return 'fire';
  if (LOVE_ANIMATED_EMOJIS.has(canonical)) return 'love';
  if (SOB_ANIMATED_EMOJIS.has(canonical)) return 'sob';
  if (PARTY_ANIMATED_EMOJIS.has(canonical)) return 'party';
  if (SHOCK_ANIMATED_EMOJIS.has(canonical)) return 'shock';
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
