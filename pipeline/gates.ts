// Krok 5: bramki jakości na plikach ze stage, czyli tych, które poszłyby do publikacji.
// Usage: node gates.ts <workDir> <katalog poprzedniego wydania albo ""> [bramki tylko ostrzegające, po przecinku]
// Kod 0 = można publikować, 3 = coś padło; linia GATE:<nazwa> dla każdej padniętej, ALARM dla ostrzeżenia.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { AddrIndexFile, AddrStats } from "./addr-build.ts";
import { createAddrIndex, decodeAddr, lookup, numberOf, type AddressIndex, type AddressQuery, type LookupResult } from "./addr-format.ts";
import { GATE_NAMES, haversineM, logPeakMemory, PRG_LICENCE, readJson, seededRandom, sha256, writeJson, type GateName, type Point } from "./common.ts";
import type { Manifest } from "./manifest.ts";
import { fold } from "./normalize.ts";
import type { PrgStats } from "./prg-read.ts";
import type { Counts } from "./run-pipeline.ts";
import { readTsv } from "./tsv.ts";

const POWIATS = 380;
const MAX_INPUT_AGE_DAYS = 45;
const DAY_MS = 864e5;
// Wtyczka pobiera plik powiatu w całości; największy (2026-12) ma 0,4 MB.
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const TSV_SAMPLE = 60;

const [work, prevDir, allowList = ""] = process.argv.slice(2);
const allowed = new Set(allowList.split(","));
const stage = path.join(work, "stage");
const fixtures = path.join(import.meta.dirname, "fixtures");
const prg = readJson<PrgStats>(path.join(work, "prg", "prg_stats.json"));
const addrStats = readJson<AddrStats>(path.join(work, "addr", "addr_stats.json"));
const manifest = readJson<Manifest>(path.join(stage, "manifest.json"));
const gunzip = (dir: string, name: string) => zlib.gunzipSync(fs.readFileSync(path.join(dir, name)));
const loadIndex = (dir: string, powiat: string) => createAddrIndex(decodeAddr(gunzip(dir, `addr-${powiat}.bin.gz`)));

const addresses = new Map<string, AddressIndex>();
for (const { area } of addrStats) addresses.set(area, loadIndex(stage, area));
const powiat = (code: string) => {
  const index = addresses.get(code);
  if (!index) throw new Error(`brak powiatu ${code}`);
  return index;
};
const placePowiats = new Map((JSON.parse(gunzip(stage, "addr-index.json.gz").toString()) as AddrIndexFile).places.map(([name, ...list]) => [fold(name), list.map((entry) => entry.split(":")[0])]));

const nearestM = (candidates: Point[], to: Point) => Math.min(...candidates.map((c) => haversineM(c, to)));
const RANK: Record<LookupResult["status"], number> = { exact: 5, composite: 4, base: 3, street: 2, place: 1, none: 0 };
/** Najlepszy wynik ze wszystkich powiatów, w których jest miejscowość o tej nazwie. */
function lookupAnywhere(query: AddressQuery) {
  const results = (placePowiats.get(fold(query.place)) ?? []).map((code) => lookup(powiat(code), query));
  return results.reduce<LookupResult | null>((best, r) => (!best || RANK[r.status] > RANK[best.status] ? r : best), null);
}

type FixtureAddress = Point & { place: string; street: string; number: string };
// Prywatne dane testowe nie leżą w publicznym repo, workflow zapisuje je z sekretu.
const privateFixture = (name: string): FixtureAddress[] | null => {
  const file = path.join(fixtures, "private", name);
  return fs.existsSync(file) ? readJson(file) : null;
};

type Verdict = { ok: boolean; info: string };
const gates = {} as Record<GateName, () => Verdict>;
/** Bez odniesienia bramka nie ma czego porównać: na runnerze to błąd, lokalnie pominięcie. */
const missing = (what: string): Verdict => ({ ok: !process.env.CI, info: `POMINIĘTA, brak: ${what}` });
const percent = (share: number, digits = 1) => `${(100 * share).toFixed(digits)}%`;

/** Łapie: ponowne wydanie tych samych, starych danych. */
gates["input-fresh"] = () => {
  const age = (Date.now() - Date.parse(prg.dbfDate)) / DAY_MS;
  return { ok: age <= MAX_INPUT_AGE_DAYS, info: `PRG z ${prg.dbfDate}, ${age.toFixed(0)} dni` };
};

