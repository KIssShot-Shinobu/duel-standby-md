/**
 * Utilitas media berbasis ffmpeg (tanpa dependency binary tambahan).
 * Kalau ffmpeg tidak tersedia, fungsi akan melempar error yang jelas
 * dan plugin bisa menanganinya dengan pesan ramah.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';

export function ffmpegPath() {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

let ffmpegCached;
export function hasFfmpeg() {
  if (ffmpegCached !== undefined) return ffmpegCached;
  try {
    const result = spawnSync(ffmpegPath(), ['-version'], { stdio: 'ignore' });
    ffmpegCached = result.status === 0;
  } catch {
    ffmpegCached = false;
  }
  return ffmpegCached;
}

/**
 * Petunjuk pemasangan ffmpeg — SATU-satunya tempat teks ini ditulis.
 *
 * Sebelumnya instruksi yang sama diulang di 9 tempat dengan 5 redaksi
 * berbeda, dan 7 di antaranya hanya menyebut `apt install ffmpeg` — saran
 * yang tak berguna bagi user Windows. Setiap pesan error tetap memakai
 * kalimatnya sendiri (kenapa gagal), lalu menambahkan blok ini (bagaimana
 * cara memasangnya).
 *
 * @param {{check?: boolean}} [opts] `check: false` menyembunyikan baris cek
 * @returns {string} daftar langkah pemasangan, lintas platform
 */
export function ffmpegInstallHint({ check = true } = {}) {
  const lines = [
    '• Windows : `winget install Gyan.FFmpeg` lalu buka ulang terminal',
    '• Linux   : `apt install ffmpeg`',
  ];
  if (check) lines.push('• Cek     : `ffmpeg -version`');
  return lines.join('\n');
}

/**
 * Jalankan sebuah binary: input lewat stdin, hasil dari stdout.
 * @param {string} bin
 * @param {string[]} args
 * @param {Buffer|null} input
 */
export function runProcess(bin, args, input = null, { timeout = 120000, label = bin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    const errors = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${label} timeout setelah ${Math.round(timeout / 1000)}s`));
    }, timeout);
    timer.unref?.();

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => errors.push(chunk));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`${label} tidak bisa dijalankan: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const detail = Buffer.concat(errors).toString().trim().split('\n').slice(-3).join(' | ');
        reject(new Error(`${label} keluar dengan kode ${code}: ${detail}`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });

    // Proses bisa menutup stdin lebih awal (ffmpeg berhenti membaca setelah
    // `-t` tercapai); sisa tulisan lalu memicu EPIPE / "write EOF". Tanpa
    // penanganan, error itu menjadi uncaught exception dan mematikan bot.
    // Kegagalan sungguhan tetap terlihat dari exit code + stderr di bawah.
    child.stdin.on('error', () => {});
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Jalankan ffmpeg dengan input dari stdin dan hasil dari stdout. */
export function runFfmpeg(args, input, options = {}) {
  return runProcess(ffmpegPath(), args, input, { label: 'ffmpeg', ...options });
}

let drawtextCached;
/** Apakah build ffmpeg ini punya filter drawtext (butuh libfreetype)? */
export function hasDrawtext() {
  if (drawtextCached !== undefined) return drawtextCached;
  if (!hasFfmpeg()) {
    drawtextCached = false;
    return drawtextCached;
  }
  try {
    const output =
      spawnSync(ffmpegPath(), ['-hide_banner', '-filters'], {
        encoding: 'utf8',
        timeout: 20000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout || '';
    drawtextCached = /\bdrawtext\b/.test(output);
  } catch {
    drawtextCached = false;
  }
  return drawtextCached;
}

/** Lokasi font yang umum di Linux/Termux/Windows/macOS. */
export const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
  '/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
  '/usr/share/fonts/truetype/msttcorefonts/Impact.ttf',
  '/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
  'C:/Windows/Fonts/impact.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
  '/System/Library/Fonts/Supplemental/Impact.ttf',
  '/Library/Fonts/Arial Bold.ttf',
];

/** Cari berkas font di dalam sebuah folder (maks. beberapa level). */
function scanFonts(root, maxEntries = 4000) {
  const stack = [{ dir: root, depth: 0 }];
  const found = [];
  let visited = 0;
  while (stack.length && visited < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 4) stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!/\.(ttf|otf)$/i.test(entry.name)) continue;
      found.push(full);
      if (/bold|impact/i.test(entry.name)) return full; // font tebal paling cocok untuk meme
    }
  }
  return found[0] || null;
}

let fontCached;
/**
 * Tentukan font untuk drawtext.
 * Prioritas: argumen -> env FFMPEG_FONT -> lokasi umum -> pemindaian /usr/share/fonts.
 */
