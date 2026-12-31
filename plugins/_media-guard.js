/**
 * Penegak filter media & kata per grup.
 *
 * Event plugin (`handler.before`) — berjalan sebelum command apa pun, jadi
 * pesan yang melanggar tidak pernah sempat diproses sebagai perintah.
 *
 * Perilaku:
 *   - hanya di grup; admin & owner dikecualikan untuk filter media, tetapi
 *     tidak untuk anti-moam;
 *   - pesan dihapus kalau bot admin; kalau tidak, minimal tidak diproses;
 *   - pemberitahuan dibatasi sekali per pengirim per jenis per menit, supaya
 *     grup ramai tidak dibanjiri balasan bot.
 *
 * Tidak ada tendang otomatis di sini. Filter media berbeda dari anti-spam:
 * satu stiker salah kirim bukan alasan mengeluarkan orang, dan eskalasi
 * otomatis pada konten mudah salah sasaran.
 */
import { FILTERS, detectViolation, isEnabled } from '../lib/group-filter.js';
import { stickerAudioMessage, downloadStickerAudio } from '../lib/sticker-audio.js';
import { detectMoan } from '../lib/anti-moam.js';

/** Jeda pemberitahuan per (chat, pengirim, jenis). */
const NOTICE_COOLDOWN_MS = 60 * 1000;

/** Batas entri pengingat; kalau lewat, dibersihkan supaya memori tidak bocor. */
const NOTICE_LIMIT = 1000;

const notices = new Map();

/** Kosongkan riwayat pemberitahuan (dipakai test). */
export function resetNotices() {
  notices.clear();
}

function shouldNotify(key, now) {
  const last = notices.get(key);
  if (last && now - last < NOTICE_COOLDOWN_MS) return false;
  if (notices.size > NOTICE_LIMIT) notices.clear();
  notices.set(key, now);
  return true;
}

function buildNotice(hit, { deleted, isBotAdmin, prefix = '.' }) {
  const meta = FILTERS[hit.kind];
  const lines = [`🚫 *${meta.label.toUpperCase()} DIBLOKIR*`, ''];

  if (hit.kind === 'toxic') {
    lines.push('Pesan berisi kata kasar tidak diizinkan di grup ini.');
  } else if (hit.kind === 'moam') {
    lines.push('Stiker bersuara ini kedengaran tidak pantas buat grup ini.');
  } else {
    lines.push(`Grup ini tidak menerima ${meta.label.toLowerCase()}.`);
  }

  if (deleted) {
    lines.push('Pesanmu sudah dihapus.');
  } else if (!isBotAdmin) {
    lines.push('ℹ️ Jadikan bot admin biar pesan begitu bisa dihapus otomatis.');
  }

  lines.push('', `Admin grup bisa mengubah filter ini: \`${prefix}filter\``);
  return lines.join('\n');
}

/**
 * Filter anti-moam: hanya stiker bersuara yang diperiksa, dan hanya saat
 * filter menyala. Deteksi butuh ffmpeg (+ fpcalc kalau ada), jadi jalankan
 * setelah pengecekan mtype murah. Kegagalan unduh/analisis tidak boleh
 * menghentikan pesan: lebih baik satu stiker lolos daripada bot ikut error.
 */
export async function detectMoanViolation(m, chatData, deps = {}) {
  if (!isEnabled(chatData, 'moam') || m?.mtype !== 'stickerMessage') return null;
  const audioMessage = stickerAudioMessage(m.msg);
  if (!audioMessage) return null;

  try {
    const download = deps.download || downloadStickerAudio;
    const detect = deps.detect || detectMoan;
    const buffer = await download(audioMessage);
    const result = await detect(buffer);
    if (!result?.isMoan) return null;
    return { kind: 'moam', confidence: result.confidence };
  } catch {
    return null;
  }
}

const handler = {};

handler.before = async (m, ctx) => {
  const { isBotAdmin, isAdmin, isOwner, chatData, config } = ctx;
  if (!m?.isGroup || m.fromMe) return true;
  // Filter media lama mengecualikan admin/owner supaya mereka bisa mengurus
  // grup. Anti-moam tidak: stiker jorok tetap jorok walau yang kirim owner.
  const hit =
    (isAdmin || isOwner ? null : detectViolation(m, chatData)) ||
    (await detectMoanViolation(m, chatData, ctx));
  if (!hit) return true;

  let deleted = false;
  if (isBotAdmin) {
    try {
      await m.delete();
      deleted = true;
    } catch {
      // Gagal hapus (pesan sudah hilang / izin berubah) — jangan hentikan guard.
    }
  }

  const key = `${m.chat}:${m.sender}:${hit.kind}`;
  const now = Date.now();
  if (shouldNotify(key, now)) {
    await m
      .reply(buildNotice(hit, { deleted, isBotAdmin, prefix: config?.bot?.prefix?.[0] || '.' }))
      .catch(() => {});
  }

  // Jangan teruskan ke pemrosesan perintah / hadiah XP.
  return false;
};

export default handler;
