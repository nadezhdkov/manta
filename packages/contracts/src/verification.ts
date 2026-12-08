// Ported from Navarch (`VerificationCheck` and `VerificationReport` in packages/contracts/src/work.ts, MIT, same owner),
// without the container sandbox fields (Navarch ADR 0035), which Manta has not decided on.
import { z } from "zod";

/** One verification command and its result. */
export const VerificationCheck = z.object({
  name: z.string(),
  command: z.string(),
  /** A failing required check fails the run; an optional one is a warning. */
  required: z.boolean(),
  /** Null when the command was killed (timeout or cancel) or could not start. */
  exit_code: z.number().int().nullable(),
  duration_ms: z.number().int().nonnegative(),
  /** Last output, redacted. */
  output_tail: z.string(),
});
export type VerificationCheck = z.infer<typeof VerificationCheck>;

export const VerificationReport = z.object({
  checks: z.array(VerificationCheck),
  /** False when a required check failed. A run with no checks passes but is unverified (a warning). */
  passed: z.boolean(),
  blocking_failures: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type VerificationReport = z.infer<typeof VerificationReport>;
