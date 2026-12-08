<script setup lang="ts">
import type { StatusInfo } from "../lib/format.ts";

defineProps<{ info: StatusInfo }>();
</script>

<template>
  <span class="badge" :class="`tone-${info.tone}`"><span class="badge-icon" aria-hidden="true">{{ info.icon }}</span>{{ info.label }}</span>
</template>
