import assert from "node:assert/strict";
import test from "node:test";

import {
  chooseVoice,
  formatSpeechText,
  splitSpeechSegments,
} from "../public/speech.js";

test("speech formatter removes screen-only syntax and excessive punctuation", () => {
  assert.equal(
    formatSpeechText('**Ketemu.** Function `mergeDataNew()` ada di [Meetings](https://example.com).!!!'),
    "Ketemu. Function merge Data New ada di Meetings.",
  );
});

test("speech formatter preserves every sentence in a long reply", () => {
  const formatted = formatSpeechText(
    "Satu. Dua. Tiga. Empat. Yang ini mau langsung gue fix, atau kita bahas dulu?",
  );
  assert.equal(
    formatted,
    "Satu. Dua. Tiga. Empat. Yang ini mau langsung gue fix, atau kita bahas dulu?",
  );
});

test("speech formatter creates short utterance groups", () => {
  assert.deepEqual(
    splitSpeechSegments(
      "Oke, ketemu. Masalahnya ada di auth service. Fix-nya kecil.",
      35,
    ),
    ["Oke, ketemu.", "Masalahnya ada di auth service.", "Fix-nya kecil."],
  );
});

test("speech segmentation keeps all words from long sentences", () => {
  const text = "Ini kalimat panjang tanpa jeda yang tetap harus dibaca lengkap sampai kata terakhir.";
  const segments = splitSpeechSegments(text, 24);
  assert.equal(segments.join(" "), text);
  assert.ok(segments.every((segment) => segment.length <= 24));
});

test("voice selection prefers an Indonesian natural voice without hardcoding a name", () => {
  const voices = [
    { name: "Legacy Indonesian Desktop", lang: "id-ID", voiceURI: "legacy" },
    { name: "English Natural", lang: "en-US", voiceURI: "english" },
    { name: "Indonesian Online Natural", lang: "id-ID", voiceURI: "natural" },
  ];
  assert.equal(chooseVoice(voices).voiceURI, "natural");
  assert.equal(chooseVoice(voices, "english").voiceURI, "english");
});
