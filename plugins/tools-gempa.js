/**
 * Info gempa terkini dari BMKG.
 *
 *   .gempa            -> gempa terbaru (lengkap, termasuk potensi tsunami)
 *   .gempa terkini    -> 15 gempa terakhir M5.0+
 *   .gempa dirasakan  -> 15 gempa terakhir yang dirasakan
 *
 * Perintah ini hanya membaca; peringatan otomatis lewat `.gempasub`.
 */
import { buildQuakeText } from '../lib/gempa.js';
import { fetchFelt, fetchLatest, fetchRecent } from '../lib/gempa-source.js';
import { consumeLimit } from '../lib/permissions.js';
import { userError } from '../lib/errors.js';

const GAGAL = '⚠️ Data gempa BMKG sedang tidak bisa diambil. Coba lagi sebentar lagi.';

/** Daftar ringkas; nomor urut dipakai supaya mudah dibaca di WhatsApp. */
function buildList(title, quakes, { limit = 8, note = '' } = {}) {
  if (!quakes.length) return `${title}\n\nBelum ada data.`;

  const baris = quakes.slice(0, limit).map((quake, index) => {
    const waktu = [quake.local?.tanggal, quake.local?.jam].filter(Boolean).join(', ');
    return [
      `${index + 1}. *M${quake.magnitude.toFixed(1)}* — ${quake.region || 'tanpa keterangan wilayah'}`,
      `   ${waktu}${quake.tsunami ? ' • 🌊 *POTENSI TSUNAMI*' : ''}`,
    ].join('\n');
  });

  const lines = [title, '', ...baris];
  if (note) lines.push('', note);
  lines.push('', 'Detail satu gempa: `.gempa`', 'Langganan peringatan: `.gempasub`');
  return lines.join('\n');
}

const handler = async (m, { args, db, user, config }) => {
  const sub = String(args[0] || '').toLowerCase();

  let teks;
  try {
    if (sub === 'terkini' || sub === 'list') {
      teks = buildList('🌏 *GEMPA TERKINI (M5.0+)*', await fetchRecent(config));
    } else if (sub === 'dirasakan' || sub === 'felt') {
      teks = buildList('💥 *GEMPA DIRASAKAN*', await fetchFelt(config), { limit: 8 });
    } else if (sub) {
      return m.reply(`Pilihan \`${sub}\` tidak dikenal.\n\n• \`.gempa\` — gempa terbaru\n• \`.gempa terkini\` — M5.0+\n• \`.gempa dirasakan\` — yang dirasakan\n• \`.gempasub\` — langganan peringatan`);
    } else {
      const latest = await fetchLatest(config);
      teks = [
        '🌏 *GEMPA TERBARU — BMKG*',
        '',
        buildQuakeText(latest),
        '',
        'Daftar lain: `.gempa terkini` • `.gempa dirasakan`',
        'Langganan peringatan: `.gempasub`',
      ].join('\n');
    }
  } catch {
    throw userError(GAGAL);
  }

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  return m.reply(teks);
};

handler.help = ['gempa'];
handler.tags = ['info'];
handler.command = /^(gempa|earthquake|gempabumi)$/i;
// Limit dipotong manual hanya saat data benar-benar diambil.
handler.limit = false;

export default handler;
