import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { AppError } from "./errors";

interface Schemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

type Infer<S> = S extends z.ZodType ? z.infer<S> : undefined;

export interface ValidatedInput<S extends Schemas> {
  body: Infer<S["body"]>;
  query: Infer<S["query"]>;
  params: Infer<S["params"]>;
}

export interface ValidationIssue {
  location: "body" | "query" | "params";
  path: string;
  message: string;
}

function issuesOf(location: ValidationIssue["location"], error: z.ZodError): ValidationIssue[] {
  return error.issues.map((i) => ({ location, path: i.path.join("."), message: i.message }));
}

/**
 * Wrap a route handler with Zod validation of body/query/params.
 * - Invalid input -> 400 VALIDATION_FAILED with per-field details; the handler never runs.
 * - The handler receives typed, parsed values (unknown keys stripped or rejected per schema).
 * - If the handler returns a value and hasn't responded, it is sent as JSON.
 * Express 5 forwards rejected promises to the error handler, so handlers may throw AppError.
 */
export function validate<S extends Schemas>(
  schemas: S,
  handler: (input: ValidatedInput<S>, req: Request, res: Response) => unknown,
): RequestHandler {
  return async (req, res) => {
    const issues: ValidationIssue[] = [];
    const parsed: Record<string, unknown> = {};

    for (const location of ["params", "query", "body"] as const) {
      const schema = schemas[location];
      if (!schema) continue;
      const result = schema.safeParse(req[location]);
      if (result.success) parsed[location] = result.data;
      else issues.push(...issuesOf(location, result.error));
    }

    if (issues.length > 0) {
      throw new AppError("VALIDATION_FAILED", "Request validation failed.", { details: issues });
    }

    const output = await handler(parsed as unknown as ValidatedInput<S>, req, res);
    if (output !== undefined && !res.headersSent) res.json(output);
  };
}
