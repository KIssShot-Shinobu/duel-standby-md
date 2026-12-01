/**
 * Engine game tebak-tebakan berbasis bank soal statis (tanpa jaringan).
 *
 * Dipakai oleh plugins/game-tebak.js untuk `.tebaklirik`, `.tebakfilm`, dan
 * `.siapakahaku`. Aturan mainnya sengaja dibuat sama dengan engine tebak kartu
 * (lib/yugioh-quiz.js) supaya pengguna tidak perlu belajar dua cara bermain:
 *
 *   - satu game aktif per chat;
 *   - jawaban hanya diproses kalau pesannya DIARAHKAN ke game (balas soal atau
 *     tag bot); chat biasa di grup tidak ikut ditelan;
 *   - jawaban salah tidak mengakhiri ronde, hanya menambah percobaan pemain itu;
 *   - waktu habis / menyerah -> jawaban dibuka lalu lanjut ronde berikutnya.
 *
 * Engine ini tidak tahu apa-apa soal WhatsApp: pengiriman lewat callback
 * `send(chat, content)`, penyimpanan hadiah lewat objek `db` bergaya database
 * proyek ini. Jadi seluruh alurnya bisa diuji tanpa koneksi (lihat
 * tests/tebak-quiz.test.js).
 */
import { isCorrectGuess, levenshtein, maskName, normalizeAnswer } from './guess.js';
import { cleanJid } from './functions.js';
import { TEBAK_BANKS, getBank } from './tebak-bank.js';

export const DEFAULT_TEBAK_OPTIONS = {
  rounds: 3,
  timeoutMs: 60000,
  hintDelayMs: 20000,
  /** percobaan per pemain per ronde */
  maxAttempts: 3,
  /** jeda sebelum ronde berikutnya (ms) */
  roundDelayMs: 2500,
  reward: { saldo: 300, exp: 15, limit: 1 },
};

const clamp = (value, min, max) => Math.min(Math.max(Number(value) || min, min), max);

/** Buang kunci `undefined` supaya nilai default tidak tertimpa. */
function compact(object = {}) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));
}

/** Acak urutan indeks soal (Fisher-Yates dengan rng yang bisa diganti saat tes). */
function shuffledIndexes(count, rng) {
  const indexes = Array.from({ length: count }, (_, index) => index);
  for (let i = indexes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [indexes[i], indexes[j]] = [indexes[j], indexes[i]];
  }
  return indexes;
}

export class TebakQuiz {
  /**
   * @param {{
   *   banks?: object,
   *   options?: object,
   *   logger?: any,
   *   send: (chat: string, content: any) => Promise<any>,
   *   db?: any,
   *   random?: () => number
   * }} deps
   */
  constructor({ banks = TEBAK_BANKS, options = {}, logger = console, send, db = null, random = Math.random } = {}) {
    this.banks = banks;
    this.options = {
      ...DEFAULT_TEBAK_OPTIONS,
      ...compact(options),
      reward: { ...DEFAULT_TEBAK_OPTIONS.reward, ...(options.reward || {}) },
    };
    this.logger = logger;
    this.send = send;
    this.db = db;
    this.random = random;
    this.games = new Map();
  }

  get(chat) {
    return this.games.get(chat) || null;
  }

  has(chat) {
    return this.games.has(chat);
  }

  /** Catat id pesan buatan game (soal/petunjuk/balasan) supaya bisa dikenali saat dibalas. */
  remember(chat, result) {
    const state = this.games.get(chat);
    const id = result?.key?.id;
    if (state && id) state.questionIds.add(id);
    return result;
  }

  /**
   * Apakah pesan ini DIARAHKAN ke game? Aturannya sama dengan tebak kartu:
   *   - chat pribadi (DM): semua teks dianggap tebakan
   *   - grup: balasan ke pesan SOAL ronde ini, atau tag/mention bot
   */
  isDirected(m, conn) {
    const state = this.games.get(m?.chat);
    if (!state || !m?.text || m.fromMe) return false;
    if (m.isGroup === false) return true; // DM
    const quotedId = m.quoted?.id;
    if (quotedId && state.questionIds.has(quotedId)) return true;
    const botJid = conn?.user?.id ? cleanJid(conn.user.id) : '';
    if (!botJid) return false;
    return (m.mentionedJid || []).some((jid) => cleanJid(jid) === botJid);
  }

