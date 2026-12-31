import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILTERS,
  FILTER_KEYS,
  DEFAULT_FILTERS,
  TOXIC_WORDS,
  normalizeText,
  findToxic,
  normalizeKind,
  readFilters,
  isEnabled,
  setFilter,
  setAllFilters,
  messageText,
  detectViolation,
  filterLine,
  buildStatusText,
  kindList,
  mtypeKind,
} from '../lib/group-filter.js';

test('FILTER_KEYS mencakup enam filter dan urutannya sama dengan FILTERS', () => {
  assert.equal(FILTER_KEYS.length, 6);
  assert.deepEqual(FILTER_KEYS, Object.keys(FILTERS));
  assert.deepEqual(FILTER_KEYS, ['audio', 'image', 'video', 'document', 'sticker', 'toxic']);
});

test('setiap filter punya label, emoji dan minimal satu alias', () => {
  for (const key of FILTER_KEYS) {
    const meta = FILTERS[key];
    assert.equal(typeof meta.label, 'string', `${key} label`);
    assert.ok(meta.label.length > 0, `${key} label tidak kosong`);
    assert.equal(typeof meta.emoji, 'string', `${key} emoji`);
    assert.ok(meta.aliases.includes(key), `${key} harus punya alias dirinya sendiri`);
    assert.ok(Array.isArray(meta.mtypes), `${key} mtypes`);
  }
});

test('hanya filter toxic yang tidak punya mtypes', () => {
  assert.deepEqual(FILTERS.toxic.mtypes, []);
  for (const key of FILTER_KEYS.filter((item) => item !== 'toxic')) {
    assert.ok(FILTERS[key].mtypes.length > 0, `${key} harus punya mtype`);
  }
});

test('DEFAULT_FILTERS semuanya mati dan tidak bisa diubah', () => {
  assert.deepEqual(DEFAULT_FILTERS, {
    audio: false,
    image: false,
    video: false,
    document: false,
    sticker: false,
    toxic: false,
  });
  assert.ok(Object.isFrozen(DEFAULT_FILTERS));
});

test('normalizeText menurunkan huruf besar dan membuang tanda baca', () => {
  assert.equal(normalizeText('Halo DUNIA!!'), 'halo dunia');
  assert.equal(normalizeText('  a   b  '), 'a b');
});

test('normalizeText mengubah leet speak', () => {
  assert.equal(normalizeText('4njing'), 'anjing');
  assert.equal(normalizeText('b4b1'), 'babi');
  assert.equal(normalizeText('t0l0l'), 'tolol');
});

test('normalizeText memampatkan huruf kembar', () => {
  assert.equal(normalizeText('anjiiing'), 'anjing');
  assert.equal(normalizeText('bangsaaat'), 'bangsat');
});

test('normalizeText aman untuk nilai kosong / bukan string', () => {
  assert.equal(normalizeText(''), '');
  assert.equal(normalizeText(null), '');
  assert.equal(normalizeText(undefined), '');
  assert.equal(normalizeText(123), '');
});

test('findToxic menangkap kata kasar sederhana', () => {
  assert.equal(findToxic('dasar anjing kamu'), 'anjing');
  assert.equal(findToxic('TOLOL banget'), 'tolol');
});

test('findToxic menangkap varian leet dan huruf kembar', () => {
  assert.equal(findToxic('dasar 4njing'), 'anjing');
  assert.equal(findToxic('anjiiing'), 'anjing');
  assert.equal(findToxic('b4ngs4t'), 'bangsat');
});

test('findToxic menangkap akhiran umum tanpa salah sasaran', () => {
  assert.equal(findToxic('anjingnya'), 'anjing');
  assert.equal(findToxic('bangsatmu'), 'bangsat');
  // "pantai" mengandung "tai" tapi bukan kata kasar.
  assert.equal(findToxic('liburan ke pantai'), null);
  assert.equal(findToxic('tapi tetap tenang'), null);
});

test('findToxic mengembalikan null untuk teks bersih', () => {
  assert.equal(findToxic('selamat pagi semua'), null);
  assert.equal(findToxic(''), null);
  assert.equal(findToxic(null), null);
});

test('findToxic tidak menggabungkan kata antar spasi', () => {
  // "an jing" bukan "anjing".
  assert.equal(findToxic('an jing'), null);
});

