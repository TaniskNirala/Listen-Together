import { useState } from 'react';
import { getBundledEmojiAssetPath, splitTextWithBundledEmojis } from '../shared/validation';

interface EmojiGlyphProps {
  emoji: string;
  className?: string;
  decorative?: boolean;
}

/**
 * Renders an emoji using bundled local Twemoji SVGs (zero OS-missing tofu boxes and zero
 * webfont blank-glyph issues on Windows), with an automatic native-character fallback.
 */
export function EmojiGlyph({
  emoji,
  className = 'h-5 w-5',
  decorative = false,
}: EmojiGlyphProps) {
  const [failed, setFailed] = useState(false);
  const src = getBundledEmojiAssetPath(emoji);

  if (!src || failed) {
    return (
      <span className={`font-emoji inline-flex items-center justify-center leading-none ${className}`}>
        {emoji}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={decorative ? '' : emoji}
      aria-hidden={decorative || undefined}
      draggable={false}
      onError={() => setFailed(true)}
      className={`inline-block shrink-0 select-none object-contain ${className}`}
    />
  );
}

/**
 * Renders message text while upgrading any bundled emojis (including Emoji 15.0 glyphs like 🩷/🩵)
 * to crisp local vector SVGs so they never appear as empty boxes on older devices.
 */
export function EmojiText({ text }: { text: string }) {
  const segments = splitTextWithBundledEmojis(text);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.type === 'emoji' ? (
          <EmojiGlyph
            key={`${idx}-${seg.value}`}
            emoji={seg.value}
            className="mx-[0.04em] inline-block h-[1.15em] w-[1.15em] align-[-0.2em]"
          />
        ) : (
          <span key={idx}>{seg.value}</span>
        )
      )}
    </>
  );
}
