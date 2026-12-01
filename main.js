/**
 * Entry point bot (dijalankan oleh index.js, atau langsung: node main.js).
 *
 * Tugasnya: siapkan database, muat plugin, sambungkan ke WhatsApp,
 * dan teruskan event ke handler.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import config from './config.js';
import logger from './lib/logger.js';
import print from './lib/print.js';
import { initDatabase } from './lib/database.js';
import { PluginManager } from './lib/plugins.js';
import { createApi } from './lib/api.js';
import { createConnection } from './lib/connection.js';
import * as Rent from './lib/rent.js';
import { runSholatSweep } from './lib/sholat-runner.js';
import { runCuacaAlertSweep, runCuacaSweep } from './lib/cuaca-runner.js';
import { runGempaSweep } from './lib/gempa-runner.js';
import { runKursSweep } from './lib/kurs-runner.js';
import { backupProblem, sendDatabaseBackup } from './lib/backup.js';
import { startHealthServer, writeStatus } from './lib/health.js';
import { getOwnerMemory } from './lib/owner-ai.js';
import { hasFfmpeg, hasYtDlp } from './lib/media.js';
import { backupSessionDir } from './lib/session.js';
import { applyStoredSettings } from './lib/functions.js';
import { dispatchCall, dispatchGroupParticipants, dispatchGroupsUpdate, handleMessage } from './handler.js';

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) {
  console.error(`❌ Node.js ${process.versions.node} tidak didukung. Pakai Node.js 20.11+ (disarankan 22).`);
  process.exit(1);
}

/** Path relatif dengan pemisah '/' supaya log tetap rapi di Windows. */
const relPath = (target) => (path.relative(config.root, target) || target).split(path.sep).join('/');

process.env.TZ = process.env.TZ || config.bot.timezone;

const runtime = {
  connected: false,
  connecting: false,
  botNumber: null,
  botName: null,
  startedAt: Date.now(),
  lastMessageAt: null,
  pairingCode: null,
  healthUrl: null,
  errors: 0,
};

const dirs = [config.session.dir, config.media.tmpDir, path.dirname(config.database.file)];
for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });

print.banner(
  `🜲 ${config.bot.name}`,
  `v${config.version}`,
  `WhatsApp multi-device • Node ${process.versions.node} • zona waktu ${config.bot.timezone}`,
);

// ── Database ────────────────────────────────────────────────────────────
const db = await initDatabase(config, logger);
applyStoredSettings(config, db.data);
print.rows(
  [
    ['Mode', `${config.bot.mode} • prefix "${config.bot.prefix.join('')}"`],
    ['Database', `${relPath(config.database.file)} • ${db.stats().users} user • ${db.stats().chats} chat`],
  ],
  { tag: 'success' },
);

// Jaring pengaman: apa pun cara bot berhenti (SIGTERM, exit, panel), perubahan
// database ikut ditulis. Pengaturan owner (menu & limit) tersimpan di sini.
process.on('exit', () => {
  try {
    db.flushSync();
  } catch {
    /* jangan menghalangi proses keluar */
  }
});

// ── Plugin ──────────────────────────────────────────────────────────────
const pluginsDir = path.resolve(config.root, 'plugins');
const plugins = new PluginManager(pluginsDir, { logger });
await plugins.loadAll();
const summary = plugins.summary();
print.kv(
  'Plugin',
  `${summary.total} file • ${summary.commands} command • ${summary.hooks} hook${summary.errors ? ` • ${summary.errors} error` : ''}`,
  { tag: 'success' },
);

if (config.flags.reload) {
  plugins.watch((event) => {
    if (event.type === 'error') print.error(`Hot reload ${path.basename(event.file)}: ${event.message}`);
    else print.info(`Hot reload ${event.type}: ${path.basename(event.file)}`);
  });
}

// ── Global compatibility (plugin lama RTXZY/wabot-aq memakai global.*) ──
const legacyGlobals = {
  owner: config.bot.owners,
  mods: config.bot.mods,
  prems: config.bot.premiumJids.map((jid) => jid.split('@')[0]),
  nameowner: config.bot.ownerName,
  numberowner: config.bot.owners[0] || '',
  wm: config.bot.name,
  packname: config.bot.packname,
  author: config.bot.author,
  prefix: config.bot.prefix.join(''),
  wait: config.messages.wait,
  eror: config.messages.error,
  stiker_wait: config.messages.stickerWait,
  db,
  config,
  plugins,
  runtime,
};
for (const [key, value] of Object.entries(legacyGlobals)) globalThis[key] = value;

