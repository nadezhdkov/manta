<script setup lang="ts">
import { computed } from "vue";
import { makeQr } from "../qr.ts";

const props = defineProps<{ text: string; label: string }>();
const qr = computed(() => makeQr(props.text));
</script>

<template>
  <!-- Black on white whatever the theme: scanners read dark modules on a light ground. -->
  <svg class="qr" :viewBox="`0 0 ${qr.size} ${qr.size}`" role="img" :aria-label="label" shape-rendering="crispEdges">
    <rect :width="qr.size" :height="qr.size" fill="#ffffff" />
    <path :d="qr.path" fill="#000000" />
  </svg>
</template>
