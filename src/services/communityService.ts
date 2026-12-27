import { supabase } from "../lib/supabase";

/** People per country, as counted by the database from real accounts. */
export interface CountryTotal {
  code: string;
  people: number;
}

export async function getCommunity(): Promise<CountryTotal[]> {
  const { data, error } = await supabase
    .from("community_countries")
    .select("country_code, people")
    .gt("people", 0)
    .order("people", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ code: row.country_code, people: row.people }));
}

/** The visitor's country, or null when it can't be told (local development, some networks). */
export async function detectCountry(): Promise<string | null> {
  try {
    const res = await fetch("/api/country");
    if (!res.ok) return null;
    const { country } = await res.json();
    return typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : null;
  } catch {
    return null;
  }
}

/** Puts a signed-in user on the map. Talks to the database only when their country is new. */
export async function recordMyCountry(userId: string): Promise<void> {
  const country = await detectCountry();
  if (!country) return;
  const key = `expenso_country_${userId}`;
  try {
    if (localStorage.getItem(key) === country) return;
  } catch {
    // storage unavailable: saving again is harmless, the database counts a person once
  }
  const { error } = await supabase.rpc("set_my_country", { p_country: country });
  if (error) return; // the map is a nicety; try again on the next visit
  try {
    localStorage.setItem(key, country);
  } catch {
    /* ignore */
  }
}

let names: Intl.DisplayNames | undefined;
export function countryName(code: string): string {
  try {
    names ??= new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const peopleText = (n: number) => count(n, "person", "people");

/** Totals stay off the homepage until this many real accounts exist. */
export const SHOW_TOTALS_FROM = 100;

/** The real totals, or null while there are too few accounts to show them. */
export function totalsToShow(countries: CountryTotal[]): CountryTotal[] | null {
  return countries.reduce((sum, c) => sum + c.people, 0) >= SHOW_TOTALS_FROM ? countries : null;
}

export function headline(countries: CountryTotal[] | null): string {
  if (!countries) return "Expenso, around the world.";
  const people = countries.reduce((sum, c) => sum + c.people, 0);
  return `${peopleText(people)} in ${count(countries.length, "country", "countries")}.`;
}

export function invitation(countries: CountryTotal[], visitorCountry: string | null): string {
  if (!visitorCountry) return "Put your country on the map";
  const people = countries.find((c) => c.code === visitorCountry)?.people ?? 0;
  const name = countryName(visitorCountry);
  return people ? `Join ${peopleText(people)} in ${name}` : `Be the first from ${name}`;
}

/** Countries with more people than before. */
export function arrivals(before: CountryTotal[], after: CountryTotal[]): string[] {
  const old = new Map(before.map((c) => [c.code, c.people]));
  return after.filter((c) => c.people > (old.get(c.code) ?? 0)).map((c) => c.code);
}
