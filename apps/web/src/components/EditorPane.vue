<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Api, ApiError } from "../api/client.ts";
import type { FileCommit, FileDiff, FileEntry } from "../api/types.ts";
import type { OutlineItem } from "../lib/editor-outline.ts";
import type { Problem } from "../lib/editor-problems.ts";
import { changedTree, hasMarks, marksOf, NO_MARKS, type ChangeMarks } from "../lib/editor-diff.ts";
import { badgeOf, crumbsOf } from "../lib/file-badge.ts";
import { baseName, closeTab, dropTabs, isDirty, labels, moveTabs, openTab, saveProblem, tabFrom, type Tab } from "../lib/editor-tabs.ts";
import { makeLspClient } from "../lib/editor-lsp.ts";
import { dropTarget, treeRows } from "../lib/editor-tree.ts";
import { languageOf } from "../lib/editor-lang.ts";
import { onLiveEvent, session } from "../state.ts";
import CodeEditor from "./CodeEditor.vue";
import EditorSearch from "./EditorSearch.vue";
import QuickOpen from "./QuickOpen.vue";

/**
 * Manta's own editor: a file tree, tabs and CodeMirror, on the workspace's files through the Core API (the same routes as the
 * phone's Files screen, so the same limits and rules: 256 KiB, no secret files, nothing while an agent holds the workspace).
 * It works wherever Manta does, including Windows without WSL and a phone, which VS Code in the browser does not.
 */
const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ review: [path: string] }>();

const listings = ref(new Map<string, FileEntry[]>());
const open = ref(new Set<string>());
const tabs = ref<Tab[]>([]);
const current = ref<string | null>(null);
const problem = ref("");
const note = ref("");
const saving = ref(false);
const treeOn = ref(true);
/** The sidebar shows the explorer or the search. */
const side = ref<"files" | "search">("files");
const quick = ref(false);
const reveal = ref<{ path: string; line: number; n: number } | undefined>();
/** Creating, moving and deleting files is the owner's at a computer; the daemon decides, this only hides what would be refused. */
const canManage = computed(() => session.role === "owner");
/** The TypeScript language server of this workspace: the owner at a computer only (the daemon refuses anyone else, and starts it on the first question). */
const lsp = computed(() => (canManage.value ? makeLspClient(Api.lsp, props.workspaceId) : undefined));
const lspNote = ref("");
/** A name being typed: a new file or folder, or the new path of a renamed one. */
const naming = ref<{ mode: "file" | "dir" | "rename"; value: string; from?: string } | null>(null);
/** The folder last clicked in the tree: where a new file goes. */
const focusDir = ref("");
/** The workspace's changes against where it started (the agent's work), drawn inside the code and marked in the tree. */
const diffFiles = ref<FileDiff[]>([]);
const showChanges = ref(true);
const changed = computed(() => changedTree(diffFiles.value));
const fileChange = computed(() => diffFiles.value.find((f) => f.path === current.value));
const marks = computed<ChangeMarks>(() => marksOf(fileChange.value));
/** What the editor is told: nothing while the text has unsaved edits (the marks are for the file on disk), none when switched off. */
const drawn = computed<ChangeMarks | undefined>(() => (!showChanges.value ? NO_MARKS : tab.value && isDirty(tab.value) ? undefined : marks.value));

const rows = computed(() => treeRows(listings.value, open.value));
const tab = computed(() => tabs.value.find((t) => t.path === current.value) ?? null);