export function resolveFont(customPath = '') {
  const explicit = String(customPath || process.env.FFMPEG_FONT || '').trim();
  if (explicit) {
    try {
      if (fs.existsSync(explicit)) return explicit;
    } catch {
      /* lanjut ke deteksi otomatis */
    }
  }
  if (!customPath && fontCached !== undefined) return fontCached;

  const found = FONT_CANDIDATES.find((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
  const result = found || scanFonts('/usr/share/fonts');
  if (!customPath) fontCached = result;
  return result;
}

/**
 * Escape teks agar aman dipakai di filtergraph drawtext.
 *
 * Titik dua memakai DUA backslash, bukan satu. Terverifikasi langsung terhadap
 * ffmpeg 9.0.2: `text=a\:b` gagal di level parser (filtergraph), `text=a\\:b`
 * jalan. Satu backslash membuat `.smeme` gagal total di Windows karena path
 * font selalu berisi titik dua; Linux lolos karena path fontnya tidak ada
 * titik dua — di situ bug-nya tak pernah terlihat.
 *
 * `%` TIDAK cukup di-escape: drawtext menafsirkannya sebagai awal ekspansi
 * `%{...}` dan frame-nya gagal di-render (bukan gagal parse, jadi errornya
 * beda dan gampang salah diagnosis). Karena itu buildMemeFilter memakai
 * `expansion=none` — lihat test-nya.
 */
export function escapeDrawtext(text = '') {
  return String(text)
    .replace(/\r?\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

/** Pecah teks meme menjadi beberapa baris (maks `maxLines`). */
export function wrapMemeText(text, maxChars = 18, maxLines = 3) {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || candidate.length <= maxChars) current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  // Jangan buang teks: gabungkan sisanya ke baris terakhir yang diizinkan.
  return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(' ')];
}

const MEME_FONT_SIZES = [64, 56, 48, 42, 36, 32, 28, 24, 20];

/**
 * Susun filtergraph ffmpeg untuk meme (tanpa menjalankannya) — dipisah supaya
 * mudah diuji/di-debug.
 * @returns {{filter: string, layout: {fontSize: number, topLines: string[], bottomLines: string[]}}}
 */
export function buildMemeFilter({ top = '', bottom = '', font, size = 512, margin = 14 } = {}) {
  const topText = String(top || '').trim();
  const bottomText = String(bottom || '').trim();

  let layout = null;
  const words = [...topText.split(/\s+/), ...bottomText.split(/\s+/)].filter(Boolean);
  const longestWord = words.reduce((max, word) => Math.max(max, word.length), 0);

  for (const fontSize of MEME_FONT_SIZES) {
    const maxChars = Math.max(6, Math.floor((size - margin * 2) / (fontSize * 0.55)));
    const topLines = topText ? wrapMemeText(topText, maxChars) : [];
    const bottomLines = bottomText ? wrapMemeText(bottomText, maxChars) : [];
    const fitsWord = longestWord * fontSize * 0.62 <= size - margin * 2;
    if (fitsWord && topLines.length <= 3 && bottomLines.length <= 3) {
      layout = { fontSize, topLines, bottomLines };
      break;
    }
  }
  if (!layout) {
    const fontSize = MEME_FONT_SIZES.at(-1);
    const maxChars = Math.max(6, Math.floor((size - margin * 2) / (fontSize * 0.55)));
    layout = { fontSize, topLines: wrapMemeText(topText, maxChars), bottomLines: wrapMemeText(bottomText, maxChars) };
  }

  const lineHeight = Math.round(layout.fontSize * 1.15);
  // Path font: garis miring ke depan + escape titik dua (Windows: C\\:/...).
  // WAJIB dua backslash di depan ':' — satu (C\:/) membuat ffmpeg gagal parse
  // SEBELUM file dicek sama sekali, jadi `.smeme` tidak pernah jalan di Windows.
  // Linux bebas dari ini karena path font tidak punya titik dua.
  const fontArg = String(font).replace(/\\/g, '/').replace(/:/g, '\\\\:');
  const filters = [
    `scale=${size}:${size}:force_original_aspect_ratio=decrease`,
    `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=black`,
  ];

  const pushLine = (line, y) => {
    filters.push(
      'drawtext=' +
        `fontfile=${fontArg}` + // tanpa tanda kutip: lebih aman untuk path Windows
        ':expansion=none' + // matikan ekspansi %{...} — teks meme harus LITERAL
        `:text=${escapeDrawtext(line)}` + // semua karakter khusus sudah di-escape
        `:fontcolor=white:borderw=3:bordercolor=black:fontsize=${layout.fontSize}` +
        ':x=(w-text_w)/2' +
        `:y=${y}`,
    );
  };

  layout.topLines.forEach((line, index) => pushLine(line, margin + index * lineHeight));
  layout.bottomLines.forEach((line, index) => {
    pushLine(line, size - margin - (layout.bottomLines.length - index) * lineHeight);
  });

  return { filter: filters.join(','), layout };
}

/**
 * Gambar teks meme (atas/bawah) di atas sebuah gambar — mirip memegen.link,
 * tetapi dirender lokal dengan ffmpeg drawtext (tanpa upload ke layanan lain).
 *
 * @param {Buffer} buffer gambar sumber
 * @param {{top?: string, bottom?: string, fontPath?: string, size?: number, margin?: number}} options
 * @returns {Promise<Buffer>} PNG hasil meme
 */
export async function drawMemeText(buffer, { top = '', bottom = '', fontPath = '', size = 512, margin = 14 } = {}) {
  if (!hasFfmpeg()) throw new Error('ffmpeg tidak tersedia untuk membuat meme.');
  if (!hasDrawtext()) {
    throw new Error(
      `Build ffmpeg ini tidak punya filter drawtext (libfreetype) — teks meme tidak bisa digambar.\nPasang ffmpeg lengkap:\n${ffmpegInstallHint()}`,
    );
  }
  const font = resolveFont(fontPath);
  if (!font) {
    throw new Error(
      'Berkas font tidak ditemukan. Pasang font (`apt install fonts-dejavu-core`) atau set `FFMPEG_FONT=/path/ke/font.ttf`.',
    );
  }

  const { filter } = buildMemeFilter({ top, bottom, font, size, margin });

  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vf', filter,
      '-frames:v', '1',
      '-an',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      'pipe:1',
    ],
    buffer,
    { timeout: 60000 },
  );
}

/** Cari binary di env, PATH, dan lokasi umum Linux. */
export function resolveBinary(name, extraPaths = []) {
  const envKey = `${name.toUpperCase()}_PATH`;
  const candidates = [process.env[envKey], name, ...extraPaths, `/usr/local/bin/${name}`, `/usr/bin/${name}`, `/bin/${name}`].filter(
    Boolean,
  );
  for (const bin of candidates) {
    try {
      const result = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (result.status === 0) return bin;
    } catch {
      /* coba kandidat berikutnya */
    }
  }
  return null;
}

let cwebpCached;
/** Binary cwebp (paket `webp`) sebagai cadangan kalau ffmpeg tanpa libwebp. */
export function resolveCwebp() {
  if (cwebpCached !== undefined) return cwebpCached;
  cwebpCached = resolveBinary('cwebp');
  return cwebpCached;
}

