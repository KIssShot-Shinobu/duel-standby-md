import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BASE_CURRENCY,
  DEFAULT_CURRENCIES,
  buildConversionText,
  buildRatesText,
  convert,
  describeSubscription,
  dueState,
  formatAmount,
  formatRateDate,
  freshnessNote,
  getSubscription,
  listActiveSubscriptions,
  localDate,
  markAttempt,
  markSent,
  normalizeCode,
  parseCurrencies,
  planDailySweep,
  resolveCurrencies,
  subscribe,
  unsubscribe,
  updateSubscription,
} from '../lib/kurs.js';
import { runKursSweep, resetReports } from '../lib/kurs-runner.js';

// ── Data uji (bentuk asli frankfurter, diambil 2026-11-27) ────────────────

const JID = '628111111111@s.whatsapp.net';
const CHAT_LID = '123456789012345@lid';

const RATES = {
  USD: 0.000054412,
  SGD: 0.000070179,
  EUR: 0.00004966,
  JPY: 0.008681,
  MYR: 0.00022431,
};

const SNAPSHOT = { base: 'IDR', date: '2026-11-27', rates: RATES, missing: [] };

const makeDb = () => ({
  data: { kurs: {}, lidMap: {} },
  touch() {},
  resolveIdentity: (jid) => jid,
});

/** 08:00 WIB = 01:00 UTC. */
const PAGI = Date.parse('2026-11-27T01:00:00Z');
/** 06:00 WIB = 2026-11-26T23:00Z (belum waktunya). */
const SUBUH = Date.parse('2026-11-26T23:00:00Z');
/** 16:00 WIB — lewat jendela toleransi 240 menit. */
const SORE = Date.parse('2026-11-27T09:00:00Z');

// ── Kode & daftar ─────────────────────────────────────────────────────────

test('normalizeCode menerima tiga huruf saja', () => {
  assert.equal(normalizeCode('usd'), 'USD');
  assert.equal(normalizeCode(' USD '), 'USD');
  assert.equal(normalizeCode('US'), null);
  assert.equal(normalizeCode('USDD'), null);
  assert.equal(normalizeCode(''), null);
  assert.equal(normalizeCode(null), null);
});

test('parseCurrencies memisahkan koma, spasi, dan membuang duplikat', () => {
  assert.deepEqual(parseCurrencies('USD,EUR'), ['USD', 'EUR']);
  assert.deepEqual(parseCurrencies('usd sgd eur'), ['USD', 'SGD', 'EUR']);
  assert.deepEqual(parseCurrencies(['USD', 'USD']), ['USD']);
  assert.deepEqual(parseCurrencies('USD,-,EUR'), ['USD', 'EUR']);
  assert.deepEqual(parseCurrencies(''), []);
});

test('parseCurrencies menerima satu token berisi beberapa kode', () => {
  // Bentuk dari chat: `.kurssub 07:00 USD,EUR` -> argumen ['07:00','USD,EUR']
  // Elemen array berisi koma harus dipecah, bukan dibuang.
  assert.deepEqual(parseCurrencies(['USD,EUR']), ['USD', 'EUR']);
  assert.deepEqual(parseCurrencies(['USD,EUR', 'GBP']), ['USD', 'EUR', 'GBP']);
});

test('parseCurrencies membatasi jumlah kode', () => {
  const many = ['USD', 'EUR', 'SGD', 'JPY', 'MYR', 'GBP', 'AUD', 'CAD', 'CHF', 'CNY'];
  assert.equal(parseCurrencies(many).length, 8);
  assert.equal(parseCurrencies(many, { limit: 3 }).length, 3);
});

test('resolveCurrencies memisahkan kode yang tidak didukung sumber', () => {
  // SAR memang tidak ada di daftar ECB; frankfurter membuangnya tanpa error.
  const supported = ['USD', 'SGD', 'EUR', 'JPY', 'MYR', 'IDR'];
  const { ok, unsupported } = resolveCurrencies(['USD', 'SAR', 'EUR'], supported);

  assert.deepEqual(ok, ['USD', 'EUR']);
  assert.deepEqual(unsupported, ['SAR']);
});

