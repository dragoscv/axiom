/**
 * Closed set of error codes. Tests and callers assert on codes, never on message text.
 * `erasableSyntaxOnly` forbids `enum`, so this is a readonly tuple + derived union.
 */
export const ERROR_CODES = [
  // paths
  "ERR_PATH_NOT_RELATIVE_POSIX",
  "ERR_PATH_SEGMENT",
  "ERR_PATH_NOT_NFC",
  "ERR_PATH_RESERVED_NAME",
  "ERR_PATH_INVALID_CHAR",
  "ERR_PATH_CASE_COLLISION",
  /** First segment names a directory AXIOM reserves (`.axiom`, any case / 8.3 alias / realpath) (S-1305). */
  "ERR_PATH_RESERVED_DIR",
  "ERR_SYMLINK_IN_PATH",
  "ERR_CONTAINMENT",
  "ERR_TARGET_TYPE",
  "ERR_EXISTS",
  "ERR_NOT_FOUND",
  // content
  "ERR_BLOB_MISSING",
  "ERR_DIGEST_FORMAT",
  "ERR_DIGEST_MISMATCH",
  "ERR_SIZE_MISMATCH",
  "ERR_BLOB_TOO_LARGE",
  "ERR_BUNDLE_TOO_LARGE",
  // apply / roots
  "ERR_LOCKED",
  "ERR_ROOT_NOT_ALLOWED",
  "ERR_ROOT_REQUIRED",
  "ERR_ROOT_NOT_DIR",
  "ERR_CONFIRM_DIGEST_MISMATCH",
  "ERR_CHECKS_FAILED",
  "ERR_PREIMAGE_CHANGED",
  "ERR_JOURNAL_CORRUPT",
  /** A journal's hash chain is broken: an entry was edited, removed or reordered (S-706). */
  "ERR_JOURNAL_CHAIN",
  "ERR_EBUSY",
  /** Another staged / in-flight manifest on the same root touches an overlapping path (S-703). */
  "ERR_CONFLICT",
  // schema
  "ERR_INVALID_PLAN",
  "ERR_INVALID_MANIFEST",
  "ERR_INVALID_PROFILE",
  /** A profile declares a `version` newer than this binary understands (S-1307). */
  "ERR_PROFILE_VERSION",
  // checks
  "ERR_PREDICATE_UNKNOWN",
  "ERR_PREDICATE_PARAMS",
  "ERR_PROVIDER_FAILED",
  /** A plan or a caller tried to replace or weaken a check of the repository policy (4.0, D-50). */
  "ERR_POLICY_FLOOR",
  "ERR_GUARD_TIMEOUT",
  "ERR_GUARD_OUTPUT",
  /** A fact provider / predicate is disabled by the profile or a CLI gate (`--allow-guards`). */
  "ERR_FACT_DISABLED",
  // signing (D-16)
  "ERR_SIGNATURE_MISSING",
  "ERR_SIGNATURE_INVALID",
  /** Keyless (Sigstore) signing requested but no ambient OIDC token / network is available (S-705). */
  "ERR_KEYLESS_UNAVAILABLE",
  /** Anti-rollback state file (`.axiom/trust/state.json`) unreadable or fails schema. */
  "ERR_TRUST_STATE_CORRUPT",
  /** Rollback of a partially committed apply itself failed; the tree may be inconsistent. */
  "ERR_ROLLBACK",
  // template sources
  "ERR_EMITTER_UNKNOWN",
  "ERR_TEMPLATE_UNKNOWN",
  "ERR_TEMPLATE_PARAMS",
  // patch sources (D-17)
  /** Patch body is not parseable in the declared format. */
  "ERR_PATCH_FORMAT",
  /** The file under the root does not hash to the declared `preImage`. */
  "ERR_PATCH_PREIMAGE",
  /** A hunk's context / search block did not match exactly once. */
  "ERR_PATCH_NO_MATCH",
  // git (PR mode)
  "ERR_GIT_NOT_FOUND",
  "ERR_GIT_NOT_REPO",
  "ERR_GIT_DIRTY",
  "ERR_GIT_BRANCH_EXISTS",
  "ERR_GIT_BRANCH_INVALID",
  "ERR_GIT_FAILED",
  // tasks + chunked plans (S-406, D-24)
  /** `taskId` / `sessionId` unknown to this server (never created, expired, or already collected). */
  "ERR_TASK_NOT_FOUND",
  /** The task (or a guard inside it) was cancelled via `axiom_task_cancel`. */
  "ERR_TASK_CANCELLED",
  /** `axiom_plan_add` after `axiom_plan_seal`, or a chunk that would exceed the session's limits. */
  "ERR_PLAN_SESSION_STATE",
  // transport
  "ERR_REF_OFFLINE",
  "ERR_NET_DISABLED",
  "ERR_NET_DENIED",
  "ERR_NET_FAILED",
  "ERR_NOT_CANONICAL",
  /** Loopback daemon answered without a valid response MAC / token, or from a dead pid (S-1304). */
  "ERR_DAEMON_AUTH",
  /** Command-line usage error: unknown verb/option, missing argument (S-1311). */
  "ERR_USAGE",
  /** Tool or resource arguments fail the declared input schema (MCP input validation) (S-1421). */
  "ERR_INVALID_INPUT",
  "ERR_UNSUPPORTED_OP",
  "ERR_INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

export interface AxiomErrorOptions {
  path?: string;
  details?: Record<string, unknown>;
  /** One actionable sentence a caller can print as `fix: <hint>` (S-1417). */
  hint?: string;
  cause?: unknown;
}

export class AxiomError extends Error {
  readonly code: ErrorCode;
  readonly path: string | undefined;
  readonly details: Record<string, unknown> | undefined;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message?: string, options: AxiomErrorOptions = {}) {
    super(message ?? code, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AxiomError";
    this.code = code;
    this.path = options.path;
    this.details = options.details;
    this.hint = options.hint;
  }

  toJSON(): {
    code: ErrorCode;
    message: string;
    path?: string;
    details?: Record<string, unknown>;
  } {
    // The hint rides inside `details` (the house convention, see emitters.ts) so the envelope
    // keeps its shape {code, message, path?, details?} and a consumer reads `details.hint`.
    const details = this.hint === undefined ? this.details : { ...this.details, hint: this.hint };
    const out: {
      code: ErrorCode;
      message: string;
      path?: string;
      details?: Record<string, unknown>;
    } = { code: this.code, message: this.message };
    if (this.path !== undefined) out.path = this.path;
    if (details !== undefined) out.details = details;
    return out;
  }
}

export function isAxiomError(value: unknown): value is AxiomError {
  return (
    value instanceof AxiomError ||
    (typeof value === "object" &&
      value !== null &&
      (value as { name?: unknown }).name === "AxiomError" &&
      isErrorCode((value as { code?: unknown }).code))
  );
}
