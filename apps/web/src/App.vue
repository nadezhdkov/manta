<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import CommandPalette from "./components/CommandPalette.vue";
import NavIcon from "./components/NavIcon.vue";
import QuotaBar from "./components/QuotaBar.vue";
import Resizer from "./components/Resizer.vue";
import { LIMITS, focusMode, layout, resetSize, setSize, toggleAgents, toggleSidebar } from "./layout.ts";
import { projectTree, recent, refreshRecent } from "./lib/recent.ts";
import { openPalette, togglePalette } from "./palette.ts";
import { live, network, onLiveEvent, pending, session, signOut } from "./state.ts";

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
      <span v-if="session.signedIn" class="lights" role="group" aria-label="Window layout">
        <button type="button" class="light red" :aria-pressed="layout.agents" :aria-label="layout.agents ? 'Hide the agents panel' : 'Show the agents panel'" :title="layout.agents ? 'Hide the agents panel' : 'Show the agents panel'" @click="toggleAgents"></button>
        <button type="button" class="light yellow" :aria-pressed="layout.sidebar" :aria-label="layout.sidebar ? 'Hide the sidebar (Ctrl B)' : 'Show the sidebar (Ctrl B)'" :title="layout.sidebar ? 'Hide the sidebar (Ctrl B)' : 'Show the sidebar (Ctrl B)'" @click="toggleSidebar"></button>
        <button type="button" class="light green" aria-label="Focus mode: only the work" title="Focus mode: only the work" @click="focusMode"></button>
      </span>
      <RouterLink to="/" class="brand" aria-label="Manta home">
        <img src="/manta-logo.svg" alt="" width="36" height="24" />
        <span>manta</span>
      </RouterLink>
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

    <nav v-if="session.signedIn" class="rail" aria-label="Sections">
      <RouterLink :to="{ name: 'home', query: { new: '1' } }" class="rail-btn rail-new" title="New run" aria-label="New run"><NavIcon name="plus" /></RouterLink>
      <RouterLink :to="{ name: 'home' }" class="rail-btn" :class="{ here: route.name === 'run' }" title="Runs" aria-label="Runs"><NavIcon name="runs" /></RouterLink>
      <RouterLink :to="{ name: 'workspaces' }" class="rail-btn" :class="{ here: route.name === 'project' }" title="Workspaces" aria-label="Workspaces"><NavIcon name="workspaces" /></RouterLink>
      <RouterLink :to="{ name: 'overview' }" class="rail-btn" title="Overview" aria-label="Overview"><NavIcon name="overview" /></RouterLink>
      <RouterLink :to="{ name: 'agents' }" class="rail-btn" title="Agents" aria-label="Agents"><NavIcon name="agents" /></RouterLink>
      <RouterLink :to="{ name: 'flows' }" class="rail-btn" title="Flows" aria-label="Flows"><NavIcon name="flows" /></RouterLink>
      <RouterLink :to="{ name: 'inbox' }" class="rail-btn" title="GitHub Inbox" aria-label="GitHub Inbox"><NavIcon name="inbox" /></RouterLink>
      <RouterLink :to="{ name: 'devices' }" class="rail-btn" title="Devices" aria-label="Devices"><NavIcon name="devices" /></RouterLink>
      <span class="rail-gap"></span>
      <RouterLink :to="{ name: 'settings' }" class="rail-btn" title="Settings" aria-label="Settings"><NavIcon name="settings" /></RouterLink>
    </nav>

    <aside v-if="session.signedIn && layout.sidebar" class="sidebar" aria-label="Projects and sessions">
      <Resizer axis="x" :grow="1" :value="layout.sidebarW" :min="LIMITS.sidebarW[0]" :max="LIMITS.sidebarW[1]" label="Resize the sidebar" @size="setSize('sidebarW', $event)" @reset="resetSize('sidebarW')" />
      <RouterLink :to="{ name: 'home', query: { new: '1' } }" class="new-run"><NavIcon name="plus" />New run</RouterLink>
      <h2 class="side-title">Projects <span class="side-count">{{ projectTree.length }}</span>
        <RouterLink :to="{ name: 'home', hash: '#add-project' }" class="side-add" aria-label="Add a project" title="Add a project"><NavIcon name="plus" /></RouterLink>
      </h2>
      <ul class="side-projects">
        <li v-for="p in projectTree" :key="p.id">
          <details :open="p.workspaces.some((w) => w.id === here) || undefined">
            <summary><span class="dot" :class="p.active ? 'st-executing' : 'st-idle'" aria-hidden="true"></span>{{ p.name }}<span class="side-count">{{ p.workspaces.length }}</span></summary>
            <ul class="side-recent">
              <li v-for="w in p.workspaces" :key="w.id">
                <RouterLink :to="{ name: 'project', params: { workspaceId: w.id } }" :class="{ on: here === w.id }" :title="w.label">
                  <span class="dot" :class="`st-${w.status ?? 'idle'}`" aria-hidden="true"></span>{{ w.label }}
                </RouterLink>
              </li>
              <li v-if="!p.workspaces.length" class="muted small side-empty">No workspace yet. Start a run.</li>
            </ul>
          </details>
        </li>
        <li v-if="!projectTree.length" class="muted small side-empty">No project yet.</li>
      </ul>
      <h2 class="side-title">Recent <span class="side-count">{{ recent.length }}</span></h2>
      <ul class="side-recent">
        <li v-for="r in recent" :key="r.workspace_id">
          <RouterLink :to="{ name: 'project', params: { workspaceId: r.workspace_id } }" :class="{ on: here === r.workspace_id }" :title="`${r.name}: ${r.status}`">
            <span class="dot" :class="`st-${r.status}`" aria-hidden="true"></span>{{ r.name }}
          </RouterLink>
        </li>
        <li v-if="!recent.length" class="muted small side-empty">Nothing yet. Start a run.</li>
      </ul>
    </aside>

    <p v-if="!network.online" class="banner offline" role="status">You are offline. This is the last screen Manta loaded; nothing will change or send until the connection is back.</p>
    <p v-else-if="session.signedIn && live.state === 'reconnecting'" class="banner" role="status">Lost the live connection to the daemon; reconnecting…</p>
    <main class="page" :class="{ wide: route.meta.wide }"><RouterView /></main>
    <QuotaBar v-if="session.signedIn" class="statusbar" />
    <nav v-if="session.signedIn" class="tabbar" aria-label="Main">
      <RouterLink to="/" :class="{ here: route.name === 'run' }"><NavIcon name="runs" />Runs</RouterLink>
      <RouterLink to="/workspaces" :class="{ here: route.name === 'project' }"><NavIcon name="workspaces" />Projects</RouterLink>
      <RouterLink to="/agents"><NavIcon name="agents" />Agents</RouterLink>
      <RouterLink to="/overview"><NavIcon name="overview" />Overview</RouterLink>
      <RouterLink to="/more" :class="{ here: route.name === 'devices' || route.name === 'settings' }"><NavIcon name="more" />More</RouterLink>
    </nav>
    <CommandPalette v-if="session.signedIn" />
  </div>
</template>
