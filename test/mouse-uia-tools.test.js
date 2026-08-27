import assert from "node:assert/strict";
import test from "node:test";

import { MouseTool } from "../src/tools/mouse.js";
import { validateDesktopRequest } from "../src/tools/router.js";
import { UiAutomationTool } from "../src/tools/ui-automation.js";

test("mouse validation accepts virtual desktop coordinates and rejects smuggled fields", () => {
  assert.deepEqual(validateDesktopRequest({
    tool: "mouse",
    action: "move_absolute",
    x: -1200,
    y: 400,
    permission: "safe",
  }), {
    tool: "mouse",
    action: "move_absolute",
    x: -1200,
    y: 400,
    permission: "safe",
  });
  assert.throws(() => validateDesktopRequest({
    tool: "mouse",
    action: "click",
    button: "left",
    command: "powershell anything",
    permission: "safe",
  }), /Unsupported parameter/u);
  assert.throws(() => validateDesktopRequest({
    tool: "mouse",
    action: "scroll",
    delta: 0,
    permission: "safe",
  }), /non-zero/u);
});

test("mouse adapter passes only fixed structured input to its Windows implementation", async () => {
  const calls = [];
  const tool = new MouseTool({
    run: async (script, payload) => {
      calls.push({ script, payload });
      return { stdout: JSON.stringify({ action: payload.action, x: payload.toX, y: payload.toY }) };
    },
  });
  const result = await tool.execute("drag", {
    x: -200,
    y: 100,
    toX: 800,
    toY: 600,
    button: "left",
    durationMs: 400,
  });
  assert.equal(result.action, "drag");
  assert.equal(calls[0].payload.x, -200);
  assert.match(calls[0].script, /SendInput/u);
});

test("UI Automation requires a bounded semantic selector and treats value changes as write", () => {
  assert.throws(() => validateDesktopRequest({
    tool: "uia",
    action: "invoke",
    permission: "safe",
  }), /require a name/u);
  assert.deepEqual(validateDesktopRequest({
    tool: "uia",
    action: "find",
    name: "Save",
    controlType: "Button",
    maxResults: 4,
    permission: "safe",
  }), {
    tool: "uia",
    action: "find",
    name: "Save",
    controlType: "Button",
    maxResults: 4,
    permission: "safe",
  });
  assert.throws(() => validateDesktopRequest({
    tool: "uia",
    action: "set_value",
    name: "Username",
    value: "nova",
    permission: "safe",
  }), /Permission mismatch/u);
});

test("UI Automation adapter never returns password values", async () => {
  const tool = new UiAutomationTool({
    run: async () => ({ stdout: JSON.stringify({
      activeWindow: { name: "Login", isPassword: false },
      controls: [{ name: "Password", controlType: "Edit", isPassword: true }],
    }) }),
  });
  const result = await tool.execute("inspect_active_window", { maxResults: 10 });
  assert.equal(result.controls[0].isPassword, true);
  assert.equal("value" in result.controls[0], false);
});
