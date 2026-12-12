import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMessageIdBatch,
  computeNextScanStartId,
  deduplicateTelegramCatalog,
  telegramChatIdsMatch,
  type TelegramCatalogVideoLike,
} from './telegramCatalog';

test('buildMessageIdBatch and computeNextScanStartId build valid forward scan windows', () => {
  assert.equal(computeNextScanStartId(0), 1);
  assert.equal(computeNextScanStartId(42), 43);

  const first = buildMessageIdBatch(1, 5);
  assert.deepEqual(first, [1, 2, 3, 4, 5]);

  const next = buildMessageIdBatch(43, 3);
  assert.deepEqual(next, [43, 44, 45]);
});

test('telegramChatIdsMatch matches -100 prefixed and bare channel IDs reliably', () => {
  assert.equal(telegramChatIdsMatch('-1005847954734', '-1005847954734'), true);
  assert.equal(telegramChatIdsMatch('5847954734', '-1005847954734'), true);
  assert.equal(telegramChatIdsMatch('-1009999999999', '-1005847954734'), false);
  assert.equal(telegramChatIdsMatch('12345', '@mychannel'), true);
});

test('deduplicateTelegramCatalog collapses repeated forwards of the same movie while preserving active/ready status', () => {
  const mk = (overrides: Partial<TelegramCatalogVideoLike>): TelegramCatalogVideoLike => ({
    id: 'tg_5847954734_10',
    chatId: '-1005847954734',
    messageId: 10,
    filename: 'Panchayat S05E05 720p HEVC.mkv',
    sizeBytes: 441_556_992,
    dateIso: '2026-12-12T19:45:00.000Z',
    status: 'available',
    ...overrides,
  });

  const list = [
    mk({ id: 'tg_5847954734_10', messageId: 10, dateIso: '2026-12-12T19:45:00.000Z', status: 'available' }),
    mk({ id: 'tg_5847954734_11', messageId: 11, dateIso: '2026-12-12T20:03:00.000Z', status: 'downloading' }),
    mk({ id: 'tg_5847954734_12', messageId: 12, dateIso: '2026-12-12T21:35:00.000Z', status: 'available' }),
    mk({
      id: 'tg_5847954734_15',
      messageId: 15,
      filename: 'Panchayat S05E06 720p HEVC.mkv',
      sizeBytes: 410_000_000,
      dateIso: '2026-12-12T22:00:00.000Z',
      status: 'available',
    }),
  ];

  const deduped = deduplicateTelegramCatalog(list);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].messageId, 15);
  assert.equal(deduped[1].messageId, 11, 'active downloading copy takes priority over newer idle duplicate');

  const pausedDeduped = deduplicateTelegramCatalog([
    mk({ id: 'tg_5847954734_20', messageId: 20, filename: 'Movie.mkv', dateIso: '2026-12-12T20:00:00.000Z', status: 'paused' }),
    mk({ id: 'tg_5847954734_21', messageId: 21, filename: 'Movie.mkv', dateIso: '2026-12-12T21:00:00.000Z', status: 'available' }),
  ]);
  assert.equal(pausedDeduped[0].messageId, 20, 'paused copy takes priority over newer idle duplicate');
});
