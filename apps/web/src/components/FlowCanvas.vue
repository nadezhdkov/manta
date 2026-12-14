<script setup lang="ts">
import { computed, ref } from "vue";
import type { FlowCatalog, FlowDef, FlowEdit, FlowEditField, FlowNodeDef, FlowProblem } from "../api/types.ts";
import { H, W, buildCanvas, chainIds } from "../lib/flow-canvas.ts";

/**
 * The Flow as a picture (Flow Studio, ADR 0015). It holds no logic of its own: a gesture is sent up as an edit, the daemon applies
 * it to the YAML text, and the text is what the page keeps. What this draws always comes from the text that last checked.
 */
const props = defineProps<{ flow: FlowDef; problems: FlowProblem[]; catalog: FlowCatalog; selected: string; readonly: boolean; busy: boolean }>();
const emit = defineEmits<{ select: [id: string]; edit: [edit: FlowEdit]; reveal: [line: number] }>();

const graph = computed(() => buildCanvas(props.flow, props.problems));
const flat = computed(() => props.flow.nodes.flatMap((n) => [n, ...(n.body ?? [])]));
const node = computed<FlowNodeDef | undefined>(() => flat.value.find((n) => n.id === props.selected));
const order = computed(() => chainIds(props.flow));
const topIndex = computed(() => order.value.indexOf(props.selected));
/** Where a new step goes: after the selected top-level node, after the loop that holds the selected step, or at the end. */
const after = computed<string | null>(() => {
  if (!props.selected) return null;
  if (order.value.includes(props.selected)) return props.selected;
  return props.flow.nodes.find((n) => n.body?.some((b) => b.id === props.selected))?.id ?? null;
});
const mine = computed(() => props.problems.filter((p) => p.node === props.selected));
const profiles = computed(() => {
  const list = props.catalog.profiles ?? [];
  const cur = node.value?.profile;
  return cur && !list.includes(cur) ? [cur, ...list] : list;
});
/** Shown as text: in a template `${{ … }}` would be read as an interpolation. */
const example = "${{ params.max_fix_iterations }}";
const newType = ref<"agent" | "action" | "human">("agent");

const label = (c: { title: string; sub: string; problem: string }): string => `${c.title}, ${c.sub}${c.problem ? `, has ${c.problem === "error" ? "a problem" : "a warning"}` : ""}`;
const set = (field: FlowEditField, value: string): void => {
  if (!node.value || props.readonly) return;
  emit("edit", { op: "set", node: node.value.id, field, value: value === "" ? null : value });
};
const setNumber = (e: Event): void => set("max_iterations", (e.target as HTMLInputElement).value);
const field = (e: Event): string => (e.target as HTMLInputElement).value;
const pick = (id: string): void => emit("select", props.selected === id ? "" : id);
const has = (n: FlowNodeDef | undefined, f: FlowEditField): boolean =>
  !!n && ({ agent: ["profile"], action: ["uses"], human: ["instructions"], loop: ["until", "max_iterations"] } as Record<string, string[]>)[n.type]?.includes(f) === true;
</script>