// Outline (sent by the editor once the text settles) and Timeline (the file's commits), the two sections under the tree.
const outlineAll = ref<OutlineItem[]>([]);
const outline = computed(() => (tab.value ? outlineAll.value : []));
const problemsAll = ref<Problem[]>([]);
const problems = computed(() => (tab.value && !patch.value ? problemsAll.value : []));
const goToLine = (line: number): void => void (current.value && (reveal.value = { path: current.value, line, n: (reveal.value?.n ?? 0) + 1 }));
const timelineOn = ref(false);
const commits = ref<FileCommit[]>([]);
const commitsMore = ref(false);
const timelineProblem = ref("");
/** A commit's patch for the open file, shown in place of the file until closed. */
const patch = ref<{ path: string; commit: FileCommit; text: string; truncated: boolean } | null>(null);
async function loadTimeline(): Promise<void> {
  const path = current.value;
  commits.value = [];
  timelineProblem.value = "";
  if (!timelineOn.value || !path) return;
  try {
    const out = await Api.history(props.workspaceId, path);
    if (current.value !== path) return;
    commits.value = out.commits;
    commitsMore.value = out.truncated;
  } catch (e) {
    timelineProblem.value = failure(e);
  }
}
/** Puts the file as that commit had it into the editor: an edit like any other (undo works), saved only when the owner saves. */
async function restore(): Promise<void> {
  const p = patch.value;
  const t = tab.value;
  if (!p || !t || readonly.value) return;
  try {
    const out = await Api.commitText(props.workspaceId, p.path, p.commit.hash);
    t.text = out.text;
    patch.value = null;
    problem.value = "";
    note.value = `Brought back ${baseName(p.path)} as of ${p.commit.short}. Save to keep it.`;
  } catch (e) {
    timelineProblem.value = failure(e);
  }
}
async function showCommit(c: FileCommit): Promise<void> {
  const path = current.value;
  if (!path) return;
  try {
    const out = await Api.commitPatch(props.workspaceId, path, c.hash);
    patch.value = { path, commit: c, text: out.patch || "(this commit did not change the text of the file)", truncated: out.truncated };
  } catch (e) {
    timelineProblem.value = failure(e);
  }
}
watch(current, () => ((patch.value = null), void loadTimeline()));
watch(timelineOn, () => void loadTimeline());
const names = computed(() => labels(tabs.value));
const readonly = computed(() => !session.edit || !tab.value || tab.value.truncated || tab.value.holder === "agent");
const why = computed(() =>
  !tab.value ? "" : tab.value.truncated ? "Long file: only the start is shown, so it cannot be saved here."
  : tab.value.holder === "agent" ? "An agent holds this workspace: read only. Take the run over from the agents panel to edit."
  : !session.edit ? "Read only: the owner has not allowed file edits for this device." : "");
const language = computed(() => (tab.value ? (languageOf(tab.value.path) ?? "text") : ""));

const failure = (e: unknown): string => (e instanceof ApiError ? saveProblem(e.code, e.message) : e instanceof Error ? e.message : "something went wrong");

async function loadChanges(): Promise<void> {
  try {
    diffFiles.value = (await Api.diff(props.workspaceId)).files;
  } catch {
    diffFiles.value = []; // no changes to draw is better than an error in the middle of editing
  }
}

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

/** Opens the folders above `path` in the tree, so the file can be seen there. */
async function expandTo(path: string): Promise<void> {
  const next = new Set(open.value);
  const parts = path.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    next.add(dir);
    if (!listings.value.has(dir)) await list(dir);
  }
  open.value = next;
}

async function openAt(path: string, line: number): Promise<void> {
  quick.value = false;
  await expandTo(path);
  await openFile(path);
  if (current.value === path) reveal.value = { path, line, n: (reveal.value?.n ?? 0) + 1 };
}

async function pick(r: { path: string; kind: FileEntry["kind"]; hidden: boolean }): Promise<void> {
  if (r.kind === "dir") return void ((focusDir.value = r.path), await toggle(r.path));
  focusDir.value = r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : "";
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
    void loadChanges();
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
  lsp.value?.close(path);
}

function startNew(mode: "file" | "dir"): void {
  const dir = focusDir.value || (current.value?.includes("/") ? current.value.slice(0, current.value.lastIndexOf("/")) : "");
  side.value = "files";
  treeOn.value = true;
  naming.value = { mode, value: dir ? `${dir}/` : "" };
}
function startRename(path: string): void {
  naming.value = { mode: "rename", value: path, from: path };
}
/** Moves a file or folder in the workspace and brings the open tabs and opened folders along. */
async function applyMove(from: string, to: string): Promise<void> {
  const moved = await Api.moveFile(props.workspaceId, from, to);
  const next = moveTabs(tabs.value, moved.from, moved.to, current.value);
  tabs.value = next.tabs;
  current.value = next.current;
  open.value = new Set([...open.value].map((p) => (p === moved.from || p.startsWith(`${moved.from}/`) ? moved.to + p.slice(moved.from.length) : p)));
  note.value = `Moved to ${moved.to}.`;
}

