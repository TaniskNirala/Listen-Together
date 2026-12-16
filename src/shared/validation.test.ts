import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReplySnippet,
  emojiToTwemojiFilename,
  EXTRA_BURST_EMOJIS,
  getBundledEmojiAssetPath,
  getReactionAnimationVariant,
  getSpecialReaction,
  normalizeReactionEmoji,
  REACTION_EMOJIS,
  REACTION_GROUPS,
  SPECIAL_REACTIONS,
  splitTextWithBundledEmojis,
  validateRoomName,
  validateUsername,
} from './validation';

test('validateUsername accepts valid usernames and normalizes casing/whitespace', () => {
  const res = validateUsername('  Maya_01.dj-x  ');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.username, 'Maya_01.dj-x');
    assert.equal(res.usernameLower, 'maya_01.dj-x');
  }
});

test('validateUsername rejects short, overly long, or invalid-character usernames', () => {
  assert.equal(validateUsername('a').ok, false);
  assert.equal(validateUsername('   ').ok, false);
  assert.equal(validateUsername('a'.repeat(33)).ok, false);
  assert.equal(validateUsername('bad name').ok, false);
  assert.equal(validateUsername('user@name').ok, false);
  assert.equal(validateUsername('<script>').ok, false);
});

test('validateRoomName validates, trims, collapses whitespace, and enforces bounds', () => {
  const valid = validateRoomName('  Midnight\n   Vinyl  ');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.name, 'Midnight Vinyl');
  }

  assert.equal(validateRoomName(' ').ok, false);
  assert.equal(validateRoomName('A').ok, false);
  assert.equal(validateRoomName('X'.repeat(61)).ok, false);
  const maxValid = validateRoomName('X'.repeat(60));
  assert.equal(maxValid.ok, true);
});

