import { useCallback, useEffect, useState } from "react";

export function useIncomeClock() {
  const [clock, setClock] = useState(() => ({ now: new Date(), generation: 0 }));
  const resume = useCallback(() => {
    setClock((previous) => ({ now: new Date(), generation: previous.generation + 1 }));
  }, []);

  useEffect(() => {
    const updateNow = () => setClock((previous) => ({ ...previous, now: new Date() }));
    let interval: number | null = null;
    const startInterval = () => {
      if (interval !== null) return;
      interval = window.setInterval(updateNow, 1000);
    };
    const stopInterval = () => {
      if (interval === null) return;
      window.clearInterval(interval);
      interval = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        resume();
        startInterval();
      } else {
        stopInterval();
      }
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState === "visible") startInterval();
    return () => {
      stopInterval();
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [resume]);
  return { ...clock, resume };
}
