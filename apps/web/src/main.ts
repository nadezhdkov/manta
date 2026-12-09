import { createApp } from "vue";
import App from "./App.vue";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles/themes.css";
import "./style.css";
import { router } from "./router.ts";
import { watchInstall } from "./install.ts";
import { refreshMe, session, signInFromAddress, startLive } from "./state.ts";
import { startLayout } from "./layout.ts";
import { startThemes } from "./themes.ts";

startThemes();
startLayout();
await signInFromAddress();
// The app shell works offline and Web Push needs a service worker (ADR 0012); not in the dev server.
if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
watchInstall();

if (session.signedIn) {
  startLive();
  void refreshMe();
}
createApp(App).use(router).mount("#app");
