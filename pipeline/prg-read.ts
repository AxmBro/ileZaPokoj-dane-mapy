// Krok 2: punkty adresowe PRG z POLSKA.zip do jednego TSV na powiat, bez rozpakowania 7 GB na dysk.
// Usage: node prg-read.ts <POLSKA.zip> <outDir>
// Wynik: <TERYT powiatu>.tsv (kolumny w tsv.ts) i prg_stats.json (liczniki do bramek).
// Wpisy punktów są w metodzie ZIP 9 (Deflate64), której Node nie zna; czyta ją systemowy `unzip` i sam sprawdza CRC.
import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { failGate, logPeakMemory, writeJson } from "./common.ts";
import { tsvRow } from "./tsv.ts";
import { puwg1992ToWgs84, readDbfHeader, shpPoints } from "./prg-format.ts";

export type PrgStats = {
  dbfDate: string; declared: number; written: number; noStreet: number;
  /** Odrzucone rekordy według powodu. `deleted` to rekordy skreślone w DBF, nie błąd. */
  deleted: number; badTeryt: number; emptyNumber: number; nullShape: number; badUtf8: number; outOfBox: number;
  perPowiat: Record<string, number>; perGmina: Record<string, number>;
};

const ENTRY = "PRG_PunktyAdresowe_POLSKA";
const UNZIP_NO_ENTRY = 11;
const DELETED = 0x2a;
const FLUSH_CHARS = 1 << 16;

const [zipFile, outDir] = process.argv.slice(2);
// Plik powiatu z wcześniejszego przebiegu nie może wejść do wydania.
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

function openEntry(extension: string) {
  const child = spawn("unzip", ["-p", zipFile, ENTRY + extension], { stdio: ["ignore", "pipe", "pipe"] });
  let errors = "";
  child.stderr.on("data", (text) => (errors += text));
  const exit = new Promise<number | null>((resolve, reject) => child.on("error", reject).on("close", resolve));
  const verify = async () => {
    const code = await exit;
    if (code === UNZIP_NO_ENTRY) failGate("prg-schema", `brak wpisu ${ENTRY}${extension}`);
    if (code !== 0) failGate("zip-integrity", `${ENTRY}${extension}: unzip ${code}: ${errors.trim().slice(0, 300)}`);
  };
  return { stream: child.stdout as AsyncIterable<Buffer>, verify };
}

async function readShp() {
  const { stream, verify } = openEntry(".shp");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  await verify();
  try {
    return shpPoints(Buffer.concat(chunks));
  } catch (error) {
    failGate("zip-integrity", String(error));
  }
}

const stats: PrgStats = {
  dbfDate: "", declared: 0, written: 0, noStreet: 0, deleted: 0, badTeryt: 0, emptyNumber: 0, nullShape: 0, badUtf8: 0, outOfBox: 0, perPowiat: {}, perGmina: {},
};

const cp1250 = new TextDecoder("windows-1250");
const decoded = new Map<string, string>();
// Pole DBF jest dopełnione spacjami do pełnej szerokości; ta sama nazwa wraca tysiące razy, stąd pamięć podręczna.
function textField(bytes: Buffer, start: number, width: number) {
  let end = start + width;
  while (end - start >= 4 && bytes.readInt32LE(end - 4) === 0x20202020) end -= 4;
  while (end > start && bytes[end - 1] === 0x20) end -= 1;
  const key = bytes.toString("latin1", start, end);
  let text = decoded.get(key);
  if (text === undefined) {
    const raw = bytes.subarray(start, end);
    if (!isUtf8(raw)) stats.badUtf8 += 1;
    text = (isUtf8(raw) ? raw.toString("utf8") : cp1250.decode(raw)).replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, "").replaceAll("\t", " ");
    decoded.set(key, text);
  }
  return text;
}

const outputs = new Map<string, { fd: number; text: string }>();
function writeRow(powiat: string, row: string) {
  let output = outputs.get(powiat);
  if (!output) outputs.set(powiat, (output = { fd: fs.openSync(path.join(outDir, `${powiat}.tsv`), "w"), text: "" }));
  output.text += row;
  if (output.text.length < FLUSH_CHARS) return;
  fs.writeFileSync(output.fd, output.text);
  output.text = "";
}

