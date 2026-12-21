import { useEffect, useRef } from "react";
import { parseViewFromHash, type ViewKey } from "./navigation.ts";

/** Subscribes to browser hash navigation when running outside the Electron shell. */
export function useHashSync(
  onView: (view: ViewKey) => void,
  enabled: boolean,
): void {
  const onViewRef = useRef(onView);
  onViewRef.current = onView;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onHashChange = () => {
      const parsed = parseViewFromHash(window.location.hash);
      if (parsed) onViewRef.current(parsed);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [enabled]);
}