  /** Apakah `guess` menjawab `question` (toleran salah ketik, menerima alias)? */
  matches(question, guess) {
    if (!question) return false;
    if (isCorrectGuess(guess, { name: question.answer })) return true;

    const normalized = normalizeAnswer(guess);
    if (!normalized) return false;
    for (const alias of question.aliases || []) {
      const target = normalizeAnswer(alias);
      if (!target) continue;
      if (normalized === target) return true;
      if (target.length >= 5 && levenshtein(normalized, target) <= 1) return true;
    }
    return false;
  }

  /** Mulai game baru di sebuah chat. */
  async start(chat, { bankKey = 'lirik', starter = '', starterName = '', rounds, prefix = '.', options = {} } = {}) {
    if (this.games.has(chat)) {
      const active = this.games.get(chat);
      return { ok: false, reason: 'already-running', label: active.bank.label, round: active.round, rounds: active.rounds };
    }

    const bank = getBank(bankKey) || this.banks?.[bankKey];
    if (!bank || !bank.questions?.length) return { ok: false, reason: 'unknown-bank' };

    const gameOptions = {
      ...this.options,
      ...compact(options),
      reward: { ...this.options.reward, ...(options.reward || {}) },
    };

    const state = {
      chat,
      bank,
      starter,
      starterName,
      prefix: prefix || '.',
      options: gameOptions,
      rounds: clamp(rounds ?? gameOptions.rounds, 1, 10),
      round: 0,
      /** indeks soal yang belum dipakai; diisi ulang kalau habis */
      pool: shuffledIndexes(bank.questions.length, this.random),
      /** id soal yang sudah keluar di game ini, supaya tidak diulang */
      used: new Set(),
      question: null,
      scores: new Map(),
      attempts: new Map(),
      outNotified: new Set(),
      questionIds: new Set(),
      timeout: null,
      hints: [],
      finished: false,
    };

    this.games.set(chat, state);
    await this.nextRound(state);
    return { ok: true, state };
  }

  /** Hentikan game di sebuah chat. */
  async stop(chat, { silent = false } = {}) {
    const state = this.games.get(chat);
    if (!state) return false;
    this.clearTimers(state);
    state.finished = true;
    this.games.delete(chat);
    if (!silent) {
      await this.send(chat, { text: `🛑 Game ${state.bank.label.toLowerCase()} dihentikan.\n${this.scoreSummary(state)}` });
    }
    return true;
  }

  /** Pemain menyerah / minta jawaban. */
  async giveUp(chat, { name = '' } = {}) {
    const state = this.games.get(chat);
    if (!state || !state.question) return null;
    await this.reveal(state, name ? `🏳️ *${name}* menyerah.` : '🏳️ Jawaban dibuka.');
    return state.question;
  }

