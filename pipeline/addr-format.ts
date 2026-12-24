// Format pliku `addr-<powiat>` (magia IZPA): zapis i odczyt adresu. Dekoder i `lookup` mają odpowiednik we wtyczce.
// Hierarchia: miejscowość -> ulica (albo brak ulicy) -> numery posortowane po części liczbowej i sufiksie.
// Klucz (miejscowość, ulica, numer) NIE jest unikalny: Warszawa ma te same pary w dwóch dzielnicach pod jednym ID_ULIC
// i bez kodu dzielnicy w PRG. Dlatego punkt z duplikatem zostaje, a odczyt zwraca wszystkich kandydatów.
import { ByteWriter, haversineM, makeReader, packFile, unpackFile, type Point } from "./common.ts";
import { compositeOf, fold, keyOf, parseNumber } from "./normalize.ts";

export type AddressRecord = Point & { gmina: string; gminaName: string; simc: string; place: string; street: string; num: string };
export type Bbox = [minLon: number, minLat: number, maxLon: number, maxLat: number];
type FileMeta = { format: 1; area: string; snapshot: string; attribution: string; bbox: Bbox };
type Header = FileMeta & { precision: number; gminas: [string, string][]; places: number; streetNames: number; sfx: number; groups: number; points: number };
type Stream = "placeNames" | "placeSimc" | "placeGm" | "streetNames" | "sfxNames" | "grp" | "nums" | "sfx" | "lat" | "lon";

const MAGIC = "IZPA";
const PRECISION = 1e5; // ok. 1 m
// Ten sam numer w odległości do ok. 2 m to duplikat zapisu, nie drugi budynek.
const SAME_POINT_LAT = 2;
const SAME_POINT_LON = 3;
const STREET_SLOTS = 2097152; // klucz grupy = miejscowość * STREET_SLOTS + ulica

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: Iterable<string>) => [...new Set(values)].sort(compareText);
const indexOf = (values: string[]) => new Map(values.map((value, i) => [value, i]));

export function encodeAddr(records: AddressRecord[], meta: FileMeta) {
  const gminas = [...new Map(records.map((r) => [r.gmina, r.gminaName]))].sort((a, b) => compareText(a[0], b[0]));
  const gminaIndex = indexOf(gminas.map(([code]) => code));
  const placeKey = (r: AddressRecord) => `${r.place}\t${r.gmina}\t${r.simc}`;
  const places = sortedUnique(records.map(placeKey));
  const placeIndex = indexOf(places);
  const streets = sortedUnique(records.map((r) => r.street));
  const streetIndex = indexOf(streets);
  const groups = new Map<number, { n: number; sfx: string; lat: number; lon: number }[]>();
  const sfxCount = new Map<string, number>();
  for (const r of records) {
    const key = placeIndex.get(placeKey(r))! * STREET_SLOTS + streetIndex.get(r.street)!;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    const { n, sfx } = parseNumber(r.num);
    group.push({ n, sfx, lat: Math.round(r.lat * PRECISION), lon: Math.round(r.lon * PRECISION) });
    if (sfx) sfxCount.set(sfx, (sfxCount.get(sfx) ?? 0) + 1);
  }
  // Najczęstsze sufiksy dostają najkrótsze numery.
  const suffixes = [...sfxCount].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).map(([sfx]) => sfx);
  const sfxIndex = indexOf(suffixes);

  const placeGm = new ByteWriter();
  for (const place of places) placeGm.varint(gminaIndex.get(place.split("\t")[1])!);
  const grp = new ByteWriter();
  const nums = new ByteWriter();
  const sfx = new ByteWriter();
  const lat = new ByteWriter();
  const lon = new ByteWriter();
  let previousPlace = 0;
  let previousLat = 0;
  let previousLon = 0;
  let dedup = 0;
  let points = 0;
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const place = Math.floor(key / STREET_SLOTS);
    const sorted = groups.get(key)!.sort((a, b) => a.n - b.n || compareText(a.sfx, b.sfx) || a.lat - b.lat || a.lon - b.lon);
    const unique: typeof sorted = [];
    for (const v of sorted) {
      const last = unique.at(-1);
      if (last && last.n === v.n && last.sfx === v.sfx && Math.abs(last.lat - v.lat) <= SAME_POINT_LAT && Math.abs(last.lon - v.lon) <= SAME_POINT_LON) dedup += 1;
      else unique.push(v);
    }
    grp.varint(place - previousPlace);
    previousPlace = place;
    grp.varint(key % STREET_SLOTS);
    grp.varint(unique.length);
    let previousNumber = 0;
    for (const v of unique) {
      nums.varint((v.n - previousNumber) * 2 + (v.sfx ? 1 : 0));
      previousNumber = v.n;
      if (v.sfx) sfx.varint(sfxIndex.get(v.sfx)!);
      lat.zigzag(v.lat - previousLat);
      lon.zigzag(v.lon - previousLon);
      previousLat = v.lat;
      previousLon = v.lon;
    }
    points += unique.length;
  }
  const text = (values: string[]) => Buffer.from(values.join("\n"), "utf8");
  const header: Header = { ...meta, precision: PRECISION, gminas, places: places.length, streetNames: streets.length, sfx: suffixes.length, groups: groups.size, points };
  const streams: Record<Stream, Uint8Array> = {
    placeNames: text(places.map((p) => p.split("\t")[0])), placeSimc: text(places.map((p) => p.split("\t")[2])), placeGm: placeGm.done(),
    streetNames: text(streets), sfxNames: text(suffixes), grp: grp.done(), nums: nums.done(), sfx: sfx.done(), lat: lat.done(), lon: lon.done(),
  };
  return { file: packFile(MAGIC, header, streams), points, dedup };
}

