import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GEMPA_DEFAULTS,
  buildAlertText,
  buildQuakeText,
  describeSubscription,
  distanceKm,
  feedItems,
  getSubscription,
  isTsunamiPotential,
  listActiveSubscriptions,
  localHour,
  markDelivered,
  matchQuake,
  mergeQuakes,
  parseFeed,
  parseQuake,
  subscribe,
  unsubscribe,
  updateSubscription,
  validMagnitude,
  validRadius,
} from '../lib/gempa.js';
import { runGempaSweep, resetReports } from '../lib/gempa-runner.js';

// ── Data uji (bentuk asli BMKG) ───────────────────────────────────────────

const JID = '628111111111@s.whatsapp.net';
const CHAT_LID = '123456789012345@lid';

const RAW = {
  Tanggal: '26 Nov 2026',
  Jam: '16:08:39 WIB',
  DateTime: '2026-11-26T09:08:39+00:00',
  Coordinates: '-10.79,117.26',
  Lintang: '10.79 LS',
  Bujur: '117.26 BT',
  Magnitude: '5.6',
  Kedalaman: '10 km',
  Wilayah: '230 km Tenggara SUMBAWABARAT-NTB',
  Potensi: 'Tidak berpotensi tsunami',
};

const BANDUNG = { name: 'Bandung', latitude: -6.9175, longitude: 107.6191, timezone: 'Asia/Jakarta' };

/** Waktu gempa di atas + 5 menit: cukup baru untuk lolos `maxAgeMinutes`. */
const AT = Date.parse(RAW.DateTime);
const NOW = AT + 5 * 60 * 1000;

/** Bangun entri BMKG dengan koordinat tertentu (default: dekat Sumbawa). */
const makeRaw = (overrides = {}) => ({ ...RAW, ...overrides });

const makeDb = () => ({
  data: { gempa: {}, lidMap: {} },
  touch() {},
  resolveIdentity: (jid) => jid,
});

const subWith = (overrides = {}) => {
  const db = makeDb();
  const sub = subscribe(db, JID, { sendTo: CHAT_LID, ...overrides });
  return { db, sub };
};

// ── Parsing ───────────────────────────────────────────────────────────────

test('parseQuake membaca bentuk asli BMKG', () => {
  const quake = parseQuake(RAW);

  assert.equal(quake.magnitude, 5.6);
  assert.equal(quake.depthKm, 10);
  assert.equal(quake.lat, -10.79);
  assert.equal(quake.lon, 117.26);
  assert.equal(quake.region, '230 km Tenggara SUMBAWABARAT-NTB');
  assert.equal(quake.tsunami, false);
  assert.equal(quake.at, AT);
  assert.deepEqual(quake.local, { tanggal: '26 Nov 2026', jam: '16:08:39 WIB' });
});

test('parseQuake memakai Lintang/Bujur kalau Coordinates tidak ada', () => {
  const quake = parseQuake({ ...RAW, Coordinates: '' });
  assert.equal(quake.lat, -10.79, 'LS harus jadi negatif');
  assert.equal(quake.lon, 117.26);
});

test('parseQuake menolak data yang tidak lengkap, bukan menebak', () => {
  assert.equal(parseQuake(null), null);
  assert.equal(parseQuake({ ...RAW, DateTime: 'bukan tanggal' }), null);
  assert.equal(parseQuake({ ...RAW, Magnitude: 'x' }), null);
  assert.equal(parseQuake({ ...RAW, Coordinates: '', Lintang: '', Bujur: '' }), null);
});

test('kunci gempa tidak memuat magnitudo, supaya revisi BMKG tidak dianggap gempa baru', () => {
  const awal = parseQuake(RAW);
  const revisi = parseQuake({ ...RAW, Magnitude: '5.2' });
  assert.equal(awal.key, revisi.key, 'revisi magnitudo = peristiwa yang sama');
});

test('isTsunamiPotential tidak tertipu oleh "Tidak berpotensi tsunami"', () => {
  assert.equal(isTsunamiPotential('Tidak berpotensi tsunami'), false);
  assert.equal(isTsunamiPotential('Berpotensi tsunami'), true);
  assert.equal(isTsunamiPotential('Gempa ini dirasakan untuk diteruskan pada masyarakat'), false);
  assert.equal(isTsunamiPotential(''), false);
  assert.equal(isTsunamiPotential(undefined), false);
});