test('resolveCurrencies tanpa daftar menganggap semuanya didukung', () => {
  const { ok, unsupported } = resolveCurrencies(['USD', 'SAR'], null);
  assert.deepEqual(ok, ['USD', 'SAR']);
  assert.deepEqual(unsupported, []);
});

// ── Format angka gaya Indonesia ───────────────────────────────────────────

test('formatAmount memakai titik ribuan dan koma desimal', () => {
  assert.equal(formatAmount(18378), '18.378');
  assert.equal(formatAmount(1234567), '1.234.567');
  assert.equal(formatAmount(2.5), '2,5');
  assert.equal(formatAmount(0), '0');
  assert.equal(formatAmount(0.5), '0,5');
});

test('formatAmount tetap berguna di dua ujung skala kurs', () => {
  // 1 USD = 18.378 rupiah
  assert.equal(formatAmount(1 / RATES.USD), '18.378');
  // 1 rupiah = 0,000054412 USD — tidak boleh jadi "0"
  assert.equal(formatAmount(RATES.USD), '0,000054412');
  // 1 JPY = 115 rupiah
  assert.equal(formatAmount(1 / RATES.JPY), '115,194');
});

test('formatAmount tidak memakai notasi eksponen untuk angka kecil', () => {
  const text = formatAmount(0.0000000123);
  assert.doesNotMatch(text, /e/i);
  assert.match(text, /^0,0+123/);
});

test('formatAmount aman untuk nilai bukan angka', () => {
  assert.equal(formatAmount(undefined), '-');
  assert.equal(formatAmount('abc'), '-');
  assert.equal(formatAmount(NaN), '-');
});

// ── Konversi ──────────────────────────────────────────────────────────────

test('convert dari rupiah ke valuta asing', () => {
  const usd = convert(1_000_000, 'IDR', 'USD', RATES);
  assert.ok(Math.abs(usd - 54.412) < 0.001, `dapat ${usd}`);
});

test('convert dari valuta asing ke rupiah', () => {
  const idr = convert(1, 'USD', 'IDR', RATES);
  assert.ok(Math.abs(idr - 18378.3) < 1, `dapat ${idr}`);
});

test('convert antar dua valuta asing memakai rupiah sebagai perantara', () => {
  const sgd = convert(100, 'USD', 'SGD', RATES);
  // 100 USD = 1.837.830 rupiah = 128,96 SGD
  assert.ok(Math.abs(sgd - 128.96) < 0.1, `dapat ${sgd}`);
});

test('convert menolak mata uang yang tidak ada di tabel', () => {
  assert.equal(convert(1, 'USD', 'SAR', RATES), null);
  assert.equal(convert(1, 'SAR', 'IDR', RATES), null);
  assert.equal(convert('bukan angka', 'USD', 'IDR', RATES), null);
});

// ── Tanggal & kejujuran data ──────────────────────────────────────────────

test('formatRateDate jadi tanggal Indonesia singkat', () => {
  assert.equal(formatRateDate('2026-11-27'), '27 Nov 2026');
  assert.equal(formatRateDate('2026-01-05'), '5 Jan 2026');
  assert.equal(formatRateDate('bukan tanggal'), 'bukan tanggal');
});

test('freshnessNote diam kalau kurs memang hari ini', () => {
  assert.equal(freshnessNote('2026-11-27', '2026-11-27'), '');
});

test('freshnessNote jujur saat kurs bukan hari ini', () => {
  // Akhir pekan: ECB tidak menerbitkan, frankfurter mengembalikan Jumat.
  const note = freshnessNote('2026-11-27', '2026-11-29');
  assert.match(note, /bukan hari ini/);
});

// ── Teks ──────────────────────────────────────────────────────────────────

