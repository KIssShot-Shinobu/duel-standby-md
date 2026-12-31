/**
 * Filter media & kata per grup — logika MURNI.
 *
 * Satu mesin untuk tujuh filter, bukan tujuh plugin: semuanya berbentuk sama
 * (aktif/tidak + cocok/tidak + hapus), bedanya hanya pada cara mencocokkan.
 * Kalau tiap filter ditulis sendiri, tujuh salinan aturan "admin dikecualikan,
 * hapus kalau bot admin, beri tahu sekali" akan menyimpang satu sama lain.
 *
 * Dipakai `plugins/_media-guard.js` (penegak) dan `plugins/group-filter.js`
 * (saklar `.filter`).
 *
 * Catatan soal jenis pesan: filter media hanya bisa bekerja untuk tipe yang
 * sudah dikenali `lib/serialize.js`. Di sana `m.mtype` berisi **kunci mentah**
 * Baileys (`imageMessage`, bukan `image`), jadi pemetaannya ada di `MTYPE_KIND`.
 * `eventMessage`, poll creation, dan `stickerPackMessage` dibuang handler
 * sebelum plugin mana pun berjalan, jadi ketiganya BUKAN bagian modul ini.
 */

/** Definisi tiap filter: label, emoji, keterangan singkat, alias, dan tipe pesan yang dicegat. */
export const FILTERS = {
  audio: {
    label: 'Audio',
    emoji: '🎧',
    desc: 'voice note & audio',
    aliases: ['audio', 'suara', 'voice', 'vn'],
    mtypes: ['audioMessage'],
  },
  image: {
    label: 'Foto',
    emoji: '🖼️',
    desc: 'foto & gambar',
    aliases: ['foto', 'image', 'gambar', 'img', 'photo'],
    mtypes: ['imageMessage'],
  },
  video: {
    label: 'Video',
    emoji: '🎬',
    desc: 'video & video sekali lihat',
    aliases: ['video', 'vid'],
    mtypes: ['videoMessage', 'ptvMessage'],
  },
  document: {
    label: 'Dokumen',
    emoji: '📄',
    desc: 'dokumen & file',
    aliases: ['dokumen', 'document', 'doc', 'file'],
    mtypes: ['documentMessage', 'documentWithCaptionMessage'],
  },
  sticker: {
    label: 'Stiker',
    emoji: '🩹',
    desc: 'stiker',
    aliases: ['stiker', 'sticker', 'stik'],
    mtypes: ['stickerMessage'],
  },
  toxic: {
    label: 'Kata Kasar',
    emoji: '🗯️',
    desc: 'kata kasar di teks & caption',
    aliases: ['toxic', 'kasar', 'katakasar'],
    mtypes: [],
  },
  // Konten-based, bukan mtype-based: hanya jalan untuk stiker bersuara yang
  // audio-nya cocok dengan profil anti-moam. Lihat plugins/_media-guard.js.
  moam: {
    label: 'Anti-Moam',
    emoji: '🚫',
    desc: 'stiker bersuara jorok',
    aliases: ['moam', 'moan', 'antimoam', 'antimaon', 'desah', 'stikerdesah', 'moandesah', 'jorok', 'mesum'],
    mtypes: [],
  },
};

/** Urutan tampilan status. */
export const FILTER_KEYS = Object.keys(FILTERS);

export const DEFAULT_FILTERS = Object.freeze(
  Object.fromEntries(FILTER_KEYS.map((key) => [key, false])),
);

/**
 * Daftar kata kasar yang dicegat.
 *
 * Sengaja hanya kata yang jelas kasar; kata ambigu seperti "monyet" atau
 * "sialan" tidak dimasukkan supaya filter tidak menyala pada obrolan biasa.
 * Pencocokan memakai batas kata, jadi "pantai" tidak dianggap "tai".
 */
export const TOXIC_WORDS = [
  'anjing', 'babi', 'bangsat', 'bajingan', 'berengsek', 'brengsek',
  'kontol', 'kntl', 'memek', 'meki', 'pepek', 'ngentot', 'entot',
  'pelacur', 'sundal', 'goblok', 'tolol', 'idiot', 'tai', 'asu',
  'jancuk', 'kampang', 'bencong', 'banci',
  'fuck', 'fucking', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy', 'cunt',
];

/** Peta karakter pengganti yang sering dipakai untuk mengelabui filter. */
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a' };

/**
 * Normalisasi teks untuk pencocokan: huruf kecil, leet diubah, huruf kembar
 * dimampatkan, tanda baca jadi spasi.
 *
 * `anjiiing` -> `anjing`, `4njing` -> `anjing`. Kata asli yang tidak punya
 * huruf kembar tidak terpengaruh, dan daftar katanya dinormalisasi dengan
 * aturan yang sama supaya keduanya selalu sebanding.
 *
 * Tanda baca sengaja TIDAK dipetakan ke huruf: `DUNIA!!` harus tetap `dunia`,
 * bukan `duniai`. Hanya substitusi ala leet yang dipertahankan.
 */
export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .replace(/[0134578@]/g, (char) => LEET[char] ?? char)
    .replace(/(.)\1+/g, '$1')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Daftar kata yang sudah dinormalisasi, dihitung sekali. */
const NORMALIZED_WORDS = TOXIC_WORDS.map((word) => normalizeText(word)).filter(Boolean);

/**
 * Cari kata kasar di dalam teks.
 *
 * Akhiran umum Indonesia ikut diterima (`anjingnya`, `bangsatmu`) tanpa
 * membuka pencocokan di tengah kata.
 *
 * @returns {string|null} kata yang cocok (bentuk asli), atau `null`
 */
