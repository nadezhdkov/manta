<script setup lang="ts">
import { computed } from "vue";
import type { FlowDef, FlowNodeDef, Run, Task } from "../api/types.ts";
import { layout, toggleFlow } from "../layout.ts";
import { runStatusInfo, taskBadge, type StatusInfo } from "../lib/format.ts";

const props = defineProps<{ flow: FlowDef; run: Run; tasks: Task[] }>();

type Step = { id: string; title: string; info: StatusInfo | null; times: number };
const title = (n: FlowNodeDef): string => (n.name ?? n.id).replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The Flow as a line of steps: a loop shows its body in order, with how many rounds it ran. */
const steps = computed<Step[]>(() => {
  const byId = new Map(props.flow.nodes.map((n) => [n.id, n]));
  const flat: FlowNodeDef[] = [];
  for (const id of props.flow.edges) {
    const n = byId.get(id);
    if (!n || n.type === "trigger") continue;
    if (n.type === "loop") flat.push(...(n.body ?? []));
    else flat.push(n);
  }
  return flat.map((n) => {
    const mine = props.tasks.filter((t) => t.node_id === n.id);
    const last = mine.at(-1);
    return { id: n.id, title: title(n), info: last ? taskBadge(last) : null, times: mine.length };
  });
});
const end = computed(() => runStatusInfo(props.run.status));
</script>

<template>
  <section class="flow" aria-label="Flow">
    <h2><button type="button" class="link flow-toggle" :aria-expanded="layout.flow" @click="toggleFlow"><span aria-hidden="true">{{ layout.flow ? "▾" : "▸" }}</span> Flow</button> <span class="muted small">{{ flow.metadata.name }}</span></h2>
    <ol v-show="layout.flow" class="flow-line">
      <li class="flow-start"><img src="/manta-logo.svg" alt="" width="34" height="22" /></li>
      <li v-for="s in steps" :key="s.id" class="flow-step" :class="s.info ? `tone-${s.info.tone}` : 'tone-muted'">
        <span class="flow-arrow" aria-hidden="true">→</span>
        <span class="flow-node"><span>{{ s.title }}</span><span v-if="s.info" class="flow-state" :title="s.info.label"><span aria-hidden="true">{{ s.info.icon }}</span><span class="sr">{{ s.info.label }}</span></span><span v-if="s.times > 1" class="muted small">×{{ s.times }}</span></span>
      </li>
      <li class="flow-end" :class="`tone-${end.tone}`">
        <span class="flow-arrow" aria-hidden="true">→</span>
        <span class="flow-node round" :title="end.label"><span aria-hidden="true">{{ end.icon }}</span><span class="sr">{{ end.label }}</span></span>
      </li>
    </ol>
  </section>
</template>
