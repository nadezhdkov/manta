<script setup lang="ts">
import { RouterLink, useRouter } from "vue-router";
import NavIcon from "../components/NavIcon.vue";
import { session, signOut } from "../state.ts";

/** The phone's "More" screen: what does not fit in the bottom bar. */
const router = useRouter();
async function leave(): Promise<void> {
  await signOut();
  void router.replace({ name: "sign-in" });
}
</script>

<template>
  <header class="page-head">
    <h1>More</h1>
    <p class="muted">{{ session.role === "device" ? "Signed in on this phone." : "Signed in as the owner." }}</p>
  </header>
  <ul class="rows more-list">
    <li><RouterLink :to="{ name: 'inbox' }" class="row-link"><NavIcon name="inbox" /><span class="row-title">GitHub Inbox</span><span class="muted small">Issues and pull requests</span></RouterLink></li>
    <li><RouterLink :to="{ name: 'devices' }" class="row-link"><NavIcon name="devices" /><span class="row-title">Devices</span><span class="muted small">Pair phones, allow terminals</span></RouterLink></li>
    <li><RouterLink :to="{ name: 'settings' }" class="row-link"><NavIcon name="settings" /><span class="row-title">Settings</span><span class="muted small">Theme</span></RouterLink></li>
  </ul>
  <button type="button" class="more-out" @click="leave">Sign out</button>
</template>
