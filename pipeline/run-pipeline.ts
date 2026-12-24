// Całość jednym poleceniem: pobranie, odczyt PRG, adresy, manifest, bramki, publikacja do katalogu.
// Usage: node pipeline/run-pipeline.ts [--prev=<katalog poprzedniego wydania>] [--publish=<dir>] [--work=<dir>] [--zip=<POLSKA.zip>]
//   [--from=<krok>]   pomija wcześniejsze kroki, ich wyniki są już w --work
//   [--allow=a,b]     padnięte bramki z listy tylko ostrzegają (prawdziwa zmiana podziału kraju)
// `<publish>/current` powstaje dopiero po zielonych bramkach; padnięty krok zostawia poprzednią publikację.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { GATE_NAMES, PRG_LICENCE, readJson, writeJson, type GateName } from "./common.ts";
import { PRG_FILE } from "./fetch.ts";
import type { PrgStats } from "./prg-read.ts";

const STEPS = ["fetch", "prg-read", "addr-build", "manifest", "gates"] as const;
type Step = (typeof STEPS)[number];
export type RunStatus = { startedAt: string; steps: { name: Step; seconds: number; exit: number | null }[]; published: boolean; failedGates: string[] };
/** Liczniki wydania, odniesienie bramek następnego. */
export type Counts = { licences: { "perPowiat, perGmina": string }; perPowiat: Record<string, number>; perGmina: Record<string, number> };

const here = import.meta.dirname;
const root = path.join(here, "..");
const { values: options } = parseArgs({
  options: { prev: { type: "string" }, publish: { type: "string" }, work: { type: "string" }, zip: { type: "string" }, from: { type: "string" }, allow: { type: "string" } },
});
const first = STEPS.indexOf((options.from ?? "fetch") as Step);
if (first < 0) throw new Error(`nieznany krok ${options.from}, są: ${STEPS.join(", ")}`);
const allow = (options.allow ?? "").split(",").map((name) => name.trim()).filter(Boolean);
const unknown = allow.filter((name) => !GATE_NAMES.includes(name as GateName));
if (unknown.length) throw new Error(`nieznane bramki: ${unknown.join(", ")}; są: ${GATE_NAMES.join(", ")}`);
const today = new Date().toISOString().slice(0, 10);
const dl = path.join(root, "dl");
const work = path.resolve(options.work ?? path.join(root, "build", `run-${today}`));
const publish = path.resolve(options.publish ?? path.join(root, "out"));
const [prgDir, addrDir, stage, logs] = ["prg", "addr", "stage", "logs"].map((name) => path.join(work, name));
const sources = path.join(dl, "sources.json");
fs.mkdirSync(logs, { recursive: true });

const STEP_ARGS: Record<Step, string[]> = {
  fetch: [dl],
  "prg-read": [path.resolve(options.zip ?? path.join(dl, PRG_FILE)), prgDir],
  "addr-build": [prgDir, addrDir, today],
  manifest: [addrDir, stage, sources, today],
  gates: [work, options.prev ? path.resolve(options.prev) : "", allow.join(",")],
};
const status: RunStatus = { startedAt: new Date().toISOString(), steps: [], published: false, failedGates: [] };
const save = () => writeJson(path.join(work, "run_status.json"), status);

for (const name of STEPS.slice(first)) {
  const started = Date.now();
  const logFile = path.join(logs, `${name}.log`);
  const log = fs.openSync(logFile, "w");
  const { status: exit } = spawnSync(process.execPath, [path.join(here, `${name}.ts`), ...STEP_ARGS[name]], { stdio: ["ignore", log, log], windowsHide: true });
  fs.closeSync(log);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  status.steps.push({ name, seconds, exit });
  console.log(`${exit === 0 ? "ok  " : "FAIL"} ${name} ${seconds} s`);
  if (exit !== 0) {
    const text = fs.readFileSync(logFile, "utf8");
    status.failedGates = [...text.matchAll(/^GATE:(\S+)/gm)].map((match) => match[1]);
    if (!status.failedGates.length) status.failedGates = [`crash:${name}`];
    save();
    console.log(text.split("\n").slice(-40).join("\n"));
    console.log(`ZATRZYMANO: ${name}, ${status.failedGates.join(", ")}. Poprzednia publikacja bez zmian.`);
    process.exit(4);
  }
}

const { perPowiat, perGmina } = readJson<PrgStats>(path.join(prgDir, "prg_stats.json"));
const counts: Counts = { licences: { "perPowiat, perGmina": PRG_LICENCE }, perPowiat, perGmina };
const next = path.join(publish, "next");
const current = path.join(publish, "current");
fs.rmSync(next, { recursive: true, force: true });
fs.cpSync(stage, next, { recursive: true });
fs.writeFileSync(path.join(next, "counts.json"), JSON.stringify(counts));
fs.rmSync(current, { recursive: true, force: true });
fs.renameSync(next, current);
status.published = true;
save();
console.log(`GOTOWE: ${current}`);
