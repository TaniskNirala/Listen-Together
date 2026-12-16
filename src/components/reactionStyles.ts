import {
  getReactionAnimationVariant,
  type SpecialReactionId,
} from '../shared/validation';

export interface ReactionBurstVisuals {
  heroAnimClass: string;
  ringClass: string;
  leftParticle: string;
  rightParticle: string;
  isTearDrop?: boolean;
  cardClass?: string;
}

export function getReactionAnimationClass(emoji: string): string {
  return getReactionBurstVisuals(emoji).heroAnimClass;
}

export function getReactionBurstVisuals(emoji: string): ReactionBurstVisuals {
  const variant = getReactionAnimationVariant(emoji);
  switch (variant) {
    case 'laugh':
      return {
        heroAnimClass: 'animate-burst-laugh',
        ringClass: 'border-amber-400/70 bg-amber-400/15',
        leftParticle: '✨',
        rightParticle: '😆',
      };
    case 'fire':
      return {
        heroAnimClass: 'animate-burst-fire',
        ringClass: 'border-orange-400/75 bg-orange-500/20',
        leftParticle: '✨',
        rightParticle: '🔥',
      };
    case 'love':
      return {
        heroAnimClass: 'animate-burst-love',
        ringClass: 'border-rose-400/75 bg-rose-500/20',
        leftParticle: '💕',
        rightParticle: '✨',
      };
    case 'sob':
      return {
        heroAnimClass: 'animate-burst-sob',
        ringClass: 'border-sky-400/65 bg-sky-400/15',
        leftParticle: '💧',
        rightParticle: '💧',
        isTearDrop: true,
      };
    case 'party':
      return {
        heroAnimClass: 'animate-burst-party',
        ringClass: 'border-emerald-400/70 bg-emerald-400/15',
        leftParticle: '🎉',
        rightParticle: '✨',
      };
    case 'shock':
      return {
        heroAnimClass: 'animate-burst-shock',
        ringClass: 'border-fuchsia-400/75 bg-fuchsia-500/20',
        leftParticle: '⚡',
        rightParticle: '💥',
      };
    case 'ghost':
      return {
        heroAnimClass: 'animate-burst-ghost',
        ringClass: 'border-violet-300/75 bg-violet-400/20',
        leftParticle: '🌫️',
        rightParticle: '✨',
        cardClass:
          'border-violet-300/45 bg-gradient-to-br from-slate-950/95 via-indigo-950/90 to-cyan-950/90 shadow-[0_10px_28px_rgba(129,140,248,0.45)]',
      };
    case 'icecream':
      return {
        heroAnimClass: 'animate-burst-icecream',
        ringClass: 'border-cyan-300/80 bg-cyan-300/20',
        leftParticle: '❄️',
        rightParticle: '🍓',
        cardClass:
          'border-cyan-200/55 bg-gradient-to-br from-sky-950/95 via-cyan-950/90 to-rose-950/90 shadow-[0_10px_28px_rgba(56,189,248,0.4)]',
      };
    case 'welcome':
      return {
        heroAnimClass: 'animate-burst-welcome',
        ringClass: 'border-amber-300/80 bg-amber-400/20',
        leftParticle: '🎉',
        rightParticle: '✨',
      };
    case 'bye':
      return {
        heroAnimClass: 'animate-burst-bye',
        ringClass: 'border-indigo-300/75 bg-indigo-400/20',
        leftParticle: '🌙',
        rightParticle: '✨',
      };
    default:
      return {
        heroAnimClass: 'animate-burst-pop',
        ringClass: 'border-white/50 bg-white/10',
        leftParticle: '✨',
        rightParticle: '✨',
      };
  }
}

export interface SpecialReactionTheme {
  pickerCardClass: string;
  pickerLabelClass: string;
  recentTileClass: string;
  burstCardClass: string;
  burstMobileCardClass: string;
  burstBadgeClass: string;
}

