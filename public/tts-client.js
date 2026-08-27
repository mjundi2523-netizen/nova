const CLOUD_PROVIDERS = new Set(["cartesia", "elevenlabs"]);
const DEFAULT_REQUEST_CHUNK_LENGTH = 2_600;
const DEFAULT_AUDIO_LEAD_IN_MS = 90;

export class TTSClient {
  constructor({
    endpoint = "/api/tts",
    fetchImpl = globalThis.fetch?.bind(globalThis),
    audioPlayer = new BrowserAudioPlayer(),
    browserSpeak,
    browserStop = () => {},
    onStatus = () => {},
    logger = console,
  } = {}) {
    this.endpoint = endpoint;
    this.fetchImpl = fetchImpl;
    this.audioPlayer = audioPlayer;
    this.browserSpeak = browserSpeak;
    this.browserStop = browserStop;
    this.onStatus = onStatus;
    this.logger = logger;
    this.runId = 0;
    this.requestController = null;
  }

  async speak(text, {
    preferredProvider = "auto",
    browserOptions = {},
  } = {}) {
    this.stop();
    const runId = this.runId;
    const chunks = splitTtsRequestChunks(text);
    if (chunks.length === 0) return null;

    let lastResult = null;
    for (const chunk of chunks) {
      if (runId !== this.runId) return null;
      lastResult = await this.speakChunk(chunk, {
        preferredProvider,
        browserOptions,
        runId,
      });
      if (!lastResult) return null;
    }
    return { ...lastResult, chunks: chunks.length };
  }

  async speakChunk(text, { preferredProvider, browserOptions, runId }) {
    const skipProviders = [];

    while (runId === this.runId) {
      let response;
      let controller;
      try {
        controller = new AbortController();
        this.requestController = controller;
        response = await this.fetchImpl(this.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, preferredProvider, skipProviders }),
          signal: controller.signal,
        });
      } catch (error) {
        if (runId !== this.runId || error.name === "AbortError") return null;
        return this.useBrowser(text, browserOptions, "Backend unavailable");
      } finally {
        if (this.requestController === controller) {
          this.requestController = null;
        }
      }

      if (runId !== this.runId) return null;
      const provider = response.headers.get("x-nova-tts-provider") || "browser";
      const status = response.headers.get("x-nova-tts-status") ||
        (provider === "browser" ? "Local fallback" : "Fallback");
      const voiceId = response.headers.get("x-nova-tts-voice") || null;
      const quotaRemaining = response.headers.get("x-nova-tts-quota-remaining");

      if (response.status === 204 || provider === "browser") {
        return this.useBrowser(text, browserOptions, status);
      }
      if (!response.ok) {
        return this.useBrowser(text, browserOptions, "Local fallback");
      }

      const audio = await response.blob();
      this.onStatus({
        provider,
        providerLabel: labelForProvider(provider),
        status,
        voiceId,
        quotaRemaining: quotaRemaining === null ? null : quotaRemaining,
      });

      try {
        if (!audio.type.startsWith("audio/") || audio.size === 0) {
          throw new Error("Malformed audio response.");
        }
        await this.audioPlayer.play(audio);
        if (runId !== this.runId) return null;
        return { provider, status, voiceId, quotaRemaining };
      } catch (error) {
        if (runId !== this.runId) return null;
        if (!CLOUD_PROVIDERS.has(provider) || skipProviders.includes(provider)) {
          return this.useBrowser(text, browserOptions, "Local fallback");
        }
        this.logger.warn?.(
          `[TTS] ${labelForProvider(provider)} audio playback failed: ${safePlaybackReason(error)}`,
        );
        skipProviders.push(provider);
        this.onStatus({
          provider,
          providerLabel: labelForProvider(provider),
          status: "Playback failed · retrying",
          voiceId,
          quotaRemaining,
        });
      }
    }
    return null;
  }

  stop() {
    this.runId += 1;
    this.requestController?.abort();
    this.requestController = null;
    this.audioPlayer.stop();
    this.browserStop();
  }

  unlockAudio() {
    return this.audioPlayer.unlock?.();
  }

  async useBrowser(text, browserOptions, status) {
    this.onStatus({
      provider: "browser",
      providerLabel: "Browser",
      status: status === "Manual" ? "Manual" : "Local fallback",
      voiceId: null,
      quotaRemaining: null,
    });
    if (typeof this.browserSpeak !== "function") return null;
    try {
      await this.browserSpeak(text, browserOptions);
      return { provider: "browser", status: "Local fallback", voiceId: null };
    } catch {
      return null;
    }
  }
}

