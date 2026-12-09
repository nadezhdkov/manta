<script setup lang="ts">
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import NavIcon from "./components/NavIcon.vue";
import { live, pending, session, signOut } from "./state.ts";

const router = useRouter();
const route = useRoute();
async function leave(): Promise<void> {
  await signOut();
  void router.replace({ name: "sign-in" });
}
</script>

<template>
  <header class="bar">
    <RouterLink to="/" class="brand" aria-label="Manta home">
      <img src="/manta-logo.svg" alt="" width="36" height="24" />
      <span>manta</span>
    </RouterLink>
    <nav v-if="session.signedIn" class="nav" aria-label="Main">
      <RouterLink to="/" :class="{ here: route.name === 'run' }"><NavIcon name="runs" />Runs</RouterLink>
      <RouterLink to="/workspaces" :class="{ here: route.name === 'project' }"><NavIcon name="workspaces" />Workspaces</RouterLink>
      <RouterLink to="/devices"><NavIcon name="devices" />Devices</RouterLink>
      <RouterLink to="/settings"><NavIcon name="settings" />Settings</RouterLink>
    </nav>
    <div v-if="session.signedIn" class="bar-end">
      <RouterLink v-if="pending.length" :to="{ name: 'run', params: { runRef: pending[0]!.run_id } }" class="badge tone-attention" :title="pending[0]!.summary">
        <span class="badge-icon" aria-hidden="true">◆</span>{{ pending.length }} waiting for you
      </RouterLink>
      <button class="link" type="button" @click="leave">Sign out</button>
    </div>
  </header>
  <p v-if="session.signedIn && live.state === 'reconnecting'" class="banner" role="status">Lost the live connection to the daemon; reconnecting…</p>
  <main class="page" :class="{ wide: route.meta.wide }"><RouterView /></main>
  <nav v-if="session.signedIn" class="tabbar" aria-label="Main">
    <RouterLink to="/" :class="{ here: route.name === 'run' }"><NavIcon name="runs" />Runs</RouterLink>
    <RouterLink to="/workspaces" :class="{ here: route.name === 'project' }"><NavIcon name="workspaces" />Workspaces</RouterLink>
    <RouterLink to="/devices"><NavIcon name="devices" />Devices</RouterLink>
    <RouterLink to="/settings"><NavIcon name="settings" />Settings</RouterLink>
  </nav>
</template>
