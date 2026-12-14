// Adapted from Navarch (apps/daemon/src/daemon.ts, MIT, same owner): the process that owns the event store, the
// orchestrator and the gateway. Navarch's schedulers, inbox, GitHub, relay, budgets and devices are not ported yet.
import { AttachmentStore } from "./attachments.ts";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClaudeCodeAdapter } from "@manta/adapter-claude-code";
import { CodexAdapter } from "@manta/adapter-codex";
import { AgentRuntime, PROFILES } from "@manta/agent-runtime";
import { redact, runtimePaths, type AgentAdapter, type FlowDefinition, type RuntimePaths } from "@manta/contracts";
import { EventStore } from "@manta/event-store";
import { parseFlow, type FlowCatalog } from "@manta/flow-engine";
import { Orchestrator, type OrchestratorDeps } from "@manta/orchestrator";
import { PolicyEngine } from "@manta/policy";
import type { FastifyInstance } from "fastify";
import { LspHost } from "@manta/lsp";
import { TerminalHost } from "@manta/terminal";
import { detectTailscale, type TailscaleInfo } from "./tailscale.ts";
import { PairingCodes } from "./pairing.ts";
import { tightenPrivate } from "./private-files.ts";
import { PushNotifier } from "./push-notifier.ts";
import { loadVapid, type Vapid } from "./webpush.ts";
import { Edge, type EdgeConfig } from "./nginx.ts";
import { buildServer } from "./server.ts";
import { loadToken } from "./token.ts";

/** The repository's built-in Flows. */
export const FLOWS_DIR = fileURLToPath(new URL("../../../flows/", import.meta.url));
/** The gateway listens here and nowhere else (architecture rule 6). */
/** The built web UI, where `make web-build` puts it. */
export const WEB_DIR = fileURLToPath(new URL("../../web/dist/", import.meta.url));
export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 7777;

/** The origin of a public URL, or an error saying what is wrong with it: it ends up in links a phone is told to open. */
export function parsePublicUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`MANTA_PUBLIC_URL is not a URL: "${text}"`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("MANTA_PUBLIC_URL must start with https:// (or http://)");
  if (url.username || url.password) throw new Error("MANTA_PUBLIC_URL must not contain credentials");
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) throw new Error("MANTA_PUBLIC_URL must be an address only, like https://host:port (no path, query or fragment)");
  return url.origin;
}

/** Loads every `*.yaml` Flow of a directory; an invalid one stops the daemon from starting. */
export function loadFlows(dir: string = FLOWS_DIR, texts?: Map<string, string>): Map<string, FlowDefinition> {
  const flows = new Map<string, FlowDefinition>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort()) {
    const text = readFileSync(join(dir, file), "utf8");
    const flow = parseFlow(text, `flows/${file}`);
    texts?.set(flow.metadata.name, text);
    if (flows.has(flow.metadata.name)) throw new Error(`flows/${file}: a flow named ${flow.metadata.name} already exists`);
    flows.set(flow.metadata.name, flow);
  }
  return flows;
}

export type DaemonOptions = {
  home: string;
  /** 0 picks a free port. */
  port?: number;
  /** Default: claude-code and codex. */
  adapters?: readonly AgentAdapter[];
  defaultAdapter?: string;
  flowsDir?: string;
  /** The built web UI, served by the daemon itself. Used when there is no nginx; with nginx, give it to `edge` instead. */
  webRoot?: string;
  /** Host names beyond loopback that clients may use (MANTA_HOSTS, e.g. the tailnet name). With or without nginx. */
  hosts?: readonly string[];
  /**
   * The address a phone reaches this daemon by (e.g. `https://arkhe.tail1234.ts.net`): an origin, no path. Pairing links
   * and their QR code are built from it, whatever address the owner's own browser used.
   */
  publicUrl?: string;
  /** The owner reaches the daemon over HTTPS (`tailscale serve`): cookies are marked Secure. */
  https?: boolean;
  /**
   * Put nginx in front: it listens on `port` and the daemon moves to a random loopback port behind it. Without it the
   * daemon listens on `port` itself and does its own rate limiting.
   */
  /** The owner's home folder, where the Welcome screen's folder picker starts and stays inside. Default: the user's home. */
  userHome?: string;
  /** Looking for Tailscale to build the phone link (`bin`: the program, default `tailscale` on PATH; `off`: do not look). */
  tailscale?: { bin?: string; off?: boolean };
  /** Web Push: extra exact `host[:port]` endpoints the daemon may post to, beyond the known push services (tests). */
  push?: { allowHosts?: readonly string[] };
  edge?: { nginx: string; hosts?: readonly string[]; webRoot?: string; /** The address nginx listens on (default loopback), see `resolveBind`. */ bind?: string };
  orchestrator?: Partial<Pick<OrchestratorDeps, "defaultAutonomy" | "defaultBudget" | "taskTimeoutMs" | "verifyTimeoutMs">>;
};

