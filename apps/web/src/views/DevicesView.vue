<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Api } from "../api/client.ts";
import QrCode from "../components/QrCode.vue";
import type { Device } from "../api/types.ts";
import { ago } from "../lib/format.ts";
import { install, promptInstall } from "../install.ts";
import { onLiveEvent, session } from "../state.ts";

const devices = ref<Device[]>([]);
const loaded = ref(false);
const problem = ref("");
const pairing = ref<{ code: string; expires_at: string; link?: string } | null>(null);
const busy = ref(false);

const isOwner = computed(() => session.role === "owner");
/**
 * A link a phone can use. The daemon's own address for itself (`MANTA_PUBLIC_URL`) wins; otherwise this page's address,
 * but only when it is not the computer's loopback, which a phone cannot reach.
 */
const link = computed(() => {
  if (!pairing.value) return "";
  if (pairing.value.link) return pairing.value.link;
  if (!/^https?:$/.test(location.protocol) || ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return "";
  return `${location.origin}/sign-in?code=${encodeURIComponent(pairing.value.code)}`;
});
const expires = computed(() => (pairing.value ? new Date(pairing.value.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""));

async function load(): Promise<void> {
  try {
    devices.value = await Api.devices();
    problem.value = "";
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not load";
  } finally {
    loaded.value = true;
  }
}

const agentCode = ref("");
async function startAgentPairing(): Promise<void> {
  problem.value = "";
  try {
    agentCode.value = (await Api.startPairing("agent")).code;
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not make a code";
  }
}

async function startPairing(): Promise<void> {
  busy.value = true;
  problem.value = "";
  try {
    pairing.value = await Api.startPairing();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not make a code";
  } finally {
    busy.value = false;
  }
}

async function allow(d: Device, grant: { terminal?: boolean; edit?: boolean }): Promise<void> {
  try {
    await Api.grantDevice(d.id, grant);
    await load();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not change this phone's permissions";
  }
}

async function revoke(d: Device): Promise<void> {
  if (!window.confirm(`Sign out “${d.name}”? It will need a new code to come back.`)) return;
  try {
    await Api.revokeDevice(d.id);
    await load();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not revoke";
  }
}

const stop = onLiveEvent((e) => {
  if (!e.type.startsWith("device.")) return;
  if (e.type === "device.paired") (pairing.value = null), (agentCode.value = ""); // the code was used
  void load();
});
onMounted(() => void load());
onUnmounted(stop);
</script>

<template>
  <p v-if="problem" class="error" role="alert">{{ problem }}</p>

  <section v-if="isOwner" class="card">
    <h2>Pair a phone</h2>
    <p class="muted">Open this app on the phone at the address it reaches this computer by (your Tailscale name), choose “Pair with a code”, and type the code. It works once and for five minutes.</p>
    <button v-if="!pairing" class="primary" type="button" :disabled="busy" @click="startPairing">{{ busy ? "Making a code…" : "Make a pairing code" }}</button>
    <div v-else class="pairing" role="status">
      <p class="code" aria-label="Pairing code">{{ pairing.code }}</p>
      <p class="muted small">Valid until {{ expires }}.</p>
      <template v-if="link">
        <QrCode :text="link" label="QR code that opens Manta on the phone with this pairing code" />
        <p class="small">Scan it with the phone's camera, or open <a :href="link">{{ link }}</a> on the phone.</p>
      </template>
      <p v-else class="muted small">A QR code needs the phone link to be set up. <RouterLink :to="{ name: 'welcome' }">Getting started</RouterLink> shows the few steps (it is optional); until then, type the code on the phone.</p>
      <button type="button" @click="startPairing">Make another</button>
    </div>
  </section>

  <section v-if="isOwner" class="card">
    <h2>Connect an agent tool (MCP)</h2>
    <p class="muted">Lets Claude Code, Codex or another MCP client start runs and read their state. It cannot approve, cancel, merge or change anything else: you do that here. On this computer run <code>pnpm --filter @manta/mcp exec manta-mcp pair CODE</code> with the code below (five minutes, once).</p>
    <button v-if="!agentCode" type="button" @click="startAgentPairing">Make a code for an agent tool</button>
    <p v-else class="code" role="status" aria-label="Agent client pairing code">{{ agentCode }}</p>
  </section>

  <section v-if="!install.standalone && (install.available || install.iosManual)" class="card">
    <h2>Install Manta on this phone</h2>
    <p v-if="install.available" class="muted">Installed, it opens like an app and keeps you signed in between launches.</p>
    <p v-else class="muted">On iPhone: tap Share, then “Add to Home Screen”. It then opens like an app and keeps you signed in between launches.</p>
    <button v-if="install.available" class="primary" type="button" @click="promptInstall">Install app</button>
  </section>

  <section class="card">
    <h2>Paired devices</h2>
    <p v-if="loaded && !devices.length" class="muted">None yet.</p>
    <ul class="list">
      <li v-for="d in devices" :key="d.id" class="row plain">
        <span class="row-main">
          <strong>{{ d.name }}<span v-if="d.id === session.deviceId" class="muted"> (this phone)</span><span v-if="d.kind === 'agent'" class="muted"> (agent tool)</span></strong>
          <span class="muted small">paired {{ ago(d.paired_at) }}<template v-if="d.terminal"> · may use terminals</template><template v-if="d.edit"> · may edit files</template></span>
        </span>
        <span class="row-side">
          <button v-if="isOwner && d.kind !== 'agent'" type="button" :aria-pressed="d.terminal" :title="d.terminal ? 'This phone can open terminals (a shell with your rights)' : 'Terminals are off for this phone'" @click="allow(d, { terminal: !d.terminal })">{{ d.terminal ? "Take back terminal" : "Allow terminal" }}</button>
          <button v-if="isOwner && d.kind !== 'agent'" type="button" :aria-pressed="d.edit" :title="d.edit ? 'This phone can edit files of a workspace you hold (not while an agent holds it)' : 'File edits are off for this phone: it can only read files'" @click="allow(d, { edit: !d.edit })">{{ d.edit ? "Take back file edits" : "Allow file edits" }}</button>
          <button v-if="isOwner" class="danger" type="button" @click="revoke(d)">Sign out</button>
        </span>
      </li>
    </ul>
  </section>
</template>
