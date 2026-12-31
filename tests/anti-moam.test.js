import test from 'node:test';
import assert from 'node:assert/strict';
import { proto } from '@whiskeysockets/baileys';

import '../lib/sticker-audio.js';
import {
  REFERENCE_PROFILES,
  computeHammingSimilarity,
  computeSlidingEnvCorr,
  detectGenericMoanAcoustics,
  detectMoan,
  resetCache,
  patchFutureProofSticker,
} from '../lib/anti-moam.js';

/** WAV PCM 16-bit mono: gantian nada keras 1 kHz dan hening tiap ~0.18 detik. */
function makeAlternatingWav({ seconds = 4, sampleRate = 8000, freq = 1000, binSamples = 1425 } = {}) {
  const n = seconds * sampleRate;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const loud = Math.floor(i / binSamples) % 2 === 0;
    const sample = loud ? 0.7 * Math.sin((2 * Math.PI * freq * i) / sampleRate) : 0;
    data.writeInt16LE(Math.round(sample * 32767), i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function makeSilentWav(seconds = 4) {
  const wav = makeAlternatingWav({ seconds });
  wav.fill(0, 44);
  return wav;
}

test.beforeEach(() => resetCache());

function encodeVarint(value) {
  const bytes = [];
  let n = value;
  while (n > 127) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

// ── Wire format stiker bersuara baru ──────────────────────────────────────

test('field 134 (audioStickerMessage) dibaca jadi stickerMessage biasa', () => {
  assert.equal(patchFutureProofSticker(), false, 'patch sudah terpasang saat import');

  const audio = { url: 'https://example.invalid/audio.ogg', mimetype: 'audio/ogg; codecs=opus' };
  const inner = proto.Message.StickerMessage.encode({
    height: 100,
    width: 100,
    url: 'https://example.invalid/sticker.webp',
    audioMessage: audio,
  }).finish();
  const raw = Buffer.concat([encodeVarint((134 << 3) | 2), encodeVarint(inner.length), inner]);

  const decoded = proto.Message.decode(raw);
  assert.ok(decoded.stickerMessage, 'stiker harus dikenali');
  assert.equal(decoded.stickerMessage.audioMessage?.url, audio.url);
  assert.ok(decoded.audioStickerMessage);
});

// ── Data referensi ─────────────────────────────────────────────────────────

test('tujuh profil referensi lengkap dan selaras', () => {
  assert.equal(REFERENCE_PROFILES.length, 7);
  for (const profile of REFERENCE_PROFILES) {
    assert.ok(profile.id && profile.name);
    assert.ok(profile.fingerprint.length >= 8);
    assert.ok(profile.envelope.length >= 8);
    assert.ok(profile.durationMin < profile.durationMax);
  }
});

// ── Pembanding ─────────────────────────────────────────────────────────────

test('Hamming identik = 1 dan berbeda jauh < 1', () => {
  const a = REFERENCE_PROFILES[0].fingerprint;
  const b = a.map((value, index) => (index % 2 === 0 ? value ^ 0xffffffff : value));
  assert.equal(computeHammingSimilarity(a, a), 1);
  assert.ok(computeHammingSimilarity(a, b) < 0.8);
});

test('Hamming menolak input pendek', () => {
  assert.equal(computeHammingSimilarity([1, 2, 3], [1, 2, 3]), 0);
  assert.equal(computeHammingSimilarity(null, [1, 2, 3, 4, 5, 6, 7, 8]), 0);
});

test('korelasi amplop identik = 1, terbalik lebih rendah', () => {
  const env = REFERENCE_PROFILES[0].envelope;
  assert.ok(computeSlidingEnvCorr(env, env) > 0.99);
  const reversed = [...env].reverse();
  assert.ok(computeSlidingEnvCorr(env, reversed) < computeSlidingEnvCorr(env, env));
});

test('korelasi amplop menolak input pendek', () => {
  assert.equal(computeSlidingEnvCorr([0.1, 0.2], [0.1, 0.2]), 0);
});

// ── Deteksi ────────────────────────────────────────────────────────────────

test('buffer kecil dan bukan Buffer ditolak tanpa error', async () => {
  for (const input of [Buffer.alloc(10), null, undefined, 'audio']) {
    const result = await detectMoan(input);
    assert.equal(result.isMoan, false);
    assert.equal(result.confidence, 0);
  }
});

test('heling menghasilkan deteksi negatif', async () => {
  const result = await detectMoan(makeSilentWav());
  assert.equal(result.isMoan, false);
  assert.ok(result.details.rms < 0.005);
});

test('pola denyut vokal keras terdeteksi lewat jalur akustik', async () => {
  const result = await detectMoan(makeAlternatingWav());
  assert.equal(result.isMoan, true, `confidence=${result.confidence}, scores=${JSON.stringify(result.scores)}`);
  assert.equal(result.source, 'acoustic');
  assert.ok(result.confidence >= result.threshold);
});

test('hasil di-cache memakai sha256 buffer yang sama', async () => {
  const wav = makeAlternatingWav();
  const first = await detectMoan(wav);
  const second = await detectMoan(wav);
  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
  assert.equal(second.confidence, first.confidence);
});

test('deteksi akustik umum menolak audio pendek', () => {
  assert.deepEqual(
    detectGenericMoanAcoustics({ duration: 1, rms: 0.5, vocalRatio: 0.9, targetEnv: new Float32Array(20) }),
    { isMoan: false, score: 0 },
  );
});
