<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { FlowDef, MantaEvent, RunDetail } from "../api/types.ts";
import RunGraph from "../components/RunGraph.vue";
import RunSteps from "../components/RunSteps.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, describeEvent, isTerminalRun, money, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const props = defineProps<{ runRef: string }>();
const detail = ref<RunDetail>();
const events = ref<MantaEvent[]>([]);
const problem = ref("");
const actionError = ref("");
const busy = ref(false);

const flow = ref<FlowDef>();
const flows = new Map<string, FlowDef>();
const run = computed(() => detail.value?.run);

/** The run's Flow, for the graph: fetched once per name. The page works without it (the steps list is enough). */
async function loadFlow(name: string | null): Promise<void> {
  if (!name) return void (flow.value = undefined);
  try {
    if (!flows.has(name)) flows.set(name, await Api.flow(name));
    flow.value = flows.get(name);
  } catch {
    flow.value = undefined;
  }
}
const nodes = computed(() => new Map((detail.value?.tasks ?? []).map((t) => [t.id, t.node_id])));
const pendingApprovals = computed(() => (detail.value?.approvals ?? []).filter((a) => a.status === "pending"));
const active = computed(() => !!run.value && !isTerminalRun(run.value.status));
const log = computed(() => [...events.value].reverse().slice(0, 200));

async function load(): Promise<void> {
  try {
    const d = await Api.run(props.runRef);
    detail.value = d;
    if (flow.value?.metadata.name !== d.run.flow_name) await loadFlow(d.run.flow_name);
    const after = events.value.at(-1)?.seq ?? 0;
    const fresh = await Api.runEvents(d.run.id, after);
    if (fresh.length) events.value = [...events.value, ...fresh.filter((e) => e.seq > after)];
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load the run";
  }
}

async function act(fn: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  actionError.value = "";
  try {
    await fn();
    await load();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : "that did not work";
  } finally {
    busy.value = false;
  }
}

const decide = (id: string, decision: "approved" | "rejected") => act(() => Api.decide(id, decision));
const takeOver = () => {
  if (window.confirm("Take over? The agent stops at once and keeps its place; the workspace is yours until you hand it back.")) return act(() => Api.pause(props.runRef));
};
const handBack = () => act(() => Api.resume(props.runRef));
const cancel = () => {
  if (window.confirm("Stop this run? The agent is stopped at once.")) return act(() => Api.cancel(props.runRef));
};

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!detail.value || e.run_id !== detail.value.run.id) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 150);
});
watch(() => props.runRef, () => ((events.value = []), (detail.value = undefined), void load()));
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>
  <template v-if="run && detail">
    <section class="card">
      <div class="head">
        <h1>{{ run.name }}</h1>
        <StatusBadge :info="runStatusInfo(run.status)" />
      </div>
      <p class="prompt">{{ run.prompt }}</p>
      <p class="muted small">
        {{ run.flow_name ?? "task" }} flow · {{ run.adapter }} · autonomy {{ run.autonomy_level ?? "?" }} · {{ money(run.cost_total) }} of {{ money(run.budget) }} · updated {{ ago(run.updated_at) }}
      </p>
      <p v-if="detail.workspace" class="muted small">Workspace <code>{{ detail.workspace.branch ?? detail.workspace.name }}</code> at <code>{{ detail.workspace.path }}</code></p>
      <RouterLink v-if="detail.workspace" :to="{ name: 'project', params: { workspaceId: detail.workspace.id } }" class="button primary">Open project</RouterLink>
      <button v-if="active && run.status !== 'paused'" type="button" :disabled="busy" @click="takeOver">Take over</button>
      <button v-if="run.status === 'paused'" class="primary" type="button" :disabled="busy" @click="handBack">Hand back to the agent</button>
      <p v-if="run.status === 'paused'" class="muted small">You have this workspace: edit it in the editor or a terminal, then hand it back and the agent carries on from what it finds.</p>
      <button v-if="active" class="danger" type="button" :disabled="busy" @click="cancel">Stop run</button>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
    </section>

    <section v-if="flow" class="card" aria-label="Flow">
      <h2>Flow</h2>
      <RunGraph :flow="flow" :run="run" :tasks="detail.tasks" />
    </section>

    <section v-for="a in pendingApprovals" :key="a.id" class="card attention" aria-label="Approval needed">
      <h2><span aria-hidden="true">◆ </span>Needs your approval</h2>
      <p>{{ a.summary }}</p>
      <p class="muted small">{{ a.reason }}</p>
      <div class="actions">
        <button class="primary" type="button" :disabled="busy" @click="decide(a.id, 'approved')">Approve</button>
        <button type="button" :disabled="busy" @click="decide(a.id, 'rejected')">Reject</button>
      </div>
    </section>

    <section class="card">
      <h2>Steps</h2>
      <RunSteps :tasks="detail.tasks" />
    </section>

    <section class="card">
      <h2>Activity</h2>
      <ul class="log" aria-live="polite">
        <li v-for="e in log" :key="e.seq"><time class="muted small">{{ ago(e.ts) }}</time> {{ describeEvent(e, nodes) }}</li>
      </ul>
    </section>
  </template>
</template>
