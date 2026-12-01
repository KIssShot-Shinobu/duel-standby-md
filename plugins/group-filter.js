/**
 * Saklar filter media & kata per grup.
 *
 *   .filter                  -> status semua filter grup ini
 *   .filter audio on|off     -> blokir audio / voice note
 *   .filter foto on          -> blokir gambar
 *   .filter video on|off     -> blokir video (termasuk video sekali lihat)
 *   .filter dokumen on       -> blokir dokumen / file
 *   .filter stiker on        -> blokir stiker
 *   .filter toxic on|off     -> hapus pesan berisi kata kasar
 *   .filter semua on|off     -> nyalakan/matikan semuanya sekaligus
 *
 * Penegaknya `plugins/_media-guard.js`. Filter hanya berlaku di grup dan
 * tidak menyentuh admin maupun owner, supaya grup tetap bisa diurus.
 */
import { userError } from '../lib/errors.js';
import {
  FILTERS,
  buildStatusText,
  kindList,
  normalizeKind,
  readFilters,
  setAllFilters,
  setFilter,
} from '../lib/group-filter.js';

const ON = ['on', 'aktif', 'aktifkan', 'nyala', 'nyalakan', 'hidup', 'hidupkan', 'enable', '1', 'true'];
const OFF = ['off', 'mati', 'matikan', 'nonaktif', 'nonaktifkan', 'disable', '0', 'false'];

/** Terima `on/off` juga `hidup/matikan`; `null` kalau tidak dikenali. */
function parseChoice(token) {
  const value = String(token ?? '').trim().toLowerCase();
  if (ON.includes(value)) return true;
  if (OFF.includes(value)) return false;
  return null;
}

const handler = async (m, { args, chatData, db, config }) => {
  const p = config?.bot?.prefix?.[0] || '.';
  const target = String(args[0] || '').trim().toLowerCase();
  const choice = parseChoice(args[1]);

  const statusText = () => buildStatusText(chatData);
  const usage = [
    '🛡️ *FILTER MEDIA & KATA*',
    '',
    kindList(),
    '',
    `Contoh: *${p}filter audio on*`,
    `Semua: *${p}filter semua off*`,
  ].join('\n');

  // Tanpa argumen: tampilkan status.
  if (!target) return m.reply(statusText());

  // `semua on|off` menyentuh keenam filter sekaligus.
  if (target === 'semua' || target === 'all') {
    if (choice === null) return m.reply(`Contoh: *${p}filter semua on*`);
    setAllFilters(chatData, choice);
    db.touch();
    return m.reply(`${choice ? '⛔' : '✅'} Semua filter ${choice ? 'diaktifkan' : 'dimatikan'} di grup ini.\n\n${statusText()}`);
  }

  const kind = normalizeKind(target);
  if (!kind) {
    return m.reply(`❌ Filter *${args[0]}* tidak dikenal.\n\n${usage}`);
  }

  // Hanya nama filter tanpa on/off: tanya status satu filter saja.
  if (!String(args[1] ?? '').trim()) {
    const filters = readFilters(chatData);
    const meta = FILTERS[kind];
    return m.reply(
      `${filters[kind] ? '⛔' : '✅'} *${meta.label}* saat ini *${filters[kind] ? 'DIBLOKIR' : 'DIIZINKAN'}* di grup ini.\n\n` +
        `Ubah: *${p}filter ${kind} on|off*`,
    );
  }

  // Ada argumen kedua tapi bukan on/off — salah ketik harus dikatakan, bukan
  // diam-diam ditampilkan sebagai status.
  if (choice === null) {
    throw userError(`Pilihan *${args[1]}* tidak dikenal. Pakai *on* atau *off*.`);
  }

  setFilter(chatData, kind, choice);
  db.touch();

  return m.reply(
    `${choice ? '⛔' : '✅'} Filter *${FILTERS[kind].label}* ${choice ? 'diaktifkan' : 'dimatikan'} di grup ini.\n\n${statusText()}`,
  );
};

handler.help = ['filter'];
handler.tags = ['group'];
handler.command = /^(filter|filtergrup)$/i;
handler.group = true;
handler.admin = true;
handler.limit = false;

export default handler;
