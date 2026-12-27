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
  /** The best ten, first place first. */
  top: LeaderboardPerson[];
  /** You, with your real rank, when you're not among them. */
  me: (LeaderboardPerson & { rank: number }) | null;
}

const COLUMNS = "id, first_name, last_name, avatar_url, xp, level, username";

export async function getLeaderboard(userId: string): Promise<LeaderboardData> {
  const { data, error } = await supabase
    .from("profiles")
    .select(COLUMNS)
    .order("xp", { ascending: false, nullsFirst: false })
    .order("id") // equal XP: always the same order
    .limit(10);
  if (error) throw new Error(error.message);
  const top = (data ?? []) as LeaderboardPerson[];
  if (top.some((p) => p.id === userId)) return { top, me: null };

  const { data: mine } = await supabase.from("profiles").select(COLUMNS).eq("id", userId).maybeSingle();
  if (!mine) return { top, me: null };
  const xp = mine.xp ?? 0;
  const { count, error: rankError } = await supabase
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .or(`xp.gt.${xp},and(xp.eq.${xp},id.lt.${userId})`);
  if (rankError || count === null) return { top, me: null };
  return { top, me: { ...(mine as LeaderboardPerson), rank: count + 1 } };
}

export const initials = (first: string | null, last: string | null): string =>
  [first, last].map((n) => (n ?? "").trim().charAt(0).toUpperCase()).join("") || "?";
