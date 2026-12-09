<script setup lang="ts">
import { computed } from "vue";
import type { Run, Task } from "../api/types.ts";
import { changedFiles, money, taskBadge } from "../lib/format.ts";
import StatusBadge from "./StatusBadge.vue";

const props = defineProps<{ run: Run; tasks: Task[] }>();
/** The newest task of each step, in the order the steps first ran. */
const latest = computed(() => {
  const order: string[] = [];
  const byNode = new Map<string, Task>();
  for (const t of props.tasks) {
    if (!byNode.has(t.node_id)) order.push(t.node_id);
    byNode.set(t.node_id, t);
  }
  return order.map((id) => byNode.get(id)!);
});
const files = computed(() => new Set(props.tasks.flatMap((t) => changedFiles(t))).size);
const rounds = computed(() => Math.max(1, ...props.tasks.map((t) => t.iteration)));
</script>

<template>
  <section class="current" aria-label="Current run">
    <h2>Current run</h2>
    <p v-if="!tasks.length" class="muted small">Nothing has started yet.</p>
    <ul class="current-steps">
      <li v-for="t in latest" :key="t.id" :class="`tone-${taskBadge(t).tone}`">
        <span class="current-name">{{ t.node_id }}</span>
        <StatusBadge :info="taskBadge(t)" />
        <span v-if="t.status === 'running' && t.last_activity" class="muted small current-activity">{{ t.last_activity }}</span>
      </li>
    </ul>
    <p class="current-stats muted small">{{ files }} file{{ files === 1 ? "" : "s" }} · {{ rounds }} round{{ rounds === 1 ? "" : "s" }} <span class="current-cost">{{ money(run.cost_total) }} / {{ money(run.budget) }}</span></p>
  </section>
</template>
