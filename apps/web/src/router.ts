import { createRouter, createWebHistory } from "vue-router";
import { setUnauthorizedHandler } from "./api/client.ts";
import { session, signOut } from "./state.ts";
import HomeView from "./views/HomeView.vue";
import RunView from "./views/RunView.vue";
import SignInView from "./views/SignInView.vue";
import WorkspacesView from "./views/WorkspacesView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: HomeView },
    { path: "/runs/:runRef", name: "run", component: RunView, props: true },
    { path: "/workspaces", name: "workspaces", component: WorkspacesView },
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
  signOut();
  void router.replace({ name: "sign-in" });
});
