// Wspólne narzędzia automatu: strumienie binarne, kontener pliku danych, statystyki.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// Nota jedzie w każdym pliku danych i w manifeście: CC BY 4.0 wymaga adresu licencji i informacji o przetworzeniu,
// a GUGiK formułki o materiałach zasobu.
export const PRG_LICENCE = "Państwowy Rejestr Granic, Główny Urząd Geodezji i Kartografii, CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Opracowano na podstawie materiałów państwowego zasobu geodezyjnego i kartograficznego. Dane przetworzone: wybór pól, normalizacja nazw, podział na powiaty, kompresja.";

export type Point = { lat: number; lon: number };

const EARTH_M = 6371008.8;
const RAD = Math.PI / 180;
/** Odległość po sferze w metrach. */
export function haversineM(a: Point, b: Point) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Powtarzalny generator liczb 0-1 (mulberry32): ta sama próba w każdym przebiegu. */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Zapis liczb o zmiennej długości: `varint` bez znaku, `zigzag` ze znakiem. */
export class ByteWriter {
  #bytes = Buffer.allocUnsafe(1 << 14);
  #length = 0;

  varint(value: number) {
    if (this.#length + 10 > this.#bytes.length) {
      const larger = Buffer.allocUnsafe(this.#bytes.length * 2);
      this.#bytes.copy(larger, 0, 0, this.#length);
      this.#bytes = larger;
    }
    let rest = value;
    while (rest >= 128) {
      this.#bytes[this.#length++] = (rest % 128) | 128;
      rest = Math.floor(rest / 128);
    }
    this.#bytes[this.#length++] = rest;
  }

  zigzag(value: number) {
    this.varint(value >= 0 ? value * 2 : -value * 2 - 1);
  }

  done() {
    return this.#bytes.subarray(0, this.#length);
  }
}

/** Odczyt strumienia z `ByteWriter`; za końcem strumienia rzuca. */
export function makeReader(bytes: Uint8Array) {
  let position = 0;
  const varint = () => {
    let result = 0;
    let factor = 1;
    for (;;) {
      if (position >= bytes.length) throw new Error("koniec strumienia");
      const byte = bytes[position++];
      result += (byte & 127) * factor;
      if (byte < 128) return result;
      factor *= 128;
    }
  };
  const zigzag = () => {
    const value = varint();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  };
  return { varint, zigzag };
}

/** Kontener: 4 B magii, u32 LE długość nagłówka JSON, nagłówek, strumienie sklejone w kolejności `header.streams`. */
export function packFile(magic: string, header: object, streams: Record<string, Uint8Array>) {
  const lengths = Object.fromEntries(Object.entries(streams).map(([name, bytes]) => [name, bytes.length]));
  const json = Buffer.from(JSON.stringify({ ...header, streams: lengths }), "utf8");
  const prefix = Buffer.alloc(8);
  prefix.write(magic, 0, "latin1");
  prefix.writeUInt32LE(json.length, 4);
  return Buffer.concat([prefix, json, ...Object.values(streams)]);
}

export function unpackFile<Header extends object, Stream extends string>(file: Buffer, magic: string) {
  if (file.toString("latin1", 0, 4) !== magic) throw new Error(`zła magia pliku, oczekiwano ${magic}`);
  const headerEnd = 8 + file.readUInt32LE(4);
  const header: Header & { streams: Record<Stream, number> } = JSON.parse(file.toString("utf8", 8, headerEnd));
  const streams = {} as Record<Stream, Buffer>;
  let position = headerEnd;
  for (const name of Object.keys(header.streams) as Stream[]) {
    streams[name] = file.subarray(position, position + header.streams[name]);
    position += header.streams[name];
  }
  if (position !== file.length) throw new Error(`długość pliku ${file.length} != ${position}`);
  return { header, streams };
}

export const gzip = (bytes: Uint8Array) => zlib.gzipSync(bytes, { level: 9 });
export const sha256 = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));
export function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 1));
}

/** Bramki na gotowych plikach, w kolejności sprawdzania; tylko te można osłabić przez `--allow`. */
export const GATE_NAMES = [
  "input-fresh", "prg-quality", "powiat-complete", "powiat-delta", "prev-match", "known-addr", "offer-addr", "roundtrip", "traps", "addr-files", "manifest-integrity",
] as const;
export type GateName = (typeof GATE_NAMES)[number];

/** Zatrzymuje krok jak padnięta bramka: `run-pipeline.ts` czyta linię `GATE:<nazwa>` i kod 3. */
export function failGate(gate: string, message: string): never {
  console.log(`GATE:${gate} ${message}`);
  process.exit(3);
}

export function logPeakMemory() {
  console.log(`szczyt pamięci ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
}
