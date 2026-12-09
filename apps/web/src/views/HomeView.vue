<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useRouter } from "vue-router";
import { Api, ApiError } from "../api/client.ts";
import type { Project, Run } from "../api/types.ts";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, clip, money, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const router = useRouter();
const projects = ref<Project[]>([]);
const runs = ref<Run[]>([]);
const loaded = ref(false);
const problem = ref("");

const projectPath = ref("");
const addError = ref("");
const prompt = ref("");
const projectId = ref("");
const budget = ref("");
const startError = ref("");
const busy = ref(false);

const canStart = computed(() => !!projectId.value && prompt.value.trim().length > 0 && !busy.value);

async function load(): Promise<void> {
  try {
    const [all, every] = await Promise.all([Api.projects(), Api.runs()]);
    projects.value = all;
    runs.value = every.filter((r) => r.flow_name !== "chat"); // chat turns belong to their workspace's chat
    if (!projectId.value && projects.value[0]) projectId.value = projects.value[0].id;
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  } finally {
    loaded.value = true;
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

async function start(): Promise<void> {
  busy.value = true;
  startError.value = "";
  try {
    const limit = budget.value.trim() === "" ? undefined : Number(budget.value);
    if (limit !== undefined && !(limit >= 0)) throw new ApiError(0, "invalid", "the budget must be a number, zero or more");
    const run = await Api.startRun({ project_id: projectId.value, prompt: prompt.value, ...(limit !== undefined ? { budget: limit } : {}) });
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
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>

  <section class="card">
    <h2>New run</h2>
    <p v-if="loaded && !projects.length" class="muted">Add a project first: a git repository on the machine running <code>mantad</code>.</p>
    <form v-else @submit.prevent="start">
      <label for="project">Project</label>
      <select id="project" v-model="projectId">
        <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <label for="prompt">What should the agent do?</label>
      <textarea id="prompt" v-model="prompt" rows="4" maxlength="100000" placeholder="Add a --version flag to the CLI and a test for it"></textarea>
      <label for="budget">Budget (optional, billed currency)</label>
      <input id="budget" v-model="budget" inputmode="decimal" placeholder="5" />
      <p v-if="startError" class="error" role="alert">{{ startError }}</p>
      <button class="primary" type="submit" :disabled="!canStart">{{ busy ? "Starting…" : "Start run" }}</button>
    </form>
  </section>

  <section class="card">
    <h2>Runs</h2>
    <p v-if="loaded && !runs.length" class="muted">No runs yet.</p>
    <ul class="list">
      <li v-for="r in runs" :key="r.id">
        <RouterLink :to="{ name: 'run', params: { runRef: r.name } }" class="row">
          <span class="row-main">
            <strong>{{ r.name }}</strong>
            <span class="muted">{{ clip(r.prompt, 90) }}</span>
          </span>
          <span class="row-side">
            <StatusBadge :info="runStatusInfo(r.status)" />
            <span class="muted small">{{ money(r.cost_total) }} of {{ money(r.budget) }} · {{ ago(r.updated_at) }}</span>
          </span>
        </RouterLink>
      </li>
    </ul>
  </section>

  <section class="card">
    <h2>Projects</h2>
    <ul class="list">
      <li v-for="p in projects" :key="p.id" class="row plain">
        <span class="row-main"><strong>{{ p.name }}</strong><code class="muted">{{ p.path }}</code></span>
      </li>
    </ul>
    <form class="inline" @submit.prevent="addProject">
      <label for="path" class="sr">Path of a git repository</label>
      <input id="path" v-model="projectPath" placeholder="/home/you/code/my-repo" required />
      <button type="submit">Add project</button>
    </form>
    <p v-if="addError" class="error" role="alert">{{ addError }}</p>
  </section>
</template>
