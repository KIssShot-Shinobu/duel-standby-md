import test from 'node:test';
import assert from 'node:assert/strict';

import { ALERT_DEFAULTS, describeAlertState, evaluateAlert, isRaining, markAlertSent, setAlerts } from '../lib/cuaca-alert.js';
import { getSubscription, subscribe } from '../lib/cuaca-langganan.js';
import { runCuacaAlertSweep } from '../lib/cuaca-runner.js';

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

/**
 * Prakiraan dengan jam lokal mulai `startHour` (waktu Jakarta) tanggal
 * 2026-11-27, berisi `hours.length` jam.
 */
function makeForecast({ startHour = 8, codes = [], chances = [], temps = [], currentCode = 1, currentTemp = 24 } = {}) {
  const hours = Math.max(codes.length, chances.length, temps.length);
  const time = [];
  for (let index = 0; index < hours; index += 1) {
    const hour = startHour + index;
    time.push(`2026-11-27T${String(hour).padStart(2, '0')}:00`);
  }
  return {
    timezone: 'Asia/Jakarta',
    current: { weather_code: currentCode, temperature_2m: currentTemp },
    daily: {},
    hourly: {
      time,
      weather_code: codes,
      precipitation_probability: chances,
      temperature_2m: temps,
    },
  };
}

/** 08:00 waktu Jakarta (01:00 UTC). */
const PAGI = Date.parse('2026-11-27T01:00:00Z');
/** 23:00 waktu Jakarta (16:00 UTC). */
const MALAM = Date.parse('2026-11-27T16:00:00Z');

function makeDb() {
  return {
    data: { cuaca: {}, lidMap: {} },
    touch() {},
    resolveIdentity: (jid) => jid,
  };
}

const subWith = (overrides = {}) => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00', sendTo: CHAT_LID });
  Object.assign(sub, overrides);
  return { db, sub };
};

// ── Aturan dasar ──────────────────────────────────────────────────────────

test('isRaining mengenali kode hujan/badai, bukan cerah', () => {
  for (const code of [51, 61, 63, 65, 80, 82, 95, 96, 99]) assert.equal(isRaining(code), true, `kode ${code}`);
  for (const code of [0, 1, 2, 3, 45, 48]) assert.equal(isRaining(code), false, `kode ${code}`);
});

test('evaluateAlert: peluang hujan tinggi memicu peringatan hujan', () => {
  // cerah sekarang, 3 jam lagi peluang 85%
  const forecast = makeForecast({ codes: [1, 1, 2, 61, 61], chances: [5, 10, 40, 85, 90] });
  const { sub } = subWith();

  const alert = evaluateAlert(sub, forecast, { now: PAGI });
  assert.ok(alert, 'peringatan harus muncul');
  assert.equal(alert.kind, 'hujan');
  assert.equal(alert.severity, 'sedang');
  assert.match(alert.text, /PERINGATAN CUACA — Bandung/);
  assert.match(alert.text, /Hujan diperkirakan/);
});

test('evaluateAlert: tidak memperingatkan kalau hujan baru turun nanti jauh di luar jendela', () => {
  // jendela 6 jam: hujan di jam ke-9 tidak dihitung
  const codes = [1, 1, 1, 1, 1, 1, 1, 1, 1, 61];
  const chances = [0, 0, 0, 0, 0, 0, 0, 0, 0, 95];
  const { sub } = subWith();

  assert.equal(evaluateAlert(sub, makeForecast({ codes, chances }), { now: PAGI }), null);
});

test('evaluateAlert: tidak memperingatkan hujan kalau sekarang memang sudah hujan', () => {
  // sudah hujan sejak awal — bukan "perubahan"
  const forecast = makeForecast({ codes: [61, 63, 63], chances: [90, 95, 95], currentCode: 61 });
  const { sub } = subWith();

  assert.equal(evaluateAlert(sub, forecast, { now: PAGI }), null);
});

test('evaluateAlert: badai petir selalu prioritas tertinggi', () => {
  const forecast = makeForecast({ codes: [1, 2, 95, 96], chances: [10, 20, 80, 90] });
  const { sub } = subWith();

  const alert = evaluateAlert(sub, forecast, { now: PAGI });
  assert.equal(alert.kind, 'badai');
  assert.equal(alert.severity, 'tinggi');
  assert.match(alert.text, /Badai petir/);
});

