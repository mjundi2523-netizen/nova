export class TTSProvider {
  constructor({ id, label, apiKey = "", voiceId = "", timeoutMs = 12_000 }) {
    this.id = id;
    this.label = label;
    this.apiKey = apiKey;
    this.voiceId = voiceId;
    this.timeoutMs = timeoutMs;
    this.available = Boolean(apiKey && voiceId);
    this.quotaRemaining = null;
    this.lastError = this.available ? null : "configuration-incomplete";
    this.lastSuccessAt = null;
  }

  get configured() {
    return Boolean(this.apiKey && this.voiceId);
  }

  assertConfigured() {
    if (!this.apiKey || !this.voiceId) {
      throw new TTSProviderError(`${this.label} configuration is incomplete.`, {
        provider: this.id,
        code: "configuration-incomplete",
        retryable: false,
      });
    }
  }

  markSuccess({ quotaRemaining = null } = {}) {
    this.available = true;
    this.quotaRemaining = quotaRemaining;
    this.lastError = null;
    this.lastSuccessAt = new Date().toISOString();
  }

  markFailure(error) {
    this.available = false;
    this.lastError = error.code || "provider-unavailable";
    if (error.quotaRemaining !== null && error.quotaRemaining !== undefined) {
      this.quotaRemaining = error.quotaRemaining;
    }
  }

  status() {
    return {
      id: this.id,
      label: this.label,
      configured: this.configured,
      available: this.available,
      voiceId: this.voiceId || null,
      quotaRemaining: this.quotaRemaining,
      lastError: this.lastError,
      lastSuccessAt: this.lastSuccessAt,
    };
  }

  async speak() {
    throw new Error(`${this.label} does not implement speak().`);
  }
}

export class TTSProviderError extends Error {
  constructor(message, {
    provider,
    code = "provider-unavailable",
    statusCode = null,
    retryable = true,
    quotaRemaining = null,
  } = {}) {
    super(message);
    this.name = "TTSProviderError";
    this.provider = provider;
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.quotaRemaining = quotaRemaining;
  }
}

export async function requestAudio({
  provider,
  fetchImpl,
  url,
  headers,
  body,
  timeoutMs,
}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response;

  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const timedOut = error.name === "AbortError" || controller.signal.aborted;
    throw new TTSProviderError(
      timedOut ? `${provider} request timed out.` : `${provider} is unavailable.`,
      {
        provider,
        code: timedOut ? "timeout" : "provider-unavailable",
      },
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const code = errorCodeForStatus(response.status);
    throw new TTSProviderError(`${provider} request failed.`, {
      provider,
      code,
      statusCode: response.status,
      retryable: ![400, 401, 403, 404, 422].includes(response.status),
      quotaRemaining: readQuotaRemaining(response.headers),
    });
  }

  const contentType = (response.headers.get("content-type") || "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  const audio = Buffer.from(await response.arrayBuffer());
  if (!contentType.startsWith("audio/") || audio.length === 0) {
    throw new TTSProviderError(`${provider} returned malformed audio.`, {
      provider,
      code: "malformed-response",
    });
  }

  return {
    audio,
    contentType,
    quotaRemaining: readQuotaRemaining(response.headers),
  };
}

export function publicFailureReason(error) {
  return {
    "configuration-incomplete": "configuration incomplete",
    "rate-limit": "rate limit or quota exhausted",
    "authentication-failed": "authentication failed",
    "invalid-voice": "invalid voice or request",
    timeout: "timeout",
    "malformed-response": "malformed audio response",
    "provider-unavailable": "provider unavailable",
  }[error.code] || "provider unavailable";
}

function errorCodeForStatus(status) {
  if (status === 401 || status === 403) return "authentication-failed";
  if (status === 404 || status === 400 || status === 422) return "invalid-voice";
  if (status === 429 || status === 402) return "rate-limit";
  return "provider-unavailable";
}

function readQuotaRemaining(headers) {
  for (const name of [
    "x-quota-remaining",
    "x-credits-remaining",
    "x-ratelimit-remaining",
    "ratelimit-remaining",
  ]) {
    const rawValue = headers.get(name);
    if (rawValue !== null && rawValue !== "") {
      const numericValue = Number(rawValue);
      return Number.isFinite(numericValue) ? numericValue : rawValue;
    }
  }
  return null;
}
