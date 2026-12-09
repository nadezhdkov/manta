<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import CommandPalette from "./components/CommandPalette.vue";
import NavIcon from "./components/NavIcon.vue";
import Resizer from "./components/Resizer.vue";
import { LIMITS, layout, resetSize, setSize, toggleSidebar } from "./layout.ts";
import { recent, refreshRecent } from "./lib/recent.ts";
import { openPalette, togglePalette } from "./palette.ts";
import { live, onLiveEvent, pending, session, signOut } from "./state.ts";

const router = useRouter();
const route = useRoute();
async function leave(): Promise<void> {
  await signOut();
  void router.replace({ name: "sign-in" });
}

/** ⌘K or Ctrl+K opens the command palette from anywhere. */
function onKey(e: KeyboardEvent): void {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "k") (e.preventDefault(), togglePalette());
  else if (k === "b") (e.preventDefault(), toggleSidebar()); // as in VS Code
}
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const initial = computed(() => (session.role === "device" ? "P" : "O"));
const here = computed(() => (route.name === "project" ? String(route.params.workspaceId ?? "") : ""));

let timer: ReturnType<typeof setTimeout> | undefined;
const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("run.") && !e.type.startsWith("workspace.")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void refreshRecent(), 400);
});
onMounted(() => {
  window.addEventListener("keydown", onKey);
  if (session.signedIn) void refreshRecent();
});
onUnmounted(() => (window.removeEventListener("keydown", onKey), stop(), clearTimeout(timer)));
</script>

<template>
  <div class="shell" :class="{ out: !session.signedIn, 'no-sidebar': !layout.sidebar }">
    <header class="topbar">
      <button v-if="session.signedIn" type="button" class="icon-btn panel-toggle" :aria-pressed="layout.sidebar" :aria-label="layout.sidebar ? 'Hide the sidebar' : 'Show the sidebar'" title="Sidebar (Ctrl B)" @click="toggleSidebar"><NavIcon name="sidebar" /></button>
      <RouterLink to="/" class="brand" aria-label="Manta home">
        <img src="/manta-logo.svg" alt="" width="36" height="24" />
        <span>manta</span>
      </RouterLink>
      <nav v-if="session.signedIn" class="topnav" aria-label="Sections">
        <RouterLink :to="{ name: 'home' }" :class="{ here: route.name === 'run' }">Runs</RouterLink>
        <RouterLink :to="{ name: 'workspaces' }" :class="{ here: route.name === 'project' }">Workspaces</RouterLink>
        <RouterLink :to="{ name: 'devices' }">Devices</RouterLink>
        <RouterLink :to="{ name: 'settings' }">Settings</RouterLink>
      </nav>
      <div v-if="session.signedIn" class="topbar-end">
        <button type="button" class="palette-btn" aria-label="Open the command palette" @click="openPalette"><NavIcon name="search" /><span class="palette-text">Search or run a command</span><kbd>{{ isMac ? "⌘K" : "Ctrl K" }}</kbd></button>
        <RouterLink v-if="pending.length" :to="{ name: 'run', params: { runRef: pending[0]!.run_id } }" class="icon-btn alert" :title="pending[0]!.summary" :aria-label="`${pending.length} waiting for you`"><NavIcon name="bell" /><span class="count">{{ pending.length }}</span></RouterLink>
        <span v-else class="icon-btn quiet" role="img" aria-label="Nothing is waiting for you"><NavIcon name="bell" /></span>
        <details class="menu">
          <summary class="avatar" :aria-label="session.role === 'device' ? 'Account: this phone' : 'Account: owner'">{{ initial }}</summary>
          <div class="menu-pop">
            <p class="muted small">{{ session.role === "device" ? "Signed in on this phone" : "Signed in as the owner" }}</p>
            <button type="button" class="link" @click="leave">Sign out</button>
          </div>
        </details>
      </div>
    </header>

    <aside v-if="session.signedIn && layout.sidebar" class="sidebar" aria-label="Projects and sessions">
      <Resizer axis="x" :grow="1" :value="layout.sidebarW" :min="LIMITS.sidebarW[0]" :max="LIMITS.sidebarW[1]" label="Resize the sidebar" @size="setSize('sidebarW', $event)" @reset="resetSize('sidebarW')" />
      <RouterLink :to="{ name: 'home', query: { new: '1' } }" class="new-run"><NavIcon name="plus" />New run</RouterLink>
      <nav class="side-nav" aria-label="Main">
        <RouterLink :to="{ name: 'home' }" :class="{ here: route.name === 'run' }"><NavIcon name="runs" />Runs</RouterLink>
        <RouterLink :to="{ name: 'workspaces' }" :class="{ here: route.name === 'project' }"><NavIcon name="workspaces" />Workspaces</RouterLink>
        <RouterLink :to="{ name: 'devices' }"><NavIcon name="devices" />Devices</RouterLink>
        <RouterLink :to="{ name: 'agents' }"><NavIcon name="agents" />Agents</RouterLink>
      </nav>
      <h2 class="side-title">Recent</h2>
      <ul class="side-recent">
        <li v-for="r in recent" :key="r.workspace_id">
          <RouterLink :to="{ name: 'project', params: { workspaceId: r.workspace_id } }" :class="{ on: here === r.workspace_id }" :title="`${r.name}: ${r.status}`">
            <span class="dot" :class="`st-${r.status}`" aria-hidden="true"></span>{{ r.name }}
          </RouterLink>
        </li>
        <li v-if="!recent.length" class="muted small side-empty">Nothing yet. Start a run.</li>
      </ul>
    </aside>

    <p v-if="session.signedIn && live.state === 'reconnecting'" class="banner" role="status">Lost the live connection to the daemon; reconnecting…</p>
    <main class="page" :class="{ wide: route.meta.wide }"><RouterView /></main>
    <nav v-if="session.signedIn" class="tabbar" aria-label="Main">
      <RouterLink to="/" :class="{ here: route.name === 'run' }"><NavIcon name="runs" />Runs</RouterLink>
      <RouterLink to="/workspaces" :class="{ here: route.name === 'project' }"><NavIcon name="workspaces" />Workspaces</RouterLink>
      <RouterLink to="/devices"><NavIcon name="devices" />Devices</RouterLink>
      <RouterLink to="/settings"><NavIcon name="settings" />Settings</RouterLink>
    </nav>
    <CommandPalette v-if="session.signedIn" />
  </div>
</template>
