import test from 'node:test';
import assert from 'node:assert/strict';

import plugin from '../plugins/group-filter.js';
import guard, { detectMoanViolation, resetNotices } from '../plugins/_media-guard.js';
import { FILTERS, DEFAULT_FILTERS, readFilters } from '../lib/group-filter.js';

// ── Perkakas uji ──────────────────────────────────────────────────────────

const GROUP = '628111111111-1600000000@g.us';
const SENDER = '628222222222@s.whatsapp.net';
const ADMIN = '628333333333@s.whatsapp.net';

const makeDb = () => {
  let touches = 0;
  return {
    touch() { touches += 1; },
    get touches() { return touches; },
  };
};

/** Jalankan `.filter` dengan chatData tertentu. */
const callFilter = async (args, { chatData = {}, command = 'filter' } = {}) => {
  const replies = [];
  const db = makeDb();
  const m = {
    chat: GROUP,
    sender: ADMIN,
    isGroup: true,
    reply: async (text) => replies.push(text),
  };
  await plugin(m, {
    args,
    command,
    chatData,
    db,
    usedPrefix: '.',
    config: { bot: { prefix: ['.'] } },
  });
  return { replies, chatData, db };
};

/** Bangun `m` palsu untuk penguji penegak. */
const makeMessage = ({
  mtype = 'text',
  text = '',
  caption = '',
  isGroup = true,
  fromMe = false,
  chat = GROUP,
  sender = SENDER,
} = {}) => {
  const calls = { deleted: 0, replies: [] };
  const m = {
    chat,
    sender,
    isGroup,
    fromMe,
    mtype,
    text,
    msg: caption ? { caption } : undefined,
    delete: async () => { calls.deleted += 1; },
    reply: async (body) => { calls.replies.push(body); },
  };
  return { m, calls };
};

/** Jalankan `handler.before` penegak. */
const runGuard = async (m, { chatData = {}, isAdmin = false, isBotAdmin = false, isOwner = false, config = {} } = {}) => {
  const result = await guard.before(m, { chatData, isAdmin, isBotAdmin, isOwner, config });
  return result;
};

test.beforeEach(() => resetNotices());

// ── Metadata plugin saklar ────────────────────────────────────────────────

test('.filter terdaftar sebagai plugin grup untuk admin', () => {
  assert.deepEqual(plugin.help, ['filter']);
  assert.deepEqual(plugin.tags, ['group']);
  assert.equal(plugin.group, true);
  assert.equal(plugin.admin, true);
  assert.equal(plugin.limit, false);
  assert.ok(plugin.command.test('filter'));
  assert.ok(plugin.command.test('FILTER'));
  assert.ok(!plugin.command.test('filteraudio'));
});

test('.filter tidak menabrak nama command lain yang sudah ada', () => {
  // Nama yang sudah dipakai plugin grup lain — jangan sampai ikut tertangkap.
  for (const taken of ['antilink', 'antispam', 'welcome', 'detect', 'bot', 'link', 'kick']) {
    assert.ok(!plugin.command.test(taken), `"${taken}" tidak boleh cocok`);
  }
});

// ── Status ────────────────────────────────────────────────────────────────

test('.filter tanpa argumen menampilkan status semua filter', async () => {
  const { replies } = await callFilter([]);
  assert.equal(replies.length, 1);
  const text = replies[0];
  assert.ok(text.includes('FILTER MEDIA & KATA'));
  // Status memakai label yang ramah, bukan nama kunci internal.
  for (const meta of Object.values(FILTERS)) {
    assert.ok(text.includes(meta.label), `kurang label ${meta.label}`);
  }
});

test('.filter tanpa argumen membaca nilai dari chatData', async () => {
  const { replies } = await callFilter([], { chatData: { filters: { sticker: true } } });
  assert.ok(replies[0].includes('⛔ 🩹 Stiker — diblokir'));
  assert.ok(replies[0].includes('✅ 🎧 Audio — diizinkan'));
});

test('.filter <jenis> tanpa on/off hanya melaporkan status filter itu', async () => {
  const { replies, chatData } = await callFilter(['foto'], { chatData: { filters: { image: true } } });
  assert.equal(replies.length, 1);
  assert.ok(replies[0].includes('diblokir'));
  assert.equal(chatData.filters.image, true, 'tidak boleh mengubah state');
});

// ── Menyalakan / mematikan ────────────────────────────────────────────────