test('parseQuake menandai potensi tsunami', () => {
  const quake = parseQuake(makeRaw({ Potensi: 'Berpotensi tsunami' }));
  assert.equal(quake.tsunami, true);
  assert.equal(quake.tsunamiNote, 'Berpotensi tsunami');
});

test('feedItems menerima objek tunggal maupun array', () => {
  assert.equal(feedItems({ Infogempa: { gempa: RAW } }).length, 1);
  assert.equal(feedItems({ Infogempa: { gempa: [RAW, RAW] } }).length, 2);
  assert.equal(feedItems([RAW]).length, 1);
  assert.deepEqual(feedItems({}), []);
});

test('parseFeed membuang entri rusak tanpa menjatuhkan yang lain', () => {
  const payload = { Infogempa: { gempa: [RAW, { ...RAW, Magnitude: 'rusak' }, makeRaw({ Coordinates: '1,2' })] } };
  const quakes = parseFeed(payload);
  assert.equal(quakes.length, 2);
});

test('mergeQuakes menggabungkan Potensi dan Dirasakan tanpa duplikat', () => {
  const terkini = parseFeed(
    { Infogempa: { gempa: [{ ...RAW, Potensi: 'Berpotensi tsunami' }] } },
    { source: 'terkini' },
  );
  const dirasakan = parseFeed(
    { Infogempa: { gempa: [{ ...RAW, Dirasakan: 'III-IV Sumbawa', Potensi: undefined }] } },
    { source: 'dirasakan' },
  );

  const merged = mergeQuakes(terkini, dirasakan);
  assert.equal(merged.length, 1, 'satu peristiwa, bukan dua');
  assert.equal(merged[0].tsunami, true, 'potensi tsunami tidak boleh hilang');
  assert.equal(merged[0].felt, 'III-IV Sumbawa', 'dirasakan tidak boleh hilang');
});

test('mergeQuakes mengurutkan yang terbaru lebih dulu', () => {
  const tua = parseQuake(RAW);
  const baru = parseQuake(makeRaw({ DateTime: '2026-11-26T10:00:00+00:00', Coordinates: '-5.00,120.00' }));
  const merged = mergeQuakes([tua], [baru]);
  assert.equal(merged[0].key, baru.key);
  assert.equal(merged[1].key, tua.key);
});

// ── Jarak ─────────────────────────────────────────────────────────────────

test('distanceKm masuk akal untuk jarak yang diketahui', () => {
  const jakarta = { lat: -6.2, lon: 106.8 };
  const bandung = { lat: -6.9175, lon: 107.6191 };
  const jarak = distanceKm(jakarta, bandung);
  assert.ok(jarak > 100 && jarak < 140, `Jakarta-Bandung ≈ 120 km, dapat ${jarak}`);

  assert.equal(Math.round(distanceKm(jakarta, jakarta)), 0);
  assert.equal(distanceKm(null, bandung), null);
});

test('distanceKm menyeberang ekuator dan garis bujur dengan benar', () => {
  // 1 derajat lintang ≈ 111 km
  const jarak = distanceKm({ lat: 0, lon: 120 }, { lat: 1, lon: 120 });
  assert.ok(Math.abs(jarak - 111.2) < 1, `dapat ${jarak}`);
});

// ── Validasi masukan ──────────────────────────────────────────────────────

test('validMagnitude menolak nilai di luar batas', () => {
  assert.equal(validMagnitude('5.5'), 5.5);
  assert.equal(validMagnitude('4'), 4);
  assert.equal(validMagnitude(0.5), null);
  assert.equal(validMagnitude(11), null);
  assert.equal(validMagnitude('abc'), null);
});

test('validRadius menolak nilai di luar batas', () => {
  assert.equal(validRadius('250'), 250);
  assert.equal(validRadius(0), 0);
  assert.equal(validRadius(-5), null);
  assert.equal(validRadius(5000), null);
});

// ── Langganan ─────────────────────────────────────────────────────────────

test('subscribe menyimpan pengaturan bawaan', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { sendTo: CHAT_LID });

  assert.equal(sub.minMagnitude, GEMPA_DEFAULTS.minMagnitude);
  assert.equal(sub.radiusKm, GEMPA_DEFAULTS.radiusKm);
  assert.equal(sub.place, null, 'tanpa kota = seluruh Indonesia');
  assert.equal(sub.enabled, true);
  assert.deepEqual(sub.alertKeys, []);
  assert.equal(getSubscription(db, JID), sub);
});

