import assert from "node:assert/strict";
import test from "node:test";

import { BrowserFallbackProvider } from "../src/tts/browser-fallback.js";
import { TTSProviderError } from "../src/tts/provider.js";
import { TTSRouter, createTtsRouterFromEnvironment } from "../src/tts/router.js";

class FakeProvider {
  constructor(id, outcomes) {
    this.id = id;
    this.label = id === "cartesia" ? "Cartesia" : "ElevenLabs";
    this.outcomes = [...outcomes];
    this.calls = [];
    this.available = true;
    this.lastError = null;
  }

  async speak(text) {
    this.calls.push(text);
    const outcome = this.outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return {
      provider: this.id,
      providerLabel: this.label,
      voiceId: `${this.id}-voice`,
      audio: Buffer.from("test audio"),
      contentType: "audio/wav",
      quotaRemaining: null,
      ...outcome,
    };
  }

  markFailure(error) {
    this.available = false;
    this.lastError = error.code;
  }

  status() {
    return {
      id: this.id,
      label: this.label,
      configured: true,
      available: this.available,
      voiceId: `${this.id}-voice`,
      quotaRemaining: null,
      lastError: this.lastError,
      lastSuccessAt: null,
    };
  }
}

const unavailable = (provider) => new TTSProviderError("failed", {
  provider,
  code: "provider-unavailable",
});

function createRouter(cartesiaOutcomes, elevenLabsOutcomes) {
  const cartesia = new FakeProvider("cartesia", cartesiaOutcomes);
  const elevenlabs = new FakeProvider("elevenlabs", elevenLabsOutcomes);
  const logs = [];
  const router = new TTSRouter({
    providers: [cartesia, elevenlabs, new BrowserFallbackProvider()],
    logger: {
      info: (message) => logs.push(message),
      warn: (message) => logs.push(message),
    },
  });
  return { router, cartesia, elevenlabs, logs };
}

test("Cartesia is the primary provider when it succeeds", async () => {
  const { router, cartesia, elevenlabs } = createRouter([{}], [{}]);
  const result = await router.speak("Oke, gue cek dulu.");

  assert.equal(result.provider, "cartesia");
  assert.equal(result.status, "Primary");
  assert.equal(cartesia.calls.length, 1);
  assert.equal(elevenlabs.calls.length, 0);
  assert.equal(router.status().current.provider, "cartesia");
});

test("Cartesia failure falls through to ElevenLabs", async () => {
  const { router, elevenlabs, logs } = createRouter(
    [unavailable("cartesia")],
    [{}],
  );
  const result = await router.speak("Ketemu. Masalahnya ada di auth service.");

  assert.equal(result.provider, "elevenlabs");
  assert.equal(result.status, "Fallback");
  assert.equal(elevenlabs.calls.length, 1);
  assert.ok(logs.some((line) => line === "[TTS] Falling back to ElevenLabs"));
});

test("both cloud providers failing returns the browser fallback", async () => {
  const { router } = createRouter(
    [unavailable("cartesia")],
    [unavailable("elevenlabs")],
  );
  const result = await router.speak("Hmm?");

  assert.equal(result.provider, "browser");
  assert.equal(result.status, "Local fallback");
  assert.deepEqual(
    result.attempts.map((attempt) => attempt.provider),
    ["cartesia", "elevenlabs"],
  );
});

test("a transient Cartesia failure is retried and recovers next request", async () => {
  const { router, cartesia } = createRouter(
    [unavailable("cartesia"), {}],
    [{}, {}],
  );

  assert.equal((await router.speak("Request satu.")).provider, "elevenlabs");
  assert.equal((await router.speak("Request dua.")).provider, "cartesia");
  assert.equal(cartesia.calls.length, 2);
  assert.equal(router.status().current.status, "Primary");
});

test("manual provider selection bypasses the other cloud provider", async () => {
  const { router, cartesia, elevenlabs } = createRouter([{}], [{}]);
  const result = await router.speak("Pakai ElevenLabs.", {
    preferredProvider: "elevenlabs",
  });

  assert.equal(result.provider, "elevenlabs");
  assert.equal(result.status, "Manual");
  assert.equal(cartesia.calls.length, 0);
  assert.equal(elevenlabs.calls.length, 1);
});

test("safe runtime status never contains provider API keys", () => {
  const router = createTtsRouterFromEnvironment({
    env: {
      CARTESIA_API_KEY: "cartesia-sensitive-test-value",
      CARTESIA_VOICE_ID: "cartesia-voice",
      ELEVENLABS_API_KEY: "eleven-sensitive-test-value",
      ELEVENLABS_VOICE_ID: "eleven-voice",
    },
    fetchImpl: async () => {
      throw new Error("not called");
    },
  });
  const serialized = JSON.stringify(router.status());

  assert.doesNotMatch(serialized, /sensitive-test-value/u);
  assert.match(serialized, /cartesia-voice/u);
  assert.match(serialized, /eleven-voice/u);
});
