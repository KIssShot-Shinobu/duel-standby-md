import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDailyText,
  describeSubscription,
  dueState,
  getSubscription,
  localParts,
  markAttempt,
  markSent,
  minutesOf,
  normalizeTime,
  planDailySweep,
  sendTargetFor,
  setTime,
  subscribe,
  unsubscribe,
} from '../lib/cuaca-langganan.js';
import { runCuacaSweep } from '../lib/cuaca-runner.js';
import { setAlerts } from '../lib/cuaca-alert.js';
import plugin from '../plugins/tools-cuacasub.js';

// ── Data uji ──────────────────────────────────────────────────────────────

const JID = '628111111111@s.whatsapp.net';
const CHAT_LID = '123456789012345@lid';

const PLACE = {
  name: 'Bandung',
  region: 'Jawa Barat',
  country: 'Indonesia',
  latitude: -6.9175,
  longitude: 107.6191,
  timezone: 'Asia/Jakarta',
};

const FORECAST = {
  timezone: 'Asia/Jakarta',
  current: {
    time: '2026-11-27T07:00',
    temperature_2m: 24.2,
    relative_humidity_2m: 80,
    apparent_temperature: 26.1,
    weather_code: 3,
    wind_speed_10m: 4.4,
    is_day: 1,
  },
  daily: {
    time: ['2026-11-27', '2026-11-28', '2026-11-29'],
    weather_code: [3, 61, 1],
    temperature_2m_max: [29.0, 30.1, 31.2],
    temperature_2m_min: [21.0, 21.5, 22.0],
    precipitation_probability_max: [70, 80, 20],
  },
};

/** 07:00 waktu Jakarta. */
const PAGI = Date.parse('2026-11-27T00:00:00Z');
/** 05:00 waktu Jakarta (belum waktunya). */
const SUBUH = Date.parse('2026-11-26T22:00:00Z');
/** 10:00 waktu Jakarta (lewat jendela toleransi). */
const SIANG = Date.parse('2026-11-27T03:00:00Z');

function makeDb() {
  return {
    data: { cuaca: {}, lidMap: {} },
    touches: 0,
    touch() {
      this.touches += 1;
    },
    resolveIdentity(jid) {
      return jid;
    },
  };
}

const subscribeDefault = (db, overrides = {}) => subscribe(db, JID, PLACE, { time: '06:00', sendTo: CHAT_LID, ...overrides });

// ── Jam ───────────────────────────────────────────────────────────────────

test('normalizeTime menerima beberapa bentuk dan menolak yang tidak valid', () => {
  assert.equal(normalizeTime('6:30'), '06:30');
  assert.equal(normalizeTime('06.30'), '06:30');
  assert.equal(normalizeTime(' 6 : 5 '), '06:05');
  assert.equal(normalizeTime('23:59'), '23:59');
  assert.equal(normalizeTime('24:00'), null);
  assert.equal(normalizeTime('06:60'), null);
  assert.equal(normalizeTime('30'), null);
  assert.equal(normalizeTime('jam enam'), null);
});

test('minutesOf menghitung menit sejak tengah malam', () => {
  assert.equal(minutesOf('00:00'), 0);
  assert.equal(minutesOf('06:30'), 390);
  assert.equal(minutesOf('23:59'), 1439);
  assert.equal(minutesOf('salah'), null);
});

test('localParts memakai zona waktu kota, bukan zona server', () => {
  const jakarta = localParts(new Date(PAGI), 'Asia/Jakarta');
  assert.deepEqual(jakarta, { date: '2026-11-27', minutes: 7 * 60 });

  const jayapura = localParts(new Date(PAGI), 'Asia/Jayapura');
  assert.equal(jayapura.minutes, 9 * 60);
});

// ── Langganan ─────────────────────────────────────────────────────────────

test('subscribe menyimpan kota, jam, dan alamat DM', () => {
  const db = makeDb();
  const record = subscribeDefault(db);

  assert.equal(record.time, '06:00');
  assert.equal(record.place.name, 'Bandung');
  assert.equal(record.sendTo, CHAT_LID);
  assert.equal(getSubscription(db, JID), record);
  assert.equal(db.touches, 1);
});

