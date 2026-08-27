import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { projectRoot } from "../src/config.js";

test("orb-first UI keeps the runtime HUD hidden by default", async () => {
  const html = await readFile(`${projectRoot}/public/index.html`, "utf8");
  assert.match(html, /<canvas id="novaOrb"><\/canvas>/u);
  assert.match(html, /id="runtimeHud"[^>]+aria-hidden="true"/u);
  assert.match(html, /id="hudHandle"/u);
  assert.match(html, /id="novaModel"/u);
  assert.match(html, /id="coderModel"/u);
  assert.match(html, /id="interactionMode"/u);
  assert.match(html, /id="resolvedInteractionMode"/u);
  assert.match(html, /id="chatSessionSelect"/u);
  assert.match(html, /id="newSessionButton"/u);
  assert.match(html, /id="deleteSessionButton"/u);
  assert.match(html, /id="transcript"[^>]+role="log"[^>]+tabindex="0"/u);
  assert.match(html, /id="overrideToggle"/u);
  assert.match(html, /id="voiceSelect"/u);
  assert.match(html, /id="voiceProvider"/u);
  assert.match(html, /id="cartesiaVoice"/u);
  assert.match(html, /id="elevenlabsVoice"/u);
  assert.match(html, /id="currentVoiceProvider"/u);
  assert.match(html, /id="testVoiceButton"/u);
});

test("HUD interaction includes proximity, delayed hide, focus retention, and touch control", async () => {
  const source = await readFile(`${projectRoot}/public/app.js`, "utf8");
  const styles = await readFile(`${projectRoot}/public/styles.css`, "utf8");
  assert.match(source, /distanceFromBottom <= 112/u);
  assert.match(source, /setTimeout\(\(\) => closeHud\(\), 680\)/u);
  assert.match(source, /runtimeHud\.contains\(document\.activeElement\)/u);
  assert.match(source, /touchPinned: !supportsHover/u);
  assert.match(source, /createNovaOrb/u);
  assert.match(source, /CODER_WORKING/u);
  assert.match(source, /Coder-nya udah selesai\. Dua file berubah dan test-nya lolos\./u);
  assert.match(source, /appendTypingIndicator\(\)/u);
  assert.match(source, /data-typing-indicator/u);
  assert.match(styles, /@keyframes typing-dot/u);
  assert.match(source, /createChatSession/u);
  assert.match(source, /selectChatSession/u);
  assert.match(source, /deleteChatSession/u);
  assert.match(styles, /\.chat-session-bar/u);
  assert.match(styles, /\.transcript[\s\S]+overflow-y: auto/u);
  assert.match(styles, /scrollbar-width: thin/u);
  assert.match(styles, /pointer-events: auto/u);
  assert.doesNotMatch(styles, /message:not\(:nth-last-child/u);
  assert.match(source, /isTranscriptNearBottom/u);
  assert.match(source, /forceTranscriptScroll/u);
  assert.match(source, /handleTranscriptKeydown/u);
  assert.match(source, /PageUp: -pageDistance/u);
});

test("orb renderer uses a dense clustered neural topology", async () => {
  const script = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(script, /pointCount = reducedMotion \? 260 : compactViewport \? 460 : 684/);
  assert.match(script, /const hotspots = \[/);
  assert.match(script, /clusteredPointCount/);
  assert.match(script, /filamentPathCount/);
  assert.match(script, /centerVisualMass/);
  assert.match(script, /balanceError/);
  assert.match(script, /const boundary = point\.satellite \? 1\.17/);
  assert.match(script, /lineBuckets/);
  assert.match(script, /clusterGlow/);
  assert.match(script, /addConnection\(current\[bridge\]\.index/);
});
