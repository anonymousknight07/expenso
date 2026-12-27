// Makes src/components/community/landDots.json: evenly spread dots for the
// homepage globe, grouped by country. Only needed again if the dots should change.
//
//   npm i --no-save world-atlas topojson-client d3-geo i18n-iso-countries
//   node scripts/generate-land-dots.mjs
//
// Borders: Natural Earth (public domain), through the world-atlas package.
import fs from "node:fs";
import { createRequire } from "node:module";
import { geoArea, geoBounds, geoCentroid, geoContains, geoDistance } from "d3-geo";
import { feature } from "topojson-client";

const require = createRequire(import.meta.url);
const iso = require("i18n-iso-countries");
const world = require("world-atlas/countries-50m.json");
const DOTS = 13000; // over the whole sphere, sea included
const round = (n) => Math.round(n * 10) / 10;

// Places without their own shape in the 50m map (or without a numeric code)
const EXTRA = {
  BQ: [12.2, -68.3], BV: [-54.4, 3.4], CC: [-12.2, 96.8], CX: [-10.5, 105.6], GF: [4, -53], GI: [36.1, -5.35], GP: [16.2, -61.5],
  MQ: [14.6, -61], RE: [-21.1, 55.5], SJ: [78.6, 16.4], TK: [-9.2, -171.8], TV: [-8.5, 179.2], UM: [19.3, 166.6], YT: [-12.8, 45.1],
};

const shapes = [];
for (const f of feature(world, world.objects.countries).features) {
  const code = f.id ? iso.numericToAlpha2(f.id) : f.properties.name === "Kosovo" ? "XK" : undefined;
  const polygons = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  const main = polygons.map((coordinates) => ({ type: "Polygon", coordinates })).sort((a, b) => geoArea(b) - geoArea(a))[0];
  shapes.push({ code: code ?? "", geometry: f.geometry, bounds: geoBounds(f), centre: geoCentroid(main) });
}

const inBounds = ([[w, s], [e, n]], [lon, lat]) => lat >= s && lat <= n && (w <= e ? lon >= w && lon <= e : lon >= w || lon <= e);
const countries = {};
for (let i = 0; i < DOTS; i++) {
  const lat = (Math.asin(1 - (2 * (i + 0.5)) / DOTS) * 180) / Math.PI;
  if (lat < -60) continue; // leave Antarctica out
  const lon = ((((i * 137.50776405) % 360) + 540) % 360) - 180;
  const home = shapes.find((s) => inBounds(s.bounds, [lon, lat]) && geoContains(s.geometry, [lon, lat]));
  if (home) (countries[home.code] ??= []).push([lat, lon]);
}

// Each country's dots start at its middle and work outwards, which is the order people fill it in.
for (const { code, centre } of shapes) {
  if (!code) continue;
  const dots = (countries[code] ??= []);
  dots.sort((a, b) => geoDistance([a[1], a[0]], centre) - geoDistance([b[1], b[0]], centre));
  if (!dots.length) dots.push([centre[1], centre[0]]);
}
for (const [code, at] of Object.entries(EXTRA)) countries[code] ??= [at];

const out = Object.fromEntries(Object.entries(countries).sort().map(([code, dots]) => [code, dots.flat().map(round)]));
fs.writeFileSync(new URL("../src/components/community/landDots.json", import.meta.url), JSON.stringify(out) + "\n");
const missing = Object.keys(iso.getAlpha2Codes()).filter((c) => !out[c]);
console.log(`${Object.values(out).flat().length / 2} dots, ${Object.keys(out).length} places, missing: ${missing.join(" ") || "none"}`);
