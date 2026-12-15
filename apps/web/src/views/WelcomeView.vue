<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { Api, ApiError } from "../api/client.ts";
import type { AgentHealth, ConnectInfo, DirListing, Project, RepoSuggestion } from "../api/types.ts";
import QrCode from "../components/QrCode.vue";
import { groupByParent, searchProjects } from "../lib/projects.ts";
import { agentRows, dismissWelcome, phoneSteps } from "../lib/welcome.ts";
import { session } from "../state.ts";

const router = useRouter();
const projects = ref<Project[]>([]);
const suggestions = ref<RepoSuggestion[]>([]);
const listing = ref<DirListing | null>(null);
const picking = ref(false);
const agents = ref<AgentHealth[] | null>(null);
const connect = ref<ConnectInfo | null>(null);
const pairing = ref<{ code: string; expires_at: string; link?: string } | null>(null);
const problem = ref("");
const projectProblem = ref("");
const added = ref("");
const busy = ref(false);
const copied = ref("");

const isDevice = computed(() => session.role === "device");
const rows = computed(() => agentRows(agents.value ?? []));
const anyAgent = computed(() => rows.value.some((a) => a.ok));
const steps = computed(() => (connect.value ? phoneSteps(connect.value) : []));
const link = computed(() => pairing.value?.link ?? "");
const expires = computed(() => (pairing.value ? new Date(pairing.value.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""));
const known = computed(() => new Set(projects.value.map((p) => p.path)));
const fresh = computed(() => suggestions.value.filter((s) => !known.value.has(s.path)));
// Many folders can be added at once: tick them (or all of them), then one button adds every one.
const chosen = ref(new Set<string>());
const filter = ref("");
const shownFresh = computed(() => searchProjects(fresh.value, filter.value));
const groups = computed(() => groupByParent(shownFresh.value));
const allShownChosen = computed(() => shownFresh.value.length > 0 && shownFresh.value.every((s) => chosen.value.has(s.path)));
const someShownChosen = computed(() => !allShownChosen.value && shownFresh.value.some((s) => chosen.value.has(s.path)));
const progress = ref("");

const message = (e: unknown, fallback: string): string => (e instanceof ApiError || e instanceof Error ? e.message : fallback);

async function load(): Promise<void> {
  if (isDevice.value) {
    // A paired phone adds projects from what the computer found; the setup of the computer stays at the computer.
    const [p, s] = await Promise.allSettled([Api.projects(), Api.repoSuggestions()]);
    if (p.status === "fulfilled") projects.value = p.value;
    if (s.status === "fulfilled") suggestions.value = s.value;
    if (p.status === "rejected") problem.value = message(p.reason, "could not load");
    if (s.status === "rejected") projectProblem.value = message(s.reason, "could not look for projects on the computer");
    return;
  }
  const [p, s, a, c] = await Promise.allSettled([Api.projects(), Api.repoSuggestions(), Api.agentHealth(), Api.connectInfo()]);
  if (p.status === "fulfilled") projects.value = p.value;
  if (s.status === "fulfilled") suggestions.value = s.value;
  if (a.status === "fulfilled") agents.value = a.value;
  if (c.status === "fulfilled") connect.value = c.value;
  if (p.status === "rejected") problem.value = message(p.reason, "could not load");
}

async function browse(path?: string): Promise<void> {
  projectProblem.value = "";
  try {
    listing.value = await Api.dirs(path);
    picking.value = true;
  } catch (e) {
    projectProblem.value = message(e, "could not open that folder");
  }
}

async function add(path: string): Promise<void> {
  busy.value = true;
  projectProblem.value = "";
  added.value = "";
  try {
    const p = await Api.addProject(path);
    added.value = p.name;
    picking.value = false;
    projects.value = await Api.projects();
  } catch (e) {
    projectProblem.value = e instanceof ApiError && e.code === "invalid_repo" ? "That folder is not a git project yet. Pick the folder that holds your code, or run “git init” inside it first." : message(e, "could not add that folder");
  } finally {
    busy.value = false;
  }
}

function toggle(path: string): void {
  const next = new Set(chosen.value);
  if (!next.delete(path)) next.add(path);
  chosen.value = next;
}
function toggleAll(): void {
  const next = new Set(chosen.value);
  const all = allShownChosen.value;
  for (const s of shownFresh.value) {
    if (all) next.delete(s.path);
    else next.add(s.path);
  }
  chosen.value = next;
}
function toggleGroup(paths: string[]): void {
  const next = new Set(chosen.value);
  const all = paths.every((p) => next.has(p));
  for (const p of paths) {
    if (all) next.delete(p);
    else next.add(p);
  }
  chosen.value = next;
}

/** Adds every ticked folder, one after the other; the ones that fail are named and stay ticked so they can be tried again. */
async function addChosen(): Promise<void> {
  const paths = fresh.value.map((s) => s.path).filter((p) => chosen.value.has(p));
  if (!paths.length) return;
  busy.value = true;
  projectProblem.value = "";
  added.value = "";
  const ok: string[] = [];
  const failed: string[] = [];
  const nameOf = (path: string) => suggestions.value.find((s) => s.path === path)?.name ?? path;
  for (const [i, path] of paths.entries()) {
    progress.value = `Adding ${i + 1} of ${paths.length}…`;
    try {
      ok.push((await Api.addProject(path)).name);
    } catch {
      failed.push(path);
    }
  }
  progress.value = "";
  chosen.value = new Set(failed);
  if (ok.length) added.value = ok.length === 1 ? ok[0]! : `${ok.length} projects`;
  if (failed.length) projectProblem.value = `Could not add: ${failed.map(nameOf).join(", ")}. Check that each is a git project.`;
  try {
    projects.value = await Api.projects();
  } catch (e) {
    projectProblem.value = message(e, "could not load");
  }
  busy.value = false;
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = text;
  } catch {
    copied.value = "";
  }
}