test('normalizeReactionEmoji accepts 100+ unique emojis, special personalised reactions, and aliases', () => {
  assert.equal(REACTION_EMOJIS.length >= 110, true);
  assert.equal(new Set(REACTION_EMOJIS).size, REACTION_EMOJIS.length);

  const expected = [
    ...REACTION_GROUPS.flatMap((g) => [...g.emojis]),
    ...SPECIAL_REACTIONS.map((s) => s.token),
  ];
  assert.deepEqual([...REACTION_EMOJIS], expected);

  for (const emoji of REACTION_EMOJIS) {
    assert.equal(normalizeReactionEmoji(emoji), emoji);
  }

  assert.equal(normalizeReactionEmoji('❤'), '❤️');
  assert.equal(normalizeReactionEmoji('❤‍🔥'), '❤️‍🔥');
  assert.equal(normalizeReactionEmoji('✌'), '✌️');
  assert.equal(normalizeReactionEmoji('⚡️'), '⚡');
  assert.equal(normalizeReactionEmoji(' 🎧 '), '🎧');
  assert.equal(normalizeReactionEmoji('🧸'), '🧸');
  assert.equal(normalizeReactionEmoji('🫧'), '🫧');
  assert.equal(normalizeReactionEmoji('💖'), '💖');
  for (const requested of ['🥲', '🤧', '🍦', '🔫', '👻', '💖', '🔪', '💪', '😋', '😉', '🤐', '😫', '😝']) {
    assert.equal(normalizeReactionEmoji(requested), requested);
  }

  assert.equal(normalizeReactionEmoji('❤️ I Love You'), '❤️ I Love You');
  assert.equal(normalizeReactionEmoji('i love you'), '❤️ I Love You');
  assert.equal(normalizeReactionEmoji('ILY'), '❤️ I Love You');
  assert.equal(normalizeReactionEmoji('🫶 Us'), '🫶 Us');
  assert.equal(normalizeReactionEmoji('us'), '🫶 Us');
  assert.equal(normalizeReactionEmoji('🎯 Relatable'), '🎯 Relatable');
  assert.equal(normalizeReactionEmoji('relatable'), '🎯 Relatable');
  assert.equal(normalizeReactionEmoji('👀 Dikho Seekho Kuch'), '👀 Dikho Seekho Kuch');
  assert.equal(normalizeReactionEmoji('dikho seekho kuch'), '👀 Dikho Seekho Kuch');
  assert.equal(normalizeReactionEmoji('dekho seekho kuch'), '👀 Dikho Seekho Kuch');
  assert.equal(normalizeReactionEmoji('🙏 Aap'), '🙏 Aap');
  assert.equal(normalizeReactionEmoji('aap'), '🙏 Aap');
  assert.equal(normalizeReactionEmoji('👉 Tu'), '👉 Tu');
  assert.equal(normalizeReactionEmoji('tu'), '👉 Tu');
  assert.equal(normalizeReactionEmoji('🔥 Kya Baat'), '🔥 Kya Baat');
  assert.equal(normalizeReactionEmoji('kya baat'), '🔥 Kya Baat');
  assert.equal(normalizeReactionEmoji('🤍 Dil Se'), '🤍 Dil Se');
  assert.equal(normalizeReactionEmoji('dil se'), '🤍 Dil Se');
  assert.equal(normalizeReactionEmoji('👋 Welcome'), '👋 Welcome');
  assert.equal(normalizeReactionEmoji('welcome'), '👋 Welcome');
  assert.equal(normalizeReactionEmoji('✌️ Bye'), '✌️ Bye');
  assert.equal(normalizeReactionEmoji('bye'), '✌️ Bye');
  assert.equal(normalizeReactionEmoji('goodbye'), '✌️ Bye');
  assert.equal(normalizeReactionEmoji('💯 Ek Number'), '💯 Ek Number');
  assert.equal(normalizeReactionEmoji('ek number'), '💯 Ek Number');
  assert.equal(normalizeReactionEmoji('🎧 Vibe Hai'), '🎧 Vibe Hai');
  assert.equal(normalizeReactionEmoji('vibe hai'), '🎧 Vibe Hai');
  assert.equal(normalizeReactionEmoji('🥹 Miss You'), '🥹 Miss You');
  assert.equal(normalizeReactionEmoji('miss u'), '🥹 Miss You');
  assert.equal(normalizeReactionEmoji('💥 Banger'), '💥 Banger');
  assert.equal(normalizeReactionEmoji('banger'), '💥 Banger');
  assert.equal(normalizeReactionEmoji('👑 Iconic'), '👑 Iconic');
  assert.equal(normalizeReactionEmoji('iconic'), '👑 Iconic');
  assert.equal(normalizeReactionEmoji('🥂 Cheers'), '🥂 Cheers');
  assert.equal(normalizeReactionEmoji('cheers'), '🥂 Cheers');

  assert.equal(getSpecialReaction('❤️ I Love You')?.id, 'love_you');
  assert.equal(getSpecialReaction('🫶 Us')?.id, 'us');
  assert.equal(getSpecialReaction('🎯 Relatable')?.id, 'relatable');
  assert.equal(getSpecialReaction('👀 Dikho Seekho Kuch')?.id, 'dikho_seekho_kuch');
  assert.equal(getSpecialReaction('🙏 Aap')?.id, 'aap');
  assert.equal(getSpecialReaction('👉 Tu')?.id, 'tu');
  assert.equal(getSpecialReaction('👋 Welcome')?.id, 'welcome');
  assert.equal(getSpecialReaction('✌️ Bye')?.id, 'bye');
  assert.equal(getSpecialReaction('💯 Ek Number')?.id, 'ek_number');
  assert.equal(getSpecialReaction('🎧 Vibe Hai')?.id, 'vibe_hai');
  assert.equal(getSpecialReaction('🥹 Miss You')?.id, 'miss_you');
  assert.equal(getSpecialReaction('💥 Banger')?.id, 'banger');
  assert.equal(getSpecialReaction('👑 Iconic')?.id, 'iconic');
  assert.equal(getSpecialReaction('🥂 Cheers')?.id, 'cheers');
  assert.equal(getSpecialReaction('🔥'), null);

  assert.equal(normalizeReactionEmoji('💩'), null);
  assert.equal(normalizeReactionEmoji(''), null);
});

