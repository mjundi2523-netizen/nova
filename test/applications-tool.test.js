import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationsTool } from "../src/tools/applications.js";

test("installed application catalog resolves natural Brave requests without a configured alias", async () => {
  const launches = [];
  let discoveries = 0;
  const tool = new ApplicationsTool({
    aliases: {},
    environment: {},
    discover: async () => {
      discoveries += 1;
      return [
        {
          name: "Brave",
          kind: "executable",
          value: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
        },
      ];
    },
    launch: async (command, args) => {
      launches.push({ command, args });
      return { pid: 44 };
    },
  });

  const request = await tool.matchNaturalInput("Nova, buka Brave.");
  assert.deepEqual(request, {
    tool: "applications",
    action: "open",
    target: "brave",
    permission: "safe",
  });
  const result = await tool.execute("open", request);
  assert.equal(result.pid, 44);
  assert.equal(launches[0].command, "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe");
  assert.deepEqual(launches[0].args, []);
  assert.equal(discoveries, 1);
});

test("application catalog uses Windows AppsFolder for packaged apps", async () => {
  const launches = [];
  const tool = new ApplicationsTool({
    environment: {},
    discover: async () => [{
      name: "Windows Camera",
      kind: "appId",
      value: "Microsoft.WindowsCamera_8wekyb3d8bbwe!App",
    }],
    launch: async (command, args) => {
      launches.push({ command, args });
      return { pid: 45 };
    },
  });

  const request = await tool.matchNaturalInput("Buka Windows Camera");
  await tool.execute("open", request);
  assert.equal(launches[0].command, "explorer.exe");
  assert.deepEqual(launches[0].args, [
    "shell:AppsFolder\\Microsoft.WindowsCamera_8wekyb3d8bbwe!App",
  ]);
});

test("generic buka language is ignored when it is not an installed application", async () => {
  const tool = new ApplicationsTool({
    environment: {},
    discover: async () => [],
  });
  assert.equal(await tool.matchNaturalInput("Buka PR ini dan jelaskan."), null);
});
