import { createApp } from "vue";
import App from "./App.vue";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles/themes.css";
import "./style.css";
import { router } from "./router.ts";
import { watchInstall } from "./install.ts";
import { refreshMe, session, startLive } from "./state.ts";
import { startLayout } from "./layout.ts";
import { startThemes } from "./themes.ts";

startThemes();
startLayout();
watchInstall();

if (session.signedIn) {
  startLive();
  void refreshMe();
}
createApp(App).use(router).mount("#app");
