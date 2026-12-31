/**
 * Orkestrasi sweep kurs harian.
 *
 * Urutannya sama dengan sweep cuaca dan disengaja:
 *
 *   1. `planDailySweep` (murni) menentukan siapa yang jatuh tempo,
 *   2. kurs diambil sekali untuk semua pelanggan (dikelompokkan per daftar
 *      mata uang, karena satu request bisa melayani banyak orang),
 *   3. DM dikirim,
 *   4. `markSent` HANYA setelah kiriman benar-benar berhasil.
 *
 * Langkah 4 yang membuat DM gagal dicoba lagi, bukan hilang diam-diam.
 * Dipisah dari `main.js` supaya seluruh alurnya bisa diuji tanpa socket.
 */
import * as Kurs from './kurs.js';
import { fetchRates } from './kurs-source.js';

/**
 * Kegagalan berulang dilaporkan paling banyak sekali per 30 menit, supaya log
 * tidak dibanjiri tiap menit saat sumber mati. Kegagalan kirim TIDAK memakai
 * ini — kegagalan itu dibatasi `maxAttempts`, jadi tetap layak dicetak.
 */
const REPORT_TTL_MS = 30 * 60 * 1000;
const reported = new Map();

function reportOnce(logger, key, message, now = Date.now()) {
  const last = reported.get(key) ?? 0;
  if (now - last < REPORT_TTL_MS) return;
  reported.set(key, now);
  logger?.warn?.(message);
}

/** Kosongkan riwayat log (dipakai test supaya tidak bergantung urutan). */
export function resetReports() {
  reported.clear();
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
 * @returns {Promise<{sends: object[], skipped: {jid: string, reason: string}[]}>}
 */
export async function runKursSweep(
  db,
  config,
  socket,
  { now = Date.now(), logger, fetch = fetchRates } = {},
) {
  const plan = Kurs.planDailySweep(db, config, { now });

  for (const item of plan.skipped) {
    if (ABNORMAL.has(item.reason)) reportOnce(logger, `skip:${item.jid}:${item.reason}`, `[kurs] ${item.jid} dilewati: ${item.reason}`, now);
  }

  if (!plan.sends.length) return plan;

  if (!socketReady(socket)) {
    reportOnce(logger, 'offline', '[kurs] sambungan WhatsApp tertutup — DM kurs ditunda sampai tersambung lagi', now);
    return plan;
  }

  // Satu request melayani semua pelanggan dengan daftar mata uang yang sama.
  const byList = new Map();
  for (const send of plan.sends) {
    const key = (send.currencies || []).join(',');
    if (!byList.has(key)) byList.set(key, []);
    byList.get(key).push(send);
  }

  const localDate = Kurs.localDate(now);
  const sends = [];

  for (const [key, group] of byList) {
    const currencies = group[0].currencies || Kurs.DEFAULT_CURRENCIES;

    let data;
    try {
      data = await fetch(Kurs.BASE_CURRENCY, currencies);
    } catch (err) {
      // Kelompok ini dilewati siklus ini; kelompok lain tetap diproses.
      for (const send of group) {
        const attempt = Kurs.markAttempt(db, send, { now });
        reportOnce(logger, `fetch:${key}`, `[kurs] kurs gagal diambil: ${err?.message}`, now);
        logger?.warn?.(`[kurs] ${send.jid} ditunda (percobaan ke-${attempt})`);
      }
      continue;
    }

    // Sumber membuang kode yang tidak didukung tanpa error — jangan kirim
    // tabel bolong tanpa penjelasan, cukup laporkan sekali.
    if (data.missing?.length) {
      reportOnce(logger, `missing:${data.missing.join(',')}`, `[kurs] mata uang tidak didukung sumber: ${data.missing.join(', ')}`, now);
    }

    for (const send of group) {
      const usable = (send.currencies || []).filter((code) => code in (data.rates || {}));
      if (!usable.length) {
        reportOnce(logger, `empty:${key}`, `[kurs] tidak ada kurs yang bisa dikirim untuk ${key}`, now);
        continue;
      }

      try {
        await socket.sendMessage(send.to || send.jid, {
          text: Kurs.buildRatesText({
            date: data.date,
            rates: data.rates,
            currencies: usable,
            localDate,
          }),
        });
        Kurs.markSent(db, send);
        sends.push({ jid: send.jid, date: send.date, currencies: usable });
      } catch (err) {
        const attempt = Kurs.markAttempt(db, send, { now });
        logger?.warn?.(`[kurs] DM ke ${send.jid} gagal (percobaan ke-${attempt}): ${err?.message}`);
      }
    }
  }

  return { sends, skipped: plan.skipped };
}

export default { runKursSweep };
