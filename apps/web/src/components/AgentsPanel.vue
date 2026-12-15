<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { FileDiff, FlowDef, MantaEvent, Run, RunDetail } from "../api/types.ts";
import { ago, blockingFailures, changedFiles, clip, describeEvent, runStatusInfo, taskBadge } from "../lib/format.ts";
import { flowSteps, stepState } from "../lib/flowsteps.ts";
import ChatPanel from "./ChatPanel.vue";
import RunSummary from "./RunSummary.vue";
import StatusBadge from "./StatusBadge.vue";

/**
 * The right panel of the Project page (ADR 0009): one tab per agent (run) of the workspace, then for the chosen agent its
 * plan (the Flow's steps and their state), the step picked in the Flow strip, what it changed, what it is doing, and the
 * conversation. Everything comes from data the daemon already serves: the run, its tasks, its events and the workspace diff.
 */
const props = defineProps<{ part?: "all" | "chat" | "runs"; workspaceId: string; runs: Run[]; detail: RunDetail | undefined; flow: FlowDef | undefined; node: string | null; busy: boolean; actionError: string }>();
const emit = defineEmits<{ "select-run": [id: string]; "select-node": [id: string | null]; cancel: []; decide: [id: string, decision: "approved" | "rejected"]; review: [] }>();

const run = computed(() => props.detail?.run);
const tasks = computed(() => props.detail?.tasks ?? []);
const active = computed(() => !!run.value && !["done", "failed", "cancelled"].includes(run.value.status));
const pendingApprovals = computed(() => (props.detail?.approvals ?? []).filter((a) => a.status === "pending"));
const steps = computed(() => (props.flow ? flowSteps(props.flow, tasks.value) : []));
const picked = computed(() => steps.value.find((s) => s.id === props.node));
const pickedTask = computed(() => picked.value?.task);
const STATE_MARK = { done: "✓", running: "●", pending: "○", problem: "!" } as const;

/** What the agent did, newest last: progress lines, step changes, denials and approvals. */
const FEED = new Set(["task.progress", "task.status_changed", "task.completed", "policy.denied", "approval.requested", "approval.decided", "team.member_finished"]);
const events = ref<MantaEvent[]>([]);
const diffFiles = ref<FileDiff[] | null>(null);
const feed = computed(() => {
  const names = new Map(tasks.value.map((t) => [t.id, t.node_id]));
  return events.value.filter((e) => FEED.has(e.type)).slice(-12).map((e) => ({ id: e.id, ts: e.ts, text: describeEvent(e, names), tone: e.type === "policy.denied" ? "danger" : e.type.startsWith("approval") ? "attention" : "muted" }));
});

async function refresh(): Promise<void> {
  const r = run.value;
  if (!r) {
    events.value = [];
    return;
  }
  try {
    events.value = await Api.runEvents(r.id);
  } catch {
    events.value = [];
  }
  try {
    diffFiles.value = (await Api.diff(props.workspaceId)).files;
  } catch {
    diffFiles.value = null; // the card then falls back to the file names the tasks reported
  }
}
watch(() => [run.value?.id, run.value?.updated_at, tasks.value.length], () => void refresh(), { immediate: true });

const added = computed(() => (diffFiles.value ?? []).reduce((n, f) => n + f.additions, 0));
const removed = computed(() => (diffFiles.value ?? []).reduce((n, f) => n + f.deletions, 0));
const reported = computed(() => [...new Set(tasks.value.flatMap(changedFiles))]);
const fileCount = computed(() => (diffFiles.value ? diffFiles.value.length : reported.value.length));
const fileRows = computed(() => (diffFiles.value ?? reported.value.map((path) => ({ path, additions: null, deletions: null, status: "modified" as const }))).slice(0, 8));
const tab = (r: Run) => runStatusInfo(r.status);
</script>

