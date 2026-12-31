/**
 * Gempa bumi — logika MURNI (tanpa jaringan, tanpa jam sistem).
 *
 * Berbeda dari cuaca: gempa bukan prakiraan, tapi **peristiwa**. Karena itu
 * tidak ada "jatuh tempo harian". Aturannya:
 *
 *   feed  -> `lib/gempa-source.js` mengambil daftar gempa terbaru dari BMKG
 *   saring -> di sini: magnitudo, radius dari kota user, jam tenang
 *   kirim  -> `lib/gempa-runner.js` mengirim DM untuk yang lolos saring
 *   catat  -> kunci peristiwa disimpan per pelanggan, supaya tidak dobel
 *
 * Dedupe disimpan **per pelanggan**, bukan global: kalau pengiriman ke satu
 * orang gagal, dia masih dapat kesempatan di siklus berikutnya tanpa membuat
 * orang lain menerima pesan yang sama dua kali.
 *
 * Satu pengecualian menimpa semua filter: **potensi tsunami**. Peringatan
 * tsunami tidak boleh tertahan oleh ambang magnitudo, radius, jam tenang, atau
 * kuota harian — itu satu-satunya pesan di modul ini yang menyangkut nyawa.
 */

/** Nilai bawaan; bisa ditimpa lewat `config.gempa`. */
export const GEMPA_DEFAULTS = {
  /** magnitudo minimum yang diperingatkan (feed BMKG "terkini" mulai M5.0) */
  minMagnitude: 5.0,
  /** radius dari kota pelanggan; 0 = seluruh Indonesia */
  radiusKm: 300,
  /** magnitudo yang dianggap kritis: menembus jam tenang */
  criticalMagnitude: 6.0,
  /** gempa lebih tua dari ini tidak dikirim (mis. bot baru hidup lagi) */
  maxAgeMinutes: 120,
  /** jam tenang untuk gempa biasa */
  quietStart: 23,
  quietEnd: 5,
  /** batas peringatan non-kritis per hari, per pelanggan */
  maxPerDay: 12,
  /** kunci peristiwa yang disimpan per pelanggan */
  keyLimit: 30,
};

/* ── Parsing ────────────────────────────────────────────────────────────── */

const HEMISPHERE = { LU: 1, LS: -1, BT: 1, BB: -1, U: 1, S: -1, T: 1, B: -1 };

/** "10.79 LS" -> -10.79 ; "96.74 BT" -> 96.74 */
function degreeValue(text) {
  const match = String(text ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([A-Z]{1,2})?$/i);
  if (!match) return NaN;
  const value = Number(match[1]);
  const sign = HEMISPHERE[(match[2] || '').toUpperCase()];
  return Number.isFinite(sign) ? value * sign : value;
}

