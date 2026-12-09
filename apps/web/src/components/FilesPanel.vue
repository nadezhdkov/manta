<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Api, ApiError } from "../api/client.ts";
import type { FileEntry, FileText } from "../api/types.ts";
import { session } from "../state.ts";

/**
 * The phone's Files screen (M3 #5): a folder at a time, then a file as text with line numbers. Editing is a plain textarea,
 * offered only when the owner granted this phone file edits (ADR 0008) and the workspace is held by the owner, not by an agent.
 */
const props = defineProps<{ workspaceId: string }>();

const dir = ref("");
const entries = ref<FileEntry[]>([]);
const truncatedList = ref(false);
const loading = ref(false);
const problem = ref("");
const file = ref<FileText | null>(null);
const editing = ref(false);
const draft = ref("");
const saving = ref(false);
const saved = ref("");

const crumbs = computed(() => {
  const parts = dir.value ? dir.value.split("/") : [];
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
});
const join = (name: string): string => (dir.value ? `${dir.value}/${name}` : name);
const lines = computed(() => (file.value ? file.value.text.split("\n").length - (file.value.text.endsWith("\n") ? 1 : 0) : 0));
const gutter = computed(() => Array.from({ length: Math.max(lines.value, 1) }, (_, i) => i + 1).join("\n"));
const size = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KiB`);
const heldByAgent = computed(() => file.value?.holder === "agent");
const canEdit = computed(() => session.edit && !!file.value && !file.value.truncated);

const failure = (e: unknown): string => (e instanceof ApiError || e instanceof Error ? e.message : "could not load");

async function open(path: string): Promise<void> {
  loading.value = true;
  problem.value = "";
  saved.value = "";
  try {
    const out = await Api.files(props.workspaceId, path);
    dir.value = out.path;
    entries.value = out.entries;
    truncatedList.value = out.truncated;
    file.value = null;
    editing.value = false;
  } catch (e) {
    problem.value = failure(e);
  } finally {
    loading.value = false;
  }
}

async function show(e: FileEntry): Promise<void> {
  if (e.kind === "dir") return void (await open(join(e.name)));
  if (e.kind === "link" || e.hidden) return;
  loading.value = true;
  problem.value = "";
  saved.value = "";
  try {
    file.value = await Api.file(props.workspaceId, join(e.name));
    editing.value = false;
  } catch (err) {
    problem.value = failure(err);
  } finally {
    loading.value = false;
  }
}

function edit(): void {
  if (!file.value) return;
  draft.value = file.value.text;
  editing.value = true;
  problem.value = "";
  saved.value = "";
}

async function save(): Promise<void> {
  if (!file.value || saving.value) return;
  saving.value = true;
  problem.value = "";
  try {
    const out = await Api.saveFile(props.workspaceId, { path: file.value.path, text: draft.value, version: file.value.version });
    file.value = { ...file.value, text: draft.value, size: out.bytes, version: out.version };
    editing.value = false;
    saved.value = "Saved.";
  } catch (e) {
    problem.value = failure(e);
  } finally {
    saving.value = false;
  }
}

watch(() => props.workspaceId, () => void open(""), { immediate: true });
</script>

<template>
  <section class="files" aria-label="Files">
    <nav class="files-path" aria-label="Folder">
      <button type="button" class="crumb" :class="{ on: !dir && !file }" @click="open('')">/</button>
      <button v-for="c in crumbs" :key="c.path" type="button" class="crumb" @click="open(c.path)">{{ c.name }}</button>
      <span v-if="file" class="crumb here">{{ file.path.split("/").pop() }}</span>
    </nav>
    <p v-if="problem" class="error" role="alert">{{ problem }}</p>
    <p v-if="saved" class="muted small" role="status">{{ saved }}</p>
    <p v-if="loading" class="muted small" role="status">Loading…</p>

    <template v-if="file">
      <div class="file-head">
        <span class="muted small">{{ size(file.size) }} · {{ lines }} lines<template v-if="file.truncated"> · first {{ size(file.text.length) }} shown</template></span>
        <span class="file-actions">
          <button v-if="canEdit && !editing && !heldByAgent" type="button" class="primary" @click="edit">Edit</button>
          <button type="button" @click="open(dir)">Back</button>
        </span>
      </div>
      <p v-if="session.edit && heldByAgent" class="muted small">An agent holds this workspace. Take the run over from the Agents screen to edit.</p>
      <p v-else-if="!session.edit" class="muted small">View only. The owner can allow file edits for this phone on the Devices page.</p>
      <template v-if="editing">
        <label for="file-draft" class="sr">Edit {{ file.path }}</label>
        <textarea id="file-draft" v-model="draft" class="file-draft" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea>
        <div class="file-actions">
          <button type="button" class="primary" :disabled="saving" @click="save">{{ saving ? "Saving…" : "Save" }}</button>
          <button type="button" :disabled="saving" @click="editing = false">Cancel</button>
        </div>
      </template>
      <div v-else class="code" role="region" :aria-label="`Contents of ${file.path}`" tabindex="0">
        <pre class="code-gutter" aria-hidden="true">{{ gutter }}</pre>
        <pre class="code-src">{{ file.text }}</pre>
      </div>
      <p v-if="file.truncated" class="muted small">This file is long, so only the start is shown and it cannot be edited here.</p>
    </template>

    <template v-else>
      <p v-if="!loading && !entries.length && !problem" class="muted">Nothing here.</p>
      <ul class="file-list">
        <li v-for="e in entries" :key="e.name">
          <button type="button" class="file-row" :disabled="e.kind === 'link' || !!e.hidden" @click="show(e)">
            <span class="file-kind" aria-hidden="true">{{ e.kind === "dir" ? "▸" : e.kind === "link" ? "↪" : "·" }}</span>
            <span class="file-name">{{ e.name }}{{ e.kind === "dir" ? "/" : "" }}</span>
            <span v-if="e.hidden" class="muted small">hidden: looks like a secret</span>
            <span v-else-if="e.kind === 'link'" class="muted small">link</span>
            <span v-else-if="e.size !== undefined" class="muted small">{{ size(e.size) }}</span>
          </button>
        </li>
      </ul>
      <p v-if="truncatedList" class="muted small">Only the first entries of this folder are listed.</p>
    </template>
  </section>
</template>
