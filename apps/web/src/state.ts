import { reactive, ref } from "vue";
import { Api, ApiError, tokenStore } from "./api/client.ts";
import { followEvents } from "./api/events.ts";
import type { Approval, MantaEvent } from "./api/types.ts";

export const session = reactive({ signedIn: tokenStore.get() !== null });
export const live = reactive({ state: "idle" as "idle" | "connected" | "reconnecting" | "unauthorized" });
/** Approvals waiting for a human, for the badge in the header. */
export const pending = ref<Approval[]>([]);

type Listener = (e: MantaEvent) => void;
const listeners = new Set<Listener>();
/** Calls `fn` for every live event; returns the way to stop. */
export function onLiveEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let controller: AbortController | undefined;

export async function refreshPending(): Promise<void> {
  try {
    pending.value = await Api.approvals("pending");
  } catch {
    // The header badge is a hint; a failure shows up where the user is working.
  }
}

/** Opens the event stream (once); every event reaches the listeners, and approvals refresh the badge. */
export function startLive(): void {
  if (controller) return;
  controller = new AbortController();
  void refreshPending();
  void followEvents({
    token: tokenStore.get,
    signal: controller.signal,
    onState: (s) => (live.state = s),
    onEvent: (e) => {
      if (e.type.startsWith("approval.")) void refreshPending();
      for (const fn of listeners) fn(e);
    },
  });
}

export function stopLive(): void {
  controller?.abort();
  controller = undefined;
  live.state = "idle";
  pending.value = [];
}

/** Checks the token against the daemon, and keeps it for this tab if it is good. Throws an ApiError otherwise. */
export async function signIn(token: string): Promise<void> {
  const clean = token.trim();
  if (!clean) throw new ApiError(0, "invalid", "paste the token from <home>/token");
  await Api.check(clean);
  tokenStore.set(clean);
  session.signedIn = true;
  startLive();
}

export function signOut(): void {
  stopLive();
  tokenStore.clear();
  session.signedIn = false;
}
