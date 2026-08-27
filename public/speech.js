export const DEFAULT_SPEECH_SETTINGS = Object.freeze({
  rate: 0.92,
  pitch: 1.02,
  volume: 1,
  leadInMs: 90,
  pauseMs: 130,
  maxSegmentLength: 110,
});

const NATURAL_VOICE_HINT = /natural|neural|online|premium|enhanced/iu;
const LEGACY_VOICE_HINT = /desktop|eSpeak|classic|compact|legacy/iu;

export function formatSpeechText(value) {
  if (typeof value !== "string") return "";

  const cleaned = value
    .replace(/```(?:\w+)?\s*([\s\S]*?)```/gu, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/giu, "link yang ada di layar")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    .replace(/^\s*(?:[-*+] |\d+[.)]\s+)/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/\bTTS\b/gu, "T T S")
    .replace(/\bSTT\b/gu, "S T T")
    .replace(/\bAPI\b/gu, "A P I")
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/\(\s*\)/gu, "")
    .replace(/([.!?…])?[ \t]*\n+[ \t]*/gu, (_, ending) => `${ending || "."} `)
    .replace(/\s*;\s*/gu, ". ")
    .replace(/\s*:\s+(?=[A-Z0-9])/gu, ". ")
    .replace(/\s+([,.?!])/gu, "$1")
    .replace(/\.{4,}/gu, "...")
    .replace(/\?{2,}/gu, "?")
    .replace(/!{2,}/gu, "!")
    .replace(/\.[!?]+/gu, ".")
    .replace(/\s{2,}/gu, " ")
    .trim()
    .replace(/^["“”']+|["“”']+$/gu, "");

  return cleaned;
}

export function splitSpeechSegments(text, options = {}) {
  const normalizedOptions = typeof options === "number" ? { maxLength: options } : options;
  const { maxLength = DEFAULT_SPEECH_SETTINGS.maxSegmentLength } = normalizedOptions;
  const formatted = formatSpeechText(text);
  if (!formatted) return [];

  const sentences = formatted.match(/[^.!?]+(?:\.\.\.|[.!?]|$)/gu) || [formatted];
  const segments = [];
  let current = "";

  for (const sentence of sentences.map((item) => item.trim()).filter(Boolean)) {
    for (const piece of splitLongSegment(sentence, maxLength)) {
      if (!current) {
        current = piece;
      } else if (`${current} ${piece}`.length <= maxLength) {
        current = `${current} ${piece}`;
      } else {
        segments.push(current);
        current = piece;
      }
    }
  }
  if (current) segments.push(current);
  return segments;
}

function splitLongSegment(value, maxLength) {
  const limit = Number.isInteger(maxLength) && maxLength > 0
    ? maxLength
    : DEFAULT_SPEECH_SETTINGS.maxSegmentLength;
  const pieces = [];
  let remaining = value.trim();
  while (remaining.length > limit) {
    let boundary = remaining.lastIndexOf(" ", limit);
    if (boundary < 1) boundary = limit;
    pieces.push(remaining.slice(0, boundary).trim());
    remaining = remaining.slice(boundary).trimStart();
  }
  if (remaining) pieces.push(remaining);
  return pieces;
}

export function rankVoices(voices, locale = "id-ID") {
  return [...voices]
    .map((voice, index) => ({ voice, index, score: scoreVoice(voice, locale) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ voice }) => voice);
}

export function chooseVoice(voices, preferredVoiceUri = "", locale = "id-ID") {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const preferred = voices.find((voice) => voice.voiceURI === preferredVoiceUri);
  return preferred || rankVoices(voices, locale)[0] || null;
}

function scoreVoice(voice, locale) {
  const language = String(voice.lang || "").toLowerCase();
  const target = locale.toLowerCase();
  const name = String(voice.name || "");
  let score = 0;

  if (language === target) score += 120;
  else if (language.startsWith("id")) score += 100;
  else if (language.startsWith("en")) score += 40;
  if (NATURAL_VOICE_HINT.test(name)) score += 35;
  if (LEGACY_VOICE_HINT.test(name)) score -= 35;
  if (voice.default) score += 5;
  return score;
}
