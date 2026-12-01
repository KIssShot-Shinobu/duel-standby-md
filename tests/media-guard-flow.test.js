import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import baseConfig from '../config.js';
import { handleMessage } from '../handler.js';
import { Database } from '../lib/database.js';
import { PluginManager } from '../lib/plugins.js';

/**
 * Uji integrasi: filter media harus menahan pesan SEBELUM dispatcher sempat
 * memprosesnya sebagai command. Tanpa uji ini, satu-satunya bukti bahwa
 * `handler.before` dipanggil lebih dulu hanyalah komentar di handler.js.
 *
 * Plugin asli dimuat dari folder `plugins/` — tidak ada plugin tiruan, jadi
 * urutan hook yang diuji adalah urutan yang benar-benar dipakai bot.
 */

const pluginsDir = path.resolve(import.meta.dirname, '..', 'plugins');
const BOT = '628999000000@s.whatsapp.net';
const ADMIN = '628111111111@s.whatsapp.net';
const MEMBER = '628222222222@s.whatsapp.net';
const CHAT = '628111111111-1600000000@g.us';

/**
 * Sewa (`config.rent`) dimatikan khusus pengujian: gating sewa berlaku untuk
 * SEMUA plugin grup, dan yang diuji di sini adalah filter media, bukan aturan
 * sewa. Di produksi `.filter` ikut terkunci sampai grup disewa.
 */
const config = {
  ...baseConfig,
  bot: { ...baseConfig.bot, owners: ['628999999999'] },
  rent: { ...(baseConfig.rent || {}), enabled: false },
};

const quiet = { info() {}, warn() {}, error() {}, debug() {}, success() {}, log() {} };

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtxzy-media-guard-'));
  const db = new Database(path.join(dir, 'db.json'), { saveInterval: 60000, logger: quiet });
  db.load();
  // Anti-spam grup adalah hook lain yang juga bisa menahan pesan beruntun.
  // Dimatikan supaya yang diuji benar-benar filter media, bukan efek samping
  // penumpukan pesan di dalam satu berkas uji.
  db.chat(CHAT).antiSpam = false;
  db.touch();
  const plugins = new PluginManager(pluginsDir, { logger: quiet });
  await plugins.loadAll();

  const sent = [];
  const conn = {
    user: { id: BOT, name: 'Bot Uji' },
    sendMessage: async (chat, content) => {
      sent.push({ chat, content });
      return { key: { id: `M${sent.length}`, remoteJid: chat } };
    },
    readMessages: async () => [],
    groupMetadata: async () => ({
      subject: 'Grup Uji',
      participants: [
        { id: BOT, admin: 'admin' },
        { id: ADMIN, admin: 'superadmin' },
        { id: MEMBER, admin: null },
      ],
    }),
    getName: async (jid) => String(jid).split('@')[0],
    contacts: {},
  };

  return { db, plugins, conn, sent };
}

/** Pesan gambar dari `sender` di grup uji. */
const image = (sender, caption = '') => ({
  key: { remoteJid: CHAT, fromMe: false, id: `I${Math.random().toString(36).slice(2, 7)}`, participant: sender },
  message: { imageMessage: { caption, mimetype: 'image/jpeg', fileLength: 2048 } },
  messageTimestamp: Math.floor(Date.now() / 1000),
  pushName: 'Pengirim',
});

const text = (sender, body) => ({
  key: { remoteJid: CHAT, fromMe: false, id: `T${Math.random().toString(36).slice(2, 7)}`, participant: sender },
  message: { conversation: body },
  messageTimestamp: Math.floor(Date.now() / 1000),
  pushName: 'Pengirim',
});

/** Pesan media mentah Baileys (kunci seperti yang benar-benar dikirim). */
const media = (sender, key, extra = {}) => ({
  key: { remoteJid: CHAT, fromMe: false, id: `D${Math.random().toString(36).slice(2, 7)}`, participant: sender },
  message: {
    [key]: {
      mimetype: 'application/octet-stream',
      fileLength: 1024,
      url: 'https://mmg.whatsapp.net/v/t62.7119-24/fake',
      mediaKey: 'a2V5',
      fileSha256: 'c2hh',
      fileName: 'berkas.pdf',
      ...extra,
    },
  },
  messageTimestamp: Math.floor(Date.now() / 1000),
  pushName: 'Pengirim',
});

const run = (conn, db, plugins, raw) => handleMessage(conn, raw, { plugins, db, config, logger: quiet });

const texts = (sent) => sent.filter((item) => typeof item?.content?.text === 'string').map((item) => item.content.text);
const deletes = (sent) => sent.filter((item) => item?.content?.delete);

// ── Filter media menahan pesan sebelum command ────────────────────────────

