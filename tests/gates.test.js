import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateChatGates, evaluateModeGates, evaluatePluginGates } from '../lib/gates.js';

const base = {
  mode: 'public',
  pcOnly: false,
  gcOnly: false,
  isGroup: true,
  isOwner: false,
  isMods: false,
  isAdmin: false,
  isBotAdmin: false,
  isPremium: false,
  banned: false,
  mute: false,
  expired: 0,
  registered: true,
  plugin: {},
};

test('mode gates mempertahankan urutan self, pcOnly, gcOnly', () => {
  assert.equal(evaluateModeGates({ ...base, mode: 'self', pcOnly: true }).reason, 'self-mode');
  assert.equal(evaluateModeGates({ ...base, mode: 'self', isMods: true }).allowed, true);
  assert.equal(evaluateModeGates({ ...base, pcOnly: true }).reason, 'pconly');
  assert.equal(evaluateModeGates({ ...base, gcOnly: true, isGroup: false }).reason, 'gconly');
  assert.equal(evaluateModeGates({ ...base, gcOnly: true, isGroup: false, isMods: true }).allowed, true);
});

test('chat gates mempertahankan banned, mute, expired dan reward', () => {
  assert.deepEqual(evaluateChatGates({ ...base, banned: true, mute: true }), {
    allowed: false,
    reason: 'banned',
    messageKey: 'banned',
    includeReward: true,
  });
  assert.equal(evaluateChatGates({ ...base, mute: true, isAdmin: true }).allowed, true);
  assert.equal(evaluateChatGates({ ...base, expired: 10, now: 11 }).reason, 'expired-chat');
  assert.equal(evaluateChatGates({ ...base, expired: 10, now: 11, isOwner: true }).allowed, true);
});

test('plugin gates mempertahankan urutan flag dan pengecualian owner/mods', () => {
  assert.equal(evaluatePluginGates({ ...base, plugin: { owner: true, mods: true }, isMods: true }).reason, 'need-owner');
  assert.equal(evaluatePluginGates({ ...base, plugin: { mods: true }, isOwner: true }).allowed, true);
  assert.equal(evaluatePluginGates({ ...base, plugin: { premium: true }, isMods: true }).allowed, true);
  assert.equal(evaluatePluginGates({ ...base, plugin: { admin: true } }).reason, 'need-admin');
  assert.equal(evaluatePluginGates({ ...base, plugin: { botAdmin: true } }).reason, 'need-bot-admin');
  assert.equal(evaluatePluginGates({ ...base, plugin: { group: true }, isGroup: false }).reason, 'need-group');
  assert.equal(evaluatePluginGates({ ...base, plugin: { private: true } }).reason, 'need-private');
  assert.equal(evaluatePluginGates({ ...base, plugin: { register: true }, registered: false }).reason, 'need-register');
  assert.equal(evaluatePluginGates({ ...base, plugin: { register: true }, registered: false, isMods: true }).allowed, true);
});
