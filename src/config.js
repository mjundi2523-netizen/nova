import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const srcDirectory = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(srcDirectory, "..");
export const defaultConfigPath = path.join(projectRoot, "config", "nova.json");
export const resultSchemaPath = path.join(
  projectRoot,
  "config",
  "coding-result.schema.json",
);
export const conversationSchemaPath = path.join(
  projectRoot,
  "config",
  "conversation-result.schema.json",
);
export const desktopIntentSchemaPath = path.join(
  projectRoot,
  "config",
  "desktop-intent.schema.json",
);
export const computerStepSchemaPath = path.join(
  projectRoot,
  "config",
  "computer-step.schema.json",
);

const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

export async function loadConfig(configPath = defaultConfigPath) {
  const absoluteConfigPath = path.resolve(configPath);
  const raw = await readFile(absoluteConfigPath, "utf8");
  const config = JSON.parse(raw);

  assertNonEmptyString(config.activeProject, "activeProject");
  if (!config.projects || typeof config.projects !== "object") {
    throw new TypeError("Configuration must define a projects object.");
  }

  const projects = {};
  for (const [name, configuredPath] of Object.entries(config.projects)) {
    assertNonEmptyString(name, "project name");
    assertNonEmptyString(configuredPath, `projects.${name}`);

    const projectPath = path.resolve(configuredPath);
    const projectStat = await stat(projectPath).catch(() => null);
    if (!projectStat?.isDirectory()) {
      throw new Error(`Configured project is not a directory: ${projectPath}`);
    }
    projects[name] = projectPath;
  }

  if (!projects[config.activeProject]) {
    throw new Error(
      `Active project "${config.activeProject}" is not present in projects.`,
    );
  }

  const nova = validateAgentConfig(config.nova, "nova");
  const coder = validateAgentConfig(config.coder, "coder");
  assertPositiveInteger(coder.timeoutMs, "coder.timeoutMs");
  assertPositiveInteger(coder.maxOutputBytes, "coder.maxOutputBytes");

  const server = config.server ?? {};
  if (server.host !== "127.0.0.1") {
    throw new Error("Nova server must bind to 127.0.0.1.");
  }
  assertPositiveInteger(server.port, "server.port");
  if (server.port > 65535) {
    throw new TypeError("server.port must be at most 65535.");
  }

  const desktop = validateDesktopConfig(config.desktop, server);
  const computer = validateComputerConfig(config.computer);

  await access(resultSchemaPath);
  await access(conversationSchemaPath);
  await access(desktopIntentSchemaPath);
  await access(computerStepSchemaPath);

  return {
    ...config,
    projects,
    configPath: absoluteConfigPath,
    nova,
    coder: {
      ...coder,
      command: coder.command || "codex",
    },
    desktop,
    computer,
    server,
  };
}

function validateComputerConfig(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("computer must be an object.");
  }
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    throw new TypeError("computer.enabled must be a boolean.");
  }
  const configuredAgent = value.agent ?? {};
  if (!configuredAgent || typeof configuredAgent !== "object" || Array.isArray(configuredAgent)) {
    throw new TypeError("computer.agent must be an object.");
  }
  const agent = {
    model: configuredAgent.model || "gpt-5.6-terra",
    reasoningEffort: configuredAgent.reasoningEffort || "medium",
  };
  assertSafeIdentifier(agent.model, "computer.agent.model");
  assertSafeIdentifier(agent.reasoningEffort, "computer.agent.reasoningEffort");

  const maxSteps = value.maxSteps ?? 25;
  const timeoutMs = value.timeoutMs ?? 300_000;
  const maxRepeatedActions = value.maxRepeatedActions ?? 3;
  const actionSettleMs = value.actionSettleMs ?? 350;
  assertPositiveInteger(maxSteps, "computer.maxSteps");
  assertPositiveInteger(timeoutMs, "computer.timeoutMs");
  assertPositiveInteger(maxRepeatedActions, "computer.maxRepeatedActions");
  if (!Number.isInteger(actionSettleMs) || actionSettleMs < 0 || actionSettleMs > 5_000) {
    throw new TypeError("computer.actionSettleMs must be an integer from 0 through 5000.");
  }
  if (maxSteps > 100) throw new TypeError("computer.maxSteps must be at most 100.");
  if (timeoutMs > 30 * 60 * 1000) throw new TypeError("computer.timeoutMs must be at most 30 minutes.");
  if (maxRepeatedActions > 10) throw new TypeError("computer.maxRepeatedActions must be at most 10.");

  const configuredScreenshots = value.screenshots ?? {};
  const runtimeDirectory = resolveProjectLocalPath(
    configuredScreenshots.runtimeDirectory || ".nova/runtime/screens",
    "computer.screenshots.runtimeDirectory",
  );
  const maxAgeMs = configuredScreenshots.maxAgeMs ?? 900_000;
  const maxFiles = configuredScreenshots.maxFiles ?? 30;
  assertPositiveInteger(maxAgeMs, "computer.screenshots.maxAgeMs");
  assertPositiveInteger(maxFiles, "computer.screenshots.maxFiles");
  if (maxFiles > 200) throw new TypeError("computer.screenshots.maxFiles must be at most 200.");

  return {
    enabled: value.enabled !== false,
    agent,
    maxSteps,
    timeoutMs,
    maxRepeatedActions,
    actionSettleMs,
    screenshots: { runtimeDirectory, maxAgeMs, maxFiles },
  };
}

