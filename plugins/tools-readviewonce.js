/**
 * Buka media "sekali lihat" (view-once).
 *   .rvo   -> reply sebuah foto/video/audio sekali lihat
 */
import { userError } from '../lib/errors.js';

const VIEW_ONCE_KEYS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];

/** Pesan sekali lihat bisa datang terbungkus atau sudah terbuka (viewOnce: true). */
function isViewOnce(content) {
  if (!content) return false;
  if (content.viewOnce === true) return true;
  return VIEW_ONCE_KEYS.some((key) => content[key]?.message);
}

function mimeOf(target) {
  return target?.msg?.mimetype || '';
}

const handler = async (m, { conn, usedPrefix, command }) => {
  const target = m.quoted || m;
  const inner = target?.message || target?.content;

  if (!isViewOnce(inner) && target?.msg?.viewOnce !== true) {
    throw userError(
      `Reply foto, video, atau audio *sekali lihat* dengan *${usedPrefix}${command}* untuk melihatnya lagi.`,
    );
  }

  let buffer;
  try {
    buffer = await target.download();
  } catch {
    throw userError('Media sekali lihat sudah hangus atau gagal diunduh. Minta kirim ulang.');
  }
  if (!buffer?.length) throw userError('Media sekali lihat kosong. Minta kirim ulang.');

  const mime = mimeOf(target);

  switch (target.mtype) {
    case 'imageMessage':
      return conn.sendImage(m.chat, buffer, '', m);
    case 'videoMessage':
    case 'ptvMessage':
      return conn.sendVideo(m.chat, buffer, '', m);
    case 'audioMessage':
      return conn.sendAudio(m.chat, buffer, { ptt: Boolean(target.msg?.ptt), mimetype: mime || 'audio/ogg', target: m });
    case 'documentMessage':
      return conn.sendDocument(m.chat, buffer, target.msg?.fileName || 'file', '', m, { mimetype: mime });
    default:
      throw userError('Jenis media sekali lihat ini belum didukung.');
  }
};

handler.help = ['rvo (reply sekali lihat)'];
handler.tags = ['tools'];
handler.command = /^(rvo|readvo|readviewonce|lihatsekali|sekali)$/i;
handler.limit = true;

export default handler;
