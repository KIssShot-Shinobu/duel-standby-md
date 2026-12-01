import test from 'node:test';
import assert from 'node:assert/strict';

import { clearCache } from '../lib/kurs-source.js';
import { fetchCurrencies, fetchRates } from '../lib/kurs-source.js';
import { getSubscription, subscribe } from '../lib/kurs.js';
import plugin from '../plugins/tools-kurs.js';

// ── Data uji ──────────────────────────────────────────────────────────────

const JID = '628111111111@s.whatsapp.net';
const CHAT_LID = '123456789012345@lid';

const RATES = {
  USD: 0.000054412,
  SGD: 0.000070179,
  EUR: 0.00004966,
  JPY: 0.008681,
  MYR: 0.00022431,
  GBP: 0.000041468,
};

const CURRENCIES = {
  USD: 'United States Dollar',
  SGD: 'Singapore Dollar',
  EUR: 'Euro',
  JPY: 'Japanese Yen',
  MYR: 'Malaysian Ringgit',
  GBP: 'British Pound',
  AUD: 'Australian Dollar',
  IDR: 'Indonesian Rupiah',
};

/** Jawaban `fetchJson` palsu — tanpa jaringan. */
const fakeJson = async (url) => {
  const target = String(url);
  if (target.includes('/currencies')) return CURRENCIES;
  if (target.includes('/latest')) {
    const requested = decodeURIComponent(new URL(target).searchParams.get('to') || '');
    const rates = {};
    for (const code of requested.split(',').filter(Boolean)) {
      if (code in RATES) rates[code] = RATES[code];
    }
    // Perilaku asli: kode tak didukung dibuang diam-diam (SAR tidak ada).
    return { base: 'IDR', date: '2026-11-27', rates };
  }
  throw new Error(`URL tidak dikenal: ${target}`);
};

/**
 * Panaskan cache sumber lebih dulu. Plugin memanggil `fetchRates(...)` tanpa
 * opsi, jadi satu-satunya cara menguji plugin tanpa jaringan adalah mengisi
 * cache lewat parameter `json` milik modul sumber.
 */
async function warmCache() {
  clearCache();
  await fetchCurrencies({ json: fakeJson });
  await fetchRates('IDR', ['USD', 'SGD', 'EUR', 'JPY', 'MYR', 'GBP']);
}

const makeDb = () => ({
  data: { kurs: {}, lidMap: {} },
  touch() {},
  resolveIdentity: (jid) => jid,
});

const callPlugin = async (args, db, { command = 'kurs', isGroup = false, config = {} } = {}) => {
  const replies = [];
  const m = {
    chat: CHAT_LID,
    sender: JID,
    isGroup,
    user: {},
    reply: async (text) => replies.push(text),
  };
  await plugin(m, {
    args,
    command,
    db,
    user: {},
    usedPrefix: '.',
    config,
    conn: { sendMessage: async () => {} },
  });
  return replies;
};

// ── Metadata & command ────────────────────────────────────────────────────

test('command .kurs dan .kurssub terdaftar tanpa menabrak plugin lain', () => {
  assert.equal(plugin.command.test('kurs'), true);
  assert.equal(plugin.command.test('kurssub'), true);
  assert.equal(plugin.command.test('KURS'), true);

  for (const other of ['cuaca', 'cuacasub', 'gempa', 'gempasub', 'sholat', 'menu']) {
    assert.equal(plugin.command.test(other), false, other);
  }
  assert.deepEqual(plugin.tags, ['tools']);
  assert.equal(plugin.limit, false, 'limit dipotong manual');
});

test('.kurs bantu menampilkan bantuan tanpa memanggil API', async () => {
  const replies = await callPlugin(['bantu'], makeDb());
  assert.match(replies[0], /KURS MATA UANG/);
  assert.match(replies[0], /kurssub 07:30/);
});

// ── .kurs ─────────────────────────────────────────────────────────────────

test('.kurs menampilkan tabel bawaan', async () => {
  await warmCache();
  const replies = await callPlugin([], makeDb());

  assert.match(replies[0], /KURS KE RUPIAH/);
  assert.match(replies[0], /USD.*Rp18\.378/);
  assert.match(replies[0], /JPY.*Rp115,194/);
  assert.match(replies[0], /27 Nov 2026/);
});

test('.kurs USD menampilkan satu kurs valuta asing', async () => {
  await warmCache();
  const replies = await callPlugin(['USD'], makeDb());

  assert.match(replies[0], /1 USD = 18\.378 IDR/);
});

test('.kurs 500 USD mengonversi jumlah', async () => {
  await warmCache();
  const replies = await callPlugin(['500', 'USD'], makeDb());

  // 500 / 0,000054412 = 9.189.149,4 rupiah
  assert.match(replies[0], /500 USD = 9\.189\.149 IDR/);
});

test('.kurs 100 USD SGD memakai kurs silang', async () => {
  await warmCache();
  const replies = await callPlugin(['100', 'USD', 'SGD'], makeDb());

  // 100 USD = 1.837.830 rupiah = 128,977 SGD
  assert.match(replies[0], /100 USD = 128,977 SGD/);
});

test('.kurs menerima jumlah bergaya Indonesia', async () => {
  await warmCache();
  const replies = await callPlugin(['1.000', 'USD'], makeDb());
  // 1.000 USD = 18.378.299 rupiah
  assert.match(replies[0], /1\.000 USD = 18\.378\.299 IDR/);
});

test('.kurs daftar menampilkan kode yang didukung', async () => {
  await warmCache();
  const replies = await callPlugin(['daftar'], makeDb());

  assert.match(replies[0], /MATA UANG YANG DIDUKUNG \(8\)/);
  assert.match(replies[0], /USD/);
  assert.match(replies[0], /IDR/);
});

