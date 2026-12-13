/**
 * Deteksi audio stiker "moam" / desah.
 *
 * Sumber data: delapan profil referensi (chromaprint fingerprint + amplop
 * RMS) dari kode yang diberikan owner. Dua jalur deteksi:
 *   1. fingerprint — paling spesifik, butuh binary `fpcalc` (chromaprint);
 *   2. akustik umum — pakai PCM dari ffmpeg saja, dipakai kalau `fpcalc`
 *      tidak terpasang atau tidak ada profil yang cocok.
 *
 * Tidak menambal protobuf di sini: `lib/sticker-audio.js` sudah membaca field
 * 26 (`StickerMessage.audioMessage`). Modul ini murni menerima Buffer audio
 * dan tidak tahu apa-apa soal WhatsApp.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import pb from 'protobufjs/minimal.js';
import { proto } from '@whiskeysockets/baileys';
import { runFfmpeg, runProcess } from './media.js';

const Reader = pb.Reader || pb.default?.Reader;

export const REF_FINGERPRINT = [
	572766267, 572692521, 845318185, 853985325, 887373829, 878969092,
	874906368, 874914355, 342762018, 351221346, 346820322, 363597730,
	112133506, 111543426, 116720771, 108293296, 108325344, 242543072,
	242526688, 251039488, 245794560, 1320059649, 1303085826, 1219273506,
	1487709986
];

export const REF_ENVELOPE = [
	0.0014, 0.5906, 0.7743, 0.8082, 0.7797, 0.732, 0.5148, 0.7139,
	0.498, 0.7571, 0.7696, 0.6306, 0.4568, 0.7225, 0.591, 0.8148,
	0.7129, 0.3957, 0.6274, 0.4973, 0.7776, 0.7433, 0.5635, 0.3023,
	0.1979, 0.7684, 0.766, 0.5299, 0.3328, 0.2681, 0.6052, 0.6647
];

export const REF_FINGERPRINT_2 = [
	1165937735, 1165675717, 1163496836, 1163431828, 1197061796, 1465623204,
	1465574020, 1195971204, 1196163829, 1204572454, 1468801062, 1474043942,
	1197219878, 1165894662, 1161714694, 1149160454, 1165937751, 1165937861,
	1163644100, 1163431300, 1196986020, 1197192868, 1465574036, 1197175428,
	1196163797, 1204573030, 1200386342, 1474043942, 1474043942, 1199514630,
	1165894662, 1165937670, 1165921302, 1165937735, 1163644101, 1163496836,
	1163431860, 1205450404, 1474011812, 1465606788, 1195971204, 1204568823,
	1204572454, 1201414182, 1474043942, 1197220902, 1098787846, 1094588422
];

export const REF_ENVELOPE_2 = [
	0.4766, 0.8147, 0.6142, 0.5281, 0.7214, 0.856, 0.4776, 0.5558, 0.7673,
	0.8385, 0.4986, 0.5066, 0.7735, 0.8228, 0.4932, 0.5863, 0.8365, 0.6575,
	0.5655, 0.6937, 0.8227, 0.607, 0.6702, 0.5565, 0.8464, 0.5803, 0.526,
	0.7638, 0.8493, 0.4605, 0.6046, 0.7757, 0.7966, 0.5728, 0.4932, 0.7993,
	0.7724, 0.5564, 0.5827, 0.8448, 0.6093, 0.5342, 0.7365, 0.5943
];

export const REF_FINGERPRINT_3 = [
	3332940074, 3601440810, 3735729198, 3735727142, 3731530790, 3660166162,
	1512673299, 1529511937, 1480257537, 1478107137, 404370801, 406462177,
	477760179, 485165730, 480971442, 480975491, 531310211, 514327171,
	246170257
];

export const REF_ENVELOPE_3 = [
	0, 0.0937, 0.5217, 0.5202, 0.4902, 0.1158, 0.6263, 0.2472, 0.5322, 0.4862,
	0.6561, 0.4186, 0.5504, 0.104, 0.4607, 0.7022, 0.1982, 0.6135, 0.2167,
	0.5509, 0.5438, 0.4662, 0.2838, 0.6778
];

export const REF_FINGERPRINT_4 = [
	3538270512, 3555180305, 3555171841, 3538327041, 3546740243, 2472965907,
	2204513571, 2204505379, 2280525091, 2516536609, 2514341201, 2514352961,
	2514480067, 2513939331, 3520437907, 3512000434, 3507773330, 3507959186,
	3507893394, 3507630242, 3511816355, 3520151713, 3522220128, 3554714640,
	3554977040, 3538202384, 3554983444, 3555171861, 3555120663, 2472953394,
	2440971826, 2508080930, 2508080482, 2497563875, 2497497331, 2497051073,
	2430052801, 2430053249, 2437414529, 2433056387, 3540268690, 3524605858,
	3524732322, 3528925602, 3539407011, 3551985793, 3551871168, 3522486272,
	3522208816, 3522477364, 3556031796, 3556224789, 3556175639, 3530977046,
	2188787478, 2205552438, 2205552422, 2438940007, 2447164791
];

export const REF_ENVELOPE_4 = [
	0.0534, 0.0569, 0.0375, 0.4087, 0.6218, 0.5852, 0.5163, 0.4305, 0.4337, 0.4124,
	0.4362, 0.406, 0.5722, 0.2992, 0.4187, 0.359, 0.3735, 0.3204, 0.3939, 0.3033,
	0.6145, 0.6153, 0.5577, 0.4926, 0.422, 0.4363, 0.4804, 0.3843, 0.4485, 0.4827,
	0.2663, 0.3718, 0.3546, 0.3614, 0.3841, 0.3173, 0.2899, 0.6508, 0.6383, 0.5175,
	0.4896, 0.3982, 0.4302, 0.4715, 0.3595, 0.5513, 0.4062, 0.2601, 0.4235, 0.3267,
	0.3392, 0.3023, 0.4694, 0.2922, 0.7221, 0.6282
];

export const REF_FINGERPRINT_5 = [
	1953305186, 1961636450, 2091662950, 2091657734, 2108647686, 2108606471,
	2142226503, 2129169487, 2120782159, 2116608861, 2134430236, 2101035548,
	2084176684, 2088441132, 1484269613, 1492789294, 1488586766, 1488586766,
	1572358406, 1610139462, 1320735302, 1320784582, 1320846021, 1320850384,
	1269552096, 1265165152, 1227614048, 1210764096, 1479199552, 1496009553,
	1579764081, 1579767027, 375967955, 375976003, 376033351, 511365127,
	494522423, 477652005, 1551591205, 1417299517, 1425670780, 1358496332,
	1356350025, 1892210251, 1888000634, 4036664170, 4036671850, 1958260602,
	1961403978, 1416151626, 1411924570, 1428771421, 2116973148, 2117008876,
	2121267428, 2125446372, 2125370560, 2125369536, 2125369536
];

export const REF_ENVELOPE_5 = [
	0.1419, 0.2018, 0.2172, 0.2376, 0.0499, 0.0106, 0.1648, 0.2331, 0.2277, 0.2182,
	0.2539, 0.2541, 0.0441, 0.0276, 0.2224, 0.1796, 0.1979, 0.2273, 0.2714, 0.256,
	0.0375, 0.0141, 0.2379, 0.2359, 0.224, 0.2549, 0.2271, 0.2214, 0.0427, 0.013,
	0.1935, 0.2285, 0.2251, 0.2667, 0.2871, 0.0724, 0.1589, 0.2511, 0.321, 0.2581,
	0.1323, 0.0144, 0.2405, 0.2817, 0.2578, 0.262, 0.2563, 0.0386, 0.0438, 0.3358,
	0.2638, 0.164, 0.111, 0.0627, 0.0001, 0
];

export const REF_FINGERPRINT_6 = [
	1706356485, 1738859847, 2011489351, 2137191747, 2099430947, 2082883107,
	2083984931, 2083796499, 2081432066, 2083529250, 2087723042, 2092307490,
	2124827714, 2124859459, 2125367363, 2126354691, 1589423153, 1587323939,
	2123669539, 4266958887, 4265443366, 4148085886, 4113190302, 1965711294,
	1961525167, 2091394477, 2091394476, 2095850884, 2083794308, 2083934181,
	2083966565, 2096549429, 1840574215, 1738859847, 2145707075, 2132997443,
	2099431011, 2082883107, 2083853859, 2083534355, 2081432067, 2081432354,
	2087723042, 1572213858, 2124827714, 2125383875, 2125367363, 1589483779,
	1589423155, 1587323939, 2124193827, 4269056038, 4265443366, 4148085854,
	4113190302, 1965711295, 1961525165, 1957176749, 2091656636, 4243334532,
	2082745748, 2083934180, 2083966565, 2096619061, 1705305351, 1738843207,
	1743103043, 1730581827, 3844509217, 3978724897, 3962953249
];

export const REF_ENVELOPE_6 = [
	0.1593, 0.5591, 0.8512, 0.6493, 0.7456, 0.4854, 0.4772, 0.8691, 0.7484, 0.4945,
	0.7816, 0.729, 0.8395, 0.8792, 0.8585, 0.7695, 0.6881, 0.2733, 0.7809, 0.867,
	0.7494, 0.5769, 0.5136, 0.4824, 0.8869, 0.7422, 0.7114, 0.5346, 0.3134, 0.858,
	0.7944, 0.5454, 0.7467, 0.6892, 0.841, 0.8674, 0.855, 0.8134, 0.7009, 0.3474,
	0.7035, 0.8588, 0.7657, 0.6546, 0.5086, 0.3578, 0.87, 0.8183, 0.6715, 0.5942,
	0.2941, 0.798, 0.8286, 0.5963, 0.6932, 0.6593, 0.8417, 0.6385, 0.0079, 0.0003,
	0, 0, 0, 0
];

export const REF_FINGERPRINT_7 = [
	1108701189, 1108807943, 1177961287, 1207845510, 1170096806, 1153066662,
	3300486070, 3300395910, 3296463830, 3292277734, 3309055870, 3342608222,
	3342803326, 3482804526, 2408898926, 2407850095, 2340725047, 2340721975,
	2340914965, 2342424084, 2329849396, 2591796772, 2587397668, 2587395636,
	2586412340, 3123348844, 3123291628, 3123242956, 4163595916, 4167708303,
	4176101054, 4176086702, 4234675118, 4230492330, 4230488218, 4235732154,
	1570514106, 1603019914, 1468802186, 93134986, 76444042, 77513163,
	77578525, 1157416237, 204004397, 204007469, 204105740, 136996876,
	157952012, 183109900, 183373628, 174392868, 171188836, 170926756,
	168829612, 167797676, 436265900, 524345773, 490771879, 532788659,
	356627891, 339916179, 339934083, 273873811, 274754483, 283143139,
	333470195, 39996690, 39993602, 56774914, 123749682, 123790626,
	98626850, 78429474, 128562486, 111841558, 111841542, 128614663,
	128488884
];

export const REF_ENVELOPE_7 = [
	0.0023, 0.1503, 0.1576, 0.1841, 0.0855, 0.0802, 0.0886, 0.0727,
	0.0677, 0.2938, 0.7005, 0.5127, 0.466, 0.7034, 0.6518, 0.5294,
	0.6962, 0.7311, 0.6231, 0.7537, 0.4103, 0.2583, 0.7283, 0.4253,
	0.1891, 0.6702, 0.7474, 0.4025, 0.2245, 0.7406, 0.6016, 0.5356,
	0.2801, 0.7197, 0.7133, 0.7523, 0.6541, 0.5764, 0.3508, 0.75,
	0.7889, 0.5824, 0.1952, 0.4516, 0.8118, 0.7935, 0.2737, 0.1918,
	0.787, 0.8464, 0.3234, 0.2526, 0.2153, 0.7212, 0.8567, 0.754,
	0.2636, 0.192, 0.3859, 0.8194, 0.8258, 0.6642, 0.7547, 0.3913,
	0.8034, 0.8475, 0.4264, 0.1177, 0.1164
];

export const REF_FINGERPRINT_8 = [
	857778233, 589412411, 572766250, 572692522, 1650886698, 1659276346,
	1659207690, 1668136971, 539901963, 539894313, 539894317, 539967021,
	543689253, 552077861, 614993701, 614993175, 631770119, 631782415,
	632031311
];

export const REF_ENVELOPE_8 = [
	0.0008, 0.0013, 0.6239, 0.7878, 0.8479, 0.8396, 0.7825, 0.6009,
	0.7107, 0.6882, 0.766, 0.8203, 0.6092
];

export const REFERENCE_PROFILES = [
	{
		id: 'alexis_texas_gemidos',
		name: 'Desah Sample 1 (Alexis Texas / Gemidos Troll)',
		fingerprint: REF_FINGERPRINT,
		envelope: REF_ENVELOPE,
		durationMin: 2.0,
		durationMax: 8.5
	},
	{
		id: 'moan_prank_variant_2',
		name: 'Desah Sample 2 (Variant 2 / 9s)',
		fingerprint: REF_FINGERPRINT_2,
		envelope: REF_ENVELOPE_2,
		durationMin: 2.5,
		durationMax: 15.0
	},
	{
		id: 'moan_prank_variant_3',
		name: 'Desah Sample 3 (Variant 3 / 4.4s)',
		fingerprint: REF_FINGERPRINT_3,
		envelope: REF_ENVELOPE_3,
		durationMin: 2.0,
		durationMax: 8.0
	},
	{
		id: 'moan_prank_variant_5',
		name: 'Desah Sample 5 (Variant 5 / 10s B)',
		fingerprint: REF_FINGERPRINT_5,
		envelope: REF_ENVELOPE_5,
		durationMin: 2.5,
		durationMax: 15.0
	},
	{
		id: 'moan_prank_variant_6',
		name: 'Desah Sample 6 (Variant 6 / 11.5s)',
		fingerprint: REF_FINGERPRINT_6,
		envelope: REF_ENVELOPE_6,
		durationMin: 2.5,
		durationMax: 16.0
	},
	{
		id: 'moan_prank_variant_7',
		name: 'Desah Sample 7 (Variant 7 / 12.4s)',
		fingerprint: REF_FINGERPRINT_7,
		envelope: REF_ENVELOPE_7,
		durationMin: 3.0,
		durationMax: 18.0
	},
	{
		id: 'moan_prank_variant_8',
		name: 'Desah Sample 8 (Variant 8 / 2.5s)',
		fingerprint: REF_FINGERPRINT_8,
		envelope: REF_ENVELOPE_8,
		durationMin: 1.5,
		durationMax: 5.5
	}
];

/**
 * Stiker bersuara kiriman terbaru tidak lagi memakai `StickerMessage.audioMessage`
 * (field 26), tapi `Message.audioStickerMessage` (field 134) di dalam
 * `FutureProofMessage`. Baileys yang dipakai bot tidak punya field itu, jadi
 * pesannya tiba hanya sebagai `messageContextInfo` dan dibuang handler sebelum
 * plugin mana pun berjalan.
 *
 * Patch decoder Message: setelah decode biasa, pindai ulang byte pesan untuk
 * field 134 lalu normalisasi hasilnya menjadi `stickerMessage` biasa. Dengan
 * begitu serializer, filter media, dan guard melihat stiker seperti biasa.
 */