test('subscribe menyimpan kota beserta zona waktunya', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { place: BANDUNG });
  assert.equal(sub.place.name, 'Bandung');
  assert.equal(sub.place.timezone, 'Asia/Jakarta');
});

test('subscribe menolak magnitudo/radius tidak valid', () => {
  const db = makeDb();
  assert.equal(subscribe(db, JID, { minMagnitude: 42 }), null);
  assert.equal(subscribe(db, JID, { radiusKm: -1 }), null);
  assert.deepEqual(db.data.gempa, {});
});

test('mendaftar ulang mempertahankan kota dan kunci yang sudah dikirim', () => {
  const db = makeDb();
  const first = subscribe(db, JID, { place: BANDUNG });
  first.alertKeys = ['kunci-lama'];

  const second = subscribe(db, JID, { minMagnitude: 4 });
  assert.equal(second.minMagnitude, 4);
  assert.equal(second.place.name, 'Bandung', 'kota tidak hilang saat hanya mengubah magnitudo');
  assert.deepEqual(second.alertKeys, ['kunci-lama'], 'riwayat kiriman tidak boleh direset');
});

test('updateSubscription mengubah satu hal tanpa menyentuh yang lain', () => {
  const db = makeDb();
  subscribe(db, JID, { place: BANDUNG });

  const sub = updateSubscription(db, JID, { radiusKm: 150 });
  assert.equal(sub.radiusKm, 150);
  assert.equal(sub.minMagnitude, GEMPA_DEFAULTS.minMagnitude);

  updateSubscription(db, JID, { enabled: false });
  assert.equal(getSubscription(db, JID).enabled, false);
  assert.deepEqual(listActiveSubscriptions(db), [], 'yang dijeda tidak ikut sweep');

  assert.equal(updateSubscription(db, JID, { minMagnitude: 99 }), null);
});

test('unsubscribe mengembalikan true sekali lalu false', () => {
  const db = makeDb();
  subscribe(db, JID);
  assert.equal(unsubscribe(db, JID), true);
  assert.equal(unsubscribe(db, JID), false);
  assert.equal(getSubscription(db, JID), null);
});

// ── Penyaringan ───────────────────────────────────────────────────────────

