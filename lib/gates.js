/**
 * Keputusan gating murni untuk handler.
 *
 * Handler tetap mengorkestrasi menu-config, rent, limit, reply, dan eksekusi
 * plugin. Modul ini hanya menjawab: pesan ditolak karena apa, pesan balasan
 * config mana yang dipakai, dan apakah hasil handler menyertakan reward.
 * Urutan pemeriksaan dipertahankan persis dari handler lama.
 */

function reject(reason, { messageKey = null, includeReward = false } = {}) {
  return { allowed: false, reason, messageKey, includeReward };
}

const ALLOW = Object.freeze({ allowed: true, reason: null, messageKey: null, includeReward: false });

/** Gate mode bot sebelum menu-config diperiksa. */
export function evaluateModeGates({ mode, pcOnly, gcOnly, isGroup, isOwner, isMods }) {
  if (mode === 'self' && !isOwner && !isMods) return reject('self-mode', { includeReward: true });
  if (pcOnly && isGroup) return reject('pconly', { includeReward: true });
  // gcOnly mematikan DM untuk semua orang kecuali moderator.
  if (gcOnly && !isGroup && !isMods) return reject('gconly', { includeReward: true });
  return ALLOW;
}

/** Gate user/chat setelah menu-config, sebelum rent. */
export function evaluateChatGates({ banned, mute, expired, now = Date.now(), isOwner, isAdmin }) {
  if (banned) return reject('banned', { messageKey: 'banned', includeReward: true });
  if (mute && !isOwner && !isAdmin) return reject('muted', { includeReward: true });
  if (expired && now > expired && !isOwner) return reject('expired-chat', { includeReward: true });
  return ALLOW;
}

/** Gate flag plugin setelah rent, sebelum limit. */
export function evaluatePluginGates({ plugin, isGroup, isOwner, isMods, isPremium, isAdmin, isBotAdmin, registered }) {
  if (plugin.owner && !isOwner) return reject('need-owner', { messageKey: 'owner' });
  // Plugin mods boleh owner maupun moderator; plugin owner tetap owner saja.
  if (plugin.mods && !isMods && !isOwner) return reject('need-mods', { messageKey: 'mods' });
  if (plugin.premium && !isPremium && !isMods) return reject('need-premium', { messageKey: 'premium' });
  if (plugin.admin && !isAdmin) return reject('need-admin', { messageKey: 'admin' });
  if (plugin.botAdmin && isGroup && !isBotAdmin) return reject('need-bot-admin', { messageKey: 'botAdmin' });
  if (plugin.group && !isGroup) return reject('need-group', { messageKey: 'group' });
  if (plugin.private && isGroup) return reject('need-private', { messageKey: 'private' });
  if (plugin.register && !registered && !isMods) return reject('need-register', { messageKey: 'register' });
  return ALLOW;
}

export default { evaluateModeGates, evaluateChatGates, evaluatePluginGates };
