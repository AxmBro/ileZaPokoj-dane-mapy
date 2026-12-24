// Testy bramek: psują dane z udanego przebiegu i sprawdzają, że publikacja staje na właściwej bramce.
// Usage: node pipeline/falsify.ts <workDir> <katalog poprzedniego wydania> <POLSKA.zip>
// Kod 1, gdy którykolwiek scenariusz skończył się inaczej, niż opisuje. Danych wejściowych nie zmienia, pracuje na kopiach.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AddressRecord } from "./addr-format.ts";
import { readJson, seededRandom, writeJson } from "./common.ts";
import type { PrgStats } from "./prg-read.ts";
import type { RunStatus } from "./run-pipeline.ts";
import { readTsv, tsvRow } from "./tsv.ts";

const [work, prev, zip] = process.argv.slice(2).map((dir) => path.resolve(dir));
const root = path.join(work, "..", "falsify");
const random = seededRandom(20261224);

/** `gates`: bramki, które mają paść, i powiaty lub gminy, które każda ma wymienić; pusty zbiór = publikacja ma powstać. */
type Scenario = { name: string; from: string; gates: Record<string, string[]>; prepare: (dir: string) => string[] | void };

const prgStats = (dir: string) => path.join(dir, "prg", "prg_stats.json");
/** Kopie to twarde dowiązania, więc plik do zmiany trzeba najpierw odłączyć: zapis w miejscu zmieniłby też oryginał. */
function replaceFile(file: string, content: string | Uint8Array) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, content);
}
function linkCopy(name: string, dir: string) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  for (const file of fs.readdirSync(path.join(work, name))) fs.linkSync(path.join(work, name, file), path.join(dir, name, file));
}

/** Zmienia wiersze powiatu i liczniki tak, jakby takie dane przyszły z PRG. */
function editPowiat(dir: string, powiat: string, edit: (rows: AddressRecord[]) => AddressRecord[]) {
  const file = path.join(dir, "prg", `${powiat}.tsv`);
  const rows = edit(readTsv(file));
  if (rows.length) replaceFile(file, rows.map(tsvRow).join(""));
  else fs.rmSync(file);
  const stats = readJson<PrgStats>(prgStats(dir));
  for (const gmina of Object.keys(stats.perGmina)) if (gmina.startsWith(powiat)) delete stats.perGmina[gmina];
  for (const { gmina } of rows) stats.perGmina[gmina] = (stats.perGmina[gmina] ?? 0) + 1;
  if (rows.length) stats.perPowiat[powiat] = rows.length;
  else delete stats.perPowiat[powiat];
  replaceFile(prgStats(dir), JSON.stringify(stats));
}
/** Wartości jednego pola przestawione o jeden wiersz: każda nadal istnieje, tylko przy innym adresie. */
const rotate = (rows: AddressRecord[], field: "street" | "num") => rows.map((row, i) => ({ ...row, [field]: rows[(i + 1) % rows.length][field] }));
const shiftNorth = (row: AddressRecord, meters: number) => ({ ...row, lat: row.lat + meters / 111_000 });

function smallestGmina() {
  const { perPowiat, perGmina } = readJson<PrgStats>(prgStats(work));
  const share = (gmina: string) => perGmina[gmina] / perPowiat[gmina.slice(0, 4)];
  return Object.keys(perGmina).reduce((a, b) => (share(b) < share(a) ? b : a));
}
const smallest = smallestGmina();
const hasOffers = fs.existsSync(path.join(import.meta.dirname, "fixtures", "private", "offer_addresses.json"));