test('all reaction, special, and burst emojis resolve to existing local Twemoji SVG assets', () => {
  const allEmojis = new Set<string>([
    ...REACTION_GROUPS.flatMap((g) => [...g.emojis]),
    ...SPECIAL_REACTIONS.flatMap((s) => [s.emoji, s.accentEmoji]),
    ...EXTRA_BURST_EMOJIS,
  ]);
  for (const emoji of allEmojis) {
    const assetPath = getBundledEmojiAssetPath(emoji);
    assert.ok(assetPath, `Expected bundled SVG path for ${emoji}`);
    const diskPath = path.join(process.cwd(), 'public', assetPath.replace(/^\//, ''));
    assert.equal(fs.existsSync(diskPath), true, `Missing SVG file on disk: ${diskPath}`);
  }
  assert.equal(emojiToTwemojiFilename('🩷'), '1fa77.svg');
  assert.equal(emojiToTwemojiFilename('❤️‍🔥'), '2764-fe0f-200d-1f525.svg');
  assert.equal(getBundledEmojiAssetPath('plain-text'), null);
});

test('splitTextWithBundledEmojis extracts bundled emojis while preserving surrounding text', () => {
  const segments = splitTextWithBundledEmojis('Hey 🩷🩵🫶 vibe!!');
  assert.deepEqual(segments, [
    { type: 'text', value: 'Hey ' },
    { type: 'emoji', value: '🩷' },
    { type: 'emoji', value: '🩵' },
    { type: 'emoji', value: '🫶' },
    { type: 'text', value: ' vibe!!' },
  ]);
});

test('getReactionAnimationVariant maps laughing, hype, heart, sob, ghost, ice cream, and personalised reactions to motion styles', () => {
  assert.equal(getReactionAnimationVariant('😂'), 'laugh');
  assert.equal(getReactionAnimationVariant('🤣'), 'laugh');
  assert.equal(getReactionAnimationVariant('🔥'), 'fire');
  assert.equal(getReactionAnimationVariant('❤️'), 'love');
  assert.equal(getReactionAnimationVariant('😭'), 'sob');
  assert.equal(getReactionAnimationVariant('👏'), 'party');
  assert.equal(getReactionAnimationVariant('🤯'), 'shock');
  assert.equal(getReactionAnimationVariant('👻'), 'ghost');
  assert.equal(getReactionAnimationVariant('🍦'), 'icecream');
  assert.equal(getReactionAnimationVariant('🍨'), 'icecream');
  assert.equal(getReactionAnimationVariant('👀 Dikho Seekho Kuch'), 'shock');
  assert.equal(getReactionAnimationVariant('🙏 Aap'), 'party');
  assert.equal(getReactionAnimationVariant('👉 Tu'), 'laugh');
  assert.equal(getReactionAnimationVariant('👋 Welcome'), 'welcome');
  assert.equal(getReactionAnimationVariant('✌️ Bye'), 'bye');
  assert.equal(getReactionAnimationVariant('💯 Ek Number'), 'fire');
  assert.equal(getReactionAnimationVariant('🎧 Vibe Hai'), 'party');
  assert.equal(getReactionAnimationVariant('🥹 Miss You'), 'love');
  assert.equal(getReactionAnimationVariant('💥 Banger'), 'shock');
  assert.equal(getReactionAnimationVariant('👑 Iconic'), 'party');
  assert.equal(getReactionAnimationVariant('🥂 Cheers'), 'party');
  assert.equal(getReactionAnimationVariant('☕'), null);
});

test('buildReplySnippet collapses whitespace and truncates cleanly with ellipsis', () => {
  assert.equal(buildReplySnippet('  hello   world\nagain  '), 'hello world again');
  const longText = 'This song hits so hard when the bass drops at the chorus right around two minutes in';
  const snippet = buildReplySnippet(longText, 30);
  assert.equal(snippet.length <= 30, true);
  assert.equal(snippet.endsWith('…'), true);
});
