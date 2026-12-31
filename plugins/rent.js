/**
 * Sewa bot per grup (rent).
 *
 * User:
 *   .rent / .sewa                -> info harga & cara sewa (+ QRIS)
 *   .rent <nama grup | link | id> -> ajukan sewa (status pending), owner di-DM
 *   .rentstatus [grup]            -> status & sisa hari
 *   .renew <nama grup | link | id>-> ajukan perpanjangan
 *   (di DM) kirim bukti bayar     -> diteruskan ke owner (handler.all)
 *
 * Dari GRUP, penawaran (harga + QRIS) tidak dipublikasikan ke grup: dikirim
 * via DM ke pengirim, grup cuma dapat singkatan. Lihat deliverOffer().
 *
 * Owner (subcommand .rent):
 *   .rent approve <grup> [nomor penyewa] [hari]   .rent reject <grup> [alasan]
 *   .rent add <grup> [nomor penyewa] [hari]       .rent del <grup>
 *   .rent list                    .rent price <nominal>
 *   .grouplist                    -> daftar semua grup bot + status sewa
 *
 * Semua data tinggal di db.data.rentals (per grup) + db.data.renters
 * (registry penyewa, terpisah dari data.users); lihat lib/rent.js.
 */
import fs from 'node:fs';
import { userError } from '../lib/errors.js';
import { bareNumber, cleanJid, isJidUser, NUMBER_ARG, toJid } from '../lib/functions.js';
import * as Rent from '../lib/rent.js';

const OWNER_SUBS = ['approve', 'reject', 'add', 'del', 'list', 'price'];

/**
 * Kirim QRIS + caption; kalau file QRIS tidak ada, kirim teks saja.
 * @returns {Promise<boolean>} true kalau benar-benar terkirim — dipakai
 *   deliverOffer untuk tahu apakah DM-nya sampai.
 */
async function sendOffer(conn, chat, text, config, db) {
  const s = Rent.rentSettings(db || { data: {} }, config);
  let image = null;
  try {
    if (fs.existsSync(s.qrisPath)) image = fs.readFileSync(s.qrisPath);
  } catch {
    /* QRIS opsional */
  }
  try {
    if (image) await conn.sendMessage(chat, { image, caption: text });
    else await conn.sendMessage(chat, { text });
    return true;
  } catch {
    // GAGAL terkirim (diblokir, privasi, dll) — laporkan, jangan dibungkus senyap.
    return false;
  }
}

/**
 * Kirim penawaran sewa dengan cara yang benar untuk konteksnya.
 *
 * Di DM      -> penawaran dikirim ke chat itu (perilaku lama, tak berubah).
 * Di GRUP    -> penawaran lengkap (harga + QRIS) dikirim via DM ke pengirim,
 *               grup cuma dapat singkatan. Info bayar bukan konsumsi publik —
 *               pola yang sama dengan _rent-guard.js yang DM penambah grup
 *               dan tidak pernah menulis ke grup.
 *
 * Kalau DM gagal, singkatannya jujur menyebut kegagalan alih-alih menyuruh
 * "cek DM" yang tidak pernah terkirim.
 */
async function deliverOffer(m, conn, text, config, db) {
  if (!m.isGroup) return sendOffer(conn, m.chat, text, config, db);

  const delivered = await sendOffer(conn, m.sender, text, config, db);
  const line = delivered
    ? '📩 Cek DM kamu ya — penawaran sewa sudah aku kirim privat.'
    : '📩 Gagal kirim DM ke kamu. Chat bot secara pribadi untuk lihat penawaran sewa.';
  await conn.sendMessage(m.chat, { text: line }, { quoted: m }).catch(() => {});
}

/** Kirim pesan ke semua owner. */
async function notifyOwners(conn, config, text) {
  const owners = config?.bot?.ownerJids || [];
  for (const jid of owners) {
    await conn.sendMessage(jid, { text }).catch(() => {});
  }
}