type AddressData = ReturnType<typeof decodeAddr>;
type Group = AddressData["groups"][number];

export function decodeAddr(file: Buffer) {
  const { header, streams } = unpackFile<Header, Stream>(file, MAGIC);
  // Pusty wpis w liście ulic jest znaczący: miejscowość bez ulic.
  const lines = (bytes: Buffer) => bytes.toString("utf8").split("\n");
  const placeNames = lines(streams.placeNames);
  const placeGmReader = makeReader(streams.placeGm);
  const placeGm = placeNames.map(() => placeGmReader.varint());
  const grp = makeReader(streams.grp);
  const nums = makeReader(streams.nums);
  const sfx = makeReader(streams.sfx);
  const latDelta = makeReader(streams.lat);
  const lonDelta = makeReader(streams.lon);
  const num = new Int32Array(header.points);
  const sfxI = new Int32Array(header.points);
  const lat = new Float64Array(header.points);
  const lon = new Float64Array(header.points);
  const groups: { place: number; street: number; start: number; count: number }[] = [];
  let place = 0;
  let latSum = 0;
  let lonSum = 0;
  let point = 0;
  for (let i = 0; i < header.groups; i += 1) {
    place += grp.varint();
    const street = grp.varint();
    const count = grp.varint();
    groups.push({ place, street, start: point, count });
    let number = 0;
    for (let k = 0; k < count; k += 1, point += 1) {
      const v = nums.varint();
      number += Math.floor(v / 2);
      num[point] = number;
      sfxI[point] = v & 1 ? sfx.varint() : -1;
      latSum += latDelta.zigzag();
      lonSum += lonDelta.zigzag();
      lat[point] = latSum / header.precision;
      lon[point] = lonSum / header.precision;
    }
  }
  if (point !== header.points) throw new Error(`liczba punktów po dekodowaniu ${point} != ${header.points}`);
  return { header, placeNames, placeGm, streetNames: lines(streams.streetNames), sfxNames: lines(streams.sfxNames), groups, num, sfxI, lat, lon };
}

export type AddressIndex = ReturnType<typeof createAddrIndex>;

/** Indeks odczytu: klucz miejscowości -> klucz ulicy -> grupy. Pusty klucz ulicy = miejscowość bez ulic. */
export function createAddrIndex(d: AddressData) {
  const streetKeys = d.streetNames.map(keyOf);
  const byPlace = new Map<string, Map<string, Group[]>>();
  for (const group of d.groups) {
    const placeKey = fold(d.placeNames[group.place]);
    let streets = byPlace.get(placeKey);
    if (!streets) byPlace.set(placeKey, (streets = new Map()));
    const list = streets.get(streetKeys[group.street]);
    if (list) list.push(group);
    else streets.set(streetKeys[group.street], [group]);
  }
  return { d, byPlace };
}

const suffixOf = (d: AddressData, i: number) => (d.sfxI[i] >= 0 ? d.sfxNames[d.sfxI[i]] : "");
export const numberOf = (d: AddressData, i: number) => `${d.num[i] || ""}${suffixOf(d, i)}`;

// Skupiska punktów ulicy: dwie Szklarniowe w Warszawie to dwa fragmenty o kilkanaście km od siebie.
function clusters(points: Point[], gapM = 1500) {
  const out: (Point & { count: number })[] = [];
  for (const p of points) {
    const near = out.find((c) => haversineM(c, p) < gapM);
    if (!near) {
      out.push({ lat: p.lat, lon: p.lon, count: 1 });
      continue;
    }
    near.count += 1;
    near.lat += (p.lat - near.lat) / near.count;
    near.lon += (p.lon - near.lon) / near.count;
  }
  return out;
}

