import {
  ApplyResultSchema,
  CheckReportSchema,
  JournalSchema,
  ManifestBodySchema,
  ManifestBundleSchema,
  PlanSchema,
  ProfileSchema,
  RepoSnapshotSchema,
} from "@codai/axiom-schema";
import { z } from "zod";

export const SCHEMA_KINDS = [
  "Plan",
  "Manifest",
  "ManifestBundle",
  "CheckReport",
  "ApplyResult",
  "Profile",
  "Journal",
  "RepoSnapshot",
] as const;
export type SchemaKind = (typeof SCHEMA_KINDS)[number];

const BY_KIND: Record<SchemaKind, z.ZodType> = {
  Plan: PlanSchema,
  Manifest: ManifestBodySchema,
  ManifestBundle: ManifestBundleSchema,
  CheckReport: CheckReportSchema,
  ApplyResult: ApplyResultSchema,
  Profile: ProfileSchema,
  Journal: JournalSchema,
  RepoSnapshot: RepoSnapshotSchema,
};

export function isSchemaKind(v: unknown): v is SchemaKind {
  return typeof v === "string" && (SCHEMA_KINDS as readonly string[]).includes(v);
}

/** Draft 2020-12 JSON Schema, byte-identical to `packages/schema/schemas/<kind>.schema.json`. */
export function jsonSchemaFor(kind: SchemaKind): Record<string, unknown> {
  const json = z.toJSONSchema(BY_KIND[kind], {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  });
  return {
    $id: `https://dragoscv.github.io/axiom/schemas/v3/${kind}.schema.json`,
    title: kind,
    ...json,
  };
}

/**
 * Compact JSON Schema for tool input/output (spec/tools.json AND the wire).
 *
 * MC-17: `reused` defaults to `"ref"`, which emits a `$defs` block plus `$ref` for every
 * subschema that appears more than once — which a union like `toolOutputSchema` always does. MCP
 * clients are expected to read this: Gemini rejects a `$defs` loop and VS Code unrolls a `$ref`
 * array into `{ "type": "array" }` with no `items`, which the API answers with a 400 (that is why
 * `axiom_plan_begin` had its input schema flattened). Inlining is larger and always valid, so the
 * advertised schema and the committed spec carry no `$ref` at all.
 */
export function toolJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
    reused: "inline",
  });
}
