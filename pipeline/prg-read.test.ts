// Cały odczyt na małym archiwum złożonym w teście; wymaga programu `unzip`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import zlib from "node:zlib";
import { readJson } from "./common.ts";
import type { PrgStats } from "./prg-read.ts";
import { readTsv } from "./tsv.ts";

const COLUMNS: [string, number][] = [["NUMER_PORZ", 8], ["NAZWA_ULC", 20], ["NAZWA_GMI", 12], ["TERYT_GMI", 7], ["NAZWA_MSC", 12], ["ID_SIMC", 7]];

function dbf(rows: string[][], columns = COLUMNS) {
  const recordLength = 1 + columns.reduce((sum, [, width]) => sum + width, 0);
  const header = Buffer.alloc(32 + 32 * columns.length + 1);
  header.set([3, 126, 12, 8]);
  header.writeUInt32LE(rows.length, 4);
  header.writeUInt16LE(header.length, 8);
  header.writeUInt16LE(recordLength, 10);
  columns.forEach(([name, width], i) => {
    header.write(name, 32 * (i + 1), "latin1");
    header[32 * (i + 1) + 16] = width;
  });
  header[header.length - 1] = 0x0d;
  const records = rows.map((row) => {
    const record = Buffer.alloc(recordLength, " ");
    let offset = 1;
    columns.forEach(([, width], i) => {
      record.write(row[i], offset, "utf8");
      offset += width;
    });
    return record;
  });
  return Buffer.concat([header, ...records, Buffer.from([0x1a])]);
}

function shp(points: [east: number, north: number][]) {
  const header = Buffer.alloc(100);
  header.writeInt32BE(9994, 0);
  return Buffer.concat([header, ...points.map(([east, north]) => {
    const record = Buffer.alloc(28);
    record.writeInt32BE(10, 4);
    record.writeInt32LE(1, 8);
    record.writeDoubleLE(east, 12);
    record.writeDoubleLE(north, 20);
    return record;
  })]);
}

/** ZIP bez kompresji. */
function zip(entries: Record<string, Buffer>) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(entries)) {
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(zlib.crc32(bytes), 10);
    common.writeUInt32LE(bytes.length, 14);
    common.writeUInt32LE(bytes.length, 18);
    common.writeUInt16LE(name.length, 22);
    const position = Buffer.alloc(14);
    position.writeUInt32LE(offset, 10);
    local.push(Buffer.from("PK\x03\x04"), common, Buffer.from(name), bytes);
    central.push(Buffer.from("PK\x01\x02"), Buffer.from([20, 0]), common, position, Buffer.from(name));
    offset += 30 + name.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(central.length / 5, 4);
  end.writeUInt16LE(central.length / 5, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...local, directory, Buffer.from("PK\x05\x06"), end]);
}

const rows = [
  ["1", "Długa", "Kraków", "1261011", "Kraków", "0950463"],
  ["2A", "", "Zabierzów", "1206162", "Wieś", "0000001"],
  ["", "Bez numeru", "Kraków", "1261011", "Kraków", "0950463"],
  ["3", "Żółta", "Kraków", "1261011", "Kraków", "0950463"],
];
const points: [number, number][] = [[567000, 244000], [555000, 250000], [567100, 244000], [567200, 244000]];

function read(t: TestContext, dbfBytes: Buffer, shpBytes: Buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prg-read-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "POLSKA.zip");
  fs.writeFileSync(file, zip({ "PRG_PunktyAdresowe_POLSKA.dbf": dbfBytes, "PRG_PunktyAdresowe_POLSKA.shp": shpBytes }));
  const out = path.join(dir, "prg");
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "9999.tsv"), "resztka z wcześniejszego przebiegu\n");
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(import.meta.dirname, "prg-read.ts"), file, out], { encoding: "utf8" });
  return { status, log: stdout + stderr, out };
}

test("odczyt: odrzucony rekord nie przesuwa punktów następnych", (t) => {
  const { status, log, out } = read(t, dbf(rows), shp(points));
  assert.equal(status, 0, log);
  assert.deepEqual(fs.readdirSync(out).sort(), ["1206.tsv", "1261.tsv", "prg_stats.json"]);
  const [first, second] = readTsv(path.join(out, "1261.tsv"));
  assert.deepEqual([first.street, first.num, second.street, second.num], ["Długa", "1", "Żółta", "3"]);
  assert.ok(second.lon > first.lon && Math.abs(first.lat - 50.06) < 0.05, `${first.lat} ${first.lon}`);
  const stats = readJson<PrgStats>(path.join(out, "prg_stats.json"));
  assert.deepEqual([stats.declared, stats.written, stats.emptyNumber, stats.noStreet, stats.dbfDate], [4, 3, 1, 1, "2026-12-08"]);
});

test("brak kolumny staje na prg-schema", (t) => {
  const { status, log } = read(t, dbf(rows, COLUMNS.map(([name, width]) => [name === "NAZWA_ULC" ? "ULICA" : name, width])), shp(points));
  assert.equal(status, 3, log);
  assert.match(log, /^GATE:prg-schema brak kolumny NAZWA_ULC/m);
});

test("inna liczba punktów niż rekordów staje na prg-count", (t) => {
  for (const wrong of [points.slice(1), [...points, points[0]]]) assert.match(read(t, dbf(rows), shp(wrong)).log, /^GATE:prg-count/m);
});
