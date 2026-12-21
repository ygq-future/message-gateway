import type { Context } from 'hono';
import type { z } from 'zod';

/** Flattens Zod validation errors into the API `issues` payload shape. */
export function formatZodIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

/** Safely parses a JSON request body; returns `undefined` on malformed JSON. */
export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}
