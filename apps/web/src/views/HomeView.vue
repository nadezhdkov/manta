<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { shrink } from "../lib/pictures.ts";
import DictateButton from "../components/DictateButton.vue";
import { Api, ApiError } from "../api/client.ts";
import type { Project, Run, Workspace } from "../api/types.ts";
import ProjectPicker from "../components/ProjectPicker.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, clip, money, runStatusInfo } from "../lib/format.ts";
import { welcomeDismissed } from "../lib/welcome.ts";
import { onLiveEvent, session } from "../state.ts";

const router = useRouter();
const route = useRoute();
const projects = ref<Project[]>([]);
const runs = ref<Run[]>([]);
/** Sessions (ADR 0023): workspaces where only chat turns, or nothing yet, have run; newest activity first. */
const sessions = ref<Array<{ ws: Workspace; project: string; last: string; turns: number }>>([]);
const loaded = ref(false);
const problem = ref("");

const projectPath = ref("");
const addError = ref("");
const prompt = ref("");
const projectId = ref("");
const budget = ref("");
/** The Flows a run can use (chat turns are not started from here). "task" is the default and is not listed apart. */
const flowName = ref("task");
const flowChoices = ref<Array<{ name: string; description: string; human_steps: number }>>([]);
const startError = ref("");
const busy = ref(false);

const canStart = computed(() => !!projectId.value && prompt.value.trim().length > 0 && !busy.value);
/** A chat turn carries text only: pictures go with a run for now. */
const canAsk = computed(() => canStart.value && !pics.value.length);

async function load(): Promise<void> {
  try {
    const [all, every, spaces] = await Promise.all([Api.projects(), Api.runs(), Api.workspaces().catch(() => [] as Workspace[])]);
    Api.flows().then((f) => (flowChoices.value = f.filter((x) => x.name !== "chat")), () => {}); // the choice is an extra: the form works without it
    projects.value = all;
    runs.value = every.filter((r) => r.flow_name !== "chat"); // chat turns belong to their workspace's chat
    const withRuns = new Set(runs.value.map((r) => r.workspace_id));
    sessions.value = spaces
      .filter((w) => !w.deleted_at && w.kind === "worktree" && !withRuns.has(w.id))
      .map((ws) => {
        const turns = every.filter((r) => r.workspace_id === ws.id);
        return { ws, project: all.find((p) => p.id === ws.project_id)?.name ?? "", last: turns.map((r) => r.updated_at).sort().at(-1) ?? ws.created_at, turns: turns.length };
      })
      .sort((a, b) => b.last.localeCompare(a.last))
      .slice(0, 10);
    if (!projectId.value && projects.value[0]) projectId.value = projects.value[0].id;
    problem.value = "";
    loaded.value = true; // only after a real answer: offline, "no runs yet" would be a lie
    // First time here with nothing set up: the owner is taken to Getting started (once; they can close it).
    if (!projects.value.length && session.role !== "device" && !welcomeDismissed() && !route.query.new) void router.replace({ name: "welcome" });
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  }
}

async function addProject(): Promise<void> {
  addError.value = "";
  try {
    const p = await Api.addProject(projectPath.value.trim());
    projectPath.value = "";
    projectId.value = p.id;
    await load();
  } catch (e) {
    addError.value = e instanceof ApiError ? e.message : "could not add the project";
  }
}

/** "Add a project" in the picker: Getting started lists the repositories found on the computer (a phone too, ADR 0022). */
function goAdd(): void {
  void router.push({ name: "welcome" });
}
const isDevice = computed(() => session.role === "device");

const newName = ref("");
const newParent = ref("");
const defaultParent = ref("");
const showParent = ref(false);
async function createProject(): Promise<void> {
  addError.value = "";
  try {
    const p = await Api.createProject(newName.value.trim(), showParent.value && newParent.value.trim() !== defaultParent.value ? newParent.value.trim() : undefined);
    newName.value = "";
    projectId.value = p.id;
    await load();
  } catch (e) {
    addError.value = e instanceof ApiError ? e.message : "could not create the project";
  }
}
async function loadFolder(): Promise<void> {
  try {
    defaultParent.value = newParent.value = (await Api.projectsFolder()).dir;
  } catch {
    // The default folder is a convenience; creating still works without showing it.
  }
}