export class Daemon {
  readonly paths: RuntimePaths;
  readonly store: EventStore;
  readonly orchestrator: Orchestrator;
  /** The Flows a run can use, by name (read-only: `GET /api/flows/:name`). */
  readonly flows: ReadonlyMap<string, FlowDefinition>;
  /** The YAML text of each built-in Flow, so the Studio can start a copy from it. */
  readonly flowTexts = new Map<string, string>();
  readonly policy = new PolicyEngine();
  /** What a Flow may name (agent profiles and adapters), so a check can say "unknown profile". */
  get flowCatalog(): FlowCatalog {
    return { profiles: [...PROFILES.keys()], adapters: this.adapters.map((a) => a.id) };
  }
  readonly token: string;
  /** The directory the daemon serves the web UI from, if it does (no nginx). */
  readonly webRoot: string | undefined;
  /** The owner's home folder (the folder picker never leaves it). */
  readonly userHome: string;
  /** `MANTA_PUBLIC_URL` (an origin), else the HTTPS address found by looking at `tailscale serve`; undefined when neither. */
  get publicUrl(): string | undefined {
    return this.explicitPublicUrl ?? this.detectedPublicUrl;
  }
  private readonly explicitPublicUrl: string | undefined;
  private detectedPublicUrl: string | undefined;
  private readonly detectedHosts = new Set<string>();
  private readonly tailscaleOptions: DaemonOptions["tailscale"];
  private edgeHosts: string[] = [];
  private lastConnect: { at: number; info: TailscaleInfo } | undefined;
  /** Whether the owner reaches the daemon over HTTPS (`MANTA_HTTPS`): Web Push needs it. */
  readonly https: boolean;
  /** Push endpoints allowed besides the known services. */
  readonly pushAllowHosts: readonly string[];
  /** Opt-in notifications to paired phones (ADR 0012). */
  readonly notifier: PushNotifier;
  private vapidKeys: Vapid | undefined;
  /** One-time codes that pair a phone. In memory only. */
  readonly pairing = new PairingCodes();
  /** Pictures waiting to go with a prompt (ADR 0020). */
  readonly attachments: AttachmentStore;
  /** Shells of workspaces (M2): they outlive the page that opened them, not the daemon. */
  readonly terminals: TerminalHost;
  /** The TypeScript language servers, one per workspace whose files the owner has open (ADR 0013, E5). */
  readonly lsp: LspHost;
  /** Host names the owner added (MANTA_HOSTS, e.g. a tailnet name), and the tailnet name found by looking, on top of loopback. */
  get extraHosts(): ReadonlySet<string> {
    return new Set([...this.configuredHosts, ...this.detectedHosts]);
  }
  private readonly configuredHosts: Set<string>;
  private readonly adapters: readonly AgentAdapter[];
  private readonly port: number;
  private app: FastifyInstance | undefined;
  private edge: Edge | undefined;
  private readonly edgeOptions: DaemonOptions["edge"];
  private listening: string | undefined;
  private readonly drives = new Set<Promise<void>>();