const nextPoint = await readShp();
const dbf = openEntry(".dbf");
let header: ReturnType<typeof readDbfHeader> = null;
let columns: Record<"num" | "street" | "gminaName" | "gmina" | "place" | "simc", { offset: number; width: number }>;
let rest: Buffer = Buffer.alloc(0);
let records = 0;

for await (const chunk of dbf.stream) {
  let bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk;
  if (!header) {
    header = readDbfHeader(bytes);
    if (!header) {
      rest = bytes;
      continue;
    }
    const { fields } = header;
    const column = (name: string) => fields.get(name) ?? failGate("prg-schema", `brak kolumny ${name}; są: ${[...fields.keys()].join(", ")}`);
    columns = { num: column("NUMER_PORZ"), street: column("NAZWA_ULC"), gminaName: column("NAZWA_GMI"), gmina: column("TERYT_GMI"), place: column("NAZWA_MSC"), simc: column("ID_SIMC") };
    stats.declared = header.records;
    stats.dbfDate = header.date;
    bytes = bytes.subarray(header.size);
  }
  const { recordLength } = header;
  const { num, street, gminaName, gmina, place, simc } = columns!;
  const count = Math.floor(bytes.length / recordLength);
  for (let i = 0; i < count; i += 1) {
    const p = i * recordLength;
    const point = nextPoint();
    if (point === undefined) failGate("prg-count", `SHP krótszy niż DBF przy rekordzie ${records}`);
    records += 1;
    if (bytes[p] === DELETED) {
      stats.deleted += 1;
      continue;
    }
    if (!point) {
      stats.nullShape += 1;
      continue;
    }
    const gminaCode = textField(bytes, p + gmina.offset, gmina.width);
    if (!/^\d{7}$/.test(gminaCode)) {
      stats.badTeryt += 1;
      continue;
    }
    const number = textField(bytes, p + num.offset, num.width);
    if (!number) {
      stats.emptyNumber += 1;
      continue;
    }
    if (!(point.east > 100000 && point.east < 900000 && point.north > 100000 && point.north < 800000)) {
      stats.outOfBox += 1;
      continue;
    }
    const { lat, lon } = puwg1992ToWgs84(point.east, point.north);
    const streetName = textField(bytes, p + street.offset, street.width);
    if (!streetName) stats.noStreet += 1;
    const powiat = gminaCode.slice(0, 4);
    writeRow(powiat, tsvRow({
      gmina: gminaCode, gminaName: textField(bytes, p + gminaName.offset, gminaName.width), simc: textField(bytes, p + simc.offset, simc.width),
      place: textField(bytes, p + place.offset, place.width), street: streetName, num: number, lat, lon,
    }));
    stats.written += 1;
    stats.perPowiat[powiat] = (stats.perPowiat[powiat] ?? 0) + 1;
    stats.perGmina[gminaCode] = (stats.perGmina[gminaCode] ?? 0) + 1;
  }
  rest = bytes.subarray(count * recordLength);
}
await dbf.verify();
for (const { fd, text } of outputs.values()) {
  fs.writeFileSync(fd, text);
  fs.closeSync(fd);
}
if (rest.length && !rest.every((byte) => byte === 0x1a)) failGate("prg-count", `DBF kończy się niepełnym rekordem, zostało ${rest.length} B`);
if (records !== stats.declared) failGate("prg-count", `DBF deklaruje ${stats.declared}, odczytano ${records}`);
if (nextPoint() !== undefined) failGate("prg-count", "SHP dłuższy niż DBF");
writeJson(path.join(outDir, "prg_stats.json"), stats);
const { perPowiat, perGmina, ...summary } = stats;
console.log(`powiaty ${Object.keys(perPowiat).length}, gminy ${Object.keys(perGmina).length}`, JSON.stringify(summary));
logPeakMemory();