// Drag and drop in the tree: a row is dragged onto a folder (or onto "Files" for the top).
const dragging = ref<string | null>(null);
const dropOn = ref<string | null>(null);
function dragStart(e: DragEvent, path: string): void {
  dragging.value = path;
  e.dataTransfer?.setData("text/plain", path);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}
function dragOver(e: DragEvent, dir: string): void {
  if (!dragging.value || dropTarget(dragging.value, dir) === null) return; // not a place this can go: no drop sign
  e.preventDefault();
  dropOn.value = dir;
}
async function dropped(dir: string): Promise<void> {
  const from = dragging.value;
  dragging.value = dropOn.value = null;
  const to = from ? dropTarget(from, dir) : null;
  if (!from || to === null) return;
  problem.value = "";
  try {
    await applyMove(from, to);
    await refreshTree();
    void loadChanges();
  } catch (e) {
    problem.value = failure(e);
  }
}

async function submitName(): Promise<void> {
  const n = naming.value;
  if (!n) return;
  const value = n.value.trim().replace(/^\/+/, "");
  if (!value || value.endsWith("/") && n.mode !== "dir") return void (problem.value = "Type a name for the file.");
  problem.value = "";
  try {
    if (n.mode === "rename" && n.from) {
      await applyMove(n.from, value);
    } else {
      const made = await Api.createFile(props.workspaceId, value.replace(/\/+$/, ""), n.mode === "dir" ? "dir" : "file");
      note.value = `Created ${made.path}.`;
      naming.value = null;
      await refreshTree();
      void loadChanges();
      await expandTo(made.kind === "file" ? made.path : `${made.path}/x`);
      if (made.kind === "file") await openFile(made.path);
      return;
    }
    naming.value = null;
    await refreshTree();
    void loadChanges();
  } catch (e) {
    problem.value = failure(e);
  }
}
async function remove(path: string, kind: FileEntry["kind"]): Promise<void> {
  const what = kind === "dir" ? `the folder ${path} and everything in it` : path;
  if (!window.confirm(`Delete ${what}? This cannot be undone from Manta.`)) return;
  try {
    await Api.deleteFile(props.workspaceId, path);
    const next = dropTabs(tabs.value, path, current.value);
    tabs.value = next.tabs;
    current.value = next.current;
    note.value = `Deleted ${path}.`;
    problem.value = "";
    await refreshTree();
    void loadChanges();
  } catch (e) {
    problem.value = failure(e);
  }
}

function paneKey(e: KeyboardEvent): void {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "p") return void (e.preventDefault(), (quick.value = true));
  if (mod && e.shiftKey && e.key.toLowerCase() === "f") return void (e.preventDefault(), (treeOn.value = true), (side.value = "search"));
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
const onFocus = (): void => void (refreshTree(), refreshClean(), loadChanges());
let liveTimer: ReturnType<typeof setTimeout> | undefined;
const stopLive = onLiveEvent((e) => {
  if (!e.type.startsWith("workspace.") && !e.type.startsWith("run.")) return;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => void (refreshClean(), loadChanges()), 400);
});

onMounted(() => {
  void list("");
  void loadChanges();
  window.addEventListener("focus", onFocus);
});
onBeforeUnmount(() => (window.removeEventListener("focus", onFocus), stopLive(), clearTimeout(liveTimer)));
watch(() => props.workspaceId, () => {
  listings.value = new Map();
  open.value = new Set();
  tabs.value = [];
  current.value = null;
  problem.value = "";
  diffFiles.value = [];
  void list("");
  void loadChanges();
});
</script>

