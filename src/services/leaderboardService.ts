import { supabase } from "../lib/supabase";

export interface LeaderboardPerson {
  id: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  avatar_url: string | null;
  xp: number | null;
  level: number | null;
}

export interface LeaderboardData {
  /** The best two real accounts, first place first. */
  top: LeaderboardPerson[];
  /** You, when you're not among them. */
  me: LeaderboardPerson | null;
  /** XP you still need to overtake first place. 0 when it's yours; null when your account can't be read. */
  xpToTop: number | null;
}

export const TOP_PLACES = 2;
const COLUMNS = "id, first_name, last_name, avatar_url, xp, level, username";

export async function getLeaderboard(userId: string): Promise<LeaderboardData> {
  const { data, error } = await supabase
    .from("profiles")
    .select(COLUMNS)
    .order("xp", { ascending: false, nullsFirst: false })
    .order("id") // equal XP: always the same order
    .limit(TOP_PLACES);
  if (error) throw new Error(error.message);
  const top = (data ?? []) as LeaderboardPerson[];
  const listed = top.find((p) => p.id === userId);
  if (listed) return { top, me: null, xpToTop: xpToOvertake(top[0], listed) };

  const { data: mine, error: mineError } = await supabase.from("profiles").select(COLUMNS).eq("id", userId).maybeSingle();
  if (mineError) throw new Error(mineError.message);
  if (!mine || !top.length) return { top, me: null, xpToTop: null };
  const me = mine as LeaderboardPerson;
  return { top, me, xpToTop: xpToOvertake(top[0], me) };
}

/** One more than the difference, because a tie doesn't take first place. */
function xpToOvertake(first: LeaderboardPerson, me: LeaderboardPerson): number {
  return first.id === me.id ? 0 : Math.max(0, (first.xp ?? 0) - (me.xp ?? 0)) + 1;
}

export const initials = (first: string | null, last: string | null): string =>
  [first, last].map((n) => (n ?? "").trim().charAt(0).toUpperCase()).join("") || "?";