/** Balasan status sewa untuk .rentstatus. */
function statusText(db, config, jid, subject) {
  const name = subject || jid;
  const status = Rent.rentalStatus(db, jid);
  const rental = Rent.getRental(db, jid);
  if (status === 'active') {
    return `✅ *${name}* — sewa aktif, sisa *${Rent.remainingDays(db, jid)} hari*.\nPerpanjang: ${config.bot.prefix[0]}renew ${jid}`;
  }
  if (status === 'pending') {
    return `⏳ *${name}* — menunggu persetujuan owner (${rental?.renterName || '?'}).`;
  }
  if (status === 'expired') {
    return `⚠️ *${name}* — sewa sudah *kedaluwarsa*. Fitur dikunci. Perpanjang: ${config.bot.prefix[0]}renew ${jid}`;
  }
  return `🔒 *${name}* — belum disewa. Sewa: ${config.bot.prefix[0]}rent ${jid}`;
}

const handler = async (m, ctx) => {
  const { conn, text, args, command, db, config, isOwner } = ctx;
  const p = config.bot.prefix[0];

  try {
    // ── .grouplist (owner) ────────────────────────────────────────────────
    if (command === 'grouplist') {
      if (!isOwner) throw userError('Khusus owner.');
      const groups = await conn.groupFetchAllParticipating?.().catch(() => ({}));
      const list = Object.values(groups || {});
      if (!list.length) return m.reply('Bot tidak ada di grup mana pun.');
      const lines = list.map((g) => {
        const id = g.id || '';
        const status = Rent.rentalStatus(db, id);
        const icon = status === 'active' ? '✅' : status === 'pending' ? '⏳' : status === 'expired' ? '⚠️' : '🔒';
        const sisa = status === 'active' ? ` — sisa ${Rent.remainingDays(db, id)} hari` : '';
        return `${icon} *${g.subject || id}*\n   🆔 ${id}${sisa}`;
      });
      return m.reply([`📋 *DAFTAR GRUP BOT* (${list.length})`, '', ...lines].join('\n'));
    }

    // ── .rentstatus ───────────────────────────────────────────────────────
    if (command === 'rentstatus') {
      let jid;
      let subject;
      if (m.isGroup && !text) {
        jid = m.chat;
        subject = ctx.groupMetadata?.subject;
      } else {
        const resolved = text ? await Rent.resolveGroupJid(conn, text) : null;
        if (!resolved?.jid) throw userError('Grup tidak ditemukan. Sebut nama grup, link, atau id.');
        jid = resolved.jid;
        subject = resolved.subject;
      }
      return m.reply(statusText(db, config, jid, subject));
    }

    // ── .renew ────────────────────────────────────────────────────────────
    if (command === 'renew') {
      if (!text) return m.reply(`Contoh: ${p}renew <nama grup | link | id>`);
      const resolved = await Rent.resolveGroupJid(conn, text);
      if (!resolved?.jid) throw userError('Bot tidak menemukan grup itu.');
      const rental = Rent.getRental(db, resolved.jid);
      if (!rental || (rental.renter !== m.sender && !isOwner)) {
        throw userError('Kamu bukan penyewa grup ini.');
      }
      Rent.requestRent(db, resolved.jid, { renter: rental.renter, renterName: rental.renterName || m.pushName });
      await deliverOffer(m, conn, `Permintaan perpanjangan *${resolved.subject || resolved.jid}* dikirim ke owner. Kirim bukti bayar di chat ini ya.`, config, db);
      await notifyOwners(conn, config, `🔄 Permintaan PERPANJANGAN sewa!\nGrup: *${resolved.subject || resolved.jid}*\nID: ${resolved.jid}\nOleh: ${m.pushName || bareNumber(m.sender)} (${bareNumber(m.sender)})\n\nApprove: ${p}rent approve ${resolved.jid}`);
      return true;
    }

    // ── .rent / .sewa ─────────────────────────────────────────────────────
    if (command === 'rent' || command === 'sewa') {
      const sub = (args[0] || '').toLowerCase();
      if (OWNER_SUBS.includes(sub)) {
        if (!isOwner) throw userError('Khusus owner.');
        return handleOwner(m, ctx, sub, args);
      }

      const s = Rent.rentSettings(db, config);
      const price = s.pricePerMonth ? `Rp${s.pricePerMonth.toLocaleString('id-ID')} / bulan` : '(harga diumumkan owner)';

      if (!text) {
        const info = [
          `🎫 *SEWA BOT*`,
          '',
          `💰 Harga : ${price}`,
          `🗓️ Durasi: ${s.days} hari`,
          '',
          'Cara sewa:',
          `1. Tambahkan bot ke grup (bot auto kirim penawaran sewa)`,
          `2. DM bot: ${p}rent <nama grup | link | id>`,
          `   Contoh : ${p}rent duel standby`,
          '3. Kirim bukti bayar di DM ini',
          '',
          `Perpanjang : ${p}renew <grup>`,
          `Cek status: ${p}rentstatus [grup]`,
          s.helpNumber ? `Kesulitan sewa? Klik link ini untuk DM owner langsung: https://wa.me/${s.helpNumber}` : null,
        ].filter(Boolean).join('\n');
        await deliverOffer(m, conn, info, config, db);
        return true;
      }

      const resolved = await Rent.resolveGroupJid(conn, text);
      if (!resolved?.jid) throw userError('Bot tidak menemukan grup itu. Pastikan nama/link/id benar dan bot sudah jadi anggota grup.');
      const status = Rent.rentalStatus(db, resolved.jid);
      if (status === 'active') {
        return m.reply(`Grup *${resolved.subject || resolved.jid}* sudah punya sewa aktif (sisa ${Rent.remainingDays(db, resolved.jid)} hari).`);
      }
      Rent.requestRent(db, resolved.jid, { renter: m.sender, renterName: m.pushName });
      await deliverOffer(m, conn, `Permintaan sewa *${resolved.subject || resolved.jid}* dikirim ke owner.\nKirim bukti bayar di chat ini ya.`, config, db);
      await notifyOwners(conn, config, `📥 Permintaan SEWA bot!\nGrup: *${resolved.subject || resolved.jid}*\nID: ${resolved.jid}\nOleh: ${m.pushName || bareNumber(m.sender)} (${bareNumber(m.sender)})\n\nApprove: ${p}rent approve ${resolved.jid}`);
      return true;
    }

    return m.reply('Gunakan: .rent | .rentstatus | .renew | .grouplist');
  } catch (err) {
    throw userError(typeof err === 'string' ? err : err.message || 'Terjadi kesalahan.');
  }
};

