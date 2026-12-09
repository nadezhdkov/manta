/**
 * The on-screen keyboard shrinks the visual viewport but, on iOS, not the layout viewport. While a phone terminal is open
 * this publishes the visible height as `--vvh` and marks the page `kb-open` when the keyboard is up, so the terminal and its
 * key row stay above it and the bars that would hide behind it get out of the way. Returns the function that stops watching.
 */
export function watchKeyboard(root: HTMLElement = document.documentElement, vv: VisualViewport | null | undefined = typeof window !== "undefined" ? window.visualViewport : null, innerHeight: () => number = () => window.innerHeight): () => void {
  if (!vv) return () => {};
  const update = (): void => {
    root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    root.classList.toggle("kb-open", innerHeight() - vv.height > 120);
  };
  update();
  vv.addEventListener("resize", update);
  return () => {
    vv.removeEventListener("resize", update);
    root.style.removeProperty("--vvh");
    root.classList.remove("kb-open");
  };
}
