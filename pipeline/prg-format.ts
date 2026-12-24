// Formaty wejścia PRG: nagłówek DBF, punkty SHP i układ współrzędnych. Czyste funkcje bez plików.
import type { Point } from "./common.ts";

type DbfField = { offset: number; width: number };

/** Nagłówek DBF: liczba i długość rekordów, data wydania, położenie pól. `size` = ile bajtów zajmuje, null = potrzeba więcej. */
export function readDbfHeader(bytes: Buffer) {
  if (bytes.length < 32 || bytes.length < bytes.readUInt16LE(8)) return null;
  const size = bytes.readUInt16LE(8);
  const fields = new Map<string, DbfField>();
  let offset = 1; // bajt 0 rekordu to znacznik usunięcia
  for (let p = 32; p + 32 <= size && bytes[p] !== 0x0d; p += 32) {
    const name = bytes.toString("latin1", p, p + 11).split("\0")[0];
    fields.set(name, { offset, width: bytes[p + 16] });
    offset += bytes[p + 16];
  }
  const date = [1900 + bytes[1], bytes[2], bytes[3]].map((v) => String(v).padStart(2, "0")).join("-");
  return { size, records: bytes.readUInt32LE(4), recordLength: bytes.readUInt16LE(10), date, fields };
}

const SHP_HEADER = 100;
const SHP_POINT_BYTES = 20;

/** Kolejne punkty pliku SHP (metry PUWG 1992): `null` = rekord bez punktu, `undefined` = koniec pliku. */
export function shpPoints(bytes: Buffer) {
  if (bytes.length < SHP_HEADER || bytes.readInt32BE(0) !== 9994) throw new Error("zły nagłówek SHP");
  let position = SHP_HEADER;
  return () => {
    if (position + 8 > bytes.length) return undefined;
    const length = bytes.readInt32BE(position + 4) * 2;
    const content = position + 8;
    if (content + length > bytes.length) return undefined;
    position = content + length;
    return length < SHP_POINT_BYTES ? null : { east: bytes.readDoubleLE(content + 4), north: bytes.readDoubleLE(content + 12) };
  };
}

// PUWG 1992 (EPSG:2180) -> WGS84: odwrotne Transverse Mercator (GRS80, szereg Krügera do n^4).
const FLATTENING = 1 / 298.257222101;
const N = FLATTENING / (2 - FLATTENING);
const SCALE = 0.9993 * (6378137 / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const FALSE_EAST = 500000;
const FALSE_NORTH = -5300000;
const CENTRAL_MERIDIAN = 19;
const BETA = [
  N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96 - N ** 4 / 360,
  N ** 2 / 48 + N ** 3 / 15 - (437 * N ** 4) / 1440,
  (17 * N ** 3) / 480 - (37 * N ** 4) / 840,
  (4397 * N ** 4) / 161280,
];
const DELTA = [
  2 * N - (2 * N ** 2) / 3 - 2 * N ** 3 + (116 * N ** 4) / 45,
  (7 * N ** 2) / 3 - (8 * N ** 3) / 5 - (227 * N ** 4) / 45,
  (56 * N ** 3) / 15 - (136 * N ** 4) / 35,
  (4279 * N ** 4) / 630,
];

export function puwg1992ToWgs84(east: number, north: number): Point {
  const xi = (north - FALSE_NORTH) / SCALE;
  const eta = (east - FALSE_EAST) / SCALE;
  let x = xi;
  let y = eta;
  for (let j = 0; j < 4; j += 1) {
    const k = 2 * (j + 1);
    x -= BETA[j] * Math.sin(k * xi) * Math.cosh(k * eta);
    y -= BETA[j] * Math.cos(k * xi) * Math.sinh(k * eta);
  }
  const chi = Math.asin(Math.sin(x) / Math.cosh(y));
  let lat = chi;
  for (let j = 0; j < 4; j += 1) lat += DELTA[j] * Math.sin(2 * (j + 1) * chi);
  return { lat: (lat * 180) / Math.PI, lon: CENTRAL_MERIDIAN + (Math.atan2(Math.sinh(y), Math.cos(x)) * 180) / Math.PI };
}
