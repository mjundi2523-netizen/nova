import { TTSProvider } from "./provider.js";

export class BrowserFallbackProvider extends TTSProvider {
  constructor() {
    super({ id: "browser", label: "Browser" });
    this.available = true;
    this.lastError = null;
  }

  get configured() {
    return true;
  }

  async speak() {
    return {
      provider: this.id,
      providerLabel: this.label,
      voiceId: null,
      audio: null,
      contentType: null,
      quotaRemaining: null,
    };
  }
}