test('findToxic menangkap frasa Inggris dari daftar', () => {
  assert.equal(findToxic('what the fuck'), 'fuck');
  assert.equal(findToxic('you are a bitch'), 'bitch');
});

test('TOXIC_WORDS tidak berisi entri kosong atau duplikat', () => {
  const cleaned = TOXIC_WORDS.map((word) => word.trim().toLowerCase());
  assert.ok(cleaned.every(Boolean), 'tidak ada entri kosong');
  assert.equal(new Set(cleaned).size, cleaned.length, 'tidak ada duplikat');
});

test('setiap TOXIC_WORDS benar-benar tertangkap findToxic', () => {
  for (const word of TOXIC_WORDS) {
    assert.equal(findToxic(`dasar ${word}`), word, `kata "${word}" harus tertangkap`);
  }
});

test('normalizeKind menerima nama kunci dan alias', () => {
  assert.equal(normalizeKind('audio'), 'audio');
  assert.equal(normalizeKind('foto'), 'image');
  assert.equal(normalizeKind('Foto'), 'image');
  assert.equal(normalizeKind('gambar'), 'image');
  assert.equal(normalizeKind('stiker'), 'sticker');
  assert.equal(normalizeKind('dokumen'), 'document');
  assert.equal(normalizeKind('toxic'), 'toxic');
  assert.equal(normalizeKind('kasar'), 'toxic');
  assert.equal(normalizeKind(' semua '), null);
});

test('normalizeKind mengembalikan null untuk nama tak dikenal', () => {
  assert.equal(normalizeKind(''), null);
  assert.equal(normalizeKind(null), null);
  assert.equal(normalizeKind('polling'), null);
});

test('readFilters melengkapi record chat lama tanpa filters', () => {
  assert.deepEqual(readFilters({}), DEFAULT_FILTERS);
  assert.deepEqual(readFilters(null), DEFAULT_FILTERS);
});

test('readFilters hanya menerima nilai boolean', () => {
  const result = readFilters({ filters: { audio: true, image: 'yes', video: 1, document: null } });
  assert.equal(result.audio, true);
  assert.equal(result.image, false);
  assert.equal(result.video, false);
  assert.equal(result.document, false);
});

test('readFilters tidak membocorkan kunci asing dari basis data', () => {
  const result = readFilters({ filters: { audio: true, polling: true, event: true } });
  assert.equal(result.audio, true);
  assert.equal('polling' in result, false);
  assert.equal('event' in result, false);
});

test('readFilters mengembalikan objek baru, bukan referensi record', () => {
  const chatData = { filters: { audio: true } };
  const result = readFilters(chatData);
  result.audio = false;
  assert.equal(chatData.filters.audio, true);
});

test('isEnabled mengikuti nilai filter', () => {
  const chatData = { filters: { audio: true } };
  assert.equal(isEnabled(chatData, 'audio'), true);
  assert.equal(isEnabled(chatData, 'image'), false);
  assert.equal(isEnabled(chatData, 'tidak-ada'), false);
});

test('setFilter menulis ke record dan membuat wadah bila belum ada', () => {
  const chatData = {};
  assert.equal(setFilter(chatData, 'video', true), true);
  assert.equal(chatData.filters.video, true);
  assert.equal(chatData.filters.audio, false);
  assert.equal(setFilter(chatData, 'video', false), false);
  assert.equal(chatData.filters.video, false);
});

test('setFilter menolak kunci tak dikenal tanpa mengubah apa pun', () => {
  const chatData = { filters: { audio: true } };
  assert.equal(setFilter(chatData, 'polling', true), false);
  assert.equal('polling' in chatData.filters, false);
  assert.equal(chatData.filters.audio, true);
});

test('setAllFilters menyalakan dan mematikan keenam filter', () => {
  const chatData = {};
  setAllFilters(chatData, true);
  assert.deepEqual(chatData.filters, {
    audio: true,
    image: true,
    video: true,
    document: true,
    sticker: true,
    toxic: true,
  });
  setAllFilters(chatData, false);
  assert.deepEqual(chatData.filters, DEFAULT_FILTERS);
});

test('messageText menggabungkan teks dan caption', () => {
  assert.equal(messageText({ text: 'halo', msg: { caption: 'dunia' } }), 'halo dunia');
  assert.equal(messageText({ text: 'halo' }), 'halo');
  assert.equal(messageText({ msg: { caption: 'dunia' } }), 'dunia');
  assert.equal(messageText({}), '');
  assert.equal(messageText(null), '');
});

