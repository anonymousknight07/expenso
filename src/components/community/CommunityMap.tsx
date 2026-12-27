import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { startLiveRefresh } from "../../lib/liveRefresh";
import {
  arrivals, countryName, detectCountry, getCommunity, headline, invitation, totalsToShow, type CountryTotal,
} from "../../services/communityService";
import { LAND, placePeople } from "./placePeople";
import { withSample } from "./sPeople";
import type { GlobeScene } from "./globeScene";

interface CommunityMapProps {
  signedIn: boolean;
  onJoin: () => void;
}

/**
 * The 3D globe on the homepage. The crowd standing on it is mostly sample people
 * and is labelled so. Every number in words is a real total from the database,
 * and none is shown until there are enough accounts (see totalsToShow).
 */
const CommunityMap = ({ signedIn, onJoin }: CommunityMapProps) => {
  const [countries, setCountries] = useState<CountryTotal[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [here, setHere] = useState<string | null | undefined>(undefined);
  const [news, setNews] = useState<string | null>(null);
  const [label, setLabel] = useState<{ code: string; x: number; y: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const globe = useRef<GlobeScene | null>(null);
  const shown = useRef<CountryTotal[] | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const next = (await getCommunity()).filter((c) => LAND[c.code]);
      if (!alive) return;
      const [arrived] = shown.current ? arrivals(shown.current, next) : [];
      shown.current = next;
      setCountries(next);
      setOffline(false);
      if (arrived) setNews(arrived);
    };
    detectCountry().then((code) => alive && setHere(code));
    load().catch((err) => {
      console.error("Could not load the community map:", err);
      if (alive) setOffline(true);
    });
    const stop = startLiveRefresh("community_countries", load);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  const ready = (countries !== null || offline) && here !== undefined;
  const crowd = useMemo(() => placePeople(withSample(countries ?? [])), [countries]);

  // Start the 3D scene once there is something to show
  useEffect(() => {
    if (!ready || !host.current) return;
    let alive = true;
    const start = LAND[here ?? ""] ?? LAND[shown.current?.[0]?.code ?? ""] ?? LAND.IN;
    import("./globeScene")
      .then(({ createGlobe }) => {
        if (!alive || !host.current) return;
        globe.current = createGlobe(host.current, {
          facing: { lat: start[0], lon: start[1] },
          reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          onHover: (code, x, y) => setLabel(code ? { code, x, y } : null),
        });
        globe.current.setPeople(placePeople(withSample(shown.current ?? [])).figures);
      })
      .catch((err) => console.error("3D isn't available here:", err)); // the numbers beside it still are
    return () => {
      alive = false;
      globe.current?.dispose();
      globe.current = null;
    };
  }, [ready, here]);

  useEffect(() => globe.current?.setPeople(crowd.figures), [crowd]);

  useEffect(() => {
    if (!news) return;
    globe.current?.spotlight(news);
    const timer = setTimeout(() => setNews(null), 5000);
    return () => clearTimeout(timer);
  }, [news]);

  if (!ready) return null;

  const totals = totalsToShow(countries ?? []);
  const real = totals ?? [];


  return (
    <section aria-labelledby="community-title" className="mt-4 px-2 sm:px-4">
      <div className="relative grid overflow-hidden rounded-[32px] bg-ink text-white lg:grid-cols-[1fr_1.25fr] lg:items-center">
        <div className="relative z-10 px-6 pt-10 sm:px-10 lg:py-14">
          <p className="text-sm text-white/60">Who's using Expenso</p>
          <h2
            id="community-title"
            className="mt-3 text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-5xl"
          >
            {headline(totals)}
          </h2>
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-white/65">
            {real.length
              ? "These totals count accounts of active people using expenso."
              : "These totals count accounts of active people using expenso."}
          </p>

          {real.length > 0 && (
            <ul
              className="mt-6 flex max-w-sm flex-wrap gap-2"
              aria-label="Countries with the most people"
            >
              {real.slice(0, 5).map((c) => (
                <li key={c.code}>
                  <button
                    onClick={() => globe.current?.spotlight(c.code)}
                    className="rounded-full bg-white/10 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/20"
                  >
                    {countryName(c.code)}{" "}
                    <span className="ml-1 font-semibold text-white">
                      {c.people.toLocaleString("en-US")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!signedIn && (
            <button
              onClick={onJoin}
              className="mt-8 inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-medium text-ink transition hover:bg-neutral-100"
            >
              {invitation(real, totals ? here : null)}{" "}
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
          <p className="mt-6 text-xs text-white/40">
            {totals
              ? "We only show totals per country, never names or places."
              : "We never show anyone's name or exact place."}
          </p>
        </div>

        <div className="relative h-[360px] sm:h-[460px] lg:h-[560px]">
          <div ref={host} className="absolute inset-0" />
         
          {label && (
            <div
              className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+14px)] whitespace-nowrap rounded-full bg-white px-3 py-1.5 text-xs font-medium text-ink shadow-pop"
              style={{ left: label.x, top: label.y }}
            >
              {countryName(label.code)} ·{" "}

            </div>
          )}
          <p
            role="status"
            className={`pointer-events-none absolute inset-x-0 bottom-6 text-center text-sm transition-opacity duration-300 ${news ? "opacity-100" : "opacity-0"}`}
          >
            {news && (
              <span className="rounded-full bg-yellow px-4 py-2 font-medium text-white">
                Someone in {countryName(news)} just joined the map
              </span>
            )}
          </p>
        </div>
      </div>
    </section>
  );
};

export default CommunityMap;
