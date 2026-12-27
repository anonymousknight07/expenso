import type { CountryTotal } from "../../services/communityService";
import landDots from "./landDots.json";

export interface Spot {
  lat: number;
  lon: number;
}
export interface Figure extends Spot {
  code: string;
}

/** Most figures drawn for one country. Beyond this, each stands for several people. */
export const MAX_FIGURES = 60;

/** Land dots per country as [lat, lon, lat, lon, …], from the country's middle outwards. */
export const LAND = landDots as Record<string, number[]>;

const pairs = (flat: number[]): Spot[] =>
  Array.from({ length: flat.length / 2 }, (_, i) => ({ lat: flat[i * 2], lon: flat[i * 2 + 1] }));

const rad = Math.PI / 180;
const apart = (a: Spot, b: Spot) => {
  const cos = Math.sin(a.lat * rad) * Math.sin(b.lat * rad) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((a.lon - b.lon) * rad);
  return Math.acos(Math.min(1, Math.max(-1, cos))) / rad;
};

const cache = new Map<string, Spot[]>();

/** Where people stand in a country: well spaced first, then closer together as it fills up. */
export function standingSpots(code: string): Spot[] {
  const known = cache.get(code);
  if (known) return known;
  const dots = code && LAND[code] ? pairs(LAND[code]) : [];
  const spots: Spot[] = [];
  for (const gap of [3.4, 0]) {
    for (const dot of dots) {
      if (spots.length < MAX_FIGURES && !spots.includes(dot) && spots.every((s) => apart(s, dot) >= gap)) spots.push(dot);
    }
  }
  // Small countries run out of dots: people then stand in rings around the ones there are.
  for (let ring = 1; dots.length && spots.length < MAX_FIGURES; ring++) {
    for (let i = 0; i < ring * 6 && spots.length < MAX_FIGURES; i++) {
      const home = dots[i % dots.length];
      const turn = (i / (ring * 6)) * 2 * Math.PI + ring;
      const reach = 0.9 * ring;
      spots.push({ lat: home.lat + reach * Math.sin(turn), lon: home.lon + (reach * Math.cos(turn)) / Math.cos(home.lat * rad) });
    }
  }
  cache.set(code, spots);
  return spots;
}

export function placePeople(countries: CountryTotal[]): { figures: Figure[]; grouped: boolean } {
  let grouped = false;
  const figures = countries.flatMap(({ code, people }) => {
    const spots = standingSpots(code);
    if (people > spots.length && spots.length) grouped = true;
    return spots.slice(0, Math.max(0, people)).map((spot) => ({ code, ...spot }));
  });
  return { figures, grouped };
}
