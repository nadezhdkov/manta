import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
import { router } from "./router.ts";
import { session, startLive } from "./state.ts";

if (session.signedIn) startLive();
createApp(App).use(router).mount("#app");
