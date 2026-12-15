// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { Project } from "../src/api/types.ts";
import ProjectPicker from "../src/components/ProjectPicker.vue";
import { TONES, groupByParent, parentOf, projectTone, searchProjects } from "../src/lib/projects.ts";

const proj = (id: string, name: string, path = `/home/me/code/${name}`): Project => ({ id, name, path, repo: null, added_at: "", removed_at: null });

describe("finding and grouping projects", () => {
  const list = [proj("a", "site", "/x/web/site"), proj("b", "api-web", "/x/api-web"), proj("c", "tools", "/x/web/tools")];
  it("puts hits in the name before hits in the path, and keeps the order when nothing is typed", () => {
    expect(searchProjects(list, "web").map((p) => p.id)).toEqual(["b", "a", "c"]);
    expect(searchProjects(list, "  ").map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(searchProjects(list, "nope")).toEqual([]);
  });
  it("gives a project the same colour every time", () => {
    expect(projectTone("uira")).toBe(projectTone("uira"));
    for (const n of ["", "a", "manta", "vestaaccounting.com.br"]) expect(projectTone(n)).toBeGreaterThanOrEqual(0), expect(projectTone(n)).toBeLessThan(TONES);
  });
  it("groups found folders by the folder that holds them", () => {
    expect(parentOf("/home/me/IdeaProjects/forja/")).toEqual({ dir: "/home/me/IdeaProjects", label: "IdeaProjects" });
    expect(parentOf("/top")).toEqual({ dir: "/", label: "/" });
    const g = groupByParent([{ name: "a", path: "/p/one/a" }, { name: "b", path: "/p/two/b" }, { name: "c", path: "/p/one/c" }]);
    expect(g.map((x) => [x.label, x.items.map((i) => i.name)])).toEqual([["one", ["a", "c"]], ["two", ["b"]]]);
  });
});

describe("ProjectPicker", () => {
  const many = ["uira", "manta", "forja", "site", "mava", "axiom", "licitare"].map((n, i) => proj(`p${i}`, n));
  it("shows the chosen project and picks another from the list", async () => {
    const w = mount(ProjectPicker, { props: { projects: many.slice(0, 2), modelValue: "p0" }, attachTo: document.body });
    expect(w.find("#project").text()).toContain("uira");
    expect(w.find(".pp-search").exists()).toBe(false); // two projects need no search
    await w.find("#project").trigger("click");
    expect(w.find('[role="option"][aria-selected="true"]').text()).toContain("uira");
    await w.findAll('[role="option"]')[1]!.trigger("click");
    expect(w.emitted("update:modelValue")).toEqual([["p1"]]);
    expect(w.find(".pp-panel").exists()).toBe(false);
    w.unmount();
  });
  it("searches when there are many, and Enter takes the first match", async () => {
    const w = mount(ProjectPicker, { props: { projects: many, modelValue: "p0" }, attachTo: document.body });
    await w.find("#project").trigger("click");
    await w.find(".pp-search").setValue("lic");
    expect(w.findAll('[role="option"]').map((o) => o.text())).toEqual([expect.stringContaining("licitare")]);
    await w.find(".pp-panel").trigger("keydown", { key: "Enter" });
    expect(w.emitted("update:modelValue")).toEqual([["p6"]]);
    w.unmount();
  });
  it("closes on Escape and asks to add a project from its footer", async () => {
    const w = mount(ProjectPicker, { props: { projects: many, modelValue: "p0" }, attachTo: document.body });
    await w.find("#project").trigger("click");
    await w.find(".pp-panel").trigger("keydown", { key: "Escape" });
    expect(w.find(".pp-panel").exists()).toBe(false);
    await w.find("#project").trigger("click");
    await w.find(".pp-add").trigger("click");
    expect(w.emitted("add")).toHaveLength(1);
    w.unmount();
  });
});
