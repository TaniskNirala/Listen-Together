import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReplySnippet,
  getReactionAnimationVariant,
  getSpecialReaction,
  normalizeReactionEmoji,
  REACTION_EMOJIS,
  REACTION_GROUPS,
  SPECIAL_REACTIONS,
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

  assert.equal(getSpecialReaction('❤️ I Love You')?.id, 'love_you');
  assert.equal(getSpecialReaction('🫶 Us')?.id, 'us');
  assert.equal(getSpecialReaction('🎯 Relatable')?.id, 'relatable');
  assert.equal(getSpecialReaction('👀 Dikho Seekho Kuch')?.id, 'dikho_seekho_kuch');
  assert.equal(getSpecialReaction('🙏 Aap')?.id, 'aap');
  assert.equal(getSpecialReaction('👉 Tu')?.id, 'tu');
  assert.equal(getSpecialReaction('🔥'), null);

  assert.equal(normalizeReactionEmoji('💩'), null);
  assert.equal(normalizeReactionEmoji(''), null);
});

test('getReactionAnimationVariant maps laughing, hype, heart, sob, and personalised reactions to motion styles', () => {
  assert.equal(getReactionAnimationVariant('😂'), 'laugh');
  assert.equal(getReactionAnimationVariant('🤣'), 'laugh');
  assert.equal(getReactionAnimationVariant('🔥'), 'fire');
  assert.equal(getReactionAnimationVariant('❤️'), 'love');
  assert.equal(getReactionAnimationVariant('😭'), 'sob');
  assert.equal(getReactionAnimationVariant('👏'), 'party');
  assert.equal(getReactionAnimationVariant('🤯'), 'shock');
  assert.equal(getReactionAnimationVariant('👀 Dikho Seekho Kuch'), 'shock');
  assert.equal(getReactionAnimationVariant('🙏 Aap'), 'party');
  assert.equal(getReactionAnimationVariant('👉 Tu'), 'laugh');
  assert.equal(getReactionAnimationVariant('☕'), null);
});

test('buildReplySnippet collapses whitespace and truncates cleanly with ellipsis', () => {
  assert.equal(buildReplySnippet('  hello   world\nagain  '), 'hello world again');
  const longText = 'This song hits so hard when the bass drops at the chorus right around two minutes in';
  const snippet = buildReplySnippet(longText, 30);
  assert.equal(snippet.length <= 30, true);
  assert.equal(snippet.endsWith('…'), true);
});
