/** Manta's own window (apps/desktop, Tauri) sets this before any page script runs; a browser never does. */
export const inDesktopApp = (win: Window = window): boolean => (win as Window & { __MANTA_DESKTOP__?: boolean }).__MANTA_DESKTOP__ === true;