test('detectViolation menangkap setiap tipe media yang menyala', () => {
  // Kunci mentah Baileys, seperti yang dipakai `m.mtype` sungguhan.
  const cases = [
    ['audio', 'audioMessage'],
    ['image', 'imageMessage'],
    ['video', 'videoMessage'],
    ['video', 'ptvMessage'],
    ['document', 'documentMessage'],
    ['document', 'documentWithCaptionMessage'],
    ['sticker', 'stickerMessage'],
  ];
  for (const [kind, mtype] of cases) {
    const hit = detectViolation({ mtype }, { filters: { [kind]: true } });
    assert.deepEqual(hit, { kind }, `mtype ${mtype} -> ${kind}`);
  }
});

test('mtypeKind memetakan kunci mentah dan nama ramah', () => {
  assert.equal(mtypeKind('imageMessage'), 'image');
  assert.equal(mtypeKind('ptvMessage'), 'video');
  assert.equal(mtypeKind('documentWithCaptionMessage'), 'document');
  assert.equal(mtypeKind('image'), 'image');
  assert.equal(mtypeKind(''), null);
  assert.equal(mtypeKind(null), null);
  assert.equal(mtypeKind('conversation'), null, 'teks bukan media');
  assert.equal(mtypeKind('eventMessage'), null, 'anti-event bukan bagian filter ini');
});

test('setiap mtype di FILTERS dikenali mtypeKind dan konsisten dengan kuncinya', () => {
  for (const [kind, meta] of Object.entries(FILTERS)) {
    for (const mtype of meta.mtypes) {
      assert.equal(mtypeKind(mtype), kind, `${mtype} harus -> ${kind}`);
    }
  }
});

test('detectViolation membiarkan media kalau filternya mati', () => {
  assert.equal(detectViolation({ mtype: 'imageMessage' }, { filters: {} }), null);
  assert.equal(detectViolation({ mtype: 'stickerMessage' }, {}), null);
});

test('detectViolation tidak mencampur filter media dengan teks', () => {
  // Caption kasar pada gambar tetap tertangkap filter toxic, bukan filter foto.
  const hit = detectViolation({ mtype: 'imageMessage', text: 'dasar anjing' }, { filters: { toxic: true } });
  assert.equal(hit.kind, 'toxic');
  assert.equal(hit.word, 'anjing');
});

test('filter foto menang terlebih dahulu saat media dan toxic sama-sama nyala', () => {
  const hit = detectViolation(
    { mtype: 'imageMessage', text: 'dasar anjing' },
    { filters: { image: true, toxic: true } },
  );
  assert.deepEqual(hit, { kind: 'image' });
});

test('filter toxic juga memeriksa caption media', () => {
  const hit = detectViolation({ mtype: 'document', msg: { caption: 'isi file tolol' } }, { filters: { toxic: true } });
  assert.equal(hit.kind, 'toxic');
  assert.equal(hit.word, 'tolol');
});

test('detectViolation mengembalikan null untuk pesan teks biasa yang bersih', () => {
  assert.equal(detectViolation({ mtype: 'conversation', text: 'selamat pagi' }, { filters: { toxic: true } }), null);
});

test('filterLine menampilkan status blokir dan izin', () => {
  assert.equal(filterLine({ filters: { audio: true } }, 'audio'), '⛔ 🎧 Audio — diblokir');
  assert.equal(filterLine({ filters: {} }, 'audio'), '✅ 🎧 Audio — diizinkan');
});

test('buildStatusText memuat keenam filter dan cara pakai', () => {
  const text = buildStatusText({ filters: { audio: true } });
  assert.ok(text.includes('FILTER MEDIA & KATA'));
  for (const key of FILTER_KEYS) assert.ok(text.includes(FILTERS[key].label), `kurang ${key}`);
  assert.ok(text.includes('.filter audio on'));
  assert.ok(text.includes('semua'));
  assert.ok(text.includes('⛔'), 'ada filter yang diblokir');
  assert.ok(text.includes('✅'), 'ada filter yang diizinkan');
});

test('kindList menampilkan semua kunci', () => {
  const text = kindList();
  for (const key of FILTER_KEYS) assert.ok(text.includes(`\`${key}\``), `kurang ${key}`);
});
