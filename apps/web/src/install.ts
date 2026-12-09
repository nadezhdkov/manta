import { reactive } from "vue";
import { inDesktopApp } from "./desktop.ts";

/**
 * Installing Manta on the phone (Chrome and Edge offer it through the install prompt; iPhone Safari needs Share → Add
 * to Home Screen, which no page can start). Shown only when it can work.
 */
export const install = reactive({
  /** The browser offered to install the app and has not been answered yet. */
  available: false,
  /** Already running as the installed app. */
  standalone: false,
  /** An iPhone or iPad in Safari: the install is done by hand. */
  iosManual: false,
});

type PromptEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: PromptEvent | undefined;

export function watchInstall(win: Window = window): void {
  install.standalone = inDesktopApp(win) || win.matchMedia("(display-mode: standalone)").matches || (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  install.iosManual = !install.standalone && /iPhone|iPad|iPod/.test(win.navigator.userAgent);
  win.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as PromptEvent;
    install.available = true;
  });
  win.addEventListener("appinstalled", () => {
    deferred = undefined;
    install.available = false;
    install.standalone = true;
  });
}

/** Opens the browser's install prompt, if it offered one (it can only be opened from a tap). */
export async function promptInstall(): Promise<void> {
  if (!deferred) return;
  const asked = deferred;
  deferred = undefined;
  install.available = false;
  await asked.prompt();
  await asked.userChoice;
}
