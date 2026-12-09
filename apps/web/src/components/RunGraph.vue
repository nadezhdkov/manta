<script setup lang="ts">
import { computed, ref } from "vue";
import type { FlowDef, Run, Task } from "../api/types.ts";
import { CARD_H, CARD_W, buildGraph, runStats } from "../lib/graph.ts";
import { money } from "../lib/format.ts";
import RunSteps from "./RunSteps.vue";

const props = defineProps<{ flow: FlowDef; run: Run; tasks: Task[] }>();
const graph = computed(() => buildGraph(props.flow, props.run, props.tasks));
const stats = computed(() => runStats(props.run, props.tasks));
const selected = ref("");
const chosen = computed(() => props.tasks.filter((t) => t.node_id === selected.value));
const pick = (id: string): void => void (selected.value = selected.value === id ? "" : id);
const label = (c: { title: string; status: { label: string }; runs: number }): string => `${c.title}: ${c.status.label}${c.runs > 1 ? `, ran ${c.runs} times` : ""}`;
</script>

<template>
  <div class="graph">
    <div class="graph-scroll">
      <svg class="graph-svg" :viewBox="`0 0 ${graph.width} ${graph.height}`" :width="graph.width" :height="graph.height" role="group" :aria-label="`Flow of ${run.name}`">
        <g v-for="g in graph.groups" :key="g.id" class="ggroup">
          <rect :x="g.x" :y="g.y" :width="g.w" :height="g.h" rx="12" class="ggroup-box" />
          <text :x="g.x + 16" :y="g.y + 20" class="gtext gtitle">{{ g.title }}</text>
          <text :x="g.x + g.w - 16" :y="g.y + 20" class="gtext gmuted gright">{{ g.round }}</text>
          <text :x="g.x + g.w / 2" :y="g.y + g.h - 8" class="gtext gmono gmuted gmid">↻ until {{ g.until }}</text>
        </g>

        <g v-for="e in graph.edges" :key="e.id" class="gedge" :class="[`edge-${e.state}`, { 'edge-loop': e.loop }]">
          <path :d="e.d" class="gedge-line" />
          <path :d="e.head" class="gedge-head" />
        </g>

        <g class="ghub">
          <circle :cx="graph.hub.cx" :cy="graph.hub.cy" :r="graph.hub.r" class="gcircle" />
          <image href="/manta-logo.svg" :x="graph.hub.cx - 20" :y="graph.hub.cy - 13" width="40" height="27" alt="" />
          <text :x="graph.hub.cx" :y="graph.hub.cy + graph.hub.r + 18" class="gtext gmuted gmid">{{ graph.hub.label }}</text>
        </g>

        <g
          v-for="c in graph.cards"
          :key="c.id"
          class="gnode"
          :class="[`tone-${c.status.tone}`, { picked: selected === c.id }]"
          :transform="`translate(${c.x} ${c.y})`"
          role="button"
          tabindex="0"
          :aria-pressed="selected === c.id"
          :aria-label="label(c)"
          @click="pick(c.id)"
          @keydown.enter.prevent="pick(c.id)"
          @keydown.space.prevent="pick(c.id)"
        >
          <rect :width="CARD_W" :height="CARD_H" rx="10" class="gbox" />
          <g class="gglyph" transform="translate(14 14)">
            <template v-if="c.glyph === 'agent'"><rect x="2" y="6" width="16" height="11" rx="3.5" /><circle cx="7.5" cy="11.5" r="1" /><circle cx="12.5" cy="11.5" r="1" /><path d="M10 6V2.5" /></template>
            <template v-else-if="c.glyph === 'action'"><circle cx="10" cy="10" r="8" /><path d="M6.5 10.5l2.5 2.5 4.5-5" /></template>
            <path v-else d="M10 1.5l8.5 8.5-8.5 8.5L1.5 10z" />
          </g>
          <text x="42" y="30" class="gtext gtitle">{{ c.title }}</text>
          <text v-if="c.runs > 1" :x="CARD_W - 14" y="30" class="gtext gmuted gright">×{{ c.runs }}</text>
          <text x="42" y="47" class="gtext gmuted gsmall">{{ c.sub }}</text>
          <text x="14" y="70" class="gtext gstatus">{{ c.status.icon }} {{ c.status.label }}</text>
          <text v-if="c.activity" x="14" y="86" class="gtext gmuted gsmall gmono">{{ c.activity }}</text>
        </g>

        <g class="gend" :class="`tone-${graph.end.status.tone}`">
          <circle :cx="graph.end.cx" :cy="graph.end.cy" :r="graph.end.r" class="gcircle gcircle-end" />
          <text :x="graph.end.cx" :y="graph.end.cy + 6" class="gtext gmid gend-icon">{{ graph.end.status.icon }}</text>
          <text :x="graph.end.cx" :y="graph.end.cy + graph.end.r + 18" class="gtext gmid gstatus">{{ graph.end.status.label }}</text>
          <text v-if="graph.end.sub" :x="graph.end.cx" :y="graph.end.cy + graph.end.r + 34" class="gtext gmuted gsmall gmid">{{ graph.end.sub }}</text>
        </g>
      </svg>
    </div>

    <p class="graph-stats muted small">
      {{ stats.rounds }} round{{ stats.rounds === 1 ? "" : "s" }} · {{ stats.files }} file{{ stats.files === 1 ? "" : "s" }} changed · checks {{ stats.checks }} · {{ money(stats.cost) }} of {{ money(run.budget) }}
    </p>
    <div v-if="selected" class="graph-detail">
      <h3>{{ selected.replace(/_/g, " ") }}</h3>
      <RunSteps :tasks="chosen" />
    </div>
  </div>
</template>
