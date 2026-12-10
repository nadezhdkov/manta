<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Api, ApiError } from "../api/client.ts";
import type { FileEntry } from "../api/types.ts";
import { baseName, closeTab, isDirty, labels, openTab, saveProblem, tabFrom, type Tab } from "../lib/editor-tabs.ts";
import { treeRows } from "../lib/editor-tree.ts";
import { languageOf } from "../lib/editor-lang.ts";
import { session } from "../state.ts";
import CodeEditor from "./CodeEditor.vue";

/**
 * Manta's own editor: a file tree, tabs and CodeMirror, on the workspace's files through the Core API (the same routes as the
 * phone's Files screen, so the same limits and rules: 256 KiB, no secret files, nothing while an agent holds the workspace).
 * It works wherever Manta does, including Windows without WSL and a phone, which VS Code in the browser does not.
 */
const props = defineProps<{ workspaceId: string }>();

const listings = ref(new Map<string, FileEntry[]>());
const open = ref(new Set<string>());
const tabs = ref<Tab[]>([]);
const current = ref<string | null>(null);
const problem = ref("");
const note = ref("");
const saving = ref(false);
const treeOn = ref(true);

const rows = computed(() => treeRows(listings.value, open.value));
const tab = computed(() => tabs.value.find((t) => t.path === current.value) ?? null);
const names = computed(() => labels(tabs.value));
const readonly = computed(() => !session.edit || !tab.value || tab.value.truncated || tab.value.holder === "agent");
const why = computed(() =>
  !tab.value ? "" : tab.value.truncated ? "Long file: only the start is shown, so it cannot be saved here."
  : tab.value.holder === "agent" ? "An agent holds this workspace: read only. Take the run over from the agents panel to edit."
  : !session.edit ? "Read only: the owner has not allowed file edits for this device." : "");
const language = computed(() => (tab.value ? (languageOf(tab.value.path) ?? "text") : ""));

const failure = (e: unknown): string => (e instanceof ApiError ? saveProblem(e.code, e.message) : e instanceof Error ? e.message : "something went wrong");

async function list(dir: string): Promise<void> {
  try {
    const out = await Api.files(props.workspaceId, dir);
    listings.value = new Map(listings.value).set(dir, out.entries);
  } catch (e) {
    problem.value = failure(e);
  }
}

async function toggle(path: string): Promise<void> {
  const next = new Set(open.value);
  if (next.has(path)) next.delete(path);
  else {
    next.add(path);
    if (!listings.value.has(path)) await list(path);
  }
  open.value = next;
}

async function openFile(path: string): Promise<void> {
  problem.value = "";
  note.value = "";
  if (tabs.value.some((t) => t.path === path)) return void (current.value = path);
  try {
    tabs.value = openTab(tabs.value, tabFrom(await Api.file(props.workspaceId, path)));
    current.value = path;
  } catch (e) {
    problem.value = failure(e);
  }
}

async function pick(r: { path: string; kind: FileEntry["kind"]; hidden: boolean }): Promise<void> {
  if (r.kind === "dir") return void (await toggle(r.path));
  if (r.kind === "file" && !r.hidden) await openFile(r.path);
}

function edited(text: string): void {
  const t = tab.value;
  if (t) t.text = text;
  note.value = "";
}

async function save(): Promise<void> {
  const t = tab.value;
  if (!t || readonly.value || saving.value || !isDirty(t)) return;
  saving.value = true;
  problem.value = "";
  try {
    const sent = t.text;
    const out = await Api.saveFile(props.workspaceId, { path: t.path, text: sent, version: t.version });
    t.saved = sent;
    t.version = out.version;
    note.value = `Saved ${baseName(t.path)}.`;
  } catch (e) {
    problem.value = failure(e);
  } finally {
    saving.value = false;
  }
}

/** Throws away what is in the tab and reads the file again (after "changed on disk"). */
async function reload(): Promise<void> {
  const t = tab.value;
  if (!t) return;
  try {
    const fresh = tabFrom(await Api.file(props.workspaceId, t.path));
    Object.assign(t, fresh);
    problem.value = "";
    note.value = `Reloaded ${baseName(t.path)} from disk.`;
  } catch (e) {
    problem.value = failure(e);
  }
}

