<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { DiffLine, FileDiff, WorkspaceDiff } from "../api/types.ts";
import { commentsAt, loadComments, makeComment, saveComments, type ReviewComment } from "../lib/review.ts";
import { onLiveEvent } from "../state.ts";

const props = defineProps<{ workspaceId: string; /** A file to show first (the editor's "View diff"). */ file?: string; /** An agent is working in this workspace: notes wait until it stops. */ busy?: boolean }>();
const emit = defineEmits<{ sent: [runName: string] }>();
const diff = ref<WorkspaceDiff>();
const problem = ref("");
const loading = ref(false);
const selected = ref("");
const comments = ref<ReviewComment[]>(loadComments(props.workspaceId));
/** Where the open comment box is, and what is typed in it. */
const composing = reactive<{ file: string; side: "old" | "new"; line: number; text: string } | { file: ""; side: "new"; line: 0; text: "" }>({ file: "", side: "new", line: 0, text: "" });

watch(() => props.file, (f) => f && (selected.value = f));

const files = computed(() => diff.value?.files ?? []);
const current = computed<FileDiff | undefined>(() => files.value.find((f) => f.path === selected.value) ?? files.value[0]);
const totals = computed(() => ({ add: files.value.reduce((n, f) => n + f.additions, 0), del: files.value.reduce((n, f) => n + f.deletions, 0) }));
const countFor = (path: string): number => comments.value.filter((c) => c.file === path).length;

async function load(): Promise<void> {
  loading.value = true;
  try {
    diff.value = await Api.diff(props.workspaceId);
    problem.value = "";
    if (props.file && files.value.some((f) => f.path === props.file)) selected.value = props.file;
    else if (!files.value.some((f) => f.path === selected.value)) selected.value = files.value[0]?.path ?? "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load the changes";
  } finally {
    loading.value = false;
  }
}

const sideOf = (l: DiffLine): "old" | "new" => (l.kind === "del" ? "old" : "new");
const numberOf = (l: DiffLine): number | null => (l.kind === "del" ? l.old : l.new);
const sign = (l: DiffLine): string => (l.kind === "add" ? "+" : l.kind === "del" ? "−" : " ");