test('subscribe menolak jam atau koordinat yang tidak valid', () => {
  const db = makeDb();
  assert.equal(subscribe(db, JID, PLACE, { time: '99:99' }), null);
  assert.equal(subscribe(db, JID, { name: 'X' }, { time: '06:00' }), null);
  assert.deepEqual(db.data.cuaca, {});
});

test('mendaftar ulang menimpa kota dan mereset status kirim', () => {
  const db = makeDb();
  subscribeDefault(db);
  markSent(db, { jid: JID, date: '2026-11-27' });

  const record = subscribeDefault(db, { time: '05:00' });
  assert.equal(record.time, '05:00');
  assert.deepEqual(record.sent, { date: '', keys: [] });
});

test('unsubscribe mengembalikan true sekali lalu false', () => {
  const db = makeDb();
  subscribeDefault(db);

  assert.equal(unsubscribe(db, JID), true);
  assert.equal(getSubscription(db, JID), null);
  assert.equal(unsubscribe(db, JID), false);
});

test('setTime mengubah jam, mereset kiriman hari ini, dan menolak non-pelanggan', () => {
  const db = makeDb();
  subscribeDefault(db);
  markSent(db, { jid: JID, date: '2026-11-27' });

  const record = setTime(db, JID, '05:15');
  assert.equal(record.time, '05:15');
  assert.deepEqual(record.sent, { date: '', keys: [] });

  assert.equal(setTime(db, 'lain@s.whatsapp.net', '05:15'), null);
  assert.equal(setTime(db, JID, '25:00'), null);
});

test('sendTargetFor mengutamakan sendTo lalu lidMap', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  assert.equal(sendTargetFor(db, sub), CHAT_LID);

  const lama = { jid: JID, sendTo: null };
  assert.equal(sendTargetFor(db, lama), JID, 'tanpa lidMap jatuh ke jid');

  db.data.lidMap = { '999@lid': JID };
  assert.equal(sendTargetFor(db, lama), '999@lid');
});

// ── Jatuh tempo ───────────────────────────────────────────────────────────

test('dueState: belum waktunya, tepat waktu, dan masih dalam toleransi', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);

  assert.equal(dueState(sub, { now: SUBUH }).reason, 'not-yet');
  assert.equal(dueState(sub, { now: PAGI }).due, true);
  // tepat di batas toleransi (07:30 = 90 menit setelah 06:00) masih dikirim
  assert.equal(dueState(sub, { now: Date.parse('2026-11-27T00:30:00Z'), graceMinutes: 90 }).due, true);
});

test('dueState: lewat jendela toleransi tidak dikirim (cuaca basi)', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  assert.equal(dueState(sub, { now: SIANG, graceMinutes: 90 }).reason, 'missed');
});

test('dueState: sudah terkirim hari ini tidak diulang', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  markSent(db, { jid: JID, date: '2026-11-27' });

  assert.equal(dueState(sub, { now: PAGI }).reason, 'already-sent');
  // hari berikutnya boleh lagi
  assert.equal(dueState(sub, { now: Date.parse('2026-11-28T00:00:00Z') }).due, true);
});

test('dueState: percobaan gagal diberi jeda lalu dibatasi', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  const send = { jid: JID, date: '2026-11-27' };

  markAttempt(db, send, { now: PAGI });
  assert.equal(dueState(sub, { now: PAGI + 60_000, retryAfterMs: 5 * 60_000 }).reason, 'retry-wait');
  assert.equal(dueState(sub, { now: PAGI + 6 * 60_000, retryAfterMs: 5 * 60_000 }).due, true);

  markAttempt(db, send, { now: PAGI + 6 * 60_000 });
  markAttempt(db, send, { now: PAGI + 12 * 60_000 });
  assert.equal(dueState(sub, { now: PAGI + 18 * 60_000, retryAfterMs: 0, maxAttempts: 3 }).reason, 'attempts-exhausted');
});

test('markSent membersihkan catatan percobaan yang gagal', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  markAttempt(db, { jid: JID, date: '2026-11-27' }, { now: PAGI });
  markSent(db, { jid: JID, date: '2026-11-27' });

  assert.equal(sub.attempts, null);
  assert.deepEqual(sub.sent, { date: '2026-11-27', keys: ['harian'] });
});

