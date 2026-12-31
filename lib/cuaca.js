/**
 * Cuaca terkini & prakiraan singkat dari Open-Meteo.
 *
 * Open-Meteo dipilih karena **tidak butuh API key** (prinsip proyek: fitur inti
 * jalan tanpa kunci) dan mengembalikan JSON biasa. Dua endpoint dipakai:
 *
 *   - geocoding  : nama kota -> koordinat (sekaligus negara & zona waktu)
 *   - forecast   : koordinat -> kondisi sekarang + prakiraan harian
 *
 * Semua panggilan HTTP lewat `fetchJson` dari lib/functions.js supaya timeout
 * dan cek status konsisten dengan modul lain (mis. lib/sholat-source.js).
 *
 * Modul ini tidak tahu apa-apa soal WhatsApp: plugin tinggal memanggil
 * `geocodeCity` + `fetchForecast` lalu `buildCuacaText` untuk teks balasan.
 */
import { fetchJson } from './functions.js';

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** Kode cuaca WMO (dipakai Open-Meteo) -> label Indonesia + emoji. */
const WEATHER_CODES = {
  0: { label: 'Cerah', emoji: '☀️', night: '🌙' },
  1: { label: 'Cerah berawan', emoji: '🌤️', night: '🌙' },
  2: { label: 'Berawan', emoji: '⛅' },
  3: { label: 'Mendung', emoji: '☁️' },
  45: { label: 'Berkabut', emoji: '🌫️' },
  48: { label: 'Kabut beku', emoji: '🌫️' },
  51: { label: 'Gerimis ringan', emoji: '🌦️' },
  53: { label: 'Gerimis', emoji: '🌦️' },
  55: { label: 'Gerimis lebat', emoji: '🌧️' },
  56: { label: 'Gerimis beku', emoji: '🌧️' },
  57: { label: 'Gerimis beku lebat', emoji: '🌧️' },
  61: { label: 'Hujan ringan', emoji: '🌧️' },
  63: { label: 'Hujan', emoji: '🌧️' },
  65: { label: 'Hujan lebat', emoji: '🌧️' },
  66: { label: 'Hujan beku', emoji: '🌧️' },
  67: { label: 'Hujan beku lebat', emoji: '🌧️' },
  71: { label: 'Salju ringan', emoji: '🌨️' },
  73: { label: 'Salju', emoji: '🌨️' },
  75: { label: 'Salju lebat', emoji: '🌨️' },
  77: { label: 'Butir salju', emoji: '🌨️' },
  80: { label: 'Hujan lokal', emoji: '🌦️' },
  81: { label: 'Hujan lokal lebat', emoji: '🌧️' },
  82: { label: 'Hujan lokal sangat lebat', emoji: '⛈️' },
  85: { label: 'Hujan salju', emoji: '🌨️' },
  86: { label: 'Hujan salju lebat', emoji: '🌨️' },
  95: { label: 'Badai petir', emoji: '⛈️' },
  96: { label: 'Badai petir + hujan es', emoji: '⛈️' },
  99: { label: 'Badai petir + hujan es lebat', emoji: '⛈️' },
};

/** Terjemahkan kode WMO; kode tak dikenal tetap tampil wajar. */
export function describeWeather(code, { isDay = true } = {}) {
  const entry = WEATHER_CODES[Number(code)];
  if (!entry) return { label: 'Tidak diketahui', emoji: '🌡️' };
  const emoji = !isDay && entry.night ? entry.night : entry.emoji;
  return { label: entry.label, emoji };
}

// ── Cache ────────────────────────────────────────────────────────────────
// Katalog kota hampir tidak berubah (24 jam); prakiraan cukup 5 menit supaya
// angka masih relevan tapi tidak menembak API setiap kali dipanggil.

const cache = new Map();

const cacheTtl = { geo: 24 * 60 * 60 * 1000, forecast: 5 * 60 * 1000 };

function readCache(key, now) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key, value, ttl, now) {
  // jaga ukuran tetap kecil; entri paling lama dibuang lebih dulu
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expiresAt: now + ttl });
  return value;
}

/** Kosongkan cache — dipakai tes, bukan oleh bot. */
export function clearCuacaCache() {
  cache.clear();
}

// ── Jaringan ─────────────────────────────────────────────────────────────

/**
 * Cari kota berdasarkan nama.
 * @returns {Promise<null | {name: string, region: string, country: string, latitude: number, longitude: number, timezone: string}>}
 */
export async function geocodeCity(name, { json = fetchJson, timeoutMs = 12000, now = Date.now } = {}) {
  const query = String(name || '').trim();
  if (!query) return null;

  const key = `geo:${query.toLowerCase()}`;
  const cached = readCache(key, now());
  if (cached) return cached;

  const url = new URL(GEOCODE_URL);
  url.searchParams.set('name', query);
  url.searchParams.set('count', '5');
  url.searchParams.set('language', 'id');
  url.searchParams.set('format', 'json');

  const payload = await json(url, { timeout: timeoutMs });
  const hit = payload?.results?.[0];
  if (!hit) return null;

  const place = {
    name: hit.name || query,
    region: hit.admin1 || '',
    country: hit.country || '',
    latitude: Number(hit.latitude),
    longitude: Number(hit.longitude),
    timezone: hit.timezone || 'UTC',
  };
  return writeCache(key, place, cacheTtl.geo, now());
}

