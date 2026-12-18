import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapControlToken } from "./api.ts";
import { App } from "./App.tsx";
import { bindVisibilityFocus, createAppQueryClient } from "./queries/index.ts";
import { authStore } from "./stores/index.ts";
import "./styles.css";

bootstrapControlToken();
bindVisibilityFocus();

const queryClient = createAppQueryClient(() => {
  if (!authStore.getState().authNeeded) {
    authStore.getState().lock();
  }
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
