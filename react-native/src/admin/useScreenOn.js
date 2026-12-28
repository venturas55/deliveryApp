import { useEffect } from "react";

// Order alerts only sound while the app is on screen, so the device must not lock itself.
// Missing native support must not close the app.
export default function useScreenOn(enabled) {
  useEffect(() => {
    if (!enabled) return;
    let keepAwake;
    try {
      keepAwake = require("expo-keep-awake");
      keepAwake.activateKeepAwakeAsync("admin").catch(() => {});
    } catch {}
    return () => {
      try { keepAwake?.deactivateKeepAwake("admin")?.catch?.(() => {}); } catch {}
    };
  }, [enabled]);
}