export function patchFutureProofSticker() {
  const Msg = proto?.Message;
  if (!Msg || Msg.__moamFutureProofPatched) return false;

  const prevDecode = Msg.decode;
  Msg.decode = function decodeWithAudioSticker(reader, length, end, depth) {
    // Depth > 0 = decode bersarang; jangan patch ulang di sini.
    if ((depth || 0) > 0) return prevDecode.call(this, reader, length, end, depth);

    const raw = reader instanceof Uint8Array ? reader : reader?.buf || null;
    const start = reader?.pos || 0;
    const msg = prevDecode.call(this, reader, length, end, depth);
    if (!raw || !Reader || msg?.audioStickerMessage || msg?.stickerMessage) return msg;

    try {
      const scan = Reader.create(raw);
      scan.pos = start;
      const limit = length === undefined ? scan.len : start + length;

      while (scan.pos < limit) {
        const tag = scan.uint32();
        const fieldNo = tag >>> 3;
        const wire = tag & 7;

        if (fieldNo === 134 && wire === 2) {
          const innerLen = scan.uint32();
          const innerStart = scan.pos;
          scan.pos += innerLen;
          const innerBuf = raw.subarray(innerStart, innerStart + innerLen);
          if (innerBuf.length) {
            // Field ini belum dikenal Baileys: FutureProofMessage bawaan bisa
            // tidak punya field sama sekali. Coba beberapa pembaca sampai ada
            // yang menghasilkan isi; decoder StickerMessage yang sudah ditambal
            // lib/sticker-audio.js ikut membaca field 26 di dalamnya.
            let inner = null;
            for (const decode of [
              () => Msg.FutureProofMessage?.decode?.(Reader.create(innerBuf)),
              () => Msg.StickerMessage?.decode?.(Reader.create(innerBuf)),
              () => Msg.decode(Reader.create(innerBuf), undefined, undefined, 1),
            ]) {
              try {
                const value = decode();
                if (value && Object.keys(value).length) { inner = value; break; }
              } catch { /* coba pembaca berikutnya */ }
            }

            const sticker = inner?.stickerMessage || inner?.message?.stickerMessage || inner;
            const audio = sticker?.audioMessage || inner?.audioMessage || sticker?.['26'];
            if (sticker && (audio || sticker.url || sticker.height !== undefined)) {
              msg.stickerMessage = sticker;
              if (audio) msg.stickerMessage.audioMessage = audio;
              msg.audioStickerMessage = inner;
            }
          }
          break;
        }

        scan.skipType(wire);
      }
    } catch {
      // Byte rusak / field tidak dikenal — pesan tetap dikembalikan apa adanya.
    }

    return msg;
  };

  Msg.__moamFutureProofPatched = true;
  return true;
}