// Nazwisko bez imienia: "Mickiewicza" -> "Adama Mickiewicza". Dwa różne pełne klucze dają kandydatów z obu ulic.
function streetGroups(streets: Map<string, Group[]>, street: string) {
  const key = keyOf(street);
  const exact = streets.get(key);
  if (exact || key.length < 4) return exact;
  const groups = [...streets].filter(([name]) => name.endsWith(` ${key}`)).flatMap(([, list]) => list);
  return groups.length ? groups : undefined;
}

type NumberStatus = "exact" | "composite" | "base";

// Kolejność wyboru: numer dokładny, potem budynek złożony, potem podstawa numeru z lokalem.
// Nigdy nie zwraca innego numeru na podstawie wspólnego początku: "Długa 999" to nie "Długa 9".
function findNumber(d: AddressData, groups: Group[], wanted: string): { points: number[]; status: NumberStatus } | null {
  const q = parseNumber(wanted);
  const flat = compositeOf(q);
  const hits: Record<NumberStatus, number[]> = { exact: [], composite: [], base: [] };
  for (const group of groups) {
    for (let i = group.start; i < group.start + group.count; i += 1) {
      const n = d.num[i];
      const sfx = suffixOf(d, i);
      if (n === q.n && sfx === q.sfx) {
        hits.exact.push(i);
        continue;
      }
      const building = sfx && !q.sfx ? compositeOf({ n, sfx }) : null;
      if (building) {
        // Zapytanie 84, 92 lub 86 przy budynku 84/92: oba końce, a między nimi ta sama parzystość i rozpiętość do 10.
        const span = building.b - building.a;
        const inside = span > 0 && span <= 10 && q.n > building.a && q.n < building.b && (q.n - building.a) % 2 === 0;
        if (q.n === building.a || q.n === building.b || inside) hits.composite.push(i);
      }
      if (flat && n === flat.a && sfx === flat.aSfx) hits.base.push(i);
    }
  }
  for (const status of ["exact", "composite", "base"] as const) if (hits[status].length) return { points: hits[status], status };
  return null;
}

export type AddressQuery = { place: string; street?: string; number?: string; near?: Point };
type Candidate = Point & { num?: string };
export type LookupResult = {
  status: NumberStatus | "street" | "place" | "none";
  candidates: Candidate[];
  ambiguous: boolean;
  /** Jeden wybrany punkt albo null, gdy kandydaci leżą daleko od siebie i brak `near`. */
  chosen: Candidate | null;
  streetless: boolean;
};

export function lookup({ d, byPlace }: AddressIndex, { place, street, number, near }: AddressQuery): LookupResult {
  const none: LookupResult = { status: "none", candidates: [], ambiguous: false, chosen: null, streetless: false };
  const streets = byPlace.get(fold(place));
  if (!streets) return none;
  const nearest = (list: Candidate[], to: Point) => list.toSorted((a, b) => haversineM(a, to) - haversineM(b, to))[0];
  const pointsOf = (groups: Group[]) => groups.flatMap((g) => Array.from({ length: g.count }, (_, k) => ({ lat: d.lat[g.start + k], lon: d.lon[g.start + k] })));
  const groups = street ? streetGroups(streets, street) : streets.get("");
  if (street && !groups) return none;
  const hit = number && groups ? findNumber(d, groups, number) : null;
  if (hit) {
    const candidates = hit.points.map((i) => ({ lat: d.lat[i], lon: d.lon[i], num: numberOf(d, i) }));
    const ambiguous = candidates.length > 1 && clusters(candidates).length > 1;
    const chosen = !ambiguous ? candidates[0] : near ? nearest(candidates, near) : null;
    return { status: hit.status, candidates, ambiguous, chosen, streetless: !street };
  }
  if (!street) {
    const candidates = clusters(pointsOf([...streets.values()].flat()), 3000).sort((a, b) => b.count - a.count);
    return { status: "place", candidates, ambiguous: false, chosen: candidates[0], streetless: false };
  }
  const candidates = clusters(pointsOf(groups!)).sort((a, b) => b.count - a.count);
  const chosen = near ? nearest(candidates, near) : candidates.length === 1 ? candidates[0] : null;
  return { status: "street", candidates, ambiguous: candidates.length > 1, chosen, streetless: false };
}