test('.filter audio on menyalakan filter dan menyimpan', async () => {
  const { replies, chatData, db } = await callFilter(['audio', 'on']);
  assert.equal(chatData.filters.audio, true);
  assert.equal(db.touches, 1, 'perubahan harus ditulis ke basis data');
  assert.ok(replies[0].includes('Filter *Audio* aktif'));
});

test('.filter audio off mematikan filter', async () => {
  const { chatData } = await callFilter(['audio', 'off'], { chatData: { filters: { audio: true } } });
  assert.equal(chatData.filters.audio, false);
});

test('.filter menerima alias Indonesia', async () => {
  const { chatData } = await callFilter(['stiker', 'nyala']);
  assert.equal(chatData.filters.sticker, true);

  const second = await callFilter(['dokumen', 'nyalakan']);
  assert.equal(second.chatData.filters.document, true);

  const third = await callFilter(['dokumen', 'matikan'], { chatData: { filters: { document: true } } });
  assert.equal(third.chatData.filters.document, false);
});

test('.filter menolak pilihan on/off yang salah ketik', async () => {
  await assert.rejects(
    async () => callFilter(['audio', 'nyalain']),
    (error) => {
      assert.ok(String(error.message).includes('nyalain'), 'sebut nilai yang salah');
      return true;
    },
  );
});

test('.filter toxic on menyalakan filter kata kasar', async () => {
  const { chatData } = await callFilter(['toxic', 'on']);
  assert.equal(chatData.filters.toxic, true);
});

test('.filter image on dan .filter foto on menulis kunci yang sama', async () => {
  const a = await callFilter(['image', 'on']);
  const b = await callFilter(['foto', 'on']);
  assert.equal(a.chatData.filters.image, true);
  assert.equal(b.chatData.filters.image, true);
});

test('.filter semua on menyalakan semua filter', async () => {
  const { chatData, replies } = await callFilter(['semua', 'on']);
  assert.deepEqual(chatData.filters, {
    audio: true,
    image: true,
    video: true,
    document: true,
    sticker: true,
    toxic: true,
    moam: true,
  });
  assert.ok(replies[0].includes('Semua filter aktif'));
});

test('.filter semua off mengembalikan semuanya ke default', async () => {
  const { chatData } = await callFilter(['semua', 'off'], {
    chatData: { filters: { audio: true, image: true, video: true, document: true, sticker: true, toxic: true } },
  });
  assert.deepEqual(readFilters(chatData), DEFAULT_FILTERS);
});

test('.filter all on diterima sebagai alias "semua"', async () => {
  const { chatData } = await callFilter(['all', 'on']);
  assert.equal(chatData.filters.toxic, true);
});

// ── Kesalahan & tepi ──────────────────────────────────────────────────────

test('.filter dengan nama tak dikenal menjelaskan dan tidak mengubah state', async () => {
  const { replies, chatData } = await callFilter(['polling', 'on']);
  assert.ok(replies[0].includes('tidak dikenal'));
  assert.deepEqual(readFilters(chatData), DEFAULT_FILTERS);
  assert.equal(chatData.filters, undefined, 'record tidak boleh disentuh');
});

test('.filter tanpa on/off pada nama tak dikenal tidak menyentuh basis data', async () => {
  const { db, chatData } = await callFilter(['event']);
  assert.equal(db.touches, 0);
  assert.deepEqual(readFilters(chatData), DEFAULT_FILTERS);
});

test('.filter semua tanpa on/off menolak dengan contoh pemakaian', async () => {
  const { replies, chatData, db } = await callFilter(['semua']);
  assert.ok(replies[0].includes('filter semua on'));
  assert.deepEqual(readFilters(chatData), DEFAULT_FILTERS);
  assert.equal(db.touches, 0);
});

test('.filter membaca prefix dari konfigurasi, bukan hardcode titik', async () => {
  const replies = [];
  await plugin(
    { chat: GROUP, sender: ADMIN, isGroup: true, reply: async (t) => replies.push(t) },
    {
      args: ['polling'],
      command: 'filter',
      chatData: {},
      db: makeDb(),
      usedPrefix: '#',
      config: { bot: { prefix: ['#'] } },
    },
  );
  assert.ok(replies[0].includes('#filter audio on'), 'contoh harus memakai prefix aktif');
});

// ── Penegak: media ────────────────────────────────────────────────────────

test('penegak tidak melakukan apa pun saat filter mati', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage' });
  const result = await runGuard(m, { chatData: {}, isBotAdmin: true });
  assert.equal(result, true, 'pesan diteruskan');
  assert.equal(calls.deleted, 0);
  assert.equal(calls.replies.length, 0);
});

