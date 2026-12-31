/**
 * Deteksi perubahan cuaca yang layak dikirim sebagai peringatan.
 *
 * MURNI: tidak menyentuh jaringan maupun jam sistem — semua masukan lewat
 * argumen (`now`, `forecast`), jadi bisa diuji tanpa menunggu cuaca berubah.
 * Pengiriman DM ada di `lib/cuaca-runner.js` (`runCuacaAlertSweep`).
 *
 * Prinsipnya: peringatan hanya untuk perubahan yang **mengubah rencana orang**
 * — hujan/badai yang akan datang, atau suhu yang turun drastis. Cuaca yang
 * sudah hujan sejak tadi bukan "perubahan", jadi tidak diperingatkan lagi.
 * Tiap peringatan punya kunci + jeda supaya satu hujan tidak dikirim berkali-kali.
 */

import { localParts } from './cuaca-langganan.js';

export const ALERT_DEFAULTS = {
  /** peluang hujan (%) yang dianggap layak diperingatkan */
  rainChance: 70,
  /** seberapa jauh ke depan diperiksa (jam) */
  windowHours: 6,
  /** penurunan suhu (°C) yang dianggap penting */
  tempDropC: 6,
  /** jeda minimum antar peringatan untuk satu pelanggan */
  cooldownMs: 3 * 60 * 60 * 1000,
  /** jam tenang: peringatan ringan tidak dikirim malam hari */
  quietStart: 22,
  quietEnd: 5,
  /** batas peringatan per pelanggan per hari */
  maxPerDay: 4,
};

const STORM = new Set([95, 96, 99]);
const HEAVY = new Set([65, 66, 67, 82]);
const RAIN = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

const isSevere = (severity) => severity === 'tinggi';

/** Apakah kode WMO ini sedang hujan/bersalju? */
export function isRaining(code) {
  return RAIN.has(Number(code));
}

/** Stempel jam lokal `YYYY-MM-DDTHH:00` — format `hourly.time` Open-Meteo. */
function localStamp(date, timezone) {
  const { date: day, minutes } = localParts(new Date(date), timezone);
  return `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:00`;
}

/** Indeks jam pertama yang >= stempel sekarang. */
function startIndex(hourly, stamp) {
  const times = hourly?.time || [];
  for (let index = 0; index < times.length; index += 1) {
    if (String(times[index]) >= stamp) return index;
  }
  return -1;
}

function buildText(sub, alert, { maxChance, currentChance, currentTemp }) {
  const lines = [`${alert.emoji} *PERINGATAN CUACA — ${sub?.place?.name || 'Kota'}*`, alert.detail];
  const now = [
    Number.isFinite(currentTemp) ? `${Math.round(currentTemp)}°C` : '',
    Number.isFinite(currentChance) ? `peluang hujan ${Math.round(currentChance)}%` : '',
  ].filter(Boolean);
  if (now.length) lines.push('', `Sekarang ${now.join(' • ')}.`);
  // Puncak peluang di jendela berbeda dari peluang saat ini — jangan dicampur,
  // supaya angka "sekarang" tidak terlihat lebih buruk dari kenyataannya.
  if (Number.isFinite(maxChance) && Number.isFinite(currentChance) && maxChance >= currentChance + 10) {
    lines.push(`Puncak beberapa jam ke depan: ${Math.round(maxChance)}%.`);
  }
  lines.push('', 'Detail: `.cuaca`');
  return lines.join('\n');
}

/**
 * Apakah ada perubahan yang perlu diberitahukan sekarang?
 *
 * @param {object} sub record langganan (`place`, `time`, `alert`, `alertDay`)
 * @param {object} forecast hasil `fetchForecast` (butuh `hourly`)
 * @returns {null | {key: string, kind: string, severity: 'tinggi'|'sedang', date: string, text: string}}
 */
