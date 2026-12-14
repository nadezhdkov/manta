// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DictateButton from "../src/components/DictateButton.vue";
import { dictationSupported, joinSpoken } from "../src/lib/dictation.ts";

let rec: FakeRec | undefined;
class FakeRec {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() {
    rec = this;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.started = false;
    this.onend?.();
  }
  say(parts: Array<[string, boolean]>, from = 0) {
    this.onresult?.({ resultIndex: from, results: parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });
  }
}

beforeEach(() => {
  rec = undefined;
  localStorage.clear();
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  vi.stubGlobal("webkitSpeechRecognition", FakeRec);
});
afterEach(() => vi.unstubAllGlobals());

const mountIt = (value = "") => mount(DictateButton, { props: { modelValue: value, "onUpdate:modelValue": (v: string) => w.setProps({ modelValue: v }) } });
let w: ReturnType<typeof mountIt>;

describe("dictation", () => {
  it("joins spoken text to what is written, with one space", () => {
    expect(joinSpoken("", "olá")).toBe("olá");
    expect(joinSpoken("Fix the", " bug ")).toBe("Fix the bug");
    expect(joinSpoken("line\n", "next")).toBe("line\nnext");
    expect(joinSpoken("keep", "  ")).toBe("keep");
  });

  it("is hidden when the browser cannot dictate or the page is not secure", () => {
    vi.unstubAllGlobals();
    expect(dictationSupported()).toBe(false);
    expect(mount(DictateButton, { props: { modelValue: "" } }).find("button").exists()).toBe(false);
    vi.stubGlobal("webkitSpeechRecognition", FakeRec);
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    expect(dictationSupported()).toBe(false);
  });

  it("the first time it says where the audio goes and waits for a yes; no microphone before that", async () => {
    w = mountIt();
    await w.find(".dictate-btn").trigger("click");
    expect(w.find(".dictate-ask").text()).toContain("speech service");
    expect(rec).toBeUndefined();
    await w.findAll(".dictate-ask button")[1]!.trigger("click"); // Cancel
    expect(w.find(".dictate-ask").exists()).toBe(false);
    expect(rec).toBeUndefined();
    await w.find(".dictate-btn").trigger("click");
    await w.find(".dictate-ask .primary").trigger("click");
    expect(rec?.started).toBe(true);
    expect(localStorage.getItem("manta.dictation.ok")).toBe("1");
  });

  it("adds what is heard after the existing text, live, and stops on a second tap", async () => {
    localStorage.setItem("manta.dictation.ok", "1");
    w = mountIt("Add a test for");
    await w.find(".dictate-btn").trigger("click");
    expect(rec?.interimResults).toBe(true);
    rec!.say([["the parser", false]]);
    await flushPromises();
    expect(w.props("modelValue")).toBe("Add a test for the parser");
    rec!.say([["the parser", true], [" and the lexer", false]]);
    await flushPromises();
    expect(w.props("modelValue")).toBe("Add a test for the parser and the lexer");
    expect(w.find(".dictate-btn").attributes("aria-pressed")).toBe("true");
    await w.find(".dictate-btn").trigger("click");
    expect(w.find(".dictate-btn").attributes("aria-pressed")).toBe("false");
    expect(w.props("modelValue")).toBe("Add a test for the parser and the lexer");
  });

  it("says why when the microphone is refused, and stays quiet when nothing was said", async () => {
    localStorage.setItem("manta.dictation.ok", "1");
    w = mountIt();
    await w.find(".dictate-btn").trigger("click");
    rec!.onerror?.({ error: "not-allowed" });
    rec!.stop();
    await flushPromises();
    expect(w.find(".error").text()).toContain("microphone is blocked");
    await w.find(".dictate-btn").trigger("click");
    rec!.onerror?.({ error: "no-speech" });
    rec!.stop();
    await flushPromises();
    expect(w.find(".error").exists()).toBe(false);
  });
});
