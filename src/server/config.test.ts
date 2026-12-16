import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDatabaseUrl } from './config.ts';
import { normalizeTelegramBotToken } from '../shared/telegramTransfer.ts';

test('normalizeDatabaseUrl cleans Neon psql snippets, quotes, and env prefixes', () => {
  const clean =
    'postgresql://neondb_owner:secret@ep-cool-river-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

  assert.equal(normalizeDatabaseUrl(clean), clean);
  assert.equal(normalizeDatabaseUrl(`  ${clean}  `), clean);
  assert.equal(normalizeDatabaseUrl(`psql '${clean}'`), clean);
  assert.equal(normalizeDatabaseUrl(`psql "${clean}"`), clean);
  assert.equal(normalizeDatabaseUrl(`'${clean}'`), clean);
  assert.equal(normalizeDatabaseUrl(`"${clean}"`), clean);
  assert.equal(normalizeDatabaseUrl(`DATABASE_URL=${clean}`), clean);
  assert.equal(normalizeDatabaseUrl(`DATABASE_URL="${clean}"`), clean);
  assert.equal(normalizeDatabaseUrl(''), '');
  assert.equal(normalizeDatabaseUrl(undefined), '');
});

test('normalizeTelegramBotToken cleans quotes, env prefixes, and Bot API URL prefixes', () => {
  const clean = '123456789:AAH_testTokenValue-xyz';
  assert.equal(normalizeTelegramBotToken(clean), clean);
  assert.equal(normalizeTelegramBotToken(`  "${clean}"  `), clean);
  assert.equal(normalizeTelegramBotToken(`'${clean}'`), clean);
  assert.equal(normalizeTelegramBotToken(`TELEGRAM_BOT_TOKEN="${clean}"`), clean);
  assert.equal(normalizeTelegramBotToken(`https://api.telegram.org/bot${clean}`), clean);
  assert.equal(normalizeTelegramBotToken(`bot${clean}`), clean);
  assert.equal(normalizeTelegramBotToken(''), '');
});
