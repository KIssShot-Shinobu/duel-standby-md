/**
 * Penegak filter media & kata per grup.
 *
 * Event plugin (`handler.before`) — berjalan sebelum command apa pun, jadi
 * pesan yang melanggar tidak pernah sempat diproses sebagai perintah.
 *
 * Perilaku:
 *   - hanya di grup, hanya dari member (admin & owner dikecualikan);
 *   - pesan dihapus kalau bot admin; kalau tidak, minimal tidak diproses;
 *   - pemberitahuan dibatasi sekali per pengirim per jenis per menit, supaya
 *     grup ramai tidak dibanjiri balasan bot.
 *
 * Tidak ada tendang otomatis di sini. Filter media berbeda dari anti-spam:
 * satu stiker salah kirim bukan alasan mengeluarkan orang, dan eskalasi
 * otomatis pada konten mudah salah sasaran.
 */
import { FILTERS, detectViolation } from '../lib/group-filter.js';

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
    lines.push('Pesan berisi kata kasar dihapus di grup ini.');
  } else {
    lines.push(`Grup ini tidak menerima pesan ${meta.label.toLowerCase()}.`);
  }

  if (deleted) {
    lines.push('Pesanmu sudah dihapus.');
  } else if (!isBotAdmin) {
    lines.push('ℹ️ Jadikan bot admin agar pesannya bisa dihapus otomatis.');
  }

  lines.push('', `Admin grup bisa mengubahnya: \`${prefix}filter\``);
  return lines.join('\n');
}

const handler = {};

handler.before = async (m, { isBotAdmin, isAdmin, isOwner, chatData, config }) => {
  if (!m?.isGroup || m.fromMe) return true;
  // Admin dan owner perlu bisa mengirim media untuk mengurus grup.
  if (isAdmin || isOwner) return true;

  const hit = detectViolation(m, chatData);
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
