<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { FlowDef, RunDetail, Workspace } from "../api/types.ts";
import ChatPanel from "../components/ChatPanel.vue";
import NavIcon from "../components/NavIcon.vue";
import Resizer from "../components/Resizer.vue";
import { LIMITS, layout, resetSize, setSize, toggleAgents } from "../layout.ts";
import DiffReview from "../components/DiffReview.vue";
import FlowStrip from "../components/FlowStrip.vue";
import OpenEditorButton from "../components/OpenEditorButton.vue";
import RunSummary from "../components/RunSummary.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TerminalPanel from "../components/TerminalPanel.vue";
import { ago, isTerminalRun, money, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent, refreshMe, session } from "../state.ts";
import { editorTheme, theme } from "../themes.ts";

const props = defineProps<{ workspaceId: string }>();
const workspace = ref<Workspace>();
const detail = ref<RunDetail>();
const problem = ref("");
const flow = ref<FlowDef>();
const flows = new Map<string, FlowDef>();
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
  phonePanel.value = "agents";
  void load();
}
/** Review shows the workspace's changes in place of the editor (the editor keeps running behind it). */
const showReview = ref(false);
const canTerminal = computed(() => session.terminal);
/** On a phone the Project page shows one screen at a time, switched from a bar above the main one; without the terminal grant there is no Terminal screen. */
const phonePanel = ref<"agents" | "review" | "terminal">("agents");
const reviewOn = computed(() => (phone.value ? phonePanel.value === "review" : showReview.value));
watch(canTerminal, (ok) => !ok && phonePanel.value === "terminal" && (phonePanel.value = "agents"));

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
    await loadFlow(detail.value?.run.flow_name ?? null);
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load the project";
  }
}

/** The latest run's Flow, for the strip under the work area: fetched once per name; the page works without it. */
async function loadFlow(name: string | null): Promise<void> {
  if (!name) return void (flow.value = undefined);
  try {
    if (!flows.has(name)) flows.set(name, await Api.flow(name));
    flow.value = flows.get(name);
  } catch {
    flow.value = undefined;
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
const phone = computed(() => !showEditor.value);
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
  <div v-else class="project" :class="[{ 'no-agents': !layout.agents }, phone ? `phone-${phonePanel}` : '']">
    <div class="work-card">
    <div v-if="!phone" class="work-tabs" role="tablist" aria-label="Work area">
      <button type="button" role="tab" class="work-tab" :class="{ on: !showReview }" :aria-selected="!showReview" @click="showReview = false">Editor</button>
      <button type="button" role="tab" class="work-tab" :class="{ on: showReview }" :aria-selected="showReview" @click="showReview = true">Review changes</button>
      <span class="work-title muted small" :title="workspace?.path">{{ workspace?.branch ?? workspace?.name ?? "" }}</span>
      <span class="work-tabs-end">
        <button v-if="canTerminal && showEditor" type="button" class="link" :aria-pressed="showTerminal" @click="showTerminal = !showTerminal">{{ showTerminal ? "Hide terminal" : "Terminal" }}</button>
        <OpenEditorButton v-if="workspace" :workspace-id="workspace.id" />
        <button type="button" class="icon-btn panel-toggle" :aria-pressed="layout.agents" :aria-label="layout.agents ? 'Hide the agents panel' : 'Show the agents panel'" title="Agents panel" @click="toggleAgents"><NavIcon name="panel-right" /></button>
      </span>
    </div>

    <section v-if="reviewOn" class="work-main" aria-label="Review"><DiffReview :workspace-id="props.workspaceId" :busy="active" @sent="onSent" /></section>
    <section v-else-if="showEditor" class="work-main editor-pane" aria-label="Code editor">
      <p v-if="editorProblem" class="error pad" role="alert">
        {{ editorProblem }} <button type="button" class="link" @click="startEditor">Try again</button>
      </p>
      <p v-else-if="!editorUrl" class="muted pad" role="status">Starting VS Code… (a few seconds the first time)</p>
      <iframe v-else :src="editorUrl" title="VS Code" class="editor-frame" allow="clipboard-read; clipboard-write"></iframe>
      <TerminalPanel v-if="showTerminal && canTerminal" :workspace-id="props.workspaceId" />
    </section>
    <section v-else-if="phone && phonePanel === 'terminal' && canTerminal" class="work-main phone-terminal" aria-label="Terminal"><TerminalPanel :workspace-id="props.workspaceId" phone /></section>
    <section v-else class="work-main" aria-label="Editor"><p class="muted pad">The code editor is for a computer; on a phone use Review changes, the terminal if this phone is allowed one, and the chat.</p></section>
    </div>

    <Resizer v-if="layout.agents" class="resize-agents" axis="x" :grow="-1" :value="layout.agentsW" :min="LIMITS.agentsW[0]" :max="LIMITS.agentsW[1]" label="Resize the agents panel" @size="setSize('agentsW', $event)" @reset="resetSize('agentsW')" />
    <aside class="agent-pane" :class="{ collapsed: !layout.agents }" aria-label="Agents and run">
      <section class="panel" aria-label="Agents">
        <h2>Agents</h2>
        <p v-if="!run" class="muted small">No run in this workspace yet.</p>
        <div v-else class="agent-row">
          <RouterLink :to="{ name: 'run', params: { runRef: run.name } }" class="agent-name">{{ run.name }}</RouterLink>
          <StatusBadge :info="runStatusInfo(run.status)" />
          <button v-if="active" class="danger small-btn" type="button" :disabled="busy" @click="cancel">Stop</button>
        </div>
        <p v-if="run" class="muted small">{{ run.adapter }} · updated {{ ago(run.updated_at) }}</p>
        <p v-if="actionError" class="error small" role="alert">{{ actionError }}</p>
        <section v-for="a in pendingApprovals" :key="a.id" class="card attention" aria-label="Approval needed">
          <h3><span aria-hidden="true">◆ </span>Needs your approval</h3>
          <p>{{ a.summary }}</p>
          <div class="actions">
            <button class="primary" type="button" :disabled="busy" @click="decide(a.id, 'approved')">Approve</button>
            <button type="button" :disabled="busy" @click="decide(a.id, 'rejected')">Reject</button>
          </div>
        </section>
      </section>
      <RunSummary v-if="run && detail" :run="run" :tasks="detail.tasks" />
      <ChatPanel :workspace-id="props.workspaceId" />
    </aside>

    <FlowStrip v-if="flow && run && detail" class="flow-area" :flow="flow" :run="run" :tasks="detail.tasks" />

    <nav v-if="phone" class="phone-switch" aria-label="Project screens">
      <button type="button" :class="{ on: phonePanel === 'agents' }" :aria-pressed="phonePanel === 'agents'" @click="phonePanel = 'agents'">Agents</button>
      <button type="button" :class="{ on: phonePanel === 'review' }" :aria-pressed="phonePanel === 'review'" @click="phonePanel = 'review'">Review</button>
      <button v-if="canTerminal" type="button" :class="{ on: phonePanel === 'terminal' }" :aria-pressed="phonePanel === 'terminal'" @click="phonePanel = 'terminal'">Terminal</button>
    </nav>
  </div>
</template>
