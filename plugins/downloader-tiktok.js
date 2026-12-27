/**
 * Unduh video TikTok tanpa watermark (endpoint publik tikwm.com).
 *
 * Catatan jujur: ini endpoint pihak ketiga gratis, bisa berubah/limit kapan saja.
 * Kalau gagal, bot akan menampilkan pesan error yang jelas (bukan crash).
 *
 *   .tiktok https://www.tiktok.com/@user/video/123
 */
import { assertAllowedUrl, fetchBuffer, fetchJson, formatBytes } from '../lib/functions.js';

const ENDPOINT = 'https://www.tikwm.com/api/';

const handler = async (m, { conn, text, config, usedPrefix }) => {
  const rawUrl = text?.split(/\s+/)[0] || m.quoted?.text?.split(/\s+/)[0];
  let url;
  try {
    url = assertAllowedUrl(rawUrl, ['tiktok.com', '.tiktok.com', 'douyin.com', '.douyin.com']).toString();
  } catch {
    return m.reply(`Contoh: ${usedPrefix}tiktok https://www.tiktok.com/@user/video/123`);
  }

  await m.reply(config.messages.wait);
  const json = await fetchJson(`${ENDPOINT}?url=${encodeURIComponent(url)}&hd=1`, { timeout: 45000, allowedHosts: ['www.tikwm.com'], maxBytes: 2 * 1024 * 1024 });
  if (json?.code !== 0 || !json?.data) throw new Error(json?.msg || 'Gagal mengambil data TikTok');

  const data = json.data;
  const mediaUrl = data.hdplay || data.play;
  if (!mediaUrl) throw new Error('Tidak ada URL video pada respons.');

  const caption = [
    `🎵 *${data.title || 'TikTok'}*`,
    data.author?.nickname ? `👤 ${data.author.nickname}` : null,
    `⏱️ ${data.duration || 0}s • 👁️ ${data.play_count ?? '-'} • ❤️ ${data.digg_count ?? '-'}`,
    data.music_info?.title ? `🎧 ${data.music_info.title}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const buffer = await fetchBuffer(mediaUrl, { timeout: 60000, maxBytes: config.media.maxUploadBytes });
  await conn.sendVideo(m.chat, buffer, caption, m);
  return formatBytes(buffer.length);
};

handler.help = ['tiktok', 'tt'];
handler.tags = ['downloader'];
handler.command = /^(tiktok|tt|ttdl)$/i;
handler.limit = true;

export default handler;