/** Łapie: przesunięte kolumny, zepsute kodowanie, puste pola. */
gates["prg-quality"] = () => {
  const rejected = prg.badTeryt + prg.emptyNumber + prg.nullShape + prg.badUtf8 + prg.outOfBox;
  const noStreet = prg.noStreet / prg.written;
  return { ok: rejected / prg.declared < 0.0005 && noStreet > 0.3 && noStreet < 0.42, info: `odrzucone ${rejected}, bez ulicy ${percent(noStreet)}` };
};

/** Łapie: brak powiatu albo gminy. */
gates["powiat-complete"] = () => {
  if (!prevDir) return missing("poprzednie wydanie");
  const prev = readJson<Counts>(path.join(prevDir, "counts.json"));
  // Siódma cyfra TERYT to rodzaj gminy i zmienia się, gdy wieś dostaje prawa miejskie (co roku 1 stycznia).
  const gmina = (code: string) => code.slice(0, 6);
  const now = new Set(Object.keys(prg.perGmina).map(gmina));
  const lost = [...Object.keys(prev.perPowiat).filter((code) => !prg.perPowiat[code]), ...new Set(Object.keys(prev.perGmina).map(gmina).filter((code) => !now.has(code)))];
  const count = Object.keys(prg.perPowiat).length;
  return { ok: count === POWIATS && !lost.length, info: `powiaty ${count}/${POWIATS}, gminy ${now.size}, zniknęły: ${lost.slice(0, 20).join(" ") || "-"}` };
};

/** Łapie: obcięte wydanie, nagły ubytek lub przyrost punktów w powiecie. */
gates["powiat-delta"] = () => {
  if (!prevDir) return missing("poprzednie wydanie");
  const prev = readJson<Counts>(path.join(prevDir, "counts.json"));
  const changes = Object.entries(prev.perPowiat).map(([code, count]) => ({ code, change: (prg.perPowiat[code] ?? 0) / count - 1 }));
  const bad = changes.filter(({ change }) => change < -0.02 || change > 0.05);
  const worst = changes.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a));
  return { ok: !bad.length, info: `największa zmiana ${worst.code}: ${percent(worst.change, 2)}, poza progiem -2%/+5%: ${bad.slice(0, 20).map((b) => `${b.code}:${percent(b.change)}`).join(" ") || "-"}` };
};

const PREV_SAMPLE = 1500;
const MOVED_M = 50;
// Najgorszy powiat w wydaniach z 2026-11 i 2026-12: odnalezione 98,3%, przesunięte 0,3%. Najmniejsza gmina to 1,4% punktów
// powiatu, więc przesunięcie jednej gminy przekracza próg.
const MIN_FOUND = 0.95;
const MAX_MOVED = 0.01;
const BBOX_MARGIN_DEG = 0.02; // ok. 2 km
const MAX_OUTSIDE = 0.001;
/** Łapie: adresy przesunięte, z pomieszanymi ulicami albo numerami, w całym powiecie lub w jednej gminie; nowe punkty daleko od powiatu. */
gates["prev-match"] = () => {
  if (!prevDir) return missing("poprzednie wydanie");
  const rows = Object.keys(readJson<Counts>(path.join(prevDir, "counts.json")).perPowiat).filter((code) => addresses.has(code)).map((code) => {
    const now = powiat(code);
    const prev = decodeAddr(gunzip(prevDir, `addr-${code}.bin.gz`));
    const step = Math.max(1, Math.floor(prev.header.points / PREV_SAMPLE));
    let sample = 0;
    let found = 0;
    let moved = 0;
    for (const group of prev.groups) {
      for (let i = Math.ceil(group.start / step) * step; i < group.start + group.count; i += step) {
        sample += 1;
        const at = { lat: prev.lat[i], lon: prev.lon[i] };
        const result = lookup(now, { place: prev.placeNames[group.place], street: prev.streetNames[group.street], number: numberOf(prev, i) || "bn", near: at });
        if (result.status !== "exact") continue;
        found += 1;
        if (nearestM(result.candidates, at) > MOVED_M) moved += 1;
      }
    }
    const [west, south, east, north] = prev.header.bbox;
    const { lat, lon, header } = now.d;
    let outside = 0;
    for (let i = 0; i < header.points; i += 1) {
      if (lon[i] < west - BBOX_MARGIN_DEG || lon[i] > east + BBOX_MARGIN_DEG || lat[i] < south - BBOX_MARGIN_DEG || lat[i] > north + BBOX_MARGIN_DEG) outside += 1;
    }
    return { code, sample, found: found / sample, moved: moved / Math.max(1, found), outside: outside / header.points };
  });
  const bad = rows.filter((r) => r.found < MIN_FOUND || r.moved > MAX_MOVED || r.outside > MAX_OUTSIDE);
  const describe = (r: (typeof rows)[number]) => `${r.code} (jest ${percent(r.found)}, przesunięte ${percent(r.moved)}, poza powiatem ${percent(r.outside, 2)})`;
  const worst = [rows.toSorted((a, b) => a.found - b.found)[0], rows.toSorted((a, b) => b.moved - a.moved)[0], rows.toSorted((a, b) => b.outside - a.outside)[0]];
  return { ok: !bad.length, info: `adresy z poprzedniego wydania ${rows.reduce((sum, r) => sum + r.sample, 0)}, najgorsze: ${worst.map(describe).join(", ")}; złe: ${bad.slice(0, 20).map(describe).join(", ") || "-"}` };
};

