import { access } from "node:fs/promises";
import path from "node:path";

import { DESKTOP_PERMISSIONS, DesktopToolError } from "./router.js";
import { launchDetached, runCommand, runPowerShell } from "./windows-native.js";

const CATALOG_CACHE_MS = 5 * 60 * 1000;
const MAX_CATALOG_ITEMS = 2_000;

const DISCOVER_APPLICATIONS_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$items = New-Object System.Collections.Generic.List[object]
$registryRoots = @(
  'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  'Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  'Registry::HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths'
)
foreach ($root in $registryRoots) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      $target = [Environment]::ExpandEnvironmentVariables([string]$_.GetValue(''))
      $target = $target.Trim().Trim('"')
      if ($target -and (Test-Path -LiteralPath $target -PathType Leaf)) {
        $items.Add([PSCustomObject]@{
          name = [IO.Path]::GetFileNameWithoutExtension($_.PSChildName)
          kind = 'executable'
          value = $target
        })
      }
    } catch { }
  }
}

$startMenuRoots = @(
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'),
  (Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs')
)
$shell = New-Object -ComObject WScript.Shell
foreach ($root in $startMenuRoots) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  Get-ChildItem -LiteralPath $root -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $items.Add([PSCustomObject]@{
      name = $_.BaseName
      kind = 'shortcut'
      value = $_.FullName
    })
  }
}

try {
  Get-StartApps -ErrorAction Stop | ForEach-Object {
    if ($_.Name -and $_.AppID) {
      $items.Add([PSCustomObject]@{
        name = [string]$_.Name
        kind = 'appId'
        value = [string]$_.AppID
      })
    }
  }
} catch { }

@($items | Select-Object -First ${MAX_CATALOG_ITEMS}) | ConvertTo-Json -Compress
`;

export class ApplicationsTool {
  constructor({
    aliases = {},
    environment = process.env,
    launch = launchDetached,
    discover = discoverInstalledApplications,
    now = () => Date.now(),
  } = {}) {
    this.aliases = normalizeAliases({
      ...defaultApplicationAliases(environment),
      ...aliases,
    }, environment);
    this.launch = launch;
    this.discover = discover;
    this.now = now;
    this.catalog = null;
    this.catalogUpdatedAt = 0;
    this.resolvedCatalogTargets = new Map();
  }

  async execute(action, request) {
    if (action !== "open") throw unsupported(action);

    const configuredCandidates = this.aliases[request.target];
    if (configuredCandidates) {
      const executable = await resolveExecutable(configuredCandidates);
      if (executable) return this.launchExecutable(request, executable);
    }

    const installed = this.resolvedCatalogTargets.get(request.target) ||
      await this.resolveInstalledTarget(request.target);
    if (!installed) {
      throw new DesktopToolError(`Application could not be found: ${request.target}`, {
        code: configuredCandidates ? "application_not_found" : "application_not_configured",
        statusCode: 404,
      });
    }
    if (request.path && installed.kind !== "executable") {
      throw new DesktopToolError(
        `${installed.name} cannot receive a project path through its Windows launcher.`,
        { code: "application_path_unsupported" },
      );
    }

    let launched;
    if (installed.kind === "executable") {
      return this.launchExecutable(request, installed.value, installed.name);
    }
    if (installed.kind === "shortcut") {
      launched = await this.launch("explorer.exe", [installed.value]);
    } else if (installed.kind === "appId") {
      launched = await this.launch("explorer.exe", [`shell:AppsFolder\\${installed.value}`]);
    } else {
      throw new DesktopToolError(`Unsupported installed application type: ${installed.kind}`);
    }
    return {
      target: request.target,
      displayName: installed.name,
      launcher: installed.kind,
      pid: launched.pid ?? null,
    };
  }

  async matchNaturalInput(input, { activeProjectPath } = {}) {
    const candidate = parseApplicationLaunchCandidate(input);
    if (!candidate) return null;
    const target = normalizeApplicationName(candidate.name);
    if (this.aliases[target]) {
      return applicationRequest(target, candidate.projectRequested ? activeProjectPath : null);
    }
    const installed = await this.resolveInstalledTarget(target);
    if (!installed) return null;
    this.resolvedCatalogTargets.set(target, installed);
    return applicationRequest(target, candidate.projectRequested ? activeProjectPath : null);
  }

  async listInstalled({ refresh = false } = {}) {
    if (!refresh && this.catalog && this.now() - this.catalogUpdatedAt < CATALOG_CACHE_MS) {
      return this.catalog.map(cloneCatalogItem);
    }
    const discovered = await this.discover();
    this.catalog = normalizeCatalog(discovered);
    this.catalogUpdatedAt = this.now();
    return this.catalog.map(cloneCatalogItem);
  }

  async resolveInstalledTarget(target) {
    const normalized = normalizeApplicationName(target);
    const catalog = await this.listInstalled();
    const matches = catalog.filter((item) => item.aliases.includes(normalized));
    if (matches.length === 0) return null;
    return matches.sort(compareCatalogMatches)[0];
  }

  async launchExecutable(request, executable, displayName = null) {
    const args = request.path ? [path.resolve(request.path)] : [];
    const launched = await this.launch(executable, args);
    return {
      target: request.target,
      displayName,
      executable: path.basename(executable),
      pid: launched.pid ?? null,
    };
  }
}

export async function discoverInstalledApplications() {
  const result = await runPowerShell(DISCOVER_APPLICATIONS_SCRIPT, null, {
    timeoutMs: 20_000,
  });
  const raw = result.stdout.trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

export async function resolveExecutable(candidates) {
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (await exists(candidate)) return candidate;
      continue;
    }
    try {
      const result = await runCommand("where.exe", [candidate], { timeoutMs: 3_000 });
      const matches = result.stdout.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean);
      const executable = matches.find((item) => !/\.(?:cmd|bat)$/iu.test(item));
      if (executable) return executable;
    } catch {
      // Try the next configured candidate.
    }
  }
  return null;
}

export function parseApplicationLaunchCandidate(input) {
  if (typeof input !== "string") return null;
  const command = input
    .replace(/^\s*(?:hey\s+)?nova\s*[,.:;-]?\s*/iu, "")
    .trim()
    .replace(/[.!?]+$/u, "")
    .trim();
  const match = command.match(/^(?:buka|open|launch|jalankan)\s+(?:aplikasi\s+)?(.+)$/iu);
  if (!match) return null;
  const withoutPoliteSuffix = match[1].replace(/\s+(?:dong|ya|please|tolong)$/iu, "").trim();
  const projectMatch = withoutPoliteSuffix.match(/^(.+?)\s+(?:di|in)\s+project\s+ini$/iu);
  return {
    name: projectMatch ? projectMatch[1] : withoutPoliteSuffix,
    projectRequested: Boolean(projectMatch),
  };
}

export function normalizeApplicationName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\.(?:exe|lnk)$/u, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 160);
}

function normalizeCatalog(items) {
  const seen = new Set();
  const catalog = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.name !== "string" || typeof item.value !== "string") continue;
    if (!new Set(["executable", "shortcut", "appId"]).has(item.kind)) continue;
    if (item.kind === "executable" &&
        (!path.isAbsolute(item.value) || path.extname(item.value).toLowerCase() !== ".exe")) {
      continue;
    }
    if (item.kind === "shortcut" &&
        (!path.isAbsolute(item.value) || path.extname(item.value).toLowerCase() !== ".lnk")) {
      continue;
    }
    if (item.value.length > 2_048 || /\p{Cc}/u.test(item.value)) continue;
    const identity = `${item.kind}\0${item.value.toLowerCase()}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const aliases = applicationAliases(item);
    if (aliases.length === 0) continue;
    catalog.push({
      name: item.name.trim(),
      kind: item.kind,
      value: item.value,
      aliases,
    });
  }
  return catalog;
}

