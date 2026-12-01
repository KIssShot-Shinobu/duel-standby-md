import test from 'node:test';
import assert from 'node:assert/strict';

import { TEBAK_BANKS } from '../lib/tebak-bank.js';
import { TebakQuiz, buildTebakOptions } from '../lib/tebak-quiz.js';
import plugin, { bankExample } from '../plugins/game-tebak.js';

// ── Helper ────────────────────────────────────────────────────────────────

function makeDb() {
  const data = { users: {} };
  return {
    data,
    touches: 0,
    touch() {
      this.touches += 1;
    },
    user(jid) {
      if (!data.users[jid]) data.users[jid] = { saldo: 0, exp: 0, limit: 0 };
      return data.users[jid];
    },
  };
}

/** Engine dengan pengiriman tiruan; semua pesan tercatat di `sent`. */
function makeEngine({ options = {}, db = makeDb(), random = () => 0 } = {}) {
  const sent = [];
  const engine = new TebakQuiz({
    options: { roundDelayMs: 0, hintDelayMs: 60000, ...options },
    db,
    random,
    send: async (chat, content) => {
      const message = { key: { id: `msg-${sent.length + 1}` }, chat, ...content };
      sent.push(message);
      return message;
    },
  });
  return { engine, sent, db };
}

const lastText = (sent) => sent[sent.length - 1]?.text || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Bank soal ─────────────────────────────────────────────────────────────

test('setiap bank punya soal yang cukup dan tidak duplikat', () => {
  for (const [key, bank] of Object.entries(TEBAK_BANKS)) {
    assert.ok(bank.label, `${key}: label kosong`);
    assert.ok(bank.questions.length >= 10, `${key}: soal terlalu sedikit (${bank.questions.length})`);

    const ids = new Set();
    const answers = new Set();
    for (const question of bank.questions) {
      assert.ok(question.id, `${key}: ada soal tanpa id`);
      assert.ok(!ids.has(question.id), `${key}: id dobel "${question.id}"`);
      ids.add(question.id);

      assert.ok(question.clue && question.clue.length >= 20, `${key}/${question.id}: petunjuk terlalu pendek`);
      assert.ok(question.answer, `${key}/${question.id}: jawaban kosong`);

      const normalized = question.answer.toLowerCase();
      assert.ok(!answers.has(normalized), `${key}/${question.id}: jawaban dobel "${question.answer}"`);
      answers.add(normalized);
    }
  }
});

// ── Pencocokan jawaban ────────────────────────────────────────────────────

test('jawaban benar diterima walau beda huruf besar/kecil dan tanda baca', () => {
  const { engine } = makeEngine();
  const komang = TEBAK_BANKS.lirik.questions.find((item) => item.id === 'komang');
  assert.equal(engine.matches(komang, 'komang'), true);
  assert.equal(engine.matches(komang, '  KOMANG! '), true);
});

test('salah ketik ringan dimaafkan, jawaban beda tetap salah', () => {
  const { engine } = makeEngine();
  const komang = TEBAK_BANKS.lirik.questions.find((item) => item.id === 'komang');
  assert.equal(engine.matches(komang, 'komng'), true);
  assert.equal(engine.matches(komang, 'melukis senja'), false);
  assert.equal(engine.matches(komang, ''), false);
});

test('alias diterima (AADC untuk Ada Apa dengan Cinta?)', () => {
  const { engine } = makeEngine();
  const film = TEBAK_BANKS.film.questions.find((item) => item.id === 'ada-apa-dengan-cinta');
  assert.equal(engine.matches(film, 'AADC'), true);
  assert.equal(engine.matches(film, 'ada apa dengan cinta'), true);
});

// ── Aturan arah pesan ─────────────────────────────────────────────────────

test('isDirected: DM selalu dianggap jawaban, chat grup harus balas soal atau tag bot', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'grup@g.us';
  await engine.start(chat, { bankKey: 'lirik', starter: 'a@s.whatsapp.net' });

  const questionId = sent[0].key.id;
  const conn = { user: { id: '628000000000@s.whatsapp.net' } };

  // DM: teks polos dianggap tebakan
  assert.equal(engine.isDirected({ chat: 'dm@s.whatsapp.net', text: 'komang', isGroup: false }, conn), false);

  // Grup: ngobrol biasa tidak boleh ditelan game
  assert.equal(engine.isDirected({ chat, text: 'halo semua', isGroup: true }, conn), false);

  // Grup: balasan ke pesan soal ronde ini
  assert.equal(engine.isDirected({ chat, text: 'komang', isGroup: true, quoted: { id: questionId } }, conn), true);

  // Grup: tag bot
  assert.equal(
    engine.isDirected({ chat, text: 'komang', isGroup: true, mentionedJid: ['628000000000@s.whatsapp.net'] }, conn),
    true,
  );

  await engine.stop(chat, { silent: true });
});

