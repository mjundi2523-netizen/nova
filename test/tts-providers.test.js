import assert from "node:assert/strict";
import test from "node:test";

import { CartesiaProvider } from "../src/tts/cartesia-provider.js";
import { ElevenLabsProvider } from "../src/tts/elevenlabs-provider.js";
import { TTSProviderError } from "../src/tts/provider.js";

const audioResponse = (type = "audio/wav", extraHeaders = {}) => new Response(
  new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]),
  { status: 200, headers: { "Content-Type": type, ...extraHeaders } },
);

test("Cartesia sends Indonesian speech text and returns WAV audio", async () => {
  const calls = [];
  const provider = new CartesiaProvider({
    apiKey: "test-cartesia-key",
    voiceId: "voice-cartesia",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return audioResponse("audio/wav", { "x-credits-remaining": "321" });
    },
  });
  const result = await provider.speak("Oke, ketemu.");
  const payload = JSON.parse(calls[0].options.body);

  assert.equal(calls[0].url, "https://api.cartesia.ai/tts/bytes");
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-cartesia-key");
  assert.equal(calls[0].options.headers["Cartesia-Version"], "2026-08-14");
  assert.equal(payload.transcript, "Oke, ketemu.");
  assert.equal(payload.voice, "voice-cartesia");
  assert.equal(payload.language, "id");
  assert.equal(payload.model_id, "sonic-3.5");
  assert.equal(result.contentType, "audio/wav");
  assert.equal(result.quotaRemaining, 321);
  assert.equal(provider.status().quotaRemaining, 321);
});

test("ElevenLabs uses its multilingual endpoint and MP3 response", async () => {
  const calls = [];
  const provider = new ElevenLabsProvider({
    apiKey: "test-eleven-key",
    voiceId: "voice/eleven",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return audioResponse("audio/mpeg");
    },
  });
  const result = await provider.speak("Masalahnya ada di auth service.");
  const payload = JSON.parse(calls[0].options.body);

  assert.match(calls[0].url, /voice%2Feleven\?output_format=mp3_44100_128$/u);
  assert.equal(calls[0].options.headers["xi-api-key"], "test-eleven-key");
  assert.equal(payload.model_id, "eleven_multilingual_v2");
  assert.equal(payload.text, "Masalahnya ada di auth service.");
  assert.equal(result.contentType, "audio/mpeg");
});

test("rate limits expose a safe reason and quota without response contents", async () => {
  const provider = new CartesiaProvider({
    apiKey: "test-key",
    voiceId: "test-voice",
    fetchImpl: async () => new Response("do not surface this body", {
      status: 429,
      headers: { "x-ratelimit-remaining": "0" },
    }),
  });

  await assert.rejects(
    provider.speak("Coba lagi."),
    (error) => {
      assert.ok(error instanceof TTSProviderError);
      assert.equal(error.code, "rate-limit");
      assert.equal(error.quotaRemaining, 0);
      assert.doesNotMatch(error.message, /surface this body/u);
      return true;
    },
  );
});

test("missing voice configuration skips network access", async () => {
  let called = false;
  const provider = new ElevenLabsProvider({
    apiKey: "test-key",
    voiceId: "",
    fetchImpl: async () => {
      called = true;
      return audioResponse("audio/mpeg");
    },
  });

  await assert.rejects(provider.speak("Halo."), /configuration is incomplete/u);
  assert.equal(called, false);
});

test("provider timeout aborts instead of stalling", async () => {
  const provider = new CartesiaProvider({
    apiKey: "test-key",
    voiceId: "test-voice",
    timeoutMs: 5,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    }),
  });

  await assert.rejects(
    provider.speak("Bentar."),
    (error) => error.code === "timeout",
  );
});
