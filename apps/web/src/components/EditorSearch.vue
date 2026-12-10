<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Api, ApiError } from "../api/client.ts";
import type { SearchHit } from "../api/types.ts";
import { baseName } from "../lib/editor-tabs.ts";
import { splitMatches } from "../lib/editor-find.ts";

/** Search across the workspace's files: plain text, case ignored unless asked, results grouped by file. */
const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ open: [path: string, line: number] }>();

const q = ref("");
const caseSensitive = ref(false);
const regex = ref(false);
const word = ref(false);
const hits = ref<SearchHit[]>([]);
const truncated = ref(false);
const busy = ref(false);
const problem = ref("");
/** The query the results are for (what is typed may be ahead of it). */
const shown = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
let ticket = 0;

const groups = computed(() => {
  const by = new Map<string, SearchHit[]>();
  for (const h of hits.value) by.set(h.path, [...(by.get(h.path) ?? []), h]);
  return [...by].map(([path, list]) => ({ path, list }));
});

async function run(): Promise<void> {
  clearTimeout(timer);
  const term = q.value;
  if (!term.trim()) {
    hits.value = [];
    shown.value = "";
    problem.value = "";
    return;
  }
  const mine = ++ticket;
  busy.value = true;
  try {
    const out = await Api.search(props.workspaceId, term, { caseSensitive: caseSensitive.value, regex: regex.value, word: word.value });
    if (mine !== ticket) return; // a newer search has started
    hits.value = out.hits;
    truncated.value = out.truncated;
    shown.value = term;
    problem.value = "";
  } catch (e) {
    if (mine === ticket) problem.value = e instanceof ApiError || e instanceof Error ? e.message : "the search failed";
  } finally {
    if (mine === ticket) busy.value = false;
  }
}

watch([q, caseSensitive, regex, word], () => {
  clearTimeout(timer);
  timer = setTimeout(() => void run(), 300);
});
watch(() => props.workspaceId, () => ((hits.value = []), (shown.value = ""), void run()));
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <section class="oe-search" aria-label="Search in files">
    <form role="search" class="oe-search-form" @submit.prevent="run">
      <input v-model="q" type="search" class="oe-search-input" placeholder="Search in files" aria-label="Search in files" autocomplete="off" spellcheck="false" />
      <button type="button" class="oe-case" :aria-pressed="caseSensitive" title="Match case" aria-label="Match case" @click="caseSensitive = !caseSensitive">Aa</button>
      <button type="button" class="oe-case" :aria-pressed="word" title="Whole word" aria-label="Whole word" @click="word = !word"><u>ab</u></button>
      <button type="button" class="oe-case" :aria-pressed="regex" title="Regular expression (POSIX extended)" aria-label="Regular expression" @click="regex = !regex">.*</button>
    </form>
    <p v-if="problem" class="error oe-msg" role="alert">{{ problem }}</p>
    <p v-else-if="busy" class="muted small oe-msg" role="status">Searching…</p>
    <p v-else-if="shown && !hits.length" class="muted small oe-msg" role="status">No results for “{{ shown }}”.</p>
    <p v-else-if="shown" class="muted small oe-msg" role="status">{{ hits.length }}{{ truncated ? "+" : "" }} results in {{ groups.length }} files<template v-if="truncated"> (only the first are shown)</template></p>
    <ul class="oe-results">
      <li v-for="g in groups" :key="g.path">
        <div class="oe-hit-file" :title="g.path">{{ baseName(g.path) }} <span class="muted">{{ g.path }}</span></div>
        <button v-for="h in g.list" :key="`${h.path}:${h.line}`" type="button" class="oe-hit" @click="emit('open', h.path, h.line)">
          <span class="oe-hit-line">{{ h.line }}</span><span class="oe-hit-text"><template v-for="(p, i) in splitMatches(h.text.trim(), regex ? '' : shown, caseSensitive)" :key="i"><mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></span>
        </button>
      </li>
    </ul>
  </section>
</template>
