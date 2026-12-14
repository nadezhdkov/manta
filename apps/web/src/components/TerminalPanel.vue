<script setup lang="ts">
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { Api, tokenStore } from "../api/client.ts";
import { followTerminal } from "../api/terminal-stream.ts";
import type { TerminalInfo } from "../api/types.ts";
import { adoptStyles } from "../lib/csp-styles.ts";
import { LIMITS, layout, resetSize, setSize } from "../layout.ts";
import { theme } from "../themes.ts";
import { applyCtrl } from "../lib/keys.ts";
import { liveBytes, LIVE_RESET_AT } from "../lib/live-input.ts";
import { watchKeyboard } from "../lib/viewport.ts";
import KeyRow from "./KeyRow.vue";
import Resizer from "./Resizer.vue";

const props = defineProps<{ workspaceId: string; /** On a phone: fills its screen and shows the key row. */ phone?: boolean }>();
/** Ctrl is armed by the key row and applies to the next key typed or tapped. */
const ctrl = ref(false);
const tabs = ref<TerminalInfo[]>([]);
const current = ref("");
const problem = ref("");
const host = ref<HTMLElement>();

type Live = { release: () => void; term: Terminal; fit: FitAddon; el: HTMLElement; abort: AbortController; sending: Promise<unknown>; observer: ResizeObserver };
const live = new Map<string, Live>();

/** The terminal wears the page's colours (the tokens of the active theme). */
function palette(): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(`--${name}`).trim() || fallback;
  return {
    background: v("bg", "#0b1220"), foreground: v("text", "#e6ecf5"), cursor: v("accent", "#2dd4bf"), cursorAccent: v("bg", "#0b1220"), selectionBackground: v("raised", "#17233b"),
    red: v("danger", "#f87171"), green: v("ok", "#6ee7b7"), yellow: v("attention", "#f5b544"), blue: v("syn-fn", "#7dd3fc"), magenta: v("syn-type", "#a5b4fc"), cyan: v("accent", "#2dd4bf"),
    brightRed: v("danger", "#f87171"), brightGreen: v("ok", "#6ee7b7"), brightYellow: v("attention", "#f5b544"), brightBlue: v("syn-fn", "#7dd3fc"), brightMagenta: v("syn-type", "#a5b4fc"), brightCyan: v("accent", "#2dd4bf"),
    brightBlack: v("muted", "#8a97ad"),
  };
}

/** Builds the xterm for a terminal the daemon has, wires it both ways, and attaches to its output. */
function attach(info: TerminalInfo, el: HTMLElement): void {
  if (live.has(info.id)) return;
  const term = new Terminal({ fontFamily: getComputedStyle(document.body).getPropertyValue("--mono") || "monospace", fontSize: 13, cursorBlink: true, scrollback: 5000, theme: palette(), allowProposedApi: false });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  if (props.phone && term.textarea) (term.textarea.inputMode = "none"), (term.textarea.tabIndex = -1); // the live field takes the keyboard instead
  const abort = new AbortController();
  const entry: Live = { release: adoptStyles(el), term, fit, el, abort, sending: Promise.resolve(), observer: new ResizeObserver(() => refit(info.id)) };
  entry.observer.observe(el);
  live.set(info.id, entry);
  // Keystrokes go in order, one request at a time; a failure ends the terminal's tab rather than losing input silently.
  term.onData((data) => send(info.id, data));
  void followTerminal({ id: info.id, token: tokenStore.get, signal: abort.signal, onOutput: (d) => term.write(d), onEnd: () => void ended(info.id) });
  refit(info.id);
}

/** One keystroke (or paste) to a terminal, with Ctrl applied when armed. */
function send(id: string, raw: string): void {
  const l = live.get(id);
  if (!l) return;
  const data = ctrl.value ? applyCtrl(raw) : raw;
  ctrl.value = false;
  l.sending = l.sending.then(() => Api.terminalInput(id, data)).catch(() => void ended(id));
}
const sendKey = (data: string): void => send(current.value, data);

// Live mode (phones): the keyboard types into our own field, and what changes in it goes to the terminal as a diff. xterm's own
// text area is left out of it, because a phone keyboard rewrites the whole word it is composing, and xterm would send it all again.
const liveField = ref<HTMLInputElement>();
let mirror = "";
function liveInput(ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const bytes = liveBytes(mirror, el.value);
  mirror = el.value;
  if (bytes) send(current.value, ctrl.value && bytes.length === 1 ? applyCtrl(bytes) : bytes);
  if (!(ev as InputEvent).isComposing && el.value.length > LIVE_RESET_AT) (el.value = ""), (mirror = "");
}
function liveKey(ev: KeyboardEvent): void {
  if (ev.key === "Enter") {
    ev.preventDefault();
    sendKey("\r");
    (liveField.value!.value = ""), (mirror = "");
  } else if (ev.key === "Backspace" && mirror === "") {
    sendKey("\x7f"); // nothing in the field to take back: the key still reaches the shell
  }
}
const focusLive = (): void => liveField.value?.focus();