async function recheck(): Promise<void> {
  try {
    connect.value = await Api.connectInfo(true);
    pairing.value = null;
  } catch (e) {
    problem.value = message(e, "could not check");
  }
}

async function makeCode(): Promise<void> {
  busy.value = true;
  try {
    pairing.value = await Api.startPairing();
  } catch (e) {
    problem.value = message(e, "could not make a code");
  } finally {
    busy.value = false;
  }
}

function finish(): void {
  dismissWelcome();
  void router.push({ name: "home" });
}

onMounted(() => void load());
</script>

<template>
  <header class="page-head">
    <h1>Getting started</h1>
    <p class="muted">{{ isDevice ? "Pick the projects Manta works on, from the repositories it found on your computer." : "Three short steps. Only the first one is needed to start." }}</p>
  </header>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>

  <section class="card step" aria-label="Add your first project">
    <h2><span v-if="!isDevice" class="step-no">1</span> {{ isDevice ? "Add projects from your computer" : "Add your first project" }}</h2>
    <p class="muted">A project is a folder with your code, managed by git. Manta works on a copy of it, so your own files stay as they are until you decide.</p>
    <p v-if="added" class="ok-note" role="status">✓ Added “{{ added }}”.</p>
    <ul v-if="projects.length" class="chips" aria-label="Your projects">
      <li v-for="p in projects" :key="p.id" class="chip-static">{{ p.name }}</li>
    </ul>

    <template v-if="fresh.length && !picking">
      <h3>{{ isDevice ? "Found on your computer" : "Found on this computer" }}</h3>
      <div class="checklist" role="group" aria-label="Projects found on this computer">
        <input v-if="fresh.length > 8" v-model="filter" class="checklist-search" type="search" placeholder="Filter by name or folder" aria-label="Filter the folders found" autocomplete="off" spellcheck="false" />
        <label class="check-all">
          <input type="checkbox" :checked="allShownChosen" :indeterminate="someShownChosen" :disabled="busy || !shownFresh.length" @change="toggleAll" />
          <span>{{ allShownChosen ? "Deselect all" : "Select all" }}</span>
          <span class="muted small check-count">{{ chosen.size }} of {{ fresh.length }} selected</span>
        </label>
        <div class="check-scroll">
          <section v-for="g in groups" :key="g.dir" class="check-group" :aria-label="g.dir">
            <button v-if="groups.length > 1" type="button" class="check-folder" :title="g.dir" :disabled="busy" @click="toggleGroup(g.items.map((i) => i.path))">
              📁 {{ g.label }} <span class="muted small">{{ g.items.length }}</span>
            </button>
            <label v-for="s in g.items" :key="s.path" class="check-row" :class="{ on: chosen.has(s.path) }">
              <input type="checkbox" :checked="chosen.has(s.path)" :disabled="busy" @change="toggle(s.path)" />
              <span class="pick-name">{{ s.name }}</span>
              <span class="muted small pick-path">{{ s.path }}</span>
            </label>
          </section>
          <p v-if="!shownFresh.length" class="muted small check-none">Nothing matches “{{ filter }}”.</p>
        </div>
      </div>
      <div class="check-actions">
        <button type="button" class="primary" :disabled="busy || !chosen.size" @click="addChosen">{{ progress || (chosen.size === 1 ? "Add 1 project" : `Add ${chosen.size} projects`) }}</button>
      </div>
    </template>

    <p v-if="isDevice && !fresh.length && suggestions.length" class="muted small">Every repository found on the computer is already a project.</p>
    <p v-if="isDevice" class="muted small">Only repositories Manta found on the computer can be added from a phone. To pick any other folder, use the computer.</p>
    <div v-else-if="!picking">
      <button type="button" @click="browse()">Choose another folder…</button>
    </div>
    <div v-else-if="listing" class="picker" role="group" aria-label="Choose a folder">
      <p class="picker-path"><code>{{ listing.path }}</code></p>
      <div class="picker-actions">
        <button v-if="listing.parent" type="button" @click="browse(listing.parent)">↑ Up</button>
        <button type="button" class="primary" :disabled="busy" @click="add(listing.path)">Use this folder</button>
        <button type="button" @click="picking = false">Cancel</button>
      </div>
      <ul class="pick-list">
        <li v-for="e in listing.entries" :key="e.path">
          <button type="button" class="pick-open" @click="browse(e.path)">📁 {{ e.name }}</button>
          <span v-if="e.repo" class="badge-repo">git project</span>
          <button v-if="e.repo" type="button" :disabled="busy" @click="add(e.path)">Add</button>
        </li>
        <li v-if="!listing.entries.length" class="muted small">No folders here.</li>
      </ul>
      <p v-if="listing.truncated" class="muted small">Only the first folders are shown.</p>
    </div>
    <p v-if="projectProblem" class="error" role="alert">{{ projectProblem }}</p>
  </section>

  <p v-if="isDevice" class="welcome-end"><RouterLink :to="{ name: 'home' }" class="button primary">Back to Manta</RouterLink></p>

  <template v-else>
    <section class="card step" aria-label="Your agents">
      <h2><span class="step-no">2</span> Your agents</h2>
      <p class="muted">Agents are the AI coding tools that do the work. Manta runs the ones installed on this computer.</p>
      <p v-if="!agents" class="muted small" role="status">Looking…</p>
      <ul class="agent-status">
        <li v-for="a in rows" :key="a.id">
          <span class="agent-nm">{{ a.name }}</span>
          <span v-if="a.ok" class="ok-note">✓ Ready <span class="muted small">{{ a.detail }}</span></span>
          <span v-else class="warn-note">Not found</span>
          <div v-if="!a.ok && a.install" class="howto">
            <p class="small">To install it, run this in a terminal:</p>
            <div class="cmd"><code>{{ a.install }}</code><button type="button" @click="copy(a.install)">{{ copied === a.install ? "Copied" : "Copy" }}</button></div>
            <p class="muted small">{{ a.note }}</p>
          </div>
        </li>
      </ul>
      <p v-if="agents && !anyAgent" class="muted small">You need at least one agent to run tasks. Install one above, then reload this page.</p>
    </section>

    <section class="card step" aria-label="Use it from your phone">
      <h2><span class="step-no">3</span> Use it from your phone <span class="muted small">optional</span></h2>
      <p class="muted">Manta works on this computer without this step. To follow your agents from your phone, link it once.</p>
      <template v-if="connect && connect.tailscale === 'ready'">
        <p v-if="connect.restart" class="warn-note" role="status">Restart Manta once so it accepts this address, then come back here.</p>
        <button v-if="!pairing" type="button" class="primary" :disabled="busy" @click="makeCode">Show a code for my phone</button>
        <div v-else class="pairing" role="status">
          <QrCode v-if="link" :text="link" label="QR code that opens Manta on the phone with this pairing code" />
          <p class="small">Point the phone’s camera at the picture. Or open <code>{{ connect.publicUrl }}</code> on the phone and type this code:</p>
          <p class="code" aria-label="Pairing code">{{ pairing.code }}</p>
          <p class="muted small">Works once, until {{ expires }}.</p>
        </div>
      </template>
      <template v-else-if="connect">
        <ol class="phone-steps">
          <li v-for="s in steps" :key="s.title">
            <p><strong>{{ s.title }}</strong></p>
            <div v-if="s.command" class="cmd"><code>{{ s.command }}</code><button type="button" @click="copy(s.command)">{{ copied === s.command ? "Copied" : "Copy" }}</button></div>
            <p class="muted small">{{ s.why }}</p>
          </li>
        </ol>
        <button type="button" @click="recheck">Check again</button>
      </template>
      <p v-else class="muted small" role="status">Looking…</p>
    </section>

    <p class="welcome-end"><button type="button" class="primary" @click="finish">{{ projects.length ? "Done" : "Skip for now" }}</button></p>
  </template>
</template>