export function evaluateAlert(sub, forecast, { now = Date.now(), options = {} } = {}) {
  if (sub?.alerts === false) return null;
  const opt = { ...ALERT_DEFAULTS, ...(options || {}) };

  const hourly = forecast?.hourly;
  if (!hourly?.time?.length) return null;

  const timezone = sub?.place?.timezone || forecast?.timezone || 'UTC';
  const { date, minutes } = localParts(new Date(now), timezone);
  const hour = Math.floor(minutes / 60);

  const index = startIndex(hourly, `${date}T${String(hour).padStart(2, '0')}:00`);
  if (index < 0) return null;

  const span = Math.max(1, Number(opt.windowHours) || 6);
  const slice = (list) => (Array.isArray(list) ? list.slice(index, index + span).map(Number) : []);

  const codes = slice(hourly.weather_code);
  const chances = slice(hourly.precipitation_probability).filter(Number.isFinite);
  const temps = slice(hourly.temperature_2m).filter(Number.isFinite);

  const currentCode = Number(forecast?.current?.weather_code);
  const currentTemp = Number(forecast?.current?.temperature_2m);
  const maxChance = chances.length ? Math.max(...chances) : 0;
  const currentChance = chances.length ? chances[0] : NaN;
  const minTemp = temps.length ? Math.min(...temps) : NaN;
  const wetNow = isRaining(currentCode);

  /** Jam ke berapa hujan mulai terlihat (0 = sekarang). */
  const firstWet = codes.findIndex((code, offset) => STORM.has(code) || HEAVY.has(code) || RAIN.has(code) || (chances[offset] ?? 0) >= opt.rainChance);

  let alert = null;

  if (codes.some((code) => STORM.has(code))) {
    alert = {
      kind: 'badai',
      severity: 'tinggi',
      emoji: '⛈️',
      detail: 'Badai petir diperkirakan dalam beberapa jam ke depan. Siapkan tempat berteduh.',
    };
  } else if (codes.some((code) => HEAVY.has(code))) {
    alert = {
      kind: 'hujan-lebat',
      severity: 'tinggi',
      emoji: '🌧️',
      detail: 'Hujan lebat diperkirakan dalam beberapa jam ke depan.',
    };
  } else if (!wetNow && maxChance >= opt.rainChance) {
    const when = firstWet > 0 ? `sekitar ${firstWet} jam lagi` : 'dalam waktu dekat';
    alert = {
      kind: 'hujan',
      severity: 'sedang',
      emoji: '🌦️',
      detail: `Hujan diperkirakan ${when} (peluang ${Math.round(maxChance)}%).`,
    };
  } else if (Number.isFinite(currentTemp) && Number.isFinite(minTemp) && currentTemp - minTemp >= opt.tempDropC) {
    alert = {
      kind: 'suhu-turun',
      severity: 'sedang',
      emoji: '🥶',
      detail: `Suhu turun sampai ${Math.round(minTemp)}°C dalam beberapa jam ke depan.`,
    };
  }

  if (!alert) return null;

  // Malam hari: hanya peringatan berat yang boleh membangunkan.
  const quiet = hour >= opt.quietStart || hour < opt.quietEnd;
  if (quiet && !isSevere(alert.severity)) return null;

  const today = sub?.alertDay?.date === date ? sub.alertDay : { date, count: 0 };
  if ((Number(today.count) || 0) >= opt.maxPerDay) return null;

  // Kunci per jenis per 6 jam: hujan pagi dan hujan sore tetap dua peringatan,
  // tapi satu kejadian yang sama tidak diulang tiap sweep.
  const key = `${alert.kind}:${date}:${Math.floor(hour / 6)}`;
  if (sub?.alert?.key === key) return null;

  const cooldown = Math.max(0, Number(opt.cooldownMs) || 0);
  if (!isSevere(alert.severity) && cooldown > 0 && sub?.alert?.at && now - sub.alert.at < cooldown) return null;

  return {
    key,
    date,
    kind: alert.kind,
    severity: alert.severity,
    text: buildText(sub, alert, { maxChance, currentChance, currentTemp }),
  };
}

/** Tandai peringatan terkirim (dipakai runner setelah DM benar-benar terkirim). */
export function markAlertSent(db, sub, { key, date, now = Date.now() } = {}) {
  if (!sub || !key) return false;
  sub.alert = { key, at: now };
  const count = sub.alertDay?.date === date ? Number(sub.alertDay.count) || 0 : 0;
  sub.alertDay = { date, count: count + 1 };
  db.touch?.();
  return true;
}

/** Nyalakan/matikan peringatan untuk satu pelanggan. */
export function setAlerts(db, sub, enabled) {
  if (!sub) return null;
  sub.alerts = Boolean(enabled);
  db.touch?.();
  return sub;
}

/** Status ringkas untuk `.cuacasub`. */
export function describeAlertState(sub) {
  if (!sub) return '';
  return sub.alerts === false ? '🔕 Peringatan perubahan: mati' : '🔔 Peringatan perubahan: aktif';
}

export default { ALERT_DEFAULTS, evaluateAlert, markAlertSent, setAlerts, describeAlertState, isRaining };
