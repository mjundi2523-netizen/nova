import { createNovaServer } from "../src/server.js";
import { ChatSessionManager } from "../src/core/chat-session-manager.js";

const PORT = 4311;
const audio = createTestWav();
const sequence = ["cartesia", "elevenlabs", "browser", "cartesia"];
let sequenceIndex = 0;
let current = {
  provider: "browser",
  providerLabel: "Browser",
  status: "Local fallback",
  voiceId: null,
  updatedAt: null,
};

const models = [
  {
    id: "gpt-5.6-luna",
    name: "GPT-5.6-Luna",
    defaultReasoningEffort: "low",
    reasoningEfforts: ["low", "medium", "high"],
  },
  {
    id: "gpt-5.6-sol",
    name: "GPT-5.6-Sol",
    defaultReasoningEffort: "medium",
    reasoningEfforts: ["low", "medium", "high"],
  },
];

const fixtureConfig = {
  activeProject: "tts-browser-fixture",
  nova: {
    defaultModel: "gpt-5.6-luna",
    defaultReasoningEffort: "low",
  },
  coder: {
    defaultModel: "gpt-5.6-sol",
    defaultReasoningEffort: "medium",
  },
};

const codingAgent = {
  async listModels() { return models; },
  async execute() { throw new Error("Coder is disabled in the browser fixture."); },
};

const conversationAgent = {
  async interpret({ input }) {
    return {
      action: "respond",
      reply: `Oke, gue simpan di session ini: ${input}`,
      codingTask: null,
      settingsChange: null,
      metadata: { model: "gpt-5.6-luna", reasoningEffort: "low" },
    };
  },
};

const sessionManager = new ChatSessionManager({
  config: fixtureConfig,
  conversationAgent,
  codingAgent,
});

const ttsRouter = {
  status() {
    return {
      defaultPreference: "auto",
      current,
      providers: {
        cartesia: providerStatus("cartesia", "Cartesia", "fixture-cartesia-voice"),
        elevenlabs: providerStatus("elevenlabs", "ElevenLabs", "fixture-eleven-voice"),
        browser: providerStatus("browser", "Browser", null),
      },
    };
  },
  async speak() {
    const provider = sequence[sequenceIndex % sequence.length];
    sequenceIndex += 1;
    const status = provider === "cartesia"
      ? "Primary"
      : provider === "elevenlabs"
        ? "Fallback"
        : "Local fallback";
    const providerLabel = provider === "cartesia"
      ? "Cartesia"
      : provider === "elevenlabs"
        ? "ElevenLabs"
        : "Browser";
    current = {
      provider,
      providerLabel,
      status,
      voiceId: provider === "browser" ? null : `fixture-${provider}-voice`,
      updatedAt: new Date().toISOString(),
    };
    return {
      ...current,
      audio: provider === "browser" ? null : audio,
      contentType: provider === "browser" ? null : "audio/wav",
      quotaRemaining: provider === "browser" ? null : 99 - sequenceIndex,
      attempts: provider === "elevenlabs"
        ? [{ provider: "cartesia", reason: "simulated failure" }]
        : [],
    };
  },
};

const server = createNovaServer({
  core: sessionManager.activeRecord.core,
  session: sessionManager.session,
  sessionManager,
  ttsRouter,
});
server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Nova TTS browser fixture running at http://127.0.0.1:${PORT}\n`);
});

function providerStatus(id, label, voiceId) {
  return {
    id,
    label,
    configured: true,
    available: true,
    voiceId,
    quotaRemaining: id === "browser" ? null : 99,
    lastError: null,
    lastSuccessAt: null,
  };
}

function createTestWav() {
  const sampleRate = 8_000;
  const sampleCount = 1_600;
  const dataSize = sampleCount * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.sin((index / sampleRate) * Math.PI * 2 * 440) * 0.08;
    wav.writeInt16LE(Math.round(sample * 32_767), 44 + index * 2);
  }
  return wav;
}