test('isDirected: DM yang sedang ada game menganggap teks sebagai jawaban', async () => {
  const { engine } = makeEngine();
  const chat = 'dm@s.whatsapp.net';
  await engine.start(chat, { bankKey: 'lirik', starter: chat });

  assert.equal(engine.isDirected({ chat, text: 'komang', isGroup: false }, null), true);
  await engine.stop(chat, { silent: true });
});

// ── Alur permainan ────────────────────────────────────────────────────────

test('start mengirim soal pertama dan mencatat id pesannya', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'g1@g.us';
  const result = await engine.start(chat, { bankKey: 'film', starter: 'a@s.whatsapp.net', rounds: 2 });

  assert.equal(result.ok, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /TEBAK FILM/);
  assert.match(sent[0].text, /Ronde 1\/2/);
  assert.ok(sent[0].text.includes(result.state.question.clue));

  const state = engine.get(chat);
  assert.ok(state.questionIds.has(sent[0].key.id));

  await engine.stop(chat, { silent: true });
});

test('game kedua di chat yang sama ditolak', async () => {
  const { engine } = makeEngine();
  const chat = 'g2@g.us';
  await engine.start(chat, { bankKey: 'lirik' });

  const second = await engine.start(chat, { bankKey: 'film' });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'already-running');

  await engine.stop(chat, { silent: true });
});

test('jawaban benar memberi hadiah dan lanjut ke ronde berikutnya', async () => {
  const { engine, sent, db } = makeEngine();
  const chat = 'g3@g.us';
  const sender = 'budi@s.whatsapp.net';
  const { state } = await engine.start(chat, { bankKey: 'lirik', rounds: 2 });
  const answer = state.question.answer;

  const result = await engine.handleGuess(chat, { sender, name: 'Budi', text: answer });

  assert.equal(result.handled, true);
  assert.equal(result.correct, true);
  assert.equal(db.data.users[sender].tebakWins, 1);
  assert.equal(db.data.users[sender].saldo, 300);
  assert.equal(db.data.users[sender].exp, 15);

  const success = sent.find((item) => item.text?.includes('BENAR'));
  assert.ok(success, 'pesan BENAR tidak dikirim');
  assert.ok(success.text.includes(answer));

  // sudah masuk ronde 2
  assert.equal(engine.get(chat).round, 2);
  await engine.stop(chat, { silent: true });
});

test('jawaban salah menambah percobaan tanpa mengakhiri ronde', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'g4@g.us';
  const sender = 'sari@s.whatsapp.net';
  await engine.start(chat, { bankKey: 'lirik', rounds: 2 });

  const result = await engine.handleGuess(chat, { sender, name: 'Sari', text: 'lagu yang tidak ada' });

  assert.equal(result.handled, true);
  assert.equal(result.correct, false);
  assert.match(lastText(sent), /Salah/);
  assert.equal(engine.get(chat).round, 1, 'ronde tidak boleh maju karena jawaban salah');
  assert.equal(engine.get(chat).attempts.get(sender), 1);

  await engine.stop(chat, { silent: true });
});

test('percobaan habis diberitahu sekali saja per ronde', async () => {
  const { engine, sent } = makeEngine({ options: { maxAttempts: 2 } });
  const chat = 'g5@g.us';
  const sender = 'joko@s.whatsapp.net';
  await engine.start(chat, { bankKey: 'siapakahaku', rounds: 2 });

  await engine.handleGuess(chat, { sender, text: 'salah satu' });
  await engine.handleGuess(chat, { sender, text: 'salah dua' });
  const before = sent.length;
  await engine.handleGuess(chat, { sender, text: 'salah tiga' });

  const notices = sent.slice(before - 1).filter((item) => item.text?.includes('percobaanmu habis'));
  assert.equal(notices.length, 1);

  // percobaan keempat tidak menambah pesan baru
  const afterNotice = sent.length;
  await engine.handleGuess(chat, { sender, text: 'salah empat' });
  assert.equal(sent.length, afterNotice);

  await engine.stop(chat, { silent: true });
});

