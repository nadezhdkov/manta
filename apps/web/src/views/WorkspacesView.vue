<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Api } from "../api/client.ts";
import type { Project, Run, Workspace } from "../api/types.ts";
import OpenEditorButton from "../components/OpenEditorButton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const projects = ref<Project[]>([]);
const workspaces = ref<Workspace[]>([]);
const runs = ref<Run[]>([]);
const loaded = ref(false);
const problem = ref("");

const groups = computed(() =>
  projects.value.map((p) => ({
    project: p,
    items: workspaces.value
      .filter((w) => w.project_id === p.id && !w.deleted_at)
      .map((w) => ({ workspace: w, runs: runs.value.filter((r) => r.workspace_id === w.id) })),
  })),
);

async function load(): Promise<void> {
  try {
    [projects.value, workspaces.value, runs.value] = await Promise.all([Api.projects(), Api.workspaces(), Api.runs()]);
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  } finally {
    loaded.value = true;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("workspace.") && !e.type.startsWith("run.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 200);
});
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>
  <p v-if="loaded && !workspaces.length" class="muted">No workspaces yet. Each run creates one: a git worktree on its own <code>manta/…</code> branch.</p>
  <section v-for="g in groups" v-show="g.items.length" :key="g.project.id" class="card">
    <h2>{{ g.project.name }}</h2>
    <ul class="list">
      <li v-for="i in g.items" :key="i.workspace.id" class="row plain stack">
        <span class="row-main">
          <strong>{{ i.workspace.branch ?? i.workspace.name }}</strong>
          <code class="muted">{{ i.workspace.path }}</code>
          <span class="muted small">{{ i.workspace.kind }} · held by {{ i.workspace.holder }} · created {{ ago(i.workspace.created_at) }}</span>
        </span>
        <span class="row-side">
          <RouterLink :to="{ name: 'project', params: { workspaceId: i.workspace.id } }" class="button desktop-only">Open project</RouterLink>
          <OpenEditorButton :workspace-id="i.workspace.id" />
          <RouterLink v-for="r in i.runs" :key="r.id" :to="{ name: 'run', params: { runRef: r.name } }" class="chip">
            {{ r.name }} <StatusBadge :info="runStatusInfo(r.status)" />
          </RouterLink>
        </span>
      </li>
    </ul>
  </section>
</template>
