import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ScreenTool } from "../src/tools/screen.js";

test("screen capture returns bounded metadata without accepting a model-provided path", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-screen-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const tool = new ScreenTool({
    runtimeDirectory: directory,
    run: async (script, payload) => {
      calls.push(payload);
      return {
        stdout: JSON.stringify({
          path: payload.path,
          width: 1920,
          height: 1080,
          left: -1920,
          top: 0,
          capturedAt: "2026-08-27T00:00:00.000Z",
        }),
      };
    },
  });
  const capture = await tool.execute("capture_desktop", {});
  assert.equal(capture.left, -1920);
  assert.equal(capture.width, 1920);
  assert.equal(path.dirname(capture.path), directory);
  assert.equal(calls[0].action, "capture_desktop");
});

test("screen cleanup removes expired PNGs but leaves unrelated runtime files", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-screen-cleanup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const oldPng = path.join(directory, "old.png");
  const recentPng = path.join(directory, "recent.png");
  const unrelated = path.join(directory, "keep.txt");
  await Promise.all([writeFile(oldPng, "old"), writeFile(recentPng, "new"), writeFile(unrelated, "keep")]);
  await utimes(oldPng, new Date(0), new Date(0));
  const tool = new ScreenTool({ runtimeDirectory: directory, maxAgeMs: 1000, now: () => Date.now() });
  await tool.cleanup();
  const files = await readdir(directory);
  assert.deepEqual(files.sort(), ["keep.txt", "recent.png"]);
});
