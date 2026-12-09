<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api/client.ts";
import { pairWithCode, signIn } from "../state.ts";

const token = ref("");
const code = ref(typeof useRoute().query.code === "string" ? (useRoute().query.code as string) : "");
const deviceName = ref("My phone");
// A phone-sized screen is for pairing; a computer pastes the token.
const mode = ref<"code" | "token">(code.value || window.matchMedia?.("(max-width: 767px)").matches ? "code" : "token");
const error = ref("");
const busy = ref(false);
const route = useRoute();
const router = useRouter();

async function finish(): Promise<void> {
  // The code leaves the address bar (and the history) as soon as it has been used.
  const next = typeof route.query.next === "string" && route.query.next.startsWith("/") && !route.query.next.startsWith("//") ? route.query.next : "/";
  await router.replace(next);
}

async function submit(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    await signIn(token.value);
    await finish();
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 401 ? "That token is not the daemon's. Check <home>/token." : e instanceof Error ? e.message : "could not sign in";
  } finally {
    busy.value = false;
  }
}

async function pair(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    await pairWithCode(code.value, deviceName.value);
    await finish();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "could not pair";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card narrow">
    <h1>Sign in</h1>
    <p class="muted">On the computer running Manta, the easy way in is <code>make start</code>: it opens this app already signed in. <code>make login</code> prints a link if it did not.</p>
    <div class="tabs" role="tablist" aria-label="How to sign in">
      <button type="button" role="tab" :aria-selected="mode === 'code'" :class="{ active: mode === 'code' }" @click="mode = 'code'; error = ''">Pair with a code</button>
      <button type="button" role="tab" :aria-selected="mode === 'token'" :class="{ active: mode === 'token' }" @click="mode = 'token'; error = ''">Use the token</button>
    </div>
    <form v-if="mode === 'code'" @submit.prevent="pair">
      <p class="muted">On your computer, open Manta, go to Devices and make a pairing code. Type it here.</p>
      <label for="code">Pairing code</label>
      <input id="code" v-model="code" class="code-input" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" placeholder="ABCD-EFGH" required />
      <label for="device-name">Name this phone</label>
      <input id="device-name" v-model="deviceName" autocomplete="off" maxlength="60" required />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button class="primary" type="submit" :disabled="busy">{{ busy ? "Pairing…" : "Pair" }}</button>
    </form>
    <template v-else>
    <p class="muted">Paste the token from <code>~/.manta/token</code> on the machine running <code>mantad</code>. It stays in this tab and is gone when you close it.</p>
    <form @submit.prevent="submit">
      <label for="token">Token</label>
      <input id="token" v-model="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button class="primary" type="submit" :disabled="busy">{{ busy ? "Checking…" : "Sign in" }}</button>
    </form>
    </template>
  </section>
</template>
