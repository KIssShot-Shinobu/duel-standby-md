/**
 * Kurs mata uang — logika MURNI (tanpa jaringan, tanpa jam sistem).
 *
 * Sumber angka ada di `lib/kurs-source.js` (frankfurter/ECB, tanpa API key).
 * Pengiriman DM harian ada di `lib/kurs-runner.js`. Semua masukan waktu lewat
 * argumen (`now`, `time`) supaya bisa diuji tanpa menunggu jam nyata.
 *
 * Bentuk data dari frankfurter: `{ base: 'IDR', date: '2026-11-27',
 * rates: { USD: 0.000054412, ... } }` — `rates[X]` = nilai **1 base** dalam X.
 * Artinya 1 USD = 1 / rates.USD rupiah. Semua konversi di sini menghormati
 * arah itu; membaliknya diam-diam akan menghasilkan angka yang salah 10^8.
 *
 * Catatan penting: frankfurter **membuang mata uang yang tidak didukung tanpa
 * error** (SAR tidak ada di daftar ECB). Karena itu `resolveCurrencies` wajib
 * dipanggil sebelum mengirim apa pun — lebih baik menolak satu kode daripada
 * menampilkan tabel yang bolong tanpa penjelasan.
 */

import { localDayParts, normalizeClock, resolveSendTo } from './functions.js';

/** Mata uang yang ditampilkan saat user tidak memilih. */
export const DEFAULT_CURRENCIES = ['USD', 'SGD', 'EUR', 'JPY', 'MYR'];

/** Rupiah sebagai patokan: user Indonesia berpikir dalam IDR. */
export const BASE_CURRENCY = 'IDR';

export const DEFAULT_TIME = '08:00';

/** Batas jumlah mata uang per langganan — menjaga pesan tetap terbaca. */
export const MAX_CURRENCIES = 8;

/** Nama Indonesia untuk kode yang lazim dipakai. */
export const CURRENCY_LABELS = {
  USD: 'Dolar AS',
  SGD: 'Dolar Singapura',
  EUR: 'Euro',
  JPY: 'Yen Jepang',
  MYR: 'Ringgit Malaysia',
  GBP: 'Poundsterling',
  AUD: 'Dolar Australia',
  CAD: 'Dolar Kanada',
  CHF: 'Franc Swiss',
  CNY: 'Yuan China',
  HKD: 'Dolar Hong Kong',
  INR: 'Rupee India',
  KRW: 'Won Korea',
  THB: 'Baht Thailand',
  PHP: 'Peso Filipina',
  IDR: 'Rupiah',
};

/** Kode tiga huruf; selain itu tidak mungkin kode mata uang. */
export function normalizeCode(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** "USD,EUR" atau ['USD,EUR'] atau ['USD','EUR'] -> ['USD','EUR'] tanpa duplikat. */
export function parseCurrencies(input, { limit = MAX_CURRENCIES } = {}) {
  // Elemen array bisa berisi beberapa kode sekaligus (`.kurssub 07:00 USD,EUR`
  // sampai sebagai satu token). Tanpa `join`, token itu dibuang sebagai kode
  // tidak valid dan pemanggil diam-diam memakai daftar bawaan.
  const raw = (Array.isArray(input) ? input.join(',') : String(input ?? '')).split(/[\s,]+/);
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    const code = normalizeCode(item);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
    if (result.length >= limit) break;
  }
  return result;
}

/**
 * Pisahkan kode yang didukung sumber dari yang tidak.
 *
 * @param {string[]} codes
 * @param {string[]|null} supported daftar dari `/currencies`; `null` = belum diketahui
 * @returns {{ok: string[], unsupported: string[]}}
 */
export function resolveCurrencies(codes, supported) {
  const list = Array.isArray(supported) ? new Set(supported.map((code) => String(code).toUpperCase())) : null;
  const ok = [];
  const unsupported = [];
  for (const code of codes || []) {
    if (!list || list.has(code)) ok.push(code);
    else unsupported.push(code);
  }
  return { ok, unsupported };
}

