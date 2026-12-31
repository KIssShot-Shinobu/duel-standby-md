# Sticker Audio — Reverse-Engineering Notes

Target: the uncommitted `sticker-audio` feature — [plugins/sticker-audio.js](../plugins/sticker-audio.js),
[lib/sticker-audio.js](../lib/sticker-audio.js), [tests/sticker-audio.test.js](../tests/sticker-audio.test.js).

Method: full source read, the feature's tests executed, and comparison of the wire schema against two
independent protobuf sources. No WhatsApp device was involved, so "plays on a phone" remains unproven
(see §7). REA was not used: this is complete readable source, not a shipped binary.

Status: working code, 3/3 tests green, not yet committed.

---

## 1. What it does

Attaches a voice track to a sticker, so the sticker makes a sound when tapped. WhatsApp added this as
"sound stickers" / "sticker with audio" ([WABetaInfo](https://wabetainfo.com/whatsapp-is-rolling-out-new-sound-sticker-messages-on-android)).

One command, `sa` (aliases `stcaudio`, `saudio`, `stikeraudio`), with three shapes:

- reply to a **video with sound** → one message: animated sticker + that video's audio;
- reply to **photo/sticker**, then reply to **audio/VN** → the two halves are joined into one sticker;
- `sa set` / `sa reset` → save visual only / clear the saved halves.

## 2. File map

| File | Lines | Responsibility |
| --- | --- | --- |
| [lib/sticker-audio.js](../lib/sticker-audio.js) | 210 | Protobuf encode + decode patches, send primitive, MP4 muxer |
| [plugins/sticker-audio.js](../plugins/sticker-audio.js) | 172 | Command surface, draft state machine, media conversion, UX |
| [tests/sticker-audio.test.js](../tests/sticker-audio.test.js) | 92 | Encoder round-trip (field 26) + send primitive with a mocked socket |
| [plugins/tools-sticker-audio-mp4.js](../plugins/tools-sticker-audio-mp4.js) | 88 | `.tomp4audio` — reads the audio back out (§10) |
| [tests/sticker-audio-mp4.test.js](../tests/sticker-audio-mp4.test.js) | 163 | Decode patch, unknown-field skipping, real ffmpeg mux |

The split is clean: the lib knows nothing about commands or drafts, the plugin never touches protobuf.

## 3. Runtime flow

Draft store: `drafts: Map<owner, { sticker?, audio?, touched }>` at
[plugins/sticker-audio.js:20](../plugins/sticker-audio.js#L20), TTL 10 min, hard cap 200 entries,
swept lazily on every read/write.

| Input (as reply) | `.sa` | `.sa set` |
| --- | --- | --- |
| video with audio | sticker + audio in one message | sticker only, saved to draft |
| video without audio | plain sticker + "no audio track" notice (or a leftover draft audio — see F3) | sticker only, saved |
| photo / sticker | save visual; sends immediately if audio was already saved | save visual only |
| audio / voice note | save audio; sends immediately if visual was already saved | **same as `.sa`** (see F7) |
| nothing, draft complete | sends the draft, then clears it (undocumented but real) | — |
| nothing, draft incomplete | prints the guide | — |

Every invocation wraps work in `react('⏳') … finally react('')`, and user-facing failures go through
`userError`, so the core masks only genuine technical faults.

## 4. The protocol hack

### Premise

WhatsApp carries the sound inside `StickerMessage` as field **26**, an `AudioMessage`. Baileys 6.7.24
(the pinned version) has no such field in its generated protobuf, so `proto.Message.encode()` silently
drops it. The library therefore patches the generated encoder at import time
([lib/sticker-audio.js:15-24](../lib/sticker-audio.js#L15)):

```js
const encodeSticker = proto.Message.StickerMessage.encode;
proto.Message.StickerMessage.encode = function (message, writer) {
  const w = encodeSticker(message, writer);
  if (message?.audioMessage) {
    w.uint32((26 << 3) | 2).fork();
    proto.Message.AudioMessage.encode(message.audioMessage, w);
    w.ldelim();
  }
  return w;
};
```

### Why this works

1. **Late binding.** protobufjs' generated `Message.encode` resolves the nested encoder through
   `$root.Message.StickerMessage.encode` at call time, not a captured reference, so the patch applies
   to every later encode — including Baileys' own send path
   (`encodeWAMessage = message => writeRandomPadMax16(proto.Message.encode(message).finish())`,
   `node_modules/@whiskeysockets/baileys/lib/Utils/generics.js:69`).
2. **Field order is irrelevant** in protobuf. Appending field 26 after the declared fields is legal
   wire format; the outer `stickerMessage` length-delimited frame is written *after* the nested
   encoder returns, so the appended bytes are counted correctly.
3. **`fork()` / `ldelim()`** is exactly protobufjs' own idiom for a nested message, not an invention.

Normal stickers hit the `if` and return the original writer untouched — zero behaviour change.

### Schema evidence

| Source | `StickerMessage` fields | Has `audioMessage`? |
| --- | --- | --- |
| Local Baileys 6.7.24 | 1–13, 16–18 | no |
| Baileys `master` `WAProto.proto` (fetched today) | 1–13, 16–23 (`mediaKeyDomain = 23`) | no |
| `wppconnect-team/wa-proto` (independent, WA Web extraction) | … 23, `premium = 24`, `emojis = 25`, `oneof audio { Message.AudioMessage audioMessage = 26; }` | **yes, field 26** |

So the field number is right, and it sits in a `oneof` — which is wire-compatible with the patch,
because protobuf `oneof` members are ordinary optional fields on the wire.

**Consequence (as originally found):** a *write-only* capability — encoding works, decoding a sound
sticker sent by someone else dropped field 26. That gap is now closed by a second patch, added for
`.tomp4audio` (§10): `StickerMessage.decode` is wrapped and the sub-message bytes are re-scanned for
field 26. Reading and writing are therefore symmetric again on this Baileys version.

## 5. Media pipeline

| Step | Helper | Detail |
| --- | --- | --- |
| Classify | `media.detectMediaKind` | gif / animated webp / video / image / audio |
| Visual → WebP | `media.videoToWebp({ seconds: 10 })` or `media.imageToWebp()` | animation preserved; sharp first, ffmpeg fallback |
| Metadata | `media.addExif(webp, pack)` | packname/author from config |
| Sound → Opus | `media.toPTT(raw, { seconds: 10 })` | `-vn -ar 48000 -ac 1 -c:a libopus -b:a 64k -f ogg` |
| Upload | `prepareWAMessageMedia` ×2 in parallel | sticker + audio uploaded separately |
| Send | `relayMessage` | one message, `stickerMessage.audioMessage` attached, quoted to the trigger |

`toPTT` strips video (`-vn`), which is why passing the whole video buffer to `extractAudio()` works.

## 6. Findings

Ordered by how much they can bite.

**F1 — Drafts are keyed by sender only, not by chat.** `const owner = m.sender`
([plugins/sticker-audio.js:102](../plugins/sticker-audio.js#L102)). A sticker saved in group A can be
completed by an audio reply in group B, or in a DM. Nothing leaks to other people, but one user's
draft follows them across chats, which is surprising and can produce a sticker in the wrong room.
*Fix:* `const owner = \`${m.chat}:${m.sender}\``, one line.

**F2 — The audio branch stores `null` without noticing.** At
[plugins/sticker-audio.js:145](../plugins/sticker-audio.js#L145) the result of `media.toPTT` is saved
as-is. On ffmpeg failure it is `null`. If no visual is saved yet, the reply still says "Audio sudah
disimpan" and the *next* step throws "Bagian stiker atau audio belum lengkap"; if a visual was already
saved, the same invocation throws immediately after claiming success. Either way the draft sits
poisoned for 10 minutes. *Fix:* validate `ptt?.length` before `keepDraft`, throw `userError` otherwise
(the video path already does this via `extractAudio`).

**F3 — A video without sound can inherit an old draft audio.** Line
[126](../plugins/sticker-audio.js#L126): `ptt = (await extractAudio(raw)) || saved?.audio || null`.
If the video has no track and a draft audio exists, the sticker goes out with *that* audio and the
"no audio track" notice never fires. *Fix:* only fall back when the user asked for a merge
(e.g. explicit `set` flow), or drop the fallback entirely.

**F4 — Inbound sound stickers lost their audio (fixed).** It was the Baileys decoder, not the plugin,
so the fix belongs in the same place as the encoder patch. `StickerMessage.decode` is now wrapped and
rescans its own byte range for field 26 (§10). Without that patch imported, `.tomp4audio` would see a
silent sticker — the symptom to look for if the plugin ever reports "tidak punya audio" for a sticker
that clearly has sound.

**F5 — The tests prove the encoder, not WhatsApp.** `audioFieldOf()` is a hand-rolled varint walker in
the test; it asserts the same field number the encoder writes, so on its own it would pass even with a
wrong number. The number is corroborated externally (wppconnect schema), not by these tests. A real
fixture — captured bytes from a phone-sent sound sticker — would close that gap.

**F6 — Hot reload drops drafts.** `drafts` lives in the plugin module, and plugin reloads are
cache-busted (`lib/plugins.js:110`). Editing any plugin file mid-flow discards a saved half.

**F7 — `sa set` only differs for video.** For photo/sticker it matches the default path, and for audio
it still saves the audio. The option means "visual only" for video and nothing elsewhere.

**F8 — Two-step assembly costs two limits.** `handler.limit = true`, so merging visual + audio spends
2 limits. Fine if intended; easy to miss when pricing the feature.

Design choices worth keeping: the patch is installed once (lib module stays cached across plugin
reloads, so no double-encoding), the plain-sticker fallback in `deliver()` degrades gracefully, and the
reaction is cleared in `finally` so the hourglass never sticks.

## 7. What is actually proven

| Claim | Status | Evidence |
| --- | --- | --- |
| Field 26 is appended and included in the sticker frame length | proven | `tests/sticker-audio.test.js` test 1 |
| Normal stickers are byte-identical (no field 26) | proven | test 2 |
| Upload + single `relayMessage` with audio attached | proven | test 3 (mocked socket) |
| Real send path uses the patched encoder | proven from source | `generics.js:69` |
| Field 26 = `AudioMessage` in `oneof audio` | proven externally | wppconnect proto |
| WhatsApp clients play the result | **unproven** | needs a device |
| Bot can decode an inbound sound sticker | proven | `tests/sticker-audio-mp4.test.js` round-trip |

## 8. How to prove it end to end

1. Pair a spare number, send a 5-second voice note + a sticker, run `.sa` twice (visual, then audio).
2. Check on Android **and** iOS: does the sticker animate *and* play? Note whether playback needs a tap.
3. If silent: log the outbound bytes from `encodeWAMessage` and compare the `StickerMessage` field set
   with a sound sticker sent by a real phone (expected `24/25/26`). A missing `26` means the patch
   never reached the wire; a present `26` that is ignored means a client/field-shape problem.
4. Ask a phone to send a sound sticker to the bot and decode the raw payload: if field 26 appears,
   encoding is right and only rendering needs checking.

## 9. Suggested order of work

1. F2 and F3 — both are correctness bugs inside the plugin, one-line-ish fixes, no protocol risk.
2. F1 — decide whether drafts are per-chat (probably yes) before the feature ships.
3. Device test from §8 — the only thing standing between "tests pass" and "users hear it".
4. F5 — add a captured-bytes fixture so the field number is no longer self-referential.
5. Done: the decoder now understands field 26, which is what makes `.tomp4audio` possible (§10).

## 10. Reading sound stickers back out (`.tomp4audio`)

Added after the first pass: [plugins/tools-sticker-audio-mp4.js](../plugins/tools-sticker-audio-mp4.js),
backed by the decoder patch in [lib/sticker-audio.js](../lib/sticker-audio.js).

- Commands: `.tomp4audio` / `.mp4audio` / `.tomp4a`, 1 limit. `.tomp4` stays silent-only.
- Flow: `m.quoted.msg` → `audioMessage` → `webpToMp4(sticker)` → mux Opus into MP4 (H.264 + AAC).
- The decoder scan skips unknown fields by wire type, including `premium = 24` and `emojis = 25`; a
  fixed-width skip would lose the audio that follows them.
- `contextInfo.quotedMessage` is decoded through the same patched type, so replying to a sound sticker
  works without extra plumbing.
- Output uses `frag_keyframe+empty_moov`; `+faststart` fails with EINVAL on a non-seekable pipe.
- Visual frames come from the same `webpToMp4` path as `.tomp4`, so the picture matches the silent
  conversion exactly.
- Tests: 11 in [tests/sticker-audio-mp4.test.js](../tests/sticker-audio-mp4.test.js) — decode round-trip,
  field 24/25 skipping, empty-input rejection, and a real ffmpeg mux asserting two tracks (`avc1`,
  `mp4a`).
- Still unproven on a device: whether WhatsApp *plays* a received `.mp4` made this way (it is a normal
  video message, so this is a much lower risk than the sticker-with-sound case).
