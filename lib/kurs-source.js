/**
 * Sumber kurs — frankfurter.app (data referensi Bank Sentral Eropa / ECB).
 *
 * Alasan memilihnya: tanpa API key, tanpa batas yang mengganggu, respons <250 ms,
 * dan angkanya berasal dari bank sentral, bukan agregator. Satu-satunya
 * kekurangan yang perlu ditangani: **daftar mata uangnya terbatas** (±30 kode
 * ECB) dan kode di luar itu dibuang tanpa error — lihat `resolveCurrencies`.
 *
 * Dua cache di memori (bukan di disk):
 *   katalog mata uang — nyaris tidak berubah, TTL sehari;
 *   kurs              — ECB menerbitkan sekali sehari, TTL 30 menit cukup.
 *
 * Cache hanya menyimpan hasil yang berhasil; kegagalan selalu dilempar ke
 * pemanggil supaya bisa dicatat dan diulang siklus berikutnya.
 */
import { fetchJson } from './functions.js';

const BASE_URL = 'https://api.frankfurter.app';

const cacheTtl = {
  currencies: 24 * 60 * 60 * 1000,
  rates: 30 * 60 * 1000,
};

const cache = new Map();

/** Kosongkan cache (dipakai test). */
export function clearCache() {
  cache.clear();
}

function readCache(key, now) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now - entry.at > entry.ttl) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key, value, ttl, now) {
  cache.set(key, { at: now, value, ttl });
  return value;
}

/**
 * Daftar kode mata uang yang didukung.
 * @returns {Promise<Record<string,string>>} `{ USD: 'United States Dollar', ... }`
 */
export async function fetchCurrencies({ json = fetchJson, timeoutMs = 12000, now = Date.now } = {}) {
  const at = now();
  const cached = readCache('currencies', at);
  if (cached) return cached;

  const payload = await json(`${BASE_URL}/currencies`, { timeout: timeoutMs });
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('daftar mata uang tidak dikenali');
  }
  return writeCache('currencies', payload, cacheTtl.currencies, at);
}

/**
 * Kurs terbaru terhadap `base`.
 *
 * @param {string} base kode patokan (biasanya IDR)
 * @param {string[]} symbols mata uang yang diminta
 * @returns {Promise<{base: string, date: string, rates: Record<string, number>, missing: string[]}>}
 *   `missing` = kode yang diminta tapi tidak dikembalikan sumber (tidak didukung)
 */
export async function fetchRates(base, symbols, { json = fetchJson, timeoutMs = 12000, now = Date.now } = {}) {
  const target = String(base || 'IDR').toUpperCase();
  const list = [...new Set((symbols || []).map((code) => String(code).toUpperCase()))].filter((code) => code !== target);
  if (!list.length) throw new Error('tidak ada mata uang yang diminta');

  const key = `rates:${target}:${[...list].sort().join(',')}`;
  const at = now();
  const cached = readCache(key, at);
  if (cached) return cached;

  const url = `${BASE_URL}/latest?from=${encodeURIComponent(target)}&to=${encodeURIComponent(list.join(','))}`;
  const payload = await json(url, { timeout: timeoutMs });
  if (!payload || typeof payload.rates !== 'object' || payload.rates === null) {
    throw new Error('respons kurs tidak dikenali');
  }

  const rates = {};
  for (const [code, value] of Object.entries(payload.rates)) {
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) rates[String(code).toUpperCase()] = number;
  }

  const result = {
    base: String(payload.base || target).toUpperCase(),
    date: String(payload.date || ''),
    rates,
    missing: list.filter((code) => !(code in rates)),
  };
  return writeCache(key, result, cacheTtl.rates, at);
}

export default { fetchCurrencies, fetchRates, clearCache };
