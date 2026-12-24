// Krok 1: pobranie POLSKA.zip z PRG do katalogu dl, z wznawianiem i metadanymi źródła.
// Usage: node fetch.ts <dl>
// Plik docelowy pojawia się tylko po pełnym pobraniu (rozmiar = Content-Length). PRG nie publikuje sumy kontrolnej,
// więc treść sprawdzają CRC archiwum i bramki.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { Transform } from "node:stream";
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

/** Zapytanie GET z przekierowaniami. Nie `fetch`, bo ten zrywa po 10 s bez połączenia i Node nie pozwala tego zmienić. */
function get(url: string, headers: http.OutgoingHttpHeaders, signal: AbortSignal, redirects = 5): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https:") ? https : http;
    client.get(url, { headers, signal }, (response) => {
      const { statusCode = 0, headers: { location } } = response;
      if (statusCode < 300 || statusCode >= 400 || !location) return resolve(response);
      response.resume();
      if (!redirects) return reject(new Error("za dużo przekierowań"));
      resolve(get(new URL(location, url).href, headers, signal, redirects - 1));
    }).on("error", reject);
  });
}

/** Jedna próba od miejsca przerwania. `If-Range`: gdy plik na serwerze się zmienił, przychodzi cały nowy. */
async function attempt(url: string, part: string, etagFile: string) {
  const have = fs.existsSync(part) && fs.existsSync(etagFile) ? fs.statSync(part).size : 0;
  const range = have ? { Range: `bytes=${have}-`, "If-Range": fs.readFileSync(etagFile, "utf8") } : undefined;
  const idle = idleGuard();
  try {
    const response = await get(url, { ...HEADERS, ...range }, idle.signal);
    // Zakres nie do spełnienia: zapisany kawałek jest już pełny albo za długi, więc następna próba zaczyna od zera.
    if (response.statusCode === 416) fs.rmSync(part, { force: true });
    if (response.statusCode !== 200 && response.statusCode !== 206) {
      response.destroy();
      throw new Error(`HTTP ${response.statusCode}`);
    }
    const resumed = response.statusCode === 206;
    const length = Number(response.headers["content-length"]);
    if (!length) {
      response.destroy();
      throw new Error("serwer nie podał rozmiaru pliku");
    }
    const size = length + (resumed ? have : 0);
    const meta = { size, lastModified: response.headers["last-modified"] ?? "", etag: response.headers.etag ?? "" };
    // Bez etagu nie da się bezpiecznie wznowić, więc następna próba zaczyna od zera.
    if (meta.etag) fs.writeFileSync(etagFile, meta.etag);
    else fs.rmSync(etagFile, { force: true });
    const watch = new Transform({
      transform(chunk, _encoding, done) {
        idle.alive();
        done(null, chunk);
      },
    });
    await pipeline(response, watch, fs.createWriteStream(part, { flags: resumed ? "a" : "w" }));
    if (fs.statSync(part).size !== size) throw new Error(`pobrano ${fs.statSync(part).size} z ${size} B`);
    return meta;
  } catch (error) {
    // Przerwane zapytanie zgłasza samo "aborted"; prawdziwy powód trzyma sygnał.
    throw idle.signal.aborted ? idle.signal.reason : error;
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