// Pictures to go with the prompt (up to 4): uploaded as soon as they are chosen, shown as small previews.
type Pic = { id: string; name: string; url: string };
const pics = ref<Pic[]>([]);
const picBusy = ref(false);
async function addPictures(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const files = [...(input.files ?? [])].slice(0, 4 - pics.value.length);
  input.value = "";
  if (!files.length) return;
  picBusy.value = true;
  startError.value = "";
  try {
    for (const f of files) {
      const sent = await Api.attachPicture(await shrink(f));
      pics.value.push({ id: sent.id, name: f.name, url: URL.createObjectURL(f) });
    }
  } catch (e) {
    startError.value = e instanceof Error ? e.message : "could not attach the picture";
  } finally {
    picBusy.value = false;
  }
}
function dropPicture(p: Pic): void {
  URL.revokeObjectURL(p.url);
  pics.value = pics.value.filter((x) => x.id !== p.id);
}

/** A session (ADR 0023): a workspace with no run, the message sent as its first chat turn, then the Project page where the chat is. */
async function ask(): Promise<void> {
  if (!canAsk.value || picBusy.value) return;
  busy.value = true;
  startError.value = "";
  try {
    const ws = await Api.startSession(projectId.value);
    await Api.sendChat(ws.id, prompt.value);
    await router.push({ name: "project", params: { workspaceId: ws.id } });
  } catch (e) {
    startError.value = e instanceof Error ? e.message : "could not open the session";
  } finally {
    busy.value = false;
  }
}

