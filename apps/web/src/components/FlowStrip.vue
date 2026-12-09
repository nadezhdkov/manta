<script setup lang="ts">
import { computed } from "vue";
import type { FlowDef, Run, Task } from "../api/types.ts";
import { layout, toggleFlow } from "../layout.ts";
import { runStatusInfo } from "../lib/format.ts";
import { flowSteps } from "../lib/flowsteps.ts";

const props = defineProps<{ flow: FlowDef; run: Run; tasks: Task[]; selected?: string | null }>();
const emit = defineEmits<{ select: [nodeId: string] }>();
const steps = computed(() => flowSteps(props.flow, props.tasks));
const end = computed(() => runStatusInfo(props.run.status));
</script>

<template>
  <section class="flow" aria-label="Flow">
    <h2><button type="button" class="link flow-toggle" :aria-expanded="layout.flow" @click="toggleFlow"><span aria-hidden="true">{{ layout.flow ? "▾" : "▸" }}</span> Flow</button> <span class="muted small">{{ flow.metadata.name }}</span></h2>
    <ol v-show="layout.flow" class="flow-line">
      <li class="flow-start"><img src="/manta-logo.svg" alt="" width="34" height="22" /></li>
      <li v-for="s in steps" :key="s.id" class="flow-step" :class="s.info ? `tone-${s.info.tone}` : 'tone-muted'">
        <span class="flow-arrow" aria-hidden="true">→</span>
        <button type="button" class="flow-node" :class="{ picked: selected === s.id }" :aria-pressed="selected === s.id" :title="`Show ${s.title}`" @click="emit('select', s.id)"><span>{{ s.title }}</span><span v-if="s.info" class="flow-state" :title="s.info.label"><span aria-hidden="true">{{ s.info.icon }}</span><span class="sr">{{ s.info.label }}</span></span><span v-if="s.times > 1" class="muted small">×{{ s.times }}</span></button>
      </li>
      <li class="flow-end" :class="`tone-${end.tone}`">
        <span class="flow-arrow" aria-hidden="true">→</span>
        <span class="flow-node round" :title="end.label"><span aria-hidden="true">{{ end.icon }}</span><span class="sr">{{ end.label }}</span></span>
      </li>
    </ol>
  </section>
</template>
