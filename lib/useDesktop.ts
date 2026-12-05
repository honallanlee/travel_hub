"use client";
import { useEffect, useState } from "react";

/** Matches Tailwind's `lg` breakpoint (64rem = 1024px): laptops and desktops. */
export const DESKTOP_QUERY = "(min-width: 64rem)";

/** True on wide screens. Always false during the server render and the first paint. */
export function useDesktop(): boolean {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const on = () => setDesktop(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}