  /**
   * Proses tebakan. Dipanggil dari hook `handler.before`.
   * @returns {Promise<{handled: boolean, correct?: boolean, reason?: string}>}
   */
  async handleGuess(chat, { sender, name = '', text = '' } = {}) {
    const state = this.games.get(chat);
    if (!state || !state.question) return { handled: false, reason: 'no-game' };
    const guess = String(text || '').trim();
    if (!guess || guess.length > 80) return { handled: false, reason: 'invalid' };

    const used = state.attempts.get(sender) || 0;
    const who = name || String(sender).split('@')[0];
    const mentions = sender ? [sender] : [];

    // Percobaan habis -> beri tahu SEKALI per ronde, lalu diam.
    if (used >= state.options.maxAttempts) {
      if (!state.outNotified.has(sender)) {
        state.outNotified.add(sender);
        this.remember(chat, await this.send(chat, {
          text: `⛔ ${who}, percobaanmu habis di ronde ini. Tunggu ronde berikutnya ya.`,
          mentions,
        }));
      }
      return { handled: true, correct: false, reason: 'no-attempts' };
    }

    const correct = this.matches(state.question, guess);
    state.attempts.set(sender, used + 1);

    if (!correct) {
      this.remember(chat, await this.send(chat, { text: '❌ Salah', mentions }));
      return { handled: true, correct: false };
    }

    const reward = await this.award(state, sender, name);
    const wasLastRound = state.round >= state.rounds;
    await this.send(chat, {
      text: [
        `✅ *BENAR!* ${name ? `*${name}*` : 'Kamu'} menebak *${state.question.answer}*`,
        state.question.info ? `📝 ${state.question.info}` : '',
        '',
        `💰 +${reward.saldo} saldo • ✨ +${reward.exp} exp • 🎯 +${reward.limit} limit`,
        `🏆 Skor ${name || sender}: ${this.scoreOf(state, sender).correct}`,
      ]
        .filter(Boolean)
        .join('\n'),
      mentions: sender ? [sender] : [],
    });

    if (wasLastRound) await this.finish(state);
    else await this.nextRound(state, state.options.roundDelayMs);
    return { handled: true, correct: true };
  }

  // ── Internal ──────────────────────────────────────────────────────────

  clearTimers(state) {
    if (state.timeout) clearTimeout(state.timeout);
    for (const timer of state.hints || []) clearTimeout(timer);
    state.timeout = null;
    state.hints = [];
  }

  scoreOf(state, jid) {
    if (!state.scores.has(jid)) state.scores.set(jid, { name: '', correct: 0 });
    return state.scores.get(jid);
  }

  scoreSummary(state) {
    const rows = [...state.scores.entries()]
      .filter(([, score]) => score.correct > 0)
      .sort((a, b) => b[1].correct - a[1].correct)
      .slice(0, 5)
      .map(([jid, score], index) => `${index + 1}. ${score.name || jid} — ${score.correct} benar`);

    return rows.length ? `🏆 *Skor akhir:*\n${rows.join('\n')}` : 'Tidak ada yang menebak dengan benar.';
  }

  async award(state, jid, name) {
    const reward = state.options.reward;
    const score = this.scoreOf(state, jid);
    score.correct += 1;
    if (name) score.name = name;

    try {
      const user = this.db?.user?.(jid);
      if (user) {
        user.saldo = (user.saldo || 0) + (Number(reward.saldo) || 0);
        user.exp = (user.exp || 0) + (Number(reward.exp) || 0);
        user.limit = (user.limit || 0) + (Number(reward.limit) || 0);
        user.tebakWins = (user.tebakWins || 0) + 1;
        this.db.touch?.();
      }
    } catch (err) {
      this.logger?.warn?.(`[tebak-quiz] gagal menyimpan hadiah: ${err.message}`);
    }

    return reward;
  }

  /** Ambil soal berikutnya yang belum pernah keluar di game ini. */
  pickQuestion(state) {
    const { questions } = state.bank;
    if (state.used.size >= questions.length) state.used.clear(); // bank habis -> izinkan ulang

    while (state.pool.length) {
      const index = state.pool.pop();
      const question = questions[index];
      if (question && !state.used.has(question.id)) {
        state.used.add(question.id);
        return question;
      }
    }

    // Jaring pengaman: bank berisi id ganda / pool tidak sinkron.
    const fallback = questions.find((question) => !state.used.has(question.id)) || questions[0];
    if (fallback) state.used.add(fallback.id);
    return fallback || null;
  }