let webpSupport;
/**
 * Encoder WebP yang tersedia: 'ffmpeg' (libwebp) | 'cwebp' | null.
 * Beberapa build ffmpeg tidak menyertakan libwebp, sehingga stiker gagal —
 * dengan cek ini kita bisa kasih pesan yang jelas atau memakai cwebp.
 */
export function webpEncoder() {
  if (webpSupport !== undefined) return webpSupport;
  if (hasFfmpeg()) {
    try {
      const output =
        spawnSync(ffmpegPath(), ['-hide_banner', '-encoders'], {
          encoding: 'utf8',
          timeout: 20000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).stdout || '';
      if (/libwebp/.test(output)) {
        webpSupport = 'ffmpeg';
        return webpSupport;
      }
    } catch {
      /* lanjut ke cwebp */
    }
  }
  webpSupport = resolveCwebp() ? 'cwebp' : null;
  return webpSupport;
}

/** Apakah buffer ini WebP animasi (punya chunk ANIM/ANMF)? */
export function isAnimatedWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) return false;
  if (buffer.subarray(0, 4).toString() !== 'RIFF') return false;
  if (buffer.subarray(8, 12).toString() !== 'WEBP') return false;
  return buffer.includes(Buffer.from('ANIM')) || buffer.includes(Buffer.from('ANMF'));
}

/** Apakah buffer ini GIF (87a/89a)? */
export function isGif(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) return false;
  return buffer.subarray(0, 3).toString() === 'GIF';
}

/**
 * Tebak jenis media dari ISI berkas (bukan dari mimetype pesan, yang sering
 * keliru — mis. GIF dikirim sebagai dokumen application/octet-stream).
 * @returns {Promise<{kind: 'gif'|'animated'|'image'|'video'|'sticker'|'other', mime: string}>}
 */
export async function detectMediaKind(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { kind: 'other', mime: '' };
  if (isGif(buffer)) return { kind: 'gif', mime: 'image/gif' };
  if (isAnimatedWebp(buffer)) return { kind: 'animated', mime: 'image/webp' };

  try {
    const type = await fileTypeFromBuffer(buffer);
    const mime = type?.mime || '';
    if (mime === 'image/gif') return { kind: 'gif', mime };
    if (mime === 'image/webp') return { kind: isAnimatedWebp(buffer) ? 'animated' : 'image', mime };
    if (mime.startsWith('image/')) return { kind: 'image', mime };
    if (mime.startsWith('video/')) return { kind: 'video', mime };
    if (mime === 'application/x-tgsticker') return { kind: 'sticker', mime };
    return { kind: 'other', mime };
  } catch {
    return { kind: 'other', mime: '' };
  }
}

/**
 * Validasi hasil encoder WebP, sekaligus memperbaiki ukuran RIFF.
 *
 * ffmpeg menulis hasil ke pipe (`pipe:1`) yang tidak bisa di-seek, jadi field
 * ukuran RIFF dibiarkan **0**. libwebp (dan WhatsApp) menolak header seperti
 * itu: stiker terkirim tapi tampil kosong — persis bug stiker dari mp4.
 * Karena semua encoder lewat sini, perbaikannya cukup di satu tempat.
 */
function assertWebp(buffer, label) {
  if (!buffer?.length) throw new Error(`${label}: hasil konversi kosong`);
  if (buffer.length < 16 || buffer.subarray(8, 12).toString() !== 'WEBP') {
    throw new Error(`${label}: hasil konversi bukan berkas WebP yang sah`);
  }
  const riffSize = buffer.length - 8;
  if (buffer.readUInt32LE(4) !== riffSize) buffer.writeUInt32LE(riffSize, 4);
  return buffer;
}

