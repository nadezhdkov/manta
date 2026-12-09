<script setup lang="ts">
import { THEMES, setTheme, theme, type ThemeChoice } from "../themes.ts";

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
  </section>
</template>