test('.kurs menolak kode yang tidak didukung sumber', async () => {
  await warmCache();
  // SAR tidak ada di daftar ECB — frankfurter membuangnya diam-diam.
  await assert.rejects(
    () => callPlugin(['SAR'], makeDb()),
    (err) => {
      assert.match(err.message, /tidak tersedia pada sumber/);
      return true;
    },
  );
});

test('.kurs menolak kode asal dan tujuan yang sama', async () => {
  const replies = await callPlugin(['USD', 'USD'], makeDb());
  assert.match(replies[0], /asal dan tujuan sama/);
});

test('.kurs menolak kode bukan tiga huruf', async () => {
  const replies = await callPlugin(['DOLLAR'], makeDb());
  assert.match(replies[0], /tidak dikenal/);
  assert.match(replies[0], /daftar/);
});

// ── .kurssub ──────────────────────────────────────────────────────────────

test('.kurssub tanpa argumen menampilkan status/bantuan', async () => {
  const replies = await callPlugin([], makeDb(), { command: 'kurssub' });
  assert.match(replies[0], /KURS MATA UANG/);
});

test('.kurssub 07:30 berlangganan dengan jam dan mata uang bawaan', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(['07:30'], db, { command: 'kurssub' });

  assert.match(replies[0], /Berlangganan kurs harian/);
  const sub = getSubscription(db, JID);
  assert.equal(sub.time, '07:30');
  assert.deepEqual(sub.currencies, ['USD', 'SGD', 'EUR', 'JPY', 'MYR']);
  assert.equal(sub.sendTo, CHAT_LID);
});

test('.kurssub 07:00 USD,EUR memilih mata uang sendiri', async () => {
  await warmCache();
  const db = makeDb();
  await callPlugin(['07:00', 'USD,EUR'], db, { command: 'kurssub' });

  const sub = getSubscription(db, JID);
  assert.equal(sub.time, '07:00');
  assert.deepEqual(sub.currencies, ['USD', 'EUR']);
});

test('.kurssub melewati kode tak didukung tapi tetap menyimpan sisanya', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(['07:00', 'USD,SAR'], db, { command: 'kurssub' });

  assert.deepEqual(getSubscription(db, JID).currencies, ['USD']);
  assert.match(replies[0], /Dilewati/);
  assert.match(replies[0], /SAR/);
});

test('.kurssub menolak kalau semua kode tidak didukung', async () => {
  await warmCache();
  const db = makeDb();
  await assert.rejects(
    () => callPlugin(['07:00', 'SAR,XYZ'], db, { command: 'kurssub' }),
    (err) => {
      assert.match(err.message, /Tidak ada mata uang/);
      return true;
    },
  );
  assert.equal(getSubscription(db, JID), null);
});

test('.kurssub tanpa jam menjelaskan formatnya', async () => {
  await warmCache();
  const replies = await callPlugin(['USD'], makeDb(), { command: 'kurssub' });
  assert.match(replies[0], /Sebutkan jam kirimnya/);
});

test('.kurssub dari grup memperingatkan soal alamat DM', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(['07:00'], db, { command: 'kurssub', isGroup: true });

  assert.match(replies[0], /mendaftar dari grup/);
  assert.equal(getSubscription(db, JID).sendTo, null, 'alamat grup tidak boleh disimpan');
});

test('.kurssub jam mengubah jam kirim', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });

  const replies = await callPlugin(['jam', '06:15'], db, { command: 'kurssub' });
  assert.equal(getSubscription(db, JID).time, '06:15');
  assert.match(replies[0], /Jam kirim diubah/);
});

test('.kurssub mata uang mengubah daftar', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID });

  const replies = await callPlugin(['mata', 'uang', 'GBP,JPY'], db, { command: 'kurssub' });
  assert.deepEqual(getSubscription(db, JID).currencies, ['GBP', 'JPY']);
  assert.match(replies[0], /daftar mata uang diperbarui/i);
});

test('.kurssub stop menghapus langganan', async () => {
  const db = makeDb();
  subscribe(db, JID, { time: '08:00' });

  const replies = await callPlugin(['stop'], db, { command: 'kurssub' });
  assert.match(replies[0], /dihentikan/);
  assert.equal(getSubscription(db, JID), null);
});

test('.kurssub jam tanpa langganan menjelaskan cara daftar', async () => {
  const replies = await callPlugin(['jam', '07:00'], makeDb(), { command: 'kurssub' });
  assert.match(replies[0], /belum berlangganan/);
});

test('.kurssub test mengirim contoh ke DM', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { time: '08:00', sendTo: CHAT_LID, currencies: ['USD', 'EUR'] });

  const sent = [];
  const replies = [];
  const m = { chat: CHAT_LID, sender: JID, isGroup: false, user: {}, reply: async (text) => replies.push(text) };
  await plugin(m, {
    args: ['test'],
    command: 'kurssub',
    db,
    user: {},
    usedPrefix: '.',
    config: {},
    conn: { sendMessage: async (to, payload) => sent.push({ to, text: payload.text }) },
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, CHAT_LID);
  assert.match(sent[0].text, /Uji kirim kurs harian/);
  assert.match(sent[0].text, /USD/);
  assert.match(replies[0], /sudah dikirim/);
});

test('.kurssub test menolak kalau belum berlangganan', async () => {
  const replies = await callPlugin(['test'], makeDb(), { command: 'kurssub' });
  assert.match(replies[0], /belum berlangganan/);
});
