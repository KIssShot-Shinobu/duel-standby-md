import test from 'node:test';
import assert from 'node:assert/strict';

import { proto } from '@whiskeysockets/baileys';
import { sendStickerWithAudio } from '../lib/sticker-audio.js';

/** Baca varint dari buffer (untuk membedah field yang tidak dikenal Baileys). */
function readVarint(buffer, pos) {
  let value = 0;
  let shift = 0;
  let byte;
  do {
    byte = buffer[pos++];
    value |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  return { value, pos };
}

/** Cari field 26 (audioMessage) di dalam StickerMessage yang sudah diencode. */
function audioFieldOf(encoded) {
  const outerTag = readVarint(encoded, 0);
  assert.equal(outerTag.value, (26 << 3) | 2, 'pesan luar harus berisi stickerMessage');
  const outerLen = readVarint(encoded, outerTag.pos);
  const sticker = encoded.subarray(outerLen.pos, outerLen.pos + outerLen.value);

  const tag = Buffer.from([(26 << 3) | 2]); // 0xD2 0x01
  const at = sticker.indexOf(Buffer.from([0xd2, 0x01]));
  if (at < 0) return null;
  const len = readVarint(sticker, at + 2);
  return proto.Message.AudioMessage.decode(sticker.subarray(len.pos, len.pos + len.value));
}

const audioMessage = {
  url: 'https://mmg.whatsapp.net/audio',
  mimetype: 'audio/ogg; codecs=opus',
  ptt: true,
  fileLength: 4321,
};

test('StickerMessage.audioMessage ikut terencode sebagai field 26', () => {
  const encoded = proto.Message.encode({
    stickerMessage: { url: 'https://mmg.whatsapp.net/sticker', mimetype: 'image/webp', audioMessage },
  }).finish();

  const audio = audioFieldOf(encoded);
  assert.ok(audio, 'field audioMessage harus ada');
  assert.equal(audio.ptt, true);
  assert.equal(audio.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(audio.url, audioMessage.url);
});

test('stiker tanpa audio tidak menambah field 26', () => {
  const encoded = proto.Message.encode({
    stickerMessage: { url: 'https://mmg.whatsapp.net/sticker', mimetype: 'image/webp' },
  }).finish();

  assert.equal(audioFieldOf(encoded), null);
});

test('sendStickerWithAudio mengunggah stiker + audio lalu mengirim satu pesan', async () => {
  const sharp = (await import('sharp')).default;
  const webp = await sharp({
    create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .webp()
    .toBuffer();

  const sent = [];
  const conn = {
    user: { id: '628000000000:1@s.whatsapp.net' },
    waUploadToServer: async () => ({ mediaUrl: 'https://mmg.whatsapp.net/upload', directPath: '/upload' }),
    relayMessage: async (chat, message, options) => {
      sent.push({ chat, message, options });
    },
  };

  await sendStickerWithAudio(conn, '628111111111@s.whatsapp.net', { webp, ptt: Buffer.from('bukan-opus-asli') }, null);

  assert.equal(sent.length, 1);
  const { chat, message, options } = sent[0];
  assert.equal(chat, '628111111111@s.whatsapp.net');
  assert.equal(message.stickerMessage.mimetype, 'image/webp');
  assert.equal(message.stickerMessage.audioMessage.ptt, true);
  assert.equal(message.stickerMessage.audioMessage.url, 'https://mmg.whatsapp.net/upload');
  assert.ok(options.messageId, 'relayMessage butuh messageId');

  const encoded = proto.Message.encode(message).finish();
  const audio = audioFieldOf(encoded);
  assert.ok(audio, 'audio harus ikut di byte yang dikirim');
  assert.equal(audio.ptt, true);
});
