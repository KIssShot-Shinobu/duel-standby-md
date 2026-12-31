/**
 * Langganan peringatan gempa lewat DM.
 *
 *   .gempasub                 -> status + pengaturan sekarang
 *   .gempasub 5.5             -> semua gempa M5.5+, seluruh Indonesia
 *   .gempasub Bandung         -> gempa dalam radius (bawaan 300 km) dari Bandung
 *   .gempasub Bandung 4.5     -> idem, magnitudo minimum 4.5
 *   .gempasub radius 250      -> ubah radius (butuh kota)
 *   .gempasub radius 0        -> hapus batas radius
 *   .gempasub kota Bandung    -> pindah kota acuan
 *   .gempasub pause / lanjut  -> jeda / aktifkan lagi
 *   .gempasub stop            -> berhenti berlangganan
 *
 * Peringatan tsunami selalu dikirim: menembus ambang magnitudo, radius, jam
 * tenang, dan kuota harian. Itu keputusan sadar — pesan itu satu-satunya yang
 * menyangkut nyawa, jadi tidak boleh tertahan oleh pengaturan user.
 */
import {
  describeSubscription,
  getSubscription,
  subscribe,
  unsubscribe,
  updateSubscription,
  validMagnitude,
  validRadius,
} from '../lib/gempa.js';
import { geocodeCity } from '../lib/cuaca.js';
import { consumeLimit } from '../lib/permissions.js';
import { userError } from '../lib/errors.js';

const HELP = [
  '🌏 *LANGGANAN PERINGATAN GEMPA*',
  '',
  'Bot mengirim DM saat BMKG mencatat gempa yang cocok dengan pengaturanmu.',
  '',
  '• `.gempasub 5.5` — semua gempa M5.5+, seluruh Indonesia',
  '• `.gempasub Bandung` — hanya sekitar Bandung (300 km)',
  '• `.gempasub Bandung 4.5` — sekitar Bandung, M4.5+',
  '• `.gempasub radius 250` — ubah radius',
  '• `.gempasub pause` / `.gempasub lanjut` — jeda / aktifkan',
  '• `.gempasub stop` — berhenti',
  '',
  '🌊 Peringatan tsunami selalu dikirim, tanpa melihat pengaturan di atas.',
  '',
  'Lihat gempa terakhir: `.gempa`',
].join('\n');

const GAGAL_LOKASI = '⚠️ Nama kota sedang tidak bisa diperiksa. Coba lagi sebentar lagi.';

/** "5", "5.5", "M5.5" -> angka; selain itu null. */
function parseMagnitude(token) {
  const match = String(token ?? '').trim().match(/^m?\s*(\d+(?:[.,]\d+)?)$/i);
  if (!match) return null;
  return validMagnitude(Number(match[1].replace(',', '.')));
}

/** Token pertama berupa magnitudo, bukan nama kota? */
const looksLikeMagnitude = (token) => parseMagnitude(token) !== null;

function status(m, db, jid) {
  const record = getSubscription(db, jid);
  if (!record) return m.reply(HELP);

  return m.reply(
    [
      '🌏 *LANGGANAN PERINGATAN GEMPA*',
      '',
      describeSubscription(record),
      record.sendTo ? '📬 Dikirim ke chat pribadi ini.' : '📬 Kirim `.gempasub` dari chat pribadi bot agar alamat DM tersimpan.',
      '',
      '• `.gempasub radius 250` — ubah radius',
      '• `.gempasub pause` / `.gempasub lanjut`',
      '• `.gempasub stop`',
    ].join('\n'),
  );
}

/** Ambil koordinat kota; `userError` kalau tidak ditemukan. */
async function cariKota(query) {
  let place;
  try {
    place = await geocodeCity(query);
  } catch {
    throw userError(GAGAL_LOKASI);
  }
  if (!place) {
    throw userError(`Kota *${query}* tidak ditemukan. Coba nama lain, misalnya *Bandung* atau *Jakarta*.`);
  }
  return place;
}