test('matchQuake mengirim gempa yang lolos ambang magnitudo', () => {
  const { sub } = subWith({ minMagnitude: 5 });
  const quake = parseQuake(RAW);

  const verdict = matchQuake(sub, quake, { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.reason, 'ok');
});

test('matchQuake menahan gempa di bawah ambang', () => {
  const { sub } = subWith({ minMagnitude: 6 });
  const verdict = matchQuake(sub, parseQuake(RAW), { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.reason, 'too-small');
});

test('matchQuake menahan gempa di luar radius kota pelanggan', () => {
  // Gempa Sumbawa, pelanggan Bandung, radius 300 km
  const { sub } = subWith({ place: BANDUNG, radiusKm: 300, minMagnitude: 5 });
  const verdict = matchQuake(sub, parseQuake(RAW), { now: NOW, options: { quietStart: 0, quietEnd: 0 } });

  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'too-far');
  assert.ok(verdict.distance > 1000, 'jarak harus dilaporkan');
});

test('matchQuake mengirim gempa di dalam radius, dengan jaraknya', () => {
  // Gempa di laut selatan Jawa, ~200 km dari Bandung
  const { sub } = subWith({ place: BANDUNG, radiusKm: 300, minMagnitude: 5 });
  const quake = parseQuake(makeRaw({ Coordinates: '-8.50,107.60', Lintang: '', Bujur: '' }));

  const verdict = matchQuake(sub, quake, { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.ok, true);
  assert.ok(verdict.distance > 100 && verdict.distance < 300, `dapat ${verdict.distance}`);
});

test('radius 0 berarti tanpa filter lokasi', () => {
  const { sub } = subWith({ place: BANDUNG, radiusKm: 0, minMagnitude: 5 });
  const verdict = matchQuake(sub, parseQuake(RAW), { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.ok, true);
});

test('matchQuake tidak mengirim ulang peristiwa yang sudah terkirim', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  const quake = parseQuake(RAW);
  const options = { quietStart: 0, quietEnd: 0 };

  assert.equal(matchQuake(sub, quake, { now: NOW, options }).ok, true);
  markDelivered(db, sub, quake, { now: NOW });

  assert.equal(matchQuake(sub, quake, { now: NOW, options }).reason, 'already-sent');
});

test('matchQuake membuang peristiwa basi', () => {
  const { sub } = subWith({ minMagnitude: 5 });
  const quake = parseQuake(RAW);
  const tua = NOW + 3 * 60 * 60 * 1000; // 3 jam kemudian

  assert.equal(matchQuake(sub, quake, { now: tua, options: { quietStart: 0, quietEnd: 0 } }).reason, 'too-old');
});

test('matchQuake menghormati jam tenang dengan zona waktu kota pelanggan', () => {
  // radius 0: yang diuji jam tenang, bukan jarak
  const { sub } = subWith({ place: BANDUNG, radiusKm: 0, minMagnitude: 5 });

  // 02:00 WIB = 19:00 UTC sehari sebelumnya
  const dini = Date.parse('2026-11-26T19:00:00Z');
  const quake = parseQuake(makeRaw({ DateTime: '2026-11-26T18:55:00+00:00' }));

  const verdict = matchQuake(sub, quake, { now: dini, options: { quietStart: 23, quietEnd: 5 } });
  assert.equal(verdict.reason, 'quiet');

  // 08:00 WIB = 01:00 UTC, di luar jam tenang
  const pagi = Date.parse('2026-11-27T01:00:00Z');
  const pagiQuake = parseQuake(makeRaw({ DateTime: '2026-11-27T00:55:00+00:00' }));
  assert.equal(matchQuake(sub, pagiQuake, { now: pagi, options: { quietStart: 23, quietEnd: 5 } }).ok, true);
});

test('localHour mengikuti zona waktu, bukan jam server', () => {
  const instant = Date.parse('2026-11-26T19:00:00Z');
  assert.equal(localHour(instant, 'Asia/Jakarta'), 2);
  assert.equal(localHour(instant, 'Asia/Jayapura'), 4);
});

test('gempa kuat menembus jam tenang', () => {
  // radius 0: fokus pada jam tenang
  const { sub } = subWith({ place: BANDUNG, radiusKm: 0, minMagnitude: 5 });
  const dini = Date.parse('2026-11-27T00:30:00Z'); // 07:30 WIB
  const quake = parseQuake(makeRaw({ Magnitude: '6.4', DateTime: '2026-11-27T00:25:00+00:00' }));

  const verdict = matchQuake(sub, quake, { now: dini, options: { quietStart: 0, quietEnd: 23 } });
  assert.equal(verdict.ok, true, 'semua jam dianggap tenang, tapi M6.4 tetap dikirim');
  assert.equal(verdict.reason, 'critical');
});

test('gempa kuat tetap dihormati batas radius user', () => {
  // Radius adalah pilihan geografis eksplisit; hanya tsunami yang menembusnya.
  const { sub } = subWith({ place: BANDUNG, radiusKm: 100, minMagnitude: 5 });
  const kuat = parseQuake(makeRaw({ Magnitude: '6.4' }));

  const verdict = matchQuake(sub, kuat, { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.reason, 'too-far');
});

test('tsunami menembus ambang magnitudo, radius, dan jam tenang', () => {
  // Pelanggan Bandung, radius kecil, magnitudo tinggi — gempa kecil jauh
  // dengan potensi tsunami TETAP harus dikirim.
  const { sub } = subWith({ place: BANDUNG, radiusKm: 50, minMagnitude: 6 });
  const quake = parseQuake(
    makeRaw({ Magnitude: '4.2', Potensi: 'Berpotensi tsunami', Coordinates: '2.00,120.00', Lintang: '', Bujur: '' }),
  );

  const verdict = matchQuake(sub, quake, { now: NOW, options: { quietStart: 0, quietEnd: 23 } });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.reason, 'tsunami');
});

test('pelanggan yang dijeda tidak menerima apa pun, kecuali tsunami?', () => {
  // Jeda berarti jeda: bahkan tsunami tidak dikirim, karena user mematikannya.
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5, place: BANDUNG });
  updateSubscription(db, JID, { enabled: false });

  const quake = parseQuake(makeRaw({ Potensi: 'Berpotensi tsunami' }));
  assert.equal(matchQuake(sub, quake, { now: NOW }).reason, 'disabled');
});

