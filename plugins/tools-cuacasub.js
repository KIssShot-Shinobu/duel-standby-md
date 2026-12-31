/**
 * Langganan cuaca harian lewat DM — pola yang sama dengan `.sholat`.
 *
 *   .cuacasub                  -> status langganan
 *   .cuacasub Bandung          -> berlangganan, dikirim tiap hari 06:00
 *   .cuacasub Bandung 05:30    -> berlangganan dengan jam sendiri
 *   .cuacasub jam 06:30        -> ubah jam kirim
 *   .cuacasub test             -> kirim contoh ke DM sekarang
 *   .cuacasub stop             -> berhenti berlangganan
 *
 * Plugin ini hanya mengurus pendaftaran. Pengiriman berkala dilakukan sweep di
 * `main.js` (lihat lib/cuaca-runner.js), sehingga tetap jalan walau user tidak
 * sedang chat.
 */
import {
  DEFAULT_TIME,
  buildDailyText,
  describeSubscription,
  getSubscription,
  normalizeTime,
  sendTargetFor,
  setTime,
  subscribe,
  unsubscribe,
} from '../lib/cuaca-langganan.js';
import { describeAlertState, setAlerts } from '../lib/cuaca-alert.js';
import { fetchForecast, geocodeCity } from '../lib/cuaca.js';
import { consumeLimit } from '../lib/permissions.js';
import { userError } from '../lib/errors.js';

const HELP = [
  '☀️ *LANGGANAN CUACA HARIAN*',
  '',
  'Bot mengirim prakiraan cuaca setiap pagi ke DM, plus peringatan kalau',
  'cuaca berubah (hujan, badai, atau suhu turun drastis).',
  '',
  '• `.cuacasub Bandung` — berlangganan (default 06:00)',
  '• `.cuacasub Bandung 05:30` — pilih jam sendiri',
  '• `.cuacasub jam 06:30` — ubah jam kirim',
  '• `.cuacasub alarm off` — matikan peringatan perubahan',
  '• `.cuacasub test` — kirim contoh sekarang',
  '• `.cuacasub stop` — berhenti berlangganan',
  '',
  'Cek cuaca tanpa berlangganan: `.cuaca Bandung`',
].join('\n');

/** Pertanyaan kota: buang spasi berlebih, batasi panjang. */
const cleanQuery = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60);

function status(m, db, jid) {
  const record = getSubscription(db, jid);
  if (!record) return m.reply(HELP);

  const alamat = record.sendTo
    ? '📬 Dikirim ke chat pribadi ini.'
    : '📬 Alamat DM belum tersimpan — kirim `.cuacasub` dari chat pribadi bot.';

  return m.reply(
    [
      '☀️ *LANGGANAN CUACA HARIAN*',
      '',
      describeSubscription(record),
      describeAlertState(record),
      alamat,
      '',
      '• `.cuacasub jam 06:30` — ubah jam',
      '• `.cuacasub alarm off` — matikan peringatan',
      '• `.cuacasub test` — kirim contoh sekarang',
      '• `.cuacasub stop` — berhenti',
    ].join('\n'),
  );
}

async function preview(m, { conn, db, user, config }, jid) {
  const record = getSubscription(db, jid);
  if (!record) return m.reply('Kamu belum berlangganan.\nContoh: `.cuacasub Bandung`');

  let forecast;
  try {
    forecast = await fetchForecast(record.place);
  } catch {
    throw userError('Data cuaca sedang tidak bisa diambil. Coba lagi nanti.');
  }

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  const to = sendTargetFor(db, record);
  await conn.sendMessage(to, { text: `🧪 *Uji kirim cuaca harian*\n\n${buildDailyText(record, forecast)}` });
  return m.reply(`✅ Contoh sudah dikirim ke \`${to}\`.`);
}

