import OpenAI from "openai";
import type { FieldSpec } from "./fields.js";
import { buildPrompt, extractionJsonSchema, llmOutputSchema, type LlmOutput } from "./prompt.js";

export interface ExtractRequest {
  documentType: string;
  fields: readonly FieldSpec[];
  text: string;
  signal?: AbortSignal;
}

export interface ExtractResponse {
  model: string;
  /** Exact prompt sent, stored on the attempt for debugging. */
  prompt: string;
  /** Raw response body text, stored even when it fails validation. */
  rawResponse: string;
  output: LlmOutput;
}

/** Thrown when the model answered but the answer is unusable. Carries the raw text for the attempt row. */
export class LlmResponseError extends Error {
  constructor(
    message: string,
    readonly prompt: string,
    readonly rawResponse: string,
  ) {
    super(message);
    this.name = "LlmResponseError";
  }
}

export interface LlmClient {
  readonly model: string;
  extract(request: ExtractRequest): Promise<ExtractResponse>;
}

export function parseLlmOutput(raw: string, prompt: string): LlmOutput {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new LlmResponseError("LLM returned invalid JSON", prompt, raw);
  }
  const parsed = llmOutputSchema.safeParse(json);
  if (!parsed.success) {
    throw new LlmResponseError(`LLM response did not match the schema: ${parsed.error.message}`, prompt, raw);
  }
  return parsed.data;
}

export interface OpenAICompatibleOptions {
  apiKey: string;
  model: string;
  /** https://api.groq.com/openai/v1 for Groq; omit for OpenAI. */
  baseURL?: string;
  timeoutMs: number;
}

/** Groq and OpenAI share the Chat Completions API with json_schema structured outputs. */
export class OpenAICompatibleClient implements LlmClient {
  readonly model: string;
  private readonly client: OpenAI;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.model = options.model;
    this.client = new OpenAI({
      apiKey: options.apiKey,
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      timeout: options.timeoutMs,
      // The SDK retries 408/409/429/5xx and connection errors with backoff.
      maxRetries: 2,
    });
  }

  async extract(request: ExtractRequest): Promise<ExtractResponse> {
    const { system, user } = buildPrompt(request.documentType, request.fields, request.text);
    const prompt = `SYSTEM:\n${system}\n\nUSER:\n${user}`;
    const completion = await this.client.chat.completions.create(
      {
        model: this.model,
        temperature: 0,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "extraction", strict: true, schema: extractionJsonSchema(request.fields) },
        },
      },
      request.signal ? { signal: request.signal } : {},
    );
    const raw = completion.choices[0]?.message.content ?? "";
    return { model: completion.model || this.model, prompt, rawResponse: raw, output: parseLlmOutput(raw, prompt) };
  }
}
