/**
 * The daemon serves the app with `style-src 'self'`: a `<style>` element made by a script is blocked, which is how xterm.js
 * paints its colours, font and cell sizes. This copies the text of every `<style>` inside `root` into a constructable
 * stylesheet, which that policy allows, and keeps it in step when xterm rewrites them (a new theme, a new font size).
 * Returns a function that stops and removes what it added.
 */
export function adoptStyles(root: Element): () => void {
  if (typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) return () => {};
  const sheets = new Map<HTMLStyleElement, CSSStyleSheet>();
  const sync = (): void => {
    for (const el of root.querySelectorAll("style")) {
      let sheet = sheets.get(el);
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheets.set(el, sheet);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
      const text = el.textContent ?? "";
      if (sheet.cssRules.length === 0 || (sheet as CSSStyleSheet & { __text?: string }).__text !== text) {
        sheet.replaceSync(text);
        (sheet as CSSStyleSheet & { __text?: string }).__text = text;
      }
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  sync();
  return () => {
    observer.disconnect();
    const mine = new Set(sheets.values());
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => !mine.has(s));
    sheets.clear();
  };
}
