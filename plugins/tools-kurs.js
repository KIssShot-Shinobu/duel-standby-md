/**
 * Kurs mata uang terhadap rupiah.
 *
 *   .kurs                    -> tabel mata uang utama
 *   .kurs USD                -> 1 USD berapa rupiah
 *   .kurs 500 USD            -> 500 USD berapa rupiah
 *   .kurs 100 USD SGD        -> konversi antar mata uang asing
 *   .kurs daftar             -> kode yang didukung sumber
 *
 *   .kurssub                 -> status langganan
 *   .kurssub 07:30           -> kirim tiap hari jam 07:30
 *   .kurssub mata uang USD,EUR
 *   .kurssub jam 08:00
 *   .kurssub test            -> kirim contoh ke DM sekarang
 *   .kurssub stop
 *
 * Sumber: frankfurter.app (kurs referensi ECB, tanpa API key). Daftar mata
 * uangnya terbatas ~30 kode dan kode di luar itu dibuang tanpa error, jadi
 * plugin ini memeriksa kode lebih dulu sebelum menyimpan langganan.
 */
import {
  BASE_CURRENCY,
  DEFAULT_CURRENCIES,
  DEFAULT_TIME,
  MAX_CURRENCIES,
  buildConversionText,
  buildRatesText,
  convert,
  describeSubscription,
  getSubscription,
  localDate,
  normalizeCode,
  parseCurrencies,
  resolveCurrencies,
  subscribe,
  unsubscribe,
  updateSubscription,
} from '../lib/kurs.js';
import { fetchCurrencies, fetchRates } from '../lib/kurs-source.js';
import { consumeLimit } from '../lib/permissions.js';
import { normalizeClock } from '../lib/functions.js';
import { userError } from '../lib/errors.js';

const GAGAL = '⚠️ Data kurs sedang tidak bisa diambil. Coba lagi sebentar lagi.';

const HELP = [
  '💱 *KURS MATA UANG*',
  '',
  '• `.kurs` — kurs utama ke rupiah',
  '• `.kurs USD` — 1 USD berapa rupiah',
  '• `.kurs 500 USD` — konversi jumlah',
  '• `.kurs 100 USD SGD` — antar mata uang asing',
  '• `.kurs daftar` — kode yang didukung',
  '',
  'Kirim otomatis tiap hari:',
  '• `.kurssub 07:30` — langganan jam 07:30',
  '• `.kurssub` — status langganan',
  '• `.kurssub stop` — berhenti',
].join('\n');

/** Angka murni dari token (boleh "1.000", "1,5"). */
function parseAmount(token) {
  const raw = String(token ?? '').trim();
  if (!/^\d[\d.,]*$/.test(raw)) return null;
  // "1.000" gaya Indonesia = seribu; "1.5" kemungkinan desimal orang mengetik.
  const cleaned = raw.includes(',')
    ? raw.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(raw)
      ? raw.replace(/\./g, '')
      : raw;
  const value = Number(cleaned);
  return Number.isFinite(value) && value > 0 ? value : null;
}

async function daftarKode(m, { config }) {
  let currencies;
  try {
    currencies = await fetchCurrencies({ timeoutMs: config?.kurs?.timeoutMs ?? 12000 });
  } catch {
    throw userError(GAGAL);
  }

  const codes = Object.keys(currencies).sort();
  const baris = [];
  for (let index = 0; index < codes.length; index += 6) {
    baris.push(codes.slice(index, index + 6).join(' · '));
  }

  return m.reply(
    [
      `💱 *MATA UANG YANG DIDUKUNG (${codes.length})*`,
      '',
      ...baris,
      '',
      `Patokan: ${BASE_CURRENCY}. Contoh: \`.kurs 25 EUR\``,
      'Kode di luar daftar ini tidak tersedia pada sumber data.',
    ].join('\n'),
  );
}

