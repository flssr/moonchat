import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapControlToken, setStoredToken } from "./api.ts";
import { App } from "./App.tsx";
import {
  bindVisibilityFocus,
  clearAuthenticatedQueries,
  createAppQueryClient,
} from "./queries/index.ts";
import {
  authStore,
  logsDrawerStore,
  navigationGuardStore,
  toastDispatcher,
  workspaceStore,
} from "./stores/index.ts";
import "./styles.css";

bootstrapControlToken();
bindVisibilityFocus();

const lockSession = () => {
  authStore.getState().lock();
  workspaceStore.getState().resetForAuthLock();
  logsDrawerStore.getState().closeDrawer();
  navigationGuardStore.getState().reset();
  toastDispatcher.clearAll();
  clearAuthenticatedQueries(queryClient);
};

const queryClient = createAppQueryClient(() => {
  if (authStore.getState().authNeeded) return;
  lockSession();
});

const handleManualLock = () => {
  setStoredToken("");
  lockSession();
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App onLock={handleManualLock} />
    </QueryClientProvider>
  </StrictMode>,
);
