<script setup lang="ts">
import { computed, ref } from "vue";
import type { FlowDef, Run, Task } from "../api/types.ts";
import { CARD_H, CARD_W, buildGraph, logLines, runStats, type GEdge } from "../lib/graph.ts";
import { money } from "../lib/format.ts";
import RunSteps from "./RunSteps.vue";

const props = defineProps<{ flow: FlowDef; run: Run; tasks: Task[] }>();
const graph = computed(() => buildGraph(props.flow, props.run, props.tasks));
const stats = computed(() => runStats(props.run, props.tasks));
const log = computed(() => logLines(props.tasks).slice(-6));
const selected = ref("");
const chosen = computed(() => props.tasks.filter((t) => t.node_id === selected.value));
const pick = (id: string): void => void (selected.value = selected.value === id ? "" : id);
const label = (c: { title: string; status: { label: string }; runs: number }): string => `${c.title}: ${c.status.label}${c.runs > 1 ? `, ran ${c.runs} times` : ""}`;
/** Particles ride the edges that carry work; a finished edge keeps one slow spark so the picture stays alive. */
const sparks = (e: GEdge): number => (e.state === "active" ? 3 : e.state === "done" && !e.loop ? 1 : 0);
const end = computed(() => graph.value.end);
const headline = computed(() => (end.value.status.label === "Done" ? "RUN COMPLETE" : end.value.status.label === "Waiting" ? "RUN IN PROGRESS" : `RUN ${end.value.status.label.toUpperCase()}`));
</script>