test('evaluateAlert: hujan lebat dikenali dari kode cuaca', () => {
  const forecast = makeForecast({ codes: [1, 65, 65], chances: [5, 60, 70] });
  const { sub } = subWith();

  const alert = evaluateAlert(sub, forecast, { now: PAGI });
  assert.equal(alert.kind, 'hujan-lebat');
  assert.equal(alert.severity, 'tinggi');
});

test('evaluateAlert: suhu turun drastis memicu peringatan', () => {
  // 24°C sekarang, turun ke 16°C
  const forecast = makeForecast({ codes: [1, 1, 1, 2], chances: [0, 0, 0, 10], temps: [24, 21, 18, 16] });
  const { sub } = subWith();

  const alert = evaluateAlert(sub, forecast, { now: PAGI });
  assert.equal(alert.kind, 'suhu-turun');
  assert.match(alert.text, /Suhu turun sampai 16°C/);
});

test('evaluateAlert: cuaca tenang tidak memicu apa pun', () => {
  const forecast = makeForecast({ codes: [1, 1, 2, 2], chances: [5, 10, 20, 25], temps: [24, 24, 25, 25] });
  const { sub } = subWith();

  assert.equal(evaluateAlert(sub, forecast, { now: PAGI }), null);
});

// ── Anti-spam ─────────────────────────────────────────────────────────────

test('evaluateAlert: peringatan yang sama tidak diulang tiap sweep', () => {
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 90] });
  const { db, sub } = subWith();

  const first = evaluateAlert(sub, forecast, { now: PAGI });
  assert.ok(first);

  markAlertSent(db, sub, { key: first.key, date: first.date, now: PAGI });
  assert.equal(evaluateAlert(sub, forecast, { now: PAGI + 10 * 60_000 }), null, 'tidak boleh diulang');
});

test('evaluateAlert: peringatan jenis lain tetap boleh masuk setelah jeda', () => {
  // hujan pukul 08, lalu suhu turun — dua jenis, dua peringatan
  const hujan = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 90] });
  const { db, sub } = subWith();

  const first = evaluateAlert(sub, hujan, { now: PAGI });
  markAlertSent(db, sub, { key: first.key, date: first.date, now: PAGI });

  // 4 jam kemudian (lewat cooldown 3 jam), cuaca cerah tapi dingin
  const dingin = makeForecast({ startHour: 12, codes: [1, 1, 1], chances: [0, 0, 0], temps: [24, 20, 17] });
  const second = evaluateAlert(sub, dingin, { now: PAGI + 4 * 60 * 60_000 });
  assert.ok(second);
  assert.equal(second.kind, 'suhu-turun');
});

test('evaluateAlert: cooldown menahan peringatan ringan beruntun', () => {
  const hujan = makeForecast({ codes: [1, 1, 61], chances: [5, 10, 85] });
  const { db, sub } = subWith();

  const first = evaluateAlert(sub, hujan, { now: PAGI });
  markAlertSent(db, sub, { key: first.key, date: first.date, now: PAGI });

  // Kunci berbeda (jam 12-18) tapi baru 30 menit — masih dalam cooldown 3 jam.
  sub.alert.key = 'hujan:2026-11-27:0';
  const lain = makeForecast({ startHour: 13, codes: [1, 1, 63], chances: [5, 10, 88] });
  assert.equal(evaluateAlert(sub, lain, { now: PAGI + 30 * 60_000 }), null);

  // Setelah cooldown lewat, boleh.
  assert.ok(evaluateAlert(sub, lain, { now: PAGI + 4 * 60 * 60_000 }));
});

test('evaluateAlert: peringatan berat menembus cooldown', () => {
  const hujan = makeForecast({ codes: [1, 1, 61], chances: [5, 10, 85] });
  const { db, sub } = subWith();

  const first = evaluateAlert(sub, hujan, { now: PAGI });
  markAlertSent(db, sub, { key: first.key, date: first.date, now: PAGI });
  sub.alert.key = 'hujan:2026-11-27:0';

  // Badai 30 menit kemudian: keselamatan > anti-spam.
  const badai = makeForecast({ startHour: 13, codes: [1, 1, 95], chances: [5, 10, 95] });
  const alert = evaluateAlert(sub, badai, { now: PAGI + 30 * 60_000 });
  assert.equal(alert.kind, 'badai');
});

