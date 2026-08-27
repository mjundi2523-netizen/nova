import { requestAudio, TTSProvider } from "./provider.js";

const CARTESIA_ENDPOINT = "https://api.cartesia.ai/tts/bytes";
const CARTESIA_VERSION = "2026-08-14";

export class CartesiaProvider extends TTSProvider {
  constructor({
    apiKey = "",
    voiceId = "",
    fetchImpl = globalThis.fetch,
    timeoutMs = 12_000,
    endpoint = CARTESIA_ENDPOINT,
  } = {}) {
    super({ id: "cartesia", label: "Cartesia", apiKey, voiceId, timeoutMs });
    this.fetchImpl = fetchImpl;
    this.endpoint = endpoint;
  }

  async speak(text) {
    this.assertConfigured();
    const result = await requestAudio({
      provider: this.id,
      fetchImpl: this.fetchImpl,
      url: this.endpoint,
      timeoutMs: this.timeoutMs,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Cartesia-Version": CARTESIA_VERSION,
        "Content-Type": "application/json",
      },
      body: {
        model_id: "sonic-3.5",
        transcript: text,
        voice: this.voiceId,
        output_format: {
          container: "wav",
          encoding: "pcm_s16le",
          sample_rate: 44_100,
        },
        language: "id",
        normalization: "auto",
        generation_config: {
          volume: 1,
          speed: 0.96,
        },
      },
    });
    this.markSuccess(result);
    return {
      provider: this.id,
      providerLabel: this.label,
      voiceId: this.voiceId,
      ...result,
    };
  }
}
