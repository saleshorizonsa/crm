import { useEffect, useRef } from "react";
import { IDLE_REFRESH, startIdleRefresh } from "../utils/idleRefresh";

/**
 * Calls `reload` when the person returns after 15 minutes without activity and
 * no form is open (utils/idleRefresh.js). `reload` must update data in place.
 */
export default function useIdleRefresh(reload) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    startIdleRefresh();
    const on = () => latest.current?.();
    window.addEventListener(IDLE_REFRESH, on);
    return () => window.removeEventListener(IDLE_REFRESH, on);
  }, []);
}