/** "10 km" -> 10 */
function depthValue(text) {
  const match = String(text ?? '').match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

/**
 * Apakah `Potensi` menyatakan ancaman tsunami?
 *
 * Perhatikan: BMKG menulis "Tidak berpotensi tsunami" untuk gempa biasa, dan
 * teks itu MEMUAT frasa "berpotensi tsunami". Karena itu "tidak" harus dicek
 * lebih dulu — kalau tidak, setiap gempa biasa akan jadi peringatan tsunami.
 */
export function isTsunamiPotential(potensi) {
  const text = String(potensi ?? '').toLowerCase();
  if (!text || !text.includes('tsunami')) return false;
  return !/\btidak\b/.test(text);
}

/**
 * Normalisasi satu entri BMKG.
 *
 * `Coordinates` sudah memuat tanda ("-10.79,117.26"); `Lintang`/`Bujur` dipakai
 * sebagai cadangan kalau bentuknya berubah.
 *
 * @returns {object|null} `null` kalau data tidak lengkap (jangan menebak)
 */
export function parseQuake(raw, { source = 'terkini' } = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const at = Date.parse(raw.DateTime ?? '');
  if (!Number.isFinite(at)) return null;

  const magnitude = Number(raw.Magnitude);
  if (!Number.isFinite(magnitude)) return null;

  let [lat, lon] = String(raw.Coordinates ?? '')
    .split(',')
    .map((part) => Number(String(part).trim()));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    lat = degreeValue(raw.Lintang);
    lon = degreeValue(raw.Bujur);
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const tsunamiNote = String(raw.Potensi ?? '').trim();
  // Kunci sengaja TIDAK memuat magnitudo: BMKG sering merevisi magnitudo
  // (5.6 -> 5.2). Kalau magnitudo ikut jadi kunci, revisi itu akan dikirim
  // sebagai gempa baru dan terasa seperti spam.
  const key = `${new Date(at).toISOString()}|${lat.toFixed(2)},${lon.toFixed(2)}`;

  return {
    key,
    at,
    magnitude,
    depthKm: depthValue(raw.Kedalaman),
    lat,
    lon,
    region: String(raw.Wilayah ?? '').trim(),
    tsunami: isTsunamiPotential(tsunamiNote),
    tsunamiNote,
    felt: String(raw.Dirasakan ?? '').trim(),
    local: {
      tanggal: String(raw.Tanggal ?? '').trim(),
      jam: String(raw.Jam ?? '').trim(),
    },
    shakemap: String(raw.Shakemap ?? '').trim(),
    source,
  };
}

/** Ambil `Infogempa.gempa` dari payload BMKG, apa pun bentuknya (objek/array). */
export function feedItems(payload) {
  const gempa = payload?.Infogempa?.gempa ?? payload?.gempa ?? payload;
  if (Array.isArray(gempa)) return gempa;
  // Objek tanpa medan gempa (mis. `{}` dari respons rusak) BUKAN satu gempa.
  // Tanpa penjagaan ini, payload kosong menjadi satu peristiwa palsu.
  if (gempa && typeof gempa === 'object' && ('DateTime' in gempa || 'Magnitude' in gempa)) return [gempa];
  return [];
}

/** Normalisasi seluruh payload jadi daftar gempa yang valid. */
export function parseFeed(payload, { source = 'terkini' } = {}) {
  return feedItems(payload)
    .map((item) => parseQuake(item, { source }))
    .filter(Boolean);
}

/**
 * Gabungkan beberapa feed (M5+ dan "dirasakan") tanpa duplikat.
 *
 * Keduanya sering memuat gempa yang sama dengan field berbeda: `Potensi` hanya
 * ada di feed "terkini", `Dirasakan` hanya di "dirasakan". Yang digabung hanya
 * field yang kosong, dan potensi tsunami selalu menang kalau salah satu
 * sumber menyebutkannya.
 *
 * @returns {object[]} terbaru lebih dulu
 */
export function mergeQuakes(...lists) {
  const byKey = new Map();

  for (const list of lists) {
    for (const quake of list || []) {
      if (!quake?.key) continue;
      const previous = byKey.get(quake.key);
      if (!previous) {
        byKey.set(quake.key, { ...quake });
        continue;
      }
      if (quake.tsunami && !previous.tsunami) previous.tsunami = true;
      if (quake.tsunamiNote && !previous.tsunamiNote) {
        previous.tsunamiNote = quake.tsunamiNote;
        previous.tsunami = quake.tsunami || previous.tsunami;
      }
      if (!previous.felt && quake.felt) previous.felt = quake.felt;
      if (!previous.shakemap && quake.shakemap) previous.shakemap = quake.shakemap;
      if (!previous.depthKm && quake.depthKm) previous.depthKm = quake.depthKm;
    }
  }

  return [...byKey.values()].sort((a, b) => b.at - a.at);
}

/* ── Jarak ──────────────────────────────────────────────────────────────── */

/** Jarak great-circle (km) antara dua titik `{lat, lon}`. */
export function distanceKm(a, b) {
  if (!a || !b) return null;
  const toRad = (degree) => (degree * Math.PI) / 180;
  const dLat = toRad(Number(b.lat) - Number(a.lat));
  const dLon = toRad(Number(b.lon) - Number(a.lon));
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(Number(a.lat))) * Math.cos(toRad(Number(b.lat))) * Math.sin(dLon / 2) ** 2;
  if (!Number.isFinite(h)) return null;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ── Langganan (koleksi `db.data.gempa`) ────────────────────────────────── */

/** Batas wajar magnitudo/radius; masukan di luar itu ditolak, bukan dipaksa. */
export function validMagnitude(value) {
  const magnitude = Number(value);
  if (!Number.isFinite(magnitude)) return null;
  if (magnitude < 1 || magnitude > 10) return null;
  return Math.round(magnitude * 10) / 10;
}

export function validRadius(value) {
  const radius = Number(value);
  if (!Number.isFinite(radius)) return null;
  if (radius < 0 || radius > 2000) return null;
  return Math.round(radius);
}

/**
 * Simpan langganan peringatan gempa.
 *
 * `place` opsional: tanpa kota, semua gempa yang lolos ambang magnitudo
 * dikirim (seluruh Indonesia). Dengan kota, ditambah filter radius.
 *
 * @returns {object|null} `null` kalau masukan tidak valid
 */
export function subscribe(db, jid, { place = null, minMagnitude, radiusKm, sendTo = null, now = Date.now() } = {}) {
  const magnitude = minMagnitude === undefined ? GEMPA_DEFAULTS.minMagnitude : validMagnitude(minMagnitude);
  const radius = radiusKm === undefined ? GEMPA_DEFAULTS.radiusKm : validRadius(radiusKm);
  if (magnitude === null || radius === null) return null;

  if (!db.data.gempa) db.data.gempa = {};
  const previous = db.data.gempa[jid];

  const record = {
    jid,
    sendTo: sendTo || previous?.sendTo || null,
    enabled: previous ? previous.enabled !== false : true,
    minMagnitude: magnitude,
    radiusKm: radius,
    place: place
      ? {
          name: String(place.name || ''),
          latitude: Number(place.latitude),
          longitude: Number(place.longitude),
          timezone: place.timezone ? String(place.timezone) : null,
        }
      : previous?.place || null,
    // Kunci peristiwa yang sudah dikirim ke orang ini (dedupe per pelanggan).
    alertKeys: Array.isArray(previous?.alertKeys) ? previous.alertKeys.slice(0, GEMPA_DEFAULTS.keyLimit) : [],
    alertDay: previous?.alertDay || null,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
  };

  if (!Number.isFinite(record.place?.latitude) || !Number.isFinite(record.place?.longitude)) {
    record.place = null;
  }

  db.data.gempa[jid] = record;
  db.touch?.();
  return record;
}

export function unsubscribe(db, jid) {
  if (!db.data?.gempa?.[jid]) return false;
  delete db.data.gempa[jid];
  db.touch?.();
  return true;
}

export function getSubscription(db, jid) {
  return db.data?.gempa?.[jid] ?? null;
}

export function listActiveSubscriptions(db) {
  return Object.values(db.data?.gempa || {}).filter((sub) => sub?.enabled);
}

/** Ubah ambang/radius tanpa mendaftar ulang. @returns {object|null} */
export function updateSubscription(db, jid, patch = {}, { now = Date.now() } = {}) {
  const sub = getSubscription(db, jid);
  if (!sub) return null;

  if (patch.minMagnitude !== undefined) {
    const magnitude = validMagnitude(patch.minMagnitude);
    if (magnitude === null) return null;
    sub.minMagnitude = magnitude;
  }
  if (patch.radiusKm !== undefined) {
    const radius = validRadius(patch.radiusKm);
    if (radius === null) return null;
    sub.radiusKm = radius;
  }
  if (patch.place !== undefined) {
    sub.place =
      patch.place && Number.isFinite(Number(patch.place.latitude))
        ? {
            name: String(patch.place.name || ''),
            latitude: Number(patch.place.latitude),
            longitude: Number(patch.place.longitude),
            timezone: patch.place.timezone ? String(patch.place.timezone) : null,
          }
        : null;
  }
  if (patch.enabled !== undefined) sub.enabled = Boolean(patch.enabled);

  sub.updatedAt = now;
  db.touch?.();
  return sub;
}

/* ── Penyaringan ────────────────────────────────────────────────────────── */

const isCritical = (sub, quake) =>
  Boolean(quake?.tsunami) || quake.magnitude >= (sub?.criticalMagnitude ?? GEMPA_DEFAULTS.criticalMagnitude);

const inQuietHours = (hour, start, end) => (start <= end ? hour >= start && hour < end : hour >= start || hour < end);

/**
 * Jam lokal kota pelanggan pada satu instan.
 *
 * Dipakai untuk jam tenang: jam server bisa berbeda dari jam user, dan
 * "jangan bangunkan saya jam 3 pagi" harus mengikuti jam rumah user, bukan
 * jam mesin bot. Kalau zona waktu kota tidak diketahui, jam server dipakai
 * apa adanya (jangan menebak offset).
 */
export function localHour(date, timezone) {
  if (!timezone) return new Date(date).getHours();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(date));
    const hour = Number(parts.find((part) => part.type === 'hour')?.value);
    return Number.isInteger(hour) ? hour : new Date(date).getHours();
  } catch {
    return new Date(date).getHours();
  }
}