  constructor(options: DaemonOptions) {
    this.paths = runtimePaths(options.home);
    this.attachments = new AttachmentStore(options.home);
    mkdirSync(this.paths.home, { recursive: true, mode: 0o700 });
    mkdirSync(this.paths.worktrees, { recursive: true, mode: 0o700 });
    // The home holds the token and the event log: nobody else on this computer reads it, even if the folder was made earlier
    // with another mode. Done before the database is opened, so its files are never reachable through a loose folder.
    this.tightenHome();
    this.token = loadToken(this.paths.home);
    this.webRoot = options.edge ? undefined : options.webRoot;
    this.store = new EventStore(this.paths.database);
    for (const file of [this.paths.database, `${this.paths.database}-wal`, `${this.paths.database}-shm`]) this.tighten(file, false);
    this.https = options.https === true;
    this.pushAllowHosts = options.push?.allowHosts ?? [];
    this.explicitPublicUrl = options.publicUrl === undefined ? undefined : parsePublicUrl(options.publicUrl);
    this.userHome = options.userHome ?? homedir();
    this.tailscaleOptions = options.tailscale;
    this.configuredHosts = new Set((options.hosts ?? options.edge?.hosts ?? []).map((h) => h.toLowerCase()));
    this.terminals = new TerminalHost({
      onClosed: (info, reason) => void this.store.append([{ type: "terminal.closed", run_id: null, task_id: null, actor: { kind: "system", component: "terminal-host" }, payload: { workspace_id: info.workspace_id, terminal_id: info.id, reason } }]),
    });
    this.lsp = new LspHost({ onEvent: (type, payload) => void this.store.append([{ type, run_id: null, task_id: null, actor: { kind: "system", component: "lsp-host" }, payload } as never]) });
    this.notifier = new PushNotifier({ store: this.store, policy: this.policy, vapid: () => this.vapid(), allowHosts: this.pushAllowHosts });
    this.adapters = options.adapters ?? [new ClaudeCodeAdapter(), new CodexAdapter()];
    if (!this.adapters.length) throw new Error("the daemon needs at least one adapter");
    this.port = options.port ?? DEFAULT_PORT;
    this.edgeOptions = options.edge;
    const runtime = new AgentRuntime({
      adapters: new Map(this.adapters.map((a) => [a.id, a])),
      publish: (event) => void this.store.append([event]),
    });
    this.flows = loadFlows(options.flowsDir, this.flowTexts);
    this.orchestrator = new Orchestrator({
      store: this.store,
      runtime,
      policy: this.policy,
      flows: this.flows,
      adapters: this.adapters.map((a) => a.id),
      defaultAdapter: options.defaultAdapter ?? this.adapters[0]!.id,
      home: this.paths.home,
      ...options.orchestrator,
    });
  }

  /** The VAPID key pair, made on first use and kept in `<home>/vapid.json`. */
  vapid(): Vapid {
    this.vapidKeys ??= loadVapid(this.paths.home);
    return this.vapidKeys;
  }

  /** What clients use: nginx's address when there is one, else the gateway's: `http://127.0.0.1:<port>`. */
  get url(): string {
    if (!this.listening) throw new Error("the daemon is not started");
    return this.listening;
  }

  /**
   * Looks at Tailscale (read-only, best effort) and, when `tailscale serve` already shares this port over HTTPS and no
   * public address was set, uses that address for phone links and lets its tailnet name be a Host. Cached for 5 seconds.
   * Behind nginx the Host list was written at start, so a name found later needs a restart (`restart` is true then).
   */
  async connectInfo(force = false): Promise<{ info: TailscaleInfo; restart: boolean }> {
    const port = Number(new URL(this.listening ?? `http://${HOST}:${this.port}`).port) || this.port;
    if (this.tailscaleOptions?.off || !port) return { info: { state: "missing" }, restart: false };
    if (force || !this.lastConnect || Date.now() - this.lastConnect.at > 5000) {
      this.lastConnect = { at: Date.now(), info: await detectTailscale({ ...(this.tailscaleOptions?.bin ? { bin: this.tailscaleOptions.bin } : {}), port }) };
    }
    const info = this.lastConnect.info;
    let restart = false;
    if (info.state === "ready" && info.name && info.url && !this.explicitPublicUrl) {
      this.detectedPublicUrl = info.url;
      this.detectedHosts.add(info.name);
      restart = !!this.edge && !this.edgeHosts.map((h) => h.toLowerCase()).includes(info.name);
    }
    return { info, restart };
  }

