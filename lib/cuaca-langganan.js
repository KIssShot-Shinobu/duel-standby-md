/**
 * Langganan cuaca harian — MURNI (tanpa jaringan, tanpa jam sistem).
 *
 * Polanya mengikuti langganan jadwal sholat (`lib/sholat.js`):
 *
 *   plan  -> tentukan siapa yang jatuh tempo (fungsi murni, bisa diuji)
 *   kirim  -> `lib/cuaca-runner.js` ambil prakiraan lalu kirim DM
 *   tandai -> HANYA setelah terkirim (`markSent`), supaya DM gagal dicoba lagi
 *
 * Perbedaannya: sholat punya lima waktu per hari, cuaca hanya satu — jam yang
 * dipilih user (`time`, default 06:00) menurut zona waktu kotanya sendiri.
 *
 * Koleksi database: `db.data.cuaca[jid]`.
 */

import { cleanJid } from './functions.js';
import { buildCuacaText } from './cuaca.js';

export const DEFAULT_TIME = '06:00';

/** Satu-satunya kunci kiriman harian (padanan nama waktu sholat). */
export const DAILY_KEY = 'harian';

/**
 * Normalisasi jam masukan user ke `HH:MM` 24 jam.
 * Menerima `6:30`, `06.30`, `0630`? Tidak — hanya bentuk berpenyekat supaya
 * angka seperti "30" tidak diam-diam jadi jam 00:30.
 * @returns {string|null} `null` kalau tidak valid
 */
