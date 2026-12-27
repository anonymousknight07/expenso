import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  onChange: null as null | (() => void),
  removed: 0,
  rpc: vi.fn(async () => ({ error: null as null | { message: string } })),
}));
vi.mock("../src/lib/supabase", () => {
  const channel = {
    on: (_e: string, _f: unknown, cb: () => void) => ((state.onChange = cb), channel),
    subscribe: () => channel,
  };
  return { supabase: { channel: () => channel, removeChannel: () => void state.removed++, rpc: state.rpc } };
});

import { arrivals, countryName, headline, invitation, detectCountry, recordMyCountry } from "../src/services/communityService";
import { placePeople, MAX_FIGURES } from "../src/components/community/placePeople";
import { startLiveRefresh } from "../src/lib/liveRefresh";
import countryHandler from "../api/country.js";

const IN = (people: number) => ({ code: "IN", people });
const BR = (people: number) => ({ code: "BR", people });

describe("words around the map", () => {
  it("states the real totals", () => {
    expect(headline([])).toBe("Be the first on the map.");
    expect(headline([IN(1)])).toBe("1 person in 1 country.");
    expect(headline([IN(1200), BR(1)])).toBe("1,201 people in 2 countries.");
  });

  it("invites the first person from a country, and joins them to the others after that", () => {
    expect(invitation([IN(3)], "BR")).toBe("Be the first from Brazil");
    expect(invitation([IN(3)], "IN")).toBe("Join 3 people in India");
    expect(invitation([IN(1)], "IN")).toBe("Join 1 person in India");
    expect(invitation([IN(3)], null)).toBe("Put your country on the map");
  });

  it("names countries, and survives a code it doesn't know", () => {
    expect(countryName("BR")).toBe("Brazil");
    expect(countryName("??")).toBe("??");
  });

  it("announces only countries whose total went up", () => {
    expect(arrivals([IN(2), BR(4)], [IN(3), BR(3)])).toEqual(["IN"]);
    expect(arrivals([IN(2)], [IN(2), BR(1)])).toEqual(["BR"]);
    expect(arrivals([IN(2)], [IN(2)])).toEqual([]);
  });
});

describe("figures on the globe", () => {
  it("draws exactly one figure per person while there is room", () => {
    const { figures, grouped } = placePeople([IN(5), BR(2)]);
    expect(figures.filter((f) => f.code === "IN")).toHaveLength(5);
    expect(figures.filter((f) => f.code === "BR")).toHaveLength(2);
    expect(grouped).toBe(false);
  });

  it("keeps everyone where they stand when somebody new arrives", () => {
    const before = placePeople([IN(5)]).figures;
    const after = placePeople([IN(6)]).figures;
    expect(after.slice(0, 5)).toEqual(before);
  });

  it("stands people inside their own country", () => {
    for (const f of placePeople([IN(MAX_FIGURES)]).figures) {
      expect(f.lat).toBeGreaterThan(5);
      expect(f.lat).toBeLessThan(37);
      expect(f.lon).toBeGreaterThan(67);
      expect(f.lon).toBeLessThan(98);
    }
  });

  it("gives tiny countries a separate spot for each person", () => {
    const { figures } = placePeople([{ code: "SG", people: 6 }]);
    expect(new Set(figures.map((f) => `${f.lat},${f.lon}`)).size).toBe(6);
  });

  it("caps a big crowd, says so, and still grows with the total", () => {
    const at = (n: number) => placePeople([IN(n)]);
    expect(at(1_000_000).figures.length).toBeLessThanOrEqual(MAX_FIGURES);
    expect(at(MAX_FIGURES + 1).grouped).toBe(true);
    expect(at(1_000_000).figures.length).toBeGreaterThanOrEqual(at(50).figures.length);
  });

  it("ignores empty and unknown countries", () => {
    expect(placePeople([IN(0), { code: "??", people: 3 }]).figures).toEqual([]);
  });
});

describe("live refresh", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("refetches once for a burst of changes", async () => {
    const refresh = vi.fn(async () => {});
    const stop = startLiveRefresh("community_countries", refresh);
    state.onChange!(); state.onChange!(); state.onChange!();
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it("keeps checking when live messages never arrive, and stops when told to", async () => {
    const refresh = vi.fn(async () => {});
    const stop = startLiveRefresh("community_countries", refresh, 30_000);
    await vi.advanceTimersByTimeAsync(95_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    const removed = state.removed;
    stop();
    state.onChange!();
    await vi.advanceTimersByTimeAsync(95_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(state.removed).toBe(removed + 1);
  });

  it("survives a failed refresh", async () => {
    const refresh = vi.fn(async () => { throw new Error("offline"); });
    const stop = startLiveRefresh("community_countries", refresh, 30_000);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("finding a visitor's country", () => {
  const answer = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => { if (body instanceof Error) throw body; return body; } })));
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    state.rpc.mockClear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads the server's answer, and treats anything odd as unknown", async () => {
    answer({ country: "IN" });
    expect(await detectCountry()).toBe("IN");
    answer({ country: null });
    expect(await detectCountry()).toBeNull();
    answer(new Error("not JSON"));
    expect(await detectCountry()).toBeNull();
  });

  it("saves a user's country once, and again only if it changes", async () => {
    answer({ country: "IN" });
    await recordMyCountry("u1");
    await recordMyCountry("u1");
    expect(state.rpc.mock.calls).toEqual([["set_my_country", { p_country: "IN" }]]);
    answer({ country: "DE" });
    await recordMyCountry("u1");
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });

  it("tries again next time if saving failed", async () => {
    answer({ country: "IN" });
    state.rpc.mockResolvedValueOnce({ error: { message: "offline" } });
    await recordMyCountry("u1");
    await recordMyCountry("u1");
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });

  it("the server returns only the country, and never lets it be cached", () => {
    const call = (headers: Record<string, string>) => {
      const out = { headers: {} as Record<string, string>, body: null as unknown };
      const res = { setHeader: (k: string, v: string) => void (out.headers[k] = v), status: () => res, json: (b: unknown) => void (out.body = b) };
      countryHandler({ headers }, res);
      return out;
    };
    const hit = call({ "x-vercel-ip-country": "IN", "x-forwarded-for": "203.0.113.9" });
    expect(hit.body).toEqual({ country: "IN" });
    expect(hit.headers["Cache-Control"]).toMatch(/no-store/);
    expect(call({}).body).toEqual({ country: null });
  });
});