test('gambar diblokir sebelum diproses saat filter foto menyala', async () => {
  const { db, plugins, conn, sent } = await setup();
  db.chat(CHAT).filters.image = true;
  db.touch();

  const result = await run(conn, db, plugins, image(MEMBER));

  assert.equal(result.handled, false);
  assert.match(String(result.reason), /^before:/, 'dihentikan oleh hook before');
  assert.equal(deletes(sent).length, 1, 'pesan dihapus karena bot admin');
  assert.ok(texts(sent).some((body) => body.includes('FOTO DIBLOKIR')));
});

test('gambar tetap diproses normal saat filter foto mati', async () => {
  const { db, plugins, conn, sent } = await setup();

  await run(conn, db, plugins, image(MEMBER));

  assert.equal(deletes(sent).length, 0);
  assert.equal(texts(sent).filter((body) => body.includes('DIBLOKIR')).length, 0);
});

test('admin grup tetap bisa mengirim gambar walau filter menyala', async () => {
  const { db, plugins, conn, sent } = await setup();
  db.chat(CHAT).filters.image = true;
  db.touch();

  await run(conn, db, plugins, image(ADMIN));

  assert.equal(deletes(sent).length, 0);
  assert.equal(texts(sent).filter((body) => body.includes('FOTO DIBLOKIR')).length, 0);
});

test('caption berisi kata kasar diblokir walau filter fotonya mati', async () => {
  const { db, plugins, conn, sent } = await setup();
  db.chat(CHAT).filters.toxic = true;
  db.touch();

  const result = await run(conn, db, plugins, image(MEMBER, 'dasar anjing'));

  assert.equal(result.handled, false);
  assert.equal(deletes(sent).length, 1);
  assert.ok(texts(sent).some((body) => body.includes('KATA KASAR DIBLOKIR')));
});

test('command di dalam caption gambar tidak dieksekusi saat media diblokir', async () => {
  const { db, plugins, conn, sent } = await setup();
  db.chat(CHAT).filters.image = true;
  db.touch();

  const result = await run(conn, db, plugins, image(MEMBER, '.menu'));

  assert.equal(result.handled, false);
  // Menu tidak boleh terkirim — pesannya sudah ditahan lebih dulu.
  assert.equal(texts(sent).filter((body) => body.includes('MENU')).length, 0);
});

test('semua tipe media diblokir lewat jalur serialize yang sebenarnya', async () => {
  const cases = [
    ['audio', 'audioMessage', 'AUDIO DIBLOKIR'],
    ['video', 'videoMessage', 'VIDEO DIBLOKIR'],
    ['document', 'documentMessage', 'DOKUMEN DIBLOKIR'],
    ['sticker', 'stickerMessage', 'STIKER DIBLOKIR'],
  ];

  for (const [kind, key, marker] of cases) {
    const { db, plugins, conn, sent } = await setup();
    db.chat(CHAT).filters[kind] = true;
    db.touch();

    const result = await run(conn, db, plugins, media(MEMBER, key));

    assert.equal(result.handled, false, `${key} harus ditahan (alasan: ${result.reason})`);
    assert.match(String(result.reason), /^before:/, `${key} dihentikan hook before`);
    assert.equal(deletes(sent).length, 1, `${key} dihapus`);
    assert.ok(texts(sent).some((body) => body.includes(marker)), `${key} -> ${marker}`);
  }
});

// ── Saklar per grup tersimpan di basis data nyata ──────────────────────────

test('.filter stiker on dari admin tersimpan di record chat', async () => {
  const { db, plugins, conn, sent } = await setup();

  await run(conn, db, plugins, text(ADMIN, '.filter stiker on'));

  assert.equal(db.chat(CHAT).filters.sticker, true);
  assert.ok(texts(sent).some((body) => body.includes('Filter *Stiker* diaktifkan')));
});

test('member biasa tidak bisa mengubah filter grup', async () => {
  const { db, plugins, conn } = await setup();

  await run(conn, db, plugins, text(MEMBER, '.filter stiker on'));

  assert.notEqual(db.chat(CHAT).filters.sticker, true, 'member tidak boleh menyalakan filter');
});

test('filter grup lain tidak ikut berubah', async () => {
  const { db, plugins, conn } = await setup();
  const OTHER = '628333333333-1600000000@g.us';
  db.chat(CHAT).filters.image = true;
  db.touch();

  await run(conn, db, plugins, image(MEMBER));

  assert.notEqual(db.chat(OTHER).filters.image, true);
});

test('mematikan filter mengembalikan media tanpa hapus', async () => {
  const { db, plugins, conn, sent } = await setup();
  db.chat(CHAT).filters.sticker = true;
  db.touch();

  await run(conn, db, plugins, text(ADMIN, '.filter stiker off'));
  sent.length = 0;

  const stub = {
    key: { remoteJid: CHAT, fromMe: false, id: 'S1', participant: MEMBER },
    message: { stickerMessage: { mimetype: 'image/webp', isAnimated: false } },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Pengirim',
  };
  await run(conn, db, plugins, stub);

  assert.equal(deletes(sent).length, 0);
  assert.equal(texts(sent).filter((body) => body.includes('STIKER DIBLOKIR')).length, 0);
});
