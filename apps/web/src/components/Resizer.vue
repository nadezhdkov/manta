<script setup lang="ts">
import { computed } from "vue";

/**
 * A drag handle between two panels. `axis` is the direction the panel grows when dragged away from its edge:
 * "x" for a column, "y" for a row; `grow` is 1 when dragging right/down makes the panel bigger and -1 when it makes it
 * smaller (a panel on the right of its handle). Arrow keys resize too, and a double click puts the size back.
 */
const props = defineProps<{ axis: "x" | "y"; grow: 1 | -1; value: number; min: number; max: number; label: string }>();
const emit = defineEmits<{ size: [px: number]; reset: [] }>();
const vertical = computed(() => props.axis === "x");

function down(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const start = props.axis === "x" ? e.clientX : e.clientY;
  const from = props.value;
  const move = (m: PointerEvent): void => emit("size", from + props.grow * ((props.axis === "x" ? m.clientX : m.clientY) - start));
  const up = (): void => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  e.preventDefault();
}

function key(e: KeyboardEvent): void {
  const step = e.shiftKey ? 48 : 16;
  const plus = props.axis === "x" ? "ArrowRight" : "ArrowDown";
  const minus = props.axis === "x" ? "ArrowLeft" : "ArrowUp";
  if (e.key === plus) (e.preventDefault(), emit("size", props.value + props.grow * step));
  else if (e.key === minus) (e.preventDefault(), emit("size", props.value - props.grow * step));
  else if (e.key === "Home") (e.preventDefault(), emit("size", props.min));
  else if (e.key === "End") (e.preventDefault(), emit("size", props.max));
}
</script>

<template>
  <div class="resizer" :class="vertical ? 'col' : 'row'" role="separator" tabindex="0" :aria-orientation="vertical ? 'vertical' : 'horizontal'" :aria-label="label" :aria-valuenow="value" :aria-valuemin="min" :aria-valuemax="max" title="Drag to resize; double-click to reset" @pointerdown="down" @keydown="key" @dblclick="emit('reset')"></div>
</template>