/** Encode gambar memakai cwebp (cadangan bila ffmpeg tanpa libwebp). */
async function cwebpEncode(buffer, { quality = 70, size = 512 } = {}) {
  const bin = resolveCwebp();
  if (!bin) throw new Error('cwebp tidak ditemukan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtxzy-cwebp-'));
  const input = path.join(dir, 'input.img');
  const output = path.join(dir, 'output.webp');
  try {
    fs.writeFileSync(input, buffer);
    await runProcess(bin, ['-quiet', '-q', String(quality), '-resize', String(size), '0', '-o', output, input], null, {
      timeout: 60000,
      label: 'cwebp',
    });
    return fs.readFileSync(output);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

const SCALE = 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';

/** Batas keras WhatsApp untuk stiker = 1 MB. Di atas ini pesan pasti gagal. */
export const MAX_STICKER_BYTES = 1024 * 1024;
/** Target aman stiker animasi (WhatsApp lebih rewel untuk yang bergerak). */
export const MAX_ANIMATED_STICKER_BYTES = 500 * 1024;

const NO_WEBP_HINT = () =>
  [
    'Stiker butuh encoder WebP. Pilih salah satu (paling gampang dulu):',
    '• `npm install sharp` — direkomendasikan, tanpa ffmpeg (GIF animasi tetap jalan)',
    `• ffmpeg lengkap dengan libwebp:\n${ffmpegInstallHint({ check: false })}`,
    '• `apt install webp` — menyediakan perintah cwebp (gambar diam saja)',
  ].join('\n');

/** Ukuran sisi stiker WhatsApp. */
const STICKER_SIZE = 512;

/**
 * `sharp` dimuat malas (opsional) — kalau tidak terpasang, pipeline otomatis
 * memakai ffmpeg/cwebp. sharp dipakai lebih dulu karena:
 *   - bisa GIF/WebP animasi -> WebP ANIMASI langsung (tanpa ffmpeg),
 *   - jauh lebih cepat daripada memanggil ffmpeg berulang kali.
 * Ini pendekatan yang sama dengan repo acuan (wa-sticker-formatter memakai sharp).
 */
let sharpModule;
let sharpChecked = false;
export async function loadSharp() {
  if (sharpChecked) return sharpModule;
  sharpChecked = true;
  try {
    const mod = await import('sharp');
    sharpModule = mod.default || mod;
  } catch {
    sharpModule = null;
  }
  return sharpModule;
}

/** Encoder stiker yang tersedia: 'sharp' | 'ffmpeg' | 'cwebp' | null. */
export async function stickerEncoder() {
  if (await loadSharp()) return 'sharp';
  return webpEncoder();
}

/** Latar transparan untuk padding stiker (sharp). */
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

/** Gambar statis -> WebP 512x512 via sharp. */
async function sharpImageToWebp(sharp, buffer) {
  return sharp(buffer, { animated: false })
    .resize(STICKER_SIZE, STICKER_SIZE, { fit: 'contain', background: transparent })
    .webp({ quality: 80, effort: 4 })
    .toBuffer();
}

/**
 * GIF / WebP animasi -> WebP ANIMASI via sharp (tanpa ffmpeg).
 * Mengembalikan `null` kalau input ternyata bukan animasi (biar jalur gambar
 * yang dipakai), dan mengembalikan hasil terkecil kalau semuanya masih besar.
 */
async function sharpAnimatedToWebp(sharp, buffer, { seconds = 10, fps = 15, maxBytes = MAX_ANIMATED_STICKER_BYTES } = {}) {
  const meta = await sharp(buffer, { animated: true }).metadata();
  const pages = Number(meta.pages) || 1;
  if (pages <= 1) return null;

  // Batasi durasi dengan memilih sejumlah frame pertama (fps * detik).
  const maxPages = (sec, rate) => Math.min(pages, Math.max(2, Math.round(sec * rate)));
  const attempts = [
    { size: 512, quality: 60, pages: maxPages(seconds, fps) },
    { size: 512, quality: 45, pages: maxPages(Math.min(seconds, 6), Math.min(fps, 12)) },
    { size: 384, quality: 40, pages: maxPages(Math.min(seconds, 4), Math.min(fps, 10)) },
    { size: 320, quality: 32, pages: maxPages(Math.min(seconds, 3), Math.min(fps, 8)) },
    { size: 256, quality: 26, pages: maxPages(Math.min(seconds, 2), Math.min(fps, 6)) },
  ];

  let smallest = null;
  for (const attempt of attempts) {
    const webp = await sharp(buffer, { animated: true, pages: attempt.pages })
      .resize(attempt.size, attempt.size, { fit: 'contain', background: transparent })
      .webp({ quality: attempt.quality, loop: 0, effort: 4 })
      .toBuffer();
    if (!smallest || webp.length < smallest.length) smallest = webp;
    if (webp.length <= maxBytes) return webp;
  }
  return smallest;
}

/** Gambar (jpg/png/webp) -> stiker webp statis. */
export async function imageToWebp(buffer) {
  const sharp = await loadSharp();
  if (sharp) {
    try {
      return assertWebp(await sharpImageToWebp(sharp, buffer), 'sharp');
    } catch {
      /* jatuh ke ffmpeg/cwebp */
    }
  }

  const encoder = webpEncoder();
  if (encoder === 'cwebp') return assertWebp(await cwebpEncode(buffer), 'cwebp');
  if (encoder !== 'ffmpeg') throw new Error(NO_WEBP_HINT());

  const result = await runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vcodec', 'libwebp',
      '-vf', SCALE,
      '-lossless', '0',
      '-q:v', '70',
      '-preset', 'default',
      '-an',
      '-frames:v', '1',
      '-f', 'webp',
      'pipe:1',
    ],
    buffer,
  );
  return assertWebp(result, 'ffmpeg');
}