export function normalizeTime(input) {
  const raw = String(input ?? '').trim();
  const match = raw.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Menit sejak tengah malam dari `HH:MM`. */
export function minutesOf(time) {
  const normalized = normalizeTime(time);
  if (!normalized) return null;
  const [hour, minute] = normalized.split(':').map(Number);
  return hour * 60 + minute;
}

const formatterCache = new Map();

function formatterFor(timezone) {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

/**
 * Jam lokal sebuah kota pada satu instan.
 *
 * Kecil dan sengaja disalin dari `lib/sholat.js` alih-alih diimpor: modul cuaca
 * tidak perlu bergantung pada modul sholat hanya untuk satu fungsi waktu.
 *
 * @returns {{date: string, minutes: number}} `date` = 'YYYY-MM-DD' lokal kota
 */
export function localParts(date, timezone) {
  const parts = formatterFor(timezone || 'UTC').formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = Number(pick('hour'));
  const minute = Number(pick('minute'));
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: hour * 60 + minute,
  };
}

/* ── Koleksi `db.data.cuaca` ────────────────────────────────────────────── */

/**
 * Simpan langganan. Satu user = satu kota; mendaftar ulang menimpa.
 *
 * `jid` = identitas (hasil penyelesaian LID -> nomor), `sendTo` = alamat DM
 * yang WhatsApp pakai saat mendaftar (biasanya `…@lid`). Dipisah karena
 * kiriman "dingin" ke nomor tidak terantar sejak WhatsApp memakai LID.
 *
 * @returns {object|null} `null` kalau jam atau koordinat tidak valid
 */
export function subscribe(db, jid, place, { time = DEFAULT_TIME, sendTo = null, now = Date.now() } = {}) {
  const normalized = normalizeTime(time);
  if (!normalized) return null;
  if (!Number.isFinite(Number(place?.latitude)) || !Number.isFinite(Number(place?.longitude))) return null;

  if (!db.data.cuaca) db.data.cuaca = {};
  const previous = db.data.cuaca[jid];

  const record = {
    jid,
    sendTo: sendTo || null,
    place: {
      name: String(place.name || ''),
      region: String(place.region || ''),
      country: String(place.country || ''),
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
      timezone: String(place.timezone || 'UTC'),
    },
    time: normalized,
    enabled: true,
    // Peringatan perubahan (hujan/badai/suhu turun) di luar ringkasan harian.
    // Didaftarkan saat berlangganan, dimatikan user lewat `.cuacasub alarm off`.
    alerts: previous ? previous.alerts !== false : true,
    alert: previous?.alert || null,
    alertDay: previous?.alertDay || null,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    // Jadwal hari ini dihitung dari nol setiap kali mendaftar ulang.
    sent: { date: '', keys: [] },
    attempts: null,
  };

  db.data.cuaca[jid] = record;
  db.touch?.();
  return record;
}

/** Hapus langganan. `true` bila ada yang dihapus. */
export function unsubscribe(db, jid) {
  if (!db.data?.cuaca?.[jid]) return false;
  delete db.data.cuaca[jid];
  db.touch?.();
  return true;
}

export function getSubscription(db, jid) {
  return db.data?.cuaca?.[jid] ?? null;
}

/** Semua langganan aktif — dipakai sweep. */
export function listActiveSubscriptions(db) {
  return Object.values(db.data?.cuaca || {}).filter((sub) => sub?.enabled);
}

/** Ubah jam kirim tanpa mengubah kota. @returns {object|null} */
export function setTime(db, jid, time, { now = Date.now() } = {}) {
  const record = getSubscription(db, jid);
  const normalized = normalizeTime(time);
  if (!record || !normalized) return null;
  record.time = normalized;
  record.updatedAt = now;
  // Jam berubah: kiriman hari ini dihitung ulang, jangan sampai terlewat
  // hanya karena jam lama sudah lewat.
  record.sent = { date: '', keys: [] };
  record.attempts = null;
  db.touch?.();
  return record;
}

/**
 * Alamat DM untuk sebuah langganan (lihat catatan LID di `subscribe`).
 * Record lama tanpa `sendTo` dicarikan LID-nya lewat `lidMap` terbalik.
 */
export function sendTargetFor(db, sub) {
  if (!sub) return '';
  if (sub.sendTo) return String(sub.sendTo);

  const jid = cleanJid(sub.jid || '');
  if (!jid) return '';
  for (const [lid, pn] of Object.entries(db?.data?.lidMap || {})) {
    if (pn && cleanJid(pn) === jid) return cleanJid(lid);
  }
  return jid;
}

/* ── Jatuh tempo & penandaan ────────────────────────────────────────────── */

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
 * Di luar jendela berarti bot sempat mati — notifikasinya dibuang supaya user
 * tidak dikirimi cuaca pagi pada malam hari. Yang sudah terkirim hari ini tidak
 * diulang; percobaan gagal diberi jeda dan dibatasi seperti pada sholat.
 *
 * @returns {{due: boolean, reason: string, date: string}}
 */
export function dueState(sub, { now = Date.now(), graceMinutes = 90, retryAfterMs = 0, maxAttempts = Infinity } = {}) {
  const timezone = sub?.place?.timezone || 'UTC';
  const target = minutesOf(sub?.time);
  if (target === null) return { due: false, reason: 'invalid-time', date: '' };

  const { date, minutes } = localParts(new Date(now), timezone);
  const alreadySent = sub.sent?.date === date ? sub.sent.keys || [] : [];
  if (alreadySent.includes(DAILY_KEY)) return { due: false, reason: 'already-sent', date };

  const elapsed = minutes - target;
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
 * dilakukan runner hanya setelah pengiriman berhasil.
 *
 * @returns {{sends: object[], skipped: {jid: string, reason: string}[]}}
 */
export function planDailySweep(db, config, { now = Date.now() } = {}) {
  const sends = [];
  const skipped = [];
  const graceMinutes = config?.cuaca?.graceMinutes ?? 90;
  const retryAfterMs = config?.cuaca?.retryAfterMs ?? 5 * 60 * 1000;
  const maxAttempts = config?.cuaca?.maxAttempts ?? 3;

  for (const sub of listActiveSubscriptions(db)) {
    const state = dueState(sub, { now, graceMinutes, retryAfterMs, maxAttempts });
    if (!state.due) {
      skipped.push({ jid: sub.jid, reason: state.reason });
      continue;
    }

    sends.push({
      jid: sub.jid,
      to: sendTargetFor(db, sub),
      date: state.date,
      time: sub.time,
      place: sub.place,
    });
  }

  return { sends, skipped };
}

/** Tandai kiriman berhasil; idempoten dan reset otomatis saat tanggal berganti. */
export function markSent(db, send) {
  const sub = db.data?.cuaca?.[send?.jid];
  if (!sub) return false;

  if (sub.sent?.date !== send.date || !Array.isArray(sub.sent?.keys)) {
    sub.sent = { date: send.date, keys: [] };
  }
  if (!sub.sent.keys.includes(DAILY_KEY)) sub.sent.keys.push(DAILY_KEY);

  // Percobaan gagal sebelumnya tidak relevan lagi begitu berhasil terkirim.
  if (sub.attempts?.date === send.date && sub.attempts?.key === DAILY_KEY) sub.attempts = null;

  db.touch?.();
  return true;
}

/** Catat percobaan yang GAGAL (dipakai untuk jeda & batas percobaan). */
export function markAttempt(db, send, { now = Date.now() } = {}) {
  const sub = db.data?.cuaca?.[send?.jid];
  if (!sub) return 0;

  const count = attemptsOf(sub, send.date).count + 1;
  sub.attempts = { date: send.date, key: DAILY_KEY, count, lastAt: now };
  db.touch?.();
  return count;
}

/* ── Teks ───────────────────────────────────────────────────────────────── */

/** Teks DM harian: judul + isi prakiraan yang sama dengan `.cuaca`. */
export function buildDailyText(sub, forecast) {
  // `heading: false` — judul "CUACA — …" tidak diulang; DM memakai judulnya sendiri.
  const isi = buildCuacaText(sub?.place, forecast, { heading: false });
  return [`☀️ *CUACA HARIAN — ${sub?.place?.name || 'Kota'}*`, `⏰ Jadwal kirim ${sub?.time || DEFAULT_TIME}`, '', isi]
    .join('\n')
    .trim();
}

/** Ringkasan satu baris untuk status langganan. */
export function describeSubscription(sub) {
  if (!sub) return 'Kamu belum berlangganan cuaca harian.';
  const tempat = [sub.place?.name, sub.place?.region, sub.place?.country].filter(Boolean).join(', ');
  return [`📍 ${tempat}`, `⏰ Setiap hari ${sub.time} (${sub.place?.timezone || 'UTC'})`].join('\n');
}
export default {
  DEFAULT_TIME,
  DAILY_KEY,
  normalizeTime,
  minutesOf,
  localParts,
  subscribe,
  unsubscribe,
  getSubscription,
  listActiveSubscriptions,
  setTime,
  sendTargetFor,
  dueState,
  planDailySweep,
  markSent,
  markAttempt,
  buildDailyText,
  describeSubscription,
};
