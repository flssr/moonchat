import { useEffect, useRef } from "react";

/** Subscribes to CSS media query transitions without triggering rerenders on unrelated state. */
export function useMediaQueryChange(
  query: string,
  onChange: (matches: boolean) => void,
): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const list = window.matchMedia(query);
    const handler = () => onChangeRef.current(list.matches);
    list.addEventListener("change", handler);
    return () => list.removeEventListener("change", handler);
  }, [query]);
}
