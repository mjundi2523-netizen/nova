import { BrowserFallbackProvider } from "./browser-fallback.js";
import { CartesiaProvider } from "./cartesia-provider.js";
import { ElevenLabsProvider } from "./elevenlabs-provider.js";
import { publicFailureReason } from "./provider.js";

const PREFERENCES = new Set(["auto", "cartesia", "elevenlabs", "browser"]);

export class TTSRouter {
  constructor({ providers, logger = console } = {}) {
    this.providers = new Map(
      (providers || []).map((provider) => [provider.id, provider]),
    );
    if (!this.providers.has("browser")) {
      const browser = new BrowserFallbackProvider();
      this.providers.set(browser.id, browser);
    }
    this.logger = logger;
    this.current = {
      provider: "browser",
      providerLabel: "Browser",
      status: "Local fallback",
      voiceId: null,
      updatedAt: null,
    };
  }

  async speak(text, { preferredProvider = "auto", skipProviders = [] } = {}) {
    if (typeof text !== "string" || text.trim() === "") {
      throw new TypeError("TTS text is required.");
    }
    const preference = PREFERENCES.has(preferredProvider)
      ? preferredProvider
      : "auto";
    const skipped = new Set(skipProviders.filter((id) => this.providers.has(id)));
    const attempts = [];

    for (const providerId of orderForPreference(preference)) {
      if (skipped.has(providerId)) continue;
      const provider = this.providers.get(providerId);
      if (!provider) continue;

      try {
        const result = await provider.speak(text);
        const status = statusForResult({ preference, providerId, attempts });
        this.current = {
          provider: providerId,
          providerLabel: provider.label,
          status,
          voiceId: result.voiceId || null,
          updatedAt: new Date().toISOString(),
        };
        this.logger.info?.(`[TTS] ${provider.label} succeeded`);
        return { ...result, status, attempts };
      } catch (error) {
        provider.markFailure?.(error);
        const reason = publicFailureReason(error);
        attempts.push({ provider: providerId, reason });
        this.logger.warn?.(`[TTS] ${provider.label} request failed: ${reason}`);
        const nextProvider = nextAvailableProvider(
          orderForPreference(preference),
          providerId,
          skipped,
          this.providers,
        );
        if (nextProvider) {
          this.logger.info?.(`[TTS] Falling back to ${nextProvider.label}`);
        }
      }
    }

    // Browser is installed by construction, so this is only a defensive guard.
    const browser = this.providers.get("browser");
    const result = await browser.speak(text);
    this.current = {
      provider: "browser",
      providerLabel: browser.label,
      status: "Local fallback",
      voiceId: null,
      updatedAt: new Date().toISOString(),
    };
    return { ...result, status: "Local fallback", attempts };
  }

  status() {
    return {
      defaultPreference: "auto",
      current: { ...this.current },
      providers: Object.fromEntries(
        [...this.providers].map(([id, provider]) => [id, provider.status()]),
      ),
    };
  }
}

export function createTtsRouterFromEnvironment({
  env = process.env,
  fetchImpl = globalThis.fetch,
  logger = console,
  timeoutMs = 12_000,
} = {}) {
  return new TTSRouter({
    logger,
    providers: [
      new CartesiaProvider({
        apiKey: env.CARTESIA_API_KEY || "",
        voiceId: env.CARTESIA_VOICE_ID || "",
        fetchImpl,
        timeoutMs,
      }),
      new ElevenLabsProvider({
        apiKey: env.ELEVENLABS_API_KEY || "",
        voiceId: env.ELEVENLABS_VOICE_ID || "",
        fetchImpl,
        timeoutMs,
      }),
      new BrowserFallbackProvider(),
    ],
  });
}

function orderForPreference(preference) {
  return {
    auto: ["cartesia", "elevenlabs", "browser"],
    cartesia: ["cartesia", "browser"],
    elevenlabs: ["elevenlabs", "browser"],
    browser: ["browser"],
  }[preference];
}

function statusForResult({ preference, providerId, attempts }) {
  if (providerId === "browser") return "Local fallback";
  if (attempts.length > 0) return "Fallback";
  if (preference === "auto" && providerId === "cartesia") return "Primary";
  return "Manual";
}

function nextAvailableProvider(order, currentId, skipped, providers) {
  const currentIndex = order.indexOf(currentId);
  const nextId = order
    .slice(currentIndex + 1)
    .find((id) => !skipped.has(id) && providers.has(id));
  return nextId ? providers.get(nextId) : null;
}