/** Łapie: błąd wspólny obu wydaniom - zły układ współrzędnych, zepsuty klucz, zgubione miasto. */
gates["known-addr"] = () => {
  const open = readJson<FixtureAddress[]>(path.join(fixtures, "known_addresses.json"));
  const hidden = privateFixture("known_addresses.json") ?? [];
  const rows = [...open.map((a) => ({ ...a, label: `${a.street} ${a.number}` })), ...hidden.map((a) => ({ ...a, label: "wpis prywatny" }))].map((a) => {
    const result = lookupAnywhere(a);
    return { label: a.label, status: result?.status ?? "none", m: result?.candidates.length ? Math.round(nearestM(result.candidates, a)) : Infinity };
  });
  const bad = rows.filter((r) => RANK[r.status] < RANK.composite || r.m > 100);
  // Plik w repo to wyłącznie budynki instytucji; adres z listy prywatnej nie może do niego trafić.
  const key = (a: FixtureAddress) => [a.place, a.street, a.number].map((text) => fold(String(text))).join("|");
  const secret = new Set([...hidden, ...(privateFixture("offer_addresses.json") ?? [])].map(key));
  const leaked = open.filter((a) => secret.has(key(a))).length;
  return { ok: !leaked && rows.length > 0 && bad.length <= Math.floor(rows.length * 0.05), info: `${leaked ? `wpisy prywatne w pliku publicznym: ${leaked}; ` : ""}${rows.length - bad.length}/${rows.length} w 100 m; złe: ${bad.map((b) => `${b.label}:${b.status}:${b.m}`).join("; ") || "-"}` };
};

/** Łapie: spadek trafień na adresach z prawdziwych ofert. */
gates["offer-addr"] = () => {
  const list = privateFixture("offer_addresses.json");
  if (!list) return missing("fixtures/private/offer_addresses.json (sekret PRIVATE_FIXTURES)");
  const hits = list.filter((a) => RANK[lookupAnywhere(a)?.status ?? "none"] >= RANK.base).length;
  return { ok: hits / list.length >= 0.85, info: `${hits}/${list.length} = ${percent(hits / list.length)}` };
};

/** Łapie: utratę lub zmianę punktów na drodze odczyt PRG -> TSV -> gotowy plik. */
gates.roundtrip = () => {
  const random = seededRandom(20261107);
  const input = new Map(addrStats.map((r) => [r.area, r.inputPoints]));
  const lost = new Set([...Object.keys(prg.perPowiat), ...input.keys()].filter((code) => prg.perPowiat[code] !== input.get(code)));
  let wrong = 0;
  for (const { area, inputPoints, dedup } of addrStats) {
    const index = powiat(area);
    if (inputPoints - dedup !== index.d.header.points) lost.add(area);
    const records = readTsv(path.join(work, "prg", `${area}.tsv`));
    for (let k = 0; k < TSV_SAMPLE; k += 1) {
      const r = records[Math.floor(random() * records.length)];
      const result = lookup(index, { place: r.place, street: r.street, number: r.num });
      if (result.status !== "exact" || nearestM(result.candidates, r) > 5) wrong += 1;
    }
  }
  return { ok: !lost.size && !wrong, info: `powiaty ze zgubionymi punktami: ${[...lost].slice(0, 20).join(" ") || "-"}; próba ${addrStats.length * TSV_SAMPLE}, złe ${wrong}` };
};