/** Subcommand owner dari .rent. */
async function handleOwner(m, ctx, sub, args) {
  const { conn, db, config } = ctx;
  const p = config.bot.prefix[0];
  const normalize = async (target) =>
    String(target).includes('@g.us') ? { jid: target, subject: undefined } : (await Rent.resolveGroupJid(conn, target));

  if (sub === 'list') {
    const rows = Object.entries(db.data.rentals || {});
    if (!rows.length) return m.reply('Belum ada data sewa.');
    const lines = rows.map(([jid, r]) => {
      const status = Rent.rentalStatus(db, jid);
      const icon = status === 'active' ? '✅' : status === 'pending' ? '⏳' : '⚠️';
      const renter = r.renterName || bareNumber(r.renter) || '?';
      const sisa = status === 'active' ? ` • sisa ${Rent.remainingDays(db, jid)} hari` : '';
      return `${icon} ${renter} — ${jid}${sisa}`;
    });
    return m.reply([`🗂️ *SEWA* (${rows.length})`, '', ...lines].join('\n'));
  }

  if (sub === 'price') {
    const value = Rent.setPrice(db, args[1]);
    return m.reply(`💰 Harga sewa diubah: Rp${value.toLocaleString('id-ID')} / bulan.`);
  }

  const target = args[1] || '';

  // Format baru: `.rent approve|add <grup> <nomor penyewa> [hari]`.
  // Nomor penyewa opsional; angka 1-4 digit tetap dibaca sebagai durasi.
  let renter = '';
  let daysArg = '';
  const renterOrDays = String(args[2] || '').trim();
  if (renterOrDays && !/^\d{1,4}$/.test(renterOrDays)) {
    const normalized = renterOrDays.replace(/^@/, '');
    if (NUMBER_ARG.test(renterOrDays) || (normalized.includes('@') && isJidUser(cleanJid(normalized)))) {
      renter = toJid(renterOrDays);
      daysArg = args[3] || '';
    } else {
      daysArg = renterOrDays;
    }
  } else {
    daysArg = renterOrDays;
  }
  const days = Number(daysArg) || config.rent.days || 30;

  if (sub === 'del') {
    const resolved = await normalize(target);
    if (!resolved?.jid) throw userError('Grup tidak ditemukan.');
    Rent.removeRental(db, resolved.jid);
    return m.reply(`🗑️ Sewa *${resolved.subject || resolved.jid}* dihapus.`);
  }

  const resolved = await normalize(target);
  if (!resolved?.jid) throw userError('Grup tidak ditemukan. Sebut id/nama/link grup.');

  if (sub === 'approve' || sub === 'add') {
    const current = Rent.getRental(db, resolved.jid);
    const renterJid = renter || current?.renter || '';
    const lookedUpName = renterJid && conn.getName ? await Promise.resolve(conn.getName(renterJid)).catch(() => '') : '';
    const renterName = renterJid
      ? current?.renter === renterJid && current?.renterName
        ? current.renterName
        : lookedUpName || ''
      : '';
    const activated = Rent.activateRent(db, resolved.jid, {
      renter: renterJid,
      renterName,
      days,
      by: m.sender,
      now: Date.now(),
    });
    const until = new Date(Date.now() + days * 86400000).toLocaleDateString('id-ID');
    if (activated.renter) {
      await conn
        .sendMessage(activated.renter, {
          text: `✅ Sewa *${resolved.subject || resolved.jid}* aktif. Durasi ${days} hari (s.d. ${until}). Kamu sekarang terdaftar sebagai penyewa dan mendapat akses tanpa limit.`,
        })
        .catch(() => {});
    }
    return m.reply(`✅ Sewa *${resolved.subject || resolved.jid}* aktif ${days} hari (s.d. ${until}).`);
  }

  if (sub === 'reject') {
    const reason = args.slice(2).join(' ') || '(tanpa alasan)';
    Rent.rejectRent(db, resolved.jid, { by: m.sender, reason });
    return m.reply(`❌ Sewa *${resolved.subject || resolved.jid}* ditolak. Alasan: ${reason}`);
  }

  return m.reply(`Subcommand: ${p}rent approve|reject|add|del|list|price\nApprove/add: <id grup> [nomor penyewa] [hari]`);
}