<template>
  <div class="own-editor" :class="{ 'tree-off': !treeOn }" @keydown="paneKey">
    <aside v-if="treeOn" class="oe-tree" aria-label="Files">
      <details v-if="tabs.length" class="oe-opened" open>
        <summary class="oe-section">Opened editors</summary>
        <ul>
          <li v-for="t in tabs" :key="t.path" class="oe-open-row" :class="{ on: t.path === current }">
            <button type="button" class="oe-row" :title="t.path" @click="current = t.path"><span class="oe-badge" :class="`tone-${badgeOf(baseName(t.path)).tone}`" aria-hidden="true">{{ badgeOf(baseName(t.path)).text }}</span>{{ names.get(t.path) }}<span v-if="isDirty(t)" class="oe-dot" role="img" aria-label="unsaved changes">●</span></button>
            <button type="button" class="oe-x" :aria-label="`Close ${baseName(t.path)}`" @click="close(t.path)">×</button>
          </li>
        </ul>
      </details>
      <div class="oe-sides" role="tablist" aria-label="Sidebar">
        <button type="button" role="tab" :aria-selected="side === 'files'" :class="{ on: side === 'files' }" @click="side = 'files'">Explorer</button>
        <button type="button" role="tab" :aria-selected="side === 'search'" :class="{ on: side === 'search' }" title="Search in files (Ctrl Shift F)" @click="side = 'search'">Search</button>
        <button type="button" class="oe-goto" title="Go to file (Ctrl P)" aria-label="Go to file" @click="quick = true">⌕</button>
      </div>
      <EditorSearch v-if="side === 'search'" :workspace-id="props.workspaceId" @open="openAt" />
      <template v-else>
      <div class="oe-tree-head">
        <span class="oe-section" :class="{ 'drop-on': dropOn === '' }" @dragover="dragOver($event, '')" @dragleave="dropOn = null" @drop.prevent="dropped('')">Files</span>
        <span class="oe-tree-actions">
          <template v-if="canManage">
            <button type="button" class="link" title="New file" aria-label="New file" @click="startNew('file')">+ File</button>
            <button type="button" class="link" title="New folder" aria-label="New folder" @click="startNew('dir')">+ Folder</button>
          </template>
          <button type="button" class="link" title="Read the folders again" @click="refreshTree">Refresh</button>
        </span>
      </div>
      <form v-if="naming" class="oe-name-form" @submit.prevent="submitName" @keydown.esc.stop="naming = null">
        <label class="sr" for="oe-name">{{ naming.mode === "rename" ? "New path" : naming.mode === "dir" ? "New folder path" : "New file path" }}</label>
        <input id="oe-name" v-model="naming.value" class="oe-name-input" type="text" :placeholder="naming.mode === 'dir' ? 'folder/name' : 'folder/name.ts'" autocomplete="off" spellcheck="false" autofocus />
        <button type="submit" class="primary">{{ naming.mode === "rename" ? "Move" : "Create" }}</button>
        <button type="button" @click="naming = null">Cancel</button>
      </form>
      <ul role="tree">
        <li v-for="r in rows" :key="r.path" class="oe-line" :class="{ 'drop-on': r.kind === 'dir' && dropOn === r.path }" role="treeitem" :draggable="canManage && !r.hidden && r.kind !== 'link'" @dragstart="dragStart($event, r.path)" @dragend="dragging = dropOn = null" @dragover="r.kind === 'dir' && dragOver($event, r.path)" @dragleave="dropOn = null" @drop.prevent="r.kind === 'dir' && dropped(r.path)" :aria-expanded="r.kind === 'dir' ? r.open : undefined">
          <button type="button" class="oe-row" :class="{ on: r.path === current, dim: r.hidden || r.kind === 'link' }" :data-depth="Math.min(r.depth, 8)" :disabled="r.kind === 'link' || r.hidden" :title="r.hidden ? 'Hidden: looks like a secret' : r.path" @click="pick(r)" @keydown.f2.prevent="canManage && startRename(r.path)" @keydown.delete.prevent="canManage && remove(r.path, r.kind)">
            <span class="oe-twist" aria-hidden="true">{{ r.kind === "dir" ? (r.open ? "▾" : "▸") : "" }}</span><svg v-if="r.kind === 'dir'" class="oe-folder" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1.5 3.5h4l1.5 1.5h7v7.5h-12.5z" fill="currentColor" opacity="0.85" /></svg><span v-else class="oe-badge" :class="`tone-${badgeOf(r.name).tone}`" aria-hidden="true">{{ badgeOf(r.name).text }}</span><span class="oe-name">{{ r.name }}</span><span v-if="r.kind === 'file' && changed.files.has(r.path)" class="oe-chg" :class="`chg-${changed.files.get(r.path)}`" :title="`${changed.files.get(r.path)} by the agent`" role="img" :aria-label="changed.files.get(r.path)">{{ changed.files.get(r.path) === "added" ? "A" : changed.files.get(r.path) === "deleted" ? "D" : "M" }}</span><span v-else-if="r.kind === 'dir' && changed.dirs.has(r.path)" class="oe-chg chg-dir" title="Contains changes" role="img" aria-label="contains changes">●</span>
          </button>
          <span v-if="canManage && !r.hidden && r.kind !== 'link'" class="oe-acts">
            <button type="button" :aria-label="`Rename ${r.name}`" title="Rename or move (F2)" @click="startRename(r.path)">✎</button>
            <button type="button" :aria-label="`Delete ${r.name}`" title="Delete (Delete key)" @click="remove(r.path, r.kind)">🗑</button>
          </span>
        </li>
      </ul>
      <details class="oe-fold" open>
        <summary>Problems <span v-if="problems.length" class="oe-count" role="status">{{ problems.length }}</span></summary>
        <p v-if="!problems.length" class="muted small oe-msg">{{ tab ? "No syntax problems in this file." : "Open a file." }}</p>
        <ul v-else class="oe-problems">
          <li v-for="(p, i) in problems" :key="i"><button type="button" :class="`sev-${p.severity}`" @click="goToLine(p.line)"><span class="oe-kind" aria-hidden="true">{{ p.severity === "error" ? "●" : "▲" }}</span>{{ p.message }}<span class="muted small">{{ p.line }}:{{ p.col }}</span></button></li>
        </ul>
        <p class="muted small oe-msg">{{ lsp && tab && /\.(tsx?|jsx?|mts|cts|mjs|cjs)$/i.test(tab.path) && !lspNote ? "From the TypeScript server." : "Syntax only: this file has no language server." }}</p>
      </details>
      <details class="oe-fold" open>
        <summary>Outline</summary>
        <p v-if="!outline.length" class="muted small oe-msg">{{ tab ? "Nothing to list for this file." : "Open a file." }}</p>
        <ul v-else class="oe-outline">
          <li v-for="(o, i) in outline" :key="i"><button type="button" :class="`k-${o.kind}`" :data-depth="o.depth" @click="goToLine(o.line)"><span class="oe-kind" aria-hidden="true">{{ o.kind === "class" ? "C" : o.kind === "heading" ? "#" : o.kind === "type" ? "T" : o.kind === "method" ? "m" : "ƒ" }}</span>{{ o.name }}<span class="muted small">{{ o.line }}</span></button></li>
        </ul>
      </details>
      <details class="oe-fold" :open="timelineOn" @toggle="timelineOn = ($event.target as HTMLDetailsElement).open">
        <summary>Timeline</summary>
        <p v-if="timelineProblem" class="error oe-msg" role="alert">{{ timelineProblem }}</p>
        <p v-else-if="!commits.length" class="muted small oe-msg">{{ tab ? "No commits touch this file yet." : "Open a file." }}</p>
        <ul v-else class="oe-timeline">
          <li v-for="c in commits" :key="c.hash"><button type="button" :aria-pressed="patch?.commit.hash === c.hash" :title="`${c.hash}\n${c.author}, ${c.date}`" @click="showCommit(c)">{{ c.subject }}<span class="muted small">{{ c.short }} · {{ c.author }} · {{ c.date.slice(0, 10) }}</span></button></li>
        </ul>
        <p v-if="commitsMore" class="muted small oe-msg">Only the latest commits are listed.</p>
      </details>
      </template>
    </aside>

    <section class="oe-main" aria-label="Editor">
      <div class="oe-tabs" role="tablist" aria-label="Open files">
        <button type="button" class="oe-toggle" :aria-pressed="treeOn" :aria-label="treeOn ? 'Hide the explorer' : 'Show the explorer'" :title="treeOn ? 'Hide the explorer' : 'Show the explorer'" @click="treeOn = !treeOn"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" /><path d="M6 2.5v11" stroke="currentColor" /></svg></button>
        <span v-for="t in tabs" :key="t.path" class="oe-tab" :class="{ on: t.path === current }" role="presentation">
          <button type="button" role="tab" :aria-selected="t.path === current" :title="t.path" @click="current = t.path"><span class="oe-badge" :class="`tone-${badgeOf(baseName(t.path)).tone}`" aria-hidden="true">{{ badgeOf(baseName(t.path)).text }}</span>{{ names.get(t.path) }}<span v-if="isDirty(t)" class="oe-dot" role="img" aria-label="unsaved changes">●</span></button>
          <button type="button" class="oe-x" :aria-label="`Close ${baseName(t.path)}`" @click="close(t.path)">×</button>
        </span>
      </div>
      <nav v-if="tab" class="oe-crumbs" aria-label="Path of the open file">
        <template v-for="(c, i) in crumbsOf(tab.path)" :key="i"><span v-if="i" class="oe-sep" aria-hidden="true">›</span><span :class="{ here: i === crumbsOf(tab.path).length - 1 }">{{ c }}</span></template>
      </nav>
      <p v-if="problem" class="error oe-msg" role="alert">{{ problem }} <button v-if="tab && problem.startsWith('This file changed')" type="button" class="link" @click="reload">Reload from disk</button></p>
      <div class="oe-body">
        <template v-if="patch">
          <div class="oe-patch-bar"><span>{{ patch.commit.short }} · {{ patch.commit.subject }}</span><span class="oe-patch-acts"><button v-if="!readonly" type="button" class="link" title="Replace the text in the editor with the file as this commit had it (not saved until you save)" @click="restore">Restore this version</button><button type="button" class="link" @click="patch = null">Back to the file</button></span></div>
          <CodeEditor :model-value="patch.text" :path="`${patch.path}@${patch.commit.short}.diff`" readonly :label="`Changes in ${patch.commit.short}`" />
          <p v-if="patch.truncated" class="muted small oe-msg">The patch is cut at 256 KiB.</p>
        </template>
        <CodeEditor v-else-if="tab" :model-value="tab.text" :path="tab.path" :readonly="readonly" :label="`Editing ${tab.path}`" :changes="drawn" :reveal="reveal" :lsp="lsp" @update:model-value="edited" @save="save" @outline="outlineAll = $event" @problems="problemsAll = $event" @goto="openAt($event.path, $event.line + 1)" @lsp-status="lspNote = $event" />
        <p v-else class="muted pad" role="status">Pick a file on the left to open it.</p>
      </div>
      <div v-if="tab" class="oe-status muted small">
        <span>{{ tab.path }}</span><span>{{ language }}</span><span v-if="lspNote" class="oe-lsp muted" :title="lspNote">TypeScript server unavailable</span><span v-if="problems.length" class="oe-prob-count" role="status">{{ problems.length }} {{ problems.length === 1 ? "problem" : "problems" }}</span>
        <span v-if="fileChange && hasMarks(marks)" class="oe-changes"><span class="chg-add">+{{ fileChange.additions }}</span> <span class="chg-del">−{{ fileChange.deletions }}</span>
          <button type="button" class="link" :aria-pressed="showChanges" @click="showChanges = !showChanges">{{ showChanges ? "Hide changes" : "Show changes" }}</button>
          <button type="button" class="link" @click="emit('review', tab.path)">View diff</button></span>
        <span v-if="why">{{ why }}</span><span v-else-if="note" role="status">{{ note }}</span>
        <button v-if="!readonly" type="button" class="primary" :disabled="saving || !isDirty(tab)" @click="save">{{ saving ? "Saving…" : "Save" }} <kbd>Ctrl S</kbd></button>
      </div>
    </section>
    <QuickOpen v-if="quick" :workspace-id="props.workspaceId" @pick="openAt($event, 1)" @close="quick = false" />
  </div>
</template>
