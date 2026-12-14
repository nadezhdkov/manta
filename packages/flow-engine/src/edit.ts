// Written for Manta (Flow Studio, ADR 0015, decision 5): edits a Flow's YAML text through the `yaml` library's Document, so
// what a gesture does not touch (comments, order, quoting, blank lines) stays as it was. The text is the only source of truth.
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from "yaml";

/** The properties the canvas may set, and on which node types. Anything else is edited as text. */
const FIELDS: Record<string, readonly string[]> = {
  trigger: ["name", "when"],
  agent: ["name", "when", "profile"],
  action: ["name", "when", "uses"],
  approval: ["name", "when"],
  human: ["name", "when", "instructions"],
  loop: ["name", "when", "until", "max_iterations"],
};
export type SettableField = "name" | "when" | "profile" | "uses" | "instructions" | "until" | "max_iterations";
export type NewNodeType = "agent" | "action" | "human";

export type FlowEdit =
  | { op: "set"; node: string; field: SettableField; value: string | number | null }
  | { op: "move"; node: string; by: -1 | 1 }
  | { op: "add"; type: NewNodeType; after: string | null }
  | { op: "remove"; node: string };

export type EditResult = { ok: true; yaml: string; node?: string } | { ok: false; error: string };

const NEW_NODE: Record<NewNodeType, { id: string; body: Record<string, string> }> = {
  agent: { id: "agent", body: { profile: "implementer" } },
  action: { id: "check", body: { uses: "verification.run" } },
  human: { id: "human_step", body: { instructions: "Review the workspace and hand it back." } },
};

const fail = (error: string): EditResult => ({ ok: false, error });
const text = (v: unknown): string => (isScalar(v) ? String(v.value) : "");

type Found = { map: YAMLMap; parent: YAMLSeq; top: boolean };

function findNode(doc: Document, id: string): Found | undefined {
  const nodes = doc.get("nodes");
  if (!isSeq(nodes)) return undefined;
  for (const item of nodes.items) {
    if (!isMap(item)) continue;
    if (text(item.get("id", true)) === id) return { map: item, parent: nodes, top: true };
    const body = item.get("body", true);
    if (isSeq(body)) for (const b of body.items) if (isMap(b) && text(b.get("id", true)) === id) return { map: b, parent: body, top: false };
  }
  return undefined;
}

function allIds(doc: Document): Set<string> {
  const ids = new Set<string>();
  const nodes = doc.get("nodes");
  if (!isSeq(nodes)) return ids;
  for (const item of nodes.items) {
    if (!isMap(item)) continue;
    ids.add(text(item.get("id", true)));
    const body = item.get("body", true);
    if (isSeq(body)) for (const b of body.items) if (isMap(b)) ids.add(text(b.get("id", true)));
  }
  return ids;
}

/** The top-level order the `edges` chain gives, as the engine reads it. */
function order(doc: Document): string[] {
  const edges = doc.get("edges", true);
  if (!isSeq(edges)) return [];
  const ids = edges.items.flatMap((e) => text(e).split("->").map((s) => s.trim()));
  const out: string[] = [];
  for (const id of ids) if (id && out.at(-1) !== id) out.push(id);
  return out;
}

/** Writes a new order back in the style the file already uses: a list of single names stays a list, a chain stays a chain. */
function setOrder(doc: Document, ids: string[]): void {
  const edges = doc.get("edges", true);
  const singles = isSeq(edges) && edges.items.length > 1 && edges.items.every((e) => !text(e).includes("->"));
  doc.set("edges", singles || ids.length === 1 ? ids : [ids.join(" -> ")]);
}

export function editFlow(source: string, edit: FlowEdit): EditResult {
  const doc = parseDocument(source);
  if (doc.errors.length || !isMap(doc.contents)) return fail("the YAML does not parse: fix it in the text first");

  if (edit.op === "set") {
    const found = findNode(doc, edit.node);
    if (!found) return fail(`no node "${edit.node}"`);
    const type = text(found.map.get("type", true));
    if (!(FIELDS[type] ?? []).includes(edit.field)) return fail(`a ${type} node has no "${edit.field}" to set here`);
    let value = edit.value;
    if (edit.field === "max_iterations" && typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value);
    if (typeof value === "string" && edit.field !== "instructions") value = value.trim();
    if (value === null || value === "") {
      if (edit.field === "profile" || edit.field === "uses" || edit.field === "until" || edit.field === "max_iterations") return fail(`"${edit.field}" cannot be empty`);
      found.map.delete(edit.field);
    } else found.map.set(edit.field, value);
    return { ok: true, yaml: doc.toString({ lineWidth: 0 }), node: edit.node };
  }

  if (edit.op === "move") {
    const ids = order(doc);
    const at = ids.indexOf(edit.node);
    if (at < 0) return fail(`"${edit.node}" is not a top-level node: steps inside a loop keep their order`);
    const to = at + edit.by;
    if (to < 0 || to >= ids.length) return fail(`"${edit.node}" is already ${edit.by < 0 ? "first" : "last"}`);
    [ids[at], ids[to]] = [ids[to]!, ids[at]!];
    setOrder(doc, ids);
    return { ok: true, yaml: doc.toString({ lineWidth: 0 }), node: edit.node };
  }

  if (edit.op === "add") {
    const nodes = doc.get("nodes");
    if (!isSeq(nodes)) return fail("the Flow has no nodes list");
    const ids = order(doc);
    if (edit.after !== null && !ids.includes(edit.after)) return fail(`"${edit.after}" is not a top-level node`);
    const taken = allIds(doc);
    const base = NEW_NODE[edit.type];
    let id = base.id;
    for (let n = 2; taken.has(id); n++) id = `${base.id}_${n}`;
    nodes.add(doc.createNode({ id, type: edit.type, ...base.body }));
    const at = edit.after === null ? ids.length : ids.indexOf(edit.after) + 1;
    ids.splice(at, 0, id);
    setOrder(doc, ids);
    return { ok: true, yaml: doc.toString({ lineWidth: 0 }), node: id };
  }

  const found = findNode(doc, edit.node);
  if (!found) return fail(`no node "${edit.node}"`);
  if (found.parent.items.length === 1) return fail(found.top ? "a Flow needs at least one node" : "a loop needs at least one step in its body");
  found.parent.items = found.parent.items.filter((i) => i !== found.map);
  if (found.top) setOrder(doc, order(doc).filter((id) => id !== edit.node));
  return { ok: true, yaml: doc.toString({ lineWidth: 0 }) };
}
