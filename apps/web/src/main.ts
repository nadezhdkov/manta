import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
import { router } from "./router.ts";
import { refreshMe, session, startLive } from "./state.ts";

if (session.signedIn) {
  startLive();
  void refreshMe();
}
createApp(App).use(router).mount("#app");