/**
 * Ambil kondisi sekarang + prakiraan harian untuk sebuah koordinat.
 * @returns {Promise<{timezone: string, current: object, daily: object}>}
 */
export async function fetchForecast(place, { json = fetchJson, days = 3, timeoutMs = 12000, now = Date.now } = {}) {
  const latitude = Number(place?.latitude);
  const longitude = Number(place?.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('koordinat kota tidak valid');
  }

  const key = `fc:${latitude.toFixed(2)},${longitude.toFixed(2)},${days}`;
  const cached = readCache(key, now());
  if (cached) return cached;

  const url = new URL(FORECAST_URL);
  url.searchParams.set('latitude', String(latitude));
  url.searchParams.set('longitude', String(longitude));
  url.searchParams.set('current', 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day');
  url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max');
  // Per jam, untuk peringatan perubahan cuaca (lib/cuaca-alert.js): hujan
  // dalam beberapa jam ke depan tidak terlihat dari data harian saja.
  url.searchParams.set('hourly', 'precipitation_probability,weather_code,temperature_2m');
  url.searchParams.set('timezone', 'auto');
  url.searchParams.set('forecast_days', String(Math.min(Math.max(Number(days) || 3, 1), 7)));

  const payload = await json(url, { timeout: timeoutMs });
  const forecast = {
    timezone: payload?.timezone || place?.timezone || 'UTC',
    current: payload?.current || {},
    daily: payload?.daily || {},
    hourly: payload?.hourly || {},
  };
  return writeCache(key, forecast, cacheTtl.forecast, now());
}

// ── Format balasan ───────────────────────────────────────────────────────

const round = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : null);

/** Nama hari untuk indeks prakiraan ke-`index` (0 = Hari ini, 1 = Besok). */
function dayLabel(time, index, timezone) {
  if (index === 0) return 'Hari ini';
  if (index === 1) return 'Besok';
  const date = new Date(`${time}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return `Hari ${index + 1}`;
  try {
    return new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: timezone || 'UTC' }).format(date);
  } catch {
    return `Hari ${index + 1}`;
  }
}

/** Jam lokal dari `current.time` (format "YYYY-MM-DDTHH:MM"). */
function clockOf(time) {
  const match = String(time || '').match(/T(\d{2}:\d{2})/);
  return match ? match[1] : '';
}

/**
 * Susun teks balasan `.cuaca`.
 * Fungsi murni supaya bisa diuji tanpa jaringan.
 */
export function buildCuacaText(place, forecast, { heading = true } = {}) {
  const current = forecast?.current || {};
  const daily = forecast?.daily || {};
  const timezone = forecast?.timezone || place?.timezone || 'UTC';
  const weather = describeWeather(current.weather_code, { isDay: Number(current.is_day) !== 0 });

  const location = [place?.name, place?.region, place?.country].filter(Boolean).join(', ');
  const temp = round(current.temperature_2m);
  const feels = round(current.apparent_temperature);
  const humidity = round(current.relative_humidity_2m);
  const wind = round(current.wind_speed_10m);
  const clock = clockOf(current.time);

  const times = Array.isArray(daily.time) ? daily.time : [];
  const rain = Array.isArray(daily.precipitation_probability_max) ? daily.precipitation_probability_max : [];
  const rows = times.slice(0, 3).map((time, index) => {
    const day = describeWeather(daily.weather_code?.[index]);
    const low = round(daily.temperature_2m_min?.[index]);
    const high = round(daily.temperature_2m_max?.[index]);
    const chance = round(rain[index]);
    const detail = [
      low !== null && high !== null ? `${low}–${high}°C` : '',
      chance !== null ? `${chance}%` : '',
      day.emoji,
    ]
      .filter(Boolean)
      .join(' • ');
    return detail ? `• ${dayLabel(time, index, timezone)} — ${detail}` : `• ${dayLabel(time, index, timezone)}`;
  });

  const todayChance = round(rain[0]);
  const lines = [
    heading ? `${weather.emoji} *CUACA — ${place?.name || 'Kota'}*` : '',
    location || '',
    clock ? `🕒 ${clock} waktu setempat` : '',
    '',
    temp !== null ? `🌡️ *${temp}°C*${feels !== null ? ` — terasa ${feels}°C` : ''}` : '',
    `${weather.emoji} ${weather.label}`,
    humidity !== null || wind !== null
      ? `💧 ${humidity !== null ? `${humidity}%` : '-'} • 💨 ${wind !== null ? `${wind} km/j` : '-'}`
      : '',
    todayChance !== null ? `🌧️ Peluang hujan hari ini ${todayChance}%` : '',
    rows.length ? `\n📅 *Prakiraan ${rows.length} hari*` : '',
    ...rows,
    '',
    '_Sumber: Open-Meteo_',
  ];

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export default { geocodeCity, fetchForecast, buildCuacaText, describeWeather, clearCuacaCache };