test('buildRatesText menampilkan 1 unit asing dalam rupiah', () => {
  const text = buildRatesText({ date: SNAPSHOT.date, rates: RATES, localDate: '2026-11-27' });

  assert.match(text, /KURS KE RUPIAH/);
  assert.match(text, /27 Nov 2026/);
  assert.match(text, /\*USD\* \(Dolar AS\): Rp18\.378/);
  assert.match(text, /\*JPY\* \(Yen Jepang\): Rp115,194/);
  assert.doesNotMatch(text, /bukan hari ini/, 'tanggal sama = tanpa catatan');
});

test('buildRatesText menandai kurs basi', () => {
  const text = buildRatesText({ date: '2026-11-27', rates: RATES, localDate: '2026-11-29' });
  assert.match(text, /bukan hari ini/);
});

test('buildRatesText melewati mata uang yang tidak ada di data', () => {
  const text = buildRatesText({ date: '2026-11-27', rates: { USD: RATES.USD }, currencies: ['USD', 'SAR'], localDate: '2026-11-27' });
  assert.match(text, /USD/);
  assert.doesNotMatch(text, /SAR/);
});

test('buildRatesText tetap jujur kalau tidak ada data sama sekali', () => {
  const text = buildRatesText({ date: '', rates: {}, localDate: '2026-11-27' });
  assert.match(text, /tidak tersedia/);
});

test('buildConversionText memuat hasil dan tanggal kurs', () => {
  const text = buildConversionText({ amount: 500, from: 'USD', to: 'IDR', result: 9_189_150, date: '2026-11-27', localDate: '2026-11-27' });
  assert.match(text, /500 USD = 9\.189\.150 IDR/);
  assert.match(text, /27 Nov 2026/);
});

// ── Langganan ─────────────────────────────────────────────────────────────

test('subscribe menyimpan jam, daftar mata uang, dan alamat DM', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '07:30', currencies: ['USD', 'EUR'], sendTo: CHAT_LID });

  assert.equal(sub.time, '07:30');
  assert.deepEqual(sub.currencies, ['USD', 'EUR']);
  assert.equal(sub.sendTo, CHAT_LID);
  assert.equal(sub.enabled, true);
  assert.equal(getSubscription(db, JID), sub);
});

test('subscribe memakai mata uang bawaan kalau tidak dipilih', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  assert.deepEqual(sub.currencies, DEFAULT_CURRENCIES);
});

test('subscribe menolak jam atau daftar yang tidak valid', () => {
  const db = makeDb();
  assert.equal(subscribe(db, JID, { time: '99:99' }), null);
  assert.equal(subscribe(db, JID, { time: '08:00', currencies: [] }), null);
  assert.deepEqual(db.data.kurs, {});
});

test('mendaftar ulang mempertahankan kota DM dan status aktif', () => {
  const db = makeDb();
  const first = subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });
  updateSubscription(db, JID, { time: '09:00' });

  const second = subscribe(db, JID, { time: '10:00' });
  assert.equal(second.time, '10:00');
  assert.equal(second.sendTo, CHAT_LID, 'alamat DM tidak boleh hilang');
  assert.equal(second.createdAt, first.createdAt, 'createdAt dipertahankan');
});

test('updateSubscription mengubah jam dan mereset kiriman hari ini', () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });
  markSent(db, { jid: JID, date: '2026-11-27' });

  const sub = updateSubscription(db, JID, { time: '07:00' });
  assert.equal(sub.time, '07:00');
  assert.deepEqual(sub.sent, { date: '', keys: [] });
});

test('updateSubscription mengubah daftar mata uang', () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });
  const sub = updateSubscription(db, JID, { currencies: 'gbp,aud' });
  assert.deepEqual(sub.currencies, ['GBP', 'AUD']);
});

test('updateSubscription menolak jam tidak valid tanpa mengubah apa pun', () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });
  assert.equal(updateSubscription(db, JID, { time: 'jam tujuh' }), null);
  assert.equal(getSubscription(db, JID).time, '08:00');
});

