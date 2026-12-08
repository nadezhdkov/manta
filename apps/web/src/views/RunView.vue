<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { MantaEvent, RunDetail } from "../api/types.ts";
import OpenEditorButton from "../components/OpenEditorButton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, blockingFailures, changedFiles, describeEvent, isTerminalRun, money, rounds, runStatusInfo, taskBadge } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const props = defineProps<{ runRef: string }>();
const detail = ref<RunDetail>();
const events = ref<MantaEvent[]>([]);
const problem = ref("");
const actionError = ref("");
const busy = ref(false);

const run = computed(() => detail.value?.run);
const nodes = computed(() => new Map((detail.value?.tasks ?? []).map((t) => [t.id, t.node_id])));
const pendingApprovals = computed(() => (detail.value?.approvals ?? []).filter((a) => a.status === "pending"));
const active = computed(() => !!run.value && !isTerminalRun(run.value.status));
const log = computed(() => [...events.value].reverse().slice(0, 200));

async function load(): Promise<void> {
  try {
    const d = await Api.run(props.runRef);
    detail.value = d;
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
      <OpenEditorButton v-if="detail.workspace" :workspace-id="detail.workspace.id" />
      <button v-if="active" class="danger" type="button" :disabled="busy" @click="cancel">Stop run</button>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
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
      <p v-if="!detail.tasks.length" class="muted">Nothing has started yet.</p>
      <ol class="rounds">
        <li v-for="r in rounds(detail.tasks)" :key="r.iteration">
          <h3 v-if="rounds(detail.tasks).length > 1">Round {{ r.iteration }}</h3>
          <ol class="steps">
            <li v-for="t in r.tasks" :key="t.id" class="step" :class="`tone-${taskBadge(t).tone}`">
              <div class="step-head">
                <strong>{{ t.node_id }}</strong>
                <span class="muted small">{{ t.uses ?? t.profile }}</span>
                <StatusBadge :info="taskBadge(t)" />
                <span v-if="t.attempt > 1" class="muted small">attempt {{ t.attempt }}</span>
              </div>
              <p v-if="t.status === 'running' && t.last_activity" class="muted small">{{ t.last_activity }}</p>
              <p v-if="t.summary" class="summary">{{ t.summary }}</p>
              <p v-if="t.error" class="error small">{{ t.error }}</p>
              <ul v-if="blockingFailures(t).length" class="failures" aria-label="Blocking failures">
                <li v-for="f in blockingFailures(t)" :key="f">{{ f }}</li>
              </ul>
              <details v-if="changedFiles(t).length">
                <summary>{{ changedFiles(t).length }} changed file{{ changedFiles(t).length === 1 ? "" : "s" }}</summary>
                <ul class="files"><li v-for="f in changedFiles(t)" :key="f"><code>{{ f }}</code></li></ul>
              </details>
            </li>
          </ol>
        </li>
      </ol>
    </section>

    <section class="card">
      <h2>Activity</h2>
      <ul class="log" aria-live="polite">
        <li v-for="e in log" :key="e.seq"><time class="muted small">{{ ago(e.ts) }}</time> {{ describeEvent(e, nodes) }}</li>
      </ul>
    </section>
  </template>
</template>
