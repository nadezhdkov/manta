<script setup lang="ts">
import type { Task } from "../api/types.ts";
import { blockingFailures, changedFiles, rounds, taskBadge } from "../lib/format.ts";
import StatusBadge from "./StatusBadge.vue";

defineProps<{ tasks: Task[] }>();
</script>

<template>
  <p v-if="!tasks.length" class="muted">Nothing has started yet.</p>
  <ol class="rounds">
    <li v-for="r in rounds(tasks)" :key="r.iteration">
      <h3 v-if="rounds(tasks).length > 1">Round {{ r.iteration }}</h3>
      <ol class="steps">
        <li v-for="t in r.tasks" :key="t.id" class="step" :class="`tone-${taskBadge(t).tone}`">
          <div class="step-head">
            <strong>{{ t.node_id }}</strong>
            <span class="muted small">{{ t.uses ?? t.profile }}</span>
            <StatusBadge :info="taskBadge(t)" />
            <span v-if="t.attempt > 1" class="muted small">attempt {{ t.attempt }}</span>
          </div>
          <p v-if="t.status === 'running' && t.last_activity" class="muted small">{{ t.last_activity }}</p>
          <p v-if="t.summary" class="summary">{{ t.summary }}</p>
          <p v-if="t.error" class="error small">{{ t.error }}</p>
          <ul v-if="blockingFailures(t).length" class="failures" aria-label="Blocking failures">
            <li v-for="f in blockingFailures(t)" :key="f">{{ f }}</li>
          </ul>
          <details v-if="changedFiles(t).length">
            <summary>{{ changedFiles(t).length }} changed file{{ changedFiles(t).length === 1 ? "" : "s" }}</summary>
            <ul class="files"><li v-for="f in changedFiles(t)" :key="f"><code>{{ f }}</code></li></ul>
          </details>
        </li>
      </ol>
    </li>
  </ol>
</template>
