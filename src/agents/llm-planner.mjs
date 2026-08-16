import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
  buildCompanyPlanOutputSchema,
  buildCompanyPlanPrompt,
  COMPANY_PLAN_SYSTEM_PROMPT,
  COMPANY_PLAN_TOOL_DEFINITIONS,
} from "./prompts/company-plan-first-v1.mjs";

const DEFAULT_OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const DEFAULT_OPENAI_MODEL = "gpt-5.6-luna";
const DEFAULT_OPENAI_REASONING_EFFORT = "low";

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

function responseOutputText(payload) {
  if (typeof payload?.output_text === "string") return payload.output_text;
  return (payload?.output ?? []).flatMap((item) => item?.type === "message" ? item.content ?? [] : [])
    .filter((item) => item?.type === "output_text")
    .map((item) => item.text ?? "")
    .join("");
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
  if (environment.OPENAI_API_KEY) {
    const baseUrl = environment.OPENAI_BASE_URL?.replace(/\/$/, "");
    const maxOutputTokens = Number(environment.OPENAI_MAX_OUTPUT_TOKENS ?? 6_000);
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) {
      throw new TypeError("OPENAI_MAX_OUTPUT_TOKENS must be a positive integer");
    }
    return Object.freeze({
      apiUrl: environment.OPENAI_RESPONSES_URL ?? (baseUrl ? `${baseUrl}/responses` : DEFAULT_OPENAI_RESPONSES_URL),
      apiKey: environment.OPENAI_API_KEY,
      modelId: environment.OPENAI_MODEL ?? DEFAULT_OPENAI_MODEL,
      protocol: "responses",
      reasoningEffort: environment.OPENAI_REASONING_EFFORT ?? DEFAULT_OPENAI_REASONING_EFFORT,
      maxOutputTokens,
      ...(environment.LLM_CACHE_DIR ? { cacheDirectory: path.resolve(environment.LLM_CACHE_DIR) } : {}),
    });
  }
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
    protocol: environment.LLM_PROTOCOL ?? (apiUrl.endsWith("/responses") ? "responses" : "chat-completions"),
    reasoningEffort: environment.LLM_REASONING_EFFORT ?? DEFAULT_OPENAI_REASONING_EFFORT,
    maxOutputTokens: Number(environment.LLM_MAX_OUTPUT_TOKENS ?? 6_000),
    ...(environment.LLM_CACHE_DIR ? { cacheDirectory: path.resolve(environment.LLM_CACHE_DIR) } : {}),
  });
}

function responsesToolDefinitions() {
  return COMPANY_PLAN_TOOL_DEFINITIONS.map(({ function: definition }) => ({
    type: "function",
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
  }));
}

async function providerRequest({ fetchImpl, apiUrl, apiKey, body }) {
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const responseBody = await response.text();
    throw new Error(`LLM provider returned HTTP ${response.status}: ${responseBody.slice(0, 600)}`);
  }
  return response.json();
}

export function createLlmPlanner({
  apiUrl,
  apiKey,
  modelId,
  fetchImpl = globalThis.fetch,
  cacheDirectory = path.resolve("research", "model-cache"),
  maxToolRounds = 6,
  protocol = apiUrl?.endsWith("/responses") ? "responses" : "chat-completions",
  reasoningEffort = DEFAULT_OPENAI_REASONING_EFFORT,
  maxOutputTokens = 6_000,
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
      protocol,
      reasoningEffort,
      maxOutputTokens,
      systemPrompt: COMPANY_PLAN_SYSTEM_PROMPT,
      userPrompt,
      tools: COMPANY_PLAN_TOOL_DEFINITIONS,
    };
    const requestHash = stableHash(requestIdentity);
    const cachePath = path.join(cacheDirectory, `${requestHash}.json`);
    const cached = await readCache(cachePath);
    if (cached) return Object.freeze({ ...cached, cacheHit: true, latencyMs: 0 });

    const started = performance.now();
    if (protocol === "responses") {
      const input = [{ role: "user", content: userPrompt }];
      const tools = responsesToolDefinitions();
      const outputSchema = buildCompanyPlanOutputSchema(targetContexts);
      let combinedUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      let rawResponse = null;
      for (let round = 0; round <= maxToolRounds; round += 1) {
        const payload = await providerRequest({
          fetchImpl,
          apiUrl,
          apiKey,
          body: {
            model: modelId,
            instructions: COMPANY_PLAN_SYSTEM_PROMPT,
            input,
            tools,
            tool_choice: "auto",
            parallel_tool_calls: true,
            reasoning: { effort: reasoningEffort },
            text: {
              verbosity: "low",
              format: {
                type: "json_schema",
                name: "company_forecast_plans",
                strict: true,
                schema: outputSchema,
              },
            },
            max_output_tokens: maxOutputTokens,
            store: false,
          },
        });
        const usage = safeUsage(payload.usage);
        if (usage) {
          combinedUsage = {
            inputTokens: combinedUsage.inputTokens + (usage.inputTokens ?? 0),
            outputTokens: combinedUsage.outputTokens + (usage.outputTokens ?? 0),
            totalTokens: combinedUsage.totalTokens + (usage.totalTokens ?? 0),
          };
        }
        const calls = (payload.output ?? []).filter((item) => item?.type === "function_call");
        if (calls.length === 0) {
          rawResponse = responseOutputText(payload);
          if (!rawResponse) {
            throw new Error(`OpenAI Responses planner produced no final text (status: ${payload.status ?? "unknown"})`);
          }
          break;
        }
        if (round === maxToolRounds) throw new Error(`LLM planner exceeded ${maxToolRounds} tool rounds`);
        input.push(...(payload.output ?? []));
        for (const call of calls) {
          let args;
          try {
            args = JSON.parse(call.arguments ?? "{}");
          } catch {
            throw new Error(`LLM tool ${call.name} supplied malformed arguments`);
          }
          const output = await callTool(call.name, args);
          input.push({
            type: "function_call_output",
            call_id: call.call_id,
            output: JSON.stringify(output),
          });
        }
      }
      if (!rawResponse) throw new Error("LLM planner did not produce a final response");
      const parsed = parseJsonContent(rawResponse);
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
    }
    if (protocol !== "chat-completions") throw new TypeError(`Unknown LLM protocol: ${protocol}`);
    const messages = [
      { role: "system", content: COMPANY_PLAN_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ];
    let combinedUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    let finalMessage = null;
    for (let round = 0; round <= maxToolRounds; round += 1) {
      const payload = await providerRequest({
        fetchImpl,
        apiUrl,
        apiKey,
        body: {
          model: modelId,
          messages,
          tools: COMPANY_PLAN_TOOL_DEFINITIONS,
          tool_choice: "auto",
          response_format: { type: "json_object" },
          temperature: 0,
        },
      });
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
