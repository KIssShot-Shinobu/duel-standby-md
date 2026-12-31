import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildCuacaText, clearCuacaCache, describeWeather, fetchForecast, geocodeCity } from '../lib/cuaca.js';
import plugin from '../plugins/tools-cuaca.js';

// ── Data uji ──────────────────────────────────────────────────────────────

const GEO = {
  results: [
    {
      name: 'Bandung',
      admin1: 'Jawa Barat',
      country: 'Indonesia',
      latitude: -6.9175,
      longitude: 107.6191,
      timezone: 'Asia/Jakarta',
    },
  ],
};

const FORECAST = {
  timezone: 'Asia/Jakarta',
  current: {
    time: '2026-11-27T09:12',
    temperature_2m: 27.4,
    relative_humidity_2m: 78,
    apparent_temperature: 29.6,
    weather_code: 2,
    wind_speed_10m: 8.3,
    is_day: 1,
  },
  daily: {
    time: ['2026-11-27', '2026-11-28', '2026-11-29'],
    weather_code: [2, 61, 0],
    temperature_2m_max: [29.4, 30.2, 31.1],
    temperature_2m_min: [20.6, 21.0, 21.4],
    precipitation_probability_max: [60, 80, 10],
  },
};

const PLACE = {
  name: 'Bandung',
  region: 'Jawa Barat',
  country: 'Indonesia',
  latitude: -6.9175,
  longitude: 107.6191,
  timezone: 'Asia/Jakarta',
};

/** fetchJson tiruan yang mencatat URL yang dipanggil. */
function makeJson(payload, { fail = false } = {}) {
  const calls = [];
  const json = async (url) => {
    calls.push(String(url));
    if (fail) throw new Error('network mati');
    return payload;
  };
  return { json, calls };
}

beforeEach(() => clearCuacaCache());

// ── Kode cuaca ────────────────────────────────────────────────────────────

test('describeWeather menerjemahkan kode WMO ke label Indonesia', () => {
  assert.deepEqual(describeWeather(0), { label: 'Cerah', emoji: '☀️' });
  assert.deepEqual(describeWeather(2), { label: 'Berawan', emoji: '⛅' });
  assert.equal(describeWeather(61).label, 'Hujan ringan');
  assert.equal(describeWeather(95).label, 'Badai petir');
});

test('describeWeather memakai emoji malam untuk kode cerah', () => {
  assert.equal(describeWeather(0, { isDay: false }).emoji, '🌙');
  assert.equal(describeWeather(2, { isDay: false }).emoji, '⛅');
});

test('kode tak dikenal tetap tampil wajar (bukan undefined)', () => {
  const unknown = describeWeather(123);
  assert.equal(unknown.label, 'Tidak diketahui');
  assert.ok(unknown.emoji);
});

// ── Geocoding ─────────────────────────────────────────────────────────────

test('geocodeCity mengirim parameter yang benar dan menormalkan hasil', async () => {
  const { json, calls } = makeJson(GEO);
  const place = await geocodeCity('Bandung', { json });

  assert.equal(calls.length, 1);
  assert.match(calls[0], /geocoding-api\.open-meteo\.com/);
  assert.match(calls[0], /name=Bandung/);
  assert.match(calls[0], /count=5/);
  assert.match(calls[0], /language=id/);

  assert.deepEqual(place, {
    name: 'Bandung',
    region: 'Jawa Barat',
    country: 'Indonesia',
    latitude: -6.9175,
    longitude: 107.6191,
    timezone: 'Asia/Jakarta',
  });
});

test('geocodeCity mengembalikan null untuk kota tak dikenal atau input kosong', async () => {
  const empty = makeJson({ results: [] });
  assert.equal(await geocodeCity('Kotayangtidakada', { json: empty.json }), null);

  const before = empty.calls.length;
  assert.equal(await geocodeCity('   ', { json: empty.json }), null);
  assert.equal(empty.calls.length, before, 'input kosong tidak boleh menembak API');
});

