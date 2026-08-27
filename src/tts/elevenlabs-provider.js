import { requestAudio, TTSProvider } from "./provider.js";

const ELEVENLABS_ENDPOINT = "https://api.elevenlabs.io/v1/text-to-speech";

export class ElevenLabsProvider extends TTSProvider {
  constructor({
    apiKey = "",
    voiceId = "",
    fetchImpl = globalThis.fetch,
    timeoutMs = 12_000,
    endpoint = ELEVENLABS_ENDPOINT,
  } = {}) {
    super({ id: "elevenlabs", label: "ElevenLabs", apiKey, voiceId, timeoutMs });
    this.fetchImpl = fetchImpl;
    this.endpoint = endpoint;
  }

  async speak(text) {
    this.assertConfigured();
    const result = await requestAudio({
      provider: this.id,
      fetchImpl: this.fetchImpl,
      url: `${this.endpoint}/${encodeURIComponent(this.voiceId)}?output_format=mp3_44100_128`,
      timeoutMs: this.timeoutMs,
      headers: {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: {
        text,
        model_id: "eleven_multilingual_v2",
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
