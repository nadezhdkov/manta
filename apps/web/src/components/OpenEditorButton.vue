<script setup lang="ts">
import { ref } from "vue";
import { Api } from "../api/client.ts";
import { editorTheme } from "../themes.ts";

const props = defineProps<{ workspaceId: string }>();
const busy = ref(false);
const problem = ref("");

/**
 * Opens the workspace's VS Code in a new tab. The tab is opened at once, inside the click, because a browser blocks
 * one opened after an await; it is pointed at the editor when the daemon has started it (a few seconds the first time).
 */
async function open(): Promise<void> {
  busy.value = true;
  problem.value = "";
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    const { url } = await Api.openCode(props.workspaceId, editorTheme());
    if (tab) tab.location.href = url;
    else window.location.assign(url);
  } catch (e) {
    tab?.close();
    problem.value = e instanceof Error ? e.message : "could not open the editor";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <span class="editor desktop-only">
    <button type="button" class="link" title="Open this editor in its own browser tab" :disabled="busy" @click="open">{{ busy ? "Opening…" : "Pop out" }}</button>
    <span v-if="problem" class="error small" role="alert">{{ problem }}</span>
  </span>
</template>
