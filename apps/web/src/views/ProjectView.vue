<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { RunDetail, Workspace } from "../api/types.ts";
import ChatPanel from "../components/ChatPanel.vue";
import DiffReview from "../components/DiffReview.vue";
import OpenEditorButton from "../components/OpenEditorButton.vue";
import RunSteps from "../components/RunSteps.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TerminalPanel from "../components/TerminalPanel.vue";
import { ago, isTerminalRun, money, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent, refreshMe, session } from "../state.ts";
import { editorTheme, theme } from "../themes.ts";

const props = defineProps<{ workspaceId: string }>();
const workspace = ref<Workspace>();
const detail = ref<RunDetail>();
const problem = ref("");
const busy = ref(false);
const actionError = ref("");
/** The editor's address once the daemon has started it; empty while starting. */
const editorUrl = ref("");
const editorProblem = ref("");
/** The terminal dock: for the owner at a keyboard (the daemon refuses phones and agents, so they do not see the button). */
const showTerminal = ref(false);
/** Notes sent: a new run started in this workspace; show the agents panel's latest run and go back to the editor. */
function onSent(): void {
  showReview.value = false;
  void load();
}
/** Review shows the workspace's changes in place of the editor (the editor keeps running behind it). */
const showReview = ref(false);
const canTerminal = computed(() => session.terminal);

const run = computed(() => detail.value?.run);
const active = computed(() => !!run.value && !isTerminalRun(run.value.status));
const pendingApprovals = computed(() => (detail.value?.approvals ?? []).filter((a) => a.status === "pending"));

/** The workspace, and the latest run in it: the one the panel follows. */
async function load(): Promise<void> {
  try {
    const [all, runs] = await Promise.all([Api.workspaces(), Api.runs()]);
    workspace.value = all.find((w) => w.id === props.workspaceId && !w.deleted_at);
    if (!workspace.value) {
      problem.value = "That workspace does not exist (anymore).";
      return;
    }
    const latest = runs.filter((r) => r.workspace_id === props.workspaceId && r.flow_name !== "chat").sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    detail.value = latest ? await Api.run(latest.id) : undefined;
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load the project";
  }
}

/** Starts the workspace's VS Code (a few seconds the first time) and points the frame at it. */
async function startEditor(): Promise<void> {
  editorUrl.value = "";
  editorProblem.value = "";
  try {
    editorUrl.value = (await Api.openCode(props.workspaceId, editorTheme())).url;
  } catch (e) {
    editorProblem.value = e instanceof Error ? e.message : "could not open the editor";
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
  if (run.value && window.confirm("Stop this run? The agent is stopped at once.")) return act(() => Api.cancel(run.value!.id));
};

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("run.") && !e.type.startsWith("task.") && !e.type.startsWith("approval.") && !e.type.startsWith("workspace.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 200);
});
// The editor is for a keyboard and a wide screen (ADR 0003): a phone gets the panel only.
const wide = typeof matchMedia === "function" ? matchMedia("(min-width: 768px)") : undefined;
const showEditor = ref(wide?.matches ?? true);
const onResize = () => (showEditor.value = wide?.matches ?? true);
// A new theme in Settings repaints the open editor: the daemon rewrites its settings, VS Code picks them up.
watch(() => theme.active, () => editorUrl.value && void Api.openCode(props.workspaceId, editorTheme()).catch(() => {}));
watch(showEditor, (on) => on && !editorUrl.value && !editorProblem.value && void startEditor());
watch(() => props.workspaceId, () => ((detail.value = undefined), (editorUrl.value = ""), void load(), showEditor.value && void startEditor()));
onMounted(() => {
  void load();
  void refreshMe(); // a phone the owner just allowed to use terminals
  wide?.addEventListener("change", onResize);
  if (showEditor.value) void startEditor();
});
onUnmounted(() => (stop(), clearTimeout(timer), wide?.removeEventListener("change", onResize)));
</script>

<template>
  <p v-if="problem" class="error pad" role="alert">{{ problem }} <RouterLink to="/workspaces">Back to workspaces</RouterLink></p>
  <div v-else class="project">
    <header class="project-bar">
      <strong>{{ workspace?.branch ?? workspace?.name ?? "Project" }}</strong>
      <code v-if="workspace" class="muted small">{{ workspace.path }}</code>
      <span class="project-bar-end"><button type="button" class="link" :aria-pressed="showReview" @click="showReview = !showReview">{{ showReview ? "Back to editor" : "Review changes" }}</button> <button v-if="canTerminal && showEditor" type="button" class="link" :aria-pressed="showTerminal" @click="showTerminal = !showTerminal">{{ showTerminal ? "Hide terminal" : "Terminal" }}</button> <OpenEditorButton v-if="workspace" :workspace-id="workspace.id" /></span>
    </header>

    <section v-if="showReview" class="editor-pane" aria-label="Review"><DiffReview :workspace-id="props.workspaceId" :busy="active" @sent="onSent" /></section>
    <section v-else-if="showEditor" class="editor-pane" aria-label="Code editor">
      <p v-if="editorProblem" class="error pad" role="alert">
        {{ editorProblem }} <button type="button" class="link" @click="startEditor">Try again</button>
      </p>
      <p v-else-if="!editorUrl" class="muted pad" role="status">Starting VS Code… (a few seconds the first time)</p>
      <iframe v-else :src="editorUrl" title="VS Code" class="editor-frame" allow="clipboard-read; clipboard-write"></iframe>
      <TerminalPanel v-if="showTerminal && canTerminal" :workspace-id="props.workspaceId" />
    </section>

    <aside class="agent-pane" aria-label="Agents and run">
      <h2>Agents</h2>
      <ChatPanel :workspace-id="props.workspaceId" />
      <p v-if="!run" class="muted">No run in this workspace yet.</p>
      <template v-else>
        <div class="head">
          <RouterLink :to="{ name: 'run', params: { runRef: run.name } }"><strong>{{ run.name }}</strong></RouterLink>
          <StatusBadge :info="runStatusInfo(run.status)" />
        </div>
        <p class="prompt small">{{ run.prompt }}</p>
        <p class="muted small">{{ run.adapter }} · {{ money(run.cost_total) }} of {{ money(run.budget) }} · updated {{ ago(run.updated_at) }}</p>
        <button v-if="active" class="danger" type="button" :disabled="busy" @click="cancel">Stop run</button>
        <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
        <section v-for="a in pendingApprovals" :key="a.id" class="card attention" aria-label="Approval needed">
          <h3><span aria-hidden="true">◆ </span>Needs your approval</h3>
          <p>{{ a.summary }}</p>
          <div class="actions">
            <button class="primary" type="button" :disabled="busy" @click="decide(a.id, 'approved')">Approve</button>
            <button type="button" :disabled="busy" @click="decide(a.id, 'rejected')">Reject</button>
          </div>
        </section>
        <h2>Current run</h2>
        <RunSteps v-if="detail" :tasks="detail.tasks" />
      </template>
    </aside>
  </div>
</template>
