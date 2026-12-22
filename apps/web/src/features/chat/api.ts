import type { ChatRequest, ChatResponse } from "@hariat/shared";
import { config } from "@/config/env";
import { postJson } from "@/lib/http";

export function sendChat(body: ChatRequest): Promise<ChatResponse> {
  return postJson<ChatResponse>("/api/chat", body, { timeoutMs: config.chatTimeoutMs });
}