/**
 * Format angka gaya Indonesia: ribuan '.', desimal ','.
 *
 * Dua aturan, bukan satu, karena dua ujung skala kurs butuh presisi berbeda:
 * nominal besar (rupiah) dibulatkan ke satuan — sen rupiah tidak berguna —
 * sedangkan nominal kecil (1 rupiah dalam dolar) butuh angka penting.
 * `toPrecision` saja tidak cukup: 1.234.567 akan jadi "1,23457e+6".
 */
export function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';

  const abs = Math.abs(number);
  if (abs === 0) return '0';

  let text;
  if (abs >= 1000) {
    text = number.toFixed(0);
  } else if (abs >= 1e-6) {
    text = number.toPrecision(6);
  } else {
    // Sangat kecil: toPrecision akan beralih ke notasi eksponen.
    text = number.toFixed(12);
  }

  let sign = '';
  if (text.startsWith('-')) {
    sign = '-';
    text = text.slice(1);
  }

  const [whole, fraction = ''] = text.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${grouped}${trimmed ? `,${trimmed}` : ''}`;
}

/**
 * Konversi antar mata uang memakai tabel `rates` terhadap satu base.
 *
 * @param {number} amount
 * @param {string} from
 * @param {string} to
 * @param {object} rates `{ USD: 0.0000544, ... }` (tanpa base, base dianggap 1)
 * @param {string} base
 * @returns {number|null} `null` kalau salah satu mata uang tidak ada di tabel
 */
export function convert(amount, from, to, rates, base = BASE_CURRENCY) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;

  const rateOf = (code) => {
    if (code === base) return 1;
    const rate = Number(rates?.[code]);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  };

  const fromRate = rateOf(from);
  const toRate = rateOf(to);
  if (fromRate === null || toRate === null) return null;

  // amount(from) -> base -> to
  return (value / fromRate) * toRate;
}

/** Tanggal kurs dalam bentuk ramah: '2026-11-27' -> '27 Nov 2026'. */
export function formatRateDate(date) {
  const match = String(date ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(date ?? '');
  const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${Number(match[3])} ${bulan[Number(match[2]) - 1] || match[2]} ${match[1]}`;
}

/* ── Teks ───────────────────────────────────────────────────────────────── */

/**
 * Catatan kejujuran soal tanggal kurs.
 *
 * ECB tidak menerbitkan kurs pada akhir pekan/libur; frankfurter mengembalikan
 * kurs terakhir yang ada. Menampilkan tanggalnya begitu saja membuat user
 * mengira itu kurs hari ini.
 */
export function freshnessNote(rateDate, localDate) {
  if (!rateDate || !localDate) return '';
  if (rateDate === localDate) return '';
  return `ℹ️ Kurs terakhir yang tersedia (${rateDate < localDate ? 'bukan hari ini — akhir pekan/libur' : 'tanggal berbeda'}).`;
}

/** Tabel kurs: 1 unit mata uang asing = berapa rupiah. */
export function buildRatesText({ date, rates, base = BASE_CURRENCY, currencies = DEFAULT_CURRENCIES, localDate } = {}) {
  const lines = ['💱 *KURS KE RUPIAH*', `📅 Kurs per ${formatRateDate(date)}`, ''];

  for (const code of currencies) {
    const rate = Number(rates?.[code]);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    const idr = 1 / rate;
    const label = CURRENCY_LABELS[code] ? ` (${CURRENCY_LABELS[code]})` : '';
    lines.push(`• *${code}*${label}: Rp${formatAmount(idr)}`);
  }

  if (lines.length === 3) lines.push('_Data kurs tidak tersedia._');

  const note = freshnessNote(date, localDate);
  if (note) lines.push('', note);
  lines.push('', 'Konversi jumlah: `.kurs 100 USD`', 'Langganan tiap hari: `.kurssub`');
  return lines.join('\n');
}

/** Hasil satu konversi. */
export function buildConversionText({ amount, from, to, result, date, localDate } = {}) {
  const lines = [
    `💱 *${formatAmount(amount)} ${from} = ${formatAmount(result)} ${to}*`,
    `📅 Kurs per ${formatRateDate(date)}`,
  ];
  const note = freshnessNote(date, localDate);
  if (note) lines.push('', note);
  return lines.join('\n');
}