/** Tanggal lokal (YYYY-MM-DD) untuk kuota harian. */
function localDate(date, timezone) {
  if (!timezone) return new Date(date).toISOString().slice(0, 10);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(date));
  } catch {
    return new Date(date).toISOString().slice(0, 10);
  }
}

/**
 * Apakah gempa ini harus dikirim ke pelanggan ini?
 *
 * Urutan pengecekan penting: "sudah dikirim" lebih dulu daripada "terlalu
 * kecil", supaya log tidak melaporkan alasan yang salah untuk peristiwa yang
 * memang sudah lewat.
 *
 * Tsunami menembus semua filter (magnitudo, radius, jam tenang, kuota):
 * peringatan tsunami tidak boleh tertahan karena ambang yang dipilih user.
 *
 * @returns {{ok: boolean, reason: string, distance?: number|null}}
 */
export function matchQuake(sub, quake, { now = Date.now(), options = {}, hour } = {}) {
  if (!sub?.enabled) return { ok: false, reason: 'disabled' };
  if (!quake?.key) return { ok: false, reason: 'invalid' };
  if ((sub.alertKeys || []).includes(quake.key)) return { ok: false, reason: 'already-sent' };

  const opt = { ...GEMPA_DEFAULTS, ...(options || {}) };
  const ageMinutes = (now - quake.at) / 60000;
  if (ageMinutes > (Number(opt.maxAgeMinutes) || GEMPA_DEFAULTS.maxAgeMinutes)) {
    return { ok: false, reason: 'too-old' };
  }

  const critical = isCritical(sub, quake);
  const minMagnitude = Number(sub.minMagnitude) || GEMPA_DEFAULTS.minMagnitude;

  if (!quake.tsunami && quake.magnitude < minMagnitude) return { ok: false, reason: 'too-small' };

  // Radius dihitung sekali dan ikut dikembalikan supaya teks bisa menyebutnya.
  let distance = null;
  if (sub.place) {
    distance = distanceKm({ lat: sub.place.latitude, lon: sub.place.longitude }, quake);
    const radius = Number(sub.radiusKm) || 0;
    // `radiusKm = 0` berarti tanpa filter lokasi.
    //
    // Radius TETAP berlaku untuk gempa kuat: "M6 di luar 300 km" bukan urusan
    // user yang memasang radius, dan gempa kuat tidak butuh tindakan darurat
    // seperti tsunami. Pilihan geografis eksplisit user dihormati.
    if (!quake.tsunami && radius > 0 && Number.isFinite(distance) && distance > radius) {
      return { ok: false, reason: 'too-far', distance };
    }
  }

  const hourOfDay = Number.isInteger(hour) ? hour : localHour(now, sub.place?.timezone);
  if (!critical && inQuietHours(hourOfDay, opt.quietStart, opt.quietEnd)) {
    return { ok: false, reason: 'quiet', distance };
  }

  if (!critical) {
    const today = localDate(now, sub.place?.timezone);
    const day = sub.alertDay?.date === today ? Number(sub.alertDay.count) || 0 : 0;
    if (day >= opt.maxPerDay) return { ok: false, reason: 'quota', distance };
  }

  return { ok: true, reason: quake.tsunami ? 'tsunami' : critical ? 'critical' : 'ok', distance };
}

