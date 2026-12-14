import { connection, CliError } from "./client.ts";
import { dispatch, HELP, type Io } from "./commands.ts";

export { connection, CliError, dispatch, HELP };
export type { Io };

/** The whole program, without touching the process: returns the exit code. */
export async function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, io: Io): Promise<number> {
  try {
    if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") return await dispatch({ url: "", token: "" }, ["help"], io);
    return await dispatch(connection(env), argv, io);
  } catch (err) {
    if (err instanceof CliError) {
      io.err(`manta: ${err.message}`);
      return err.exit;
    }
    const msg = err instanceof Error ? err.message : String(err);
    io.err(`manta: ${/Unknown option|argument|Unexpected/i.test(msg) ? msg : `unexpected error: ${msg}`}`);
    return 1;
  }
}
