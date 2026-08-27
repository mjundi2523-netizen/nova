#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { CodingAgent } from "./agents/coding-agent.js";
import { defaultConfigPath, loadConfig } from "./config.js";
import { CodexProvider } from "./providers/codex.js";

export async function main(argv = process.argv.slice(2)) {
  const { command, options } = parseArguments(argv);
  const config = await loadConfig(options.config || defaultConfigPath);
  const provider = new CodexProvider({
    command: config.coder.command,
    timeoutMs: config.coder.timeoutMs,
    maxOutputBytes: config.coder.maxOutputBytes,
  });
  const agent = new CodingAgent({ config, provider });

  if (command === "models") {
    const models = await agent.listModels();
    process.stdout.write(`${JSON.stringify(models, null, 2)}\n`);
    return;
  }

  if (command !== "run") {
    printHelp();
    if (command && command !== "help") {
      process.exitCode = 1;
    }
    return;
  }

  const task = await buildTask(options);
  process.stderr.write(
    `[nova] ${task.authorization} task for ${task.project || config.activeProject}\n`,
  );

  const result = await agent.execute(task, {
    onEvent(event) {
      if (event.type === "turn.started") {
        process.stderr.write("[nova] coder started\n");
      }
      if (event.type === "turn.completed") {
        process.stderr.write("[nova] coder completed\n");
      }
    },
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

export function parseArguments(argv) {
  const [command = "help", ...rest] = argv;
  const options = {};

  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (!argument.startsWith("--")) {
      throw new TypeError(`Unexpected argument: ${argument}`);
    }

    const key = argument.slice(2);
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) {
      throw new TypeError(`Missing value for --${key}.`);
    }
    options[key] = value;
    index += 1;
  }

  return { command, options };
}

async function buildTask(options) {
  let task = {};
  if (options.task) {
    const taskPath = path.resolve(options.task);
    task = JSON.parse(await readFile(taskPath, "utf8"));
  }

  return {
    ...task,
    project: options.project || task.project,
    authorization: options.authorization || task.authorization || "read-only",
    instruction: options.instruction || task.instruction,
    model: options.model || task.model,
    reasoningEffort: options.effort || task.reasoningEffort,
  };
}

function printHelp() {
  process.stdout.write(`Nova Codex bridge (direct diagnostic mode)

Usage:
  npm run models
  npm run bridge -- run --task examples/read-only-task.json
  npm run bridge -- run --authorization read-only --instruction "Inspect package.json"
  npm run bridge -- run --authorization modify --instruction "Implement the approved fix"

Options for run:
  --task <file>           Load a JSON task object
  --project <name>        Select a configured project
  --authorization <mode> read-only (default) or modify
  --instruction <text>    Engineering instruction
  --model <id>            One-task model override
  --effort <level>        One-task reasoning-effort override
  --config <file>         Use another Nova config file
`);
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  main().catch((error) => {
    const failure = {
      status: "failed",
      error: {
        name: error.name,
        message: error.message,
        details: error.details ?? null,
      },
    };
    process.stderr.write(`${JSON.stringify(failure, null, 2)}\n`);
    process.exitCode = 1;
  });
}