test('unsubscribe dan listActiveSubscriptions konsisten', () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });
  subscribe(db, '628222222222@s.whatsapp.net', { time: '09:00' });
  updateSubscription(db, '628222222222@s.whatsapp.net', {});

  assert.equal(listActiveSubscriptions(db).length, 2);

  const other = getSubscription(db, '628222222222@s.whatsapp.net');
  other.enabled = false;
  assert.equal(listActiveSubscriptions(db).length, 1);

  assert.equal(unsubscribe(db, JID), true);
  assert.equal(unsubscribe(db, JID), false);
});

// ── Jatuh tempo ───────────────────────────────────────────────────────────

test('dueState: belum jamnya, tepat waktu, dalam toleransi', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });

  assert.equal(dueState(sub, { now: SUBUH }).reason, 'not-yet');
  assert.equal(dueState(sub, { now: PAGI }).due, true);
  assert.equal(dueState(sub, { now: PAGI + 30 * 60_000, graceMinutes: 240 }).due, true);
});

test('dueState: lewat jendela toleransi tidak dikirim', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  assert.equal(dueState(sub, { now: SORE, graceMinutes: 240 }).reason, 'missed');
});

test('dueState: sudah terkirim hari ini tidak diulang, besok boleh lagi', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  markSent(db, { jid: JID, date: localDate(PAGI) });

  assert.equal(dueState(sub, { now: PAGI }).reason, 'already-sent');

  const besok = Date.parse('2026-11-28T01:00:00Z');
  assert.equal(dueState(sub, { now: besok }).due, true);
});

test('dueState: percobaan gagal diberi jeda lalu dibatasi', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  const send = { jid: JID, date: localDate(PAGI) };

  markAttempt(db, send, { now: PAGI });
  assert.equal(dueState(sub, { now: PAGI + 60_000, retryAfterMs: 5 * 60_000 }).reason, 'retry-wait');
  assert.equal(dueState(sub, { now: PAGI + 6 * 60_000, retryAfterMs: 5 * 60_000 }).due, true);

  markAttempt(db, send, { now: PAGI + 6 * 60_000 });
  markAttempt(db, send, { now: PAGI + 12 * 60_000 });
  assert.equal(dueState(sub, { now: PAGI + 20 * 60_000, retryAfterMs: 0, maxAttempts: 3 }).reason, 'attempts-exhausted');
});

test('markSent membersihkan catatan percobaan', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  markAttempt(db, { jid: JID, date: localDate(PAGI) }, { now: PAGI });
  markSent(db, { jid: JID, date: localDate(PAGI) });

  assert.equal(sub.attempts, null);
  assert.equal(sub.sent.date, localDate(PAGI));
});

// ── Rencana sweep ─────────────────────────────────────────────────────────

test('planDailySweep hanya mengirim yang jatuh tempo', () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });

  const pagi = planDailySweep(db, {}, { now: PAGI });
  assert.equal(pagi.sends.length, 1);
  assert.deepEqual(pagi.sends[0].currencies, DEFAULT_CURRENCIES);

  const subuh = planDailySweep(db, {}, { now: SUBUH });
  assert.equal(subuh.sends.length, 0);
  assert.equal(subuh.skipped[0].reason, 'not-yet');
});

test('planDailySweep tidak menandai apa pun (murni)', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  planDailySweep(db, {}, { now: PAGI });
  assert.deepEqual(sub.sent, { date: '', keys: [] });
});

// ── Runner ────────────────────────────────────────────────────────────────

const makeSocket = () => {
  const sent = [];
  return { sent, sendMessage: async (to, payload) => sent.push({ to, text: payload.text }) };
};

test('runner mengirim DM lalu menandai terkirim', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });
  const socket = makeSocket();

  const plan = await runKursSweep(db, {}, socket, { now: PAGI, logger: { warn: () => {} }, fetch: async () => SNAPSHOT });

  assert.equal(plan.sends.length, 1);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].to, CHAT_LID, 'dikirim ke chat LID, bukan nomor');
  assert.match(socket.sent[0].text, /Rp18\.378/);
  assert.equal(getSubscription(db, JID).sent.date, localDate(PAGI));

  // siklus berikutnya tidak mengirim ulang
  await runKursSweep(db, {}, socket, { now: PAGI + 60_000, logger: { warn: () => {} }, fetch: async () => SNAPSHOT });
  assert.equal(socket.sent.length, 1);
});