test('penegak menghapus dan memberi tahu saat filter media menyala', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage' });
  const result = await runGuard(m, { chatData: { filters: { image: true } }, isBotAdmin: true });
  assert.equal(result, false, 'pesan tidak diteruskan');
  assert.equal(calls.deleted, 1);
  assert.ok(calls.replies[0].includes('FOTO DIBLOKIR'));
  assert.ok(calls.replies[0].includes('sudah dihapus'));
});

test('penegak tetap memblokir walau bot bukan admin', async () => {
  const { m, calls } = makeMessage({ mtype: 'audioMessage' });
  const result = await runGuard(m, { chatData: { filters: { audio: true } }, isBotAdmin: false });
  assert.equal(result, false);
  assert.equal(calls.deleted, 0, 'tidak boleh mencoba menghapus');
  assert.ok(calls.replies[0].includes('Jadikan bot admin'));
});

test('penegak mengabaikan admin grup', async () => {
  const { m, calls } = makeMessage({ mtype: 'stickerMessage' });
  const result = await runGuard(m, { chatData: { filters: { sticker: true } }, isAdmin: true, isBotAdmin: true });
  assert.equal(result, true);
  assert.equal(calls.deleted, 0);
});

test('penegak mengabaikan owner bot', async () => {
  const { m, calls } = makeMessage({ mtype: 'videoMessage' });
  const result = await runGuard(m, { chatData: { filters: { video: true } }, isOwner: true });
  assert.equal(result, true);
  assert.equal(calls.deleted, 0);
});

test('penegak mengabaikan pesan dari luar grup', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage', isGroup: false });
  const result = await runGuard(m, { chatData: { filters: { image: true } }, isBotAdmin: true });
  assert.equal(result, true);
  assert.equal(calls.deleted, 0);
});

test('penegak mengabaikan pesan yang dikirim bot sendiri', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage', fromMe: true });
  const result = await runGuard(m, { chatData: { filters: { image: true } }, isBotAdmin: true });
  assert.equal(result, true);
  assert.equal(calls.deleted, 0);
});

test('penegak menangani setiap tipe media yang didukung', async () => {
  // Kunci mentah Baileys — persis yang dipakai `m.mtype` sungguhan.
  const cases = [
    ['audio', 'audioMessage', 'AUDIO DIBLOKIR'],
    ['image', 'imageMessage', 'FOTO DIBLOKIR'],
    ['video', 'videoMessage', 'VIDEO DIBLOKIR'],
    ['document', 'documentMessage', 'DOKUMEN DIBLOKIR'],
    ['sticker', 'stickerMessage', 'STIKER DIBLOKIR'],
  ];
  for (const [kind, mtype, marker] of cases) {
    resetNotices();
    const { m, calls } = makeMessage({ mtype });
    const result = await runGuard(m, { chatData: { filters: { [kind]: true } }, isBotAdmin: true });
    assert.equal(result, false, `${mtype} harus diblokir`);
    assert.ok(calls.replies[0].includes(marker), `${mtype} -> ${marker}`);
  }
});

// ── Penegak: kata kasar ───────────────────────────────────────────────────

test('penegak menghapus pesan berisi kata kasar', async () => {
  const { m, calls } = makeMessage({ text: 'dasar anjing kamu' });
  const result = await runGuard(m, { chatData: { filters: { toxic: true } }, isBotAdmin: true });
  assert.equal(result, false);
  assert.equal(calls.deleted, 1);
  assert.ok(calls.replies[0].includes('KATA KASAR DIBLOKIR'));
});

test('penegak memeriksa caption media untuk kata kasar', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage', caption: 'ini tolol banget' });
  const result = await runGuard(m, { chatData: { filters: { toxic: true } }, isBotAdmin: true });
  assert.equal(result, false);
  assert.equal(calls.deleted, 1);
});

test('penegak membiarkan obrolan biasa saat filter toxic menyala', async () => {
  const { m, calls } = makeMessage({ text: 'selamat pagi, kita rapat jam 9' });
  const result = await runGuard(m, { chatData: { filters: { toxic: true } }, isBotAdmin: true });
  assert.equal(result, true);
  assert.equal(calls.replies.length, 0);
});

test('penegak tidak menyala untuk kata yang mirip', async () => {
  const { m } = makeMessage({ text: 'liburan ke pantai tapi tetap tenang' });
  const result = await runGuard(m, { chatData: { filters: { toxic: true } }, isBotAdmin: true });
  assert.equal(result, true);
});

