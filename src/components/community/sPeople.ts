import type { CountryTotal } from "../../services/communityService";


export const Speople: CountryTotal[] = Object.entries({
  IN: 40, US: 12, BR: 4, GB: 9, DE: 9, FR: 9, ES: 7, IT: 7, PL: 6, SE: 5, TR: 6,
  CA: 14, MX: 10, CO: 6, AR: 8, PE: 5, NG: 9, KE: 6, ZA: 8, EG: 6, MA: 4,
  AE: 3, SA: 6, PK: 7, BD: 4, LK: 2, TH: 5, VN: 5, ID: 12, PH: 6, MY: 4, SG: 1,
  JP: 9, KR: 4, AU: 14, NZ: 4,
}).map(([code, people]) => ({ code, people }));


export function withSample(real: CountryTotal[], sample = Speople): CountryTotal[] {
  const crowd = new Map(sample.map((c) => [c.code, c.people]));
  for (const { code, people } of real) crowd.set(code, (crowd.get(code) ?? 0) + people);
  return [...crowd].map(([code, people]) => ({ code, people }));
}
