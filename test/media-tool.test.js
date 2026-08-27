import assert from "node:assert/strict";
import test from "node:test";

import { MediaTool } from "../src/tools/media.js";

test("absolute volume uses a fixed PowerShell adapter with a numeric payload", async () => {
  const calls = [];
  const tool = new MediaTool({
    input: { async hotkey() {} },
    async run(script, payload) {
      calls.push({ script, payload });
      return { code: 0, stdout: '{"previousLevel":42,"level":80}' };
    },
  });

  const result = await tool.execute("set_volume", { level: 80 });

  assert.deepEqual(result, { action: "set_volume", level: 80, previousLevel: 42 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, { level: 80 });
  assert.match(calls[0].script, /SetMasterVolumeLevelScalar/u);
  assert.doesNotMatch(calls[0].script, /Invoke-Expression|Start-Process/u);
});