async function tampilKurs(m, ctx) {
  const { config, args, command, usedPrefix, db, user } = ctx;
  const numeric = parseAmount(args[0]);

  // Bentuk 1: `.kurs` — tabel bawaan.
  if (!args.length) {
    let data;
    try {
      data = await fetchRates(BASE_CURRENCY, DEFAULT_CURRENCIES, { timeoutMs: config?.kurs?.timeoutMs ?? 12000 });
    } catch {
      throw userError(GAGAL);
    }

    // Limit dipotong setelah data berhasil diambil: kegagalan API tidak boleh
    // memakan jatah user.
    const limit = consumeLimit(db, user, { limit: 1 }, config);
    if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

    return m.reply(buildRatesText({ date: data.date, rates: data.rates, currencies: DEFAULT_CURRENCIES, localDate: localDate() }));
  }

  // Bentuk 2: `.kurs USD` / `.kurs 500 USD` / `.kurs 100 USD SGD`
  const rest = numeric === null ? [...args] : args.slice(1);
  const amount = numeric ?? 1;

  const from = normalizeCode(rest[0]);
  if (!from) {
    return m.reply(`Kode mata uang tidak dikenal: *${rest[0]}*.\n\nLihat daftar: \`${usedPrefix}${command} daftar\``);
  }
  const to = rest[1] ? normalizeCode(rest[1]) : BASE_CURRENCY;
  if (!to) {
    return m.reply(`Kode mata uang tidak dikenal: *${rest[1]}*.\n\nLihat daftar: \`${usedPrefix}${command} daftar\``);
  }
  if (from === to) return m.reply(`Mata uang asal dan tujuan sama (*${from}*).`);

  // Periksa dukungan kode LEBIH DULU. frankfurter membalas 404 kalau tidak ada
  // satu pun kode yang dikenali, sehingga tanpa pemeriksaan ini user yang salah
  // ketik kode akan melihat "data kurs tidak bisa diambil" — pesan yang salah
  // penyebab.
  let supported;
  try {
    supported = Object.keys(await fetchCurrencies({ timeoutMs: config?.kurs?.timeoutMs ?? 12000 }));
  } catch {
    throw userError(GAGAL);
  }

  const unknown = [from, to].filter((code) => !supported.includes(code));
  if (unknown.length) {
    throw userError(
      `Kode *${[...new Set(unknown)].join(', ')}* tidak tersedia pada sumber kurs.\nLihat daftar: \`${usedPrefix}${command} daftar\``,
    );
  }

  const symbols = [from, to].filter((code) => code !== BASE_CURRENCY);

  let data;
  try {
    data = await fetchRates(BASE_CURRENCY, symbols, { timeoutMs: config?.kurs?.timeoutMs ?? 12000 });
  } catch {
    throw userError(GAGAL);
  }

  const missing = [from, to].filter((code) => code !== BASE_CURRENCY && !(code in data.rates));
  if (missing.length) {
    throw userError(`Kode *${[...new Set(missing)].join(', ')}* tidak tersedia pada sumber kurs.\nLihat daftar: \`${usedPrefix}${command} daftar\``);
  }

  const result = convert(amount, from, to, data.rates, BASE_CURRENCY);
  if (result === null) throw userError(GAGAL);

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  return m.reply(buildConversionText({ amount, from, to, result, date: data.date, localDate: localDate() }));
}

function status(m, db, jid) {
  const record = getSubscription(db, jid);
  if (!record) return m.reply(HELP);

  return m.reply(
    [
      '💱 *LANGGANAN KURS HARIAN*',
      '',
      describeSubscription(record),
      record.sendTo ? '📬 Dikirim ke chat pribadi ini.' : '📬 Kirim `.kurssub` dari chat pribadi bot agar alamat DM tersimpan.',
      '',
      '• `.kurssub jam 07:30` — ubah jam',
      '• `.kurssub mata uang USD,SGD` — ubah daftar',
      '• `.kurssub test` — kirim contoh',
      '• `.kurssub stop`',
    ].join('\n'),
  );
}

async function ujiKirim(m, { conn, db, config, user }, jid) {
  const record = getSubscription(db, jid);
  if (!record) return m.reply('Kamu belum berlangganan.\nContoh: `.kurssub 07:30`');

  let data;
  try {
    data = await fetchRates(BASE_CURRENCY, record.currencies, { timeoutMs: config?.kurs?.timeoutMs ?? 12000 });
  } catch {
    throw userError(GAGAL);
  }

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  const usable = record.currencies.filter((code) => code in data.rates);
  await conn.sendMessage(record.sendTo || jid, {
    text: `🧪 *Uji kirim kurs harian*\n\n${buildRatesText({ date: data.date, rates: data.rates, currencies: usable, localDate: localDate() })}`,
  });
  return m.reply('✅ Contoh sudah dikirim ke DM.');
}

