<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api/client.ts";
import { signIn } from "../state.ts";

const token = ref("");
const error = ref("");
const busy = ref(false);
const route = useRoute();
const router = useRouter();

async function submit(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    await signIn(token.value);
    const next = typeof route.query.next === "string" && route.query.next.startsWith("/") && !route.query.next.startsWith("//") ? route.query.next : "/";
    await router.replace(next);
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 401 ? "That token is not the daemon's. Check <home>/token." : e instanceof Error ? e.message : "could not sign in";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card narrow">
    <h1>Sign in</h1>
    <p class="muted">Paste the token from <code>~/.manta/token</code> on the machine running <code>mantad</code>. It stays in this tab and is gone when you close it.</p>
    <form @submit.prevent="submit">
      <label for="token">Token</label>
      <input id="token" v-model="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button class="primary" type="submit" :disabled="busy">{{ busy ? "Checking…" : "Sign in" }}</button>
    </form>
  </section>
</template>