/** Susun filter skala untuk ukuran tertentu (padding transparan). */
function scaleFilter(size) {
  return `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
}

/**
 * Video/gif -> stiker webp ANIMASI.
 *
 * WhatsApp menolak stiker lebih dari 1 MB (dan sering rewel di atas ~500 KB),
 * jadi encoding diulang dengan kualitas/ukuran/durasi yang makin kecil sampai
 * muat. Kalau semuanya masih kegedean, yang terkecil tetap dikembalikan —
 * lebih baik animasinya agak kasar daripada gagal terkirim.
 */
export async function videoToWebp(buffer, { seconds = 10, fps = 15, maxBytes = MAX_ANIMATED_STICKER_BYTES } = {}) {
  // 1) sharp: GIF / WebP animasi -> WebP animasi (tanpa ffmpeg).
  //    Kalau inputnya video (mp4/webm), sharp gagal dan kita lanjut ke ffmpeg.
  const sharp = await loadSharp();
  if (sharp) {
    try {
      const animated = await sharpAnimatedToWebp(sharp, buffer, { seconds, fps, maxBytes });
      if (animated) return assertWebp(animated, 'sharp');
    } catch {
      /* lanjut ke jalur ffmpeg */
    }
  }

  const encoder = webpEncoder();
  if (encoder === 'cwebp') {
    throw new Error('Stiker animasi butuh sharp atau ffmpeg dengan libwebp (cwebp hanya untuk gambar diam).');
  }
  if (encoder !== 'ffmpeg') throw new Error(NO_WEBP_HINT());

  const attempts = [
    { fps, size: 512, quality: 60, seconds: Math.min(seconds, 10) },
    { fps: Math.min(fps, 12), size: 512, quality: 50, seconds: Math.min(seconds, 6) },
    { fps: Math.min(fps, 10), size: 384, quality: 42, seconds: Math.min(seconds, 4) },
    { fps: Math.min(fps, 8), size: 320, quality: 35, seconds: Math.min(seconds, 3) },
    { fps: Math.min(fps, 6), size: 256, quality: 28, seconds: Math.min(seconds, 2) },
  ];

  let smallest = null;
  for (const attempt of attempts) {
    const result = await runFfmpeg(
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', 'pipe:0',
        '-vcodec', 'libwebp',
        '-vf', `fps=${attempt.fps},${scaleFilter(attempt.size)}`,
        '-loop', '0',
        '-preset', 'default',
        '-q:v', String(attempt.quality),
        '-an',
        '-t', String(attempt.seconds),
        '-f', 'webp',
        'pipe:1',
      ],
      buffer,
      { timeout: 180000 },
    );
    const webp = assertWebp(result, 'ffmpeg');
    if (!smallest || webp.length < smallest.length) smallest = webp;
    if (webp.length <= maxBytes) break;
  }

  // ffmpeg 5.1 (Debian 12) menulis WebP animasi yang **tidak sah**: libwebp
  // (sharp) dan WhatsApp menolaknya ("corrupt header"). Hasilnya stiker
  // terkirim tapi tidak bisa dibuka. Kalau sharp tersedia, cek hasilnya dan
  // ulangi lewat GIF yang formatnya lebih standar.
  if (sharp && smallest && !(await canDecodeWebp(sharp, smallest))) {
    try {
      const gif = await videoToGif(buffer, { seconds, fps });
      const bridged = await sharpAnimatedToWebp(sharp, gif, { seconds, fps, maxBytes });
      if (bridged) return assertWebp(bridged, 'sharp');
    } catch {
      /* pakai hasil ffmpeg apa adanya */
    }
  }

  return smallest;
}

/** Bisa tidaknya sebuah buffer dibaca sharp (dipakai memvalidasi hasil ffmpeg). */
async function canDecodeWebp(sharp, buffer) {
  try {
    await sharp(buffer, { animated: true }).metadata();
    return true;
  } catch {
    return false;
  }
}

/**
 * Video -> GIF (palet 256 warna, sekali jalan).
 *
 * Dipakai sebagai jembatan saat encoder WebP ffmpeg menghasilkan berkas yang
 * tidak sah: GIF bisa dibaca sharp dengan benar, lalu diubah ke WebP.
 */
export async function videoToGif(buffer, { seconds = 10, fps = 15, size = 512 } = {}) {
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vf',
      `fps=${fps},scale=${size}:${size}:force_original_aspect_ratio=decrease,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer`,
      '-loop', '0',
      '-t', String(Math.max(1, Math.round(seconds))),
      '-f', 'gif',
      'pipe:1',
    ],
    buffer,
    { timeout: 180000 },
  );
}

/**
 * GIF / animasi -> mp4 (H.264) supaya bisa dikirim sebagai **GIF WhatsApp**
 * (`{ video, gifPlayback: true }`). WhatsApp hanya memutar animasi dari berkas
 * video, bukan `.gif` mentah — makanya konversi ini diperlukan. Butuh ffmpeg.
 */
export async function gifToMp4(buffer, { seconds = 10, fps = 15, size = 480 } = {}) {
  if (!hasFfmpeg()) throw new Error('ffmpeg tidak tersedia untuk mengubah GIF menjadi animasi WhatsApp.');
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-t', String(Math.max(1, Math.round(seconds))),
      '-vf', `fps=${fps},scale=${size}:${size}:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '28',
      '-an',
      // Output ke pipe:1 = non-seekable, dan muxer mp4 menolaknya
      // ("muxer does not support non seekable output"). Fragmented MP4
      // (empty_moov) menyimpan moov di awal tiap fragmen sehingga bisa
      // ditulis streaming. `+faststart` tidak bisa dipakai di sini karena
      // minta pass kedua di berkas seekable — pipe bukan seekable.
      '-movflags', 'frag_keyframe+empty_moov',
      '-f', 'mp4',
      'pipe:1',
    ],
    buffer,
    { timeout: 180000 },
  );
}

/** Stiker webp -> png (frame pertama untuk stiker bergerak). */
export async function webpToPng(buffer) {
  // sharp lebih dulu: ffmpeg 5.1 tidak bisa decode WebP animasi, dan PNG
  // sebaiknya tetap membawa transparansi.
  const sharp = await loadSharp();
  if (sharp) {
    try {
      return await sharp(buffer).png().toBuffer();
    } catch {
      /* jatuh ke ffmpeg */
    }
  }

  return runFfmpeg(
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vcodec', 'png', '-f', 'image2pipe', 'pipe:1'],
    buffer,
  );
}

/** Stiker webp -> jpg (frame pertama, latar transparan jadi putih). */
export async function webpToJpeg(buffer, { quality = 90 } = {}) {
  const sharp = await loadSharp();
  if (sharp) {
    try {
      return await sharp(buffer).flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    } catch {
      /* jatuh ke ffmpeg */
    }
  }

  // JPEG tidak punya alpha: tempel gambar di atas kanvas putih.
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-filter_complex', 'color=white[bg];[bg][0:v]scale2ref[bg2][fg];[bg2][fg]overlay=shortest=1',
      '-frames:v', '1',
      '-q:v', '2',
      '-vcodec', 'mjpeg',
      '-f', 'image2pipe',
      'pipe:1',
    ],
    buffer,
  );
}

/** Batas frame saat decode stiker (10 detik @ 15 fps). */
const MAX_STICKER_FRAMES = 150;

/**
 * Stiker webp -> mp4.
 *
 * ffmpeg 5.1 (Debian 12) **tidak bisa men-decode WebP animasi** — decoder
 * nativenya berhenti di frame pertama dengan "Invalid data found when
 * processing input". Jadi frame-nya didecode lewat sharp (libvips) lalu
 * dikirim ke ffmpeg sebagai rawvideo. Jalur ffmpeg langsung tetap dipakai
 * sebagai cadangan kalau sharp tidak terpasang.
 */