/** Ringkasan langganan untuk `.kurssub`. */
export function describeSubscription(sub) {
  if (!sub) return 'Kamu belum berlangganan kurs harian.';
  return [
    `⏰ Setiap hari ${sub.time}`,
    `💱 ${(sub.currencies || []).join(', ')} → ${BASE_CURRENCY}`,
    sub.enabled === false ? '🔕 Langganan: dijeda' : '🔔 Langganan: aktif',
  ].join('\n');
}

/* ── Langganan (koleksi `db.data.kurs`) ─────────────────────────────────── */

/**
 * Simpan langganan kurs harian. Satu user = satu jadwal; mendaftar ulang menimpa.
 *
 * `jid` = identitas (hasil penyelesaian LID -> nomor), `sendTo` = alamat DM yang
 * WhatsApp pakai (biasanya `…@lid`). Dipisah karena kiriman dingin ke nomor
 * tidak terantar sejak WhatsApp memakai LID.
 */
export function subscribe(db, jid, { time = DEFAULT_TIME, currencies, sendTo = null, now = Date.now() } = {}) {
  const clock = normalizeClock(time);
  if (!clock) return null;

  const list = parseCurrencies(currencies === undefined ? DEFAULT_CURRENCIES : currencies);
  if (!list.length) return null;

  if (!db.data.kurs) db.data.kurs = {};
  const previous = db.data.kurs[jid];

  const record = {
    jid,
    sendTo: sendTo || previous?.sendTo || null,
    time: clock,
    currencies: list,
    enabled: previous ? previous.enabled !== false : true,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    sent: { date: '', keys: [] },
    attempts: null,
  };

  db.data.kurs[jid] = record;
  db.touch?.();
  return record;
}

export function unsubscribe(db, jid) {
  if (!db.data?.kurs?.[jid]) return false;
  delete db.data.kurs[jid];
  db.touch?.();
  return true;
}

export function getSubscription(db, jid) {
  return db.data?.kurs?.[jid] ?? null;
}

export function listActiveSubscriptions(db) {
  return Object.values(db.data?.kurs || {}).filter((sub) => sub?.enabled);
}

/** Ubah satu bagian langganan tanpa mendaftar ulang. @returns {object|null} */
export function updateSubscription(db, jid, patch = {}, { now = Date.now() } = {}) {
  const sub = getSubscription(db, jid);
  if (!sub) return null;

  if (patch.time !== undefined) {
    const clock = normalizeClock(patch.time);
    if (!clock) return null;
    sub.time = clock;
    // Jam berubah: kiriman hari ini dihitung ulang.
    sub.sent = { date: '', keys: [] };
    sub.attempts = null;
  }
  if (patch.currencies !== undefined) {
    const list = parseCurrencies(patch.currencies);
    if (!list.length) return null;
    sub.currencies = list;
  }

  sub.updatedAt = now;
  db.touch?.();
  return sub;
}

/* ── Jatuh tempo & penandaan ────────────────────────────────────────────── */

const DAILY_KEY = 'harian';
const TIMEZONE = 'Asia/Jakarta';

function attemptsOf(sub, date) {
  const attempt = sub?.attempts;
  if (!attempt || attempt.date !== date || attempt.key !== DAILY_KEY) return { count: 0, lastAt: 0 };
  return {
    count: Math.max(0, Number(attempt.count) || 0),
    lastAt: Math.max(0, Number(attempt.lastAt) || 0),
  };
}

/**
 * Apakah langganan ini harus dikirimi sekarang?
 *
 * Jatuh tempo bila jam kirim sudah lewat DAN masih di dalam `graceMinutes`.
 * Di luar jendela berarti bot sempat mati — kurs kemarin tidak perlu dikirim
 * sekarang. Yang sudah terkirim hari ini tidak diulang.
 *
 * @returns {{due: boolean, reason: string, date: string}}
 */
