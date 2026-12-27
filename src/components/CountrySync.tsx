import { useEffect } from "react";
import { supabase } from "../lib/supabase";
import { recordMyCountry } from "../services/communityService";

/** Puts signed-in users on the homepage globe (their country only), once per visit. */
const CountrySync = () => {
  useEffect(() => {
    let last: string | undefined;
    const run = (userId: string | undefined) => {
      if (!userId || userId === last) return;
      last = userId;
      recordMyCountry(userId).catch(() => {}); // never in the way of using the app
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

export default CountrySync;