export async function webpToMp4(buffer) {
  const sharp = await loadSharp();
  if (sharp) {
    try {
      const meta = await sharp(buffer, { animated: true }).metadata();
      const pages = Math.min(Math.max(Number(meta.pages) || 1, 1), MAX_STICKER_FRAMES);
      const delay = Array.isArray(meta.delay) ? Number(meta.delay[0]) : 0;
      const fps = Math.min(30, Math.max(5, Math.round(1000 / (delay > 0 ? delay : 100))));

      const { data, info } = await sharp(buffer, { animated: true, pages })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const frameHeight = info.pageHeight || info.height;

      return await runFfmpeg(
        [
          '-hide_banner',
          '-loglevel', 'error',
          '-f', 'rawvideo',
          '-pix_fmt', 'rgba',
          '-s', `${info.width}x${frameHeight}`,
          '-r', String(fps),
          '-i', 'pipe:0',
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-pix_fmt', 'yuv420p',
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '28',
          '-an',
          '-movflags', 'frag_keyframe+empty_moov',
          '-f', 'mp4',
          'pipe:1',
        ],
        data,
        { timeout: 180000 },
      );
    } catch {
      /* jatuh ke jalur ffmpeg di bawah */
    }
  }

  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-movflags', 'frag_keyframe+empty_moov',
      '-an',
      '-vcodec', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-f', 'mp4',
      'pipe:1',
    ],
    buffer,
  );
}

/** Media apa pun -> mp3. */
export async function toAudio(buffer) {
  return runFfmpeg(
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ar', '44100', '-ac', '2', '-b:a', '128k', '-f', 'mp3', 'pipe:1'],
    buffer,
  );
}

/** Media apa pun -> voice note (ogg/opus). `seconds` > 0 memotong durasinya. */
export async function toPTT(buffer, { seconds = 0 } = {}) {
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      ...(seconds > 0 ? ['-t', String(seconds)] : []),
      '-vn',
      '-ar', '48000',
      '-ac', '1',
      '-c:a', 'libopus',
      '-b:a', '64k',
      '-f', 'ogg',
      'pipe:1',
    ],
    buffer,
  );
}

/** Gambar statis + audio (atau video) -> mp4. */
export async function toVideo(buffer) {
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-movflags', 'frag_keyframe+empty_moov',
      '-vcodec', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-f', 'mp4',
      'pipe:1',
    ],
    buffer,
  );
}

/**
 * Fourcc kodek video yang umum ada di mp4. `avc1`/`avc3` = H.264, satu-satunya
 * yang bisa diputar WhatsApp; sisanya (AV1/HEVC/VP9) membuat klien menampilkan
 * "something is wrong with the video file".
 */
const MP4_VIDEO_CODECS = ['avc1', 'avc3', 'av01', 'hev1', 'hvc1', 'vp09', 'vp08'];

/** Tebak kodek video dari fourcc mp4 tanpa butuh ffprobe. `null` = tak dikenal. */
export function mp4VideoCodec(buffer) {
  return MP4_VIDEO_CODECS.find((tag) => buffer.includes(Buffer.from(tag, 'latin1'))) || null;
}

/** Transkode video apa pun ke MP4 H.264 + AAC (format yang diterima WhatsApp). */
export async function toWhatsAppVideo(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtxzy-wa-video-'));
  const src = path.join(dir, 'masuk');
  const out = path.join(dir, 'keluar.mp4');
  try {
    fs.writeFileSync(src, buffer);
    await runProcess(
      ffmpegPath(),
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', src,
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart',
        out,
      ],
      null,
      { timeout: 600000, label: 'ffmpeg (video WhatsApp)' },
    );
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Ubah resolusi gambar via ffmpeg (tanpa sharp). */
export async function resizeImage(buffer, width = 512, height = -1) {
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vf', `scale=${width}:${height}`,
      '-f', 'image2pipe',
      '-vcodec', 'png',
      'pipe:1',
    ],
    buffer,
  );
}

/**
 * Tempelkan metadata EXIF (packname/author) ke stiker webp.
 * Memakai node-webpmux; kalau gagal, buffer asli dikembalikan.
 */
export async function addExif(webpBuffer, { packname = '', author = '' } = {}) {
  try {
    const module = await import('node-webpmux');
    const Image = module.default?.Image || module.Image;
    if (!Image) throw new Error('node-webpmux tidak menyediakan Image');

    const json = {
      'sticker-pack-id': randomUUID(),
      'sticker-pack-name': packname,
      'sticker-pack-publisher': author,
      emojis: ['🤖'],
    };
    const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
    const exifHeader = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00,
      0x00, 0x00,
    ]);
    const exif = Buffer.concat([exifHeader, jsonBuffer]);
    exif.writeUIntLE(jsonBuffer.length, 14, 4);

    const image = new Image();
    await image.load(webpBuffer);
    image.exif = exif;
    const result = await image.save(null);
    return Buffer.isBuffer(result) ? result : webpBuffer;
  } catch (err) {
    // Metadata packname/author GAGAL tertanam — stiker tetap terkirim tapi
    // tanpa nama pack. Dulu error ditelan mentah-mentah sehingga packname
    // senyap hilang dan tidak ada yang bisa mendiagnosis (node-webpmux
    // tidak terpasang, buffer korup, dsb). Tetap kirim, tapi beri tahu.
    console.warn(`[media] addExif gagal — packname/author tidak tertanam: ${err?.message || err}`);
    return webpBuffer;
  }
}

/** ─────────────────────────── yt-dlp ─────────────────────────── */

const DEFAULT_YTDLP_PATHS = ['/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp', '/bin/yt-dlp', 'yt-dlp'];

let ytdlpCache;

/**
 * Cari binary yt-dlp: YTDLP_PATH env -> path umum Linux -> PATH -> folder proyek.
 * @returns {{bin: string, version: string}|null}
 */
export function resolveYtDlp(customPath = '', { refresh = false } = {}) {
  if (!refresh && !customPath && ytdlpCache !== undefined) return ytdlpCache;
  const cwd = process.cwd();
  const candidates = [
    customPath,
    process.env.YTDLP_PATH,
    ...DEFAULT_YTDLP_PATHS,
    path.join(cwd, 'yt-dlp'),
    path.join(cwd, 'yt-dlp.exe'),
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      const result = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (result.status === 0) {
        const version = String(result.stdout || '').trim().split(/\r?\n/)[0] || 'unknown';
        const found = { bin, version };
        if (!customPath) ytdlpCache = found;
        return found;
      }
    } catch {
      /* coba kandidat berikutnya */
    }
  }
  if (!customPath) ytdlpCache = null;
  return null;
}