const api = createApi(config);

// ── Status & health ─────────────────────────────────────────────────────
function statusPayload(extra = {}) {
  return {
    bot: config.bot.name,
    version: config.version,
    mode: config.bot.mode,
    connected: runtime.connected,
    botNumber: runtime.botNumber,
    pairingCode: runtime.pairingCode,
    uptime: Math.round((Date.now() - runtime.startedAt) / 1000),
    plugins: plugins.summary(),
    database: db.stats(),
    restartCount: runtime.restarts || 0,
    lastMessageAt: runtime.lastMessageAt,
    ...extra,
  };
}

function publishStatus(extra = {}) {
  writeStatus(config.health.statusFile, statusPayload(extra));
}

publishStatus();

// ── Autoclear tmp ───────────────────────────────────────────────────────
function clearTmp(maxAgeMs = 10 * 60 * 1000) {
  if (!config.flags.autocleartmp) return;
  try {
    const now = Date.now();
    for (const file of fs.readdirSync(config.media.tmpDir)) {
      const target = path.join(config.media.tmpDir, file);
      const stat = fs.statSync(target);
      if (now - stat.mtimeMs > maxAgeMs) fs.unlinkSync(target);
    }
  } catch {
    /* ignore */
  }
}

clearTmp();
setInterval(clearTmp, 10 * 60 * 1000).unref?.();
setInterval(() => publishStatus(), 15000).unref?.();

// ── Sweep sewa berkala: tandai expired + kirim reminder ke penyewa ──────
// (tidak ada aksi keluar grup — expired = fitur dikunci lewat gating handler)
if (config.rent?.enabled !== false) {
  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket) return;
    const plan = Rent.sweepRentals(db, config);
    for (const jid of plan.expired) logger.info(`[rent] sewa expired: ${jid}`);
    for (const item of plan.remind) {
      try {
        await socket.sendMessage(item.renterJid, {
          text: `⏳ Sewa grup tersisa ${item.remaining} hari. Perpanjang: ${config.bot.prefix[0]}renew ${item.jid}`,
        });
      } catch {
        /* DM bisa gagal — tidak apa-apa */
      }
    }
  }, config.rent.sweepIntervalMs).unref?.();
}

// ── Sweep jadwal sholat: kirim DM saat waktu sholat tiba ────────────────
// Orkestrasinya ada di lib/sholat-runner.js (bisa diuji tanpa socket). Jadwal
// tiap kota di-cache per hari oleh lib/sholat-source.js, jadi satu kota hanya
// memanggil API sekali sehari walau sweep berjalan tiap menit.
if (config.sholat?.enabled !== false) {
  let sholatSweepRunning = false;

  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket || sholatSweepRunning) return;

    sholatSweepRunning = true;
    try {
      await runSholatSweep(db, config, socket, { logger });
    } catch (err) {
      logger.error(`[sholat] sweep: ${err.message}`);
    } finally {
      sholatSweepRunning = false;
    }
  }, config.sholat.sweepIntervalMs).unref?.();
}

// ── Sweep langganan cuaca harian: kirim DM pada jam pilihan user ────────
// Orkestrasinya di lib/cuaca-runner.js. Prakiraan di-cache 5 menit oleh
// lib/cuaca.js, jadi sweep per menit tidak menembak API terus-menerus.
if (config.cuaca?.enabled !== false) {
  let cuacaSweepRunning = false;

  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket || cuacaSweepRunning) return;

    cuacaSweepRunning = true;
    try {
      await runCuacaSweep(db, config, socket, { logger });
    } catch (err) {
      logger.error(`[cuaca] sweep: ${err.message}`);
    } finally {
      cuacaSweepRunning = false;
    }
  }, config.cuaca?.sweepIntervalMs ?? 60000).unref?.();

  // Peringatan perubahan cuaca (hujan/badai/suhu turun) — tick terpisah dan
  // lebih jarang: peringatan tidak butuh presisi semenit, dan tiap tick
  // memanggil API per kota (di-cache 5 menit di lib/cuaca.js).
  let cuacaAlertRunning = false;

  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket || cuacaAlertRunning) return;

    cuacaAlertRunning = true;
    try {
      await runCuacaAlertSweep(db, config, socket, { logger });
    } catch (err) {
      logger.error(`[cuaca] sweep peringatan: ${err.message}`);
    } finally {
      cuacaAlertRunning = false;
    }
  }, config.cuaca?.alertIntervalMs ?? 10 * 60 * 1000).unref?.();
}

