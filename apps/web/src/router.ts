import { createRouter, createWebHistory } from "vue-router";
import { setUnauthorizedHandler } from "./api/client.ts";
import { forgetToken, session } from "./state.ts";
import AgentsView from "./views/AgentsView.vue";
import DevicesView from "./views/DevicesView.vue";
import MoreView from "./views/MoreView.vue";
import OverviewView from "./views/OverviewView.vue";
import FlowsView from "./views/FlowsView.vue";
import InboxView from "./views/InboxView.vue";
import HomeView from "./views/HomeView.vue";
import ProjectView from "./views/ProjectView.vue";
import RunView from "./views/RunView.vue";
import SettingsView from "./views/SettingsView.vue";
import SignInView from "./views/SignInView.vue";
import WelcomeView from "./views/WelcomeView.vue";
import WorkspacesView from "./views/WorkspacesView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: HomeView },
    { path: "/runs/:runRef", name: "run", component: RunView, props: true },
    { path: "/workspaces", name: "workspaces", component: WorkspacesView },
    { path: "/workspaces/:workspaceId", name: "project", component: ProjectView, props: true, meta: { wide: true } },
    { path: "/more", name: "more", component: MoreView },
    { path: "/overview", name: "overview", component: OverviewView },
    { path: "/welcome", name: "welcome", component: WelcomeView },
    { path: "/agents", name: "agents", component: AgentsView },
    { path: "/flows", name: "flows", component: FlowsView },
    { path: "/inbox", name: "inbox", component: InboxView },
    { path: "/devices", name: "devices", component: DevicesView },
    { path: "/settings", name: "settings", component: SettingsView },
    { path: "/sign-in", name: "sign-in", component: SignInView, meta: { public: true } },
    { path: "/:rest(.*)*", redirect: "/" },
  ],
});

router.beforeEach((to) => {
  if (!session.signedIn && !to.meta.public) return { name: "sign-in", query: to.fullPath === "/" ? {} : { next: to.fullPath } };
  if (session.signedIn && to.name === "sign-in") return { name: "home" };
  return true;
});

// A 401 from any call means the token is no longer good: start over at the sign-in screen.
setUnauthorizedHandler(() => {
  forgetToken();
  void router.replace({ name: "sign-in" });
});
