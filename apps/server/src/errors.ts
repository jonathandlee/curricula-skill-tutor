import { ColabExportError, DagCycleError, DagValidationError } from "@curricula/core";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class AppError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: ContentfulStatusCode, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export class BadRequestError extends AppError {
  constructor(message: string, code = "BAD_REQUEST", details?: unknown) {
    super(400, code, message, details);
  }
}
export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required.", code = "UNAUTHORIZED") {
    super(401, code, message);
  }
}
export class ForbiddenError extends AppError {
  constructor(message = "Access denied.", code = "FORBIDDEN") {
    super(403, code, message);
  }
}
export class NotFoundError extends AppError {
  constructor(message = "Resource not found.", code = "NOT_FOUND") {
    super(404, code, message);
  }
}
export class UpstreamError extends AppError {
  constructor(message: string, code = "UPSTREAM_ERROR", details?: unknown) {
    super(502, code, message, details);
  }
}

/** Parses a JSON request body cleanly, throwing HTTP 400 `INVALID_JSON` on malformed syntax. */
export async function parseJsonBody(
  c: Context,
  options: { optional?: boolean | undefined } = {},
): Promise<unknown> {
  const raw = await c.req.text();
  if (!raw.trim()) {
    if (options.optional) return {};
    throw new BadRequestError("Invalid JSON request body.", "INVALID_JSON");
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new BadRequestError("Invalid JSON request body.", "INVALID_JSON");
  }
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9._-]{6,}/g,
  /sk-or-(?:v1-)?[A-Za-z0-9._-]{6,}/g,
  /AIza[0-9A-Za-z_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /(?:x-api-key|x-goog-api-key|x-anthropic-key|x-gemini-key|x-openrouter-key)\s*[:=]\s*[^\s,"';}]+/gi,
];

/** Scrubs API keys, Bearer tokens, and caller-supplied secret values from strings (R21). */
export function redactSecrets(input: string, extraSecrets?: readonly string[]): string {
  let out = input;
  for (const secret of extraSecrets ?? []) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6) out = out.split(trimmed).join("[REDACTED]");
  }
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

export function redactUnknown(value: unknown, extraSecrets?: readonly string[]): unknown {
  if (typeof value === "string") return redactSecrets(value, extraSecrets);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, extraSecrets));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactUnknown(v, extraSecrets)]),
    );
  }
  return value;
}

export interface ErrorJsonBody {
  error: string;
  code: string;
  details?: unknown;
}

const NAMED_ERROR_MAP: Readonly<Record<string, [ContentfulStatusCode, string]>> = {
  MissingApiKeyError: [400, "MISSING_API_KEY"],
  UnsupportedProviderError: [400, "UNSUPPORTED_PROVIDER"],
  AiProviderError: [502, "AI_PROVIDER_ERROR"],
  ProviderHttpError: [502, "AI_PROVIDER_ERROR"],
  StructuredOutputError: [502, "AI_OUTPUT_INVALID"],
};

export function formatErrorResponse(
  err: unknown,
  extraSecrets?: readonly string[],
): { status: ContentfulStatusCode; body: ErrorJsonBody } {
  const scrub = (s: string) => redactSecrets(s, extraSecrets);

  if (err instanceof AppError) {
    const body: ErrorJsonBody = { error: scrub(err.message), code: err.code };
    if (err.details !== undefined) body.details = redactUnknown(err.details, extraSecrets);
    return { status: err.status, body };
  }
  if (err instanceof SyntaxError) {
    return { status: 400, body: { error: "Invalid JSON request body.", code: "INVALID_JSON" } };
  }
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join("."), message: scrub(i.message) }));
    const first = issues[0];
    return {
      status: 400,
      body: {
        error: scrub(
          first
            ? `Invalid request: ${first.path || "body"} ${first.message}`
            : "Invalid request payload.",
        ),
        code: "VALIDATION_ERROR",
        details: issues,
      },
    };
  }
  if (err instanceof DagCycleError) {
    return {
      status: 400,
      body: { error: scrub(err.message), code: "INVALID_DAG", details: { cycles: err.cycles } },
    };
  }
  if (err instanceof DagValidationError) {
    return { status: 400, body: { error: scrub(err.message), code: "INVALID_DAG" } };
  }
  if (err instanceof ColabExportError) {
    return { status: 400, body: { error: scrub(err.message), code: "NOT_COMPUTATIONAL" } };
  }
  if (err instanceof Error) {
    const mapped = NAMED_ERROR_MAP[err.name];
    if (mapped) return { status: mapped[0], body: { error: scrub(err.message), code: mapped[1] } };
    return {
      status: 500,
      body: { error: scrub(err.message || "Internal server error."), code: "INTERNAL_ERROR" },
    };
  }
  return { status: 500, body: { error: "Internal server error.", code: "INTERNAL_ERROR" } };
}
