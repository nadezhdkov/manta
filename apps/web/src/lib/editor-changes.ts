import { type Extension, type Range, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import type { ChangeMarks } from "./editor-diff.ts";

/** Draws a change set inside the code: added lines tinted green with a bar on the left, removed lines shown in red between the others. */
export const setChanges = StateEffect.define<ChangeMarks>();

const addedLine = Decoration.line({ class: "cm-change-added" });

class RemovedLines extends WidgetType {
  constructor(readonly lines: readonly string[]) {
    super();
  }
  eq(other: RemovedLines): boolean {
    return other.lines.length === this.lines.length && other.lines.every((l, i) => l === this.lines[i]);
  }
  toDOM(): HTMLElement {
    const box = document.createElement("div");
    box.className = "cm-change-removed";
    for (const text of this.lines) {
      const row = document.createElement("div");
      row.textContent = `− ${text}`; // text content, never markup: the file's own text is data
      box.append(row);
    }
    return box;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

function build(state: EditorState, marks: ChangeMarks): DecorationSet {
  const total = state.doc.lines;
  const ranges: Range<Decoration>[] = [];
  for (const n of marks.added) if (n >= 1 && n <= total) ranges.push(addedLine.range(state.doc.line(n).from));
  for (const r of marks.removed) {
    const inside = r.before >= 1 && r.before <= total;
    const at = inside ? state.doc.line(r.before).from : state.doc.length;
    ranges.push(Decoration.widget({ widget: new RemovedLines(r.lines), block: true, side: inside ? -1 : 1 }).range(at));
  }
  return Decoration.set(ranges, true);
}

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes); // typing moves the marks with the text
    for (const e of tr.effects) if (e.is(setChanges)) next = build(tr.state, e.value);
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const changesExtension: Extension = [
  field,
  EditorView.theme({
    ".cm-change-added": { backgroundColor: "color-mix(in srgb, var(--ok) 13%, transparent)", boxShadow: "inset 3px 0 0 var(--ok)" },
    ".cm-change-removed": { backgroundColor: "color-mix(in srgb, var(--danger) 13%, transparent)", boxShadow: "inset 3px 0 0 var(--danger)", color: "var(--danger)", padding: "0 0 0 6px", whiteSpace: "pre", opacity: "0.95" },
  }),
];
