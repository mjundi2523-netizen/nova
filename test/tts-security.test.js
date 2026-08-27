import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { projectRoot } from "../src/config.js";

test("TTS environment template is empty and .env is ignored", async () => {
  const template = await readFile(path.join(projectRoot, ".env.example"), "utf8");
  const gitignore = await readFile(path.join(projectRoot, ".gitignore"), "utf8");

  assert.equal(template, [
    "CARTESIA_API_KEY=",
    "CARTESIA_VOICE_ID=",
    "ELEVENLABS_API_KEY=",
    "ELEVENLABS_VOICE_ID=",
    "",
  ].join("\n"));
  assert.match(gitignore, /^\.env$/mu);
});

test("frontend bundle contains no backend TTS environment variables", async () => {
  const publicDirectory = path.join(projectRoot, "public");
  const files = await readdir(publicDirectory);
  const source = (
    await Promise.all(
      files.map((file) => readFile(path.join(publicDirectory, file), "utf8")),
    )
  ).join("\n");

  assert.doesNotMatch(source, /CARTESIA_API_KEY/u);
  assert.doesNotMatch(source, /ELEVENLABS_API_KEY/u);
  assert.doesNotMatch(source, /Authorization:\s*Bearer/u);
  assert.doesNotMatch(source, /xi-api-key/iu);
});
