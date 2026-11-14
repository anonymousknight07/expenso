import { useEffect } from "react";
import { toast } from "react-hot-toast";
import { supabase } from "../lib/supabase";
import { todayLocalStr } from "../utils/dateUtils";
import {
  TRANSACTIONS_CHANGED_EVENT,
  processDueRecurringExpenses,
} from "../services/recurringExpenseService";

/**
 * Registers due recurring expenses whenever a signed-in user opens the app
 * (once per user per local day, per tab). The database makes this safe to run
 * repeatedly; if pg_cron is enabled the server also does it nightly.
 */
const RecurringExpenseSync = () => {
  useEffect(() => {
    const run = async (userId: string | undefined) => {
      if (!userId) return;
      const key = `expenso_recurring_sync_${userId}`;
      const today = todayLocalStr();
      try {
        if (sessionStorage.getItem(key) === today) return;
        sessionStorage.setItem(key, today);
      } catch {
        // storage unavailable — still safe to run, the server deduplicates
      }
      try {
        const added = await processDueRecurringExpenses();
        if (added > 0) {
          toast.success(`Added ${added} recurring expense${added === 1 ? "" : "s"} that came due.`);
          window.dispatchEvent(new Event(TRANSACTIONS_CHANGED_EVENT));
        }
      } catch (err) {
        console.error("Could not register recurring expenses:", err);
        try {
          sessionStorage.removeItem(key); // retry on next navigation/sign-in
        } catch {
          /* ignore */
        }
      }
    };

    supabase.auth.getSession().then(({ data: { session } }) => run(session?.user?.id));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN") run(session?.user?.id);
    });
    return () => subscription.unsubscribe();
  }, []);

  return null;
};

export default RecurringExpenseSync;
