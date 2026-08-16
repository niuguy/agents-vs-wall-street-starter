import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
  buildCompanyPlanPrompt,
  COMPANY_PLAN_SYSTEM_PROMPT,
  COMPANY_PLAN_TOOL_DEFINITIONS,
} from "./prompts/company-plan-first-v1.mjs";

function stableHash(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((item) => typeof item === "string" ? item : item?.text ?? "").join("");
  }
  return "";
}

function parseJsonContent(content) {
  const text = contentText(content).trim();
  if (!text) throw new Error("LLM planner returned empty content");
  const unfenced = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(unfenced);
  } catch (error) {
    throw new Error(`LLM planner returned malformed JSON: ${error.message}`);
  }
}

async function readCache(cachePath) {
  try {
    return JSON.parse(await fs.readFile(cachePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeCache(cachePath, payload) {
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const temporaryPath = `${cachePath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.rename(temporaryPath, cachePath);
}

function toolCalls(message) {
  return Array.isArray(message?.tool_calls) ? message.tool_calls : [];
}

function safeUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  return Object.freeze({
    inputTokens: usage.prompt_tokens ?? usage.input_tokens ?? null,
    outputTokens: usage.completion_tokens ?? usage.output_tokens ?? null,
    totalTokens: usage.total_tokens ?? null,
  });
}

export function llmConfigurationFromEnvironment(environment = process.env) {
  const apiUrl = environment.LLM_API_URL;
  const apiKey = environment.LLM_API_KEY;
  const modelId = environment.LLM_MODEL;
  const missing = [
    !apiUrl && "LLM_API_URL",
    !apiKey && "LLM_API_KEY",
    !modelId && "LLM_MODEL",
  ].filter(Boolean);
  if (missing.length > 0) throw new Error(`LLM planner configuration is missing: ${missing.join(", ")}`);
  return Object.freeze({
    apiUrl,
    apiKey,
    modelId,
    ...(environment.LLM_CACHE_DIR ? { cacheDirectory: path.resolve(environment.LLM_CACHE_DIR) } : {}),
  });
}

export function createLlmPlanner({
  apiUrl,
  apiKey,
  modelId,
  fetchImpl = globalThis.fetch,
  cacheDirectory = path.resolve("research", "model-cache"),
  maxToolRounds = 6,
}) {
  if (!apiUrl || !apiKey || !modelId) throw new TypeError("apiUrl, apiKey and modelId are required");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");

  return async function llmPlanner({
    companySpec,
    targetContexts,
    evidence,
    asOf,
    validationFeedback,
    callTool,
  }) {
    const userPrompt = buildCompanyPlanPrompt({ companySpec, targetContexts, evidence, asOf, validationFeedback });
    const requestIdentity = {
      apiUrl,
      modelId,
      systemPrompt: COMPANY_PLAN_SYSTEM_PROMPT,
      userPrompt,
      tools: COMPANY_PLAN_TOOL_DEFINITIONS,
    };
    const requestHash = stableHash(requestIdentity);
    const cachePath = path.join(cacheDirectory, `${requestHash}.json`);
    const cached = await readCache(cachePath);
    if (cached) return Object.freeze({ ...cached, cacheHit: true, latencyMs: 0 });

    const started = performance.now();
    const messages = [
      { role: "system", content: COMPANY_PLAN_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ];
    let combinedUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    let finalMessage = null;
    for (let round = 0; round <= maxToolRounds; round += 1) {
      const response = await fetchImpl(apiUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: modelId,
          messages,
          tools: COMPANY_PLAN_TOOL_DEFINITIONS,
          tool_choice: "auto",
          response_format: { type: "json_object" },
          temperature: 0,
        }),
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`LLM provider returned HTTP ${response.status}: ${body.slice(0, 300)}`);
      }
      const payload = await response.json();
      const message = payload.choices?.[0]?.message;
      if (!message) throw new Error("LLM provider response has no assistant message");
      const usage = safeUsage(payload.usage);
      if (usage) {
        combinedUsage = {
          inputTokens: combinedUsage.inputTokens + (usage.inputTokens ?? 0),
          outputTokens: combinedUsage.outputTokens + (usage.outputTokens ?? 0),
          totalTokens: combinedUsage.totalTokens + (usage.totalTokens ?? 0),
        };
      }
      const calls = toolCalls(message);
      if (calls.length === 0) {
        finalMessage = message;
        break;
      }
      if (round === maxToolRounds) throw new Error(`LLM planner exceeded ${maxToolRounds} tool rounds`);
      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
      for (const call of calls) {
        let args;
        try {
          args = JSON.parse(call.function?.arguments ?? "{}");
        } catch {
          throw new Error(`LLM tool ${call.function?.name} supplied malformed arguments`);
        }
        const output = await callTool(call.function?.name, args);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(output),
        });
      }
    }
    if (!finalMessage) throw new Error("LLM planner did not produce a final response");
    const parsed = parseJsonContent(finalMessage.content);
    const rawResponse = contentText(finalMessage.content);
    const result = Object.freeze({
      plans: parsed.plans,
      modelId,
      requestHash,
      responseHash: stableHash(rawResponse),
      cacheHit: false,
      latencyMs: Math.round(performance.now() - started),
      usage: Object.freeze(combinedUsage),
    });
    await writeCache(cachePath, result);
    return result;
  };
}
