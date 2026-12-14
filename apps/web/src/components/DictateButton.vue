<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import NavIcon from "./NavIcon.vue";
import { dictationSupported, joinSpoken, startDictation, type Dictation } from "../lib/dictation.ts";

/** A microphone for a text field: what is said is added to the text. The first time, it says where the audio goes. */
const model = defineModel<string>({ required: true });
const KEY = "manta.dictation.ok";
const supported = dictationSupported();
const listening = ref(false);
const asking = ref(false);
const problem = ref("");
let session: Dictation | undefined;

function listen(): void {
  problem.value = "";
  const base = model.value;
  listening.value = true;
  session = startDictation(
    navigator.language || "en-US",
    (heard) => (model.value = joinSpoken(base, heard)),
    (why) => {
      listening.value = false;
      session = undefined;
      problem.value = why;
    },
  );
}
function toggle(): void {
  if (listening.value) return session?.stop();
  if (localStorage.getItem(KEY) === "1") return listen();
  asking.value = true;
}
function agree(): void {
  localStorage.setItem(KEY, "1");
  asking.value = false;
  listen();
}
onUnmounted(() => session?.stop());
</script>

<template>
  <span v-if="supported" class="dictate">
    <button type="button" class="dictate-btn" :class="{ on: listening }" :aria-pressed="listening" :aria-label="listening ? 'Stop dictating' : 'Dictate by voice'" @pointerdown.prevent @click="toggle"><NavIcon :name="listening ? 'stop' : 'mic'" /><span>{{ listening ? "Listening…" : "Dictate" }}</span></button>
    <span v-if="asking" class="dictate-ask" role="alert">
      Your browser sends what you say to its speech service (Google, in Chrome) to turn it into text. Manta does not record it.
      <button type="button" class="primary" @click="agree">Continue</button>
      <button type="button" @click="asking = false">Cancel</button>
    </span>
    <span v-if="problem" class="error small" role="alert">{{ problem }}</span>
  </span>
</template>