const SPECIAL_REACTION_THEMES: Record<SpecialReactionId, SpecialReactionTheme> = {
  love_you: {
    pickerCardClass:
      'border-rose-400/40 bg-gradient-to-br from-rose-500/15 via-pink-500/15 to-red-500/15 hover:border-rose-400/70 hover:from-rose-500/25 hover:to-red-500/25 dark:border-rose-400/35',
    pickerLabelClass: 'text-rose-700 dark:text-rose-200',
    recentTileClass: 'border-rose-400/35 bg-rose-500/10 text-rose-600 dark:text-rose-300',
    burstCardClass:
      'border-rose-200/70 bg-gradient-to-br from-rose-600/95 via-pink-600/95 to-red-600/95 shadow-[0_12px_32px_rgba(244,63,94,0.45)]',
    burstMobileCardClass:
      'border-rose-200/70 bg-gradient-to-br from-rose-600/95 via-pink-600/95 to-red-600/95 shadow-[0_10px_28px_rgba(244,63,94,0.45)]',
    burstBadgeClass: 'text-rose-600',
  },
  us: {
    pickerCardClass:
      'border-fuchsia-400/40 bg-gradient-to-br from-fuchsia-500/15 via-rose-500/15 to-amber-500/15 hover:border-amber-400/70 hover:from-fuchsia-500/25 hover:to-amber-500/25 dark:border-amber-400/35',
    pickerLabelClass: 'text-fuchsia-700 dark:text-amber-200',
    recentTileClass: 'border-amber-400/35 bg-fuchsia-500/10 text-fuchsia-700 dark:text-amber-200',
    burstCardClass:
      'border-amber-200/70 bg-gradient-to-br from-fuchsia-600/95 via-rose-500/95 to-amber-500/95 shadow-[0_12px_32px_rgba(217,70,239,0.4)]',
    burstMobileCardClass:
      'border-amber-200/70 bg-gradient-to-br from-fuchsia-600/95 via-rose-500/95 to-amber-500/95 shadow-[0_10px_28px_rgba(217,70,239,0.4)]',
    burstBadgeClass: 'text-fuchsia-600',
  },
  relatable: {
    pickerCardClass:
      'border-indigo-400/40 bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-cyan-500/15 hover:border-cyan-400/70 hover:from-indigo-500/25 hover:to-cyan-500/25 dark:border-cyan-400/35',
    pickerLabelClass: 'text-indigo-700 dark:text-cyan-200',
    recentTileClass: 'border-cyan-400/35 bg-indigo-500/10 text-indigo-700 dark:text-cyan-200',
    burstCardClass:
      'border-cyan-200/70 bg-gradient-to-br from-indigo-600/95 via-violet-600/95 to-cyan-500/95 shadow-[0_12px_32px_rgba(99,102,241,0.45)]',
    burstMobileCardClass:
      'border-cyan-200/70 bg-gradient-to-br from-indigo-600/95 via-violet-600/95 to-cyan-500/95 shadow-[0_10px_28px_rgba(99,102,241,0.45)]',
    burstBadgeClass: 'text-indigo-600',
  },
  dikho_seekho_kuch: {
    pickerCardClass:
      'border-amber-400/40 bg-gradient-to-br from-amber-500/15 via-orange-500/15 to-yellow-500/15 hover:border-orange-400/70 hover:from-amber-500/25 hover:to-orange-500/25 dark:border-amber-400/35',
    pickerLabelClass: 'text-amber-700 dark:text-amber-200',
    recentTileClass: 'border-amber-400/35 bg-amber-500/10 text-amber-700 dark:text-amber-200',
    burstCardClass:
      'border-amber-200/70 bg-gradient-to-br from-amber-500/95 via-orange-600/95 to-red-500/95 shadow-[0_12px_32px_rgba(245,158,11,0.45)]',
    burstMobileCardClass:
      'border-amber-200/70 bg-gradient-to-br from-amber-500/95 via-orange-600/95 to-red-500/95 shadow-[0_10px_28px_rgba(245,158,11,0.45)]',
    burstBadgeClass: 'text-amber-600',
  },
  aap: {
    pickerCardClass:
      'border-emerald-400/40 bg-gradient-to-br from-emerald-500/15 via-teal-500/15 to-cyan-500/15 hover:border-emerald-400/70 hover:from-emerald-500/25 hover:to-teal-500/25 dark:border-emerald-400/35',
    pickerLabelClass: 'text-emerald-700 dark:text-emerald-200',
    recentTileClass: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200',
    burstCardClass:
      'border-emerald-200/70 bg-gradient-to-br from-emerald-600/95 via-teal-600/95 to-cyan-600/95 shadow-[0_12px_32px_rgba(16,185,129,0.42)]',
    burstMobileCardClass:
      'border-emerald-200/70 bg-gradient-to-br from-emerald-600/95 via-teal-600/95 to-cyan-600/95 shadow-[0_10px_28px_rgba(16,185,129,0.42)]',
    burstBadgeClass: 'text-emerald-600',
  },
  tu: {
    pickerCardClass:
      'border-sky-400/40 bg-gradient-to-br from-sky-500/15 via-blue-500/15 to-indigo-500/15 hover:border-sky-400/70 hover:from-sky-500/25 hover:to-indigo-500/25 dark:border-sky-400/35',
    pickerLabelClass: 'text-sky-700 dark:text-sky-200',
    recentTileClass: 'border-sky-400/35 bg-sky-500/10 text-sky-700 dark:text-sky-200',
    burstCardClass:
      'border-sky-200/70 bg-gradient-to-br from-sky-600/95 via-blue-600/95 to-indigo-600/95 shadow-[0_12px_32px_rgba(14,165,233,0.45)]',
    burstMobileCardClass:
      'border-sky-200/70 bg-gradient-to-br from-sky-600/95 via-blue-600/95 to-indigo-600/95 shadow-[0_10px_28px_rgba(14,165,233,0.45)]',
    burstBadgeClass: 'text-sky-600',
  },
  kya_baat: {
    pickerCardClass:
      'border-orange-400/40 bg-gradient-to-br from-orange-500/15 via-rose-500/15 to-pink-500/15 hover:border-orange-400/70 hover:from-orange-500/25 hover:to-pink-500/25 dark:border-orange-400/35',
    pickerLabelClass: 'text-orange-700 dark:text-orange-200',
    recentTileClass: 'border-orange-400/35 bg-orange-500/10 text-orange-700 dark:text-orange-200',
    burstCardClass:
      'border-orange-200/70 bg-gradient-to-br from-orange-600/95 via-rose-600/95 to-pink-600/95 shadow-[0_12px_32px_rgba(249,115,22,0.45)]',
    burstMobileCardClass:
      'border-orange-200/70 bg-gradient-to-br from-orange-600/95 via-rose-600/95 to-pink-600/95 shadow-[0_10px_28px_rgba(249,115,22,0.45)]',
    burstBadgeClass: 'text-orange-600',
  },
  dil_se: {
    pickerCardClass:
      'border-purple-400/40 bg-gradient-to-br from-purple-500/15 via-fuchsia-500/15 to-rose-500/15 hover:border-purple-400/70 hover:from-purple-500/25 hover:to-rose-500/25 dark:border-purple-400/35',
    pickerLabelClass: 'text-purple-700 dark:text-purple-200',
    recentTileClass: 'border-purple-400/35 bg-purple-500/10 text-purple-700 dark:text-purple-200',
    burstCardClass:
      'border-purple-200/70 bg-gradient-to-br from-purple-600/95 via-fuchsia-600/95 to-rose-600/95 shadow-[0_12px_32px_rgba(168,85,247,0.45)]',
    burstMobileCardClass:
      'border-purple-200/70 bg-gradient-to-br from-purple-600/95 via-fuchsia-600/95 to-rose-600/95 shadow-[0_10px_28px_rgba(168,85,247,0.45)]',
    burstBadgeClass: 'text-purple-600',
  },
  welcome: {
    pickerCardClass:
      'border-amber-400/40 bg-gradient-to-br from-amber-500/15 via-orange-500/15 to-emerald-500/15 hover:border-amber-400/70 hover:from-amber-500/25 hover:to-emerald-500/25 dark:border-amber-400/35',
    pickerLabelClass: 'text-amber-700 dark:text-amber-200',
    recentTileClass: 'border-amber-400/35 bg-amber-500/10 text-amber-700 dark:text-amber-200',
    burstCardClass:
      'border-amber-200/75 bg-gradient-to-br from-amber-500/95 via-orange-500/95 to-emerald-600/95 shadow-[0_12px_32px_rgba(245,158,11,0.45)]',
    burstMobileCardClass:
      'border-amber-200/75 bg-gradient-to-br from-amber-500/95 via-orange-500/95 to-emerald-600/95 shadow-[0_10px_28px_rgba(245,158,11,0.45)]',
    burstBadgeClass: 'text-amber-600',
  },
  bye: {
    pickerCardClass:
      'border-indigo-400/40 bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-slate-500/15 hover:border-indigo-400/70 hover:from-indigo-500/25 hover:to-slate-500/25 dark:border-indigo-400/35',
    pickerLabelClass: 'text-indigo-700 dark:text-indigo-200',
    recentTileClass: 'border-indigo-400/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-200',
    burstCardClass:
      'border-indigo-200/70 bg-gradient-to-br from-indigo-600/95 via-violet-600/95 to-slate-700/95 shadow-[0_12px_32px_rgba(99,102,241,0.45)]',
    burstMobileCardClass:
      'border-indigo-200/70 bg-gradient-to-br from-indigo-600/95 via-violet-600/95 to-slate-700/95 shadow-[0_10px_28px_rgba(99,102,241,0.45)]',
    burstBadgeClass: 'text-indigo-600',
  },
  ek_number: {
    pickerCardClass:
      'border-yellow-400/40 bg-gradient-to-br from-yellow-500/15 via-amber-500/15 to-lime-500/15 hover:border-yellow-400/70 hover:from-yellow-500/25 hover:to-lime-500/25 dark:border-yellow-400/35',
    pickerLabelClass: 'text-amber-700 dark:text-yellow-200',
    recentTileClass: 'border-yellow-400/35 bg-amber-500/10 text-amber-700 dark:text-yellow-200',
    burstCardClass:
      'border-yellow-200/75 bg-gradient-to-br from-amber-500/95 via-yellow-500/95 to-orange-500/95 shadow-[0_12px_32px_rgba(234,179,8,0.45)]',
    burstMobileCardClass:
      'border-yellow-200/75 bg-gradient-to-br from-amber-500/95 via-yellow-500/95 to-orange-500/95 shadow-[0_10px_28px_rgba(234,179,8,0.45)]',
    burstBadgeClass: 'text-amber-600',
  },
  vibe_hai: {
    pickerCardClass:
      'border-cyan-400/40 bg-gradient-to-br from-cyan-500/15 via-teal-500/15 to-violet-500/15 hover:border-cyan-400/70 hover:from-cyan-500/25 hover:to-violet-500/25 dark:border-cyan-400/35',
    pickerLabelClass: 'text-cyan-700 dark:text-cyan-200',
    recentTileClass: 'border-cyan-400/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-200',
    burstCardClass:
      'border-cyan-200/75 bg-gradient-to-br from-cyan-600/95 via-teal-600/95 to-violet-600/95 shadow-[0_12px_32px_rgba(6,182,212,0.45)]',
    burstMobileCardClass:
      'border-cyan-200/75 bg-gradient-to-br from-cyan-600/95 via-teal-600/95 to-violet-600/95 shadow-[0_10px_28px_rgba(6,182,212,0.45)]',
    burstBadgeClass: 'text-cyan-600',
  },
  miss_you: {
    pickerCardClass:
      'border-pink-400/40 bg-gradient-to-br from-pink-500/15 via-rose-500/15 to-purple-500/15 hover:border-pink-400/70 hover:from-pink-500/25 hover:to-purple-500/25 dark:border-pink-400/35',
    pickerLabelClass: 'text-pink-700 dark:text-pink-200',
    recentTileClass: 'border-pink-400/35 bg-pink-500/10 text-pink-700 dark:text-pink-200',
    burstCardClass:
      'border-pink-200/75 bg-gradient-to-br from-pink-600/95 via-rose-600/95 to-purple-600/95 shadow-[0_12px_32px_rgba(236,72,153,0.45)]',
    burstMobileCardClass:
      'border-pink-200/75 bg-gradient-to-br from-pink-600/95 via-rose-600/95 to-purple-600/95 shadow-[0_10px_28px_rgba(236,72,153,0.45)]',
    burstBadgeClass: 'text-pink-600',
  },
  banger: {
    pickerCardClass:
      'border-red-400/40 bg-gradient-to-br from-red-500/15 via-orange-500/15 to-amber-500/15 hover:border-red-400/70 hover:from-red-500/25 hover:to-amber-500/25 dark:border-red-400/35',
    pickerLabelClass: 'text-red-700 dark:text-red-200',
    recentTileClass: 'border-red-400/35 bg-red-500/10 text-red-700 dark:text-red-200',
    burstCardClass:
      'border-red-200/75 bg-gradient-to-br from-red-600/95 via-orange-600/95 to-amber-600/95 shadow-[0_12px_32px_rgba(239,68,68,0.48)]',
    burstMobileCardClass:
      'border-red-200/75 bg-gradient-to-br from-red-600/95 via-orange-600/95 to-amber-600/95 shadow-[0_10px_28px_rgba(239,68,68,0.48)]',
    burstBadgeClass: 'text-red-600',
  },
  iconic: {
    pickerCardClass:
      'border-violet-400/40 bg-gradient-to-br from-violet-500/15 via-purple-500/15 to-amber-500/15 hover:border-violet-400/70 hover:from-violet-500/25 hover:to-amber-500/25 dark:border-violet-400/35',
    pickerLabelClass: 'text-violet-700 dark:text-violet-200',
    recentTileClass: 'border-violet-400/35 bg-violet-500/10 text-violet-700 dark:text-violet-200',
    burstCardClass:
      'border-violet-200/75 bg-gradient-to-br from-violet-600/95 via-purple-600/95 to-amber-500/95 shadow-[0_12px_32px_rgba(139,92,246,0.45)]',
    burstMobileCardClass:
      'border-violet-200/75 bg-gradient-to-br from-violet-600/95 via-purple-600/95 to-amber-500/95 shadow-[0_10px_28px_rgba(139,92,246,0.45)]',
    burstBadgeClass: 'text-violet-600',
  },
  cheers: {
    pickerCardClass:
      'border-teal-400/40 bg-gradient-to-br from-teal-500/15 via-emerald-500/15 to-amber-500/15 hover:border-teal-400/70 hover:from-teal-500/25 hover:to-amber-500/25 dark:border-teal-400/35',
    pickerLabelClass: 'text-teal-700 dark:text-teal-200',
    recentTileClass: 'border-teal-400/35 bg-teal-500/10 text-teal-700 dark:text-teal-200',
    burstCardClass:
      'border-teal-200/75 bg-gradient-to-br from-teal-600/95 via-emerald-600/95 to-amber-500/95 shadow-[0_12px_32px_rgba(20,184,166,0.45)]',
    burstMobileCardClass:
      'border-teal-200/75 bg-gradient-to-br from-teal-600/95 via-emerald-600/95 to-amber-500/95 shadow-[0_10px_28px_rgba(20,184,166,0.45)]',
    burstBadgeClass: 'text-teal-600',
  },
};

export function getSpecialReactionTheme(id: SpecialReactionId): SpecialReactionTheme {
  return SPECIAL_REACTION_THEMES[id];
}