export function hasYtDlp(customPath = '') {
  return Boolean(resolveYtDlp(customPath));
}

/** Pesan bantuan kalau yt-dlp tidak terdeteksi (dipakai plugin downloader). */
export function ytDlpInstallHint(config) {
  const hintPath = config?.ytdlp?.path || process.env.YTDLP_PATH || '/path/ke/yt-dlp';
  return [
    '❌ *yt-dlp tidak ditemukan.*',
    '',
    'Cek dulu di terminal panel:',
    '```yt-dlp --version```',
    'Kalau ada tapi bot tidak menemukannya, set path di `.env`:',
    '```',
    `YTDLP_PATH=${hintPath}`,
    '```',
    'Kalau belum terpasang: `pip install -U yt-dlp` atau `apt install yt-dlp`.',
  ].join('\n');
}

function splitArgs(value = '') {
  return (
    String(value)
      .match(/"[^"]*"|\S+/g)
      ?.map((part) => part.replace(/^"|"$/g, '')) || []
  );
}

/** Argumen tambahan dari env YTDLP_ARGS, mis: --extractor-args "youtube:player_client=android" */
export function ytDlpExtraArgs() {
  return splitArgs(process.env.YTDLP_ARGS || '');
}

/** File cookies (format Netscape) untuk video yang butuh login/verifikasi bot. */
export function ytDlpCookies() {
  return process.env.YTDLP_COOKIES || '';
}

function commonArgs({ cookies = '' } = {}) {
  const args = [
    '--no-warnings',
    '--no-progress',
    '--no-part',
    '--retries', '3',
    '--socket-timeout', '25',
    '--no-mtime',
  ];
  if (cookies) args.push('--cookies', cookies);
  args.push(...ytDlpExtraArgs());
  return args;
}

function hintFromStderr(text = '') {
  if (/sign in to confirm|not a bot|confirm you.?re not a bot/i.test(text)) {
    return 'YouTube meminta verifikasi "bukan bot". Ekspor cookies browser ke file lalu set `YTDLP_COOKIES=/path/cookies.txt`.';
  }
  if (/age-restricted|confirm your age/i.test(text)) return 'Video dibatasi umur — butuh cookies.';
  if (/private video|members-only|join this channel/i.test(text)) return 'Video privat / khusus member.';
  if (/video unavailable|has been removed|deleted/i.test(text)) return 'Video tidak tersedia atau sudah dihapus.';
  if (/ffmpeg (is )?not installed|ffmpeg not found|postprocessing/i.test(text)) {
    return 'Butuh ffmpeg untuk menggabungkan video+audio. Pasang ffmpeg di server, atau biarkan bot memakai format progressive (tanpa merge).';
  }
  if (/requested format is not available/i.test(text)) {
    return [
      'Format yang diminta tidak tersedia untuk video ini.',
      'Video YouTube modern biasanya menyediakan video & audio terpisah, sehingga butuh ffmpeg untuk digabung.',
      'Pasang ffmpeg, atau turunkan `YTDLP_MAX_HEIGHT` (mis. 480).',
    ].join(' ');
  }
  if (/unable to download webpage|getaddrinfo|network|timed out|ssl/i.test(text)) {
    return 'Server gagal menjangkau YouTube (jaringan/DNS/SSL). Cek koneksi panel.';
  }
  return '';
}

/** Pilih file hasil unduhan yt-dlp (abaikan file sementara .part/.ytdl). */
export function pickDownloadedFile(files = []) {
  const candidates = files
    .filter((file) => !/\.(part|ytdl|temp)$/i.test(file))
    .filter((file) => !file.startsWith('.'));
  if (!candidates.length) return null;
  // yt-dlp menulis satu file utama; kalau ada beberapa (mis. thumbnail), pilih yang terbesar.
  return candidates.length === 1 ? candidates[0] : candidates.sort((a, b) => b.length - a.length)[0];
}

function lastLines(text = '', count = 3) {
  return String(text).trim().split(/\r?\n/).filter(Boolean).slice(-count).join(' | ');
}