function applicationAliases(item) {
  const aliases = new Set([normalizeApplicationName(item.name)]);
  if (item.kind === "executable") {
    aliases.add(normalizeApplicationName(path.basename(item.value)));
  }
  const nameWithoutSuffix = item.name.replace(/\s+(?:desktop|app|application|browser)$/iu, "");
  aliases.add(normalizeApplicationName(nameWithoutSuffix));
  return [...aliases].filter(Boolean);
}

function compareCatalogMatches(left, right) {
  const priority = { executable: 0, shortcut: 1, appId: 2 };
  return priority[left.kind] - priority[right.kind] || left.name.localeCompare(right.name);
}

function cloneCatalogItem(item) {
  return { ...item, aliases: [...item.aliases] };
}

function applicationRequest(target, projectPath) {
  return {
    tool: "applications",
    action: "open",
    target,
    ...(projectPath ? { path: projectPath } : {}),
    permission: DESKTOP_PERMISSIONS.SAFE,
  };
}

function defaultApplicationAliases(environment) {
  const local = environment.LOCALAPPDATA || "";
  const programFiles = environment.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = environment["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  return {
    notepad: ["notepad.exe"],
    calculator: ["calc.exe"],
    chrome: [
      path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      "chrome.exe",
    ],
    vscode: [
      path.join(local, "Programs", "Microsoft VS Code", "Code.exe"),
      path.join(programFiles, "Microsoft VS Code", "Code.exe"),
      "Code.exe",
    ],
  };
}

function normalizeAliases(aliases, environment) {
  return Object.fromEntries(Object.entries(aliases).map(([name, value]) => [
    normalizeApplicationName(name),
    (Array.isArray(value) ? value : [value])
      .filter((item) => typeof item === "string" && item)
      .map((item) => expandEnvironment(item, environment)),
  ]));
}

function expandEnvironment(value, environment) {
  return value.replace(/%([^%]+)%/gu, (match, name) => {
    const key = Object.keys(environment).find((item) => item.toLowerCase() === name.toLowerCase());
    return key ? environment[key] : match;
  });
}

async function exists(filePath) {
  return access(filePath).then(() => true, () => false);
}

function unsupported(action) {
  return new DesktopToolError(`Unsupported applications action: ${action}`);
}
