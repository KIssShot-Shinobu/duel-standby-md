import test from 'node:test';
import assert from 'node:assert/strict';

import { clearCache } from '../lib/gempa-source.js';
import { fetchFelt, fetchLatest, fetchRecent } from '../lib/gempa-source.js';
import { getSubscription, subscribe, updateSubscription } from '../lib/gempa.js';
import { geocodeCity } from '../lib/cuaca.js';
import gempaPlugin from '../plugins/tools-gempa.js';
import gempaSubPlugin from '../plugins/tools-gempasub.js';

// ── Data uji ──────────────────────────────────────────────────────────────

const JID = '628111111111@s.whatsapp.net';
const CHAT_LID = '123456789012345@lid';

const RAW = {
  Tanggal: '26 Nov 2026',
  Jam: '16:08:39 WIB',
  DateTime: '2026-11-26T09:08:39+00:00',
  Coordinates: '-10.79,117.26',
  Lintang: '10.79 LS',
  Bujur: '117.26 BT',
  Magnitude: '5.6',
  Kedalaman: '10 km',
  Wilayah: '230 km Tenggara SUMBAWABARAT-NTB',
  Potensi: 'Tidak berpotensi tsunami',
};

const BANDUNG_GEOCODE = [
  {
    name: 'Kota Bandung',
    latitude: -6.9175,
    longitude: 107.6191,
    country: 'Indonesia',
    admin1: 'Jawa Barat',
    timezone: 'Asia/Jakarta',
  },
];

const makeDb = () => ({
  data: { gempa: {}, lidMap: {} },
  touch() {},
  resolveIdentity: (jid) => jid,
});

/** Jawaban `fetchJson` palsu: BMKG + geocoder, tanpa jaringan. */
const fakeJson = async (url) => {
  const target = String(url);
  if (target.includes('gempaterkini')) return { Infogempa: { gempa: [RAW, { ...RAW, Magnitude: '6.1', Coordinates: '-6.10,105.00' }] } };
  if (target.includes('gempadirasakan')) return { Infogempa: { gempa: [{ ...RAW, Dirasakan: 'III Sumbawa' }] } };
  if (target.includes('autogempa')) return { Infogempa: { gempa: { ...RAW, Shakemap: '20261127105944.mmi.jpg' } } };
  if (target.includes('geocoding-api')) return { results: BANDUNG_GEOCODE };
  throw new Error(`URL tidak dikenal: ${target}`);
};

/**
 * Panaskan cache sumber lebih dulu.
 *
 * Plugin memanggil `fetchLatest(config)` tanpa opsi, jadi jalur satu-satunya
 * untuk menguji plugin tanpa jaringan adalah mengisi cache 60 detik lewat
 * parameter `json` milik modul sumber. Setelah itu panggilan plugin memakai
 * cache tersebut — persis data palsu di atas.
 */
async function warmCache() {
  clearCache();
  await fetchLatest({}, { json: fakeJson });
  await fetchRecent({}, { json: fakeJson });
  await fetchFelt({}, { json: fakeJson });
  // Cache geocoder memakai TTL 24 jam dan tidak bisa dikosongkan dari sini,
  // jadi cukup dipanggil sekali dengan json palsu.
  await geocodeCity('bandung', { json: fakeJson });
}

const makeMessage = () => {
  const replies = [];
  const m = {
    chat: CHAT_LID,
    sender: JID,
    isGroup: false,
    reply: async (text) => replies.push(text),
  };
  return { m, replies };
};

const callPlugin = async (plugin, args, db, extra = {}) => {
  const { m, replies } = makeMessage();
  // Nama perintah mengikuti plugin yang dipanggil: petunjuk di pesan balasan
  // memakai `${usedPrefix}${command}`, jadi harness harus menirunya.
  const command = plugin === gempaSubPlugin ? 'gempasub' : 'gempa';
  await plugin(m, {
    args,
    command,
    db,
    user: {},
    usedPrefix: '.',
    config: {},
    conn: { sendMessage: async () => {} },
    ...extra,
  });
  return replies;
};

// ── Plugin info (.gempa) ──────────────────────────────────────────────────

test('perintah .gempa memakai command yang benar', () => {
  for (const command of ['gempa', 'earthquake', 'gempabumi']) {
    assert.equal(gempaPlugin.command.test(command), true, command);
  }
  for (const other of ['gempasub', 'cuaca', 'menu']) {
    assert.equal(gempaPlugin.command.test(other), false, other);
  }
  assert.deepEqual(gempaPlugin.tags, ['info']);
  assert.equal(gempaPlugin.limit, false, 'limit dipotong manual');
});

test('.gempa menampilkan gempa terbaru beserta tautan shakemap', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(gempaPlugin, [], db);

  assert.equal(replies.length, 1);
  assert.match(replies[0], /GEMPA TERBARU/);
  assert.match(replies[0], /M5\.6/);
  assert.match(replies[0], /230 km Tenggara SUMBAWABARAT-NTB/);
  assert.match(replies[0], /mmi\.jpg/);
});

test('.gempa terkini menampilkan daftar bernomor', async () => {
  await warmCache();
  const replies = await callPlugin(gempaPlugin, ['terkini'], makeDb());

  assert.match(replies[0], /GEMPA TERKINI/);
  assert.match(replies[0], /1\. \*M5\.6\*/);
  assert.match(replies[0], /2\. \*M6\.1\*/);
});