test('runner mengambil kurs sekali untuk pelanggan dengan daftar sama', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });
  subscribe(db, '628222222222@s.whatsapp.net', { time: '08:00', sendTo: '999@lid' });

  let calls = 0;
  const socket = makeSocket();

  const plan = await runKursSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async () => {
      calls += 1;
      return SNAPSHOT;
    },
  });

  assert.equal(calls, 1, 'dua pelanggan dengan daftar sama = satu request');
  assert.equal(plan.sends.length, 2);
  assert.equal(socket.sent.length, 2);
});

test('runner tidak membuang percobaan saat socket tertutup', async () => {
  resetReports();
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  const socket = makeSocket();
  socket.ws = { isOpen: false };

  await runKursSweep(db, {}, socket, { now: PAGI, logger: { warn: () => {} }, fetch: async () => SNAPSHOT });

  assert.equal(socket.sent.length, 0);
  assert.equal(sub.attempts, null);
  assert.deepEqual(sub.sent, { date: '', keys: [] });
});

test('runner mencatat percobaan saat sumber kurs gagal', async () => {
  resetReports();
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  const socket = makeSocket();
  const warnings = [];

  await runKursSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: (msg) => warnings.push(msg) },
    fetch: async () => {
      throw new Error('API mati');
    },
  });

  assert.equal(socket.sent.length, 0);
  assert.equal(sub.attempts.count, 1);
  assert.equal(sub.sent.date, '');
  assert.match(warnings.join('\n'), /kurs gagal diambil/);
});

test('runner tidak menandai terkirim kalau pengiriman gagal', async () => {
  resetReports();
  const db = makeDb();
  const sub = subscribe(db, JID, { time: '08:00' });
  const socket = {
    sendMessage: async () => {
      throw new Error('Connection Closed');
    },
  };
  const warnings = [];

  const plan = await runKursSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: (msg) => warnings.push(msg) },
    fetch: async () => SNAPSHOT,
  });

  assert.deepEqual(plan.sends, []);
  assert.equal(sub.attempts.count, 1);
  assert.equal(sub.sent.date, '', 'gagal kirim bukan berarti terkirim');
  assert.match(warnings.join('\n'), /gagal \(percobaan ke-1\)/);
});

test('runner melewati kode yang tidak dikembalikan sumber', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', currencies: ['USD', 'SAR'], sendTo: CHAT_LID });
  const socket = makeSocket();

  await runKursSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async () => ({ ...SNAPSHOT, missing: ['SAR'] }),
  });

  assert.equal(socket.sent.length, 1);
  assert.match(socket.sent[0].text, /USD/);
  assert.doesNotMatch(socket.sent[0].text, /SAR/);
});

test('runner melewati pelanggan yang dijeda', async () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });
  updateSubscription(db, JID, {});
  getSubscription(db, JID).enabled = false;

  let calls = 0;
  await runKursSweep(db, {}, makeSocket(), {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async () => {
      calls += 1;
      return SNAPSHOT;
    },
  });

  assert.equal(calls, 0, 'tidak perlu memanggil API kalau tidak ada yang jatuh tempo');
});

test('describeSubscription menjelaskan ketiga keadaan', () => {
  const db = makeDb();
  assert.match(describeSubscription(null), /belum berlangganan/);

  const sub = subscribe(db, JID, { time: '07:30', currencies: ['USD', 'EUR'] });
  assert.match(describeSubscription(sub), /07:30/);
  assert.match(describeSubscription(sub), /USD, EUR/);

  sub.enabled = false;
  assert.match(describeSubscription(sub), /dijeda/);
});

test('BASE_CURRENCY adalah rupiah dan tidak termasuk daftar bawaan', () => {
  assert.equal(BASE_CURRENCY, 'IDR');
  assert.equal(DEFAULT_CURRENCIES.includes('IDR'), false, 'IDR adalah patokan, bukan baris tabel');
});