export function findToxic(text) {
  const normalized = normalizeText(text);
  if (!normalized) return null;

  const words = new Set(normalized.split(' '));
  for (let index = 0; index < NORMALIZED_WORDS.length; index += 1) {
    const word = NORMALIZED_WORDS[index];
    if (words.has(word)) return TOXIC_WORDS[index];
    // "anjingnya" tetap tertangkap, "pantai" tidak.
    for (const suffix of ['nya', 'mu', 'ku', 'lah', 'kah']) {
      if (words.has(`${word}${suffix}`)) return TOXIC_WORDS[index];
    }
  }
  return null;
}

/** Alias perintah -> kunci filter. `null` kalau tidak dikenal. */
export function normalizeKind(token) {
  const value = String(token ?? '').trim().toLowerCase();
  if (!value) return null;
  for (const [key, meta] of Object.entries(FILTERS)) {
    if (key === value || meta.aliases.includes(value)) return key;
    if (key.replace(/-/g, '') === value.replace(/-/g, '')) return key;
  }
  return null;
}

/**
 * Baca state filter dari record chat, melengkapi kunci yang belum ada.
 *
 * Record grup lama dibuat sebelum fitur ini ada, jadi `filters` bisa saja
 * tidak ada atau hanya berisi sebagian kunci. Selalu mengembalikan objek
 * lengkap supaya pemanggil tidak perlu menebak.
 */
export function readFilters(chatData) {
  const source = chatData?.filters;
  const result = { ...DEFAULT_FILTERS };
  if (!source || typeof source !== 'object') return result;
  for (const key of FILTER_KEYS) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  return result;
}

/**
 * Kunci mentah `m.mtype` -> kunci filter.
 *
 * Nama ramah (`image`, `video`, ...) tetap diterima supaya pemanggil yang
 * membangun `m` sendiri (mis. test) tidak salah tebak.
 */
const MTYPE_KIND = Object.fromEntries([
  ...Object.entries(FILTERS).flatMap(([kind, meta]) => meta.mtypes.map((mtype) => [mtype, kind])),
  ['image', 'image'],
  ['video', 'video'],
  ['audio', 'audio'],
  ['document', 'document'],
  ['sticker', 'sticker'],
]);

/** Kunci filter yang dicegat oleh `mtype` ini, atau `null`. */
export function mtypeKind(mtype) {
  const value = String(mtype ?? '').trim();
  if (!value) return null;
  return MTYPE_KIND[value] || MTYPE_KIND[value.toLowerCase()] || null;
}

/** Apakah filter ini menyala untuk grup tersebut? */
export function isEnabled(chatData, kind) {
  return Boolean(readFilters(chatData)[kind]);
}

/**
 * Nyalakan/matikan satu filter pada record chat.
 * @returns {boolean} nilai akhirnya, atau `false` kalau kuncinya tidak dikenal
 */
export function setFilter(chatData, kind, enabled) {
  if (!FILTER_KEYS.includes(kind)) return false;
  if (!chatData.filters || typeof chatData.filters !== 'object') chatData.filters = { ...DEFAULT_FILTERS };
  chatData.filters[kind] = Boolean(enabled);
  return chatData.filters[kind];
}

/** Ubah semua filter sekaligus. @returns {boolean} nilai akhirnya */
export function setAllFilters(chatData, enabled) {
  if (!chatData.filters || typeof chatData.filters !== 'object') chatData.filters = { ...DEFAULT_FILTERS };
  for (const key of FILTER_KEYS) chatData.filters[key] = Boolean(enabled);
  return Boolean(enabled);
}

/** Teks isi pesan (caption ikut dihitung). */
export function messageText(m) {
  return `${m?.text || ''} ${m?.msg?.caption || ''}`.trim();
}

/**
 * Apakah pesan ini melanggar filter yang menyala?
 *
 * @returns {{kind: string, word?: string}|null}
 */
export function detectViolation(m, chatData) {
  const filters = readFilters(chatData);

  const kind = mtypeKind(m?.mtype);
  if (kind && filters[kind]) return { kind };

  if (filters.toxic) {
    const word = findToxic(messageText(m));
    if (word) return { kind: 'toxic', word };
  }

  return null;
}

/** Baris status satu filter: `⛔ Audio — diblokir` / `✅ Foto — diizinkan`. */
export function filterLine(chatData, kind) {
  const meta = FILTERS[kind];
  const on = isEnabled(chatData, kind);
  return `${on ? '⛔' : '✅'} ${meta.emoji} ${meta.label} — ${on ? 'diblokir' : 'diizinkan'}`;
}

/** Status semua filter untuk `.filter`. */
export function buildStatusText(chatData, prefix = '.') {
  return [
    '🛡️ *FILTER MEDIA & KATA*',
    '',
    ...FILTER_KEYS.map((kind) => filterLine(chatData, kind)),
    '',
    `Ubah: \`${prefix}filter audio on\``,
    `Semua sekaligus: \`${prefix}filter semua on\` / \`${prefix}filter semua off\``,
  ].join('\n');
}

/** Daftar filter yang bisa dipakai, untuk pesan bantuan. */
export function kindList() {
  return FILTER_KEYS.map((key) => `• \`${key}\` — blokir ${FILTERS[key].desc}`).join('\n');
}

export default {
  FILTERS,
  FILTER_KEYS,
  DEFAULT_FILTERS,
  TOXIC_WORDS,
  normalizeText,
  findToxic,
  normalizeKind,
  readFilters,
  mtypeKind,
  isEnabled,
  setFilter,
  setAllFilters,
  messageText,
  detectViolation,
  filterLine,
  buildStatusText,
  kindList,
};