/**
 * Catat satu peristiwa sudah dikirim ke pelanggan ini.
 *
 * Dipanggil HANYA setelah DM benar-benar terkirim, sehingga kegagalan masih
 * bisa dicoba pada siklus berikutnya (gempa masih hangat selama beberapa menit).
 */
export function markDelivered(db, sub, quake, { now = Date.now(), hour } = {}) {
  if (!sub || !quake?.key) return false;

  sub.alertKeys = [quake.key, ...(sub.alertKeys || []).filter((key) => key !== quake.key)].slice(
    0,
    GEMPA_DEFAULTS.keyLimit,
  );

  const critical = isCritical(sub, quake);
  if (!critical) {
    const today = localDate(now, sub.place?.timezone);
    const count = sub.alertDay?.date === today ? Number(sub.alertDay.count) || 0 : 0;
    sub.alertDay = { date: today, count: count + 1 };
  }

  db.touch?.();
  return true;
}

/* ── Teks ───────────────────────────────────────────────────────────────── */

const oneDecimal = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(1) : '?');

/**
 * Emoji untuk catatan `Potensi`.
 *
 * BMKG memakai medan yang sama untuk dua hal berbeda: ancaman tsunami
 * ("Tidak/Berpotensi tsunami") dan keterangan umum ("Gempa ini dirasakan untuk
 * diteruskan pada masyarakat"). Memberi emoji gelombang pada yang kedua
 * menyesatkan, jadi emojinya dipilih dari isi catatan.
 */
