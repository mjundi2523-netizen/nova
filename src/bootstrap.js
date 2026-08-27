import path from "node:path";

import { ConversationAgent } from "./agents/conversation-agent.js";
import { CodingAgent } from "./agents/coding-agent.js";
import { DesktopAgent } from "./agents/desktop-agent.js";
import { ComputerAgent } from "./agents/computer-agent.js";
import { loadConfig, projectRoot } from "./config.js";
import { ChatSessionManager } from "./core/chat-session-manager.js";
import { ComputerController } from "./computer/computer-controller.js";
import { BrowserBridge } from "./browser/browser-bridge.js";
import { loadLocalEnv } from "./env.js";
import { CodexProvider } from "./providers/codex.js";
import { createTtsRouterFromEnvironment } from "./tts/router.js";
import { createDesktopControl } from "./tools/desktop-control.js";

export async function createNovaRuntime(configPath) {
  await loadLocalEnv(path.join(projectRoot, ".env"));
  const config = await loadConfig(configPath);
  const provider = new CodexProvider({
    command: config.coder.command,
    timeoutMs: config.coder.timeoutMs,
    maxOutputBytes: config.coder.maxOutputBytes,
  });
  const codingAgent = new CodingAgent({ config, provider });
  const conversationAgent = new ConversationAgent({ provider });
  const browserBridge = config.desktop.enabled
    ? new BrowserBridge({ protectedOrigins: config.desktop.protectedBrowserOrigins })
    : null;
  const desktopControl = config.desktop.enabled
    ? createDesktopControl(config, { browserBridge })
    : null;
  const desktopAgent = config.desktop.enabled
    ? new DesktopAgent({
        provider,
        activeProject: config.activeProject,
        activeProjectPath: config.projects[config.activeProject],
        websites: config.desktop.websites,
        model: config.desktop.agent.model,
        reasoningEffort: config.desktop.agent.reasoningEffort,
      })
    : null;
  const computerAgent = config.computer.enabled
    ? new ComputerAgent({
        provider,
        model: config.computer.agent.model,
        reasoningEffort: config.computer.agent.reasoningEffort,
      })
    : null;
  const computerController = computerAgent && desktopControl
    ? new ComputerController({
        agent: computerAgent,
        router: desktopControl.router,
        screen: desktopControl.tools.screen,
        uia: desktopControl.tools.uia,
        auditLog: desktopControl.router.auditLog,
        maxSteps: config.computer.maxSteps,
        timeoutMs: config.computer.timeoutMs,
        maxRepeatedActions: config.computer.maxRepeatedActions,
        actionSettleMs: config.computer.actionSettleMs,
      })
    : null;
  const sessionManager = new ChatSessionManager({
    config,
    conversationAgent,
    codingAgent,
    desktopControl,
    desktopAgent,
    computerController,
  });
  const ttsRouter = createTtsRouterFromEnvironment();

  return {
    config,
    provider,
    codingAgent,
    conversationAgent,
    session: sessionManager.session,
    core: sessionManager.activeRecord.core,
    interactionLayer: sessionManager.activeRecord.interactionLayer,
    sessionManager,
    ttsRouter,
    desktopControl,
    desktopAgent,
    computerAgent,
    computerController,
    browserBridge,
  };
}
