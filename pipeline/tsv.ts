// Pośredni TSV powiatu: zapisuje prg-read.ts, czytają addr-build.ts i bramka roundtrip.
import fs from "node:fs";
import type { AddressRecord } from "./addr-format.ts";

export const tsvRow = (r: AddressRecord) =>
  `${r.gmina}\t${r.gminaName}\t${r.simc}\t${r.place}\t${r.street}\t${r.num}\t${r.lat.toFixed(6)}\t${r.lon.toFixed(6)}\n`;

export function readTsv(file: string): AddressRecord[] {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.pop(); // plik kończy się znakiem nowej linii
  return lines.map((line) => {
    const [gmina, gminaName, simc, place, street, num, lat, lon] = line.split("\t");
    return { gmina, gminaName, simc, place, street, num, lat: Number(lat), lon: Number(lon) };
  });
}