// ── Penegak: pembatasan pemberitahuan ─────────────────────────────────────

test('pemberitahuan dibatasi sekali per pengirim per jenis', async () => {
  const chatData = { filters: { image: true } };
  const first = makeMessage({ mtype: 'imageMessage' });
  await runGuard(first.m, { chatData, isBotAdmin: true });
  const second = makeMessage({ mtype: 'imageMessage' });
  await runGuard(second.m, { chatData, isBotAdmin: true });

  assert.equal(first.calls.replies.length, 1);
  assert.equal(second.calls.replies.length, 0, 'balasan kedua ditahan');
  assert.equal(second.calls.deleted, 1, 'tapi pesannya tetap dihapus');
});

test('pemberitahuan berbeda per jenis filter', async () => {
  const chatData = { filters: { image: true, video: true } };
  const photo = makeMessage({ mtype: 'imageMessage' });
  await runGuard(photo.m, { chatData, isBotAdmin: true });
  const video = makeMessage({ mtype: 'videoMessage' });
  await runGuard(video.m, { chatData, isBotAdmin: true });

  assert.equal(photo.calls.replies.length, 1);
  assert.equal(video.calls.replies.length, 1);
});

test('pemberitahuan berbeda per pengirim', async () => {
  const chatData = { filters: { sticker: true } };
  const a = makeMessage({ mtype: 'stickerMessage', sender: SENDER });
  const b = makeMessage({ mtype: 'stickerMessage', sender: '628444444444@s.whatsapp.net' });
  await runGuard(a.m, { chatData, isBotAdmin: true });
  await runGuard(b.m, { chatData, isBotAdmin: true });

  assert.equal(a.calls.replies.length, 1);
  assert.equal(b.calls.replies.length, 1);
});

test('resetNotices membuka kembali pemberitahuan', async () => {
  const chatData = { filters: { image: true } };
  const first = makeMessage({ mtype: 'imageMessage' });
  await runGuard(first.m, { chatData, isBotAdmin: true });
  resetNotices();
  const second = makeMessage({ mtype: 'imageMessage' });
  await runGuard(second.m, { chatData, isBotAdmin: true });
  assert.equal(second.calls.replies.length, 1);
});

// ── Ketahanan ─────────────────────────────────────────────────────────────

test('penegak memakai prefix aktif di pesan pemberitahuan', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage' });
  await runGuard(m, {
    chatData: { filters: { image: true } },
    isBotAdmin: true,
    config: { bot: { prefix: ['#'] } },
  });
  assert.ok(calls.replies[0].includes('`#filter`'), 'contoh memakai prefix aktif');
});

test('penegak tetap memblokir saat penghapusan gagal', async () => {
  const { m, calls } = makeMessage({ mtype: 'imageMessage' });
  m.delete = async () => { throw new Error('gagal hapus'); };
  const result = await runGuard(m, { chatData: { filters: { image: true } }, isBotAdmin: true });
  assert.equal(result, false, 'pesan tetap tidak diteruskan');
  assert.equal(calls.replies.length, 1, 'pemberitahuan tetap dikirim');
});

test('penegak tidak melempar saat balasan gagal dikirim', async () => {
  const { m } = makeMessage({ mtype: 'imageMessage' });
  m.reply = async () => { throw new Error('socket tertutup'); };
  await assert.doesNotReject(async () => {
    await runGuard(m, { chatData: { filters: { image: true } }, isBotAdmin: true });
  });
});

test('penegak aman untuk pesan tanpa mtype', async () => {
  const { m } = makeMessage({ mtype: undefined });
  const result = await runGuard(m, { chatData: { filters: { image: true, toxic: true } }, isBotAdmin: true });
  assert.equal(result, true);
});

test('penegak mengabaikan mtype yang bukan media', async () => {
  const { m } = makeMessage({ mtype: 'conversation', text: 'halo semua' });
  const result = await runGuard(m, { chatData: { filters: { image: true, audio: true } }, isBotAdmin: true });
  assert.equal(result, true);
});

test('penegak hanya mengekspor hook before, bukan command', () => {
  assert.equal(typeof guard.before, 'function');
  assert.equal(guard.command, undefined, 'event plugin tidak boleh punya command');
  assert.equal(guard.help, undefined);
});

// ── Anti-moam ──────────────────────────────────────────────────────────────

