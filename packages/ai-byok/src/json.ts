import { z } from "zod";

export const COMPACT_SCHEMA_HINT_MAX_CHARS = 1200;

/** Extracts valid JSON from raw LLM text, handling code fences and surrounding prose. */
export function extractJsonFromText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // fall through
    }
  }

  for (const match of trimmed.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)```/g)) {
    const inner = (match[1] ?? "").trim();
    if (!inner) continue;
    try {
      JSON.parse(inner);
      return inner;
    } catch {
      // keep scanning
    }
  }

  for (let start = 0; start < trimmed.length; start++) {
    const open = trimmed[start];
    if (open !== "{" && open !== "[") continue;
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === open) depth += 1;
      else if (ch === close && --depth === 0) {
        const candidate = trimmed.slice(start, i + 1);
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          break;
        }
      }
    }
  }
  return trimmed;
}

/** Formats Zod v4 validation issues into concise path-prefixed strings for repair retries. */
export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map(
    (i) => `${i.path.length > 0 ? i.path.map(String).join(".") : "<root>"}: ${i.message}`,
  );
}

function stripSchemaMeta(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSchemaMeta);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k !== "$schema" && k !== "$id" && k !== "title" && k !== "additionalProperties") {
      out[k] = stripSchemaMeta(v);
    }
  }
  return out;
}

/** Converts a Zod schema to clean JSON Schema (stripping `$schema` / verbose metadata) for native structured outputs. */
export function toCleanJsonSchema(schema: z.ZodType): Record<string, unknown> | null {
  try {
    const cleaned = stripSchemaMeta(z.toJSONSchema(schema, { unrepresentable: "any" }));
    return cleaned && typeof cleaned === "object" && !Array.isArray(cleaned)
      ? (cleaned as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function renderCompactType(node: unknown, depth: number): string {
  if (!node || typeof node !== "object" || Array.isArray(node)) return "unknown";
  if (depth > 4) return "object";
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.enum) && obj.enum.length > 0)
    return obj.enum.map((v) => JSON.stringify(v)).join(" | ");
  if ("const" in obj) return JSON.stringify(obj.const);
  const union = Array.isArray(obj.anyOf) ? obj.anyOf : Array.isArray(obj.oneOf) ? obj.oneOf : null;
  if (union) return [...new Set(union.map((u) => renderCompactType(u, depth + 1)))].join(" | ");
  if (Array.isArray(obj.type)) return obj.type.map(String).join(" | ");
  if (obj.type === "array") {
    const item = renderCompactType(obj.items, depth + 1);
    return item.includes(" | ") || item.startsWith("{") ? `Array<${item}>` : `${item}[]`;
  }
  if (obj.type === "object" || obj.properties) {
    const props = obj.properties;
    if (props && typeof props === "object" && !Array.isArray(props)) {
      const req = new Set(Array.isArray(obj.required) ? obj.required.map(String) : []);
      return `{ ${Object.entries(props as Record<string, unknown>)
        .map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${renderCompactType(v, depth + 1)}`)
        .join("; ")} }`;
    }
    return "Record<string, unknown>";
  }
  return obj.type === "integer" ? "number" : typeof obj.type === "string" ? obj.type : "unknown";
}

function clampHint(hint: string): string {
  const compact = hint.replace(/[ \t]+/g, " ").trim();
  return compact.length <= COMPACT_SCHEMA_HINT_MAX_CHARS
    ? compact
    : `${compact.slice(0, COMPACT_SCHEMA_HINT_MAX_CHARS - 3).trimEnd()}...`;
}

/** Builds a compact TypeScript-like shape hint guaranteed `<= 1,200` chars (fixes Bug 1.2.2). */
export function buildCompactSchemaHint(schema: z.ZodType, explicitHint?: string): string {
  if (explicitHint?.trim()) return clampHint(explicitHint);
  const clean = toCleanJsonSchema(schema);
  return clean ? clampHint(renderCompactType(clean, 0)) : "{ ... }";
}
