import { supabase } from "./supabase";

let channels = 0;

/**
 * Calls `refresh` whenever `table` changes (Supabase Realtime), and every
 * `pollMs` as a safety net in case live messages are blocked or not enabled.
 * Does nothing while the tab is hidden and catches up when it's shown again.
 * Returns a function that stops everything.
 */
export function startLiveRefresh(table: string, refresh: () => Promise<unknown>, pollMs = 60_000): () => void {
  let stopped = false;
  let soon: ReturnType<typeof setTimeout> | undefined;
  const hidden = () => typeof document !== "undefined" && document.hidden;

  const run = () => {
    if (stopped || hidden()) return;
    refresh().catch((err) => console.error(`Live update of ${table} failed:`, err));
  };
  // Several changes in a moment lead to one refresh.
  const onChange = () => {
    clearTimeout(soon);
    if (!stopped) soon = setTimeout(run, 400);
  };

  const channel = supabase
    .channel(`live_${table}_${++channels}`)
    .on("postgres_changes", { event: "*", schema: "public", table }, onChange)
    .subscribe();
  const timer = setInterval(run, pollMs);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", run);

  return () => {
    stopped = true;
    clearTimeout(soon);
    clearInterval(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", run);
    supabase.removeChannel(channel);
  };
}
