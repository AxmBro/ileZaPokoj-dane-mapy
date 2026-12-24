import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createAddrIndex, decodeAddr, encodeAddr, lookup, type AddressRecord } from "./addr-format.ts";
import { haversineM, readJson } from "./common.ts";
import { compositeOf, keyOf, parseNumber } from "./normalize.ts";
import { puwg1992ToWgs84, readDbfHeader, shpPoints } from "./prg-format.ts";

test("pary nazw ulic dają ten sam klucz co odczyt we wtyczce", () => {
  const pairs = readJson<[string, string][]>(path.join(import.meta.dirname, "fixtures", "street_keys.json"));
  assert.ok(pairs.length > 0);
  for (const [a, b] of pairs) assert.equal(keyOf(a), keyOf(b), `${a} / ${b}`);
  assert.notEqual(keyOf("Długa"), keyOf("Krótka"));
});

test("numery domów", () => {
  assert.deepEqual(parseNumber("12 A"), { n: 12, sfx: "a" });
  assert.deepEqual(parseNumber("84/92"), { n: 84, sfx: "/92" });
  assert.deepEqual(parseNumber("BN"), { n: 0, sfx: "bn" });
  assert.deepEqual(compositeOf(parseNumber("17-19")), { a: 17, aSfx: "", b: 19 });
  assert.equal(compositeOf(parseNumber("12a")), null);
});

const base = { gmina: "1261011", gminaName: "Kraków", simc: "0950463", place: "Kraków" };
const records: AddressRecord[] = [
  { ...base, street: "Długa", num: "9", lat: 50.07, lon: 19.94 },
  { ...base, street: "Długa", num: "9", lat: 50.07001, lon: 19.94001 },
  { ...base, street: "Długa", num: "84/92", lat: 50.071, lon: 19.941 },
  { ...base, street: "Długa", num: "12A", lat: 50.072, lon: 19.942 },
  { ...base, place: "Wieś", street: "", num: "3", lat: 50.2, lon: 19.8 },
];
const encoded = encodeAddr(records, { format: 1, area: "1261", snapshot: "2026-12-24", attribution: "nota", bbox: [19.8, 50, 20, 50.2] });

test("plik adresów: zapis, odczyt i wyszukanie", () => {
  assert.equal(encoded.points, 4);
  assert.equal(encoded.dedup, 1);
  const index = createAddrIndex(decodeAddr(encoded.file));
  const find = (street: string, number: string) => lookup(index, { place: "Kraków", street, number });
  assert.deepEqual(find("ul. Długa", "12 a").chosen, { lat: 50.072, lon: 19.942, num: "12a" });
  assert.equal(find("Długa", "86").status, "composite");
  assert.equal(find("Długa", "9/3").status, "base");
  assert.equal(find("Długa", "999").status, "street");
  assert.equal(find("Krótka", "1").status, "none");
  assert.equal(lookup(index, { place: "Wieś", number: "3" }).status, "exact");
});

test("ucięty plik adresów rzuca zamiast oddać złe punkty", () => {
  assert.throws(() => decodeAddr(encoded.file.subarray(0, -3)));
  assert.throws(() => decodeAddr(Buffer.concat([Buffer.from("XXXX"), encoded.file.subarray(4)])));
});

test("współrzędne PUWG 1992 na południku środkowym", () => {
  const { lat, lon } = puwg1992ToWgs84(500000, 500000);
  assert.ok(Math.abs(lon - 19) < 1e-9);
  assert.ok(lat > 52 && lat < 53);
  const kilometerNorth = haversineM({ lat, lon }, puwg1992ToWgs84(500000, 501000));
  assert.ok(Math.abs(kilometerNorth - 1000 / 0.9993) < 4, `${kilometerNorth}`);
});

test("nagłówek DBF: położenie pól i niepełny odczyt", () => {
  const header = Buffer.alloc(32 + 2 * 32 + 1);
  header.set([3, 126, 12, 8]);
  header.writeUInt32LE(7, 4);
  header.writeUInt16LE(header.length, 8);
  header.writeUInt16LE(1 + 10 + 7, 10);
  header.write("NUMER_PORZ", 32, "latin1");
  header[32 + 16] = 10;
  header.write("TERYT_GMI", 64, "latin1");
  header[64 + 16] = 7;
  header[96] = 0x0d;
  assert.equal(readDbfHeader(header.subarray(0, 40)), null);
  const parsed = readDbfHeader(header)!;
  assert.deepEqual({ records: parsed.records, recordLength: parsed.recordLength, date: parsed.date }, { records: 7, recordLength: 18, date: "2026-12-08" });
  assert.deepEqual([...parsed.fields], [["NUMER_PORZ", { offset: 1, width: 10 }], ["TERYT_GMI", { offset: 11, width: 7 }]]);
});

test("punkty SHP: rekord bez punktu nie przesuwa następnych", () => {
  const file = Buffer.alloc(100 + 12 + 28);
  file.writeInt32BE(9994, 0);
  file.writeInt32BE(2, 104);
  file.writeInt32BE(10, 116);
  file.writeInt32LE(1, 120);
  file.writeDoubleLE(567000, 124);
  file.writeDoubleLE(244000, 132);
  const next = shpPoints(file);
  assert.equal(next(), null);
  assert.deepEqual(next(), { east: 567000, north: 244000 });
  assert.equal(next(), undefined);
  assert.throws(() => shpPoints(Buffer.alloc(200)));
});
