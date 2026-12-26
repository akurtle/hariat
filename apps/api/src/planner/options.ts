import type { Config } from "../config";
import type { PlannerOptions } from "./service";

/** The planner's limits from the settings: one mapping for the server and the evals. */
export function plannerOptions(config: Config): PlannerOptions {
  return {
    maxSteps: config.PLAN_MAX_STEPS,
    modelTimeoutMs: config.AI_TIMEOUT_MS,
    turnDeadlineMs: config.PLAN_TURN_DEADLINE_MS,
    minModelCallMs: config.PLAN_MIN_MODEL_CALL_MS,
    toolAttempts: config.PLAN_TOOL_ATTEMPTS,
    toolRetryDelayMs: config.PLAN_TOOL_RETRY_DELAY_MS,
    proposalTtlMs: config.PLAN_PROPOSAL_TTL_MS,
    routeMaxAgeMs: config.PLAN_ROUTE_MAX_AGE_MS,
    minMoveM: config.PLAN_MIN_MOVE_M,
    faults: config.FAULT_INJECT,
    maxSearches: config.MAX_SEARCHES,
    maxWaitMinutes: config.PLAN_MAX_WAIT_MINUTES,
    maxCandidates: config.PLAN_MAX_CANDIDATES,
  };
}