test('kuota harian membatasi gempa biasa, tsunami tetap lolos', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  sub.alertDay = { date: '2026-11-26', count: GEMPA_DEFAULTS.maxPerDay };

  const biasa = matchQuake(sub, parseQuake(makeRaw({ DateTime: '2026-11-26T10:00:00+00:00' })), {
    now: NOW,
    options: { quietStart: 0, quietEnd: 0 },
  });
  assert.equal(biasa.reason, 'quota');

  const tsunami = parseQuake(makeRaw({ Potensi: 'Berpotensi tsunami', DateTime: '2026-11-26T10:01:00+00:00' }));
  const verdict = matchQuake(sub, tsunami, { now: NOW, options: { quietStart: 0, quietEnd: 0 } });
  assert.equal(verdict.ok, true, 'kuota tidak boleh menahan peringatan tsunami');
});

// ── Penandaan ─────────────────────────────────────────────────────────────

test('markDelivered menyimpan kunci dan menaikkan kuota', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  const quake = parseQuake(RAW);

  markDelivered(db, sub, quake, { now: NOW });
  assert.deepEqual(sub.alertKeys, [quake.key]);
  assert.equal(sub.alertDay.count, 1);

  markDelivered(db, sub, quake, { now: NOW });
  assert.equal(sub.alertKeys.length, 1, 'kunci yang sama tidak digandakan');
});

test('markDelivered membatasi jumlah kunci yang disimpan', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  for (let index = 0; index < GEMPA_DEFAULTS.keyLimit + 10; index += 1) {
    markDelivered(db, sub, parseQuake(makeRaw({ Coordinates: `${index},120.00` })), { now: NOW });
  }
  assert.equal(sub.alertKeys.length, GEMPA_DEFAULTS.keyLimit);
});

test('markDelivered tidak menaikkan kuota untuk peringatan tsunami', () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  markDelivered(db, sub, parseQuake(makeRaw({ Potensi: 'Berpotensi tsunami' })), { now: NOW });
  assert.equal(sub.alertDay, null, 'peringatan kritis tidak memakan kuota');
});

// ── Teks ──────────────────────────────────────────────────────────────────

test('buildAlertText memuat magnitudo, wilayah, waktu, kedalaman', () => {
  const { sub } = subWith({ minMagnitude: 5, place: BANDUNG, radiusKm: 0 });
  const text = buildAlertText(sub, parseQuake(RAW), { distance: 1234 });

  assert.match(text, /GEMPA M5\.6/);
  assert.match(text, /230 km Tenggara SUMBAWABARAT-NTB/);
  assert.match(text, /26 Nov 2026, 16:08:39 WIB/);
  assert.match(text, /Kedalaman 10 km/);
  assert.match(text, /Tidak berpotensi tsunami/);
  assert.match(text, /≈ 1234 km dari Bandung/);
});

test('buildAlertText tidak menyebut jarak kalau pelanggan tanpa kota', () => {
  const { sub } = subWith({ minMagnitude: 5 });
  const text = buildAlertText(sub, parseQuake(RAW), { distance: 1234 });
  assert.doesNotMatch(text, /km dari/);
});

test('buildAlertText untuk tsunami memberi instruksi evakuasi', () => {
  const { sub } = subWith({});
  const text = buildAlertText(sub, parseQuake(makeRaw({ Potensi: 'Berpotensi tsunami', Magnitude: '7.1' })));

  assert.match(text, /PERINGATAN TSUNAMI — GEMPA M7\.1/);
  assert.match(text, /Jauhi pantai/);
});

test('buildAlertText menyertakan laporan dirasakan kalau ada', () => {
  const { sub } = subWith({});
  const text = buildAlertText(sub, parseQuake(makeRaw({ Dirasakan: 'III-IV Sumbawa' })));
  assert.match(text, /Dirasakan: III-IV Sumbawa/);
});

test('buildQuakeText menautkan shakemap bila tersedia', () => {
  const text = buildQuakeText(parseQuake(makeRaw({ Shakemap: '20261127105944.mmi.jpg' })));
  assert.match(text, /data\.bmkg\.go\.id\/DataMKG\/TEWS\/20261127105944\.mmi\.jpg/);
});