test('evaluateAlert: kuota harian membatasi jumlah peringatan', () => {
  const { db, sub } = subWith({ alertDay: { date: '2026-11-27', count: ALERT_DEFAULTS.maxPerDay } });
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });

  assert.equal(evaluateAlert(sub, forecast, { now: PAGI }), null);
  assert.equal(db.data.cuaca[JID].alertDay.count, ALERT_DEFAULTS.maxPerDay);
});

test('evaluateAlert: jam tenang menahan peringatan ringan, bukan yang berat', () => {
  const hujan = makeForecast({ startHour: 22, codes: [1, 1, 61], chances: [5, 10, 85] });
  const { sub } = subWith();

  assert.equal(evaluateAlert(sub, hujan, { now: MALAM }), null, 'hujan ringan jangan dikirim malam');

  const badai = makeForecast({ startHour: 22, codes: [1, 1, 95], chances: [5, 10, 95] });
  assert.ok(evaluateAlert(sub, badai, { now: MALAM }), 'badai tetap dikirim malam');
});

test('evaluateAlert: angka "sekarang" tidak memakai puncak jendela', () => {
  // Peluang sekarang 20%, puncak 90% — teks tidak boleh bilang "sekarang 90%".
  const forecast = makeForecast({ codes: [1, 1, 61, 61], chances: [20, 40, 90, 85] });
  const { sub } = subWith();

  const alert = evaluateAlert(sub, forecast, { now: PAGI });
  assert.ok(alert);
  assert.match(alert.text, /Sekarang 24°C • peluang hujan 20%\./);
  assert.match(alert.text, /Puncak beberapa jam ke depan: 90%\./);
});

test('evaluateAlert: pelanggan yang mematikan peringatan tidak pernah dapat', () => {
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });
  const { sub } = subWith({ alerts: false });

  assert.equal(evaluateAlert(sub, forecast, { now: PAGI }), null);
});

test('evaluateAlert: prakiraan tanpa data per jam tidak error', () => {
  const { sub } = subWith();
  assert.equal(evaluateAlert(sub, { timezone: 'Asia/Jakarta', current: {}, daily: {} }, { now: PAGI }), null);
  assert.equal(evaluateAlert(sub, {}, { now: PAGI }), null);
});

// ── Penandaan & status ────────────────────────────────────────────────────

test('markAlertSent menaikkan kuota harian dan mereset saat tanggal berganti', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00' });

  markAlertSent(db, sub, { key: 'hujan:2026-11-27:1', date: '2026-11-27', now: PAGI });
  assert.deepEqual(sub.alertDay, { date: '2026-11-27', count: 1 });

  markAlertSent(db, sub, { key: 'hujan:2026-11-27:2', date: '2026-11-27', now: PAGI });
  assert.equal(sub.alertDay.count, 2);

  markAlertSent(db, sub, { key: 'hujan:2026-11-28:1', date: '2026-11-28', now: PAGI });
  assert.deepEqual(sub.alertDay, { date: '2026-11-28', count: 1 });
});

test('setAlerts dan describeAlertState konsisten', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00' });

  assert.equal(sub.alerts, true, 'default aktif');
  assert.match(describeAlertState(sub), /aktif/);

  setAlerts(db, sub, false);
  assert.match(describeAlertState(sub), /mati/);

  setAlerts(db, sub, true);
  assert.match(describeAlertState(sub), /aktif/);
});

test('berlangganan ulang mempertahankan pilihan alarm user', () => {
  const db = makeDb();
  const first = subscribe(db, JID, PLACE, { time: '06:00' });
  setAlerts(db, first, false);

  const second = subscribe(db, JID, PLACE, { time: '07:00' });
  assert.equal(second.time, '07:00');
  assert.equal(second.alerts, false, 'mendaftar ulang tidak menyalakan alarm diam-diam');
});

// ── Runner ────────────────────────────────────────────────────────────────

