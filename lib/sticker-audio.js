/**
 * Stiker WhatsApp yang ikut berbunyi.
 *
 * WhatsApp menyimpan audio di dalam `StickerMessage.audioMessage` (nomor field
 * 26). Baileys 6.7.24 belum punya field itu di protobuf-nya, jadi encoder-nya
 * ditambal di sini: kalau `audioMessage` diisi, byte audio ikut ditulis setelah
 * field-field yang dikenal. Stiker tanpa audio tidak berubah sama sekali.
 *
 * Decoder-nya ikut ditambal dengan alasan yang sama: tanpa itu audio pada
 * stiker bersuara yang MASUK dibuang diam-diam, sehingga `.tomp4audio` tidak
 * akan pernah menemukan suaranya. Penambalan decoder hanya menambah properti
 * `audioMessage`; field lain tidak disentuh.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadContentFromMessage, generateWAMessageFromContent, prepareWAMessageMedia, proto } from '@whiskeysockets/baileys';
import { runFfmpeg, webpToMp4 } from './media.js';

const AUDIO_FIELD = 26;
const OPUS_MIME = 'audio/ogg; codecs=opus';
const WEBP_MIME = 'image/webp';

const encodeSticker = proto.Message.StickerMessage.encode;
proto.Message.StickerMessage.encode = function encodeStickerWithAudio(message, writer) {
  const w = encodeSticker(message, writer);
  if (message?.audioMessage) {
    w.uint32((AUDIO_FIELD << 3) | 2).fork();
    proto.Message.AudioMessage.encode(message.audioMessage, w);
    w.ldelim();
  }
  return w;
};

/**
 * Decoder ditambal supaya audio stiker yang masuk tidak hilang.
 *
 * `StickerMessage.decode` bawaan melewati field 26 sebagai field tak dikenal,
 * jadi audio hanya bisa diambil dengan memindai ulang byte mentah sub-pesan
 * ini — persis rentang yang baru saja dibaca decoder asli.
 */
const decodeSticker = proto.Message.StickerMessage.decode;
proto.Message.StickerMessage.decode = function decodeStickerWithAudio(reader, length) {
  const start = reader.pos;
  const end = length === undefined ? reader.len : reader.pos + length;
  const message = decodeSticker.call(this, reader, length);
  if (message && end > start && start >= 0 && end <= reader.buf.length) {
    const audio = readStickerAudioField(reader.buf.subarray(start, end));
    if (audio) message.audioMessage = audio;
  }
  return message;
};

/**
 * Unggah stiker + voice note lalu kirim sebagai satu pesan stiker bersuara.
 * @param {{ webp: Buffer, ptt: Buffer }} media
 * @param {any} target pesan yang dibalas (`m`)
 */
export async function sendStickerWithAudio(conn, chat, { webp, ptt }, target) {
  const upload = conn.waUploadToServer;
  if (typeof upload !== 'function') throw new Error('socket belum siap untuk mengunggah media');

  const [audio, sticker] = await Promise.all([
    prepareWAMessageMedia({ audio: ptt, ptt: true, mimetype: OPUS_MIME }, { upload }),
    prepareWAMessageMedia({ sticker: webp, mimetype: WEBP_MIME }, { upload }),
  ]);

  const built = generateWAMessageFromContent(
    chat,
    { stickerMessage: sticker.stickerMessage },
    { quoted: target?.key ? target : undefined, userJid: conn.user?.id },
  );
  built.message.stickerMessage.audioMessage = audio.audioMessage;

  return conn.relayMessage(chat, built.message, { messageId: built.key.id });
}

// ── Membaca audio dari stiker yang MASUK ───────────────────────────────���─

/** Baca satu varint (base-128 little-endian) dari `bytes` mulai `position`. */
function readVarint(bytes, position) {
  let value = 0;
  let shift = 0;
  let pos = position;
  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return { value, pos };
    shift += 7;
    if (shift > 49) return null; // varint kepanjangan -> byte rusak
  }
  return null;
}

