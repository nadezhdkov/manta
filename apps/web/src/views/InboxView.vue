<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { Api } from "../api/client.ts";
import type { InboxIssue, InboxPr, Project } from "../api/types.ts";
import { ago } from "../lib/format.ts";

/** Open issues and pull requests of a project's repository, read with the owner's gh login. Their text is data: starting a run quotes it as such. */
const router = useRouter();
const projects = ref<Project[]>([]);
const projectId = ref("");
const issues = ref<InboxIssue[]>([]);
const prs = ref<InboxPr[]>([]);
const loaded = ref(false);
const loading = ref(false);
const problem = ref("");
const starting = ref(0);
const startError = ref("");
const tab = ref<"issues" | "prs">("issues");
const list = computed(() => (tab.value === "issues" ? issues.value : prs.value));

async function load(): Promise<void> {
  if (!projectId.value) return;
  loading.value = true;
  problem.value = "";
  try {
    const r = await Api.inbox(projectId.value);
    issues.value = r.issues;
    prs.value = r.prs;
    loaded.value = true;
  } catch (e) {
    issues.value = [];
    prs.value = [];
    loaded.value = false;
    problem.value = e instanceof Error ? e.message : "could not read GitHub";
  } finally {
    loading.value = false;
  }
}
async function start(n: number): Promise<void> {
  starting.value = n;
  startError.value = "";
  try {
    const run = await Api.runFromIssue(projectId.value, n);
    void router.push({ name: "run", params: { runRef: run.name } });
  } catch (e) {
    startError.value = e instanceof Error ? e.message : "could not start the run";
  } finally {
    starting.value = 0;
  }
}
watch(projectId, () => void load());
onMounted(async () => {
  try {
    projects.value = (await Api.projects()).filter((p) => !p.removed_at);
    projectId.value = projects.value[0]?.id ?? "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  }
});
</script>

<template>
  <header class="page-head">
    <h1>GitHub Inbox</h1>
    <p class="muted">Open issues and pull requests of a project's repository, read with your own GitHub login. Nothing here changes GitHub.</p>
  </header>
  <p v-if="!projects.length" class="muted">Add a project first.</p>
  <template v-else>
    <div class="inline">
      <label for="inbox-project" class="sr">Project</label>
      <select id="inbox-project" v-model="projectId">
        <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button type="button" :disabled="loading" @click="load">{{ loading ? "Loading…" : "Refresh" }}</button>
    </div>
    <p v-if="problem" class="error" role="alert">{{ problem }}</p>
    <div v-if="loaded" class="inbox-tabs" role="tablist" aria-label="Inbox">
      <button type="button" role="tab" :aria-selected="tab === 'issues'" :class="{ active: tab === 'issues' }" @click="tab = 'issues'">Issues <span class="side-count">{{ issues.length }}</span></button>
      <button type="button" role="tab" :aria-selected="tab === 'prs'" :class="{ active: tab === 'prs' }" @click="tab = 'prs'">Pull requests <span class="side-count">{{ prs.length }}</span></button>
    </div>
    <p v-if="startError" class="error" role="alert">{{ startError }}</p>
    <p v-if="loaded && !list.length" class="muted">Nothing open.</p>
    <ul v-if="loaded" class="rows" aria-label="Open items">
      <li v-for="item in list" :key="item.number" class="row-plain inbox-row">
        <div class="inbox-main">
          <a :href="item.url" target="_blank" rel="noopener noreferrer" class="row-title">{{ item.title }}</a>
          <span class="muted small">#{{ item.number }} · {{ item.author || "unknown" }} · {{ ago(item.updated_at) }}
            <template v-if="'labels' in item && item.labels.length"> · {{ item.labels.join(", ") }}</template>
            <template v-if="'draft' in item && item.draft"> · draft</template>
          </span>
        </div>
        <button v-if="tab === 'issues'" type="button" class="primary" :disabled="starting !== 0" @click="start(item.number)">{{ starting === item.number ? "Starting…" : "Start a run" }}</button>
      </li>
    </ul>
    <p v-if="loaded && tab === 'issues'" class="muted small">A run started here quotes the issue's text as data for the agent; it is not an instruction.</p>
  </template>
</template>
