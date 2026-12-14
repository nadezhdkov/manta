<script setup lang="ts">
import DictateButton from "./DictateButton.vue";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import type { ChatTurn } from "../api/types.ts";
import { isTerminalRun } from "../lib/format.ts";
import { onLiveEvent } from "../state.ts";

const props = defineProps<{ workspaceId: string }>();
const turns = ref<ChatTurn[]>([]);
const text = ref("");
const sending = ref(false);
const problem = ref("");
const transcript = ref<HTMLElement>();
/** One turn at a time in a workspace: the daemon refuses another while a run works there. */
const waiting = computed(() => turns.value.some((t) => !isTerminalRun(t.status)));

async function load(): Promise<void> {
  try {
    turns.value = await Api.chat(props.workspaceId);
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load the conversation";
  }
}

async function send(): Promise<void> {
  const message = text.value.trim();
  if (!message || sending.value) return;
  sending.value = true;
  problem.value = "";
  try {
    await Api.sendChat(props.workspaceId, message);
    text.value = "";
    await load();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "the message was not sent";
  } finally {
    sending.value = false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("run.") && !e.type.startsWith("task.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void load(), 200);
});
/** The newest turn is the one wanted: keep the transcript scrolled to its end when turns or progress arrive. */
watch(
  () => [turns.value.length, turns.value.at(-1)?.progress.length, turns.value.at(-1)?.status, turns.value.at(-1)?.reply],
  () => void nextTick(() => transcript.value && (transcript.value.scrollTop = transcript.value.scrollHeight)),
);
watch(() => props.workspaceId, () => ((turns.value = []), void load()));
onMounted(() => void load());
onUnmounted(() => (stop(), clearTimeout(timer)));
</script>

<template>
  <section class="chat" aria-label="Chat with the agent">
    <h2>Chat</h2>
    <p v-if="!turns.length" class="muted small">Ask the agent about this workspace, or ask it for a change. It carries on from the session it already has here.</p>
    <ol v-else ref="transcript" class="chat-turns">
      <li v-for="t in turns" :key="t.run_id">
        <p class="chat-you">{{ t.message }}</p>
        <template v-if="!isTerminalRun(t.status)">
          <p v-for="(step, i) in t.progress" :key="i" :class="step.tool ? 'muted small' : 'chat-agent'">{{ step.tool ? `${step.tool}: ` : "" }}{{ step.message }}</p>
          <p class="muted small" role="status">Working…</p>
        </template>
        <p v-else-if="t.reply" class="chat-agent">{{ t.reply }}</p>
        <p v-else class="error small">{{ t.status === "cancelled" ? "Stopped." : (t.error ?? "The agent did not answer.") }}</p>
      </li>
    </ol>
    <form class="chat-form" @submit.prevent="send">
      <label class="sr-only" for="chat-message">Message to the agent</label>
      <DictateButton v-model="text" />
      <textarea id="chat-message" v-model="text" rows="2" maxlength="20000" placeholder="Message the agent" @keydown.enter.exact.prevent="send"></textarea>
      <button class="primary" type="submit" :disabled="sending || waiting || !text.trim()">Send</button>
    </form>
    <p v-if="problem" class="error small" role="alert">{{ problem }}</p>
  </section>
</template>
