<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Api } from "../api/client.ts";
import type { Run } from "../api/types.ts";
import StatusBadge from "../components/StatusBadge.vue";
import { ago, clip, isTerminalRun, money, runStatusInfo } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const runs = ref<Run[]>([]);
const loaded = ref(false);
const problem = ref("");
/** Agents that are working or waiting on someone, then the latest finished ones; chat turns are the agent talking in a workspace. */
const working = computed(() => runs.value.filter((r) => !isTerminalRun(r.status)));
const finished = computed(() => runs.value.filter((r) => isTerminalRun(r.status)).slice(0, 12));

async function load(): Promise<void> {
  try {
    runs.value = await Api.runs();
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  } finally {
    loaded.value = true;
  }
}
let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("run.") && !e.type.startsWith("task.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 250);
});
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>
  <section class="list-section" aria-label="Working now">
    <h2>Working now</h2>
    <p v-if="loaded && !working.length" class="muted">No agent is working. Start a run, or open a workspace and chat with its agent.</p>
    <ul class="rows">
      <li v-for="r in working" :key="r.id">
        <RouterLink :to="{ name: 'project', params: { workspaceId: r.workspace_id } }" class="row-link">
          <span class="row-title">{{ r.name }}<span v-if="r.flow_name === 'chat'" class="muted small"> · chat</span></span>
          <span class="muted row-text">{{ clip(r.prompt, 120) }}</span>
          <StatusBadge :info="runStatusInfo(r.status)" />
          <span class="muted small row-meta">{{ r.adapter }} · {{ money(r.cost_total) }} · {{ ago(r.updated_at) }}</span>
        </RouterLink>
      </li>
    </ul>
  </section>
  <section v-if="finished.length" class="list-section" aria-label="Finished">
    <h2>Finished</h2>
    <ul class="rows">
      <li v-for="r in finished" :key="r.id">
        <RouterLink :to="{ name: 'project', params: { workspaceId: r.workspace_id } }" class="row-link">
          <span class="row-title">{{ r.name }}<span v-if="r.flow_name === 'chat'" class="muted small"> · chat</span></span>
          <span class="muted row-text">{{ clip(r.prompt, 120) }}</span>
          <StatusBadge :info="runStatusInfo(r.status)" />
          <span class="muted small row-meta">{{ r.adapter }} · {{ ago(r.updated_at) }}</span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
