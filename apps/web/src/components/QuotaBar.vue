<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Api } from "../api/client.ts";
import type { QuotaRow } from "../api/types.ts";
import { groupQuota } from "../lib/quota.ts";
import { onLiveEvent } from "../state.ts";

/** What each agent last said about its plan limit. It updates when a run reports it, not on its own: the title says so. */
const rows = ref<QuotaRow[]>([]);
const now = ref(Date.now());
const agents = computed(() => groupQuota(rows.value, now.value));

async function load(): Promise<void> {
  try {
    rows.value = await Api.quota();
  } catch {
    // A status line: the pages say what is wrong.
  }
}
const tick = setInterval(() => (now.value = Date.now()), 30_000);
const stop = onLiveEvent((e) => {
  if (e.type === "agent.quota") void load();
});
onMounted(() => void load());
onUnmounted(() => (clearInterval(tick), stop()));
</script>

<template>
  <div class="quota-bar" role="status" aria-label="Agent plan limits" title="As last reported by each agent's own tool; refreshed when a run reports it.">
    <span class="muted quota-label">Plan limits</span>
    <template v-if="agents.length">
      <span v-for="a in agents" :key="a.adapter" class="quota-agent">
        <strong>{{ a.name }}</strong>
        <span v-for="w in a.windows" :key="w.window" class="quota-window" :class="{ hot: w.exhausted || (w.percent ?? 0) >= 90, stale: w.stale }">
          {{ w.window }}
          <meter v-if="w.percent !== null" min="0" max="100" :value="w.percent" :aria-label="`${a.name} ${w.window} used`"></meter>
          <span v-if="w.percent !== null">{{ w.percent }}%</span>
          <span v-if="w.reset" class="muted">· resets in {{ w.reset }}</span>
          <span v-else-if="w.stale" class="muted">· window passed, run to refresh</span>
        </span>
      </span>
    </template>
    <span v-else class="muted">Shown after an agent has run and reported its limit.</span>
  </div>
</template>