// ── Sweep peringatan gempa: cocokkan feed BMKG dengan pelanggan ──────────
// Tiap 3 menit: gempa tidak bisa diprakirakan, jadi yang dikejar adalah
// keterlambatan sekecil mungkin. Sumbernya di-cache 60 detik oleh
// lib/gempa-source.js, sehingga dua feed tidak diambil berkali-kali dalam
// satu menit walau tick-nya rapat.
if (config.gempa?.enabled !== false) {
  let gempaSweepRunning = false;

  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket || gempaSweepRunning) return;

    gempaSweepRunning = true;
    try {
      await runGempaSweep(db, config, socket, { logger });
    } catch (err) {
      logger.error(`[gempa] sweep: ${err.message}`);
    } finally {
      gempaSweepRunning = false;
    }
  }, config.gempa?.sweepIntervalMs ?? 3 * 60 * 1000).unref?.();
}

// ── Sweep kurs harian: kirim tabel kurs pada jam pilihan user ────────────
// Kurs ECB terbit sekali sehari dan lib/kurs-source.js menyimpannya 30 menit,
// jadi tick per menit nyaris tidak menyentuh jaringan.
if (config.kurs?.enabled !== false) {
  let kursSweepRunning = false;

  setInterval(async () => {
    const socket = globalThis.conn;
    if (!socket || kursSweepRunning) return;

    kursSweepRunning = true;
    try {
      await runKursSweep(db, config, socket, { logger });
    } catch (err) {
      logger.error(`[kurs] sweep: ${err.message}`);
    } finally {
      kursSweepRunning = false;
    }
  }, config.kurs?.sweepIntervalMs ?? 60000).unref?.();
}

// ── Backup database ke Telegram tiap beberapa jam ───────────────────────
// Isi TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID di .env; interval lewat
// BACKUP_INTERVAL_HOURS. Folder sessions/ (kredensial) tidak ikut dikirim.
if (config.backup?.enabled !== false) {
  const alasan = backupProblem(config);
  if (alasan) {
    logger.info(`[backup] dimatikan — ${alasan}`);
  } else {
    let backupRunning = false;

    setInterval(async () => {
      if (backupRunning) return;
      backupRunning = true;
      try {
        const { sent, bytes } = await sendDatabaseBackup(db, config);
        logger.info(`[backup] ${sent} file terkirim ke Telegram (${Math.round(bytes / 1024)} KB)`);
      } catch (err) {
        logger.error(`[backup] gagal: ${err.message}`);
      } finally {
        backupRunning = false;
      }
    }, Math.max(1, config.backup.intervalHours) * 3600 * 1000).unref?.();
  }
}

