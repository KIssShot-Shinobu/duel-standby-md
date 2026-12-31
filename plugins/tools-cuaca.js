/**
 * Cuaca terkini & prakiraan 3 hari (Open-Meteo, tanpa API key).
 *
 *   .cuaca              -> pakai kota yang disimpan (kalau ada)
 *   .cuaca Bandung      -> cuaca satu kota
 *   .cuacaset Bandung   -> simpan kota default untukmu
 *
 * Nama kota divalidasi lewat geocoding Open-Meteo sebelum disimpan, jadi salah
 * ketik tidak ikut tersimpan. Biaya limit hanya dikenakan saat benar-benar
 * mengambil cuaca — `.cuacaset` gratis.
 */
import { buildCuacaText, fetchForecast, geocodeCity } from '../lib/cuaca.js';
import { consumeLimit } from '../lib/permissions.js';
import { userError } from '../lib/errors.js';

const MAX_QUERY = 60;

/** Rapikan input kota: buang spasi berlebih & batasi panjang. */
const cleanQuery = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);

const handler = async (m, { args, text, config, db, user, command, usedPrefix }) => {
  const name = command.toLowerCase();
  const query = cleanQuery((args || []).join(' ') || text);

  if (name === 'cuacaset') {
    if (!query) {
      return m.reply(`Contoh: ${usedPrefix}cuacaset Bandung\nSetelah disimpan, cukup ketik ${usedPrefix}cuaca.`);
    }

    let place;
    try {
      place = await geocodeCity(query);
    } catch {
      throw userError('Gagal memeriksa nama kota. Coba lagi sebentar.');
    }
    if (!place) throw userError(`Kota *${query}* tidak ditemukan. Coba nama lain, misalnya *Bandung* atau *Jakarta*.`);

    user.kota = place.name;
    db.touch();
    const label = [place.name, place.region, place.country].filter(Boolean).join(', ');
    return m.reply(`✅ Kota disimpan: *${label}*\nSekarang cukup ketik ${usedPrefix}cuaca.`);
  }

  const target = query || String(user.kota || '').trim();
  if (!target) {
    return m.reply(
      [
        `Contoh: ${usedPrefix}cuaca Bandung`,
        '',
        `💡 Simpan kota sekali dengan ${usedPrefix}cuacaset Bandung,`,
        `lalu cukup ketik ${usedPrefix}cuaca.`,
      ].join('\n'),
    );
  }

  const limit = consumeLimit(db, user, { limit: 1 }, config);
  if (!limit.ok) return m.reply(config.messages?.limit || '_Limit kamu habis._');

  await m.react('⏳').catch(() => {});

  let place;
  let forecast;
  try {
    place = await geocodeCity(target);
    if (!place) throw userError(`Kota *${target}* tidak ditemukan. Coba nama lain.`);
    forecast = await fetchForecast(place);
  } catch (err) {
    if (err?.friendly) throw err;
    throw userError('Data cuaca sedang tidak bisa diambil. Coba lagi nanti.');
  }

  await m.react('✅').catch(() => {});
  return m.reply(buildCuacaText(place, forecast));
};

handler.help = ['cuaca', 'cuacaset'];
handler.tags = ['tools'];
handler.command = /^(cuaca|weather|cekcuaca|cuacaset)$/i;
// Limit dipotong manual hanya saat mengambil cuaca (lihat consumeLimit di atas).
handler.limit = false;

export default handler;