const scenarios: Scenario[] = [
  {
    name: "zepsute powiaty",
    from: "addr-build",
    gates: {
      "powiat-complete": ["3061", "020102"],
      "powiat-delta": ["0610"],
      "prev-match": [smallest.slice(0, 4), "1261", "1465", "0202", "2201", "1206"],
      roundtrip: ["0601", "0602"],
      "known-addr": [],
      traps: [],
      ...(hasOffers ? { "offer-addr": [] } : {}),
    },
    prepare(dir) {
      editPowiat(dir, "3061", () => []); // miasto bez adresów
      editPowiat(dir, "0201", (rows) => rows.filter((r) => !r.gmina.startsWith("020102")));
      editPowiat(dir, "0610", (rows) => rows.filter(() => random() > 0.05));
      editPowiat(dir, smallest.slice(0, 4), (rows) => rows.map((r) => (r.gmina === smallest ? shiftNorth(r, 300) : r)));
      // Oprócz przesunięcia ginie budynek z bramki traps.
      editPowiat(dir, "1261", (rows) => rows.filter((r) => !(r.street === "Basztowa" && r.num === "22")).map((r) => shiftNorth(r, 300)));
      // Zgubione po odczycie: liczniki PRG pełne, w plikach mniej.
      const cut = path.join(dir, "prg", "0601.tsv");
      replaceFile(cut, readTsv(cut).slice(0, -100).map(tsvRow).join(""));
      fs.rmSync(path.join(dir, "prg", "0602.tsv"));
      editPowiat(dir, "1465", (rows) => rotate(rows, "street"));
      editPowiat(dir, "0202", (rows) => rotate(rows, "num"));
      editPowiat(dir, "2201", (rows) => rows.map((r) => ({ ...r, lat: r.lon, lon: r.lat })));
      editPowiat(dir, "1206", (rows) => [...rows, ...Array.from({ length: 200 }, (_, i) => ({ ...rows[i], num: `${9000 + i}`, lat: 54.9, lon: 18 }))]);
    },
  },
  {
    name: "prawdziwe zmiany: wieś z prawami miejskimi, ubytek 1% i nowe domy",
    from: "addr-build",
    gates: {},
    prepare(dir) {
      const village = Object.keys(readJson<PrgStats>(prgStats(dir)).perGmina).find((gmina) => gmina.endsWith("2"))!;
      editPowiat(dir, village.slice(0, 4), (rows) => rows.map((r) => (r.gmina === village ? { ...r, gmina: `${village.slice(0, 6)}3` } : r)));
      editPowiat(dir, "0610", (rows) => rows.filter(() => random() > 0.01));
      editPowiat(dir, "1206", (rows) => [...rows, ...rows.slice(0, 1000).map((r) => ({ ...shiftNorth(r, 20), num: `${r.num}z` }))]);
    },
  },
  {
    name: "zepsute gotowe pliki i liczniki",
    from: "gates",
    gates: { "input-fresh": [], "prg-quality": [], roundtrip: [], "prev-match": ["0203"], "addr-files": ["0203"], "manifest-integrity": ["addr-0203.bin.gz", "addr-0204.bin.gz"] },
    prepare(dir) {
      const stats = readJson<PrgStats>(prgStats(dir));
      replaceFile(prgStats(dir), JSON.stringify({ ...stats, dbfDate: "2026-01-01", badTeryt: Math.round(stats.declared * 0.01) }));
      editPowiat(dir, "0205", (rows) => rows.map((r) => shiftNorth(r, 300)));
      const stage = (powiat: string) => path.join(dir, "stage", `addr-${powiat}.bin.gz`);
      replaceFile(stage("0203"), fs.readFileSync(stage("0206"))); // plik innego powiatu
      const flipped = fs.readFileSync(stage("0204"));
      flipped[9] ^= 1; // bajt systemu w nagłówku gzip: treść zostaje dobra, zmienia się tylko suma
      replaceFile(stage("0204"), flipped);
    },
  },
  {
    name: "ucięte archiwum",
    from: "prg-read",
    gates: { "zip-integrity": [] },
    prepare(dir) {
      const cut = path.join(dir, "cut.zip");
      const head = Buffer.alloc(20_000_000);
      const source = fs.openSync(zip, "r");
      fs.readSync(source, head);
      fs.closeSync(source);
      fs.writeFileSync(cut, head);
      return [`--zip=${cut}`];
    },
  },
  {
    name: "uszkodzone archiwum",
    from: "prg-read",
    gates: { "zip-integrity": [] },
    prepare(dir) {
      const corrupt = path.join(dir, "corrupt.zip");
      fs.copyFileSync(zip, corrupt);
      const file = fs.openSync(corrupt, "r+");
      // W kilku miejscach, bo w archiwum są też inne wpisy niż punkty adresowe.
      for (let tenth = 1; tenth < 10; tenth += 1) fs.writeSync(file, Buffer.alloc(4096, 0x55), 0, 4096, Math.floor((fs.statSync(corrupt).size * tenth) / 10));
      fs.closeSync(file);
      return [`--zip=${corrupt}`];
    },
  },
];

async function run({ name, from, gates, prepare }: Scenario, i: number) {
  const dir = path.join(root, String(i));
  for (const part of from === "prg-read" ? [] : from === "addr-build" ? ["prg"] : ["prg", "addr", "stage"]) linkCopy(part, dir);
  fs.mkdirSync(dir, { recursive: true });
  const options = prepare(dir) ?? [];
  const script = path.join(import.meta.dirname, "run-pipeline.ts");
  await new Promise((resolve) => {
    const args = [script, `--from=${from}`, `--work=${dir}`, `--publish=${path.join(dir, "out")}`, `--prev=${prev}`, ...options];
    spawn(process.execPath, args, { stdio: "ignore", windowsHide: true }).on("close", resolve);
  });
  const { failedGates } = readJson<RunStatus>(path.join(dir, "run_status.json"));
  const published = fs.existsSync(path.join(dir, "out", "current"));
  const reportFile = path.join(dir, "gates_report.json");
  const report = fs.existsSync(reportFile) ? readJson<{ name: string; info: string }[]>(reportFile) : [];
  const expected = Object.keys(gates);
  const problems = [
    ...expected.filter((gate) => !failedGates.includes(gate)).map((gate) => `${gate} nie padła`),
    ...failedGates.filter((gate) => !gates[gate]).map((gate) => `${gate} padła bez powodu: ${report.find((r) => r.name === gate)?.info}`),
    ...expected.flatMap((gate) => gates[gate].filter((code) => !report.find((r) => r.name === gate)?.info.includes(code)).map((code) => `${gate} nie wymienia ${code}`)),
    ...(published === (expected.length === 0) ? [] : [published ? "publikacja powstała" : "publikacja nie powstała"]),
  ];
  console.log(`${problems.length ? "FAIL" : "OK  "} ${name}: ${expected.join(", ") || "publikacja"}${problems.map((p) => `\n     ${p}`).join("")}`);
  return { name, problems };
}

fs.rmSync(root, { recursive: true, force: true });
// Naraz, bo każdy scenariusz to osobny proces (do 1,4 GB pamięci) i własny katalog.
const results = await Promise.all(scenarios.map(run));
writeJson(path.join(work, "falsify_report.json"), results);
fs.rmSync(root, { recursive: true, force: true });
process.exit(results.some((r) => r.problems.length) ? 1 : 0);