  /** Whether each agent program is installed and answers, for the Welcome screen (never installs anything). */
  async agentHealth(): Promise<{ id: string; ok: boolean; detail: string }[]> {
    return Promise.all(
      this.adapters.map(async (a) => {
        const timeout = new Promise<{ ok: false; detail: string }>((r) => setTimeout(() => r({ ok: false, detail: "no answer" }), 5000).unref());
        const h = await Promise.race([a.healthcheck().catch((e: unknown) => ({ ok: false, detail: e instanceof Error ? e.message : "failed" })), timeout]);
        return { id: a.id, ok: h.ok, detail: redact(h.detail).slice(0, 200) };
      }),
    );
  }

  /** `announce`: say so when a folder that already existed was loose (the database files are always made by SQLite with the umask, so that is no news). */
  private tighten(path: string, announce = true): void {
    try {
      const before = tightenPrivate(path);
      if (before !== undefined && announce) console.warn(`mantad: made ${path} private (it was mode ${before.toString(8)}; it holds your token or event log)`);
    } catch (err) {
      console.warn(`mantad: could not make ${path} private (${err instanceof Error ? err.message : String(err)}); other users of this computer may be able to read it`);
    }
  }

  private tightenHome(): void {
    this.tighten(this.paths.home);
    this.tighten(this.paths.worktrees);
  }

  async start(): Promise<void> {
    this.notifier.start();
    this.app = await buildServer(this, { behindProxy: !!this.edgeOptions });
    await this.app.listen({ host: HOST, port: this.edgeOptions ? 0 : this.port });
    const address = this.app.server.address();
    if (!address || typeof address === "string") throw new Error("the gateway has no TCP address");
    if (!this.edgeOptions) {
      this.listening = `http://${HOST}:${address.port}`;
      await this.connectInfo(true);
      this.resumeRuns();
      return;
    }
    await this.connectInfo(true); // a tailnet name that `tailscale serve` already shares goes into nginx's Host list
    this.edgeHosts = [...new Set([...(this.edgeOptions.hosts ?? []), ...this.detectedHosts])];
    const config: EdgeConfig = { dir: join(this.paths.home, "nginx"), port: this.port, upstreamPort: address.port, token: this.token, ...(this.edgeHosts.length ? { hosts: this.edgeHosts } : {}), ...(this.edgeOptions.webRoot ? { webRoot: this.edgeOptions.webRoot } : {}), ...(this.edgeOptions.bind ? { bind: this.edgeOptions.bind } : {}) };
    this.edge = new Edge(this.edgeOptions.nginx, config);
    try {
      await this.edge.start();
    } catch (err) {
      await this.app.close();
      this.edge = undefined;
      throw err;
    }
    this.listening = this.edge.url;
    this.resumeRuns();
  }

  /** What a stop or a crash left unfinished goes on, from where the event log says it was. */
  private resumeRuns(): void {
    for (const runId of this.orchestrator.recover()) this.driveInBackground(runId);
  }

  /** Drives a run without making the caller wait. A crash of the loop is logged, redacted, never thrown at the caller. */
  driveInBackground(runId: string): void {
    const p = this.orchestrator.drive(runId).catch((err: unknown) => {
      console.error(`mantad: run ${runId}: ${redact(err instanceof Error ? err.message : String(err))}`);
    });
    this.drives.add(p);
    void p.finally(() => this.drives.delete(p));
  }

  async stop(): Promise<void> {
    await this.edge?.stop();
    await this.notifier.stop();
    await this.lsp.stopAll(); // its stop events need the store, still open here
    await this.terminals.closeAll(); // their closing events need the store, still open here
    await this.app?.close(); // also ends event streams
    await this.orchestrator.stop();
    await Promise.all([...this.drives]);
    await Promise.all(this.adapters.map((a) => a.stopAll()));
    this.store.close();
    this.listening = undefined;
  }
}
