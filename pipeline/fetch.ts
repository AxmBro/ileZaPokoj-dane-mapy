// Krok 1: pobranie POLSKA.zip z PRG do katalogu dl, z wznawianiem i metadanymi źródła.
// Usage: node fetch.ts <dl>
// Plik docelowy pojawia się tylko po pełnym pobraniu (rozmiar = Content-Length). PRG nie publikuje sumy kontrolnej,
// więc treść sprawdzają CRC archiwum i bramki.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { writeJson } from "./common.ts";

export const PRG_FILE = "POLSKA.zip";
const PRG_URL = "https://opendata.geoportal.gov.pl/prg/adresy/PunktyAdresowe/POLSKA.zip";
const HEADERS = { "User-Agent": "ileZaPokoj-data-pipeline/1.0 (monthly data build)" };
const ATTEMPTS = 20;
const IDLE_TIMEOUT_MS = 120_000;

export type SourceMeta = { url: string; size: number; lastModified: string; etag: string; sha256: string; fetchedAt: string };

/** Połączenie, które milczy dłużej niż IDLE_TIMEOUT_MS, kończy próbę; wolne, ale żywe, pobiera się dalej. */
function idleGuard() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`brak danych przez ${IDLE_TIMEOUT_MS / 1000} s`)), IDLE_TIMEOUT_MS);
  return { signal: controller.signal, alive: () => void timer.refresh(), stop: () => clearTimeout(timer) };
}

/** Jedna próba od miejsca przerwania. `If-Range`: gdy plik na serwerze się zmienił, przychodzi cały nowy. */
async function attempt(url: string, part: string, etagFile: string) {
  const have = fs.existsSync(part) && fs.existsSync(etagFile) ? fs.statSync(part).size : 0;
  const range = have ? { Range: `bytes=${have}-`, "If-Range": fs.readFileSync(etagFile, "utf8") } : undefined;
  const idle = idleGuard();
  try {
    const response = await fetch(url, { headers: { ...HEADERS, ...range }, signal: idle.signal });
    // Zakres nie do spełnienia: zapisany kawałek jest już pełny albo za długi, więc następna próba zaczyna od zera.
    if (response.status === 416) fs.rmSync(part, { force: true });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const resumed = response.status === 206;
    const length = Number(response.headers.get("content-length"));
    if (!length) throw new Error("serwer nie podał rozmiaru pliku");
    const size = length + (resumed ? have : 0);
    const meta = { size, lastModified: response.headers.get("last-modified") ?? "", etag: response.headers.get("etag") ?? "" };
    // Bez etagu nie da się bezpiecznie wznowić, więc następna próba zaczyna od zera.
    if (meta.etag) fs.writeFileSync(etagFile, meta.etag);
    else fs.rmSync(etagFile, { force: true });
    const watch = new Transform({
      transform(chunk, _encoding, done) {
        idle.alive();
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), watch, fs.createWriteStream(part, { flags: resumed ? "a" : "w" }));
    if (fs.statSync(part).size !== size) throw new Error(`pobrano ${fs.statSync(part).size} z ${size} B`);
    return meta;
  } finally {
    idle.stop();
  }
}

export async function download(url: string, target: string, retryMs = 5000): Promise<SourceMeta> {
  const part = `${target}.part`;
  const etagFile = `${part}.etag`;
  for (let n = 1; ; n += 1) {
    try {
      const meta = await attempt(url, part, etagFile);
      const hash = crypto.createHash("sha256");
      await pipeline(fs.createReadStream(part), hash);
      fs.renameSync(part, target);
      fs.rmSync(etagFile, { force: true });
      return { url, ...meta, sha256: hash.digest("hex"), fetchedAt: new Date().toISOString() };
    } catch (error) {
      console.log(`próba ${n}: ${error instanceof Error ? error.message : error}`);
      if (n === ATTEMPTS) throw error;
      await wait(Math.min(12, n) * retryMs);
    }
  }
}

if (import.meta.main) {
  const dir = process.argv[2];
  fs.mkdirSync(dir, { recursive: true });
  const prg = await download(PRG_URL, path.join(dir, PRG_FILE));
  writeJson(path.join(dir, "sources.json"), { prg });
  console.log(JSON.stringify(prg));
}
