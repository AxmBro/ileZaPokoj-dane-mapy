// Krok 4: katalog wydania i manifest z sumami każdego pliku.
// Usage: node manifest.ts <addrDir> <stageDir> <sources.json> <snapshot>
import fs from "node:fs";
import path from "node:path";
import { gzip, PRG_LICENCE, readJson, sha256, writeJson } from "./common.ts";
import type { SourceMeta } from "./fetch.ts";

export type Manifest = {
  format: 1; snapshot: string; sources: { prg?: SourceMeta }; licences: { prg: string };
  totals: { files: number; bytes: number }; files: { name: string; size: number; sha256: string }[];
};

// Program pobierający wydania na serwer odrzuca archiwum bez tego pliku z czasów grafów dróg.
// Usunąć dopiero, gdy przestanie go wymagać.
const LEGACY_GRAPH_INDEX = { format: 1, areas: [] };

const [addrDir, stage, sourcesFile, snapshot] = process.argv.slice(2);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
for (const name of fs.readdirSync(addrDir)) if (name.endsWith(".gz")) fs.copyFileSync(path.join(addrDir, name), path.join(stage, name));
fs.writeFileSync(path.join(stage, "graph-index.json.gz"), gzip(Buffer.from(JSON.stringify(LEGACY_GRAPH_INDEX))));

const files = fs.readdirSync(stage).sort().map((name) => {
  const bytes = fs.readFileSync(path.join(stage, name));
  return { name, size: bytes.length, sha256: sha256(bytes) };
});
const manifest: Manifest = {
  format: 1,
  snapshot,
  sources: fs.existsSync(sourcesFile) ? readJson(sourcesFile) : {},
  licences: { prg: PRG_LICENCE },
  totals: { files: files.length + 1, bytes: files.reduce((sum, f) => sum + f.size, 0) },
  files,
};
writeJson(path.join(stage, "manifest.json"), manifest);
console.log(`pliki ${manifest.totals.files}, bajty ${manifest.totals.bytes}`);
