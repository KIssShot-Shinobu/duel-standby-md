/**
 * Stiker bersuara -> MP4 (video + audio).
 *
 *   .tomp4audio (reply stiker bersuara) -> MP4 yang ikut berbunyi
 *
 * Bedanya dengan `.tomp4`: perintah ini mempertahankan trek suara. Audio stiker
 * ada di `StickerMessage.audioMessage` (field 26) yang tidak dikenal Baileys,
 * jadi pembacanya ditambal di lib/sticker-audio.js — tanpa tambalan itu audionya
 * sudah hilang sebelum plugin sempat melihatnya.
 *
 * Visualnya memakai jalur `webpToMp4` yang sama dengan `.tomp4`, sehingga hasil
 * untuk stiker yang sama identik kecuali adanya suara.
 */
import { detectMediaKind, ffmpegInstallHint, hasFfmpeg } from '../lib/media.js';
import { loadMedia, pickMediaSource } from '../lib/media-source.js';
import { downloadStickerAudio, stickerAudioMessage, webpAudioToMp4 } from '../lib/sticker-audio.js';
import { formatBytes } from '../lib/functions.js';
import { userError } from '../lib/errors.js';

const usage = (usedPrefix, command) =>
  [
    '❌ *Tidak ada stiker* pada pesan ini.',
    '',
    'Cara pakai:',
    `• Reply (geser) stiker bersuara lalu kirim *${usedPrefix}${command}*`,
    `• atau kirim stiker bersuara dengan caption *${usedPrefix}${command}*`,
    '',
    `Stiker biasa (tanpa suara) tetap pakai *${usedPrefix}tomp4*.`,
  ].join('\n');

const handler = async (m, { conn, command, usedPrefix, config }) => {
  const source = pickMediaSource(m, { args: [], text: m.text });
  if (!source || source.kind === 'url') throw userError(usage(usedPrefix, command));

  // Cek audio SEBELUM mengunduh stiker: kalau tidak ada, tidak perlu kerja berat.
  const audioMessage = stickerAudioMessage(source.node?.msg);
  if (!audioMessage) {
    throw userError(
      [
        '❌ Stiker ini tidak punya audio.',
        '',
        `• Untuk stiker bersuara: reply stikernya dengan *${usedPrefix}${command}*`,
        `• Untuk stiker biasa: pakai *${usedPrefix}tomp4*`,
        `• Belum punya stiker bersuara? Buat dulu dengan *${usedPrefix}sa*`,
      ].join('\n'),
    );
  }

  if (!hasFfmpeg()) {
    throw userError(`❌ Konversi ke MP4 butuh ffmpeg:\n${ffmpegInstallHint({ check: false })}`);
  }

  const buffer = await loadMedia(source);
  if (!buffer?.length) throw userError('❌ Gagal mengunduh stiker (berkas kosong). Coba kirim ulang.');

  const { kind, mime } = await detectMediaKind(buffer);
  if (kind !== 'sticker' && mime !== 'image/webp') {
    throw userError(`❌ Itu bukan stiker (${mime || kind}). Reply stiker bersuara, bukan gambar/video.`);
  }

  const audio = await downloadStickerAudio(audioMessage);
  if (!audio?.length) throw userError('❌ Audio stiker kosong atau gagal diunduh. Coba kirim ulang stikernya.');

  const out = await webpAudioToMp4(buffer, audio);
  if (!out?.length) throw userError('❌ Gagal membuat MP4. Coba lagi.');

  if (out.length > config.media.maxUploadBytes) {
    throw userError(`❌ Hasil terlalu besar (${formatBytes(out.length)}) untuk dikirim WhatsApp.`);
  }

  await conn.sendMessage(
    m.chat,
    {
      video: out,
      mimetype: 'video/mp4',
      caption: `🎬 MP4 + audio dari stiker • ${formatBytes(out.length)}`,
    },
    { quoted: m },
  );
  return true;
};

handler.help = ['tomp4audio', 'mp4audio'];
handler.tags = ['tools'];
handler.command = /^(tomp4audio|mp4audio|tomp4a)$/i;
handler.limit = true;

export default handler;