  async nextRound(state, delayMs = 0) {
    if (state.finished || !this.games.has(state.chat)) return;
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (state.finished || !this.games.has(state.chat)) return;

    this.clearTimers(state);
    state.round += 1;
    state.question = this.pickQuestion(state);
    state.attempts.clear();
    state.outNotified.clear();
    // soal ronde BARU — balasan ke ronde lama tidak dihitung sebagai jawaban
    state.questionIds = new Set();

    if (!state.question) {
      await this.finish(state, 'bank soal kosong');
      return;
    }

    const { bank, question } = state;
    const seconds = Math.round(state.options.timeoutMs / 1000);
    this.remember(state.chat, await this.send(state.chat, {
      text: [
        `${bank.emoji || '❓'} *${bank.label}* — Ronde ${state.round}/${state.rounds}`,
        '',
        question.clue,
        '',
        `⏱️ *${seconds} detik* — balas pesan ini atau tag bot.`,
        `🏳️ Menyerah? *${state.prefix}tebakpass*`,
      ].join('\n'),
    }));

    // Petunjuk bertahap: pertama bentuk tersamar, lalu info tambahan.
    const hintOne = setTimeout(() => {
      this.send(state.chat, {
        text: `💡 *Petunjuk 1:* ${maskName(question.answer, { reveal: 1 })} • ${question.answer.replace(/\s/g, '').length} huruf`,
      }).then((res) => this.remember(state.chat, res)).catch(() => {});
    }, Math.max(1000, state.options.hintDelayMs));

    const hintTwo = setTimeout(() => {
      this.send(state.chat, {
        text: `💡 *Petunjuk 2:* ${question.info || maskName(question.answer, { reveal: 2 })}`,
      }).then((res) => this.remember(state.chat, res)).catch(() => {});
    }, Math.max(1500, state.options.hintDelayMs * 2));

    state.hints = [hintOne, hintTwo];

    state.timeout = setTimeout(() => {
      this.reveal(state, '⏰ Waktu habis!').catch(() => {});
    }, Math.max(250, state.options.timeoutMs));
  }

  /** Buka jawaban lalu lanjut ke ronde berikutnya. */
  async reveal(state, intro = '') {
    if (state.finished || !state.question) return;
    this.clearTimers(state);

    const question = state.question;
    const wasLastRound = state.round >= state.rounds;

    await this.send(state.chat, {
      text: [
        intro,
        `Jawabannya: *${question.answer}*`,
        question.info ? `📝 ${question.info}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });

    if (wasLastRound) await this.finish(state);
    else await this.nextRound(state, state.options.roundDelayMs);
  }

  async finish(state, reason = '') {
    if (state.finished) return;
    this.clearTimers(state);
    state.finished = true;
    this.games.delete(state.chat);

    const text = [`🏁 *Game selesai!*${reason ? ` (${reason})` : ''}`, '', this.scoreSummary(state)].join('\n');
    await this.send(state.chat, { text });
  }
}

// ── Singleton untuk proses bot ───────────────────────────────────────────
// Disimpan di modul lib (bukan di plugin) supaya hot reload plugin tidak
// menghapus game yang sedang berjalan — pola yang sama dengan
// lib/quiz-instance.js untuk tebak kartu.

let engine = null;
let activeConn = null;

export function buildTebakOptions(config) {
  const options = config?.game?.tebak || {};
  const reward = compact({
    saldo: options.rewardSaldo,
    exp: options.rewardExp,
    limit: options.rewardLimit,
  });
  return compact({
    rounds: options.rounds,
    timeoutMs: options.timeoutMs,
    hintDelayMs: options.hintDelayMs,
    maxAttempts: options.maxAttempts,
    roundDelayMs: options.roundDelayMs,
    // jangan kirim objek kosong: `{ reward: {} }` tetap menimpa default
    reward: Object.keys(reward).length ? reward : undefined,
  });
}

/** Ambil (atau buat) engine; socket aktif diperbarui setiap pesan masuk. */
export function ensureTebak(conn, config, db) {
  if (conn) activeConn = conn;
  if (!engine) {
    engine = new TebakQuiz({
      options: buildTebakOptions(config),
      db,
      send: async (chat, content) => {
        if (!activeConn) return null;
        return activeConn.sendMessage(chat, { text: content.text || '', mentions: content.mentions || [] });
      },
    });
  } else if (db) {
    engine.db = db;
  }
  return engine;
}

export function getTebak() {
  return engine;
}

export default { TebakQuiz, ensureTebak, getTebak, buildTebakOptions };