<template>
  <div class="mesh" :class="`mesh-${end.status.tone}`">
    <div class="mesh-head">
      <span class="mesh-title"><span class="mesh-dot" /> {{ run.name }}</span>
      <span class="mesh-live" v-if="run.status === 'executing'">● LIVE</span>
      <span class="mesh-meta">{{ flow.metadata.name }} · {{ stats.rounds }} round{{ stats.rounds === 1 ? "" : "s" }}</span>
    </div>

    <div class="graph-scroll">
      <svg class="graph-svg" :viewBox="`0 0 ${graph.width} ${graph.height}`" :width="graph.width" :height="graph.height" role="group" :aria-label="`Flow of ${run.name}`">
        <defs>
          <pattern id="mesh-dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="1" class="mesh-dot-grid" /></pattern>
          <linearGradient id="grad-done" gradientUnits="userSpaceOnUse" x1="0" y1="0" :x2="graph.width" y2="0"><stop offset="0" class="stop-a" /><stop offset="1" class="stop-b" /></linearGradient>
          <linearGradient id="grad-active" gradientUnits="userSpaceOnUse" x1="0" y1="0" :x2="graph.width" y2="0"><stop offset="0" class="stop-c" /><stop offset="1" class="stop-d" /></linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#mesh-dots)" />

        <g v-for="g in graph.groups" :key="g.id" class="ggroup">
          <rect :x="g.x" :y="g.y" :width="g.w" :height="g.h" rx="16" class="ggroup-box" />
          <text :x="g.x + 16" :y="g.y + 20" class="gtext glabel">{{ g.title.toUpperCase() }}</text>
          <text :x="g.x + g.w - 16" :y="g.y + 20" class="gtext gmuted gright gsmall gmono">{{ g.round }}</text>
          <text :x="g.x + g.w / 2" :y="g.y + g.h - 8" class="gtext gmono gmuted gmid gsmall">↻ until {{ g.until }}</text>
        </g>

        <g v-for="e in graph.feeds" :key="e.id" class="gedge" :class="`edge-${e.state}`">
          <path :id="`p-${e.id}`" :d="e.d" class="gedge-line" />
          <circle v-for="n in sparks(e)" :key="n" r="2.6" class="gspark"><animateMotion :dur="e.state === 'active' ? '1.4s' : '3.2s'" :begin="`${(n - 1) * 0.5}s`" repeatCount="indefinite"><mpath :href="`#p-${e.id}`" /></animateMotion></circle>
        </g>
        <g v-for="i in graph.inputs" :key="i.id" class="ginput">
          <rect :x="i.x" :y="i.y" :width="i.w" :height="i.h" rx="6" class="ginput-box" />
          <text :x="i.x + i.w / 2" :y="i.y + i.h / 2 + 4" class="gtext gmono gmid gsmall">{{ i.label }}</text>
        </g>

        <g v-for="e in graph.edges" :key="e.id" class="gedge" :class="[`edge-${e.state}`, { 'edge-loop': e.loop }]">
          <path :id="`p-${e.id}`" :d="e.d" class="gedge-line" />
          <path v-if="!e.loop" :d="e.head" class="gedge-head" />
          <circle v-for="n in sparks(e)" :key="n" r="2.6" class="gspark"><animateMotion :dur="e.state === 'active' ? '1.2s' : '3.2s'" :begin="`${(n - 1) * 0.4}s`" repeatCount="indefinite"><mpath :href="`#p-${e.id}`" /></animateMotion></circle>
        </g>

        <g class="ghub" :class="{ 'hub-live': run.status === 'executing' }">
          <circle :cx="graph.hub.cx" :cy="graph.hub.cy" :r="graph.hub.r + 8" class="ghub-halo" />
          <circle :cx="graph.hub.cx" :cy="graph.hub.cy" :r="graph.hub.r" class="gcircle" />
          <image href="/manta-logo.svg" :x="graph.hub.cx - 20" :y="graph.hub.cy - 13" width="40" height="27" alt="" />
          <text :x="graph.hub.cx" :y="graph.hub.cy + graph.hub.r + 22" class="gtext gmuted gmid gsmall gmono">{{ graph.hub.label.toUpperCase() }}</text>
        </g>

        <g
          v-for="c in graph.cards"
          :key="c.id"
          class="gnode"
          :class="[`tone-${c.status.tone}`, `glyph-${c.glyph}`, { picked: selected === c.id }]"
          :transform="`translate(${c.x} ${c.y})`"
          role="button"
          tabindex="0"
          :aria-pressed="selected === c.id"
          :aria-label="label(c)"
          @click="pick(c.id)"
          @keydown.enter.prevent="pick(c.id)"
          @keydown.space.prevent="pick(c.id)"
        >
          <rect :width="CARD_W" :height="CARD_H" rx="14" class="gbox" />
          <rect x="12" y="12" width="30" height="30" rx="9" class="gtile" />
          <g class="gglyph" transform="translate(17 17)">
            <template v-if="c.glyph === 'agent'"><rect x="2" y="6" width="16" height="11" rx="3.5" /><circle cx="7.5" cy="11.5" r="1" /><circle cx="12.5" cy="11.5" r="1" /><path d="M10 6V2.5" /></template>
            <template v-else-if="c.glyph === 'action'"><circle cx="10" cy="10" r="8" /><path d="M6.5 10.5l2.5 2.5 4.5-5" /></template>
            <path v-else d="M10 1.5l8.5 8.5-8.5 8.5L1.5 10z" />
          </g>
          <text x="52" y="31" class="gtext gtitle">{{ c.title }}</text>
          <text v-if="c.runs > 1" :x="CARD_W - 14" y="31" class="gtext gmuted gright gsmall gmono">×{{ c.runs }}</text>
          <text x="52" y="47" class="gtext gmuted gsmall gmono">{{ c.sub }}</text>
          <text x="14" y="72" class="gtext gstatus">{{ c.status.icon }} {{ c.status.label }}</text>
          <text v-if="c.activity" x="14" y="86" class="gtext gmuted gsmall gmono">{{ c.activity }}</text>
        </g>

        <g class="gend" :class="`tone-${end.status.tone}`">
          <circle :cx="end.cx" :cy="end.cy" :r="end.r + 8" class="gend-halo" />
          <circle :cx="end.cx" :cy="end.cy" :r="end.r" class="gcircle gcircle-end" />
          <text :x="end.cx" :y="end.cy + 7" class="gtext gmid gend-icon">{{ end.status.icon }}</text>
          <text :x="end.cx" :y="end.cy + end.r + 22" class="gtext gmid glabel">{{ end.status.label }}</text>
          <text v-if="end.sub" :x="end.cx" :y="end.cy + end.r + 38" class="gtext gmuted gsmall gmid gmono">{{ end.sub }}</text>
        </g>
      </svg>
    </div>

    <div class="mesh-summary">
      <div class="tile tile-main"><span class="tile-k">{{ headline }}</span><span class="tile-v">{{ stats.files }} file{{ stats.files === 1 ? "" : "s" }}</span></div>
      <div class="tile"><span class="tile-k">ROUNDS</span><span class="tile-v">{{ stats.rounds }}</span></div>
      <div class="tile" :class="`checks-${stats.checks.replace(' ', '-')}`"><span class="tile-k">CHECKS</span><span class="tile-v">{{ stats.checks }}</span></div>
      <div class="tile"><span class="tile-k">COST</span><span class="tile-v">{{ money(stats.cost) }}<span class="tile-of"> / {{ money(run.budget) }}</span></span></div>
    </div>

    <ol v-if="log.length" class="mesh-log" aria-label="Latest events">
      <li v-for="l in log" :key="l.id" :class="`tone-${l.tone}`"><span class="log-at">{{ l.at }}</span><span class="log-node">{{ l.node }}</span><span class="log-text">{{ l.text }}</span></li>
    </ol>

    <div v-if="selected" class="graph-detail">
      <h3>{{ selected.replace(/_/g, " ") }}</h3>
      <RunSteps :tasks="chosen" />
    </div>
  </div>
</template>