// ── Mode tanpa koneksi (smoke test / cek instalasi) ─────────────────────
if (config.flags.noConnect) {
  print.warn('Mode --no-connect: bot tidak menyambung ke WhatsApp.');
  print.rows([
    ['ffmpeg', hasFfmpeg() ? 'tersedia' : 'TIDAK ADA — stiker/audio nonaktif'],
    ['yt-dlp', hasYtDlp(config.ytdlp.path) ? 'tersedia' : 'TIDAK ADA — downloader YouTube nonaktif'],
    ['API luar', api.configured ? 'terkonfigurasi' : 'kosong — plugin API akan menolak dengan pesan'],
    ['Kategori', plugins.categories().map(([tag]) => tag).join(', ')],
  ]);

  if (config.flags.health && !process.send) {
    const health = await startHealthServer({
      port: config.health.port,
      host: config.health.host,
      statusFile: config.health.statusFile,
      meta: { author: config.bot.name, version: config.version },
    });
    runtime.healthUrl = health.url;
    print.kv('Health', `${health.url} • GET / dan GET /health`, { tag: 'success' });
    if (config.flags.test) {
      print.info('Mode --test: keluar setelah health check siap.');
    }
  }

  if (config.flags.test) {
    await db.save(true);
    plugins.close();
    db.close();
    process.exit(0);
  }

  // Tahan proses tetap hidup supaya bisa diperiksa manual.
  setInterval(() => {}, 1000);
} else {
  // ── Koneksi WhatsApp ──────────────────────────────────────────────────
  const connection = await createConnection({
    config,
    logger,
    showQr: config.flags.qr || !config.flags.pair,
    handlers: {
      onConnecting: () => {
        runtime.connecting = true;
      },
      onOpen: () => {
        runtime.connected = true;
        runtime.connecting = false;
        runtime.botNumber = connection.conn?.user?.id?.split(':')[0]?.split('@')[0] || null;
        runtime.botName = connection.conn?.user?.name || null;
        print.success(`Tersambung sebagai ${runtime.botNumber}`);
        publishStatus({ event: 'open' });
      },
      onClose: (_conn, { statusCode, loggedOut }) => {
        runtime.connected = false;
        print.warn(`Koneksi tertutup (kode ${statusCode ?? 'unknown'}${loggedOut ? ', sesi logout' : ''})`);
        publishStatus({ event: 'close', statusCode });
      },
      onPairingCode: (pretty, raw) => {
        runtime.pairingCode = pretty;
        print.info(`Pairing code: ${pretty} — masukkan di WhatsApp → Perangkat Tertaut → Tautkan dengan nomor telepon`);
        publishStatus({ event: 'pairing' });
        void raw;
      },
      onLoggedOut: () => {
        // Sesi mati (perangkat dihapus / logout): pindahkan folder sesi supaya
        // bot bisa pairing ulang tanpa menimpa berkas lama.
        const backup = backupSessionDir(config.session.dir);
        runtime.connected = false;
        runtime.botNumber = null;
        print.error(`Sesi WhatsApp logout.${backup ? ` Sesi lama dipindahkan ke ${path.basename(backup)}.` : ''}`);
        publishStatus({ event: 'logged-out', backup: backup ? path.basename(backup) : null });

        if (process.send) {
          print.info('Supervisor akan menjalankan ulang bot — pairing/QR baru akan muncul.');
          setTimeout(() => process.exit(0), 1500);
        } else {
          print.warn('Jalankan ulang bot (npm start) untuk pairing/QR baru.');
        }
      },
      onMessage: (conn, raw, type) => {
        runtime.lastMessageAt = Date.now();
        handleMessage(conn, raw, { plugins, db, config, groupCache: connection.groupCache, api, logger, upsertType: type }).catch(
          (err) => {
            runtime.errors += 1;
            logger.error?.(`[main] handleMessage: ${err.stack || err.message}`);
          },
        );
      },
      onGroupParticipants: (conn, update) => {
        dispatchGroupParticipants(conn, update, { plugins, db, config, logger }).catch((err) =>
          logger.error?.(`[main] groupParticipants: ${err.message}`),
        );
      },
      onGroupsUpdate: (conn, updates) => {
        dispatchGroupsUpdate(conn, updates, { plugins, db, config, logger }).catch((err) =>
          logger.error?.(`[main] groupsUpdate: ${err.message}`),
        );
      },
      onCall: (conn, calls) => {
        dispatchCall(conn, calls, { plugins, db, config, logger }).catch((err) =>
          logger.error?.(`[main] call: ${err.message}`),
        );
      },
    },
  });

  // `globalThis.conn` diisi oleh lib/connection.js setiap socket (re)connect
  // dibuat — lihat catatan di sana. Menulisnya di sini sekali saja membuat
  // sweep memakai socket basi setelah reconnect.


  // ── IPC dengan supervisor (index.js) ──────────────────────────────────
  process.on('message', (message) => {
    if (message === 'uptime') process.send?.(process.uptime());
  });

  const shutdown = async (signal) => {
    print.warn(`Menerima ${signal}, mematikan bot...`);
    try {
      plugins.close();
      await connection.stop();
      await db.save(true);
      db.close();
      // Simpan memori AI owner yang mungkin masih menunggu debounce.
      try {
        getOwnerMemory(config).flush();
      } catch {
        /* opsional */
      }
      publishStatus({ event: 'shutdown', signal });
    } finally {
      process.exit(0);
    }
  };

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      shutdown(signal).catch(() => process.exit(1));
    });
  }

  process.on('unhandledRejection', (reason) => {
    runtime.errors += 1;
    logger.error?.(`[main] unhandledRejection: ${reason}`);
  });
  process.on('uncaughtException', (err) => {
    runtime.errors += 1;
    logger.error?.(`[main] uncaughtException: ${err.stack || err.message}`);
  });
}

export { db, plugins, runtime, statusPayload };
