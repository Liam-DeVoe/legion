import { useRef, useSyncExternalStore } from "react";

// A script that draws on a canvas, or hands a colour to a library that does, cannot name a
// Tailwind class or a `var()`: it reads the value of a `styles.css` colour token here. A token's
// dark value takes over from its light one with the colour scheme, so `useColorTokens` reads them
// again whenever the scheme changes.

const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/** The value `styles.css` gives the colour token `name` now, read off the root element; empty
 *  where there is no document to read it from. */
export function readColorToken(name: `--color-${string}`): string {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Calls `listener` each time the colour scheme changes; a browser with no `matchMedia` never
 *  reports one. */
function subscribeToScheme(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(DARK_SCHEME_QUERY);
  list.addEventListener("change", listener);
  return () => list.removeEventListener("change", listener);
}

/** The names a snapshot was read for, and the values it read. */
interface Held<K extends string> {
  readonly names: readonly K[];
  readonly colors: Record<K, string>;
}

/**
 * The value of each colour token of `names`, read again whenever the colour scheme changes. The
 * record is the same object for as long as every value reads the same, so an effect that depends
 * on it runs again only when a colour did change.
 */
export function useColorTokens<const T extends readonly `--color-${string}`[]>(
  names: T
): Record<T[number], string> {
  const held = useRef<Held<T[number]>>(undefined);
  return useSyncExternalStore(subscribeToScheme, () => {
    const before = held.current;
    if (
      before !== undefined &&
      before.names.length === names.length &&
      before.names.every((name, i) => name === names[i]) &&
      names.every((name) => readColorToken(name) === before.colors[name as T[number]])
    ) {
      return before.colors;
    }
    const colors = Object.fromEntries(names.map((name) => [name, readColorToken(name)])) as Record<
      T[number],
      string
    >;
    held.current = { names, colors };
    return colors;
  });
}
