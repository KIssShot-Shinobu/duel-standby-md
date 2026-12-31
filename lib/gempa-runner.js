/**
 * Orkestrasi sweep peringatan gempa.
 *
 * Alurnya pendek karena gempa bukan jadwal:
 *
 *   1. ambil dua feed BMKG (M5+ dan "dirasakan"), gabungkan tanpa duplikat,
 *   2. untuk tiap peristiwa, tanya `matchQuake` siapa yang perlu dikirimi,
 *   3. kirim DM,
 *   4. `markDelivered` HANYA setelah terkirim.
 *
 * Langkah 4 disimpan per pelanggan (bukan global), jadi satu nomor yang gagal
 * tidak memaksa orang lain menerima pesan yang sama dua kali.
 *
 * Yang sengaja TIDAK dilakukan: mengulang kiriman lama. `maxAgeMinutes` di
 * `lib/gempa.js` membuang peristiwa basi, karena "gempa 5 jam lalu" bukan
 * peringatan lagi — itu berita.
 */
import { buildAlertText, listActiveSubscriptions, markDelivered, matchQuake, mergeQuakes } from './gempa.js';
import { fetchFelt, fetchRecent } from './gempa-source.js';
import { resolveSendTo } from './functions.js';

/**
 * Log "sekali" yang kedaluwarsa: kegagalan feed yang berulang dicatat paling
 * banyak sekali per 30 menit, bukan sekali seumur proses. Batas waktu ini
 * penting untuk operasional — gangguan yang berlarut-larut tetap kelihatan di
 * log, sementara tick per menit tidak membanjirinya.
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

function socketReady(socket) {
  const ws = socket?.ws;
  if (!ws || typeof ws.isOpen !== 'boolean') return true;
  return ws.isOpen;
}

/**
 * Kedua feed diambil bersamaan. Satu feed gagal tidak membatalkan yang lain:
 * gempa M5+ tetap penting walau daftar "dirasakan" sedang bermasalah.
 */
async function ambilFeed(config, { logger, sources, now }) {
  const [recent, felt] = await Promise.allSettled([
    sources.recent(config),
    sources.felt(config),
  ]);

  if (recent.status === 'rejected') {
    reportOnce(logger, 'feed:terkini', `[gempa] feed "terkini" gagal: ${recent.reason?.message}`, now);
  }
  if (felt.status === 'rejected') {
    reportOnce(logger, 'feed:dirasakan', `[gempa] feed "dirasakan" gagal: ${felt.reason?.message}`, now);
  }

  if (recent.status === 'rejected' && felt.status === 'rejected') return null;

  return mergeQuakes(
    recent.status === 'fulfilled' ? recent.value : [],
    felt.status === 'fulfilled' ? felt.value : [],
  );
}

/**
 * @returns {Promise<{sends: object[], skipped: {jid: string, reason: string}[]}>}
 */
export async function runGempaSweep(
  db,
  config,
  socket,
  { now = Date.now(), logger, sources = { recent: fetchRecent, felt: fetchFelt } } = {},
) {
  const subs = listActiveSubscriptions(db);
  if (!subs.length) return { sends: [], skipped: [] };

  if (!socketReady(socket)) {
    reportOnce(logger, 'offline', '[gempa] sambungan WhatsApp tertutup — peringatan ditunda sampai tersambung lagi', now);
    return { sends: [], skipped: [] };
  }

  const quakes = await ambilFeed(config, { logger, sources, now });
  if (!quakes) return { sends: [], skipped: [{ jid: '-', reason: 'no-feed' }] };

  const options = config?.gempa || {};
  const sends = [];
  const skipped = [];

  // Terlama dulu, supaya urutan DM sama dengan urutan kejadian.
  for (const quake of [...quakes].reverse()) {
    for (const sub of subs) {
      const verdict = matchQuake(sub, quake, { now, options });
      if (!verdict.ok) {
        // Hanya alasan yang benar-benar informatif dicatat; `too-old` dan
        // `too-small` akan muncul untuk hampir semua gempa di feed.
        if (verdict.reason === 'quiet' || verdict.reason === 'quota') {
          skipped.push({ jid: sub.jid, reason: verdict.reason });
        }
        continue;
      }

      try {
        await socket.sendMessage(resolveSendTo(db, sub) || sub.jid, {
          text: buildAlertText(sub, quake, { distance: verdict.distance }),
        });
        markDelivered(db, sub, quake, { now });
        sends.push({ jid: sub.jid, key: quake.key, magnitude: quake.magnitude, reason: verdict.reason });
      } catch (err) {
        // Tidak ditandai: peristiwa ini masih boleh dicoba siklus berikutnya
        // selama belum melewati `maxAgeMinutes`.
        logger?.warn?.(`[gempa] DM ke ${sub.jid} gagal: ${err?.message}`);
        skipped.push({ jid: sub.jid, reason: 'send-failed' });
      }
    }
  }

  return { sends, skipped };
}

export default { runGempaSweep };
