<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Api, ApiError } from "../api/client.ts";
import type { FlowListItem, FlowProblem, StudioListItem } from "../api/types.ts";
import CodeEditor from "../components/CodeEditor.vue";
import { nameProblem, renamed } from "../lib/flow-studio.ts";
import { session } from "../state.ts";

/**
 * Flow Studio, step 3 (ADR 0015): the owner's Flows as YAML text. The daemon checks the text (`/api/flows/validate`) and keeps
 * drafts and versions; this page only presents them. Built-in Flows are read-only here and can be copied under a new name.
 */
type Open =
  | { kind: "builtin"; name: string }
  | { kind: "studio"; name: string; latestVersion: number | null }
  | { kind: "new"; name: string };

const isOwner = computed(() => session.role === "owner");
const builtins = ref<FlowListItem[]>([]);
const studio = ref<StudioListItem[]>([]);
const loaded = ref(false);
const problem = ref("");
const notice = ref("");

const open = ref<Open | null>(null);
const text = ref("");
/** The text as last saved or loaded, to know whether there is anything to save. */
const saved = ref("");
/** The draft revision this text started from; 0 when there is no draft yet. */
const revision = ref(0);
const hasDraft = ref(false);
const stale = ref(false);
const busy = ref(false);

const problems = ref<FlowProblem[]>([]);
const checked = ref(false);
const reveal = ref<{ path: string; line: number; n: number } | undefined>();

const newName = ref("");
const newFrom = ref("task");
const taken = computed(() => [...builtins.value.map((f) => f.name), ...studio.value.map((f) => f.name)]);
const nameError = computed(() => (newName.value ? nameProblem(newName.value, taken.value) : ""));

const readonly = computed(() => !isOwner.value || open.value?.kind === "builtin");
const dirty = computed(() => text.value !== saved.value);
const errors = computed(() => problems.value.filter((p) => p.severity === "error"));
const canPublish = computed(() => isOwner.value && open.value?.kind !== "builtin" && !!open.value && checked.value && !errors.value.length && !stale.value && (hasDraft.value || dirty.value));

const message = (e: unknown, fallback: string): string => (e instanceof Error ? e.message : fallback);

async function load(): Promise<void> {
  try {
    const [flows, mine] = await Promise.all([Api.flows(), isOwner.value ? Api.studioFlows() : Promise.resolve([])]);
    builtins.value = flows.filter((f) => f.source === "builtin");
    studio.value = mine;
    problem.value = "";
  } catch (e) {
    problem.value = message(e, "could not load the Flows");
  } finally {
    loaded.value = true;
  }
}

function show(next: Open, yaml: string, rev: number, draft: boolean): void {
  open.value = next;
  text.value = yaml;
  saved.value = yaml;
  revision.value = rev;
  hasDraft.value = draft;
  stale.value = false;
  notice.value = "";
  problems.value = [];
  checked.value = false;
  void check();
}

async function openBuiltin(name: string): Promise<void> {
  try {
    show({ kind: "builtin", name }, (await Api.flowSource(name)).yaml, 0, false);
  } catch (e) {
    problem.value = message(e, "could not open the Flow");
  }
}

async function openStudio(name: string): Promise<void> {
  try {
    const f = await Api.studioFlow(name);
    const yaml = f.draft?.yaml ?? f.latest?.yaml ?? "";
    show({ kind: "studio", name, latestVersion: f.latest?.version ?? null }, yaml, f.draft?.revision ?? 0, !!f.draft);
  } catch (e) {
    problem.value = message(e, "could not open the Flow");
  }
}

async function createNew(): Promise<void> {
  const name = newName.value.trim();
  if (!name || nameProblem(name, taken.value)) return;
  try {
    const source = await Api.flowSource(newFrom.value);
    const yaml = renamed(source.yaml, name);
    if (yaml === undefined) throw new Error(`${newFrom.value} has no metadata.name line to rename`);
    show({ kind: "new", name }, yaml, 0, false);
    saved.value = ""; // nothing saved yet: Save draft is offered at once
    newName.value = "";
  } catch (e) {
    problem.value = message(e, "could not start the Flow");
  }
}

