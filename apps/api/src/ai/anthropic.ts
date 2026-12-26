/** What every call to the Anthropic API shares: the chat parser and the trip planner. */

/** How much the model thinks before answering (AI_EFFORT). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Beta that lets the API retry on a fallback model if a safety classifier declines. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
