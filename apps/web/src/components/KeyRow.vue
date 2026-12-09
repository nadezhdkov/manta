<script setup lang="ts">
import { KEYS } from "../lib/keys.ts";

/** The row of keys above a phone's keyboard. Buttons do not take focus, so the keyboard stays open while they are used. */
defineProps<{ ctrl: boolean }>();
const emit = defineEmits<{ key: [data: string]; ctrl: [] }>();
</script>

<template>
  <div class="keyrow" role="toolbar" aria-label="Terminal keys">
    <button type="button" class="key ctrl" :class="{ on: ctrl }" :aria-pressed="ctrl" aria-label="Control: applies to the next key" @pointerdown.prevent @click="emit('ctrl')">Ctrl</button>
    <button v-for="k in KEYS" :key="k.id" type="button" class="key" :aria-label="k.aria" @pointerdown.prevent @click="emit('key', k.data)">{{ k.label }}</button>
  </div>
</template>
