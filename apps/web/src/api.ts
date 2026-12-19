import type { ChatRequest, ChatResponse } from "@hariat/shared";
import { config } from "./config";

export async function sendChat(body: ChatRequest): Promise<ChatResponse> {
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.chatTimeoutMs),
    });
  } catch {
    throw new Error("Can't reach the assistant. Check that the API is running, then try again.");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `The assistant returned an error (${res.status}). Try again.`);
  }
  return (await res.json()) as ChatResponse;
}
