import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { startLiveRefresh } from "../../lib/liveRefresh";
import { getLeaderboard, initials, type LeaderboardData, type LeaderboardPerson } from "../../services/leaderboardService";

const MEDALS = ["bg-yellow-500", "bg-neutral-500", "bg-yellow-800"];

const Avatar = ({ person }: { person: LeaderboardPerson }) => {
  const [broken, setBroken] = useState(false);
  return person.avatar_url && !broken ? (
    <img src={person.avatar_url} alt="" onError={() => setBroken(true)} className="h-10 w-10 shrink-0 rounded-full object-cover" />
  ) : (
    <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-yellow-100 text-sm font-semibold text-yellow-800">
      {initials(person.first_name, person.last_name)}
    </span>
  );
};

const Row = ({ person, rank, you }: { person: LeaderboardPerson; rank: number; you: boolean }) => (
  <li className={`flex items-center gap-4 rounded-2xl p-3 ${you ? "border border-yellow-200 bg-yellow-50" : ""}`}>
    <span className={`flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-sm font-bold ${rank <= 3 ? `${MEDALS[rank - 1]} text-white` : "bg-black/[0.07] text-ink"}`}>
      {rank}
    </span>
    <Avatar key={person.avatar_url} person={person} />
    <div className="min-w-0 flex-1">
      <h3 className="truncate font-medium">
        {[person.first_name, person.last_name].filter(Boolean).join(" ") || "Expenso user"}
        {you && <span className="ml-2 rounded-full bg-yellow-100 px-2 py-1 text-xs text-yellow-800">You</span>}
      </h3>
      {person.username && <p className="truncate text-xs text-neutral-500">@{person.username}</p>}
    </div>
    <div className="shrink-0 text-right">
      <p className="font-semibold">Lvl {person.level ?? 1}</p>
      <p className="text-sm text-neutral-500">{(person.xp ?? 0).toLocaleString("en-US")} XP</p>
    </div>
  </li>
);

/** Real accounts ranked by XP. Updates by itself when anyone's XP changes. */
const Leaderboard = () => {
  const [userId, setUserId] = useState<string | null>(null);
  const [board, setBoard] = useState<LeaderboardData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setUserId(user?.id ?? null));
  }, []);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    const load = async () => {
      try {
        const next = await getLeaderboard(userId);
        if (!alive) return;
        setBoard(next);
        setFailed(false);
      } catch (err) {
        if (alive) setFailed(true);
        throw err;
      }
    };
    load().catch((err) => console.error("Error fetching leaderboard:", err));
    const stop = startLiveRefresh("leaderboard_pulse", load, 30_000);
    return () => {
      alive = false;
      stop();
    };
  }, [userId]);

  return (
    <div className="glass-card p-6">
      <div className="mb-6 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Leaderboard</h2>
        {board && (
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${failed ? "bg-black/[0.05] text-neutral-500" : "bg-emerald-500/10 text-emerald-700"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${failed ? "bg-neutral-400" : "bg-emerald-500"}`} />
            {failed ? "Reconnecting" : "Live"}
          </span>
        )}
      </div>

      {board ? (
        <>
          <ol className="space-y-2">
            {board.top.map((person, i) => (
              <Row key={person.id} person={person} rank={i + 1} you={person.id === userId} />
            ))}
          </ol>
          {board.me && (
            <ol className="mt-3 border-t border-black/[0.06] pt-3">
              <Row person={board.me} rank={board.me.rank} you />
            </ol>
          )}
        </>
      ) : (
        <p className="py-6 text-center text-sm text-neutral-500">{failed ? "The leaderboard couldn't load. Trying again shortly." : "Loading…"}</p>
      )}
    </div>
  );
};

export default Leaderboard;
