import assert from "node:assert/strict";
import test from "node:test";

import { SystemTool } from "../src/tools/system.js";

test("system power adapter uses fixed shutdown.exe arguments without forcing apps closed", async () => {
  const calls = [];
  const tool = new SystemTool({
    async run(command, args, options) {
      calls.push({ command, args, options });
      return { code: 0 };
    },
  });

  await tool.execute("shutdown");
  await tool.execute("restart");

  assert.deepEqual(calls.map((call) => [call.command, call.args]), [
    ["shutdown.exe", ["/s", "/t", "0"]],
    ["shutdown.exe", ["/r", "/t", "0"]],
  ]);
  assert.equal(calls.some((call) => call.args.includes("/f")), false);
});