function close(path: string): void {
  const t = tabs.value.find((x) => x.path === path);
  if (t && isDirty(t) && !window.confirm(`Close ${baseName(path)} and lose its unsaved changes?`)) return;
  const next = closeTab(tabs.value, path, current.value);
  tabs.value = next.tabs;
  current.value = next.current;
  problem.value = "";
}

async function refreshTree(): Promise<void> {
  for (const dir of ["", ...open.value]) await list(dir);
}

/** When the window is back in front, files an agent changed meanwhile are read again, unless there are unsaved edits in them. */
async function refreshClean(): Promise<void> {
  for (const t of tabs.value) {
    if (isDirty(t)) continue;
    try {
      const fresh = await Api.file(props.workspaceId, t.path);
      if (fresh.version !== t.version) Object.assign(t, tabFrom(fresh));
    } catch {
      /* the file may be gone; the tab keeps what it has */
    }
  }
}
const onFocus = (): void => void (refreshTree(), refreshClean());

onMounted(() => {
  void list("");
  window.addEventListener("focus", onFocus);
});
onBeforeUnmount(() => window.removeEventListener("focus", onFocus));
watch(() => props.workspaceId, () => {
  listings.value = new Map();
  open.value = new Set();
  tabs.value = [];
  current.value = null;
  problem.value = "";
  void list("");
});
</script>

<template>
  <div class="own-editor" :class="{ 'tree-off': !treeOn }">
    <aside v-if="treeOn" class="oe-tree" aria-label="Files">
      <div class="oe-tree-head">
        <span class="muted small">Files</span>
        <button type="button" class="link" title="Read the folders again" @click="refreshTree">Refresh</button>
      </div>
      <ul role="tree">
        <li v-for="r in rows" :key="r.path" role="treeitem" :aria-expanded="r.kind === 'dir' ? r.open : undefined">
          <button type="button" class="oe-row" :class="{ on: r.path === current, dim: r.hidden || r.kind === 'link' }" :data-depth="Math.min(r.depth, 8)" :disabled="r.kind === 'link' || r.hidden" :title="r.hidden ? 'Hidden: looks like a secret' : r.path" @click="pick(r)">
            <span class="oe-twist" aria-hidden="true">{{ r.kind === "dir" ? (r.open ? "▾" : "▸") : "" }}</span>{{ r.name }}
          </button>
        </li>
      </ul>
    </aside>

    <section class="oe-main" aria-label="Editor">
      <div class="oe-tabs" role="tablist" aria-label="Open files">
        <button type="button" class="oe-toggle" :aria-pressed="treeOn" :title="treeOn ? 'Hide the file tree' : 'Show the file tree'" @click="treeOn = !treeOn">Files</button>
        <span v-for="t in tabs" :key="t.path" class="oe-tab" :class="{ on: t.path === current }" role="presentation">
          <button type="button" role="tab" :aria-selected="t.path === current" :title="t.path" @click="current = t.path">{{ names.get(t.path) }}<span v-if="isDirty(t)" class="oe-dot" role="img" aria-label="unsaved changes">●</span></button>
          <button type="button" class="oe-x" :aria-label="`Close ${baseName(t.path)}`" @click="close(t.path)">×</button>
        </span>
      </div>
      <p v-if="problem" class="error oe-msg" role="alert">{{ problem }} <button v-if="tab && problem.startsWith('This file changed')" type="button" class="link" @click="reload">Reload from disk</button></p>
      <div class="oe-body">
        <CodeEditor v-if="tab" :model-value="tab.text" :path="tab.path" :readonly="readonly" :label="`Editing ${tab.path}`" @update:model-value="edited" @save="save" />
        <p v-else class="muted pad" role="status">Pick a file on the left to open it.</p>
      </div>
      <div v-if="tab" class="oe-status muted small">
        <span>{{ tab.path }}</span><span>{{ language }}</span>
        <span v-if="why">{{ why }}</span><span v-else-if="note" role="status">{{ note }}</span>
        <button v-if="!readonly" type="button" class="primary" :disabled="saving || !isDirty(tab)" @click="save">{{ saving ? "Saving…" : "Save" }} <kbd>Ctrl S</kbd></button>
      </div>
    </section>
  </div>
</template>