async function daftar(m, { db, config, user }, jid, tokens) {
  // Token magnitudo dan token nama kota dipisah, bukan ditebak dari posisi:
  // "Bandung 4.5" dan "4.5" sama-sama jelas, tapi "kota bandung" harus utuh.
  const magTokens = tokens.filter(looksLikeMagnitude);
  const kataKota = tokens.filter((token) => !looksLikeMagnitude(token));

  if (magTokens.length > 1) {
    return m.reply('Sebutkan satu magnitudo saja.\nContoh: `.gempasub Bandung 4.5`');
  }

  const magnitude = magTokens.length ? parseMagnitude(magTokens[0]) : null;
  const query = kataKota.join(' ').trim();

  if (!query && magnitude === null) {
    return m.reply('Format tidak dikenal.\n\nContoh:\n• `.gempasub 5.5`\n• `.gempasub Bandung`\n• `.gempasub Bandung 4.5`');
  }

  const place = query ? await cariKota(query) : null;

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  const record = subscribe(db, jid, {
    place,
    minMagnitude: magnitude ?? undefined,
    sendTo: m.isGroup ? null : m.chat,
  });
  if (!record) throw userError('Langganan gagal disimpan — periksa magnitudo dan radiusnya.');

  const catatan = m.isGroup
    ? '⚠️ Kamu mendaftar dari grup. Kirim `.gempasub` di chat pribadi bot agar alamat DM tersimpan.'
    : '📬 Peringatan dikirim ke chat pribadi ini.';

  return m.reply(
    [
      '✅ *Berlangganan peringatan gempa*',
      '',
      describeSubscription(record),
      catatan,
      '',
      '🌊 Peringatan tsunami selalu dikirim.',
      'Ubah: `.gempasub radius 250` • Berhenti: `.gempasub stop`',
    ].join('\n'),
  );
}

const handler = async (m, ctx) => {
  const { db, config, args, command, usedPrefix } = ctx;
  const jid = db.resolveIdentity(m.sender);
  const tokens = (args || []).map((token) => String(token));
  const head = (tokens[0] || '').toLowerCase();
  const hint = `${usedPrefix}${command}`;

  if (!tokens.length) return status(m, db, jid);

  if (['stop', 'off', 'berhenti', 'batal'].includes(head)) {
    const dihapus = unsubscribe(db, jid);
    return m.reply(dihapus ? '✅ Langganan peringatan gempa dihentikan.' : 'ℹ️ Kamu memang belum berlangganan.');
  }

  if (['pause', 'jeda', 'lanjut', 'resume', 'on'].includes(head)) {
    const jeda = ['pause', 'jeda'].includes(head);
    const record = updateSubscription(db, jid, { enabled: !jeda });
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} Bandung\``);
    return m.reply(
      jeda
        ? '⏸️ Peringatan gempa dijeda. Peringatan tsunami tetap dikirim.\nAktifkan lagi: `.gempasub lanjut`'
        : '🔔 Peringatan gempa aktif lagi.',
    );
  }

  if (head === 'radius') {
    const radius = validRadius(tokens[1]);
    if (radius === null) return m.reply(`Format radius: \`${hint} radius 250\` (0 = tanpa batas, maks 2000 km)`);
    const record = updateSubscription(db, jid, { radiusKm: radius });
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} Bandung\``);
    if (radius > 0 && !record.place) {
      return m.reply(`Radius ${radius} km disimpan, tapi belum ada kota acuan.\nTetapkan kota: \`${hint} kota Bandung\``);
    }
    return m.reply(`✅ Radius diperbarui.\n\n${describeSubscription(record)}`);
  }

  if (head === 'kota' || head === 'lokasi') {
    const nama = tokens.slice(1).join(' ').trim();
    if (!nama) return m.reply(`Sebutkan kotanya, contoh: \`${hint} kota Bandung\``);
    const place = await cariKota(nama);
    const record = updateSubscription(db, jid, { place });
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} Bandung\``);
    return m.reply(`✅ Kota acuan diperbarui.\n\n${describeSubscription(record)}`);
  }

  if (head === 'nasional' || head === 'semua') {
    const record = updateSubscription(db, jid, { place: null, radiusKm: 0 });
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} 5.5\``);
    return m.reply(`✅ Peringatan untuk seluruh Indonesia (tanpa filter kota).\n\n${describeSubscription(record)}`);
  }

  return daftar(m, ctx, jid, tokens);
};

handler.help = ['gempasub'];
handler.tags = ['info'];
handler.command = /^(gempasub|langgangempa|langganangempa)$/i;
// Limit dipotong manual hanya saat kota perlu diverifikasi ke geocoder.
handler.limit = false;

export default handler;
