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
    throw new Error("Nova v0.1 server must bind to 127.0.0.1.");
  }
  assertPositiveInteger(server.port, "server.port");
  if (server.port > 65535) {
    throw new TypeError("server.port must be at most 65535.");
  }

  const desktop = validateDesktopConfig(config.desktop);

  await access(resultSchemaPath);
  await access(conversationSchemaPath);
  await access(desktopIntentSchemaPath);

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
    server,
  };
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

function validateDesktopConfig(value = {}) {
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
    auditLogPath,
  };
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