/**
 * Cari field 26 (`audioMessage`) di dalam byte sebuah `StickerMessage`.
 *
 * Field lain dilewati menurut wire type-nya, termasuk field yang belum dikenal
 * Baileys seperti `premium = 24` dan `emojis = 25` — kalau dilewati dengan
 * asumsi panjang tetap, audio sesudahnya tidak akan ketemu.
 *
 * @param {Buffer|Uint8Array} bytes isi sub-pesan StickerMessage
 * @returns {object|null} `Message.AudioMessage` atau null
 */
export function readStickerAudioField(bytes) {
  let pos = 0;
  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    if (!tag) return null;
    pos = tag.pos;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;

    if (wire === 2) {
      const size = readVarint(bytes, pos);
      if (!size) return null;
      pos = size.pos;
      const end = pos + size.value;
      if (end > bytes.length) return null;
      if (field === AUDIO_FIELD) {
        try {
          return proto.Message.AudioMessage.decode(bytes.subarray(pos, end));
        } catch {
          return null;
        }
      }
      pos = end;
    } else if (wire === 0) {
      const skip = readVarint(bytes, pos);
      if (!skip) return null;
      pos = skip.pos;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      return null; // wire type 3/4 (group) tidak dipakai StickerMessage
    }
  }
  return null;
}

/** Ambil `audioMessage` dari isi pesan (StickerMessage langsung, atau Message). */
export function stickerAudioMessage(content) {
  if (!content) return null;
  if (content.audioMessage) return content.audioMessage;
  if (content.stickerMessage?.audioMessage) return content.stickerMessage.audioMessage;
  return null;
}

/** Unduh audio stiker menjadi Buffer (batas 4 MB, cukup untuk 10 detik Opus). */
export async function downloadStickerAudio(audioMessage) {
  const stream = await downloadContentFromMessage(audioMessage, 'audio');
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > 4 * 1024 * 1024) throw new Error('audio stiker terlalu besar');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Stiker (WebP, boleh animasi) + audio Opus -> MP4 H.264/AAC.
 *
 * Visualnya memakai `webpToMp4` yang sudah dipakai `.tomp4`, jadi frame yang
 * dihasilkan identik dengan konversi stiker biasa — yang ditambahkan hanya
 * trek suara. Video diulang (-stream_loop -1) supaya tidak berhenti sebelum
 * audionya selesai; `-shortest` yang mengakhiri hasilnya.
 */
export async function webpAudioToMp4(webp, audio, { maxSeconds = 30 } = {}) {
  if (!webp?.length) throw new Error('stiker kosong');
  if (!audio?.length) throw new Error('audio kosong');

  const video = await webpToMp4(webp);
  if (!video?.length) throw new Error('gagal mengubah stiker jadi video');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtxzy-sticker-mp4-'));
  const videoPath = path.join(dir, 'sticker.mp4');
  const audioPath = path.join(dir, 'audio.ogg');
  fs.writeFileSync(videoPath, video);
  fs.writeFileSync(audioPath, audio);

  try {
    return await runFfmpeg(
      [
        '-hide_banner', '-loglevel', 'error',
        '-stream_loop', '-1', '-i', videoPath,
        '-i', audioPath,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'aac', '-b:a', '96k', '-ar', '44100',
        '-t', String(Math.max(1, Math.floor(Number(maxSeconds) || 30))),
        '-shortest',
        // output ke pipe tidak bisa di-seek, jadi "+faststart" gagal (EINVAL);
        // pakai fMP4 seperti webpToMp4 dan jalur video WhatsApp lainnya
        '-movflags', 'frag_keyframe+empty_moov',
        '-f', 'mp4', 'pipe:1',
      ],
      null,
      { timeout: 60000 },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export default { sendStickerWithAudio, stickerAudioMessage, downloadStickerAudio, webpAudioToMp4, readStickerAudioField };
