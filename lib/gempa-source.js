/**
 * Sumber data gempa — BMKG (gratis, tanpa API key).
 *
 * Satu-satunya modul gempa yang menyentuh jaringan. Tiga endpoint dipakai:
 *
 *   autogempa.json     -> gempa terbaru (magnitudo apa pun)
 *   gempaterkini.json  -> 15 gempa terakhir M5.0+, punya field `Potensi`
 *   gempadirasakan.json -> 15 gempa terakhir yang dirasakan, punya `Dirasakan`
 *
 * Yang penting: `Potensi` (ancaman tsunami) HANYA ada di "terkini", sedangkan
 * `Dirasakan` HANYA ada di "dirasakan". Karena itu peringatan mengambil
 * gabungan keduanya — gempa M4 yang dirasakan tidak akan pernah muncul di
 * "terkini", dan gempa M5.5 tanpa keterangan dirasakan tetap perlu `Potensi`.
 *
 * Respons BMKG berupa JSON murni tanpa header CORS khusus; `fetchJson` dipakai
 * supaya timeout dan cek status tidak ditulis ulang.
 */
import { fetchJson } from './functions.js';
import { parseFeed, parseQuake } from './gempa.js';

const BASE = 'https://data.bmkg.go.id/DataMKG/TEWS';

/** Cache pendek: sweep berjalan tiap beberapa menit, BMKG tidak perlu dihajar. */
const TTL_MS = 60 * 1000;

const cache = new Map();

/** Kosongkan cache (dipakai test). */
export function clearCache() {
  cache.clear();
}

async function getPayload(config, name, json, now) {
  const cached = cache.get(name);
  if (cached && now - cached.at < TTL_MS) return cached.payload;

  const timeout = config?.gempa?.timeoutMs ?? 15000;
  const payload = await json(`${BASE}/${name}.json`, { timeout });

  // BMKG kadang membalas halaman HTML saat gangguan; itu bukan gempa.
  if (!payload || typeof payload !== 'object') throw new Error('respons BMKG tidak dikenali');

  cache.set(name, { at: now, payload });
  return payload;
}

/** Gempa terbaru (objek tunggal). @returns {Promise<object|null>} */
export async function fetchLatest(config, { json = fetchJson, now = Date.now } = {}) {
  const payload = await getPayload(config, 'autogempa', json, now());
  const quake = parseQuake(payload?.Infogempa?.gempa, { source: 'autogempa' });
  if (!quake) throw new Error('data gempa terbaru tidak lengkap');
  return quake;
}

/** 15 gempa terakhir M5.0+. @returns {Promise<object[]>} */
export async function fetchRecent(config, { json = fetchJson, now = Date.now } = {}) {
  const payload = await getPayload(config, 'gempaterkini', json, now());
  return parseFeed(payload, { source: 'terkini' });
}

/** 15 gempa terakhir yang dirasakan. @returns {Promise<object[]>} */
export async function fetchFelt(config, { json = fetchJson, now = Date.now } = {}) {
  const payload = await getPayload(config, 'gempadirasakan', json, now());
  return parseFeed(payload, { source: 'dirasakan' });
}

export default { fetchLatest, fetchRecent, fetchFelt, clearCache };
