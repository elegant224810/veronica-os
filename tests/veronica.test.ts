import assert from "node:assert/strict";
import test from "node:test";
import { evaluateMathExpression, extractMathCandidate } from "../src/lib/math-eval";
import {
  buildCodingSnippet,
  buildWowMapBlueprint,
  computeBgmiSensitivity,
} from "../src/lib/skills-tools";
import { runVeronicaBrain } from "../src/lib/veronica-engine";

test("safe math evaluator handles arithmetic and rejects code injection", () => {
  assert.equal(evaluateMathExpression("(1250 * 0.18) + sqrt(144)"), 237);
  assert.equal(evaluateMathExpression("2^10"), 1024);
  assert.equal(evaluateMathExpression("10 / 0"), null);
  assert.equal(evaluateMathExpression("process.exit(1)"), null);
  assert.ok(extractMathCandidate("Solve 45 * 3 + 10?"));
});

test("BGMI WOW Map Lab and Coding Assist generators produce structured artifacts", () => {
  const map = buildWowMapBlueprint({ theme: "Amethyst Sky Temple" });
  assert.equal(map.kind, "wow_map");
  assert.match(map.body, /ARENA LAYOUT/);

  const code = buildCodingSnippet("Discord helper", "bot");
  assert.equal(code.kind, "code");
  assert.equal(code.language, "python");
  assert.match(code.title, /Bot/i);

  const sens = computeBgmiSensitivity("flagship", true);
  assert.ok(sens.tppNoScope > 0 && sens.gyroRedDot > 0);
});

test("Veronica built-in core saves notes, blocks secrets, and builds WOW maps offline", async () => {
  const saved = await runVeronicaBrain({
    message: "Remember I love purple anime themes",
    history: [],
    memory: [],
    quests: [],
    settings: { userName: "JOY", provider: "core", webSearchEnabled: false },
  });
  assert.equal(saved.stateMutations.memoryAdds?.length, 1);
  assert.match(saved.reply, /Memory Vault/i);

  const blocked = await runVeronicaBrain({
    message: "Remember AIzaSyFakeGoogleKey1234567890ABCDEFG",
    history: [],
    memory: [],
    quests: [],
    settings: { userName: "JOY", provider: "core", webSearchEnabled: false },
  });
  assert.equal(blocked.stateMutations.memoryAdds, undefined);
  assert.match(blocked.reply, /blocked/i);

  const wow = await runVeronicaBrain({
    message: "Create a BGMI WOW map idea.",
    history: [],
    memory: [],
    quests: [],
    settings: { userName: "JOY", provider: "core", webSearchEnabled: false },
  });
  assert.equal(wow.artifacts[0]?.kind, "wow_map");
  assert.equal(wow.providerUsed, "Veronica Core (Built-in)");
});

test("Veronica cloud BYOK routing calls Gemini cleanly when configured", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Hey JOY! Gemini brain is online and unstoppable!" }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${String(input)}`);
  }) as typeof fetch;

  try {
    const res = await runVeronicaBrain({
      message: "Say hi!",
      history: [],
      memory: [],
      quests: [],
      settings: {
        userName: "JOY",
        provider: "gemini",
        geminiKey: "test-key",
        geminiModel: "gemini-2.5-flash",
        webSearchEnabled: false,
      },
    });
    assert.match(res.providerUsed, /Gemini/);
    assert.match(res.reply, /unstoppable/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});