async function daftar(m, { db, user, config }, jid, tokens) {
  // Jam opsional di token terakhir: `.cuacasub Bandung 05:30`
  let time = DEFAULT_TIME;
  let cityTokens = tokens;
  const last = tokens[tokens.length - 1];
  const parsed = tokens.length > 1 ? normalizeTime(last) : null;
  if (parsed) {
    time = parsed;
    cityTokens = tokens.slice(0, -1);
  }

  const query = cleanQuery(cityTokens.join(' '));
  if (!query) return m.reply('Sebutkan kotanya, contoh: `.cuacasub Bandung`');

  let place;
  try {
    place = await geocodeCity(query);
  } catch {
    throw userError('Gagal memeriksa nama kota. Coba lagi sebentar.');
  }
  if (!place) throw userError(`Kota *${query}* tidak ditemukan. Coba nama lain, misalnya *Bandung* atau *Jakarta*.`);

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  // Dari grup jangan simpan alamat grup: pengingatnya nanti masuk ke grup.
  const record = subscribe(db, jid, place, { time, sendTo: m.isGroup ? null : m.chat });
  if (!record) throw userError('Langganan gagal disimpan. Coba lagi.');

  const catatanGrup = m.isGroup
    ? '⚠️ Kamu mendaftar dari grup. Kirim `.cuacasub` di chat pribadi bot supaya alamat DM-nya tersimpan.'
    : '📬 Pengingat dikirim ke chat pribadi ini.';

  return m.reply(
    [
      '✅ *Berlangganan cuaca harian*',
      '',
      describeSubscription(record),
      catatanGrup,
      '',
      'Berhenti kapan saja: `.cuacasub stop`',
    ].join('\n'),
  );
}

const handler = async (m, ctx) => {
  const { args, command, db, usedPrefix } = ctx;
  const jid = db.resolveIdentity(m.sender);
  const tokens = (args || []).map((token) => String(token));
  const head = (tokens[0] || '').toLowerCase();
  const hint = `${usedPrefix}${command}`;

  if (!tokens.length) return status(m, db, jid);

  if (['stop', 'off', 'berhenti', 'batal'].includes(head)) {
    const dihapus = unsubscribe(db, jid);
    return m.reply(dihapus ? '✅ Langganan cuaca harian dihentikan.' : 'ℹ️ Kamu memang belum berlangganan.');
  }

  if (head === 'jam' || head === 'time') {
    const time = normalizeTime(tokens[1]);
    if (!time) return m.reply(`Format jam: *${hint} jam 06:30*`);
    const record = setTime(db, jid, time);
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} Bandung\``);
    return m.reply(`✅ Jam kirim diubah.\n\n${describeSubscription(record)}`);
  }

  if (head === 'test' || head === 'uji') return preview(m, ctx, jid);

  if (['alarm', 'alert', 'peringatan'].includes(head)) {
    const record = getSubscription(db, jid);
    if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} Bandung\``);

    const mode = (tokens[1] || '').toLowerCase();
    // Tanpa argumen: tampilkan status saja, jangan mengubah apa pun.
    if (!mode) return m.reply(`Peringatan perubahan cuaca saat ini: *${record.alerts === false ? 'mati' : 'aktif'}*.\n\nNyalakan: \`${hint} alarm on\`\nMatikan: \`${hint} alarm off\``);

    if (['off', 'mati', '0', 'false'].includes(mode)) {
      setAlerts(db, record, false);
      return m.reply('🔕 Peringatan perubahan cuaca dimatikan. Ringkasan harian tetap dikirim.');
    }
    if (['on', 'nyala', '1', 'true', 'aktif'].includes(mode)) {
      setAlerts(db, record, true);
      return m.reply('🔔 Peringatan perubahan cuaca diaktifkan.');
    }
    return m.reply(`Pilihan tidak dikenal. Pakai \`${hint} alarm on\` atau \`${hint} alarm off\`.`);
  }

  // Sisanya dianggap nama kota (dengan jam opsional di belakang).
  return daftar(m, ctx, jid, tokens);
};

handler.help = ['cuacasub', 'langganancuaca'];
handler.tags = ['tools'];
handler.command = /^(cuacasub|cuacalangganan|langganancuaca)$/i;
// Limit dipotong manual hanya saat benar-benar memakai API (daftar & test).
handler.limit = false;

export default handler;
