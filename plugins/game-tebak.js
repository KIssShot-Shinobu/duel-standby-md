/**
 * Game tebak-tebakan non-kartu (bank soal statis, tanpa API).
 *
 *   .tebaklirik [ronde]     -> tebak judul lagu dari deskripsi liriknya
 *   .tebakfilm [ronde]      -> tebak judul film dari sinopsisnya
 *   .siapakahaku [ronde]    -> teka-teki "Siapakah aku?"
 *   .tebaklist              -> daftar mode yang tersedia
 *   .tebakpass              -> menyerah, jawaban dibuka lalu lanjut ronde
 *   .tebakstop              -> hentikan game (pembuat game / admin / owner)
 *   .tebakscore             -> papan skor penebak terbaik
 *
 * Aturan main menyamai `.tebakygo`: jawaban hanya diproses kalau dibalas ke
 * pesan soal atau men-tag bot, dan satu chat hanya boleh punya satu game.
 *
 * Bank soal ada di lib/tebak-bank.js — menambah soal tidak perlu mengubah file
 * ini. Mesin permainannya di lib/tebak-quiz.js.
 */
import { ensureTebak, getTebak } from '../lib/tebak-quiz.js';
import { TEBAK_BANKS } from '../lib/tebak-bank.js';
import { getQuiz } from '../lib/quiz-instance.js';
import { consumeLimit } from '../lib/permissions.js';
import { userDisplayName } from '../lib/messages.js';

/** Command pembuka -> kunci bank soal. */
const BANK_BY_COMMAND = {
  tebaklirik: 'lirik',
  tebaklagu: 'lirik',
  tebakfilm: 'film',
  tebakmovie: 'film',
  siapakahaku: 'siapakahaku',
  siapasaya: 'siapakahaku',
};

const startCommands = Object.keys(BANK_BY_COMMAND).join('|');

/** Contoh command pembuka untuk tiap bank (dipakai `.tebaklist` & diuji). */
const BANK_COMMAND = { lirik: 'tebaklirik', film: 'tebakfilm', siapakahaku: 'siapakahaku' };

export function bankExample(key) {
  return BANK_COMMAND[key] || '';
}

const handler = async (m, { conn, args, config, db, user, isAdmin, isOwner, command, usedPrefix }) => {
  const engine = ensureTebak(conn, config, db);
  const name = command.toLowerCase();

  if (BANK_BY_COMMAND[name]) {
    const bankKey = BANK_BY_COMMAND[name];
    const bank = TEBAK_BANKS[bankKey];

    // Satu chat satu game: jangan tabrak tebak kartu atau game lain.
    if (getQuiz()?.has?.(m.chat)) {
      return m.reply(`⚠️ Masih ada game tebak kartu berjalan di chat ini. Selesaikan dulu dengan ${usedPrefix}stoptebak.`);
    }
    const running = engine.get(m.chat);
    if (running) {
      return m.reply(
        `⚠️ Masih ada *${running.bank.label}* berjalan (ronde ${running.round}/${running.rounds}).\n` +
        `Selesaikan dulu atau ketik ${usedPrefix}tebakstop.`,
      );
    }

    const rounds = Number((args || []).find((token) => /^\d+$/.test(String(token)))) || undefined;

    // Batas dipotong setelah konflik dicek, supaya limit tidak hangus sia-sia.
    const limit = consumeLimit(db, user, { limit: 1 }, config);
    if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

    const result = await engine.start(m.chat, {
      bankKey,
      starter: m.sender,
      starterName: m.pushName || '',
      rounds: rounds ? Math.min(rounds, 10) : undefined,
      prefix: usedPrefix,
    });

    if (!result.ok) return m.reply(`⚠️ Game tidak bisa dimulai (${result.reason}).`);

    user.tebakPlays = (user.tebakPlays || 0) + 1;
    db.touch();
    return true;
  }

  if (name === 'tebakpass') {
    if (!engine.has(m.chat)) return m.reply('Tidak ada game tebak-tebakan yang berjalan di chat ini.');
    await engine.giveUp(m.chat, { name: m.pushName || m.sender.split('@')[0] });
    return true;
  }

  if (name === 'tebakstop') {
    const state = engine.get(m.chat);
    if (!state) return m.reply('Tidak ada game yang berjalan.');
    const allowed = isOwner || isAdmin || state.starter === m.sender;
    if (!allowed) return m.reply('Hanya pembuat game, admin grup, atau owner yang bisa menghentikan game ini.');
    await engine.stop(m.chat);
    return true;
  }

  if (name === 'tebaklist') {
    return m.reply(
      [
        '🎮 *MODE TEBAK-TEBAKAN*',
        '',
        ...Object.entries(TEBAK_BANKS).map(([key, bank]) => {
          return `${bank.emoji || '❓'} *${bank.label}* — ${bank.intro}\n   Contoh: ${usedPrefix}${bankExample(key)}`;
        }),
        '',
        `${usedPrefix}tebakpass menyerah • ${usedPrefix}tebakstop berhenti`,
      ].join('\n'),
    );
  }

  if (name === 'tebakscore') {
    const rows = Object.entries(db.data.users)
      .map(([jid, item]) => ({
        jid,
        wins: Number(item.tebakWins) || 0,
        name: userDisplayName(item, jid),
      }))
      .filter((item) => item.wins > 0)
      .sort((a, b) => b.wins - a.wins)
      .slice(0, 10);

    if (!rows.length) return m.reply(`Belum ada pemenang. Mulai dengan ${usedPrefix}tebaklirik`);

    const medals = ['🥇', '🥈', '🥉'];
    return m.reply(
      [
        '🏆 *PAPAN SKOR TEBAK-TEBAKAN*',
        '',
        ...rows.map((item, index) => `${medals[index] || `${index + 1}.`} ${item.name} — ${item.wins} benar`),
        '',
        'Menang terus untuk naik peringkat!',
      ].join('\n'),
    );
  }

  return true;
};

/**
 * Hook: pesan di chat yang sedang ada game dianggap tebakan — tapi hanya kalau
 * DIARAHKAN ke game (balas pesan soal ronde ini, tag bot, atau DM). Aturan
 * satu-satunya ada di TebakQuiz.isDirected.
 */
handler.before = async (m, { conn, config, db }) => {
  if (!m.text || m.fromMe) return true;
  const prefixes = config?.bot?.prefix || [];
  if (prefixes.includes(String(m.text)[0])) return true;

  // Pakai engine yang SUDAH ada saja — jangan buat engine karena pesan biasa.
  const engine = getTebak();
  if (!engine?.has?.(m.chat)) return true;
  ensureTebak(conn, config, db);

  if (!engine.isDirected(m, conn)) return true;

  const result = await engine.handleGuess(m.chat, {
    sender: m.sender,
    name: m.pushName || m.sender.split('@')[0],
    text: m.text,
  });

  return result.handled ? false : true;
};

handler.help = ['tebaklirik', 'tebakfilm', 'siapakahaku', 'tebakpass', 'tebakstop', 'tebakscore', 'tebaklist'];
handler.tags = ['game'];
handler.command = new RegExp(`^(${startCommands}|tebakpass|tebakstop|tebakscore|tebaklist)$`, 'i');
// Limit dipotong manual hanya saat game dimulai (lihat consumeLimit di atas).
handler.limit = false;

export default handler;