test('.gempa dirasakan memakai data feed "dirasakan"', async () => {
  await warmCache();
  const replies = await callPlugin(gempaPlugin, ['dirasakan'], makeDb());

  assert.match(replies[0], /GEMPA DIRASAKAN/);
  assert.match(replies[0], /M5\.6/);
});

test('.gempa dengan pilihan tak dikenal menjelaskan pilihannya', async () => {
  await warmCache();
  const replies = await callPlugin(gempaPlugin, ['bogor'], makeDb());

  assert.match(replies[0], /tidak dikenal/);
  assert.match(replies[0], /\.gempa terkini/);
});

// ── Plugin langganan (.gempasub) ──────────────────────────────────────────

test('perintah .gempasub tidak menabrak .gempa', () => {
  for (const command of ['gempasub', 'langgangempa', 'langganangempa']) {
    assert.equal(gempaSubPlugin.command.test(command), true, command);
  }
  assert.equal(gempaSubPlugin.command.test('gempa'), false);
  assert.equal(gempaSubPlugin.command.test('gempabumi'), false);
});

test('.gempasub tanpa argumen menampilkan bantuan', async () => {
  const replies = await callPlugin(gempaSubPlugin, [], makeDb());
  assert.match(replies[0], /LANGGANAN PERINGATAN GEMPA/);
  assert.match(replies[0], /gempasub 5\.5/);
  assert.match(replies[0], /Peringatan tsunami selalu dikirim/);
});

test('.gempasub 5.5 berlangganan nasional dengan ambang magnitudo', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(gempaSubPlugin, ['5.5'], db);

  assert.match(replies[0], /Berlangganan peringatan gempa/);
  const sub = getSubscription(db, JID);
  assert.equal(sub.minMagnitude, 5.5);
  assert.equal(sub.place, null, 'tanpa kota = seluruh Indonesia');
  assert.equal(sub.sendTo, CHAT_LID);
});

test('.gempasub Bandung memakai geocoder dan menyimpan zona waktu', async () => {
  await warmCache();
  const db = makeDb();
  const replies = await callPlugin(gempaSubPlugin, ['Bandung'], db);

  const sub = getSubscription(db, JID);
  assert.equal(sub.place.name, 'Kota Bandung');
  assert.equal(sub.place.timezone, 'Asia/Jakarta');
  assert.equal(sub.radiusKm, 300);
  assert.match(replies[0], /Radius 300 km/);
});

test('.gempasub Bandung 4.5 menetapkan kota dan magnitudo sekaligus', async () => {
  await warmCache();
  const db = makeDb();
  await callPlugin(gempaSubPlugin, ['Bandung', '4.5'], db);

  const sub = getSubscription(db, JID);
  assert.equal(sub.place.name, 'Kota Bandung');
  assert.equal(sub.minMagnitude, 4.5);
});

test('.gempasub radius mengubah radius saja', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { place: { name: 'Kota Bandung', latitude: -6.9175, longitude: 107.6191, timezone: 'Asia/Jakarta' } });

  const replies = await callPlugin(gempaSubPlugin, ['radius', '250'], db);
  assert.equal(getSubscription(db, JID).radiusKm, 250);
  assert.match(replies[0], /Radius 250 km/);
});

test('.gempasub radius 0 menghapus batas radius', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { place: { name: 'Kota Bandung', latitude: -6.9175, longitude: 107.6191, timezone: 'Asia/Jakarta' }, radiusKm: 300 });

  await callPlugin(gempaSubPlugin, ['radius', '0'], db);
  assert.equal(getSubscription(db, JID).radiusKm, 0);
});

test('.gempasub pause dan lanjut mengubah status', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });

  assert.match((await callPlugin(gempaSubPlugin, ['pause'], db))[0], /dijeda/);
  assert.equal(getSubscription(db, JID).enabled, false);

  assert.match((await callPlugin(gempaSubPlugin, ['lanjut'], db))[0], /aktif lagi/);
  assert.equal(getSubscription(db, JID).enabled, true);
});

test('.gempasub nasional menghapus filter kota', async () => {
  await warmCache();
  const db = makeDb();
  subscribe(db, JID, { place: { name: 'Kota Bandung', latitude: -6.9175, longitude: 107.6191, timezone: 'Asia/Jakarta' }, radiusKm: 300 });

  await callPlugin(gempaSubPlugin, ['nasional'], db);
  const sub = getSubscription(db, JID);
  assert.equal(sub.place, null);
  assert.equal(sub.radiusKm, 0);
});

test('.gempasub stop menghapus langganan', async () => {
  const db = makeDb();
  subscribe(db, JID, { minMagnitude: 5 });

  assert.match((await callPlugin(gempaSubPlugin, ['stop'], db))[0], /dihentikan/);
  assert.equal(getSubscription(db, JID), null);
});

test('.gempasub radius tanpa langganan menjelaskan cara daftar', async () => {
  const replies = await callPlugin(gempaSubPlugin, ['radius', '200'], makeDb());
  assert.match(replies[0], /belum berlangganan/);
  assert.match(replies[0], /gempasub Bandung/);
});

test('.gempasub menolak magnitudo ganda', async () => {
  await warmCache();
  const replies = await callPlugin(gempaSubPlugin, ['4', '5'], makeDb());
  assert.match(replies[0], /satu magnitudo/);
});

test('.gempasub menolak nama kota yang tidak ada', async () => {
  await warmCache();
  const db = makeDb();
  await assert.rejects(
    () => callPlugin(gempaSubPlugin, ['Kotamaya'], db),
    (err) => {
      assert.match(err.message, /tidak ditemukan/);
      return true;
    },
  );
  assert.equal(getSubscription(db, JID), null);
});
