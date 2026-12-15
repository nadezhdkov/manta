<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { FlowDef, Run, RunDetail, Workspace } from "../api/types.ts";
import AgentsPanel from "../components/AgentsPanel.vue";
import FilesPanel from "../components/FilesPanel.vue";
import NavIcon from "../components/NavIcon.vue";
import Resizer from "../components/Resizer.vue";
import { LIMITS, layout, resetSize, setSize, toggleAgents } from "../layout.ts";
import DiffReview from "../components/DiffReview.vue";
import FlowStrip from "../components/FlowStrip.vue";
import TerminalPanel from "../components/TerminalPanel.vue";
import { isTerminalRun } from "../lib/format.ts";
import { onLiveEvent, refreshMe, session } from "../state.ts";
// CodeMirror is large: its code is fetched when the Manta editor is first shown.
const EditorPane = defineAsyncComponent(() => import("../components/EditorPane.vue"));

const props = defineProps<{ workspaceId: string }>();
const workspace = ref<Workspace>();
const detail = ref<RunDetail>();
const problem = ref("");
const flow = ref<FlowDef>();
/** The agents of this workspace (its runs, not the chat turns), the one the panel shows (the latest unless one was picked), and the Flow step picked in the strip or the plan. */
const agents = ref<Run[]>([]);
const picked = ref<string | null>(null);
const node = ref<string | null>(null);
function pick(id: string): void {
  picked.value = id;
  node.value = null;
  void load();
}
const flows = new Map<string, FlowDef>();
const busy = ref(false);
const actionError = ref("");
const showTerminal = ref(false);

/** Notes sent: a new run started in this workspace; show the agents panel's latest run and go back to the editor. */
function onSent(): void {
  showReview.value = false;
  phonePanel.value = "agents";
  void load();
}
/** Review shows the workspace's changes in place of the editor (the editor keeps running behind it). */
const showReview = ref(false);
/** The file the Review screen shows first, when it was opened from the editor's "View diff". */
const reviewFile = ref("");
function openReview(path: string): void {
  reviewFile.value = path;
  showReview.value = true;
}
const canTerminal = computed(() => session.terminal);
/** On a phone the Project page shows one screen at a time, switched from a bar above the main one; without the terminal grant there is no Terminal screen. */
const phonePanel = ref<"chat" | "agents" | "review" | "files" | "terminal">("chat");
const reviewOn = computed(() => (phone.value ? phonePanel.value === "review" : showReview.value));
watch(canTerminal, (ok) => !ok && phonePanel.value === "terminal" && (phonePanel.value = "agents"));

const run = computed(() => detail.value?.run);
const active = computed(() => !!run.value && !isTerminalRun(run.value.status));

/** The workspace, and the latest run in it: the one the panel follows. */
async function load(): Promise<void> {
  try {
    const [all, runs] = await Promise.all([Api.workspaces(), Api.runs()]);
    workspace.value = all.find((w) => w.id === props.workspaceId && !w.deleted_at);
    if (!workspace.value) {
      problem.value = "That workspace does not exist (anymore).";
      return;
    }
    agents.value = runs.filter((r) => r.workspace_id === props.workspaceId && r.flow_name !== "chat").sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const shown = agents.value.find((r) => r.id === picked.value) ?? agents.value[0];
    detail.value = shown ? await Api.run(shown.id) : undefined;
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
watch(() => props.workspaceId, () => ((detail.value = undefined), (picked.value = null), (node.value = null), void load()));
onMounted(() => {
  void load();
  void refreshMe(); // a phone the owner just allowed to use terminals
  wide?.addEventListener("change", onResize);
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
        <button type="button" class="icon-btn panel-toggle" :aria-pressed="layout.agents" :aria-label="layout.agents ? 'Hide the agents panel' : 'Show the agents panel'" title="Agents panel" @click="toggleAgents"><NavIcon name="panel-right" /></button>
      </span>
    </div>

    <section v-if="reviewOn" class="work-main" aria-label="Review"><DiffReview :workspace-id="props.workspaceId" :file="reviewFile" :busy="active" @sent="onSent" /></section>
    <section v-if="showEditor" v-show="!reviewOn" class="work-main editor-pane" aria-label="Code editor">
      <EditorPane :workspace-id="props.workspaceId" @review="openReview" />
      <TerminalPanel v-if="showTerminal && canTerminal" :workspace-id="props.workspaceId" />
    </section>
    <section v-else-if="!reviewOn && phone && phonePanel === 'files'" class="work-main phone-files" aria-label="Files"><FilesPanel :workspace-id="props.workspaceId" /></section>
    <section v-else-if="!reviewOn && phone && phonePanel === 'terminal' && canTerminal" class="work-main phone-terminal" aria-label="Terminal"><TerminalPanel :workspace-id="props.workspaceId" phone /></section>
    <section v-else-if="!reviewOn" class="work-main" aria-label="Editor"><p class="muted pad">The code editor is for a computer; on a phone use Review changes, the terminal if this phone is allowed one, and the chat.</p></section>
    </div>

    <Resizer v-if="layout.agents" class="resize-agents" axis="x" :grow="-1" :value="layout.agentsW" :min="LIMITS.agentsW[0]" :max="LIMITS.agentsW[1]" label="Resize the agents panel" @size="setSize('agentsW', $event)" @reset="resetSize('agentsW')" />
    <AgentsPanel :class="{ collapsed: !layout.agents }" :part="phone ? (phonePanel === 'chat' ? 'chat' : 'runs') : 'all'" :workspace-id="props.workspaceId" :runs="agents" :detail="detail" :flow="flow" :node="node" :busy="busy" :action-error="actionError" @select-run="pick" @select-node="node = $event" @cancel="cancel" @decide="decide" @review="showReview = true" />

    <FlowStrip v-if="flow && run && detail" class="flow-area" :flow="flow" :run="run" :tasks="detail.tasks" :selected="node" @select="node = node === $event ? null : $event" />

    <nav v-if="phone" class="phone-switch" aria-label="Project screens">
      <button type="button" :class="{ on: phonePanel === 'chat' }" :aria-pressed="phonePanel === 'chat'" @click="phonePanel = 'chat'">Chat</button>
      <button type="button" :class="{ on: phonePanel === 'agents' }" :aria-pressed="phonePanel === 'agents'" @click="phonePanel = 'agents'">Agents</button>
      <button type="button" :class="{ on: phonePanel === 'review' }" :aria-pressed="phonePanel === 'review'" @click="phonePanel = 'review'">Review</button>
      <button type="button" :class="{ on: phonePanel === 'files' }" :aria-pressed="phonePanel === 'files'" @click="phonePanel = 'files'">Files</button>
      <button v-if="canTerminal" type="button" :class="{ on: phonePanel === 'terminal' }" :aria-pressed="phonePanel === 'terminal'" @click="phonePanel = 'terminal'">Terminal</button>
    </nav>
  </div>
</template>
