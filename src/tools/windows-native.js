import { spawn } from "node:child_process";

const MAX_OUTPUT_BYTES = 1024 * 1024;

export function launchDetached(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      detached: true,
      windowsHide: false,
      stdio: "ignore",
      shell: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve({ pid: child.pid });
    });
  });
}

export function runCommand(command, args = [], {
  cwd,
  env,
  timeoutMs = 10_000,
  windowsHide = true,
} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      windowsHide,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${command} timed out.`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => capture(stdout, chunk));
    child.stderr.on("data", (chunk) => capture(stderr, chunk));
    child.once("error", finish);
    child.once("close", (code) => {
      const result = {
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
      if (code === 0) finish(null, result);
      else finish(new Error(result.stderr.trim() || `${command} exited with code ${code}.`));
    });

    function capture(target, chunk) {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(new Error(`${command} produced too much output.`));
        return;
      }
      target.push(chunk);
    }

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }
  });
}

export async function runPowerShell(script, payload = null, options = {}) {
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
  const env = payload === null
    ? undefined
    : {
        NOVA_DESKTOP_PAYLOAD: Buffer.from(JSON.stringify(payload), "utf8").toString("base64"),
      };
  return runCommand(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand],
    { ...options, env },
  );
}

export const POWERSHELL_PAYLOAD = `
$payloadJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:NOVA_DESKTOP_PAYLOAD))
$payload = $payloadJson | ConvertFrom-Json
`;