patchFutureProofSticker();

const RESULT_CACHE = new Map();
const CACHE_MAX_SIZE = 500;
const CACHE_TTL_MS = 60 * 60 * 1000;

/** Kosongkan cache hasil (dipakai test). */
export function resetCache() {
	RESULT_CACHE.clear();
}

function fpcalcPath() {
	return process.env.FPCALC_PATH || 'fpcalc';
}

let fpcalcCached;
/** Apakah binary fpcalc (chromaprint) bisa dijalankan? */
export function hasFpcalc() {
	if (fpcalcCached !== undefined) return fpcalcCached;
	try {
		fpcalcCached = spawnSync(fpcalcPath(), ['-version'], { stdio: 'ignore' }).status === 0;
	} catch {
		fpcalcCached = false;
	}
	return fpcalcCached;
}

function bitCount32(n) {
	n = n - ((n >>> 1) & 0x55555555);
	n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
	return (((n + (n >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
}

/** Kesamaan fingerprint dengan pergeseran frame terbaik. */
export function computeHammingSimilarity(f1, f2) {
	if (!f1 || !f2 || !f1.length || !f2.length) return 0;

	let bestSim = 0;
	const l1 = f1.length;
	const l2 = f2.length;
	const minOverlap = 8;

	if (l1 < minOverlap || l2 < minOverlap) return 0;

	for (let offset = -l1 + minOverlap; offset <= l2 - minOverlap; offset++) {
		let matchBits = 0;
		let totalBits = 0;

		for (let i = 0; i < l1; i++) {
			const j = i + offset;
			if (j >= 0 && j < l2) {
				const xor = (f1[i] ^ f2[j]) >>> 0;
				matchBits += 32 - bitCount32(xor);
				totalBits += 32;
			}
		}

		if (totalBits >= 32 * minOverlap) {
			const sim = matchBits / totalBits;
			if (sim > bestSim) bestSim = sim;
		}
	}

	return bestSim;
}

/** Korelasi amplop RMS dengan pergeseran terbaik. */
export function computeSlidingEnvCorr(targetEnv, refEnv) {
	if (!targetEnv || !refEnv || targetEnv.length < 8 || refEnv.length < 8) return 0;

	let best = 0;
	const tLen = targetEnv.length;
	const rLen = refEnv.length;

	if (tLen <= rLen) {
		for (let offset = 0; offset <= rLen - tLen; offset++) {
			let sX = 0, sY = 0, sXY = 0, sX2 = 0, sY2 = 0;
			for (let i = 0; i < tLen; i++) {
				const x = targetEnv[i], y = refEnv[offset + i];
				sX += x; sY += y; sXY += x * y; sX2 += x * x; sY2 += y * y;
			}
			const num = (tLen * sXY) - (sX * sY);
			const den = Math.sqrt((tLen * sX2 - sX * sX) * (tLen * sY2 - sY * sY));
			const c = den === 0 ? 0 : Math.max(0, num / den);
			if (c > best) best = c;
		}
	} else {
		for (let offset = 0; offset <= tLen - rLen; offset++) {
			let sX = 0, sY = 0, sXY = 0, sX2 = 0, sY2 = 0;
			for (let i = 0; i < rLen; i++) {
				const x = targetEnv[offset + i], y = refEnv[i];
				sX += x; sY += y; sXY += x * y; sX2 += x * x; sY2 += y * y;
			}
			const num = (rLen * sXY) - (sX * sY);
			const den = Math.sqrt((rLen * sX2 - sX * sX) * (rLen * sY2 - sY * sY));
			const c = den === 0 ? 0 : Math.max(0, num / den);
			if (c > best) best = c;
		}
	}

	return best;
}

/** Fingerprint chromaprint: ffmpeg -> WAV 5 detik -> fpcalc -raw. */
export async function extractFingerprint(buffer) {
	try {
		const wav = await runFfmpeg(
			['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-af', 'apad=whole_dur=5', '-f', 'wav', 'pipe:1'],
			buffer,
			{ timeout: 15000 },
		);
		const out = await runProcess(fpcalcPath(), ['-raw', '-'], wav, { label: 'fpcalc', timeout: 10000 });
		for (const line of out.toString('utf8').split('\n')) {
			if (line.startsWith('FINGERPRINT=')) {
				return line.slice(12).split(',').map(Number).filter(Number.isFinite);
			}
		}
	} catch {
		// fpcalc tidak ada / ffmpeg gagal — jalur fingerprint dilewati.
	}
	return [];
}

/** Fiturn PCM mono 8 kHz: durasi, RMS, peak, amplop per ~0.18 detik, rasio vokal. */
export async function extractPcmFeatures(buffer) {
	const empty = { duration: 0, rms: 0, peak: 0, targetEnv: new Float32Array(0), vocalRatio: 0 };
	try {
		const raw = await runFfmpeg(
			['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
			buffer,
			{ timeout: 15000 },
		);

		if (raw.length < 800) return empty;

		const n = Math.floor(raw.length / 2);
		const samples = new Float32Array(n);
		let sumSq = 0;
		let peak = 0;

		for (let i = 0; i < n; i++) {
			const s = raw.readInt16LE(i * 2) / 32768;
			samples[i] = s;
			const a = Math.abs(s);
			if (a > peak) peak = a;
			sumSq += s * s;
		}

		const rms = Math.sqrt(sumSq / n);
		const duration = n / 8000;
		const binSamples = 1425;
		const targetBins = Math.max(4, Math.floor(n / binSamples));
		const targetEnv = new Float32Array(targetBins);

		for (let b = 0; b < targetBins; b++) {
			let bSum = 0;
			const bStart = b * binSamples;
			const bEnd = Math.min(n, bStart + binSamples);
			for (let k = bStart; k < bEnd; k++) bSum += samples[k] * samples[k];
			const len = bEnd - bStart;
			targetEnv[b] = len > 0 ? Math.sqrt(bSum / len) : 0;
		}

		let vocalEnergy = 0;
		for (let i = 2; i < n; i++) {
			const diff = samples[i] - samples[i - 2];
			vocalEnergy += diff * diff;
		}

		const totalEnergy = sumSq || 1;
		const vocalRatio = Math.min(1, Math.max(0, (vocalEnergy / totalEnergy) * 0.9));

		return { duration, rms, peak, targetEnv, vocalRatio };
	} catch {
		return empty;
	}
}

/** Deteksi akustik umum — cadangan saat fingerprint tidak tersedia/cocok. */
export function detectGenericMoanAcoustics(pcm) {
	const { duration, rms, targetEnv, vocalRatio } = pcm;

	if (duration < 3.0 || rms < 0.28 || vocalRatio < 0.65) return { isMoan: false, score: 0 };
	if (!targetEnv || targetEnv.length < 12) return { isMoan: false, score: 0 };

	let peaks = 0;
	let min = 1;
	let max = 0;

	for (let i = 1; i < targetEnv.length - 1; i++) {
		const prev = targetEnv[i - 1];
		const cur = targetEnv[i];
		const next = targetEnv[i + 1];
		if (cur > max) max = cur;
		if (cur < min) min = cur;
		if (cur > 0.40 && cur >= prev && cur >= next && (cur - prev > 0.08 || cur - next > 0.08)) peaks++;
	}

	const peakRate = peaks / (targetEnv.length * 0.178);
	const dynRange = max - min;

	if (peakRate >= 0.60 && dynRange >= 0.45) {
		const score = Math.min(1, 0.5 + peakRate * 0.2 + dynRange * 0.2 + vocalRatio * 0.1);
		return { isMoan: score >= 0.75, score, details: { peakRate, dynRange, vocalRatio, rms } };
	}

	return { isMoan: false, score: 0 };
}

function emptyResult(threshold, details = {}) {
	return {
		isMoan: false,
		confidence: 0,
		threshold,
		matchedProfile: null,
		source: null,
		scores: { fpSimilarity: 0, envelopeCorrelation: 0, durationScore: 0, vocalRatio: 0 },
		details,
		fromCache: false,
	};
}

/**
 * Periksa satu buffer audio.
 * @returns {{isMoan: boolean, confidence: number, threshold: number,
 *   matchedProfile: string|null, source: string|null, scores: object,
 *   details: object, fromCache: boolean}}
 */
export async function detectMoan(audioBuffer, options = {}) {
	const threshold = typeof options.threshold === 'number' ? options.threshold : 0.70;

	if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length < 500) {
		return emptyResult(threshold);
	}

	const hash = crypto.createHash('sha256').update(audioBuffer).digest('hex');
	const cached = RESULT_CACHE.get(hash);
	if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
		return { ...cached.result, isMoan: cached.result.confidence >= threshold, fromCache: true };
	}

	const pcm = await extractPcmFeatures(audioBuffer);
	const { duration, rms, peak, targetEnv, vocalRatio } = pcm;

	if (duration < 1.5 || rms < 0.005) {
		return emptyResult(threshold, { duration, rms, peak, fpLength: 0 });
	}

	let bestConf = 0;
	let bestProfile = null;
	let bestScores = null;

	if (hasFpcalc()) {
		const rawFp = await extractFingerprint(audioBuffer);
		const maxFrames = Math.min(rawFp.length, Math.ceil(duration * 5.2) + 2);
		const fp = rawFp.slice(0, maxFrames);

		for (const prof of REFERENCE_PROFILES) {
			const fpSim = computeHammingSimilarity(prof.fingerprint, fp);
			const envCorr = computeSlidingEnvCorr(targetEnv, prof.envelope);

			let durationScore = 0.5;
			if (duration >= prof.durationMin && duration <= prof.durationMax) durationScore = 1.0;
			else if (duration >= 1.5 && duration <= 20.0) durationScore = 0.7;
			else if (duration > 0) durationScore = 0.4;

			if (fpSim < 0.75) continue;

			const fpScore = Math.max(0, Math.min(1, (fpSim - 0.70) / 0.22));
			const conf = Math.min(1, Math.max(0, (0.65 * fpScore) + (0.25 * Math.max(0, envCorr)) + (0.10 * durationScore)));

			if (conf > bestConf) {
				bestConf = conf;
				bestProfile = prof.name;
				bestScores = { fpSimilarity: fpSim, envelopeCorrelation: envCorr, durationScore, vocalRatio, fpLength: fp.length };
			}
		}
	}

	const acoustic = detectGenericMoanAcoustics(pcm);
	if (acoustic.isMoan && acoustic.score > bestConf) {
		bestConf = acoustic.score;
		bestProfile = 'Akustik umum';
		bestScores = { ...acoustic.details, vocalRatio, fpLength: 0 };
	}

	const result = {
		isMoan: bestConf >= threshold,
		confidence: bestConf,
		threshold,
		matchedProfile: bestProfile,
		source: bestProfile === 'Akustik umum' ? 'acoustic' : bestProfile ? 'fingerprint' : null,
		scores: bestScores || emptyResult(threshold).scores,
		details: { duration, rms, peak },
		fromCache: false,
	};

	if (RESULT_CACHE.size >= CACHE_MAX_SIZE) RESULT_CACHE.delete(RESULT_CACHE.keys().next().value);
	RESULT_CACHE.set(hash, { result, ts: Date.now() });

	return result;
}

export default {
	REFERENCE_PROFILES,
	patchFutureProofSticker,
	hasFpcalc,
	computeHammingSimilarity,
	computeSlidingEnvCorr,
	extractFingerprint,
	extractPcmFeatures,
	detectGenericMoanAcoustics,
	detectMoan,
	resetCache,
};
