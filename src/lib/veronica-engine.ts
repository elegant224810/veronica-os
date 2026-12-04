import { evaluateMathExpression, extractMathCandidate } from "./math-eval";
import {
  buildCodingSnippet,
  buildImagePrompt,
  buildStudyGuide,
  buildWowMapBlueprint,
} from "./skills-tools";
import type {
  ChatArtifact,
  ChatMessage,
  MemoryItem,
  ProviderId,
  QuestItem,
  VeronicaSettings,
  VeronicaStateMutations,
} from "./types";

export interface RunVeronicaInput {
  message: string;
  history: Array<Pick<ChatMessage, "role" | "text">>;
  memory: MemoryItem[];
  quests: QuestItem[];
  settings: Partial<VeronicaSettings>;
  skillHint?: string;
}

export interface RunVeronicaOutput {
  reply: string;
  providerUsed: string;
  skillBadge?: string;
  artifacts: ChatArtifact[];
  stateMutations: VeronicaStateMutations;
  notice?: string;
}

const SENSITIVE_PATTERN =
  /(AIza[0-9A-Za-z_-]{20,}|\bsk-[A-Za-z0-9_-]{16,}\b|\bsk_[A-Za-z0-9]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bpassword\s*[:=]\s*\S+)/i;

function resolveKeys(settings: Partial<VeronicaSettings>) {
  return {
    geminiKey: (settings.geminiKey || process.env.GEMINI_KEY || process.env.GEMINI_API_KEY || "").trim(),
    geminiModel: (settings.geminiModel || process.env.GEMINI_MODEL || "gemini-2.5-flash").trim(),
    openaiKey: (settings.openaiKey || process.env.OPENAI_API_KEY || "").trim(),
    openaiModel: (settings.openaiModel || process.env.OPENAI_MODEL || "gpt-4o-mini").trim(),
    groqKey: (settings.groqKey || process.env.GROQ_API_KEY || "").trim(),
    groqModel: (settings.groqModel || process.env.GROQ_MODEL || "llama-3.3-70b-versatile").trim(),
    openrouterKey: (settings.openrouterKey || process.env.OPENROUTER_API_KEY || "").trim(),
    openrouterModel: (
      settings.openrouterModel ||
      process.env.OPENROUTER_MODEL ||
      "meta-llama/llama-3.3-70b-instruct:free"
    ).trim(),
  };
}