function resolveProjectLocalPath(configuredPath, name) {
  assertNonEmptyString(configuredPath, name);
  const absolutePath = path.resolve(projectRoot, configuredPath);
  const relativePath = path.relative(projectRoot, absolutePath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new TypeError(`${name} must stay inside the Nova project.`);
  }
  return absolutePath;
}

export function resolveProject(config, requestedProject) {
  const projectName = requestedProject || config.activeProject;
  const projectPath = config.projects[projectName];

  if (!projectPath) {
    throw new Error(`Unknown project "${projectName}".`);
  }

  return { projectName, projectPath };
}

export function assertSafeIdentifier(value, name) {
  assertNonEmptyString(value, name);
  if (!MODEL_NAME_PATTERN.test(value)) {
    throw new TypeError(`${name} contains unsupported characters.`);
  }
}

function assertNonEmptyString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive integer.`);
  }
}

function validateAgentConfig(value, name) {
  const agent = value ?? {};
  if (agent.provider !== "codex") {
    throw new Error(
      `Unsupported ${name} provider: ${agent.provider ?? "missing"}`,
    );
  }
  assertSafeIdentifier(agent.defaultModel, `${name}.defaultModel`);
  assertSafeIdentifier(
    agent.defaultReasoningEffort,
    `${name}.defaultReasoningEffort`,
  );
  return agent;
}

function validateDesktopConfig(value = {}, server = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("desktop must be an object.");
  }
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    throw new TypeError("desktop.enabled must be a boolean.");
  }
  const configuredAgent = value.agent ?? {};
  if (!configuredAgent || typeof configuredAgent !== "object" || Array.isArray(configuredAgent)) {
    throw new TypeError("desktop.agent must be an object.");
  }
  const agent = {
    model: configuredAgent.model || "gpt-5.6-luna",
    reasoningEffort: configuredAgent.reasoningEffort || "low",
  };
  assertSafeIdentifier(agent.model, "desktop.agent.model");
  assertSafeIdentifier(agent.reasoningEffort, "desktop.agent.reasoningEffort");
  const applications = validateStringMap(value.applications, "desktop.applications", {
    arrays: true,
  });
  const websites = {
    youtube: "https://www.youtube.com/",
    tiktok: "https://www.tiktok.com/",
    github: "https://github.com/",
    ...validateWebsiteMap(value.websites),
  };
  const folders = validateStringMap(value.folders, "desktop.folders");
  const protectedBrowserOrigins = validateProtectedBrowserOrigins(
    value.protectedBrowserOrigins,
    server.port,
  );
  const configuredLogPath = value.auditLogPath || ".nova/desktop-actions.log";
  assertNonEmptyString(configuredLogPath, "desktop.auditLogPath");
  const auditLogPath = path.resolve(projectRoot, configuredLogPath);
  const relativeLogPath = path.relative(projectRoot, auditLogPath);
  if (relativeLogPath.startsWith("..") || path.isAbsolute(relativeLogPath)) {
    throw new TypeError("desktop.auditLogPath must stay inside the Nova project.");
  }
  return {
    enabled: value.enabled !== false,
    agent,
    applications,
    websites,
    folders,
    protectedBrowserOrigins,
    auditLogPath,
  };
}

function validateProtectedBrowserOrigins(value, serverPort) {
  const configured = value ?? [
    `http://127.0.0.1:${serverPort}`,
    `http://localhost:${serverPort}`,
  ];
  if (!Array.isArray(configured) || configured.length === 0 || configured.length > 10) {
    throw new TypeError("desktop.protectedBrowserOrigins must contain 1 through 10 origins.");
  }
  const origins = new Set();
  for (const item of configured) {
    assertNonEmptyString(item, "desktop.protectedBrowserOrigins entry");
    let url;
    try { url = new URL(item); } catch {
      throw new TypeError("desktop.protectedBrowserOrigins entries must be valid origins.");
    }
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      url.port !== String(serverPort) ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      throw new TypeError("desktop.protectedBrowserOrigins must use the configured localhost server origin.");
    }
    origins.add(url.origin);
  }
  return [...origins];
}

function validateWebsiteMap(value = {}) {
  const websites = validateStringMap(value, "desktop.websites");
  for (const [name, configuredUrl] of Object.entries(websites)) {
    let url;
    try {
      url = new URL(configuredUrl);
    } catch {
      throw new TypeError(`desktop.websites.${name} must be a valid URL.`);
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new TypeError(`desktop.websites.${name} must be an HTTP(S) URL without credentials.`);
    }
    websites[name] = url.href;
  }
  return websites;
}

function validateStringMap(value = {}, name, { arrays = false } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }
  const result = {};
  for (const [key, configuredValue] of Object.entries(value)) {
    if (!/^[a-z0-9][a-z0-9._ -]*$/u.test(key)) {
      throw new TypeError(`${name} contains an invalid alias: ${key}`);
    }
    if (arrays && Array.isArray(configuredValue)) {
      if (configuredValue.length === 0) {
        throw new TypeError(`${name}.${key} must not be empty.`);
      }
      for (const item of configuredValue) assertNonEmptyString(item, `${name}.${key}`);
      result[key.toLowerCase()] = [...configuredValue];
      continue;
    }
    assertNonEmptyString(configuredValue, `${name}.${key}`);
    result[key.toLowerCase()] = configuredValue;
  }
  return result;
}
