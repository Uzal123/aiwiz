/**
 * LLM Client — Supports Azure OpenAI, standard OpenAI, and LiteLLM proxy.
 *
 * Configure via environment variables:
 *   LLM_TYPE        — "azure" for Azure OpenAI, anything else for standard OpenAI-compatible
 *   LLM_BASE_URL    — API base URL
 *   LLM_API_KEY     — API key
 *   LLM_API_VERSION — Azure API version (e.g. 2025-01-01-preview)
 *   LLM_MODEL       — Deployment name (Azure) or model name (OpenAI)
 */

import { logger } from "./logger.js";

const LLM_TYPE = (process.env.LLM_TYPE || "openai").toLowerCase();
const LLM_BASE_URL = (process.env.LLM_BASE_URL || "http://localhost:4000").replace(/\/+$/, "");
const LLM_API_KEY = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "";
const LLM_API_VERSION = process.env.LLM_API_VERSION || "2025-01-01-preview";
const LLM_MODEL = process.env.LLM_MODEL || "gpt-4o";

const IS_AZURE = LLM_TYPE === "azure";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface LLMOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: "json" | "text";
}

interface LLMUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface LLMResult {
  content: string;
  usage: LLMUsage;
  model: string;
}

async function callLLM(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResult> {
  const model = options.model || LLM_MODEL;
  const temperature = options.temperature ?? 0.1;
  const maxTokens = options.maxTokens ?? 4096;

  const payload: Record<string, unknown> = {
    messages,
    temperature,
    max_tokens: maxTokens,
  };

  // Azure OpenAI doesn't use "model" in the body — it's in the URL path
  if (!IS_AZURE) {
    payload.model = model;
  }

  if (options.responseFormat === "json") {
    payload.response_format = { type: "json_object" };
  }

  // Build URL and headers based on provider type
  let url: string;
  let headers: Record<string, string>;

  if (IS_AZURE) {
    // Azure OpenAI: /openai/deployments/{deployment}/chat/completions?api-version=...
    url = `${LLM_BASE_URL}/openai/deployments/${model}/chat/completions?api-version=${LLM_API_VERSION}`;
    headers = {
      "Content-Type": "application/json",
      "api-key": LLM_API_KEY,
    };
  } else {
    // Standard OpenAI / LiteLLM
    url = `${LLM_BASE_URL}/v1/chat/completions`;
    headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LLM_API_KEY}`,
    };
  }

  const startTime = Date.now();

  logger.info("LLM call starting", { provider: IS_AZURE ? "azure" : "openai", model, url: url.split("?")[0] });

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.text();
    logger.error("LLM call failed", { status: res.status, body: body.slice(0, 500), model });
    throw new Error(`LLM API error ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json() as {
    choices: Array<{ message: { content: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    model?: string;
  };

  const usage: LLMUsage = {
    promptTokens: data.usage?.prompt_tokens || 0,
    completionTokens: data.usage?.completion_tokens || 0,
    totalTokens: data.usage?.total_tokens || 0,
  };

  const elapsed = Date.now() - startTime;
  logger.info("LLM call completed", {
    model,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    elapsedMs: elapsed,
  });

  return {
    content: data.choices[0].message.content,
    usage,
    model: data.model || model,
  };
}

/**
 * Call LLM and return the text response.
 */
export async function llmText(
  messages: ChatMessage[],
  options: LLMOptions = {}
): Promise<LLMResult> {
  return callLLM(messages, { ...options, responseFormat: "text" });
}

/**
 * Call LLM and parse the response as JSON.
 */
export async function llmJSON<T = Record<string, unknown>>(
  messages: ChatMessage[],
  options: LLMOptions = {}
): Promise<LLMResult & { parsed: T }> {
  const result = await callLLM(messages, { ...options, responseFormat: "json" });

  let parsed: T;
  try {
    parsed = JSON.parse(result.content) as T;
  } catch {
    // Sometimes LLM wraps JSON in markdown — try to extract
    const match = result.content.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    if (match) {
      parsed = JSON.parse(match[1].trim()) as T;
    } else {
      throw new Error("LLM returned invalid JSON: " + result.content.slice(0, 200));
    }
  }

  return { ...result, parsed };
}

/**
 * Extract code from markdown code blocks if present.
 */
export function extractCodeBlock(text: string): string {
  const match = text.match(/```(?:\w+)?\s*\n([\s\S]*?)```/);
  return match ? match[1].trim() : text.trim();
}

/**
 * Truncate source code to fit within context window.
 * Leaves room for the system prompt and response.
 */
export function truncateSource(code: string, maxChars = 30000): string {
  if (code.length <= maxChars) return code;
  return code.slice(0, maxChars) + "\n\n// ... [TRUNCATED — file too large, showing first " + maxChars + " characters]";
}

export { LLM_MODEL, LLM_BASE_URL, type ChatMessage, type LLMResult, type LLMUsage, type LLMOptions };