// ── Rencana sweep ─────────────────────────────────────────────────────────

test('planDailySweep hanya mengirim yang jatuh tempo', () => {
  const db = makeDb();
  subscribeDefault(db);

  // 06:00 jatuh tempo pada 07:00
  const pagi = planDailySweep(db, {}, { now: PAGI });
  assert.equal(pagi.sends.length, 1);
  assert.equal(pagi.sends[0].to, CHAT_LID);
  assert.equal(pagi.sends[0].date, '2026-11-27');
  assert.equal(pagi.sends[0].place.name, 'Bandung');

  // sebelum jam kirim tidak ada yang dikirim
  const subuh = planDailySweep(db, {}, { now: SUBUH });
  assert.equal(subuh.sends.length, 0);
  assert.equal(subuh.skipped[0].reason, 'not-yet');
});

test('planDailySweep tidak menandai apa pun (murni)', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  planDailySweep(db, {}, { now: PAGI });
  assert.deepEqual(sub.sent, { date: '', keys: [] });
  assert.equal(sub.attempts, null);
});

// ── Runner ────────────────────────────────────────────────────────────────

const makeSocket = (overrides = {}) => {
  const sent = [];
  return {
    sent,
    sendMessage: async (to, payload) => {
      sent.push({ to, text: payload.text });
    },
    ...overrides,
  };
};

test('runner mengirim DM lalu menandai terkirim', async () => {
  const db = makeDb();
  subscribeDefault(db);
  const socket = makeSocket();
  const warnings = [];

  const plan = await runCuacaSweep(db, {}, socket, { now: PAGI, logger: { warn: (msg) => warnings.push(msg) }, fetch: async () => FORECAST });

  assert.equal(plan.sends.length, 1);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].to, CHAT_LID);
  assert.match(socket.sent[0].text, /CUACA HARIAN — Bandung/);
  assert.match(socket.sent[0].text, /24°C/);
  assert.equal(getSubscription(db, JID).sent.date, '2026-11-27');
  assert.deepEqual(warnings, []);

  // siklus berikutnya tidak mengirim ulang
  await runCuacaSweep(db, {}, socket, { now: PAGI + 60_000, logger: { warn: () => {} }, fetch: async () => FORECAST });
  assert.equal(socket.sent.length, 1);
});

test('runner tidak menghabiskan percobaan saat socket tertutup', async () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  const socket = makeSocket({ ws: { isOpen: false } });

  await runCuacaSweep(db, {}, socket, { now: PAGI, logger: { warn: () => {} }, fetch: async () => FORECAST });

  assert.equal(socket.sent.length, 0);
  assert.equal(sub.attempts, null, 'percobaan tidak boleh dihitung saat offline');
  assert.deepEqual(sub.sent, { date: '', keys: [] });
});

test('runner mencatat percobaan saat prakiraan gagal diambil', async () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  const socket = makeSocket();
  const warnings = [];

  await runCuacaSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: (msg) => warnings.push(msg) },
    fetch: async () => {
      throw new Error('API mati');
    },
  });

  assert.equal(socket.sent.length, 0);
  assert.equal(sub.attempts.count, 1);
  assert.equal(sub.sent.date, '');
  assert.match(warnings[0], /prakiraan Bandung gagal \(percobaan ke-1\)/);
});

test('runner mengulang kirim setelah jeda, lalu berhenti di batas percobaan', async () => {
  const db = makeDb();
  subscribeDefault(db);
  const socket = makeSocket({
    sendMessage: async () => {
      throw new Error('nomor tidak bisa dihubungi');
    },
  });

  const run = (now) => runCuacaSweep(db, {}, socket, { now, logger: { warn: () => {} }, fetch: async () => FORECAST });

  await run(PAGI);
  await run(PAGI + 60_000); // masih jeda 5 menit -> tidak dicoba
  assert.equal(getSubscription(db, JID).attempts.count, 1);

  await run(PAGI + 6 * 60_000);
  await run(PAGI + 12 * 60_000);
  assert.equal(getSubscription(db, JID).attempts.count, 3, 'berhenti setelah 3 percobaan');

  await run(PAGI + 20 * 60_000);
  assert.equal(getSubscription(db, JID).attempts.count, 3);
});

