import test from 'node:test';
import assert from 'node:assert/strict';

import { proto } from '@whiskeysockets/baileys';
import sharp from 'sharp';

import { readStickerAudioField, stickerAudioMessage, webpAudioToMp4 } from '../lib/sticker-audio.js';
import { hasFfmpeg, runFfmpeg } from '../lib/media.js';
import handler from '../plugins/tools-sticker-audio-mp4.js';

// ── Helper protobuf (tanpa parser pihak ketiga) ───────────────────────────

/** Encode varint base-128. */
function varint(value) {
  const bytes = [];
  let current = Number(value);
  do {
    let byte = current % 128;
    current = Math.floor(current / 128);
    if (current > 0) byte |= 0x80;
    bytes.push(byte);
  } while (current > 0);
  return Buffer.from(bytes);
}

const lengthField = (field, payload) => Buffer.concat([varint((field << 3) | 2), varint(payload.length), payload]);
const varintField = (field, value) => Buffer.concat([varint((field << 3) | 0), varint(value)]);

const AUDIO = { url: 'https://mmg.whatsapp.net/audio', mimetype: 'audio/ogg; codecs=opus', ptt: true, fileLength: 4321 };

// PNG 1x1 — cukup untuk membuktikan input non-stiker ditolak.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const config = { media: { maxUploadBytes: 64 * 1024 * 1024 } };

// ── Decoder ───────────────────────────────────────────────────────────────

test('audio stiker bertahan setelah encode lalu decode', () => {
  const bytes = proto.Message.encode({
    stickerMessage: { url: 'https://mmg/sticker', mimetype: 'image/webp', audioMessage: AUDIO },
  }).finish();

  const decoded = proto.Message.decode(bytes);
  assert.ok(decoded.stickerMessage.audioMessage, 'audioMessage harus ikut terbaca');
  assert.equal(decoded.stickerMessage.audioMessage.url, AUDIO.url);
  assert.equal(decoded.stickerMessage.audioMessage.ptt, true);
  assert.equal(decoded.stickerMessage.audioMessage.mimetype, AUDIO.mimetype);
});

test('stiker tanpa audio tetap tanpa audio setelah decode', () => {
  const bytes = proto.Message.encode({
    stickerMessage: { url: 'https://mmg/sticker', mimetype: 'image/webp' },
  }).finish();

  const decoded = proto.Message.decode(bytes);
  assert.equal(decoded.stickerMessage.audioMessage, undefined);
});

test('pemindai melewati field yang belum dikenal Baileys (24 & 25)', () => {
  const audioBytes = proto.Message.AudioMessage.encode(AUDIO).finish();
  const sticker = Buffer.concat([
    varintField(24, 1), // premium = 24 (varint)
    lengthField(25, Buffer.from('hi')), // emojis = 25 (string)
    lengthField(26, audioBytes), // audioMessage = 26
  ]);

  const audio = readStickerAudioField(sticker);
  assert.ok(audio);
  assert.equal(audio.url, AUDIO.url);
  assert.equal(audio.ptt, true);
});

test('pemindai mengembalikan null untuk byte terpotong / tanpa field 26', () => {
  const audioBytes = proto.Message.AudioMessage.encode(AUDIO).finish();
  const sticker = lengthField(26, audioBytes);

  assert.equal(readStickerAudioField(sticker.subarray(0, 4)), null);
  assert.equal(readStickerAudioField(Buffer.from([0x08, 0x01])), null);
  assert.equal(readStickerAudioField(Buffer.alloc(0)), null);
});

test('stickerAudioMessage menerima StickerMessage maupun Message', () => {
  assert.equal(stickerAudioMessage({ audioMessage: AUDIO }).ptt, true);
  assert.equal(stickerAudioMessage({ stickerMessage: { audioMessage: AUDIO } }).ptt, true);
  assert.equal(stickerAudioMessage({ stickerMessage: {} }), null);
  assert.equal(stickerAudioMessage(null), null);
});

// ── Mux MP4 ───────────────────────────────────────────────────────────────

test('webpAudioToMp4 menghasilkan MP4 dengan trek video + audio', async (t) => {
  if (!hasFfmpeg()) return t.skip('ffmpeg tidak terpasang');

  const webp = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 80, b: 0, alpha: 1 } },
  })
    .webp()
    .toBuffer();

  const ogg = await runFfmpeg(
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', '-b:a', '48k', '-f', 'ogg', 'pipe:1'],
    null,
  );

  const mp4 = await webpAudioToMp4(webp, ogg);
  const text = mp4.toString('latin1');

  assert.ok(mp4.length > 1000, 'MP4 terlalu kecil');
  assert.equal(mp4.subarray(4, 8).toString(), 'ftyp', 'bukan berkas MP4');
  assert.equal((text.match(/trak/g) || []).length, 2, 'harus ada 2 trek (video + audio)');
  assert.ok(text.includes('mp4a'), 'trek audio AAC tidak ada');
  assert.ok(text.includes('avc1'), 'trek video H.264 tidak ada');
});

test('webpAudioToMp4 menolak input kosong', async () => {
  await assert.rejects(() => webpAudioToMp4(Buffer.alloc(0), Buffer.from('x')), /stiker kosong/);
  await assert.rejects(() => webpAudioToMp4(Buffer.from('x'), Buffer.alloc(0)), /audio kosong/);
});

// ── Plugin ────────────────────────────────────────────────────────────────

test('plugin memakai command sendiri, tidak menabrak .tomp4', () => {
  for (const command of ['tomp4audio', 'mp4audio', 'tomp4a']) {
    assert.equal(handler.command.test(command), true, `${command} tidak dikenali`);
  }
  for (const other of ['tomp4', 'togif', 'sa', 'sticker', 'menu']) {
    assert.equal(handler.command.test(other), false, `${other} tidak boleh cocok`);
  }
  assert.deepEqual(handler.tags, ['tools']);
  assert.equal(handler.limit, true);
});

test('tanpa media -> pesan cara pakai', async () => {
  await assert.rejects(
    handler({ chat: 'x', text: '.tomp4audio' }, { conn: {}, command: 'tomp4audio', usedPrefix: '.', config }),
    /Tidak ada stiker/,
  );
});

test('stiker tanpa audio ditolak dengan saran yang jelas', async () => {
  const m = { chat: 'x', text: '.tomp4audio', quoted: { msg: { mimetype: 'image/webp' }, download: async () => PNG_1PX } };
  await assert.rejects(
    handler(m, { conn: {}, command: 'tomp4audio', usedPrefix: '.', config }),
    /tidak punya audio/,
  );
});

test('media non-stiker ditolak walau punya audio', async (t) => {
  if (!hasFfmpeg()) return t.skip('ffmpeg tidak terpasang');

  const m = {
    chat: 'x',
    text: '.tomp4audio',
    quoted: { msg: { mimetype: 'image/png', audioMessage: AUDIO }, download: async () => PNG_1PX },
  };
  await assert.rejects(
    handler(m, { conn: {}, command: 'tomp4audio', usedPrefix: '.', config }),
    /bukan stiker/,
  );
});