test('geocodeCity memakai cache sampai TTL habis', async () => {
  const { json, calls } = makeJson(GEO);
  await geocodeCity('Bandung', { json, now: () => 1000 });
  await geocodeCity('bandung', { json, now: () => 2000 });
  assert.equal(calls.length, 1, 'panggilan kedua harus dari cache');

  await geocodeCity('Bandung', { json, now: () => 1000 + 24 * 60 * 60 * 1000 + 1 });
  assert.equal(calls.length, 2, 'setelah TTL harus ambil ulang');
});

// ── Prakiraan ─────────────────────────────────────────────────────────────

test('fetchForecast mengirim koordinat dan memakai timezone otomatis', async () => {
  const { json, calls } = makeJson(FORECAST);
  const forecast = await fetchForecast(PLACE, { json });

  assert.equal(calls.length, 1);
  assert.match(calls[0], /api\.open-meteo\.com\/v1\/forecast/);
  assert.match(calls[0], /latitude=-6\.9175/);
  assert.match(calls[0], /longitude=107\.6191/);
  assert.match(calls[0], /timezone=auto/);
  assert.match(calls[0], /current=temperature_2m/);

  assert.equal(forecast.timezone, 'Asia/Jakarta');
  assert.equal(forecast.current.temperature_2m, 27.4);
});

test('fetchForecast menolak koordinat tidak valid', async () => {
  const { json } = makeJson(FORECAST);
  await assert.rejects(() => fetchForecast({ name: 'X' }, { json }), /koordinat/);
});

test('fetchForecast memakai cache 5 menit', async () => {
  const { json, calls } = makeJson(FORECAST);
  await fetchForecast(PLACE, { json, now: () => 1000 });
  await fetchForecast(PLACE, { json, now: () => 1000 + 60 * 1000 });
  assert.equal(calls.length, 1);

  await fetchForecast(PLACE, { json, now: () => 1000 + 5 * 60 * 1000 + 1 });
  assert.equal(calls.length, 2);
});

// ── Format balasan ────────────────────────────────────────────────────────

test('buildCuacaText memuat kondisi sekarang dan prakiraan 3 hari', () => {
  const text = buildCuacaText(PLACE, FORECAST);

  assert.match(text, /CUACA — Bandung/);
  assert.match(text, /Bandung, Jawa Barat, Indonesia/);
  assert.match(text, /🕒 09:12/);
  assert.match(text, /27°C/);
  assert.match(text, /terasa 30°C/);
  assert.match(text, /Berawan/);
  assert.match(text, /78%/);
  assert.match(text, /8 km\/j/);
  assert.match(text, /Peluang hujan hari ini 60%/);
  assert.match(text, /Hari ini — 21–29°C • 60%/);
  assert.match(text, /Besok — 21–30°C • 80%/);
  assert.match(text, /Minggu — 21–31°C • 10%/);
  assert.match(text, /Sumber: Open-Meteo/);
  assert.doesNotMatch(text, /undefined|NaN/);
});

test('buildCuacaText tetap rapi walau data harian kosong', () => {
  const text = buildCuacaText(PLACE, { timezone: 'Asia/Jakarta', current: { temperature_2m: 25 }, daily: {} });

  assert.match(text, /25°C/);
  assert.doesNotMatch(text, /undefined|NaN/);
  assert.doesNotMatch(text, /Prakiraan/);
});

test('buildCuacaText tanpa suhu tidak mencetak "null"', () => {
  const text = buildCuacaText({ name: 'Entah' }, { current: {}, daily: {} });
  assert.doesNotMatch(text, /null|undefined|NaN/);
  assert.match(text, /Entah/);
});

// ── Plugin ────────────────────────────────────────────────────────────────

test('plugin mendaftarkan command cuaca tanpa bentrok command lain', () => {
  for (const command of ['cuaca', 'weather', 'cekcuaca', 'cuacaset']) {
    assert.equal(plugin.command.test(command), true, `${command} tidak dikenali`);
  }
  for (const other of ['menu', 'sholat', 'ping', 'cuacaku', 'tebaklirik']) {
    assert.equal(plugin.command.test(other), false, `${other} tidak boleh cocok`);
  }
  assert.deepEqual(plugin.tags, ['tools']);
  assert.equal(plugin.limit, false);
});
