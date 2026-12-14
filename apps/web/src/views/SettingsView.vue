<script setup lang="ts">
import { onMounted, ref } from "vue";
import { Api } from "../api/client.ts";
import type { PushInfo } from "../api/types.ts";
import { disablePush, enablePush, pushSupport, updatePrefs, type PushPrefs } from "../push.ts";
import { session } from "../state.ts";
import { THEMES, setTheme, theme, type ThemeChoice } from "../themes.ts";

// Notifications (opt-in, per phone: ADR 0012).
const support = pushSupport();
const info = ref<PushInfo | null>(null);
const prefs = ref<PushPrefs>({ approval: true, done: true, failed: true });
const pushBusy = ref(false);
const pushError = ref("");
onMounted(async () => {
  try {
    info.value = await Api.pushInfo();
    if (info.value.subscribed) prefs.value = { approval: info.value.approval ?? true, done: info.value.done ?? true, failed: info.value.failed ?? true };
  } catch {
    info.value = null;
  }
});
async function toggle(box: HTMLInputElement): Promise<void> {
  const on = box.checked;
  if (!info.value) return;
  pushBusy.value = true;
  pushError.value = "";
  try {
    if (on) await enablePush(info.value.public_key ?? "", prefs.value);
    else await disablePush();
    info.value = { ...info.value, subscribed: on };
  } catch (e) {
    pushError.value = e instanceof Error ? e.message : "could not change notifications";
  } finally {
    pushBusy.value = false;
    // The box flips as soon as it is tapped; if the browser's question was refused (or anything failed) it must go back.
    box.checked = info.value?.subscribed ?? false;
  }
}
async function changed(): Promise<void> {
  if (!info.value?.subscribed) return;
  pushError.value = "";
  try {
    await updatePrefs(prefs.value);
  } catch (e) {
    pushError.value = e instanceof Error ? e.message : "could not save";
  }
}

const choices: ReadonlyArray<{ id: ThemeChoice; name: string; blurb: string; preview: string }> = [
  { id: "system", name: "System", blurb: "Studio Dark or Studio Light, following this device.", preview: "studio-dark" },
  ...THEMES.map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, preview: t.id })),
];
</script>

<template>
  <section class="card">
    <h1>Settings</h1>
    <fieldset class="themes">
      <legend>Theme</legend>
      <p class="muted small">Saved on this device only; each phone and computer picks its own.</p>
      <label v-for="c in choices" :key="c.id" class="theme" :class="{ chosen: theme.choice === c.id }">
        <input type="radio" name="theme" class="sr" :value="c.id" :checked="theme.choice === c.id" @change="setTheme(c.id)" />
        <span class="theme-preview" :data-theme="c.preview" aria-hidden="true">
          <span class="pv-bar"><i class="pv-dot"></i><i class="pv-dot"></i><i class="pv-dot"></i></span>
          <span class="pv-code">
            <span><b class="pv-k">const</b> <b class="pv-v">run</b> = <b class="pv-f">start</b>(<b class="pv-s">"task"</b>)</span>
            <span class="pv-c">// waiting for a review</span>
          </span>
          <span class="pv-chips"><i class="pv-accent"></i><i class="pv-attn"></i><i class="pv-ok"></i><i class="pv-bad"></i></span>
        </span>
        <span class="theme-name">{{ c.name }}<span v-if="theme.choice === c.id" class="theme-on"> · selected</span></span>
        <span class="muted small">{{ c.blurb }}</span>
      </label>
    </fieldset>
    <fieldset class="notify" aria-label="Notifications">
      <legend>Notifications</legend>
      <p v-if="session.role !== 'device'" class="muted small">Notifications are set up on each paired phone, from its own Settings; this computer shows pending approvals with the bell in the top bar.</p>
      <p v-else-if="info && !info.https" class="muted small" role="status">Notifications need Manta to be reached over HTTPS (for example <code>tailscale serve</code> with <code>MANTA_HTTPS=1</code>). Over plain HTTP the browser does not allow them.</p>
      <p v-else-if="support === 'insecure'" class="muted small" role="status">This page is not a secure context, so the browser does not allow notifications. Open Manta by its HTTPS address.</p>
      <p v-else-if="support === 'unsupported'" class="muted small" role="status">This browser cannot receive Web Push. On an iPhone, add Manta to the Home Screen first.</p>
      <template v-else-if="info">
        <p class="muted small">Off by default. A notification carries only the run's name and its state, with a link back here; never what an agent wrote.</p>
        <label class="check"><input type="checkbox" :checked="info.subscribed" :disabled="pushBusy" @change="toggle($event.target as HTMLInputElement)" /> Notify this device</label>
        <p v-if="pushBusy" class="muted small" role="status">Waiting for your answer to the browser's question…</p>
        <div v-show="info.subscribed" class="notify-kinds">
          <label class="check"><input v-model="prefs.approval" type="checkbox" @change="changed" /> A run needs my approval</label>
          <label class="check"><input v-model="prefs.done" type="checkbox" @change="changed" /> A run is done</label>
          <label class="check"><input v-model="prefs.failed" type="checkbox" @change="changed" /> A run failed</label>
        </div>
        <p v-if="pushError" class="error" role="alert">{{ pushError }}</p>
      </template>
    </fieldset>
  </section>
</template>
