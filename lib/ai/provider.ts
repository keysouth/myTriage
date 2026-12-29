// The one place the rest of the app touches an AI provider. Swap OpenAI for another
// provider by adding a module that implements LabelProvider (decision 2026-12-28).

export interface LabelRequest {
  system: string;
  user: string;
  /** JSON Schema the answer must follow. */
  schema: Record<string, unknown>;
}

export interface LabelProvider {
  /** Recorded with every decision so a bad change can be traced. */
  readonly model: string;
  /** Returns the model's answer as parsed JSON. Throws if the call fails. */
  complete(req: LabelRequest): Promise<unknown>;
}