test('runner peringatan mengirim DM lalu menandai terkirim', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00', sendTo: CHAT_LID });

  const sent = [];
  const socket = { sendMessage: async (to, payload) => sent.push({ to, text: payload.text }) };
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });

  const result = await runCuacaAlertSweep(db, {}, socket, { now: PAGI, logger: { warn: () => {} }, fetch: async () => forecast });

  assert.equal(result.sends.length, 1);
  assert.equal(result.sends[0].kind, 'badai');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, CHAT_LID, 'dikirim ke chat LID, bukan nomor');
  assert.match(sent[0].text, /PERINGATAN CUACA — Bandung/);
  assert.equal(sub.alertDay.count, 1);

  // siklus berikutnya: sudah ditandai, tidak dikirim lagi
  await runCuacaAlertSweep(db, {}, socket, { now: PAGI + 10 * 60_000, logger: { warn: () => {} }, fetch: async () => forecast });
  assert.equal(sent.length, 1);
});

test('runner peringatan mengambil prakiraan sekali per kota', async () => {
  const db = makeDb();
  subscribe(db, JID, PLACE, { time: '06:00', sendTo: CHAT_LID });
  subscribe(db, '628222222222@s.whatsapp.net', PLACE, { time: '06:00' });

  let calls = 0;
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });
  const socket = { sendMessage: async () => {} };

  const result = await runCuacaAlertSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async () => {
      calls += 1;
      return forecast;
    },
  });

  assert.equal(calls, 1, 'dua pelanggan sekota = satu panggilan API');
  assert.equal(result.sends.length, 2);
});

test('runner peringatan tidak menghitung percobaan saat socket tertutup', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00' });
  const socket = { ws: { isOpen: false }, sendMessage: async () => {} };
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });

  const result = await runCuacaAlertSweep(db, {}, socket, { now: PAGI, logger: { warn: () => {} }, fetch: async () => forecast });

  assert.deepEqual(result.sends, []);
  assert.equal(sub.alert, null, 'tidak ditandai terkirim');
  assert.equal(sub.alertDay, null);
});

test('runner peringatan tidak menandai saat pengiriman gagal', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, PLACE, { time: '06:00' });
  const socket = {
    sendMessage: async () => {
      throw new Error('Connection Closed');
    },
  };
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });
  const warnings = [];

  const result = await runCuacaAlertSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: (msg) => warnings.push(msg) },
    fetch: async () => forecast,
  });

  assert.deepEqual(result.sends, []);
  assert.deepEqual(result.skipped, [{ jid: JID, reason: 'send-failed' }]);
  assert.equal(sub.alert, null, 'gagal kirim bukan berarti terkirim');
  assert.match(warnings[0], /peringatan ke .* gagal/);
});

test('runner peringatan melewati pelanggan yang mematikan alarm', async () => {
  const db = makeDb();
  subscribe(db, JID, PLACE, { time: '06:00' });
  setAlerts(db, getSubscription(db, JID), false);

  let calls = 0;
  const socket = { sendMessage: async () => {} };
  const result = await runCuacaAlertSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async () => {
      calls += 1;
      return makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });
    },
  });

  assert.deepEqual(result.sends, []);
  assert.equal(calls, 0, 'tidak perlu memanggil API kalau tidak ada yang berlangganan alarm');
});

test('runner peringatan melanjutkan pelanggan lain saat API gagal', async () => {
  const db = makeDb();
  subscribe(db, JID, PLACE, { time: '06:00', sendTo: CHAT_LID });
  subscribe(db, '628333333333@s.whatsapp.net', { ...PLACE, name: 'Bogor', latitude: -6.6, longitude: 106.8 }, { time: '06:00' });

  const sent = [];
  const socket = { sendMessage: async (to, payload) => sent.push(payload.text) };
  const forecast = makeForecast({ codes: [1, 1, 95], chances: [5, 10, 95] });

  await runCuacaAlertSweep(db, {}, socket, {
    now: PAGI,
    logger: { warn: () => {} },
    fetch: async (place) => {
      if (place.name === 'Bandung') throw new Error('API mati');
      return forecast;
    },
  });

  assert.equal(sent.length, 1, 'Bogor tetap dikirim');
});
