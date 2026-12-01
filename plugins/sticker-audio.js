/**
 * Stiker bersuara: tempel audio (maks 10 detik) ke stiker.
 *
 *   .sa                      -> reply video bersuara: langsung jadi stiker bersuara
 *   .sa (reply foto/stiker)  -> simpan tampilan stiker dulu
 *   .sa (reply audio/VN)     -> simpan suara; dikirim saat dua bagian lengkap
 *   .sa set                  -> hanya simpan tampilan
 *   .sa reset                -> buang simpanan
 */
import media from '../lib/media.js';
import { userError } from '../lib/errors.js';
import { sendStickerWithAudio } from '../lib/sticker-audio.js';

const AUDIO_LIMIT = 10;
const VIDEO_LIMIT = 10;
const DRAFT_TTL = 10 * 60 * 1000;
const DRAFT_LIMIT = 200;

/** Simpanan sementara: tampilan stiker dan audio digabung dari dua pesan. */
const drafts = new Map();

function sweepDrafts() {
  const deadline = Date.now() - DRAFT_TTL;
  for (const [owner, entry] of drafts) {
    if (!entry || entry.touched < deadline) drafts.delete(owner);
  }
  for (const owner of drafts.keys()) {
    if (drafts.size <= DRAFT_LIMIT) break;
    drafts.delete(owner);
  }
}

function draftOf(owner) {
  sweepDrafts();
  return drafts.get(owner) || null;
}

function keepDraft(owner, fields) {
  const entry = { ...(draftOf(owner) || {}), ...fields, touched: Date.now() };
  drafts.delete(owner);
  drafts.set(owner, entry);
  return entry;
}

function dropDraft(owner) {
  drafts.delete(owner);
}

/** Jenis media dari pesan ini (atau pesan yang dibalas). */
function describeMedia(m) {
  const source = m.quoted || m;
  const payload = source.msg || source;
  const mime = payload.mimetype || '';
  const type = source.mtype || m.mtype || '';

  let kind = null;
  if (type === 'stickerMessage' || mime.includes('webp')) kind = 'sticker';
  else if (type === 'videoMessage' || mime.startsWith('video/')) kind = 'video';
  else if (type === 'audioMessage' || mime.startsWith('audio/')) kind = 'audio';
  else if (type === 'imageMessage' || mime.startsWith('image/')) kind = 'image';

  return { source, kind };
}

/** Media apa pun -> stiker WebP ber-EXIF (animasi dipertahankan). */
async function buildSticker(raw, pack) {
  const { kind } = await media.detectMediaKind(raw);
  const webp =
    kind === 'video' || kind === 'gif' || kind === 'animated'
      ? await media.videoToWebp(raw, { seconds: VIDEO_LIMIT })
      : await media.imageToWebp(raw);
  return media.addExif(webp, pack);
}

/** Ambil trek suara (opus) dari media; `null` kalau tidak ada/ffmpeg gagal. */
async function extractAudio(raw) {
  try {
    const ptt = await media.toPTT(raw, { seconds: AUDIO_LIMIT });
    return ptt?.length ? ptt : null;
  } catch {
    return null;
  }
}

async function deliver(conn, m, webp, ptt) {
  if (!ptt?.length) return conn.sendMessage(m.chat, { sticker: webp }, { quoted: m });
  return sendStickerWithAudio(conn, m.chat, { webp, ptt }, m);
}

function guide(hint) {
  return [
    `Stiker Audio (audio maksimal ${AUDIO_LIMIT} detik).`,
    `• Balas video bersuara dengan *${hint}* untuk langsung jadi stiker bersuara.`,
    `• Balas foto/stiker dengan *${hint}*, lalu balas audio/VN pakai *${hint}* untuk menggabungkannya.`,
    `• Ketik *${hint} reset* untuk membatalkan simpanan.`,
  ].join('\n');
}

const handler = async (m, { conn, args, usedPrefix, command, config }) => {
  const hint = `${usedPrefix}${command || 'sa'}`;
  const option = String(args?.[0] || '').toLowerCase().trim();
  const owner = m.sender;
  const mediaIn = describeMedia(m);
  const saved = draftOf(owner);
  const visualOnly = option === 'set';

  if (['reset', 'clear', 'hapus'].includes(option)) {
    dropDraft(owner);
    return m.reply('Simpanan stiker dan audio kamu sudah dibersihkan.');
  }

  if (!mediaIn.kind && !(saved?.sticker && saved?.audio)) return m.reply(guide(hint));

  const pack = { packname: config.bot.packname, author: config.bot.author };
  const download = async (source) => {
    const raw = await source.download();
    if (!raw?.length) throw userError('❌ Gagal mengunduh media. Coba kirim ulang.');
    return raw;
  };

  const process = async () => {
    // Video bersuara: stiker animasi + trek suaranya sekaligus.
    if (mediaIn.kind === 'video' && !visualOnly) {
      const raw = await download(mediaIn.source);
      const webp = await buildSticker(raw, pack);
      const ptt = (await extractAudio(raw)) || saved?.audio || null;

      await deliver(conn, m, webp, ptt);
      if (ptt) dropDraft(owner);
      else await m.reply('Video ini tidak punya trek suara, jadi dikirim sebagai stiker biasa.');
      return;
    }

    let draft = saved || {};

    if (mediaIn.kind && mediaIn.kind !== 'audio') {
      const raw = await download(mediaIn.source);
      draft = keepDraft(owner, { sticker: await buildSticker(raw, pack) });

      if (visualOnly || !draft.audio) {
        return m.reply(`Stiker sudah disimpan. Balas audio atau VN dengan *${hint}* untuk menggabungkannya.`);
      }
    } else if (mediaIn.kind === 'audio') {
      const raw = await download(mediaIn.source);
      draft = keepDraft(owner, { audio: await media.toPTT(raw, { seconds: AUDIO_LIMIT }) });

      if (!draft.sticker) {
        return m.reply(`Audio sudah disimpan. Balas foto, stiker, atau video dengan *${hint}* untuk menggabungkannya.`);
      }
    }

    if (!draft?.sticker || !draft?.audio) throw userError('Bagian stiker atau audio belum lengkap.');

    await deliver(conn, m, draft.sticker, draft.audio);
    dropDraft(owner);
  };

  // Tanda jam pasir selama ffmpeg bekerja, supaya user tahu bot tidak diam.
  await m.react('⏳').catch(() => {});
  try {
    await process();
  } finally {
    await m.react('').catch(() => {});
  }
};

handler.help = ['sa', 'stcaudio', 'saudio', 'stikeraudio'];
handler.tags = ['sticker'];
handler.command = /^(sa|stcaudio|saudio|stikeraudio)$/i;
handler.limit = true;

export default handler;