export function splitTtsRequestChunks(
  value,
  maxLength = DEFAULT_REQUEST_CHUNK_LENGTH,
) {
  if (typeof value !== "string" || value.trim() === "") return [];
  const limit = Number.isInteger(maxLength) && maxLength > 0
    ? maxLength
    : DEFAULT_REQUEST_CHUNK_LENGTH;
  const chunks = [];
  let remaining = value.trim();

  while (remaining.length > limit) {
    const window = remaining.slice(0, limit + 1);
    const sentenceBoundary = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("? "),
      window.lastIndexOf("! "),
      window.lastIndexOf("\n"),
    );
    let boundary = sentenceBoundary >= Math.floor(limit * 0.45)
      ? sentenceBoundary + 1
      : window.lastIndexOf(" ", limit);
    if (boundary < 1) boundary = limit;
    chunks.push(remaining.slice(0, boundary).trim());
    remaining = remaining.slice(boundary).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export class BrowserAudioPlayer {
  constructor({
    AudioConstructor = globalThis.Audio,
    AudioContextConstructor = globalThis.AudioContext || globalThis.webkitAudioContext,
    urlApi = globalThis.URL,
    leadInMs = DEFAULT_AUDIO_LEAD_IN_MS,
  } = {}) {
    this.AudioConstructor = AudioConstructor;
    this.AudioContextConstructor = AudioContextConstructor;
    this.urlApi = urlApi;
    this.leadInMs = Math.max(0, Number(leadInMs) || 0);
    this.audioContext = null;
    this.current = null;
  }

  async unlock() {
    if (!this.AudioContextConstructor) return false;
    this.audioContext ||= new this.AudioContextConstructor();
    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }
    return this.audioContext.state === "running";
  }

  async play(blob) {
    this.stop();
    if (this.AudioContextConstructor) {
      const unlocked = await this.unlock();
      if (unlocked) return this.playWithAudioContext(blob);
    }
    return this.playWithAudioElement(blob);
  }

  async playWithAudioContext(blob) {
    const audioBuffer = await this.audioContext.decodeAudioData(
      await blob.arrayBuffer(),
    );
    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioContext.destination);
    return new Promise((resolve, reject) => {
      const finish = (error = null) => {
        if (this.current?.source !== source) return;
        this.current = null;
        source.onended = null;
        source.disconnect();
        if (error) reject(error);
        else resolve();
      };
      this.current = {
        source,
        cancel: () => {
          try { source.stop(); } catch { /* The source already ended. */ }
          finish(new Error("Audio playback canceled."));
        },
      };
      source.onended = () => finish();
      const startAt = Number(this.audioContext.currentTime || 0) +
        (this.leadInMs / 1_000);
      source.start(startAt);
    });
  }

  playWithAudioElement(blob) {
    if (!this.AudioConstructor || !this.urlApi?.createObjectURL) {
      return Promise.reject(new Error("Audio playback is unavailable."));
    }

    const url = this.urlApi.createObjectURL(blob);
    const audio = new this.AudioConstructor(url);
    return new Promise((resolve, reject) => {
      const finish = (error = null) => {
        if (this.current?.audio !== audio) return;
        this.current = null;
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("error", onError);
        this.urlApi.revokeObjectURL(url);
        if (error) reject(error);
        else resolve();
      };
      const onEnded = () => finish();
      const onError = () => finish(new Error("Audio playback failed."));
      this.current = {
        audio,
        url,
        cancel: () => finish(new Error("Audio playback canceled.")),
      };
      audio.addEventListener("ended", onEnded, { once: true });
      audio.addEventListener("error", onError, { once: true });
      Promise.resolve(audio.play()).catch(onError);
    });
  }

  stop() {
    if (!this.current) return;
    const { audio, cancel } = this.current;
    audio?.pause();
    audio?.removeAttribute?.("src");
    audio?.load?.();
    cancel();
  }
}

function labelForProvider(provider) {
  return {
    cartesia: "Cartesia",
    elevenlabs: "ElevenLabs",
    browser: "Browser",
  }[provider] || provider;
}

function safePlaybackReason(error) {
  const message = String(error?.message || "decoder or autoplay error")
    .replace(/https?:\/\/\S+/giu, "audio source")
    .slice(0, 160);
  return message || "decoder or autoplay error";
}