// ── Teks & plugin ─────────────────────────────────────────────────────────

test('buildDailyText memuat judul, jam, dan isi prakiraan', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  const text = buildDailyText(sub, FORECAST);

  assert.match(text, /CUACA HARIAN — Bandung/);
  assert.match(text, /Jadwal kirim 06:00/);
  assert.match(text, /24°C/);
  assert.match(text, /Mendung/);
  assert.match(text, /Sumber: Open-Meteo/);
  // judul "CUACA — Bandung" dari buildCuacaText tidak boleh muncul dua kali
  assert.doesNotMatch(text, /\*CUACA — /);
});

test('describeSubscription menyebut kota dan zona waktu', () => {
  const db = makeDb();
  const sub = subscribeDefault(db);
  const text = describeSubscription(sub);
  assert.match(text, /Bandung, Jawa Barat, Indonesia/);
  assert.match(text, /06:00 \(Asia\/Jakarta\)/);
  assert.match(describeSubscription(null), /belum berlangganan/);
});

test('plugin memakai command sendiri tanpa menabrak .cuaca', () => {
  for (const command of ['cuacasub', 'langganancuaca', 'cuacalangganan']) {
    assert.equal(plugin.command.test(command), true, `${command} tidak dikenali`);
  }
  for (const other of ['cuaca', 'cuacaset', 'sholat', 'menu']) {
    assert.equal(plugin.command.test(other), false, `${other} tidak boleh cocok`);
  }
  assert.deepEqual(plugin.tags, ['tools']);
  assert.equal(plugin.limit, false);
});

test('plugin tanpa argumen menampilkan status/help', async () => {
  const db = makeDb();
  const replies = [];
  const m = { chat: CHAT_LID, sender: JID, isGroup: false, reply: async (text) => replies.push(text) };

  await plugin(m, { args: [], command: 'cuacasub', db, user: {}, usedPrefix: '.', config: {}, conn: {} });

  assert.match(replies[0], /LANGGANAN CUACA HARIAN/);
  assert.match(replies[0], /cuacasub Bandung/);
});

test('plugin .cuacasub stop menjelaskan kalau belum berlangganan', async () => {
  const db = makeDb();
  const replies = [];
  const m = { chat: CHAT_LID, sender: JID, isGroup: false, reply: async (text) => replies.push(text) };

  await plugin(m, { args: ['stop'], command: 'cuacasub', db, user: {}, usedPrefix: '.', config: {}, conn: {} });

  assert.match(replies[0], /memang belum berlangganan/);
});

// ── Plugin: sakelar peringatan ────────────────────────────────────────────

const callPlugin = async (args, db) => {
  const replies = [];
  const m = { chat: CHAT_LID, sender: JID, isGroup: false, reply: async (text) => replies.push(text) };
  await plugin(m, { args, command: 'cuacasub', db, user: {}, usedPrefix: '.', config: {}, conn: {} });
  return replies[0];
};

test('plugin .cuacasub alarm off lalu on mengubah pilihan user', async () => {
  const db = makeDb();
  subscribeDefault(db);

  assert.match(await callPlugin(['alarm', 'off'], db), /dimatikan/);
  assert.equal(getSubscription(db, JID).alerts, false);

  assert.match(await callPlugin(['alarm', 'on'], db), /diaktifkan/);
  assert.equal(getSubscription(db, JID).alerts, true);
});

test('plugin .cuacasub alarm tanpa argumen hanya menampilkan status', async () => {
  const db = makeDb();
  subscribeDefault(db);
  setAlerts(db, getSubscription(db, JID), false);

  const reply = await callPlugin(['alarm'], db);
  assert.match(reply, /mati/);
  assert.equal(getSubscription(db, JID).alerts, false, 'status tidak boleh mengubah apa pun');
});

test('plugin .cuacasub alarm ditolak kalau belum berlangganan', async () => {
  const db = makeDb();
  assert.match(await callPlugin(['alarm', 'off'], db), /belum berlangganan/);
});

test('plugin status menyebut keadaan peringatan', async () => {
  const db = makeDb();
  subscribeDefault(db);
  assert.match(await callPlugin([], db), /Peringatan perubahan: aktif/);
});
