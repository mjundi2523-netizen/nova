import assert from "node:assert/strict";
import test from "node:test";

import {
  BrowserAudioPlayer,
  TTSClient,
  splitTtsRequestChunks,
} from "../public/tts-client.js";

const cloudResponse = (provider, status, type = "audio/wav") => new Response(
  new Blob([new Uint8Array([1, 2, 3, 4])], { type }),
  {
    status: 200,
    headers: {
      "Content-Type": type,
      "X-Nova-TTS-Provider": provider,
      "X-Nova-TTS-Status": status,
      "X-Nova-TTS-Voice": `${provider}-voice`,
    },
  },
);

function browserResponse() {
  return new Response(null, {
    status: 204,
    headers: {
      "X-Nova-TTS-Provider": "browser",
      "X-Nova-TTS-Status": "Local fallback",
    },
  });
}

test("Cartesia audio is handed to the browser audio player", async () => {
  const plays = [];
  const statuses = [];
  const client = new TTSClient({
    fetchImpl: async () => cloudResponse("cartesia", "Primary"),
    audioPlayer: {
      async play(audio) { plays.push(audio); },
      stop() {},
    },
    browserSpeak: async () => assert.fail("browser fallback should not run"),
    onStatus: (status) => statuses.push(status),
  });

  const result = await client.speak("Oke, ketemu.");
  assert.equal(result.provider, "cartesia");
  assert.equal(plays.length, 1);
  assert.equal(plays[0].type, "audio/wav");
  assert.equal(statuses.at(-1).status, "Primary");
});

test("Cartesia playback failure requests ElevenLabs and plays its audio", async () => {
  const requestBodies = [];
  const responses = [
    cloudResponse("cartesia", "Primary"),
    cloudResponse("elevenlabs", "Fallback", "audio/mpeg"),
  ];
  let playCount = 0;
  const client = new TTSClient({
    fetchImpl: async (_url, options) => {
      requestBodies.push(JSON.parse(options.body));
      return responses.shift();
    },
    audioPlayer: {
      async play() {
        playCount += 1;
        if (playCount === 1) throw new Error("decoder failed");
      },
      stop() {},
    },
    browserSpeak: async () => assert.fail("browser fallback should not run"),
    logger: { warn() {} },
  });

  const result = await client.speak("Dua file berubah.");
  assert.equal(result.provider, "elevenlabs");
  assert.deepEqual(requestBodies[1].skipProviders, ["cartesia"]);
  assert.equal(playCount, 2);
});

test("both cloud providers failing uses browser speech and stays usable", async () => {
  const spoken = [];
  const statuses = [];
  const client = new TTSClient({
    fetchImpl: async () => browserResponse(),
    audioPlayer: { async play() {}, stop() {} },
    browserSpeak: async (text) => spoken.push(text),
    onStatus: (status) => statuses.push(status),
  });

  const result = await client.speak("Hmm?");
  assert.equal(result.provider, "browser");
  assert.deepEqual(spoken, ["Hmm?"]);
  assert.equal(statuses.at(-1).status, "Local fallback");
});

test("backend network failure also falls back to browser speech", async () => {
  let browserCalls = 0;
  const client = new TTSClient({
    fetchImpl: async () => { throw new Error("offline"); },
    audioPlayer: { async play() {}, stop() {} },
    browserSpeak: async () => { browserCalls += 1; },
  });

  const result = await client.speak("Nova tetap jalan.");
  assert.equal(result.provider, "browser");
  assert.equal(browserCalls, 1);
});

test("cloud audio uses an unlocked Web Audio context after user interaction", async () => {
  const events = [];
  class FakeAudioContext {
    constructor() {
      this.state = "suspended";
      this.destination = {};
      this.currentTime = 3;
    }
    async resume() {
      events.push("resume");
      this.state = "running";
    }
    async decodeAudioData(bytes) {
      events.push(`decode:${bytes.byteLength}`);
      return { duration: 0.2 };
    }
    createBufferSource() {
      const source = {
        connect: () => events.push("connect"),
        disconnect: () => events.push("disconnect"),
        start(when) {
          events.push(`start:${when.toFixed(2)}`);
          queueMicrotask(() => source.onended?.());
        },
        stop() {},
        onended: null,
      };
      return source;
    }
  }
  const player = new BrowserAudioPlayer({
    AudioConstructor: null,
    AudioContextConstructor: FakeAudioContext,
    leadInMs: 120,
  });

  assert.equal(await player.unlock(), true);
  await player.play(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }));
  assert.deepEqual(events, ["resume", "decode:4", "connect", "start:3.12", "disconnect"]);
});

test("long spoken text is sent and played completely in sequential chunks", async () => {
  const longText = "Kalimat lengkap tetap dibaca. ".repeat(120).trim();
  const requestTexts = [];
  let plays = 0;
  const client = new TTSClient({
    fetchImpl: async (_url, options) => {
      requestTexts.push(JSON.parse(options.body).text);
      return cloudResponse("cartesia", "Primary");
    },
    audioPlayer: {
      async play() { plays += 1; },
      stop() {},
    },
    browserSpeak: async () => assert.fail("browser fallback should not run"),
  });

  const result = await client.speak(longText);
  assert.ok(requestTexts.length > 1);
  assert.equal(requestTexts.join(" "), longText);
  assert.equal(plays, requestTexts.length);
  assert.equal(result.chunks, requestTexts.length);
});

test("request chunking preserves all text", () => {
  const text = "Satu dua tiga empat lima enam tujuh delapan sembilan sepuluh.";
  const chunks = splitTtsRequestChunks(text, 18);
  assert.equal(chunks.join(" "), text);
  assert.ok(chunks.every((chunk) => chunk.length <= 18));
});

test("long browser fallback speech also reads every chunk in order", async () => {
  const longText = "Browser tetap membaca semua bagian. ".repeat(100).trim();
  const spoken = [];
  const client = new TTSClient({
    fetchImpl: async () => browserResponse(),
    audioPlayer: { async play() {}, stop() {} },
    browserSpeak: async (text) => spoken.push(text),
  });

  const result = await client.speak(longText);
  assert.ok(spoken.length > 1);
  assert.equal(spoken.join(" "), longText);
  assert.equal(result.chunks, spoken.length);
});