function startComment(file: string, l: DiffLine): void {
  const line = numberOf(l);
  if (line === null) return;
  Object.assign(composing, { file, side: sideOf(l), line, text: "" });
}
const isComposing = (file: string, l: DiffLine): boolean => composing.file === file && composing.side === sideOf(l) && composing.line === numberOf(l);
function persist(): void {
  saveComments(props.workspaceId, comments.value);
}
function saveDraft(): void {
  if (!composing.file || !composing.text.trim()) return;
  comments.value = [...comments.value, makeComment(composing.file, composing.side, composing.line, composing.text)];
  persist();
  Object.assign(composing, { file: "", side: "new", line: 0, text: "" });
}
function cancelDraft(): void {
  Object.assign(composing, { file: "", side: "new", line: 0, text: "" });
}
function remove(id: string): void {
  comments.value = comments.value.filter((c) => c.id !== id);
  persist();
}
const message = ref("");
const sending = ref(false);
const sendError = ref("");
/** The notes go to the agent as a new run in this workspace; they are cleared once it has them. */
async function send(): Promise<void> {
  sending.value = true;
  sendError.value = "";
  try {
    const run = await Api.sendReview(props.workspaceId, comments.value.map((c) => ({ file: c.file, side: c.side, line: c.line, text: c.text })), message.value);
    comments.value = [];
    message.value = "";
    persist();
    emit("sent", run.name);
  } catch (e) {
    sendError.value = e instanceof Error ? e.message : "could not send the notes";
  } finally {
    sending.value = false;
  }
}
/** Commit from Review (ADR 0018): the work stays on the run's own manta/* branch; nothing is pushed. */
const commitMessage = ref("");
const commitOpen = ref(false);
const committing = ref(false);
const commitNote = ref("");
const commitError = ref("");
async function openCommit(): Promise<void> {
  commitOpen.value = true;
  commitError.value = "";
  commitNote.value = "";
  if (!commitMessage.value) commitMessage.value = await Api.commitSuggestion(props.workspaceId).then((s) => s.message, () => "");
}
async function commit(): Promise<void> {
  committing.value = true;
  commitError.value = "";
  try {
    const done = await Api.commit(props.workspaceId, commitMessage.value.trim());
    prTitle.value = commitMessage.value.trim().split("\n")[0] ?? "";
    commitNote.value = `Committed ${done.files} file${done.files === 1 ? "" : "s"} on ${done.branch} (${done.sha.slice(0, 7)}). Nothing was pushed.`;
    commitMessage.value = "";
    commitOpen.value = false;
    await load();
  } catch (e) {
    commitError.value = e instanceof Error ? e.message : "could not commit";
  } finally {
    committing.value = false;
  }
}
/** After a commit: push the branch and open a draft pull request. The owner taps; nothing merges. */
const prOpen = ref(false);
const prTitle = ref("");
const prBusy = ref(false);
const prUrl = ref("");
const prError = ref("");
function openPrForm(): void {
  prOpen.value = true;
  prError.value = "";
  prUrl.value = "";
}
async function openPr(): Promise<void> {
  prBusy.value = true;
  prError.value = "";
  try {
    prUrl.value = (await Api.openPullRequest(props.workspaceId, prTitle.value.trim())).url;
    prOpen.value = false;
  } catch (e) {
    prError.value = e instanceof Error ? e.message : "could not open the pull request";
  } finally {
    prBusy.value = false;
  }
}
function clearAll(): void {
  if (comments.value.length && window.confirm(`Delete all ${comments.value.length} review comments for this workspace?`)) {
    comments.value = [];
    persist();
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("task.") && !e.type.startsWith("run.") && !e.type.startsWith("workspace.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 600); // an agent that is writing files changes this often
});
watch(() => props.workspaceId, () => ((comments.value = loadComments(props.workspaceId)), void load()));
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <section class="review" aria-label="Review changes">
    <header class="review-bar">
      <strong>{{ files.length }} changed file{{ files.length === 1 ? "" : "s" }}</strong>
      <span class="review-add">+{{ totals.add }}</span><span class="review-del">−{{ totals.del }}</span>
      <span class="muted small">{{ comments.length }} note{{ comments.length === 1 ? "" : "s" }}</span>
      <span class="review-end">
        <button v-if="comments.length" type="button" class="link" @click="clearAll">Clear notes</button>
        <button v-if="files.length && !commitOpen" type="button" class="link" :disabled="busy" @click="openCommit">Commit…</button>
        <button type="button" class="link" :disabled="loading" @click="load">{{ loading ? "Loading…" : "Refresh" }}</button>
      </span>
    </header>
    <form v-if="commitOpen" class="review-send" aria-label="Commit" @submit.prevent="commit">
      <label class="sr" for="commit-message">Commit message (a suggestion from the run's prompt; edit it)</label>
      <input id="commit-message" v-model="commitMessage" type="text" maxlength="2000" required />
      <button type="submit" class="primary" :disabled="committing || busy || !commitMessage.trim()">{{ committing ? "Committing…" : "Commit all changes" }}</button>
      <button type="button" class="link" @click="commitOpen = false">Cancel</button>
      <span class="muted small">Suggested from the prompt. Stays on this run's own branch; nothing is pushed.</span>
    </form>
    <p v-if="commitError" class="error small pad" role="alert">{{ commitError }}</p>
    <p v-if="commitNote" class="ok-note small pad" role="status">{{ commitNote }}
      <button v-if="!prOpen && !prUrl" type="button" class="link" @click="openPrForm">Open a draft pull request…</button></p>
    <form v-if="prOpen" class="review-send" aria-label="Pull request" @submit.prevent="openPr">
      <label class="sr" for="pr-title">Pull request title</label>
      <input id="pr-title" v-model="prTitle" type="text" maxlength="200" required />
      <button type="submit" class="primary" :disabled="prBusy || !prTitle.trim()">{{ prBusy ? "Opening…" : "Push and open a draft" }}</button>
      <button type="button" class="link" @click="prOpen = false">Cancel</button>
      <span class="muted small">Pushes this run's branch with your GitHub login. A draft: nothing merges on its own.</span>
    </form>
    <p v-if="prError" class="error small pad" role="alert">{{ prError }}</p>
    <p v-if="prUrl" class="ok-note small pad" role="status">Draft pull request opened: <a :href="prUrl" target="_blank" rel="noopener noreferrer">{{ prUrl }}</a></p>
    <form v-if="comments.length" class="review-send" @submit.prevent="send">
      <label class="sr" for="review-message">General note for the agent (optional)</label>
      <input id="review-message" v-model="message" type="text" maxlength="4000" placeholder="General note for the agent (optional)" />
      <button type="submit" class="primary" :disabled="sending || busy">{{ sending ? "Sending…" : `Send ${comments.length} note${comments.length === 1 ? "" : "s"} to the agent` }}</button>
      <span v-if="busy" class="muted small">An agent is still working here; send when it stops.</span>
      <span v-if="sendError" class="error small" role="alert">{{ sendError }}</span>
    </form>
    <p v-if="problem" class="error pad" role="alert">{{ problem }}</p>
    <p v-else-if="diff && !files.length" class="muted pad">Nothing changed in this workspace yet.</p>
    <div v-else class="review-body">
      <ul class="review-files" aria-label="Changed files">
        <li v-for="f in files" :key="f.path">
          <button type="button" class="review-file" :class="{ on: f.path === current?.path }" :title="f.path" @click="selected = f.path">
            <span class="review-status" :class="`st-${f.status}`" :title="f.status">{{ f.status === "added" ? "A" : f.status === "deleted" ? "D" : "M" }}</span>
            <span class="review-path">{{ f.path }}</span>
            <span v-if="countFor(f.path)" class="review-count" :aria-label="`${countFor(f.path)} comments`">{{ countFor(f.path) }}</span>
          </button>
        </li>
        <li v-if="diff && diff.omitted" class="muted small pad">{{ diff.omitted }} more files not shown.</li>
      </ul>
      <div v-if="current" class="review-diff">
        <h3 class="review-title"><code>{{ current.path }}</code> <span class="review-add">+{{ current.additions }}</span> <span class="review-del">−{{ current.deletions }}</span></h3>
        <p v-if="current.binary" class="muted pad">Binary file: not shown.</p>
        <p v-else-if="!current.hunks.length" class="muted pad">No line changes to show.</p>
        <template v-for="(h, hi) in current.hunks" :key="hi">
          <div class="d-hunk">{{ h.header }}</div>
          <template v-for="(l, li) in h.lines" :key="li">
            <div class="d-row" :class="`k-${l.kind}`">
              <button type="button" class="d-plus" :aria-label="`Comment on line ${numberOf(l)}`" title="Add a comment" @click="startComment(current.path, l)">+</button>
              <span class="d-no">{{ l.old ?? "" }}</span><span class="d-no">{{ l.new ?? "" }}</span>
              <span class="d-sign" aria-hidden="true">{{ sign(l) }}</span>
              <code class="d-text">{{ l.text }}</code>
            </div>
            <div v-for="c in commentsAt(comments, current.path, sideOf(l), numberOf(l))" :key="c.id" class="d-comment">
              <p>{{ c.text }}</p>
              <button type="button" class="link" @click="remove(c.id)">Delete</button>
            </div>
            <form v-if="isComposing(current.path, l)" class="d-compose" @submit.prevent="saveDraft">
              <label class="sr" :for="`c-${hi}-${li}`">Comment on line {{ numberOf(l) }}</label>
              <textarea :id="`c-${hi}-${li}`" v-model="composing.text" rows="3" placeholder="What should change here?" autofocus @keydown.escape="cancelDraft"></textarea>
              <div class="actions">
                <button type="submit" class="primary" :disabled="!composing.text.trim()">Add comment</button>
                <button type="button" @click="cancelDraft">Cancel</button>
              </div>
            </form>
          </template>
        </template>
        <p v-if="current.truncated" class="muted small pad">This file is longer than what is shown.</p>
      </div>
    </div>
  </section>
</template>
