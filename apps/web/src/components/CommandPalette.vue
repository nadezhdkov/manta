<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { focusMode, resetLayout, toggleAgents, toggleSidebar } from "../layout.ts";
import { recent } from "../lib/recent.ts";
import { closePalette, palette } from "../palette.ts";
import { signOut } from "../state.ts";
import { THEMES, setTheme } from "../themes.ts";

type Command = { id: string; label: string; hint: string; run: () => void | Promise<void> };

const router = useRouter();
const query = ref("");
const active = ref(0);
const input = ref<HTMLInputElement>();

const commands = computed<Command[]>(() => [
  { id: "new", label: "New run", hint: "Start an agent on a project", run: () => router.push({ name: "home", query: { new: "1" } }) },
  { id: "sidebar", label: "Toggle the sidebar", hint: "Layout · Ctrl B", run: toggleSidebar },
  { id: "agents-panel", label: "Toggle the agents panel", hint: "Layout", run: toggleAgents },
  { id: "focus", label: "Focus mode: hide or show the side panels", hint: "Layout", run: focusMode },
  { id: "reset-layout", label: "Reset panel sizes and visibility", hint: "Layout", run: resetLayout },
  { id: "welcome", label: "Getting started", hint: "Add a project, check your agents, pair a phone", run: () => router.push({ name: "welcome" }) },
  { id: "overview", label: "Go to Overview", hint: "Usage, cost, activity", run: () => router.push({ name: "overview" }) },
  { id: "runs", label: "Go to Runs", hint: "Go", run: () => router.push({ name: "home" }) },
  { id: "workspaces", label: "Go to Workspaces", hint: "Go", run: () => router.push({ name: "workspaces" }) },
  { id: "agents", label: "Go to Agents", hint: "Go", run: () => router.push({ name: "agents" }) },
  { id: "inbox", label: "Go to GitHub Inbox", hint: "Issues and pull requests", run: () => router.push({ name: "inbox" }) },
  { id: "flows", label: "Go to Flows", hint: "Go", run: () => router.push({ name: "flows" }) },
  { id: "devices", label: "Go to Devices", hint: "Go", run: () => router.push({ name: "devices" }) },
  { id: "settings", label: "Go to Settings", hint: "Go", run: () => router.push({ name: "settings" }) },
  ...recent.value.map((r) => ({ id: `ws-${r.workspace_id}`, label: `Open ${r.name}`, hint: "Recent workspace", run: () => router.push({ name: "project", params: { workspaceId: r.workspace_id } }) })),
  ...THEMES.map((t) => ({ id: `theme-${t.id}`, label: `Theme: ${t.name}`, hint: "Appearance", run: () => setTheme(t.id) })),
  { id: "sign-out", label: "Sign out", hint: "Account", run: async () => { await signOut(); await router.replace({ name: "sign-in" }); } },
]);

const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? commands.value.filter((c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)) : commands.value;
});

watch(() => palette.open, async (open) => {
  if (!open) return;
  query.value = "";
  active.value = 0;
  await nextTick();
  input.value?.focus();
});
watch(query, () => (active.value = 0));

async function choose(c: Command | undefined): Promise<void> {
  if (!c) return;
  closePalette();
  await c.run();
}
function onKey(e: KeyboardEvent): void {
  if (e.key === "ArrowDown") (e.preventDefault(), (active.value = Math.min(active.value + 1, shown.value.length - 1)));
  else if (e.key === "ArrowUp") (e.preventDefault(), (active.value = Math.max(active.value - 1, 0)));
  else if (e.key === "Enter") (e.preventDefault(), void choose(shown.value[active.value]));
  else if (e.key === "Escape") closePalette();
}
</script>

<template>
  <div v-if="palette.open" class="palette-backdrop" @mousedown.self="closePalette">
    <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette" @keydown="onKey">
      <input ref="input" v-model="query" class="palette-input" type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" :aria-activedescendant="shown[active] ? `pal-${shown[active]!.id}` : undefined" placeholder="Type a command or a workspace" autocomplete="off" spellcheck="false" />
      <ul id="palette-list" class="palette-list" role="listbox">
        <li v-for="(c, i) in shown" :id="`pal-${c.id}`" :key="c.id" role="option" :aria-selected="i === active" :class="{ on: i === active }" @mousemove="active = i" @click="choose(c)">
          <span>{{ c.label }}</span><span class="muted small">{{ c.hint }}</span>
        </li>
        <li v-if="!shown.length" class="muted small palette-empty">Nothing matches.</li>
      </ul>
    </div>
  </div>
</template>
