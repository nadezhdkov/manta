/** Speech to text with the browser's own recognizer (Web Speech API). In Chrome the audio goes to Google's speech service; Manta never sees it. */
type Result = { isFinal: boolean; 0: { transcript: string } };
type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<Result> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type Ctor = new () => Recognizer;

const ctor = (): Ctor | undefined => {
  const w = globalThis as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Whether this browser can dictate at all, and only over a secure page (the microphone needs one). */
export const dictationSupported = (): boolean => !!ctor() && (typeof window === "undefined" || window.isSecureContext);

/** Adds spoken text to what is already written, with one space between and none doubled. */
export function joinSpoken(base: string, spoken: string): string {
  const s = spoken.trim();
  if (!s) return base;
  return base === "" || /\s$/.test(base) ? base + s : `${base} ${s}`;
}

const REASONS: Record<string, string> = {
  "not-allowed": "The microphone is blocked for this site: allow it in the browser's site settings.",
  "service-not-allowed": "The browser's speech service is not available.",
  "no-speech": "",
  aborted: "",
  "audio-capture": "No microphone was found.",
  network: "The speech service could not be reached (it needs the internet).",
};

export type Dictation = { stop: () => void };

/** Starts listening. `onText` gets everything heard so far in this session (finished and in progress); `onEnd` always follows, with a reason when it was an error. */
export function startDictation(lang: string, onText: (heard: string) => void, onEnd: (problem: string) => void): Dictation {
  const R = ctor();
  if (!R) {
    onEnd("This browser cannot dictate.");
    return { stop: () => {} };
  }
  const rec = new R();
  rec.lang = lang;
  rec.continuous = true;
  rec.interimResults = true;
  let finished = "";
  let problem = "";
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      if (r.isFinal) finished = joinSpoken(finished, r[0].transcript);
      else interim = joinSpoken(interim, r[0].transcript);
    }
    onText(joinSpoken(finished, interim));
  };
  rec.onerror = (e) => {
    problem = REASONS[e.error] ?? `Dictation stopped (${e.error}).`;
  };
  rec.onend = () => onEnd(problem);
  rec.start();
  return { stop: () => rec.stop() };
}