/** Jalankan yt-dlp dan kembalikan stdout sebagai Buffer. */
function runYtDlp(args, { timeout = 180000, customPath = '' } = {}) {
  const resolved = resolveYtDlp(customPath);
  if (!resolved) return Promise.reject(new Error('yt-dlp tidak ditemukan'));

  return new Promise((resolve, reject) => {
    const child = spawn(resolved.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`yt-dlp timeout setelah ${Math.round(timeout / 1000)}s`));
    }, timeout);
    timer.unref?.();

    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`yt-dlp tidak bisa dijalankan: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const errorText = Buffer.concat(stderr).toString('utf8');
      if (code !== 0) {
        const hint = hintFromStderr(errorText);
        reject(new Error(`yt-dlp gagal (kode ${code}): ${lastLines(errorText) || 'tanpa detail'}${hint ? `\n💡 ${hint}` : ''}`));
        return;
      }
      resolve({ stdout: Buffer.concat(stdout), stderr: errorText, bin: resolved.bin, version: resolved.version });
    });
  });
}

/**
 * Ambil metadata video tanpa mengunduh (judul, durasi, ukuran).
 * @returns {Promise<{title?: string, duration?: number, uploader?: string, filesize?: number, isLive?: boolean}>}
 */
export async function ytDlpInfo(url, { timeout = 60000, customPath = '' } = {}) {
  const { stdout } = await runYtDlp([...commonArgs({ cookies: ytDlpCookies() }), '--no-playlist', '--dump-single-json', '--skip-download', url], {
    timeout,
    customPath,
  });
  const text = stdout.toString('utf8').trim();
  const line = text.split(/\r?\n/).filter(Boolean).pop();
  if (!line) throw new Error('yt-dlp tidak memberi metadata (video mungkin dibatasi).');
  const json = JSON.parse(line);
  return {
    title: json.title,
    duration: json.duration,
    uploader: json.uploader || json.channel,
    filesize: json.filesize || json.filesize_approx,
    isLive: Boolean(json.is_live),
  };
}

/**
 * Unduh media ke Buffer (berbasis file sementara, file dihapus otomatis).
 *
 * Kenapa file dan bukan stdout (`-o -`)?
 *  - video modern sering hanya punya format terpisah (video & audio), sehingga
 *    butuh merge — dan merge hanya bisa dilakukan ke file;
 *  - kalau ffmpeg tersedia, audio bisa langsung dikonversi ke mp3 oleh yt-dlp;
 *  - output ke stdout terbatas pada satu stream mentah tanpa post-processing.
 *
 * Selector menyesuaikan ketersediaan ffmpeg:
 *  - ffmpeg ada   : `bv*+ba` (merge ke mp4) dengan cadangan progressive.
 *  - ffmpeg tidak : hanya format progressive (`b`) supaya tidak butuh merge.
 */
/**
 * Inti unduhan yt-dlp. Mengembalikan SEMUA berkas hasil unduhan (biasanya 1;
 * tweet X dengan beberapa video bisa lebih).
 */
async function downloadWithYtDlp(
  url,
  { format = 'audio', customPath = '', height = 720, maxDuration = 0, timeout = 300000, checkDuration = true, playlist = false, maxItems = 10 } = {},
) {
  // Batas durasi hanya untuk unduhan tunggal: metadata playlist tidak punya
  // durasi gabungan. Video X memang pendek; sisanya dijaga batas ukuran upload.
  if (checkDuration && maxDuration && !playlist) {
    const info = await ytDlpInfo(url, { customPath }).catch(() => null);
    if (info?.duration && info.duration > maxDuration) {
      throw new Error(
        `Durasi video ${Math.round(info.duration)}s melebihi batas ${maxDuration}s.\n💡 Ubah lewat env ` +
          '`YTDLP_MAX_DURATION` kalau perlu.',
      );
    }
  }

  const ffmpegReady = hasFfmpeg();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtxzy-ytdlp-'));
  const template = path.join(workDir, playlist ? 'media-%(autonumber)03d.%(ext)s' : 'media.%(ext)s');

  const args = [...commonArgs({ cookies: ytDlpCookies() })];
  if (!playlist) args.push('--no-playlist');
  else if (maxItems) args.push('--playlist-end', String(maxItems));
  if (format === 'audio') {
    if (ffmpegReady) args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3');
    else args.push('-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best');
  } else {
    // Utamakan H.264 (avc1): WhatsApp tidak bisa memutar AV1/HEVC/VP9.
    // Kalau sumbernya hanya AV1, hasilnya ditranskode setelah unduh.
    args.push(
      '-f',
      ffmpegReady
        ? `bv*[ext=mp4][vcodec^=avc1][height<=${height}]+ba[ext=m4a]/bv*[ext=mp4][height<=${height}]+ba[ext=m4a]/b[ext=mp4][height<=${height}]/bv*[height<=${height}]+ba/b[height<=${height}]/b`
        : `b[ext=mp4][height<=${height}]/b[height<=${height}]/b`,
    );
    if (ffmpegReady) args.push('--merge-output-format', 'mp4');
  }
  args.push('-o', template, url);

  try {
    await runYtDlp(args, { timeout, customPath });
    const files = fs
      .readdirSync(workDir)
      .filter((file) => !/\.(part|ytdl|temp)$/i.test(file) && !file.startsWith('.'))
      .sort();
    if (!files.length) throw new Error('yt-dlp selesai tetapi tidak ada file hasil unduhan.');

    const out = [];
    for (const name of files) {
      let buffer = fs.readFileSync(path.join(workDir, name));
      if (!buffer.length) throw new Error('File hasil unduhan kosong.');

      if (format !== 'audio') {
        const codec = mp4VideoCodec(buffer);
        if (codec && !codec.startsWith('avc')) {
          if (!ffmpegReady) {
            throw new Error(
              `Video ini berkodek ${codec}, yang tidak bisa diputar WhatsApp (butuh H.264).\n` +
                'Pasang ffmpeg supaya bot bisa mengonversinya otomatis:\n' +
                ffmpegInstallHint(),
            );
          }
          buffer = await toWhatsAppVideo(buffer);
        }
      }
      out.push(buffer);
    }
    return out;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** Unduh satu media (audio/video) dan kembalikan buffernya. */
export async function ytDlpDownload(url, { ...opts } = {}) {
  const [buffer] = await downloadWithYtDlp(url, { ...opts, playlist: false });
  return buffer;
}

/** Unduh SEMUA media dalam satu URL (mis. beberapa video dalam satu tweet X). */
export async function ytDlpDownloadAll(url, { ...opts } = {}) {
  return downloadWithYtDlp(url, { ...opts, playlist: true });
}

export default {
  hasFfmpeg,
  hasYtDlp,
  resolveYtDlp,
  ytDlpInstallHint,
  ytDlpInfo,
  pickDownloadedFile,
  imageToWebp,
  videoToGif,
  videoToWebp,
  gifToMp4,
  loadSharp,
  stickerEncoder,
  MAX_STICKER_BYTES,
  MAX_ANIMATED_STICKER_BYTES,
  webpToJpeg,
  webpToPng,
  webpToMp4,
  toAudio,
  toPTT,
  toVideo,
  toWhatsAppVideo,
  mp4VideoCodec,
  resizeImage,
  addExif,
  ytDlpDownload,
  ytDlpDownloadAll,
  runFfmpeg,
  runProcess,
  webpEncoder,
  resolveCwebp,
  resolveBinary,
  isAnimatedWebp,
  isGif,
  detectMediaKind,
  hasDrawtext,
  resolveFont,
  escapeDrawtext,
  wrapMemeText,
  buildMemeFilter,
  drawMemeText,
  ffmpegInstallHint,
};
