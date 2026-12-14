<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Api } from "../api/client.ts";
import QuotaBar from "../components/QuotaBar.vue";
import type { Run, UsageOverview } from "../api/types.ts";
import { isTerminalRun, money } from "../lib/format.ts";
import { bars, compact, heatCells } from "../lib/overview.ts";
import { onLiveEvent, pending } from "../state.ts";

const usage = ref<UsageOverview | null>(null);
const runs = ref<Run[]>([]);
const loaded = ref(false);
const problem = ref("");
const metric = ref<"tokens" | "cost">("tokens");
const range = ref<7 | 30>(30);

async function load(): Promise<void> {
  try {
    [usage.value, runs.value] = await Promise.all([Api.usage(84), Api.runs()]);
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  } finally {
    loaded.value = true;
  }
}

/** The last `n` days of the fetched window. */
const last = (n: number) => (usage.value?.daily ?? []).slice(-n);
const month = computed(() => {
  const d = last(30);
  const sum = (f: (x: (typeof d)[number]) => number) => d.reduce((n, x) => n + f(x), 0);
  return { tokens_in: sum((x) => x.tokens_in), tokens_out: sum((x) => x.tokens_out), cached: sum((x) => x.cached_tokens), billed: sum((x) => x.billed), plan: sum((x) => x.plan), calls: sum((x) => x.calls) };
});
const monthTokens = computed(() => month.value.tokens_in + month.value.tokens_out);
const split = computed(() => {
  const total = month.value.tokens_in + month.value.tokens_out + month.value.cached || 1;
  return [
    { key: "in", label: "in", n: month.value.tokens_in, w: (month.value.tokens_in / total) * 100 },
    { key: "out", label: "out", n: month.value.tokens_out, w: (month.value.tokens_out / total) * 100 },
    { key: "cached", label: "cached", n: month.value.cached, w: (month.value.cached / total) * 100 },
  ];
});
const working = computed(() => runs.value.filter((r) => !isTerminalRun(r.status) && r.status !== "created").length);
const done = computed(() => runs.value.filter((r) => r.status === "done").length);
const failed = computed(() => runs.value.filter((r) => r.status === "failed").length);

const heat = computed(() => heatCells(usage.value?.daily ?? []));
const busiest = computed(() => [...(usage.value?.daily ?? [])].sort((a, b) => b.calls - a.calls)[0]);
const W = 560, H = 120;
const series = computed(() => last(range.value).map((d) => ({ day: d.day, value: metric.value === "tokens" ? d.tokens_in + d.tokens_out : d.billed + d.plan })));
const chart = computed(() => bars(series.value, W, H));
const seriesMax = computed(() => Math.max(0, ...series.value.map((s) => s.value)));
const label = (n: number): string => (metric.value === "tokens" ? compact(n) : money(n));
const models = computed(() => {
  const m = usage.value?.models ?? [];
  const max = Math.max(1, ...m.map((x) => x.tokens));
  return m.map((x) => ({ ...x, w: Math.max(2, (x.tokens / max) * 100) }));
});

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("run.") && !e.type.startsWith("model.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 500);
});
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <header class="page-head">
    <h1>Overview</h1>
    <p class="muted">What your agents did and what it cost, from the event log.</p>
  </header>
  <QuotaBar class="in-page" />
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>

  <div class="stat-row">
    <section class="card stat" aria-label="Usage">
      <h2>Usage <span class="muted small">last 30 days</span></h2>
      <p class="stat-big">{{ compact(monthTokens) }} <span class="muted small">tokens</span></p>
      <svg class="split" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" :aria-label="`${compact(month.tokens_in)} in, ${compact(month.tokens_out)} out, ${compact(month.cached)} cached`">
        <rect v-for="(s, i) in split" :key="s.key" :class="`seg seg-${s.key}`" :x="split.slice(0, i).reduce((n, p) => n + p.w, 0)" y="0" :width="s.w" height="4" />
      </svg>
      <p class="muted small legend"><span v-for="s in split" :key="s.key"><i :class="`sw sw-${s.key}`"></i>{{ s.label }} {{ compact(s.n) }}</span></p>
    </section>
    <section class="card stat" aria-label="Cost">
      <h2>Cost <span class="muted small">last 30 days</span></h2>
      <p class="stat-big">{{ money(month.billed) }} <span class="muted small">billed</span></p>
      <p class="muted small">{{ money(month.plan) }} more is plan use: API-equivalent, included in a subscription.</p>
      <p class="muted small">{{ month.calls }} model calls</p>
    </section>
    <section class="card stat" aria-label="Runs">
      <h2>Runs <span class="muted small">all time</span></h2>
      <p class="stat-big">{{ runs.length }}</p>
      <p class="muted small">{{ working }} working · {{ pending.length }} waiting for you · {{ done }} done · {{ failed }} failed</p>
    </section>
  </div>

  <section class="card" aria-label="Activity">
    <h2>Activity <span class="muted small">model calls per day, last 12 weeks</span></h2>
    <p v-if="loaded && !usage?.totals.calls" class="muted">No model use recorded yet. Run an agent and it shows up here.</p>
    <div v-else class="heat" role="img" :aria-label="busiest ? `Busiest day ${busiest.day}: ${busiest.calls} calls` : 'No activity'">
      <span v-for="(c, i) in heat" :key="i" class="heat-cell" :class="c ? `lvl-${c.level}` : 'blank'" :title="c ? `${c.day}: ${c.calls} calls` : ''"></span>
    </div>
    <p v-if="busiest && busiest.calls" class="muted small">Busiest: {{ busiest.day }}, {{ busiest.calls }} calls.</p>
  </section>

  <div class="two-col">
    <section class="card" aria-label="Daily use">
      <div class="chart-head">
        <h2>Daily {{ metric }}</h2>
        <span class="seg-ctl" role="group" aria-label="Chart options">
          <button type="button" class="seg-btn" :class="{ on: metric === 'tokens' }" :aria-pressed="metric === 'tokens'" @click="metric = 'tokens'">Tokens</button>
          <button type="button" class="seg-btn" :class="{ on: metric === 'cost' }" :aria-pressed="metric === 'cost'" @click="metric = 'cost'">Cost</button>
          <button type="button" class="seg-btn" :class="{ on: range === 7 }" :aria-pressed="range === 7" @click="range = 7">7 d</button>
          <button type="button" class="seg-btn" :class="{ on: range === 30 }" :aria-pressed="range === 30" @click="range = 30">30 d</button>
        </span>
      </div>
      <svg class="bars" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" role="img" :aria-label="`Daily ${metric}, peak ${label(seriesMax)}`">
        <rect v-for="b in chart" :key="b.day" class="bar" :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="2"><title>{{ b.day }}: {{ label(b.value) }}</title></rect>
      </svg>
      <p class="muted small chart-foot"><span>{{ series[0]?.day }}</span><span>peak {{ label(seriesMax) }}</span><span>{{ series[series.length - 1]?.day }}</span></p>
    </section>
    <section class="card" aria-label="Use by model">
      <h2>By model <span class="muted small">last 12 weeks</span></h2>
      <p v-if="loaded && !models.length" class="muted">Nothing yet.</p>
      <ul class="model-list">
        <li v-for="m in models" :key="m.model">
          <span class="model-name">{{ m.model }}</span>
          <span class="muted small">{{ compact(m.tokens) }} tokens · {{ m.calls }} calls · {{ money(m.billed + m.plan) }}</span>
          <svg class="split" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="seg seg-in" x="0" y="0" :width="m.w" height="4" /></svg>
        </li>
      </ul>
    </section>
  </div>
</template>