export function dueState(sub, { now = Date.now(), graceMinutes = 240, retryAfterMs = 0, maxAttempts = Infinity } = {}) {
  const clock = normalizeClock(sub?.time);
  if (!clock) return { due: false, reason: 'invalid-time', date: '' };

  const [hour, minute] = clock.split(':').map(Number);
  const { date, minutes } = localDayParts(new Date(now), TIMEZONE);

  const alreadySent = sub.sent?.date === date ? sub.sent.keys || [] : [];
  if (alreadySent.includes(DAILY_KEY)) return { due: false, reason: 'already-sent', date };

  const elapsed = minutes - (hour * 60 + minute);
  if (elapsed < 0) return { due: false, reason: 'not-yet', date };
  if (elapsed > graceMinutes) return { due: false, reason: 'missed', date };

  const tried = attemptsOf(sub, date);
  if (tried.count >= maxAttempts) return { due: false, reason: 'attempts-exhausted', date };
  if (tried.lastAt && now - tried.lastAt < retryAfterMs) return { due: false, reason: 'retry-wait', date };

  return { due: true, reason: 'due', date };
}

/**
 * Hitung siapa yang perlu dikirimi sekarang.
 *
 * Murni: tidak memanggil jaringan dan **tidak menandai apa pun** — penandaan
 * dilakukan runner hanya setelah DM benar-benar terkirim.
 */
export function planDailySweep(db, config, { now = Date.now() } = {}) {
  const sends = [];
  const skipped = [];
  const graceMinutes = config?.kurs?.graceMinutes ?? 240;
  const retryAfterMs = config?.kurs?.retryAfterMs ?? 5 * 60 * 1000;
  const maxAttempts = config?.kurs?.maxAttempts ?? 3;

  for (const sub of listActiveSubscriptions(db)) {
    const state = dueState(sub, { now, graceMinutes, retryAfterMs, maxAttempts });
    if (!state.due) {
      skipped.push({ jid: sub.jid, reason: state.reason });
      continue;
    }
    sends.push({
      jid: sub.jid,
      // Alamat kirim dipisah dari identitas: kunci record tetap `jid`, sedangkan
      // DM dikirim ke `to` (biasanya `…@lid`). Kiriman ke nomor tidak terantar
      // sejak WhatsApp memakai LID.
      to: resolveSendTo(db, sub),
      date: state.date,
      time: sub.time,
      currencies: sub.currencies || DEFAULT_CURRENCIES,
    });
  }

  return { sends, skipped };
}

export function markSent(db, send) {
  const sub = db.data?.kurs?.[send?.jid];
  if (!sub) return false;

  if (sub.sent?.date !== send.date || !Array.isArray(sub.sent?.keys)) {
    sub.sent = { date: send.date, keys: [] };
  }
  if (!sub.sent.keys.includes(DAILY_KEY)) sub.sent.keys.push(DAILY_KEY);
  sub.attempts = null;

  db.touch?.();
  return true;
}

export function markAttempt(db, send, { now = Date.now() } = {}) {
  const sub = db.data?.kurs?.[send?.jid];
  if (!sub) return 0;

  const count = attemptsOf(sub, send.date).count + 1;
  sub.attempts = { date: send.date, key: DAILY_KEY, count, lastAt: now };
  db.touch?.();
  return count;
}

/** Tanggal lokal pelanggan — dipakai untuk menandai kurs "bukan hari ini". */
export function localDate(now = Date.now()) {
  return localDayParts(new Date(now), TIMEZONE).date;
}

export default {
  DEFAULT_CURRENCIES,
  BASE_CURRENCY,
  DEFAULT_TIME,
  MAX_CURRENCIES,
  normalizeCode,
  parseCurrencies,
  resolveCurrencies,
  formatAmount,
  convert,
  formatRateDate,
  freshnessNote,
  buildRatesText,
  buildConversionText,
  describeSubscription,
  subscribe,
  unsubscribe,
  getSubscription,
  listActiveSubscriptions,
  updateSubscription,
  dueState,
  planDailySweep,
  markSent,
  markAttempt,
  localDate,
};