<template>
  <aside class="agent-pane" aria-label="Agents and run">
    <template v-if="part !== 'chat'">
    <div class="agent-tabs" role="tablist" aria-label="Agents">
      <button v-for="r in runs" :key="r.id" type="button" role="tab" class="agent-tab" :class="{ on: r.id === run?.id }" :aria-selected="r.id === run?.id" :title="`${r.name}: ${tab(r).label}`" @click="emit('select-run', r.id)">
        <span class="dot" :class="`st-${r.status}`" aria-hidden="true"></span>{{ r.name }}
      </button>
      <span v-if="!runs.length" class="muted small agent-none">No agents yet</span>
    </div>

    <section class="panel" aria-label="Agent">
      <p v-if="!run" class="muted small">No run in this workspace yet.</p>
      <template v-else>
        <div class="agent-row">
          <RouterLink :to="{ name: 'run', params: { runRef: run.name } }" class="agent-name">{{ run.name }}</RouterLink>
          <StatusBadge :info="runStatusInfo(run.status)" />
          <button v-if="active" class="danger small-btn" type="button" :disabled="busy" @click="emit('cancel')">Stop</button>
        </div>
        <p class="muted small">{{ run.adapter }} · updated {{ ago(run.updated_at) }}</p>
        <p class="agent-prompt small">{{ clip(run.prompt, 160) }}</p>
      </template>
      <p v-if="actionError" class="error small" role="alert">{{ actionError }}</p>
      <section v-for="a in pendingApprovals" :key="a.id" class="card attention" aria-label="Approval needed">
        <h3><span aria-hidden="true">◆ </span>Needs your approval</h3>
        <p>{{ a.summary }}</p>
        <div class="actions">
          <button class="primary" type="button" :disabled="busy" @click="emit('decide', a.id, 'approved')">Approve</button>
          <button type="button" :disabled="busy" @click="emit('decide', a.id, 'rejected')">Reject</button>
        </div>
      </section>
    </section>

    <section v-if="steps.length" class="panel" aria-label="Plan">
      <h2>Plan</h2>
      <ul class="plan">
        <li v-for="s in steps" :key="s.id">
          <button type="button" class="plan-step" :class="[`is-${stepState(s)}`, { picked: node === s.id }]" :aria-pressed="node === s.id" @click="emit('select-node', node === s.id ? null : s.id)">
            <span class="plan-mark" aria-hidden="true">{{ STATE_MARK[stepState(s)] }}</span>
            <span class="plan-title">{{ s.title }}<span v-if="s.times > 1" class="muted small"> ×{{ s.times }}</span></span>
            <span class="muted small plan-state">{{ s.info?.label ?? "Pending" }}</span>
          </button>
        </li>
      </ul>
    </section>

    <section v-if="picked" class="panel step-detail" :aria-label="`Step ${picked.title}`">
      <h2>{{ picked.title }} <button type="button" class="link small-btn" @click="emit('select-node', null)">Close</button></h2>
      <p v-if="!pickedTask" class="muted small">This step has not started.</p>
      <template v-else>
        <p><StatusBadge :info="taskBadge(pickedTask)" /> <span class="muted small">attempt {{ pickedTask.attempt }} of {{ pickedTask.max_attempts }} · round {{ pickedTask.iteration }} · {{ pickedTask.profile }}</span></p>
        <p v-if="pickedTask.summary" class="small">{{ pickedTask.summary }}</p>
        <p v-if="pickedTask.error" class="error small">{{ pickedTask.error }}</p>
        <div v-if="blockingFailures(pickedTask).length">
          <h3>Failed checks</h3>
          <ul class="small checks"><li v-for="f in blockingFailures(pickedTask)" :key="f">{{ f }}</li></ul>
        </div>
        <div v-if="changedFiles(pickedTask).length">
          <h3>Files</h3>
          <ul class="small checks"><li v-for="f in changedFiles(pickedTask)" :key="f"><code>{{ f }}</code></li></ul>
        </div>
      </template>
    </section>

    <section v-if="run && fileCount" class="panel edited" aria-label="Changes">
      <h2>Edited {{ fileCount }} {{ fileCount === 1 ? "file" : "files" }} <span v-if="diffFiles" class="delta"><span class="plus">+{{ added }}</span> <span class="minus">−{{ removed }}</span></span></h2>
      <ul class="edited-list">
        <li v-for="f in fileRows" :key="f.path"><code class="edited-path">{{ f.path }}</code><span v-if="f.additions !== null" class="delta small"><span class="plus">+{{ f.additions }}</span> <span class="minus">−{{ f.deletions }}</span></span></li>
      </ul>
      <button type="button" class="link small-btn" @click="emit('review')">View diff</button>
    </section>

    <section v-if="feed.length" class="panel" aria-label="Activity">
      <h2>Activity</h2>
      <ol class="feed">
        <li v-for="f in feed" :key="f.id" :class="`tone-${f.tone}`"><span class="feed-text small">{{ f.text }}</span><span class="muted small feed-ts">{{ ago(f.ts) }}</span></li>
      </ol>
    </section>

    <RunSummary v-if="run && detail" :run="run" :tasks="detail.tasks" />
    </template>
    <ChatPanel v-if="part !== 'runs'" :workspace-id="workspaceId" />
  </aside>
</template>
