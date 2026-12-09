import { reactive } from "vue";

/** The command palette (⌘K / Ctrl+K): open or closed, shared by the top bar's button and the keyboard. */
export const palette = reactive({ open: false });
export const openPalette = (): void => void (palette.open = true);
export const closePalette = (): void => void (palette.open = false);
export const togglePalette = (): void => void (palette.open = !palette.open);