let resizeTimer: ReturnType<typeof setTimeout> | undefined;
function refit(id: string): void {
  const l = live.get(id);
  if (!l || !l.el.offsetWidth) return; // hidden: fit when shown again
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    try {
      l.fit.fit();
      void Api.terminalResize(id, l.term.cols, l.term.rows).catch(() => {});
    } catch {
      // not laid out yet
    }
  }, 80);
}

function drop(id: string): void {
  const l = live.get(id);
  if (!l) return;
  l.abort.abort();
  l.observer.disconnect();
  l.release();
  l.term.dispose();
  l.el.remove();
  live.delete(id);
}

async function ended(id: string): Promise<void> {
  drop(id);
  tabs.value = tabs.value.filter((t) => t.id !== id);
  if (current.value === id) current.value = tabs.value[0]?.id ?? "";
}

async function open(): Promise<void> {
  problem.value = "";
  try {
    const info = await Api.openTerminal(props.workspaceId, 80, 24);
    tabs.value = [...tabs.value, info];
    current.value = info.id;
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not open a terminal";
  }
}

async function close(id: string): Promise<void> {
  try {
    await Api.closeTerminal(id);
  } catch {
    // already gone
  }
  await ended(id);
}

/** Makes an element for each terminal inside the host and attaches xterm once it is in the page. */
watch([tabs, current], async () => {
  await nextTick();
  for (const info of tabs.value) {
    let el = host.value?.querySelector<HTMLElement>(`[data-term="${info.id}"]`);
    if (!el && host.value) {
      el = document.createElement("div");
      el.className = "term-screen";
      el.dataset.term = info.id;
      host.value.appendChild(el);
    }
    if (el) {
      el.hidden = info.id !== current.value;
      if (!live.has(info.id)) attach(info, el);
      else if (info.id === current.value) {
        refit(info.id);
        live.get(info.id)!.term.focus();
      }
    }
  }
}, { deep: true });

watch(() => theme.active, () => {
  const p = palette();
  for (const l of live.values()) l.term.options.theme = p;
});

let unwatchKeyboard = (): void => {};
onMounted(async () => {
  if (props.phone) unwatchKeyboard = watchKeyboard();
  try {
    tabs.value = await Api.terminals(props.workspaceId); // a reload finds the shells it left
    current.value = tabs.value[0]?.id ?? "";
    if (!tabs.value.length) await open();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "could not reach the terminals";
  }
});
onUnmounted(() => {
  unwatchKeyboard();
  clearTimeout(resizeTimer);
  for (const id of [...live.keys()]) drop(id); // the shells stay in the daemon; only this view lets go
});
</script>

<template>
  <section class="term-dock" :class="{ phone }" aria-label="Terminals">
    <Resizer v-if="!phone" class="resize-dock" axis="y" :grow="-1" :value="layout.dockH" :min="LIMITS.dockH[0]" :max="LIMITS.dockH[1]" label="Resize the terminal" @size="setSize('dockH', $event)" @reset="resetSize('dockH')" />
    <div class="term-tabs" role="tablist">
      <button v-for="(t, i) in tabs" :key="t.id" type="button" role="tab" class="term-tab" :class="{ on: t.id === current }" :aria-selected="t.id === current" @click="current = t.id">
        Terminal {{ i + 1 }}
        <span class="term-x" role="button" :aria-label="`Close terminal ${i + 1}`" tabindex="0" @click.stop="close(t.id)" @keydown.enter.stop.prevent="close(t.id)">×</span>
      </button>
      <button type="button" class="term-new" aria-label="New terminal" title="New terminal" @click="open">+</button>
      <span v-if="problem" class="error small" role="alert">{{ problem }}</span>
    </div>
    <div ref="host" class="term-host" @click="phone && focusLive()"></div>
    <input v-if="phone" ref="liveField" class="live-field" type="text" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="send" aria-label="Type into the terminal" placeholder="Type here" @input="liveInput" @keydown="liveKey" />
    <KeyRow v-if="phone" :ctrl="ctrl" @key="sendKey" @ctrl="ctrl = !ctrl" />
  </section>
</template>
