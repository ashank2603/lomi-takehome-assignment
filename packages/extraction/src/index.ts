export const packageId = "@lomi/extraction" as const;

export { parsePdfText } from "./pdf.js";
export { loadFieldSpecs, type FieldSpec, type FieldSpecs } from "./fields.js";
export { buildPrompt, extractionJsonSchema, llmOutputSchema, type LlmOutput, type Prompt } from "./prompt.js";
export {
  LlmResponseError,
  OpenAICompatibleClient,
  parseLlmOutput,
  type ExtractRequest,
  type ExtractResponse,
  type LlmClient,
} from "./client.js";
export { FakeLlmClient, fakeExtract, type FakeClientOptions } from "./fake-client.js";
export { validateExtraction, type ValidatedField } from "./validate.js";
export { createLlmClientFromEnv, GROQ_BASE_URL } from "./env.js";