test('catatan non-tsunami tidak memakai emoji gelombang', () => {
  // BMKG mengisi `Potensi` dengan keterangan umum pada gempa kecil.
  const quake = parseQuake(makeRaw({ Potensi: 'Gempa ini dirasakan untuk diteruskan pada masyarakat' }));

  const info = buildQuakeText(quake);
  assert.match(info, /ℹ️ Gempa ini dirasakan/);
  assert.doesNotMatch(info, /🌊/);

  const { sub } = subWith({ minMagnitude: 5 });
  const alert = buildAlertText(sub, quake);
  assert.match(alert, /ℹ️ Gempa ini dirasakan/);
  assert.doesNotMatch(alert, /🌊/);
});

test('catatan tsunami tetap memakai emoji gelombang', () => {
  const text = buildQuakeText(parseQuake(makeRaw({ Potensi: 'Tidak berpotensi tsunami' })));
  assert.match(text, /🌊 Tidak berpotensi tsunami/);
});

test('describeSubscription menjelaskan ketiga keadaan', () => {
  const db = makeDb();

  assert.match(describeSubscription(null), /belum berlangganan/);

  const nasional = subscribe(db, JID, { minMagnitude: 5.5 });
  assert.match(describeSubscription(nasional), /Seluruh Indonesia/);
  assert.match(describeSubscription(nasional), /M5\.5/);

  const lokal = subscribe(db, '628222222222@s.whatsapp.net', { place: BANDUNG, radiusKm: 250 });
  assert.match(describeSubscription(lokal), /Radius 250 km dari Bandung/);

  const dijeda = subscribe(db, '628333333333@s.whatsapp.net', {});
  updateSubscription(db, '628333333333@s.whatsapp.net', { enabled: false });
  assert.match(describeSubscription(dijeda), /dijeda/);
});

// ── Runner ────────────────────────────────────────────────────────────────

const makeSocket = () => {
  const sent = [];
  return { sent, sendMessage: async (to, payload) => sent.push({ to, text: payload.text }) };
};

const manyRaw = [
  makeRaw({ DateTime: '2026-11-26T09:08:39+00:00' }),
  makeRaw({ DateTime: '2026-11-26T09:20:00+00:00', Coordinates: '-7.00,108.00', Magnitude: '4.1' }),
  makeRaw({ DateTime: '2026-11-26T09:30:00+00:00', Coordinates: '-8.90,110.00', Magnitude: '5.9' }),
];

const sourcesFrom = (raws, feltRaw = []) => ({
  recent: async () => parseFeed({ Infogempa: { gempa: raws } }, { source: 'terkini' }),
  felt: async () => parseFeed({ Infogempa: { gempa: feltRaw } }, { source: 'dirasakan' }),
});

test('runner mengirim DM untuk gempa yang cocok lalu menandainya', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5, sendTo: CHAT_LID });
  const socket = makeSocket();

  const result = await runGempaSweep(db, {}, socket, {
    now: NOW,
    logger: { warn: () => {} },
    sources: sourcesFrom(manyRaw),
  });

  assert.equal(result.sends.length, 2, 'M5.6 dan M5.9; M4.1 ditahan ambang');
  assert.equal(socket.sent.length, 2);
  assert.equal(socket.sent[0].to, CHAT_LID);
  assert.equal(sub.alertKeys.length, 2);

  // siklus berikutnya: tidak ada yang dikirim ulang
  await runGempaSweep(db, {}, socket, { now: NOW + 60_000, logger: { warn: () => {} }, sources: sourcesFrom(manyRaw) });
  assert.equal(socket.sent.length, 2);
});

test('runner mengirim berurutan dari yang terlama', async () => {
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });
  const socket = makeSocket();

  await runGempaSweep(db, {}, socket, { now: NOW, logger: { warn: () => {} }, sources: sourcesFrom(manyRaw) });

  assert.match(socket.sent[0].text, /M5\.6/, 'gempa 09:08 lebih dulu');
  assert.match(socket.sent[1].text, /M5\.9/);
});

test('runner tidak memanggil API kalau tidak ada pelanggan', async () => {
  const db = makeDb();
  let calls = 0;
  await runGempaSweep(db, {}, makeSocket(), {
    now: NOW,
    logger: { warn: () => {} },
    sources: {
      recent: async () => {
        calls += 1;
        return [];
      },
      felt: async () => {
        calls += 1;
        return [];
      },
    },
  });
  assert.equal(calls, 0);
});