<template>
  <div class="canvas">
    <div class="canvas-scroll">
      <svg :width="graph.width" :height="graph.height" :viewBox="`0 0 ${graph.width} ${graph.height}`" role="group" aria-label="The Flow as a picture">
        <defs>
          <marker id="canvas-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" class="arrow-head" /></marker>
        </defs>
        <g v-for="g in graph.groups" :key="g.id" :class="['box', { picked: selected === g.id }, g.problem]">
          <rect :x="g.x" :y="g.y" :width="g.w" :height="g.h" rx="10" />
          <g class="hit" tabindex="0" role="button" :aria-pressed="selected === g.id" :aria-label="`Loop ${g.title}, ${g.sub}`" @click="pick(g.id)" @keydown.enter.prevent="pick(g.id)" @keydown.space.prevent="pick(g.id)">
            <rect :x="g.x" :y="g.y" :width="g.w" height="24" fill="transparent" />
            <text :x="g.x + 12" :y="g.y + 16" class="box-title">{{ g.title }} <tspan class="box-sub">· {{ g.sub }}</tspan></text>
          </g>
        </g>
        <line v-for="a in graph.arrows" :key="a.id" :x1="a.x1 + 2" :y1="a.y" :x2="a.x2 - 2" :y2="a.y" class="arrow" marker-end="url(#canvas-arrow)" />
        <g v-for="c in graph.cards" :key="c.id" :class="['card', c.type, { picked: selected === c.id, loop: c.inLoop }, c.problem]" tabindex="0" role="button" :aria-pressed="selected === c.id" :aria-label="label(c)" @click="pick(c.id)" @keydown.enter.prevent="pick(c.id)" @keydown.space.prevent="pick(c.id)">
          <rect :x="c.x" :y="c.y" :width="W" :height="H" rx="8" />
          <text :x="c.x + 12" :y="c.y + 26" class="card-title">{{ c.title }}</text>
          <text :x="c.x + 12" :y="c.y + 46" class="card-sub">{{ c.sub }}</text>
          <text v-if="c.conditional" :x="c.x + W - 10" :y="c.y + 18" class="card-flag" text-anchor="end">if</text>
          <circle v-if="c.problem" :cx="c.x + W - 12" :cy="c.y + H - 12" r="5" class="dot" />
        </g>
      </svg>
    </div>

    <div v-if="!readonly" class="canvas-tools">
      <label class="small" for="canvas-new">Add a step</label>
      <select id="canvas-new" v-model="newType" :disabled="busy">
        <option value="agent">agent</option>
        <option value="action">check (action)</option>
        <option value="human">you (human step)</option>
      </select>
      <button type="button" :disabled="busy" @click="emit('edit', { op: 'add', type: newType, after })">{{ after ? `Add after ${after}` : "Add at the end" }}</button>
    </div>

    <div v-if="node" class="props" :aria-label="`Properties of ${node.id}`">
      <h3 class="small">{{ node.id }} <span class="muted">· {{ node.type }}</span></h3>
      <label class="small" :for="`p-name-${node.id}`">Name</label>
      <input :id="`p-name-${node.id}`" :value="node.name ?? ''" :disabled="readonly || busy" placeholder="shown on the card" @change="set('name', field($event))" />
      <template v-if="has(node, 'profile')">
        <label class="small" :for="`p-profile-${node.id}`">Agent profile</label>
        <select :id="`p-profile-${node.id}`" :value="node.profile" :disabled="readonly || busy" @change="set('profile', field($event))">
          <option v-for="p in profiles" :key="p" :value="p">{{ p }}</option>
        </select>
      </template>
      <template v-if="has(node, 'uses')">
        <label class="small" :for="`p-uses-${node.id}`">Does</label>
        <input :id="`p-uses-${node.id}`" :value="node.uses" :disabled="readonly || busy" @change="set('uses', field($event))" />
      </template>
      <template v-if="has(node, 'instructions')">
        <label class="small" :for="`p-ins-${node.id}`">Instructions for you</label>
        <textarea :id="`p-ins-${node.id}`" rows="3" :value="node.instructions ?? ''" :disabled="readonly || busy" @change="set('instructions', field($event))" />
      </template>
      <template v-if="has(node, 'max_iterations')">
        <label class="small" :for="`p-max-${node.id}`">At most (rounds, or an expression such as <code v-text="example" />)</label>
        <input :id="`p-max-${node.id}`" :value="node.max_iterations" :disabled="readonly || busy" @change="setNumber" />
        <label class="small" :for="`p-until-${node.id}`">Repeats until</label>
        <input :id="`p-until-${node.id}`" :value="node.until" :disabled="readonly || busy" @change="set('until', field($event))" />
      </template>
      <label class="small" :for="`p-when-${node.id}`">Only when (optional expression)</label>
      <input :id="`p-when-${node.id}`" :value="node.when ?? ''" :disabled="readonly || busy" placeholder="${{ project.autonomy_level < 3 }}" @change="set('when', field($event))" />

      <div v-if="!readonly" class="props-actions">
        <button v-if="topIndex >= 0" type="button" :disabled="busy || topIndex === 0" @click="emit('edit', { op: 'move', node: node.id, by: -1 })">Move earlier</button>
        <button v-if="topIndex >= 0" type="button" :disabled="busy || topIndex === order.length - 1" @click="emit('edit', { op: 'move', node: node.id, by: 1 })">Move later</button>
        <button type="button" class="danger" :disabled="busy" @click="emit('edit', { op: 'remove', node: node.id })">Remove</button>
      </div>
      <ul v-if="mine.length" class="list">
        <li v-for="(p, i) in mine" :key="i" :class="p.severity">
          <button type="button" class="row plain" :disabled="!p.line" @click="p.line && emit('reveal', p.line)"><span class="row-main"><span><strong>{{ p.severity }}</strong><template v-if="p.line"> · line {{ p.line }}</template></span><span>{{ p.message }}</span></span></button>
        </li>
      </ul>
    </div>
    <p v-else class="muted small">{{ readonly ? "Click a step to see its properties." : "Click a step to edit it here. Every change is written into the YAML below, and nothing else in the text is touched." }}</p>
  </div>
</template>

<style scoped>
.canvas { display: grid; gap: 0.5rem; }
.canvas-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); }
svg { display: block; }
.box rect:first-child { fill: none; stroke: var(--line); stroke-width: 1.5; stroke-dasharray: 5 4; }
.box.picked rect:first-child { stroke: var(--accent, #0f766e); stroke-dasharray: none; }
.box.error rect:first-child { stroke: var(--danger, #b42318); }
.box-title { font-size: 12px; font-weight: 600; fill: var(--text); }
.box-sub { font-weight: 400; fill: var(--muted); }
.hit { cursor: pointer; outline: none; }
.hit:focus-visible rect { stroke: var(--accent, #0f766e); stroke-width: 2; }
.arrow { stroke: var(--muted); stroke-width: 1.5; }
.arrow-head { fill: var(--muted); }
.card { cursor: pointer; outline: none; }
.card rect { fill: var(--surface, #fff); stroke: var(--line); stroke-width: 1.5; }
.card:hover rect { stroke: var(--accent, #0f766e); }
.card:focus-visible rect { stroke: var(--accent, #0f766e); stroke-width: 3; }
.card.picked rect { stroke: var(--accent, #0f766e); stroke-width: 2.5; }
.card.error rect { stroke: var(--danger, #b42318); }
.card.warning rect { stroke: #b7791f; }
.card-title { font-size: 13px; font-weight: 600; fill: var(--text); }
.card-sub { font-size: 11.5px; fill: var(--muted); font-family: ui-monospace, monospace; }
.card-flag { font-size: 10px; fill: var(--muted); font-style: italic; }
.dot { fill: var(--danger, #b42318); }
.card.warning .dot { fill: #b7791f; }
.canvas-tools { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.canvas-tools label { margin: 0; }
.canvas-tools select { width: auto; min-height: 36px; padding: 0.3rem 0.6rem; }
.props { display: grid; gap: 0.25rem; padding: 0.75rem; border: 1px solid var(--line); border-radius: var(--radius); }
.props-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
</style>