test('menyerah membuka jawaban lalu lanjut ronde', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'g6@g.us';
  const { state } = await engine.start(chat, { bankKey: 'film', rounds: 3 });
  const answer = state.question.answer;

  await engine.giveUp(chat, { name: 'Rina' });

  assert.ok(sent.some((item) => item.text?.includes(`Jawabannya: *${answer}*`)));
  assert.equal(engine.get(chat).round, 2);
  await engine.stop(chat, { silent: true });
});

test('ronde terakhir yang benar menutup game dan mengirim rekap skor', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'g7@g.us';
  const { state } = await engine.start(chat, { bankKey: 'lirik', rounds: 1 });

  await engine.handleGuess(chat, { sender: 'ani@s.whatsapp.net', name: 'Ani', text: state.question.answer });

  assert.equal(engine.has(chat), false);
  const finish = sent.find((item) => item.text?.includes('Game selesai'));
  assert.ok(finish);
  assert.match(finish.text, /Ani — 1 benar/);
});

test('waktu habis membuka jawaban otomatis', async () => {
  // engine memakai batas bawah 250 ms untuk timeout (cegah timer terlalu rapat)
  const { engine, sent } = makeEngine({ options: { timeoutMs: 250 } });
  const chat = 'g8@g.us';
  const { state } = await engine.start(chat, { bankKey: 'siapakahaku', rounds: 1 });

  await sleep(500);

  assert.equal(engine.has(chat), false);
  assert.ok(sent.some((item) => item.text?.includes('Waktu habis')));
  assert.ok(sent.some((item) => item.text?.includes(`Jawabannya: *${state.question.answer}*`)));
});

test('stop menghapus game dan mengirim rekap', async () => {
  const { engine, sent } = makeEngine();
  const chat = 'g9@g.us';
  await engine.start(chat, { bankKey: 'lirik', rounds: 3 });

  assert.equal(await engine.stop(chat), true);
  assert.equal(engine.has(chat), false);
  assert.match(lastText(sent), /dihentikan/);
  assert.equal(await engine.stop(chat), false);
});

test('soal tidak diulang selama bank belum habis', async () => {
  const { engine } = makeEngine();
  const chat = 'g10@g.us';
  await engine.start(chat, { bankKey: 'siapakahaku', rounds: 10 });
  const state = engine.get(chat);

  const seen = new Set([state.question.id]);
  for (let index = 1; index < 10; index += 1) {
    await engine.giveUp(chat, {});
    const current = engine.get(chat);
    if (!current) break; // game selesai
    assert.ok(!seen.has(current.question.id), `soal ${current.question.id} muncul dua kali`);
    seen.add(current.question.id);
  }

  await engine.stop(chat, { silent: true });
});

// ── Opsi & plugin ─────────────────────────────────────────────────────────

test('buildTebakOptions tidak menimpa default dengan undefined', () => {
  const options = buildTebakOptions({});
  assert.deepEqual(options, {});

  const engine = new TebakQuiz({ send: async () => null, options: { ...options } });
  assert.equal(engine.options.rounds, 3);
  assert.equal(engine.options.timeoutMs, 60000);
  assert.equal(engine.options.maxAttempts, 3);
  assert.equal(engine.options.reward.saldo, 300);
});

test('setiap bank punya contoh command yang benar-benar terdaftar', () => {
  for (const key of Object.keys(TEBAK_BANKS)) {
    const command = bankExample(key);
    assert.ok(command, `bank ${key} tanpa contoh command`);
    assert.equal(plugin.command.test(command), true, `contoh ${command} tidak dikenali plugin`);
  }
});

test('plugin mendaftarkan command tebak tanpa menabrak command game lain', () => {
  for (const command of ['tebaklirik', 'tebaklagu', 'tebakfilm', 'siapakahaku', 'tebakpass', 'tebakstop', 'tebakscore', 'tebaklist']) {
    assert.equal(plugin.command.test(command), true, `${command} tidak dikenali plugin`);
  }
  for (const other of ['tebakygo', 'tebakgambar', 'nyerah', 'hint', 'stoptebak', 'yugoscore', 'menu']) {
    assert.equal(plugin.command.test(other), false, `${other} bentrok dengan command lain`);
  }
  assert.deepEqual(plugin.tags, ['game']);
  assert.equal(plugin.limit, false);
  assert.equal(typeof plugin.before, 'function');
});
