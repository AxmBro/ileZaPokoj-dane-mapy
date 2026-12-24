// Krok 3: pliki `addr-<powiat>` i indeks miejscowości z TSV PRG.
// Usage: node addr-build.ts <prgDir> <outDir> <snapshot>
// Wynik: addr-<TERYT>.bin.gz, addr-index.json.gz (miejscowość -> powiaty, bbox powiatów), addr_stats.json.
import fs from "node:fs";
import path from "node:path";
import { encodeAddr, type Bbox } from "./addr-format.ts";
import { gzip, logPeakMemory, PRG_LICENCE, writeJson } from "./common.ts";
import { fold } from "./normalize.ts";
import { readTsv } from "./tsv.ts";

export type AddrStats = { area: string; inputPoints: number; points: number; dedup: number }[];
/** `places`: nazwa miejscowości i jej powiaty jako "TERYT:liczba punktów", od największej liczby. */
export type AddrIndexFile = { format: 1; snapshot: string; attribution: string; places: [string, ...string[]][]; powiats: Record<string, { bbox: Bbox; points: number }> };

const [prgDir, outDir, snapshot] = process.argv.slice(2);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const attribution = PRG_LICENCE;
const stats: AddrStats = [];
const powiats: AddrIndexFile["powiats"] = {};
const placeIndex = new Map<string, { name: string; powiats: Map<string, number> }>();
for (const file of fs.readdirSync(prgDir).filter((name) => /^\d{4}\.tsv$/.test(name)).sort()) {
  const area = file.slice(0, 4);
  const records = readTsv(path.join(prgDir, file));
  const bbox: Bbox = [180, 90, -180, -90];
  for (const { lat, lon, place } of records) {
    bbox[0] = Math.min(bbox[0], lon);
    bbox[1] = Math.min(bbox[1], lat);
    bbox[2] = Math.max(bbox[2], lon);
    bbox[3] = Math.max(bbox[3], lat);
    const key = fold(place);
    let entry = placeIndex.get(key);
    if (!entry) placeIndex.set(key, (entry = { name: place, powiats: new Map() }));
    entry.powiats.set(area, (entry.powiats.get(area) ?? 0) + 1);
  }
  const { file: bytes, points, dedup } = encodeAddr(records, { format: 1, area, snapshot, attribution, bbox });
  fs.writeFileSync(path.join(outDir, `addr-${area}.bin.gz`), gzip(bytes));
  stats.push({ area, inputPoints: records.length, points, dedup });
  // bbox z punktów PRG: wtyczka wybiera plik po pinie OLX bez pobierania adresów.
  powiats[area] = { bbox: bbox.map((v) => Math.round(v * 1e4) / 1e4) as Bbox, points };
}
// Nazwa miejscowości nie jest unikalna w kraju ("Kraków" to też wieś), więc powiaty idą od największej liczby punktów.
const places = [...placeIndex.values()]
  .map(({ name, powiats: counts }): [string, ...string[]] => [name, ...[...counts].sort((a, b) => b[1] - a[1]).map(([powiat, count]) => `${powiat}:${count}`)])
  .sort((a, b) => (a[0] < b[0] ? -1 : 1));
const index: AddrIndexFile = { format: 1, snapshot, attribution, places, powiats };
fs.writeFileSync(path.join(outDir, "addr-index.json.gz"), gzip(Buffer.from(JSON.stringify(index))));
writeJson(path.join(outDir, "addr_stats.json"), stats);
console.log(`powiaty ${stats.length}, punkty ${stats.reduce((sum, r) => sum + r.points, 0)}, miejscowości ${places.length}`);
logPeakMemory();
