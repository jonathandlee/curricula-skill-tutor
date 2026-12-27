import type { ByokVendor } from "@curricula/core";
import { type ChatMessage, type FetchLike, ProviderHttpError } from "../types.js";

const EMPTY_FALLBACK = "Proceed strictly according to the system instructions.";
const LEADING_USER_FALLBACK = "Continue based on the preceding context.";

/**
 * Shared message normalizer used by Anthropic, Gemini, and OpenRouter adapters (R11).
 * Filters whitespace-only entries, merges adjacent same-role messages with `\n\n`,
 * and guarantees a leading `user` message with strict `user`/`assistant` alternation.
 */
export function normalizeChatMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const nonEmpty = messages.filter((m) => m.content.trim().length > 0);
  if (nonEmpty.length === 0) return [{ role: "user", content: EMPTY_FALLBACK }];

  const merged: ChatMessage[] = [];
  for (const msg of nonEmpty) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) prev.content = `${prev.content}\n\n${msg.content}`;
    else merged.push({ role: msg.role, content: msg.content });
  }
  if (merged[0]?.role !== "user") {
    merged.unshift({ role: "user", content: LEADING_USER_FALLBACK });
  }
  return merged;
}

/** Shared POST helper with optional HTTP 400 fallback retry and secret-safe ProviderHttpError. */
export async function postProviderJson<T>(opts: {
  provider: ByokVendor;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  fallbackBody?: ((errText: string) => Record<string, unknown> | null) | undefined;
  signal?: AbortSignal | undefined;
  fetchImpl?: FetchLike | undefined;
}): Promise<T> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const send = (payload: Record<string, unknown>) =>
    fetchImpl(opts.url, {
      method: "POST",
      headers: opts.headers,
      body: JSON.stringify(payload),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });

  let res = await send(opts.body);
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const retryPayload = res.status === 400 ? opts.fallbackBody?.(errText) : null;
    if (retryPayload) {
      res = await send(retryPayload);
      if (!res.ok) {
        throw new ProviderHttpError(opts.provider, res.status, await res.text().catch(() => ""));
      }
    } else {
      throw new ProviderHttpError(opts.provider, res.status, errText);
    }
  }
  return (await res.json()) as T;
}
