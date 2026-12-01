import test from 'node:test';
import assert from 'node:assert/strict';

import handler from '../plugins/tools-readviewonce.js';
import { isFriendlyError } from '../lib/errors.js';

const buffer = Buffer.from('media-sekali-lihat');
const imageInner = { mimetype: 'image/jpeg', viewOnce: true, fileLength: buffer.length };

function fakeConn() {
  const sent = [];
  return {
    sent,
    sendImage: async (chat, data, caption) => sent.push({ kind: 'image', chat, data, caption }),
    sendVideo: async (chat, data, caption) => sent.push({ kind: 'video', chat, data, caption }),
    sendAudio: async (chat, data, opts) => sent.push({ kind: 'audio', chat, data, opts }),
    sendDocument: async (chat, data, name) => sent.push({ kind: 'document', chat, data, name }),
  };
}

function message({ quoted, mtype = 'extendedTextMessage', msg = {}, message = {}, download } = {}) {
  return {
    chat: '628111@s.whatsapp.net',
    mtype,
    msg,
    message,
    quoted,
    download,
  };
}

function viewOnceQuoted(mtype, inner, wrapped = true) {
  return {
    mtype,
    msg: inner,
    message: wrapped ? { viewOnceMessageV2: { message: { [mtype]: inner } } } : { [mtype]: inner },
    download: async () => buffer,
  };
}

const ctx = (conn) => ({ conn, usedPrefix: '.', command: 'rvo' });

test('foto sekali lihat dikirim ulang sebagai gambar biasa', async () => {
  const conn = fakeConn();
  const m = message({ quoted: viewOnceQuoted('imageMessage', imageInner) });

  await handler(m, ctx(conn));

  assert.equal(conn.sent.length, 1);
  assert.equal(conn.sent[0].kind, 'image');
  assert.deepEqual(conn.sent[0].data, buffer);
});

test('pesan biasa ditolak dengan pesan ramah', async () => {
  const conn = fakeConn();
  const quoted = viewOnceQuoted('imageMessage', { mimetype: 'image/jpeg' }, false);
  const m = message({ quoted });

  await assert.rejects(() => handler(m, ctx(conn)), (err) => {
    assert.ok(isFriendlyError(err));
    assert.match(err.message, /sekali lihat/i);
    return true;
  });
  assert.equal(conn.sent.length, 0);
});

test('unduhan gagal (media sudah hangus) ditolak dengan pesan ramah', async () => {
  const conn = fakeConn();
  const quoted = viewOnceQuoted('videoMessage', { mimetype: 'video/mp4', viewOnce: true });
  quoted.download = async () => {
    throw new Error('media expired');
  };
  const m = message({ quoted });

  await assert.rejects(() => handler(m, ctx(conn)), (err) => {
    assert.ok(isFriendlyError(err));
    assert.match(err.message, /hangus/i);
    return true;
  });
  assert.equal(conn.sent.length, 0);
});

test('audio sekali lihat dipertahankan sebagai voice note', async () => {
  const conn = fakeConn();
  const quoted = viewOnceQuoted('audioMessage', {
    mimetype: 'audio/ogg; codecs=opus',
    ptt: true,
    viewOnce: true,
  });
  const m = message({ quoted });

  await handler(m, ctx(conn));

  assert.equal(conn.sent.length, 1);
  assert.equal(conn.sent[0].kind, 'audio');
  assert.equal(conn.sent[0].opts.ptt, true);
});