/** Łapie: regresję w odczycie znanych pułapek na prawdziwych danych. */
gates.traps = () => {
  const warsaw = powiat("1465");
  const krakow = powiat("1261");
  const marszalkowska = (number: string, street = "Marszałkowska") => lookup(warsaw, { place: "Warszawa", street, number });
  const inKrakow = (street: string, number: string) => lookup(krakow, { place: "Kraków", street, number });
  const twoStreets = { place: "Warszawa", street: "Szklarniowa", number: "16" };
  const duplicate = lookup(warsaw, twoStreets);
  const estate = [inKrakow("Osiedle Piastów", "1"), inKrakow("os. Piastów", "1")];
  const withLetter = krakow.d.groups.flatMap((g) => (krakow.d.streetNames[g.street] ? Array.from({ length: g.count }, (_, k) => ({ g, i: g.start + k })) : [])).find(({ i }) => /^\d+[a-z]$/.test(numberOf(krakow.d, i)))!;
  const letterStreet = krakow.d.streetNames[withLetter.g.street];
  const letterNumber = numberOf(krakow.d, withLetter.i);
  const village = powiat("1206");
  const streetless = [...village.byPlace.values()].find((streets) => streets.size === 1 && streets.has(""))!.get("")![0];
  const checks: Record<string, boolean> = {
    "duplikat klucza zwraca 2 kandydatów bez wyboru": duplicate.candidates.length === 2 && duplicate.ambiguous && !duplicate.chosen,
    "pin OLX rozstrzyga duplikat": (lookup(warsaw, { ...twoStreets, near: { lat: 52.33, lon: 21.02 } }).chosen?.lat ?? 0) > 52.3,
    "przedrostek ulicy bez znaczenia": ["ulica Marszałkowska", "ul. Marszałkowska", "Marszałkowska"].every((street) => marszalkowska("84/92", street).status === "exact"),
    "numer złożony: 84, 86 i 92 to budynek 84/92": ["84", "86", "92"].every((number) => marszalkowska(number).status === "composite" && marszalkowska(number).chosen?.num === "84/92"),
    "zły numer nie daje innego numeru": marszalkowska("999").status === "street" && inKrakow("Długa", "999").status === "street",
    "numer z lokalem 22/3 to budynek 22": inKrakow("Basztowa", "22/3").status === "base" && inKrakow("Basztowa", "22/3").chosen?.num === "22",
    "osiedle: obie formy dają ten sam punkt": estate.every((r) => r.status === "exact") && estate[0].chosen?.lat === estate[1].chosen?.lat,
    "numer z literą: 12A i 12 a to 12a": [letterNumber.toUpperCase(), letterNumber.replace(/(\d)([a-z])/, "$1 $2")].every((number) => inKrakow(letterStreet, number).status === "exact"),
    "miejscowość bez ulic: numer trafia": lookup(village, { place: village.d.placeNames[streetless.place], number: numberOf(village.d, streetless.start) || "bn" }).streetless,
  };
  const bad = Object.keys(checks).filter((name) => !checks[name]);
  return { ok: !bad.length, info: `${Object.keys(checks).length - bad.length}/${Object.keys(checks).length}; złe: ${bad.join("; ") || "-"}` };
};

/** Łapie: plik innego powiatu pod tą nazwą, brak noty licencyjnej, plik za duży dla użytkownika. */
gates["addr-files"] = () => {
  const bad = [...addresses].filter(([code, { d }]) => d.header.area !== code || d.header.attribution !== PRG_LICENCE).map(([code]) => code);
  const largest = manifest.files.reduce((a, b) => (b.size > a.size ? b : a));
  return { ok: !bad.length && largest.size <= MAX_FILE_BYTES, info: `największy ${largest.name} ${largest.size} B; złe: ${bad.join(" ") || "-"}` };
};

/** Łapie: plik uszkodzony, dołożony albo zgubiony po policzeniu sum. */
gates["manifest-integrity"] = () => {
  const names = fs.readdirSync(stage).filter((name) => name !== "manifest.json");
  const listed = new Map(manifest.files.map((f) => [f.name, f.sha256]));
  const bad = names.filter((name) => listed.get(name) !== sha256(fs.readFileSync(path.join(stage, name))));
  return { ok: !bad.length && names.length === listed.size, info: `pliki ${names.length}/${listed.size}, niezgodne: ${bad.slice(0, 5).join(" ") || "-"}` };
};

const report: (Verdict & { name: string })[] = [];
for (const name of GATE_NAMES) {
  let verdict: Verdict;
  try {
    verdict = gates[name]();
  } catch (error) {
    verdict = { ok: false, info: `wyjątek: ${error instanceof Error ? error.message : error}` };
  }
  report.push({ name, ...verdict });
  const alarm = !verdict.ok && allowed.has(name);
  console.log(`${verdict.ok ? "OK   " : alarm ? "ALARM" : "FAIL "} ${name}: ${verdict.info}`);
  if (!verdict.ok && !alarm) console.log(`GATE:${name}`);
}
writeJson(path.join(work, "gates_report.json"), report);
logPeakMemory();
process.exit(report.some((r) => !r.ok && !allowed.has(r.name)) ? 3 : 0);