async function daftarLangganan(m, { db, config, user }, jid, tokens) {
  const clock = normalizeClock(tokens[0]);
  if (!clock) {
    return m.reply(
      `Sebutkan jam kirimnya, contoh: \`.kurssub ${DEFAULT_TIME}\`\n\n` +
        'Mata uang khusus: `.kurssub 07:00 USD,EUR`',
    );
  }

  // Token setelah jam dianggap daftar mata uang.
  const requested = parseCurrencies(tokens.slice(1));
  const wanted = requested.length ? requested : DEFAULT_CURRENCIES;

  let supported;
  try {
    supported = Object.keys(await fetchCurrencies({ timeoutMs: config?.kurs?.timeoutMs ?? 12000 }));
  } catch {
    throw userError(GAGAL);
  }

  const { ok, unsupported } = resolveCurrencies(wanted, supported);
  if (!ok.length) {
    throw userError(
      `Tidak ada mata uang yang bisa dipakai dari: ${unsupported.join(', ')}.\nLihat daftar: \`.kurs daftar\``,
    );
  }
  if (ok.length > MAX_CURRENCIES) ok.length = MAX_CURRENCIES;

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  const record = subscribe(db, jid, { time: clock, currencies: ok, sendTo: m.isGroup ? null : m.chat });
  if (!record) throw userError('Langganan gagal disimpan.');

  const catatan = m.isGroup
    ? '⚠️ Kamu mendaftar dari grup. Kirim `.kurssub` di chat pribadi bot agar alamat DM tersimpan.'
    : '📬 Kurs dikirim ke chat pribadi ini.';
  const peringatan = unsupported.length ? [`⚠️ Dilewati (tidak didukung): ${unsupported.join(', ')}`] : [];

  return m.reply(
    [
      '✅ *Berlangganan kurs harian*',
      '',
      describeSubscription(record),
      catatan,
      ...peringatan,
      '',
      'Berhenti kapan saja: `.kurssub stop`',
    ].join('\n'),
  );
}

const handler = async (m, ctx) => {
  const { args, command, db, usedPrefix } = ctx;
  // Kunci langganan memakai identitas yang sudah diselesaikan (LID -> nomor).
  const jid = db.resolveIdentity(m.sender);
  const tokens = (args || []).map((token) => String(token));
  const head = (tokens[0] || '').toLowerCase();
  const hint = `${usedPrefix}${command}`;
  // Perintah bisa datang dengan huruf besar (`.KURSSUB`); bandingkan lowercase.
  const cmd = String(command || '').toLowerCase();

  if (cmd === 'kurssub') {
    if (!tokens.length) return status(m, db, jid);

    if (['stop', 'off', 'berhenti', 'batal'].includes(head)) {
      const dihapus = unsubscribe(db, jid);
      return m.reply(dihapus ? '✅ Langganan kurs harian dihentikan.' : 'ℹ️ Kamu memang belum berlangganan.');
    }

    if (head === 'jam' || head === 'time') {
      const clock = normalizeClock(tokens[1]);
      if (!clock) return m.reply(`Format jam: \`${hint} jam 07:30\``);
      const record = updateSubscription(db, jid, { time: clock });
      if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} 07:30\``);
      return m.reply(`✅ Jam kirim diubah.\n\n${describeSubscription(record)}`);
    }

    if (head === 'mata' || head === 'uang' || head === 'currency' || head === 'matauang') {
      const list = parseCurrencies(tokens.slice(1));
      if (!list.length) return m.reply(`Sebutkan kodenya, contoh: \`${hint} mata uang USD,SGD\``);

      let supported;
      try {
        supported = Object.keys(await fetchCurrencies({ timeoutMs: ctx.config?.kurs?.timeoutMs ?? 12000 }));
      } catch {
        throw userError(GAGAL);
      }
      const { ok, unsupported } = resolveCurrencies(list, supported);
      if (!ok.length) throw userError(`Tidak ada kode yang didukung dari: ${unsupported.join(', ')}`);

      const record = updateSubscription(db, jid, { currencies: ok });
      if (!record) return m.reply(`Kamu belum berlangganan.\nContoh: \`${hint} 07:30\``);
      const peringatan = unsupported.length ? `\n⚠️ Dilewati: ${unsupported.join(', ')}` : '';
      return m.reply(`✅ Daftar mata uang diperbarui.${peringatan}\n\n${describeSubscription(record)}`);
    }

    if (head === 'test' || head === 'uji') return ujiKirim(m, ctx, jid);

    return daftarLangganan(m, ctx, jid, tokens);
  }

  // `.kurs`
  if (head === 'daftar' || head === 'list') return daftarKode(m, ctx);
  if (head === 'bantu' || head === 'help') return m.reply(HELP);

  return tampilKurs(m, ctx);
};

handler.help = ['kurs', 'kurssub'];
handler.tags = ['tools'];
handler.command = /^(kurs|kurssub)$/i;
// Limit dipotong manual: `.kurs daftar` gratis, konversi memakai 1 limit.
handler.limit = false;

export default handler;
