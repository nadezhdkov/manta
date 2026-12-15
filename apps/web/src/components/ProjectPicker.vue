<script setup lang="ts">
// Picks the project a run works on: a button with the project's mark and name that opens a searchable list (a popover on
// a computer, a sheet from the bottom on a phone). The idea follows Orca's project combobox; the code is Manta's own.
import { computed, nextTick, ref, watch } from "vue";
import type { Project } from "../api/types.ts";
import { projectTone, searchProjects } from "../lib/projects.ts";

const props = defineProps<{ projects: readonly Project[]; modelValue: string }>();
const emit = defineEmits<{ "update:modelValue": [id: string]; add: [] }>();

/** Below this many projects a search box is more in the way than a help. */
const SEARCH_FROM = 6;

const open = ref(false);
const query = ref("");
const active = ref(0);
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLDivElement | null>(null);
const search = ref<HTMLInputElement | null>(null);

const chosen = computed(() => props.projects.find((p) => p.id === props.modelValue) ?? null);
const shown = computed(() => searchProjects(props.projects, query.value));
const withSearch = computed(() => props.projects.length >= SEARCH_FROM);
const tone = (name: string) => `pp-tone-${projectTone(name)}`;
const optionId = (id: string) => `pp-${id}`;

/** On a touch screen the keyboard would cover the list, so the search box is not focused by itself there. */
const touch = (): boolean => typeof matchMedia === "function" && matchMedia("(hover: none)").matches;

async function show(): Promise<void> {
  query.value = "";
  active.value = Math.max(0, shown.value.findIndex((p) => p.id === props.modelValue));
  open.value = true;
  await nextTick();
  if (withSearch.value && !touch()) search.value?.focus();
  else panel.value?.focus();
  document.getElementById(optionId(props.modelValue))?.scrollIntoView?.({ block: "nearest" });
}
function close(refocus = true): void {
  open.value = false;
  if (refocus) trigger.value?.focus();
}
function pick(p: Project): void {
  emit("update:modelValue", p.id);
  close();
}
function addOne(): void {
  close(false);
  emit("add");
}

watch(query, () => (active.value = 0));
watch(active, async (i) => {
  await nextTick();
  const p = shown.value[i];
  if (p) document.getElementById(optionId(p.id))?.scrollIntoView?.({ block: "nearest" });
});

function onKey(e: KeyboardEvent): void {
  const n = shown.value.length;
  if (e.key === "Escape") {
    e.preventDefault();
    close();
  } else if (e.key === "ArrowDown" && n) {
    e.preventDefault();
    active.value = (active.value + 1) % n;
  } else if (e.key === "ArrowUp" && n) {
    e.preventDefault();
    active.value = (active.value - 1 + n) % n;
  } else if (e.key === "Enter") {
    e.preventDefault();
    const p = shown.value[active.value];
    if (p) pick(p);
  } else if (e.key === "Tab") {
    close(false);
  }
}
function onTriggerKey(e: KeyboardEvent): void {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    void show();
  }
}
</script>

<template>
  <div class="pp">
    <button
      id="project"
      ref="trigger"
      type="button"
      class="pp-trigger"
      aria-haspopup="listbox"
      :aria-expanded="open"
      aria-label="Project"
      @click="open ? close() : show()"
      @keydown="onTriggerKey"
    >
      <template v-if="chosen"><span class="pp-mark" :class="tone(chosen.name)" aria-hidden="true">{{ chosen.name.slice(0, 1).toUpperCase() }}</span><span class="pp-name">{{ chosen.name }}</span></template>
      <span v-else class="muted">Choose a project</span>
      <svg class="pp-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 6l3-3 3 3M5 10l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>

    <template v-if="open">
      <div class="pp-backdrop" @mousedown="close(false)" @touchstart.passive="close(false)"></div>
      <div ref="panel" class="pp-panel" role="dialog" aria-label="Choose a project" tabindex="-1" @keydown="onKey">
        <div class="pp-grip" aria-hidden="true"></div>
        <p class="pp-title">Project</p>
        <input
          v-if="withSearch"
          ref="search"
          v-model="query"
          class="pp-search"
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls="pp-list"
          :aria-activedescendant="shown[active] ? optionId(shown[active]!.id) : undefined"
          placeholder="Search projects"
          autocomplete="off"
          spellcheck="false"
        />
        <ul id="pp-list" class="pp-list" role="listbox" aria-label="Projects">
          <li
            v-for="(p, i) in shown"
            :id="optionId(p.id)"
            :key="p.id"
            role="option"
            :aria-selected="p.id === modelValue"
            :class="{ on: i === active }"
            @mousemove="active = i"
            @click="pick(p)"
          >
            <span class="pp-mark" :class="tone(p.name)" aria-hidden="true">{{ p.name.slice(0, 1).toUpperCase() }}</span>
            <span class="pp-text"><span class="pp-name">{{ p.name }}</span><span class="pp-path">{{ p.path }}</span></span>
            <svg v-if="p.id === modelValue" class="pp-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </li>
          <li v-if="!shown.length" class="pp-empty" role="presentation">No project matches “{{ query }}”.</li>
        </ul>
        <button type="button" class="pp-add" @click="addOne">+ Add a project</button>
      </div>
    </template>
  </div>
</template>
