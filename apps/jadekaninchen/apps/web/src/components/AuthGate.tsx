import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { setStoredToken } from "../api.js";
import {
  fetchStatus,
  invalidateAuthenticatedQueries,
  isAuthRequiredError,
  queryKeys,
} from "../queries/index.js";
import { authStore, useAuthStore } from "../stores/index.js";
import { Btn, Card, Field, type Translator } from "./ui.js";

/** Unlock card shown when the daemon requires a control token. */
export function AuthGate({ t }: { t: Translator }) {
  const queryClient = useQueryClient();
  const storeError = useAuthStore((state) => state.authError);
  const [tokenInput, setTokenInput] = useState("");
  const [localError, setLocalError] = useState("");
  const displayError = localError || storeError;

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError("");
    authStore.getState().setAuthError("");
    setStoredToken(tokenInput);
    try {
      await queryClient.fetchQuery({
        queryKey: queryKeys.status,
        queryFn: ({ signal }) => fetchStatus({ signal }),
        staleTime: 0,
      });
      authStore.getState().markAuthenticated();
      setTokenInput("");
      void invalidateAuthenticatedQueries(queryClient);
    } catch (err) {
      const detail = isAuthRequiredError(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
      setLocalError(t("authInvalid", { message: detail }));
    }
  };

  return (
    <div className="jk-root">
      <div className="jk-auth-shell">
        <Card
          title={t("authTitle")}
          desc={t("authDesc")}
          highlight
          className="jk-auth-card"
        >
          <form
            id="authForm"
            className="jk-form"
            onSubmit={(event) => void handleUnlock(event)}
          >
            <Field label={t("authLabel")} wide>
              <input
                className="jk-input"
                type="password"
                required
                value={tokenInput}
                placeholder={t("authPlaceholder")}
                onChange={(event) => setTokenInput(event.target.value)}
              />
            </Field>
            <div className="jk-field wide jk-actions">
              <Btn type="submit" kind="primary">
                {t("authUnlock")}
              </Btn>
            </div>
          </form>
          {displayError ? <p className="jk-error">{displayError}</p> : null}
        </Card>
      </div>
    </div>
  );
}