const PROOF_THROTTLE_MS = 10 * 60 * 1000;

/**
 * Forward bukti bayar: pesan apa pun (teks/gambar) yang dikirim user berstatus
 * pending di DM diteruskan ke owner. Hanya berjalan saat pesan BUKAN command.
 */
handler.all = async (m, { db, conn, config, ...ctx }) => {
  if (m.isGroup || m.fromMe || !m.sender) return;
  const now = Date.now();
  const pendings = Object.entries(db.data.rentals || {}).filter(
    ([, r]) => r.status === 'pending' && r.renter === m.sender && now - (r.lastProofAt || 0) >= PROOF_THROTTLE_MS,
  );
  if (!pendings.length) return;

  const groupsText = pendings.map(([jid, r]) => `• ${r.renterName || bareNumber(jid)} → ${jid}`).join('\n');
  const caption = `🧾 Bukti bayar dari *${m.pushName || bareNumber(m.sender)}*\nUntuk sewa:\n${groupsText}\n\nApprove: ${config.bot.prefix[0]}rent approve <id grup>`;

  if (m.mtype === 'image') {
    const buffer = await m.download().catch(() => null);
    if (buffer) {
      for (const jid of config?.bot?.ownerJids || []) await conn.sendMessage(jid, { image: buffer, caption }).catch(() => {});
    } else {
      for (const jid of config?.bot?.ownerJids || []) await conn.sendMessage(jid, { text: caption }).catch(() => {});
    }
  } else {
    const body = m.text ? `${caption}\n\n📝 ${m.text.slice(0, 500)}` : caption;
    for (const jid of config?.bot?.ownerJids || []) await conn.sendMessage(jid, { text: body }).catch(() => {});
  }

  for (const [, r] of pendings) r.lastProofAt = now;
  db.touch();
};

handler.help = ['rent', 'sewa', 'rentstatus', 'renew', 'grouplist'];
handler.tags = ['main'];
handler.command = /^(rent|sewa|rentstatus|renew|grouplist)$/i;

export default handler;