async function fetchWikipediaSummary(query: string): Promise<ChatArtifact | null> {
  try {
    const cleaned = query
      .replace(/^(who is|what is|what are|tell me about|explain|search|lookup)\s+/i, "")
      .replace(/[?!.]+$/g, "")
      .trim();
    if (!cleaned || cleaned.length > 80) return null;

    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
      cleaned
    )}&limit=1&namespace=0&format=json`;
    const sr = await fetch(searchUrl, { signal: AbortSignal.timeout(4500) });
    if (!sr.ok) return null;
    const sdata = (await sr.json()) as [string, string[]];
    const title = sdata?.[1]?.[0];
    if (!title) return null;

    const sumRes = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!sumRes.ok) return null;
    const summary = (await sumRes.json()) as {
      title?: string;
      description?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    };
    if (!summary.extract) return null;

    return {
      kind: "web_fact",
      title: summary.title || title,
      subtitle: summary.description || "Wikipedia Live Knowledge",
      body: summary.extract.slice(0, 650),
    };
  } catch {
    return null;
  }
}

function detectIntentAndTools(
  message: string,
  settings: Partial<VeronicaSettings>,
  skillHint?: string
): {
  skillBadge?: string;
  artifacts: ChatArtifact[];
  mutations: VeronicaStateMutations;
  memoryResponse?: string;
} {
  const text = message.trim();
  const lower = text.toLowerCase();
  const artifacts: ChatArtifact[] = [];
  const mutations: VeronicaStateMutations = {};
  let skillBadge = skillHint;
  let memoryResponse: string | undefined;

  // 1. Check natural memory / quest / reminder saves
  const rememberMatch = text.match(
    /^(?:remember(?:\s+that)?|save\s+note|note\s+this|yaad\s+rakhna)[:\s]+(.+)/i
  );
  const ideaMatch = text.match(
    /^(?:save\s+idea|idea)[:\s]+(.+)/i
  );
  const questMatch = text.match(
    /^(?:add\s+quest|new\s+quest|create\s+task|add\s+task)[:\s]+(.+)/i
  );
  const remindMatch = text.match(
    /^(?:remind\s+me(?:\s+to)?|set\s+reminder)[:\s]+(.+)/i
  );

  if (rememberMatch) {
    const val = rememberMatch[1].trim();
    if (SENSITIVE_PATTERN.test(val)) {
      memoryResponse =
        "I blocked saving that to Memory Vault because it looks like an API key or password. Keep secrets in Royal Settings or .env only.";
    } else {
      mutations.memoryAdds = [
        { bucket: "notes", title: val.slice(0, 48), content: val, tags: ["memory"] },
      ];
      mutations.logAdds = [
        { category: "tasks", title: "Saved Personal Note", detail: val.slice(0, 80) },
      ];
      memoryResponse = `Saved to your Memory Vault under Personal Notes: "${val}"`;
    }
  } else if (ideaMatch) {
    const val = ideaMatch[1].trim();
    mutations.memoryAdds = [
      { bucket: "ideas", title: val.slice(0, 48), content: val, tags: ["idea"] },
    ];
    mutations.logAdds = [
      { category: "tasks", title: "Logged Idea & Plan", detail: val.slice(0, 80) },
    ];
    memoryResponse = `Stored in Ideas & Plans: "${val}"`;
  } else if (questMatch) {
    const val = questMatch[1].trim();
    mutations.questAdds = [{ title: val, category: "daily", xp: 50 }];
    mutations.logAdds = [
      { category: "tasks", title: `Created Quest: ${val.slice(0, 40)}`, detail: "+50 XP" },
    ];
    memoryResponse = `Quest added (+50 XP): "${val}"`;
  } else if (remindMatch) {
    const val = remindMatch[1].trim();
    mutations.memoryAdds = [
      { bucket: "reminders", title: val.slice(0, 48), content: val, tags: ["reminder"] },
    ];
    mutations.logAdds = [
      { category: "tasks", title: "Added Reminder", detail: val.slice(0, 80) },
    ];
    memoryResponse = `Reminder saved in Memory Vault: "${val}"`;
  }

  // 2. Safe arithmetic evaluation
  const mathExpr = extractMathCandidate(text);
  if (mathExpr) {
    const val = evaluateMathExpression(mathExpr);
    if (val !== null) {
      skillBadge = skillBadge || "Utility Math";
      artifacts.push({
        kind: "web_fact",
        title: `Calculated: ${mathExpr}`,
        subtitle: "Instant Precision Result",
        body: `Result = ${val}`,
      });
    }
  }

  // 3. Domain Skill Tools
  if (
    skillHint === "wow" ||
    /\b(bgmi|wow map|wow mode|tdm map|parkour map|1v1 arena)\b/i.test(lower)
  ) {
    skillBadge = "WOW Map Lab";
    const bp = buildWowMapBlueprint({
      theme: text.replace(/create a|make a|bgmi|wow map|idea/gi, "").trim() || "Amethyst Sky Arena",
    });
    artifacts.push(bp);
    mutations.logAdds = [
      ...(mutations.logAdds ?? []),
      { category: "tasks", title: "Discussed WOW map idea", detail: bp.title },
    ];
  } else if (
    skillHint === "coding" ||
    /\b(html|css|python|javascript|typescript|code|script|bot|function|bug)\b/i.test(lower)
  ) {
    skillBadge = "Coding Assist";
    const lang = /\bhtml|css|glass\b/i.test(lower)
      ? "html"
      : /\bbot|discord|telegram\b/i.test(lower)
        ? "bot"
        : "python";
    artifacts.push(buildCodingSnippet(text, lang));
  } else if (
    skillHint === "study" ||
    /\b(study|quiz|flashcard|summarize|teach me)\b/i.test(lower)
  ) {
    skillBadge = "Study & Learning";
    artifacts.push(
      buildStudyGuide(
        text.replace(/study|quiz me on|summarize|teach me|explain/gi, "").trim() || text
      )
    );
  } else if (
    skillHint === "creation" ||
    /\b(image prompt|anime art|generate image|wallpaper|thumbnail|story idea)\b/i.test(lower)
  ) {
    skillBadge = "AI Creation";
    artifacts.push(buildImagePrompt(text));
    mutations.logAdds = [
      ...(mutations.logAdds ?? []),
      { category: "tasks", title: "Created AI Creation Prompt", detail: text.slice(0, 60) },
    ];
  }

  return { skillBadge, artifacts, mutations, memoryResponse };
}

function buildSystemPrompt(input: RunVeronicaInput): string {
  const userName = input.settings.userName?.trim() || "JOY";
  const topNotes = input.memory
    .filter((m) => m.bucket === "notes" || m.bucket === "ideas" || m.bucket === "reminders")
    .slice(0, 8)
    .map((m) => `- [${m.bucket}] ${m.title}: ${m.content.slice(0, 140)}`)
    .join("\n");
  const openQuests = input.quests
    .filter((q) => !q.completed)
    .slice(0, 5)
    .map((q) => `- ${q.title} (${q.xp} XP)`)
    .join("\n");

  return [
    `You are VERONICA, ${userName}'s smart, unstoppable, loyal royal-violet AI companion.`,
    "Style: warm, crisp, hyper-competent, encouraging. You help with AI creation, BGMI WOW map design, coding (HTML/Python/Bots), study & learning, planning, and daily tasks.",
    "Keep answers clear, actionable, and concise so they look great on mobile and sound great spoken aloud.",
    topNotes ? `Active Memory Vault context:\n${topNotes}` : "",
    openQuests ? `Active Quests:\n${openQuests}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: Array<Pick<ChatMessage, "role" | "text">>,
  message: string
): Promise<string> {
  const contents = [
    ...history.slice(-10).map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.text }],
    })),
    { role: "user", parts: [{ text: message }] },
  ];

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 900 },
      }),
      signal: AbortSignal.timeout(20000),
    }
  );
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message || `Gemini HTTP ${res.status}`);
  }
  const reply = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("\n")
    .trim();
  if (!reply) throw new Error("Empty Gemini response");
  return reply;
}

async function callOpenAICompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: Array<Pick<ChatMessage, "role" | "text">>,
  message: string,
  extraHeaders: Record<string, string> = {}
): Promise<string> {
  const messages = [
    { role: "system", content: systemPrompt },
    ...history.slice(-10).map((m) => ({
      role: m.role,
      content: m.text,
    })),
    { role: "user", content: message },
  ];

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: 900,
    }),
    signal: AbortSignal.timeout(20000),
  });

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message || `Provider HTTP ${res.status}`);
  }
  const reply = data.choices?.[0]?.message?.content?.trim();
  if (!reply) throw new Error("Empty model response");
  return reply;
}

export async function runVeronicaBrain(
  input: RunVeronicaInput
): Promise<RunVeronicaOutput> {
  const userName = input.settings.userName?.trim() || "JOY";
  const keys = resolveKeys(input.settings);
  const { skillBadge, artifacts, mutations, memoryResponse } =
    detectIntentAndTools(input.message, input.settings, input.skillHint);

  // Optional live Wikipedia lookup for factual questions
  if (
    input.settings.webSearchEnabled !== false &&
    /^(who is|what is|what are|tell me about)\s+/i.test(input.message.trim()) &&
    artifacts.length === 0
  ) {
    const wiki = await fetchWikipediaSummary(input.message);
    if (wiki) {
      artifacts.push(wiki);
    }
  }

  const preferred: ProviderId = input.settings.provider || "auto";
  const order: Array<Exclude<ProviderId, "auto" | "core">> =
    preferred === "core"
      ? []
      : preferred === "auto"
        ? ["gemini", "openai", "groq", "openrouter"]
        : [preferred];

  const systemPrompt = buildSystemPrompt(input);
  let notice: string | undefined;

  for (const candidate of order) {
    try {
      if (candidate === "gemini" && keys.geminiKey) {
        const reply = await callGemini(
          keys.geminiKey,
          keys.geminiModel,
          systemPrompt,
          input.history,
          input.message
        );
        return {
          reply,
          providerUsed: `Gemini (${keys.geminiModel})`,
          skillBadge,
          artifacts,
          stateMutations: mutations,
        };
      }
      if (candidate === "openai" && keys.openaiKey) {
        const reply = await callOpenAICompatible(
          "https://api.openai.com/v1/chat/completions",
          keys.openaiKey,
          keys.openaiModel,
          systemPrompt,
          input.history,
          input.message
        );
        return {
          reply,
          providerUsed: `OpenAI (${keys.openaiModel})`,
          skillBadge,
          artifacts,
          stateMutations: mutations,
        };
      }
      if (candidate === "groq" && keys.groqKey) {
        const reply = await callOpenAICompatible(
          "https://api.groq.com/openai/v1/chat/completions",
          keys.groqKey,
          keys.groqModel,
          systemPrompt,
          input.history,
          input.message
        );
        return {
          reply,
          providerUsed: `Groq (${keys.groqModel})`,
          skillBadge,
          artifacts,
          stateMutations: mutations,
        };
      }
      if (candidate === "openrouter" && keys.openrouterKey) {
        const reply = await callOpenAICompatible(
          "https://openrouter.ai/api/v1/chat/completions",
          keys.openrouterKey,
          keys.openrouterModel,
          systemPrompt,
          input.history,
          input.message,
          { "HTTP-Referer": "https://veronica-os.vercel.app", "X-Title": "Veronica OS" }
        );
        return {
          reply,
          providerUsed: `OpenRouter (${keys.openrouterModel})`,
          skillBadge,
          artifacts,
          stateMutations: mutations,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "API request failed";
      notice = `${candidate} fallback triggered (${msg.slice(0, 90)})`;
    }
  }

  // Built-in Zero-Key Smart Core Fallback
  if (memoryResponse) {
    return {
      reply: memoryResponse,
      providerUsed: "Veronica Core (Built-in)",
      skillBadge: "Memory Vault",
      artifacts,
      stateMutations: mutations,
      notice,
    };
  }

  if (artifacts.length > 0) {
    const first = artifacts[0];
    const summaryReply =
      first.kind === "wow_map"
        ? `I designed a complete BGMI WOW map blueprint for you, ${userName}! Check the interactive card below — you can copy the rules straight into WOW Mode or ask me to tweak the weapons, layout, or twists.`
        : first.kind === "code"
          ? `Here's a clean ${first.language || "code"} starter for you, ${userName}! Tap Copy on the code card below, or add a Gemini/OpenAI/Groq key in Royal Settings for custom multi-file generation.`
          : first.kind === "study_quiz"
            ? `I built a structured Study Pack & 3-question active-recall quiz on that topic, ${userName}. Try answering Q1–Q3 right here!`
            : first.kind === "image_prompt"
              ? `Ready, ${userName}! I crafted a high-detail prompt pack below. You can also open Creation Studio to generate custom crystal wallpaper art locally.`
              : `${first.title}: ${first.body}`;

    return {
      reply: summaryReply,
      providerUsed: "Veronica Core (Built-in)",
      skillBadge,
      artifacts,
      stateMutations: mutations,
      notice,
    };
  }

  const openQuests = input.quests.filter((q) => !q.completed).length;
  return {
    reply: `I'm here, ${userName}! ✨ My Built-in Core is active right now (${input.memory.length} Memory items & ${openQuests} active quests). Ask me to design a BGMI WOW map, write HTML/Python/Bot code, build a study quiz, calculate math, look up Wikipedia facts, or save notes ("Remember ..."). For full free-form LLM superpowers, add a Gemini, Groq, OpenAI, or OpenRouter key in Royal Settings → AI Model & Integration.`,
    providerUsed: "Veronica Core (Built-in)",
    skillBadge,
    artifacts,
    stateMutations: mutations,
    notice,
  };
}
