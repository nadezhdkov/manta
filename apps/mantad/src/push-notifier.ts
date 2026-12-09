/**
 * Opt-in notifications (ADR 0012): a reaction to events, not a side channel. When a run needs approval, is done or has
 * failed, each paired phone that turned that kind on gets one push. The message is Manta's own wording (the run's
 * codename and its status) and a link back to the app: never agent text, never a file name, never a secret.
 *
 * Every send is a side effect, so it passes the Policy Engine with its actor (the daemon). A push service answering
 * "gone" drops the subscription (an event). What was sent is recorded as `notification.sent`, without the content.
 */
import type { MantaEvent } from "@manta/contracts";
import type { EventStore, PushSubRecord } from "@manta/event-store";
import type { PolicyEngine } from "@manta/policy";
import { redact } from "@manta/contracts";
import { sendPush, type PushResult, type Vapid } from "./webpush.ts";

/** Who the push services may contact about this sender (RFC 8292 `sub`): the project, not the owner. */
export const PUSH_SUBJECT = "https://github.com/nadezhdkov/manta";

export type PushMessage = { title: string; body: string; url: string; tag: string };
type Kind = "approval" | "done" | "failed";

export type NotifierDeps = {
  store: EventStore;
  policy: PolicyEngine;
  vapid: () => Vapid;
  /** Exact `host[:port]` allowed besides the known push services (tests). */
  allowHosts?: readonly string[];
  /** Replaces the sender (tests). */
  send?: (vapid: Vapid, subject: string, target: PushSubRecord, message: PushMessage, opts: { urgent: boolean }) => Promise<PushResult>;
};

export class PushNotifier {
  private readonly deps: NotifierDeps;
  private stopListening: (() => void) | undefined;
  private readonly pending = new Set<Promise<void>>();

  constructor(deps: NotifierDeps) {
    this.deps = deps;
  }

  start(): void {
    this.stopListening = this.deps.store.subscribe((e) => {
      const p = this.react(e).catch((err: unknown) => console.error(`mantad: push: ${redact(err instanceof Error ? err.message : String(err))}`));
      this.pending.add(p);
      void p.finally(() => this.pending.delete(p));
    });
  }

  async stop(): Promise<void> {
    this.stopListening?.();
    await Promise.allSettled([...this.pending]);
  }

  /** The message an event calls for, or undefined (most events call for none). */
  describe(e: MantaEvent): { kind: Kind; message: PushMessage } | undefined {
    if (!e.run_id) return undefined;
    const run = this.deps.store.getRun(e.run_id);
    if (!run || run.flow_name === "chat") return undefined; // a chat turn is the owner talking to an agent: no push for each reply
    const url = `/runs/${encodeURIComponent(run.name)}`;
    if (e.type === "approval.requested") return { kind: "approval", message: { title: `${run.name} needs your approval`, body: "Open Manta to review and decide.", url, tag: `approval-${run.id}` } };
    if (e.type === "run.status_changed") {
      const to = (e.payload as { to: string }).to;
      if (to === "done") return { kind: "done", message: { title: `${run.name} is done`, body: "The run finished.", url, tag: `run-${run.id}` } };
      if (to === "failed") return { kind: "failed", message: { title: `${run.name} failed`, body: "Open Manta to see why.", url, tag: `run-${run.id}` } };
    }
    return undefined;
  }

  private async react(e: MantaEvent): Promise<void> {
    const what = this.describe(e);
    if (!what) return;
    const { store, policy } = this.deps;
    for (const sub of store.listPushSubs()) {
      if (!sub[what.kind]) continue;
      const device = store.getDevice(sub.device_id);
      if (!device || device.revoked_at) continue;
      const decision = policy.decide({ kind: "system", component: "push" }, "notification.send", sub.device_id, { autonomyLevel: 0 });
      if (decision.effect !== "allow") continue;
      let result: PushResult;
      try {
        result = await (this.deps.send ?? ((v, s, t, m, o) => sendPush(v, s, t, m, { urgent: o.urgent })))(this.deps.vapid(), PUSH_SUBJECT, sub, what.message, { urgent: what.kind === "approval" });
      } catch {
        result = { ok: false, status: 0, gone: false };
      }
      const actor = { kind: "system", component: "push" } as const;
      store.append([{ type: "notification.sent", run_id: e.run_id, task_id: null, actor, payload: { device_id: sub.device_id, kind: what.kind, ok: result.ok, ...(result.status ? { status: result.status } : {}) } }]);
      if (result.gone) store.append([{ type: "device.push_unsubscribed", run_id: null, task_id: null, actor, payload: { device_id: sub.device_id, reason: "gone" } }]);
    }
  }
}