test('runner tetap jalan kalau satu feed gagal', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });
  const socket = makeSocket();

  const result = await runGempaSweep(db, {}, socket, {
    now: NOW,
    logger: { warn: () => {} },
    sources: {
      recent: async () => {
        throw new Error('BMKG down');
      },
      felt: async () => parseFeed({ Infogempa: { gempa: [makeRaw({ Potensi: 'Berpotensi tsunami' })] } }),
    },
  });

  assert.equal(result.sends.length, 1);
  assert.match(socket.sent[0].text, /PERINGATAN TSUNAMI/);
});

test('runner berhenti tenang kalau kedua feed gagal', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });
  const socket = makeSocket();
  const warnings = [];

  const result = await runGempaSweep(db, {}, socket, {
    now: NOW,
    logger: { warn: (msg) => warnings.push(msg) },
    sources: {
      recent: async () => {
        throw new Error('mati');
      },
      felt: async () => {
        throw new Error('mati');
      },
    },
  });

  assert.deepEqual(result.sends, []);
  assert.equal(socket.sent.length, 0);
  assert.equal(warnings.length, 2, 'satu peringatan per feed yang gagal');
  assert.match(warnings.join('\n'), /feed "terkini" gagal/);
  assert.match(warnings.join('\n'), /feed "dirasakan" gagal/);
});

test('log kegagalan feed tidak membanjiri log tiap siklus', async () => {
  resetReports();
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });
  const warnings = [];
  const gagal = {
    recent: async () => {
      throw new Error('mati');
    },
    felt: async () => {
      throw new Error('mati');
    },
  };

  await runGempaSweep(db, {}, makeSocket(), { now: NOW, logger: { warn: (msg) => warnings.push(msg) }, sources: gagal });
  await runGempaSweep(db, {}, makeSocket(), { now: NOW + 60_000, logger: { warn: (msg) => warnings.push(msg) }, sources: gagal });
  assert.equal(warnings.length, 2, 'siklus kedua dalam 30 menit tidak mencatat ulang');

  // Setelah 30 menit, gangguan yang berlarut-larut kembali terlihat di log.
  await runGempaSweep(db, {}, makeSocket(), { now: NOW + 31 * 60_000, logger: { warn: (msg) => warnings.push(msg) }, sources: gagal });
  assert.equal(warnings.length, 4);
});

test('runner tidak menandai terkirim kalau pengiriman gagal', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  const socket = {
    sendMessage: async () => {
      throw new Error('Connection Closed');
    },
  };
  const warnings = [];

  const result = await runGempaSweep(db, {}, socket, {
    now: NOW,
    logger: { warn: (msg) => warnings.push(msg) },
    sources: sourcesFrom(manyRaw),
  });

  assert.deepEqual(result.sends, []);
  assert.equal(sub.alertKeys.length, 0, 'gagal kirim bukan berarti terkirim');
  assert.equal(result.skipped.filter((item) => item.reason === 'send-failed').length, 2);
  assert.equal(warnings.length, 2);
});

test('runner tidak membuang percobaan saat socket tertutup', async () => {
  const db = makeDb();
  const sub = subscribe(db, JID, { minMagnitude: 5 });
  const socket = makeSocket();
  socket.ws = { isOpen: false };

  const result = await runGempaSweep(db, {}, socket, {
    now: NOW,
    logger: { warn: () => {} },
    sources: sourcesFrom(manyRaw),
  });

  assert.deepEqual(result.sends, []);
  assert.equal(sub.alertKeys.length, 0);
});

test('runner memakai zona waktu kota untuk jam tenang', async () => {
  const db = makeDb();
  // Bandung (WIB). Gempa 02:00 WIB — harus ditahan jam tenang.
  const sub = subscribe(db, JID, { minMagnitude: 5, place: BANDUNG, radiusKm: 500 });
  const dini = Date.parse('2026-11-26T19:30:00Z'); // 02:30 WIB
  const socket = makeSocket();

  const result = await runGempaSweep(db, {}, socket, {
    now: dini,
    logger: { warn: () => {} },
    sources: sourcesFrom([makeRaw({ DateTime: '2026-11-26T19:00:00+00:00', Coordinates: '-7.00,107.50' })]),
  });

  assert.deepEqual(result.sends, []);
  assert.equal(result.skipped[0].reason, 'quiet');
  assert.equal(sub.alertKeys.length, 0);
});
