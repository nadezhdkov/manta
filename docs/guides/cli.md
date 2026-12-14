# The `manta` command

A thin client of the running daemon's Core API (architecture rule 1: it has no logic of its own). Start Manta first (`make start`).

```sh
pnpm manta status
pnpm manta projects
pnpm manta run "Add a --version flag and a test" --project my-repo --budget 2 --wait
pnpm manta runs
pnpm manta show calm-manta
pnpm manta approvals            # what is waiting for you
pnpm manta approve apr_...      # or: reject
pnpm manta cancel calm-manta
pnpm manta quota                # plan limits the agents last reported
```

- `--wait` follows the run and exits `0` only when it ends `done` (or `pr_opened`), `1` otherwise, so it works in scripts. When a
  run needs an approval it says so on stderr with the command to run.
- `--json` prints machine-readable output for every command.
- It finds the daemon at `MANTA_URL` (default `http://127.0.0.1:7777`) and signs in with `MANTA_TOKEN`, or with the token file in the
  Manta home (`MANTA_HOME`, default `~/.manta`). The token is never printed and never part of an error message.
- Exit codes: `0` ok, `1` the daemon refused or the run did not succeed, `2` no or wrong token, `3` Manta is not reachable.

What you may do is what the owner may do: every command goes through the same policy as the web app. A phone's token works too, with a phone's limits.

Not built: following a run's live output (`--wait` polls every 2 s), starting a run from an issue, adding or creating projects, pausing and taking over a run.