async function start(): Promise<void> {
  busy.value = true;
  startError.value = "";
  try {
    const limit = budget.value.trim() === "" ? undefined : Number(budget.value);
    if (limit !== undefined && !(limit >= 0)) throw new ApiError(0, "invalid", "the budget must be a number, zero or more");
    const run = await Api.startRun({ project_id: projectId.value, prompt: prompt.value, ...(flowName.value !== "task" ? { flow: flowName.value } : {}), ...(limit !== undefined ? { budget: limit } : {}), ...(pics.value.length ? { attachments: pics.value.map((p) => p.id) } : {}) });
    await router.push({ name: "run", params: { runRef: run.name } });
  } catch (e) {
    startError.value = e instanceof Error ? e.message : "could not start the run";
  } finally {
    busy.value = false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (e.run_id === null && e.type !== "project.added") return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 200);
});
onMounted(() => {
  void load();
  void loadFolder();
  // "New run" in the sidebar and the palette land here asking for the prompt.
  if (route.query.new) void nextTick(() => document.getElementById("prompt")?.focus());
});
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>

  <section class="card new-run-card" aria-label="New run">
    <p v-if="loaded && !projects.length" class="muted">Pick the folder with your code to get started. <RouterLink :to="{ name: 'welcome' }">Getting started</RouterLink> walks you through it.</p>
    <form v-else class="new-run-form" @submit.prevent="ask">
      <div class="nr-head">
        <ProjectPicker v-model="projectId" :projects="projects" @add="goAdd" />
        <template v-if="flowChoices.length > 1">
          <label for="flow" class="sr">Flow</label>
          <select id="flow" v-model="flowName" :title="flowChoices.find((f) => f.name === flowName)?.description">
            <option v-for="f in flowChoices" :key="f.name" :value="f.name">{{ f.name }}{{ f.human_steps ? " (you review)" : "" }}</option>
          </select>
        </template>
        <label for="budget" class="sr">Budget (optional, billed currency)</label>
        <input id="budget" v-model="budget" inputmode="decimal" placeholder="Budget (5)" aria-label="Budget (optional, billed currency)" />
      </div>
      <label for="prompt" class="sr">What should the agent do?</label>
      <textarea id="prompt" v-model="prompt" rows="3" maxlength="100000" placeholder="What should the agent do? Add a --version flag to the CLI and a test for it"></textarea>
      <div class="pictures">
        <DictateButton v-model="prompt" />
        <label v-if="pics.length < 4" class="button-like">
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple class="sr" aria-label="Attach pictures" :disabled="picBusy" @change="addPictures" />
          <span>{{ picBusy ? "Sending…" : "Attach a picture" }}</span>
        </label>
        <ul v-if="pics.length" class="pic-list" aria-label="Attached pictures">
          <li v-for="p in pics" :key="p.id"><img :src="p.url" :alt="p.name" /><button type="button" :aria-label="'Remove ' + p.name" @click="dropPicture(p)">×</button></li>
        </ul>
      </div>
      <p v-if="startError" class="error" role="alert">{{ startError }}</p>
      <div class="nr-actions">
        <button type="button" :disabled="!canStart || picBusy" title="A task with a budget, the project's checks and a fix loop (see ADR 0023)" @click="start">Start run</button>
        <button class="primary" type="submit" :disabled="!canAsk || picBusy" :title="pics.length ? 'Pictures go with a run for now' : undefined">{{ busy ? "Opening…" : "Ask the agent" }}</button>
      </div>
    </form>
  </section>

  <section v-if="sessions.length" class="list-section" aria-label="Sessions">
    <h2>Sessions</h2>
    <ul class="rows">
      <li v-for="x in sessions" :key="x.ws.id">
        <RouterLink :to="{ name: 'project', params: { workspaceId: x.ws.id } }" class="row-link">
          <span class="row-title">{{ x.ws.name }}</span>
          <span class="muted row-text">{{ x.project }}</span>
          <span class="muted small row-meta">{{ x.turns }} {{ x.turns === 1 ? "message" : "messages" }} · {{ ago(x.last) }}</span>
        </RouterLink>
      </li>
    </ul>
  </section>

  <section class="list-section" aria-label="Runs">
    <h2>Runs</h2>
    <p v-if="loaded && !runs.length" class="muted">No runs yet.</p>
    <ul class="rows">
      <li v-for="r in runs" :key="r.id">
        <RouterLink :to="{ name: 'run', params: { runRef: r.name } }" class="row-link">
          <span class="row-title">{{ r.name }}</span>
          <span class="muted row-text">{{ clip(r.prompt, 120) }}</span>
          <StatusBadge :info="runStatusInfo(r.status)" />
          <span class="muted small row-meta">{{ money(r.cost_total) }} of {{ money(r.budget) }} · {{ ago(r.updated_at) }}</span>
        </RouterLink>
      </li>
    </ul>
  </section>

  <section id="add-project" class="list-section" aria-label="Projects">
    <h2>Projects</h2>
    <ul class="rows">
      <li v-for="p in projects" :key="p.id" class="row-plain"><strong>{{ p.name }}</strong> <code class="muted">{{ p.path }}</code></li>
    </ul>
    <form v-if="!isDevice" class="inline" @submit.prevent="addProject">
      <label for="path" class="sr">Path of a git repository</label>
      <input id="path" v-model="projectPath" placeholder="/home/you/code/my-repo" required />
      <button type="submit">Add project</button>
    </form>
    <form class="inline" aria-label="New project" @submit.prevent="createProject">
      <label for="new-name" class="sr">Name of a new project</label>
      <input id="new-name" v-model="newName" placeholder="a new project, from scratch" pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" title="Letters, digits, dots, dashes and underscores" required />
      <button type="submit">Create project</button>
    </form>
    <p class="muted small new-where">In <code>{{ showParent ? "" : defaultParent }}</code>
      <button v-if="!showParent && !isDevice" type="button" class="link" @click="showParent = true">Change folder</button>
      <input v-else v-model="newParent" aria-label="Folder for new projects" />
      · <RouterLink :to="{ name: 'welcome' }">Find repositories on this computer</RouterLink></p>
    <p v-if="addError" class="error" role="alert">{{ addError }}</p>
  </section>
</template>