const MOAM_AUDIO = { url: 'https://example.invalid/audio.ogg', mimetype: 'audio/ogg; codecs=opus' };

const makeStickerMessage = () => {
  const { m, calls } = makeMessage({ mtype: 'stickerMessage' });
  m.msg = { audioMessage: { ...MOAM_AUDIO } };
  return { m, calls };
};

test('.filter moam on dan alias desah menyentuh kunci yang sama', async () => {
  const a = await callFilter(['moam', 'on']);
  const b = await callFilter(['desah', 'on']);
  assert.equal(a.chatData.filters.moam, true);
  assert.equal(b.chatData.filters.moam, true);
  assert.ok(a.replies[0].includes('Anti-Moam'));
});

test('.filter moam tanpa on/off menampilkan status', async () => {
  const { replies } = await callFilter(['moam'], { chatData: { filters: { moam: true } } });
  assert.ok(replies[0].includes('diblokir'));
  assert.ok(replies[0].includes('Anti-Moam'));
});

test('status .filter mencantumkan Anti-Moam', async () => {
  const { replies } = await callFilter([]);
  assert.ok(replies[0].includes('Anti-Moam'));
});

test('deteksi moam dilewati saat filter mati', async () => {
  const result = await detectMoanViolation(makeStickerMessage().m, {});
  assert.equal(result, null);
});

test('deteksi moam dilewati untuk stiker tanpa audio', async () => {
  const { m } = makeMessage({ mtype: 'stickerMessage' });
  m.msg = { height: 512 };
  const result = await detectMoanViolation(m, { filters: { moam: true } });
  assert.equal(result, null);
});

test('deteksi moam mengembalikan pelanggaran saat audio cocok', async () => {
  const result = await detectMoanViolation(
    makeStickerMessage().m,
    { filters: { moam: true } },
    { download: async () => Buffer.alloc(1000), detect: async () => ({ isMoan: true, confidence: 0.91 }) },
  );
  assert.deepEqual(result, { kind: 'moam', confidence: 0.91 });
});

test('deteksi moam mengabaikan audio yang tidak cocok', async () => {
  const result = await detectMoanViolation(
    makeStickerMessage().m,
    { filters: { moam: true } },
    { download: async () => Buffer.alloc(1000), detect: async () => ({ isMoan: false, confidence: 0.2 }) },
  );
  assert.equal(result, null);
});

test('deteksi moam aman saat unduh gagal', async () => {
  const result = await detectMoanViolation(
    makeStickerMessage().m,
    { filters: { moam: true } },
    { download: async () => { throw new Error('media tidak tersedia'); } },
  );
  assert.equal(result, null);
});

test('penegak menghapus dan memberi tahu saat stiker moam terdeteksi', async () => {
  const { m, calls } = makeStickerMessage();
  const ctx = {
    chatData: { filters: { moam: true } },
    isBotAdmin: true,
    config: { bot: { prefix: ['.'] } },
    download: async () => Buffer.alloc(1000),
    detect: async () => ({ isMoan: true, confidence: 0.91 }),
  };
  const result = await guard.before(m, ctx);
  assert.equal(result, false);
  assert.equal(calls.deleted, 1);
  assert.ok(calls.replies[0].includes('ANTI-MOAM DIBLOKIR'));
  assert.ok(calls.replies[0].includes('tidak pantas buat grup ini'));
});

test('penegak anti-moam tetap memeriksa stiker dari admin dan owner', async () => {
  const { m, calls } = makeStickerMessage();
  const ctx = {
    chatData: { filters: { moam: true } },
    isAdmin: true,
    isOwner: true,
    isBotAdmin: true,
    config: {},
    download: async () => Buffer.alloc(1000),
    detect: async () => ({ isMoan: true, confidence: 0.91 }),
  };
  const result = await guard.before(m, ctx);
  assert.equal(result, false);
  assert.equal(calls.deleted, 1);
});

test('penegak tetap memblokir moam walau bukan admin, tanpa menghapus', async () => {
  const { m, calls } = makeStickerMessage();
  const ctx = {
    chatData: { filters: { moam: true } },
    isBotAdmin: false,
    config: {},
    download: async () => Buffer.alloc(1000),
    detect: async () => ({ isMoan: true, confidence: 0.91 }),
  };
  const result = await guard.before(m, ctx);
  assert.equal(result, false);
  assert.equal(calls.deleted, 0);
  assert.ok(calls.replies[0].includes('Jadikan bot admin'));
});
