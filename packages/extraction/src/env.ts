import { extractionTiming } from "@lomi/core";
import { OpenAICompatibleClient, type LlmClient } from "./client.js";
import { FakeLlmClient } from "./fake-client.js";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

/** Picks the LLM client from env. A missing key falls back to the fake client with a loud warning. */
export function createLlmClientFromEnv(
  env: NodeJS.ProcessEnv,
  warn: (message: string) => void = console.warn,
): LlmClient {
  const provider = (env.LLM_PROVIDER ?? "groq").toLowerCase();
  const timeoutMs = extractionTiming.llmTimeoutMs;

  if (provider === "fake") return new FakeLlmClient();

  if (provider === "groq") {
    const apiKey = env.GROQ_API_KEY ?? "";
    if (apiKey.length === 0) {
      warn("GROQ_API_KEY is not set: using the FAKE extraction client. Set it in .env for real LLM extraction.");
      return new FakeLlmClient();
    }
    return new OpenAICompatibleClient({
      apiKey,
      baseURL: GROQ_BASE_URL,
      model: env.LLM_MODEL || "openai/gpt-oss-120b",
      timeoutMs,
    });
  }

  if (provider === "openai") {
    const apiKey = env.OPENAI_API_KEY ?? "";
    if (apiKey.length === 0) {
      warn("OPENAI_API_KEY is not set: using the FAKE extraction client.");
      return new FakeLlmClient();
    }
    return new OpenAICompatibleClient({ apiKey, model: env.LLM_MODEL || "gpt-4o-mini", timeoutMs });
  }

  throw new Error(`Unknown LLM_PROVIDER "${provider}" (expected groq, openai, or fake)`);
}
