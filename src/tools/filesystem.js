import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { DesktopToolError } from "./router.js";
import { launchDetached } from "./windows-native.js";

const MAX_LIST_ITEMS = 100;

export class FilesystemTool {
  constructor({ aliases = {}, projectPath, launch = launchDetached } = {}) {
    const userHome = os.homedir();
    this.projectPath = path.resolve(projectPath || process.cwd());
    this.aliases = Object.fromEntries(Object.entries({
      project: this.projectPath,
      "project ini": this.projectPath,
      downloads: path.join(userHome, "Downloads"),
      unduhan: path.join(userHome, "Downloads"),
      documents: path.join(userHome, "Documents"),
      dokumen: path.join(userHome, "Documents"),
      desktop: path.join(userHome, "Desktop"),
      ...aliases,
    }).map(([name, value]) => [name.toLowerCase(), path.resolve(value)]));
    this.launch = launch;
  }

  async execute(action, request) {
    const resolvedPath = this.resolvePath(request.path);
    if (action === "exists") {
      const entry = await stat(resolvedPath).catch(() => null);
      return {
        exists: Boolean(entry),
        type: entry ? entryType(entry) : null,
        path: resolvedPath,
      };
    }

    const entry = await stat(resolvedPath).catch(() => null);
    if (!entry) throw notFound(request.path);

    if (action === "open_folder") {
      if (!entry.isDirectory()) throw wrongType(request.path, "folder");
      const launched = await this.launch("explorer.exe", [resolvedPath]);
      return { path: resolvedPath, pid: launched.pid ?? null };
    }
    if (action === "open_file") {
      if (!entry.isFile()) throw wrongType(request.path, "file");
      const launched = await this.launch("explorer.exe", [resolvedPath]);
      return { path: resolvedPath, pid: launched.pid ?? null };
    }
    if (action === "list_folder") {
      if (!entry.isDirectory()) throw wrongType(request.path, "folder");
      const entries = await readdir(resolvedPath, { withFileTypes: true });
      return {
        path: resolvedPath,
        truncated: entries.length > MAX_LIST_ITEMS,
        entries: entries.slice(0, MAX_LIST_ITEMS).map((item) => ({
          name: item.name,
          type: item.isDirectory() ? "folder" : item.isFile() ? "file" : "other",
        })),
      };
    }
    throw new DesktopToolError(`Unsupported filesystem action: ${action}`);
  }

  resolvePath(value) {
    const input = stripWrappingQuotes(String(value).trim());
    const aliased = this.aliases[input.toLowerCase()];
    if (aliased) return aliased;
    if (/^(?:\\\\|\\\\\?\\)/u.test(input)) {
      throw new DesktopToolError("Network and device paths are not allowed in local desktop tools.", {
        code: "non_local_path",
      });
    }
    return path.isAbsolute(input)
      ? path.normalize(input)
      : path.resolve(this.projectPath, input);
  }
}

function entryType(entry) {
  if (entry.isDirectory()) return "folder";
  if (entry.isFile()) return "file";
  return "other";
}

function stripWrappingQuotes(value) {
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function notFound(value) {
  return new DesktopToolError(`Path could not be found: ${value}`, {
    code: "path_not_found",
    statusCode: 404,
  });
}

function wrongType(value, expected) {
  return new DesktopToolError(`Path is not a ${expected}: ${value}`, {
    code: "path_type_mismatch",
  });
}
