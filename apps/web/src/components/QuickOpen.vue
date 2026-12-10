<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { Api } from "../api/client.ts";
import { baseName } from "../lib/editor-tabs.ts";
import { fuzzy } from "../lib/editor-find.ts";
import { badgeOf } from "../lib/file-badge.ts";

/** "Go to file" (Ctrl P): type part of a name, pick with the arrows and Enter. */
const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ pick: [path: string]; close: [] }>();

const q = ref("");
const paths = ref<string[]>([]);
const truncated = ref(false);
const problem = ref("");
const at = ref(0);
const input = ref<HTMLInputElement | null>(null);
const found = computed(() => fuzzy(paths.value, q.value));

watch(q, () => (at.value = 0));
onMounted(async () => {
  await nextTick();
  input.value?.focus();
  try {
    const out = await Api.paths(props.workspaceId);
    paths.value = out.paths;
    truncated.value = out.truncated;
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not list the files";
  }
});

function key(e: KeyboardEvent): void {
  if (e.key === "Escape") return void (e.preventDefault(), emit("close"));
  if (e.key === "ArrowDown") return void (e.preventDefault(), (at.value = Math.min(at.value + 1, found.value.length - 1)));
  if (e.key === "ArrowUp") return void (e.preventDefault(), (at.value = Math.max(at.value - 1, 0)));
  if (e.key === "Enter" && found.value[at.value]) return void (e.preventDefault(), emit("pick", found.value[at.value]!));
}
</script>

<template>
  <div class="oe-quick-wrap" @mousedown.self="emit('close')">
    <div class="oe-quick" role="dialog" aria-label="Go to file">
      <input ref="input" v-model="q" class="oe-quick-input" type="text" placeholder="Go to file…" aria-label="Go to file" autocomplete="off" spellcheck="false" @keydown="key" />
      <p v-if="problem" class="error oe-msg" role="alert">{{ problem }}</p>
      <ul class="oe-quick-list" role="listbox">
        <li v-for="(p, i) in found" :key="p" role="option" :aria-selected="i === at">
          <button type="button" class="oe-quick-row" :class="{ on: i === at }" tabindex="-1" @mouseenter="at = i" @click="emit('pick', p)">
            <span class="oe-badge" :class="`tone-${badgeOf(baseName(p)).tone}`" aria-hidden="true">{{ badgeOf(baseName(p)).text }}</span>{{ baseName(p) }} <span class="muted small">{{ p }}</span>
          </button>
        </li>
      </ul>
      <p v-if="!problem && paths.length && !found.length" class="muted small oe-msg">No file matches.</p>
      <p v-if="truncated" class="muted small oe-msg">The workspace has more files than are listed here.</p>
    </div>
  </div>
</template>