const noteEmoji = (note) => (/tsunami/i.test(String(note ?? '')) ? '🌊' : 'ℹ️');

/** Teks satu gempa; `distance` hanya diisi kalau pelanggan memakai filter kota. */
export function buildAlertText(sub, quake, { distance = null } = {}) {
  const size = oneDecimal(quake.magnitude);
  const lines = [];

  if (quake.tsunami) {
    lines.push(`🌊 *PERINGATAN TSUNAMI — GEMPA M${size}*`);
  } else if (quake.magnitude >= GEMPA_DEFAULTS.criticalMagnitude) {
    lines.push(`🚨 *GEMPA KUAT M${size}*`);
  } else {
    lines.push(`⚠️ *GEMPA M${size}*`);
  }

  if (quake.region) lines.push(`📍 ${quake.region}`);
  const waktu = [quake.local?.tanggal, quake.local?.jam].filter(Boolean).join(', ');
  if (waktu) lines.push(`🕐 ${waktu}`);

  if (quake.tsunami) {
    lines.push('', `🌊 *${quake.tsunamiNote || 'Berpotensi tsunami'}*`);
    lines.push('Jauhi pantai dan tepi sungai, segera menjauh ke tempat lebih tinggi.');
  } else if (quake.tsunamiNote) {
    lines.push(`${noteEmoji(quake.tsunamiNote)} ${quake.tsunamiNote}`);
  }

  if (Number.isFinite(quake.depthKm)) lines.push(`📏 Kedalaman ${quake.depthKm} km`);
  if (Number.isFinite(distance) && sub?.place?.name) {
    lines.push(`🧭 ≈ ${Math.round(distance)} km dari ${sub.place.name}`);
  }
  if (quake.felt) lines.push(`💥 Dirasakan: ${quake.felt}`);

  lines.push('', 'Detail resmi: `.gempa`');
  return lines.join('\n');
}

/** Teks daftar untuk perintah info (bukan DM peringatan). */
export function buildQuakeText(quake) {
  if (!quake) return 'Belum ada data gempa.';
  const lines = [
    `${quake.tsunami ? '🌊' : '🌏'} *GEMPA M${oneDecimal(quake.magnitude)}*`,
    quake.region ? `📍 ${quake.region}` : '',
    `🕐 ${[quake.local?.tanggal, quake.local?.jam].filter(Boolean).join(', ')}`,
  ].filter(Boolean);

  if (Number.isFinite(quake.depthKm)) lines.push(`📏 Kedalaman ${quake.depthKm} km`);
  if (quake.tsunamiNote) lines.push(`${noteEmoji(quake.tsunamiNote)} ${quake.tsunamiNote}`);
  if (quake.felt) lines.push(`💥 Dirasakan: ${quake.felt}`);
  if (Number.isFinite(quake.lat) && Number.isFinite(quake.lon)) {
    lines.push(`🧭 ${quake.lat.toFixed(2)}, ${quake.lon.toFixed(2)}`);
  }
  if (quake.shakemap) {
    lines.push(`🗺️ https://data.bmkg.go.id/DataMKG/TEWS/${quake.shakemap}`);
  }
  return lines.join('\n');
}

/** Ringkasan pengaturan langganan untuk `.gempasub`. */
export function describeSubscription(sub) {
  if (!sub) return 'Kamu belum berlangganan peringatan gempa.';

  const lokasi = sub.place
    ? sub.radiusKm > 0
      ? `📍 Radius ${sub.radiusKm} km dari ${sub.place.name}`
      : `📍 ${sub.place.name} (tanpa batas radius)`
    : '📍 Seluruh Indonesia';

  return [
    lokasi,
    `📊 Magnitudo minimum M${oneDecimal(sub.minMagnitude)}`,
    sub.enabled === false ? '🔕 Peringatan: dijeda' : '🔔 Peringatan: aktif',
  ].join('\n');
}

export default {
  GEMPA_DEFAULTS,
  parseQuake,
  parseFeed,
  feedItems,
  mergeQuakes,
  isTsunamiPotential,
  distanceKm,
  validMagnitude,
  validRadius,
  subscribe,
  unsubscribe,
  getSubscription,
  listActiveSubscriptions,
  updateSubscription,
  matchQuake,
  markDelivered,
  buildAlertText,
  buildQuakeText,
  describeSubscription,
};