// The daemon checks the text a moment after the last key; an older answer never replaces a newer one.
let timer: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
async function check(): Promise<void> {
  const mine = ++sequence;
  const yaml = text.value;
  try {
    const result = await Api.validateFlow(yaml);
    if (mine !== sequence) return;
    problems.value = result.problems;
    checked.value = true;
  } catch (e) {
    if (mine !== sequence) return;
    checked.value = false;
    problems.value = [{ severity: "error", message: message(e, "could not check the Flow") }];
  }
}
watch(text, () => {
  clearTimeout(timer);
  checked.value = false;
  timer = setTimeout(() => void check(), 400);
});
onBeforeUnmount(() => clearTimeout(timer));

function goTo(p: FlowProblem): void {
  if (p.line) reveal.value = { path: "flow.yaml", line: p.line, n: (reveal.value?.n ?? 0) + 1 };
}

async function run(what: () => Promise<void>, fallback: string): Promise<void> {
  busy.value = true;
  problem.value = "";
  try {
    await what();
  } catch (e) {
    if (e instanceof ApiError && e.code === "stale_revision") stale.value = true;
    problem.value = message(e, fallback);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<boolean> {
  const o = open.value;
  if (!o || readonly.value) return false;
  let ok = false;
  await run(async () => {
    const draft = await Api.saveDraft(o.name, text.value, revision.value);
    revision.value = draft.revision;
    saved.value = text.value;
    hasDraft.value = true;
    if (o.kind === "new") open.value = { kind: "studio", name: o.name, latestVersion: null };
    notice.value = `Draft saved (revision ${draft.revision}).`;
    ok = true;
    await load();
  }, "could not save the draft");
  return ok;
}

async function publish(): Promise<void> {
  const o = open.value;
  if (!o || !canPublish.value) return;
  if (!window.confirm(`Publish “${o.name}”? New runs will use it; runs already started keep the version they have.`)) return;
  if (dirty.value || !hasDraft.value) if (!(await save())) return;
  await run(async () => {
    const done = await Api.publishFlow(o.name, revision.value);
    notice.value = `Published “${o.name}” as version ${done.version}. Start a run with it from Home.`;
    await load();
    await openStudio(o.name);
    notice.value = `Published “${o.name}” as version ${done.version}. Start a run with it from Home.`;
  }, "could not publish");
}

async function discard(): Promise<void> {
  const o = open.value;
  if (!o || !hasDraft.value || !window.confirm("Throw away this draft?")) return;
  await run(async () => {
    await Api.discardDraft(o.name, revision.value);
    await load();
    const left = studio.value.find((f) => f.name === o.name);
    if (left) await openStudio(o.name);
    else open.value = null;
  }, "could not discard the draft");
}

async function reload(): Promise<void> {
  if (open.value && open.value.kind !== "builtin") await openStudio(open.value.name);
}

const status = computed(() => {
  const o = open.value;
  if (!o) return "";
  if (o.kind === "builtin") return "Built in: read only. Make a copy to change it.";
  if (o.kind === "new") return "New Flow: not saved yet.";
  const published = o.latestVersion ? `published v${o.latestVersion}` : "not published";
  return hasDraft.value ? `${published}, draft revision ${revision.value}${dirty.value ? " (unsaved changes)" : ""}` : `${published}, no draft${dirty.value ? " (unsaved changes)" : ""}`;
});

onMounted(() => void load());
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>
  <p v-if="loaded && !isOwner" class="muted">Flows are written at a computer. This phone can only read them.</p>

  <div class="studio">
    <section class="card studio-list" aria-label="Flows">
      <h2>Flows</h2>
      <h3 class="small muted">Yours</h3>
      <p v-if="loaded && !studio.length" class="muted small">None yet.</p>
      <ul class="list">
        <li v-for="f in studio" :key="f.name">
          <button type="button" class="row plain" :aria-current="open?.name === f.name && open?.kind !== 'builtin'" @click="openStudio(f.name)">
            <span class="row-main"><strong>{{ f.name }}</strong><span class="muted small">{{ f.latest_version ? `v${f.latest_version}` : "not published" }}<template v-if="f.draft"> · draft {{ f.draft.revision }}</template></span></span>
          </button>
        </li>
      </ul>
      <h3 class="small muted">Built in</h3>
      <ul class="list">
        <li v-for="f in builtins" :key="f.name">
          <button type="button" class="row plain" :aria-current="open?.name === f.name && open?.kind === 'builtin'" @click="openBuiltin(f.name)">
            <span class="row-main"><strong>{{ f.name }}</strong><span class="muted small">{{ f.description }}</span></span>
          </button>
        </li>
      </ul>
      <form v-if="isOwner" class="new" @submit.prevent="createNew">
        <h3 class="small muted">New Flow</h3>
        <label class="small" for="flow-new-name">Name</label>
        <input id="flow-new-name" v-model="newName" autocomplete="off" spellcheck="false" placeholder="my-flow" :aria-invalid="!!nameError" />
        <label class="small" for="flow-new-from">Start from</label>
        <select id="flow-new-from" v-model="newFrom">
          <option v-for="f in [...builtins, ...studio.filter((s) => s.latest_version).map((s) => ({ name: s.name }))]" :key="f.name" :value="f.name">{{ f.name }}</option>
        </select>
        <p v-if="nameError" class="error small" role="alert">{{ nameError }}</p>
        <button class="primary" type="submit" :disabled="!newName || !!nameError">Create</button>
      </form>
    </section>

    <section class="card studio-edit" aria-label="Editor">
      <template v-if="open">
        <h2>{{ open.name }}</h2>
        <p class="muted small" role="status">{{ status }}</p>
        <div v-if="isOwner || open.kind === 'builtin'" class="actions">
          <template v-if="open.kind === 'builtin'">
            <span class="muted small">Use “New Flow” on the left, starting from {{ open.name }}, to make a copy.</span>
          </template>
          <template v-else-if="isOwner">
            <button type="button" :disabled="busy || !dirty || stale" @click="save">Save draft</button>
            <button class="primary" type="button" :disabled="busy || !canPublish" :title="errors.length ? 'Fix the problems first' : ''" @click="publish">Publish</button>
            <button v-if="hasDraft" class="danger" type="button" :disabled="busy || stale" @click="discard">Discard draft</button>
          </template>
        </div>
        <p v-if="stale" class="error" role="alert">This draft changed somewhere else (another tab). <button type="button" @click="reload">Reload it</button> (your unsaved text here is lost).</p>
        <p v-if="notice" class="muted" role="status">{{ notice }}</p>
        <div class="editor-box">
          <CodeEditor v-model="text" path="flow.yaml" :readonly="readonly" :reveal="reveal" label="Flow YAML" />
        </div>
        <div class="problems" aria-live="polite">
          <h3 class="small">{{ !checked ? "Checking…" : errors.length ? `${errors.length} problem${errors.length === 1 ? "" : "s"}` : "No problems" }}</h3>
          <ul class="list">
            <li v-for="(p, i) in problems" :key="i" :class="p.severity">
              <button type="button" class="row plain" :disabled="!p.line" @click="goTo(p)">
                <span class="row-main"><span><strong>{{ p.severity }}</strong><template v-if="p.line"> · line {{ p.line }}</template><template v-if="p.node"> · {{ p.node }}</template></span><span>{{ p.message }}</span></span>
              </button>
            </li>
          </ul>
        </div>
      </template>
      <p v-else class="muted">Pick a Flow to read it{{ isOwner ? ", or make a new one" : "" }}.</p>
    </section>
  </div>
</template>

<style scoped>
.studio { display: grid; grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr); gap: 1rem; align-items: start; }
@media (max-width: 767px) { .studio { grid-template-columns: 1fr; } }
.studio h3 { margin: 0.75rem 0 0.25rem; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin: 0.5rem 0; }
.actions .danger { margin-top: 0; }
.editor-box { height: 28rem; border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
.new { display: grid; gap: 0.35rem; }
.problems li.error strong { color: var(--danger); }
button.row { width: 100%; text-align: left; background: none; border: 0; cursor: pointer; }
button.row[aria-current="true"] { background: var(--raised); }
</style>
