import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export interface AuthState {
  authNeeded: boolean;
  authError: string;
}

export interface AuthActions {
  lock: (error?: string) => void;
  markAuthenticated: () => void;
  setAuthError: (error: string) => void;
}

export type AuthStore = AuthState & AuthActions;

export function createAuthStore(initial?: Partial<AuthState>) {
  return createStore<AuthStore>()((set) => ({
    authNeeded: initial?.authNeeded ?? false,
    authError: initial?.authError ?? "",
    lock: (error = "") => set({ authNeeded: true, authError: error }),
    markAuthenticated: () => set({ authNeeded: false, authError: "" }),
    setAuthError: (authError) => set({ authError }),
  }));
}

export const authStore = createAuthStore();

export function useAuthStore<T>(selector: (state: AuthStore) => T): T {
  return useStore(authStore, selector);
}
