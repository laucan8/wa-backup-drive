const test = require('node:test');
const assert = require('node:assert');
const { parseChat, dateFromFilename, chatNameFromZip, kindOf } = require('../lib/parser');

test('format iPhone Indonesia (DMY, titik)', () => {
  const t = [
    '[05/01/24, 10.22.33] Budi: halo',
    '[05/01/24, 10.23.01] Budi: ‎<attached: 00000012-PHOTO-2024-01-05-10-23-01.jpg>',
    'baris lanjutan',
    '[14/02/24, 08.00.00] Rengga: ‎image omitted',
    '[14/02/24, 08.01.00] Rengga: <terlampir: 00000013-VIDEO-2024-02-14-08-01-00.mp4>',
  ].join('\n');
  const r = parseChat(t);
  assert.equal(r.order, 'DMY');
  assert.equal(r.messageCount, 4);
  assert.equal(r.firstDate, '2024-01-05');
  assert.equal(r.lastDate, '2024-02-14');
  assert.equal(r.attachments['00000012-PHOTO-2024-01-05-10-23-01.jpg'], '2024-01');
  assert.equal(r.attachments['00000013-VIDEO-2024-02-14-08-01-00.mp4'], '2024-02');
  assert.equal(r.omittedCount, 1);
  assert.match(r.months['2024-01'], /baris lanjutan/);
});

test('format iPhone AS (MDY, AM/PM dengan narrow nbsp)', () => {
  const r = parseChat('[1/25/24, 9:05:00 PM] Ann: hi\n[2/3/24, 12:00:01 AM] Ann: ‎GIF omitted');
  assert.equal(r.order, 'MDY');
  assert.equal(r.firstDate, '2024-01-25');
  assert.equal(r.omittedCount, 1);
});

test('format Android', () => {
  const r = parseChat('05/01/24, 10.22 - Budi: IMG-20240105-WA0001.jpg (file attached)\n13/01/24, 10.22 - Budi: <Media omitted>');
  assert.equal(r.messageCount, 2);
  assert.equal(r.attachments['IMG-20240105-WA0001.jpg'], '2024-01');
  assert.equal(r.omittedCount, 1);
});

test('helper', () => {
  assert.equal(dateFromFilename('00000012-PHOTO-2023-11-05-10-22-33.jpg'), '2023-11');
  assert.equal(dateFromFilename('VID-20220304-WA0002.mp4'), '2022-03');
  assert.equal(dateFromFilename('WhatsApp Image 2021-07-09 at 10.22.33.jpeg'), '2021-07');
  assert.equal(dateFromFilename('dokumen.pdf'), null);
  assert.equal(chatNameFromZip('WhatsApp Chat - Keluarga Besar.zip'), 'Keluarga Besar');
  assert.equal(chatNameFromZip('WhatsApp Chat with Budi (2).zip'), 'Budi');
  assert.equal(kindOf('00000001-STICKER-x.webp'), 'stiker');
  assert.equal(kindOf('a.MOV'), 'video');
  assert.equal(kindOf('Laporan.pdf'), 'dokumen');
});
