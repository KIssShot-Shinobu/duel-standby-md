/**
 * Orkestrasi sweep langganan cuaca harian.
 *
 * Urutannya sama dengan sweep sholat dan disengaja:
 *
 *   1. `planDailySweep` (murni) menentukan siapa yang jatuh tempo,
 *   2. prakiraan diambil per pelanggan (cache 5 menit di lib/cuaca.js),
 *   3. DM dikirim,
 *   4. `markSent` dipanggil HANYA setelah kiriman benar-benar berhasil.
 *
 * Langkah 4 yang membuat DM gagal dicoba lagi, bukan hilang diam-diam.
 * Dipisah dari `main.js` supaya seluruh alurnya bisa diuji tanpa socket.
 *
 * Dua sweep memakai modul ini:
 *   `runCuacaSweep`      — ringkasan harian pada jam pilihan user
 *   `runCuacaAlertSweep` — peringatan perubahan cuaca (hujan/badai/suhu turun)
 */
import * as Cuaca from './cuaca-langganan.js';
import { evaluateAlert, markAlertSent } from './cuaca-alert.js';
import { fetchForecast } from './cuaca.js';

/**
 * Kegagalan berulang (API mati) dilaporkan sekali per kunci supaya log tidak
 * dibanjiri tiap menit. Kegagalan kirim TIDAK memakai ini — kegagalan itu
 * dibatasi `maxAttempts`, jadi tetap layak dicetak setiap kali.
 */
const reported = new Set();

function reportOnce(logger, key, message) {
  if (reported.has(key)) return;
  reported.add(key);
  logger?.warn?.(message);
}

/**
 * Socket jelas siap kirim? Saat websocket tertutup, `sendMessage` melempar
 * "Connection Closed" tanpa sempat mengirim apa pun. Socket tiruan atau bentuk
 * lain tanpa `ws` dianggap siap (jangan menebak).
 */
function socketReady(socket) {
  const ws = socket?.ws;
  if (!ws || typeof ws.isOpen !== 'boolean') return true;
  return ws.isOpen;
}

/** Alasan yang layak dicatat; `not-yet`/`already-sent` adalah keadaan normal. */
const ABNORMAL = new Set(['missed', 'attempts-exhausted', 'invalid-time']);

/**
 * @param {object} socket koneksi WhatsApp (cukup punya `sendMessage`)
 * @returns {Promise<{sends: object[], skipped: {jid: string, reason: string}[]}>}
 */
export async function runCuacaSweep(db, config, socket, { now = Date.now(), logger, fetch = fetchForecast } = {}) {
  const plan = Cuaca.planDailySweep(db, config, { now });

  for (const item of plan.skipped) {
    if (ABNORMAL.has(item.reason)) reportOnce(logger, `skip:${item.jid}:${item.reason}`, `[cuaca] ${item.jid} dilewati: ${item.reason}`);
  }

  if (!plan.sends.length) return plan;

  // Sambungan tertutup: jangan buang jatah percobaan hanya karena bot sempat
  // terputus. Percobaan tidak dihitung di sini.
  if (!socketReady(socket)) {
    reportOnce(logger, 'offline', '[cuaca] sambungan WhatsApp tertutup — DM cuaca ditunda sampai tersambung lagi');
    return plan;
  }

  for (const send of plan.sends) {
    let forecast;
    try {
      forecast = await fetch(send.place);
    } catch (err) {
      // Kota ini dilewati siklus ini; pelanggan lain tetap diproses.
      const attempt = Cuaca.markAttempt(db, send, { now });
      logger?.warn?.(`[cuaca] prakiraan ${send.place?.name || send.jid} gagal (percobaan ke-${attempt}): ${err?.message}`);
      continue;
    }

    try {
      // Dikirim ke `send.to` (chat yang WhatsApp pakai, biasanya `…@lid`),
      // bukan `send.jid` (identitas) — kiriman ke nomor tidak terantar di era LID.
      await socket.sendMessage(send.to || send.jid, { text: Cuaca.buildDailyText(send, forecast) });
      Cuaca.markSent(db, send);
    } catch (err) {
      const attempt = Cuaca.markAttempt(db, send, { now });
      logger?.warn?.(`[cuaca] DM ke ${send.jid} gagal (percobaan ke-${attempt}): ${err?.message}`);
    }
  }

  return plan;
}

/**
 * Sweep peringatan perubahan cuaca — di luar ringkasan harian.
 *
 * Berbeda dari `runCuacaSweep` dalam dua hal penting:
 *
 *   1. **Tidak ada jatah percobaan.** Peringatan bukan kewajiban harian; kalau
 *      pengiriman gagal, tidak ada gunanya mengulang peringatan hujan yang
 *      sudah lewat. `markAlertSent` tetap hanya dipanggil setelah sukses,
 *      tapi kegagalan cukup dicatat di log.
 *   2. **Jeda & kuota harian** ditangani `lib/cuaca-alert.js`, bukan di sini —
 *      modul itu murni, jadi aturan "jangan spam" bisa diuji tanpa socket.
 *
 * Prakiraan diambil sekali per kota per siklus, bukan sekali per pelanggan:
 * sekota berarti data yang sama.
 */
export async function runCuacaAlertSweep(db, config, socket, { now = Date.now(), logger, fetch = fetchForecast } = {}) {
  const subs = Cuaca.listActiveSubscriptions(db).filter((sub) => sub?.alerts !== false);
  if (!subs.length) return { sends: [], skipped: [] };

  if (!socketReady(socket)) {
    reportOnce(logger, 'alert-offline', '[cuaca] sambungan WhatsApp tertutup — peringatan perubahan ditunda sampai tersambung lagi');
    return { sends: [], skipped: [] };
  }

  const options = config?.cuaca?.alert || {};
  const sends = [];
  const skipped = [];
  const forecasts = new Map();

  for (const sub of subs) {
    // Kunci cache per kota, supaya `generatedFor` bisa dipakai bersama sweep
    // harian di siklus yang sama (keduanya memanggil API yang sama).
    const placeKey = `${sub.place?.latitude?.toFixed?.(2) ?? sub.place?.latitude},${sub.place?.longitude?.toFixed?.(2) ?? sub.place?.longitude}`;

    let forecast = forecasts.get(placeKey);
    if (!forecast) {
      try {
        forecast = await fetch(sub.place);
        forecasts.set(placeKey, forecast);
      } catch (err) {
        reportOnce(logger, `alert-fetch:${placeKey}`, `[cuaca] prakiraan ${sub.place?.name || placeKey} gagal diambil untuk peringatan: ${err?.message}`);
        skipped.push({ jid: sub.jid, reason: 'no-forecast' });
        continue;
      }
    }

    const alert = evaluateAlert(sub, forecast, { now, options });
    if (!alert) continue;

    try {
      await socket.sendMessage(Cuaca.sendTargetFor(db, sub) || sub.jid, { text: alert.text });
      // Ditandai hanya setelah terkirim: kalau gagal, siklus berikutnya (setelah
      // jeda alami dari tick) masih boleh mencoba.
      markAlertSent(db, sub, { key: alert.key, date: alert.date, now });
      sends.push({ jid: sub.jid, kind: alert.kind, severity: alert.severity });
    } catch (err) {
      logger?.warn?.(`[cuaca] peringatan ke ${sub.jid} gagal: ${err?.message}`);
      skipped.push({ jid: sub.jid, reason: 'send-failed' });
    }
  }

  return { sends, skipped };
}

export default { runCuacaSweep, runCuacaAlertSweep };
