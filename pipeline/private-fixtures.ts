// Zapisuje prywatne dane testowe bramek z sekretu `PRIVATE_FIXTURES` (JSON: { nazwa_pliku: zawartość }) do fixtures/private/.
// Usage: PRIVATE_FIXTURES=... node private-fixtures.ts
// Bez sekretu nic nie zapisuje; bramka `offer-addr` na runnerze wtedy pada i zostaje poprzednie wydanie.
import fs from "node:fs";
import path from "node:path";

const secret = process.env.PRIVATE_FIXTURES;
if (secret) {
  const dir = path.join(import.meta.dirname, "fixtures", "private");
  fs.mkdirSync(dir, { recursive: true });
  let files: Record<string, unknown[]>;
  try {
    files = JSON.parse(secret);
  } catch {
    // Komunikat JSON.parse cytuje treść, a log przebiegu jest publiczny.
    throw new Error("sekret PRIVATE_FIXTURES nie jest poprawnym JSON-em");
  }
  for (const [name, content] of Object.entries(files)) {
    if (!/^[a-z_]+\.json$/.test(name)) throw new Error("niedozwolona nazwa pliku w sekrecie");
    fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
    console.log(`fixtures/private/${name}: ${content.length} wpisów`);
  }
} else {
  console.log("brak sekretu PRIVATE_FIXTURES - bramka z prywatnymi adresami nie przejdzie na runnerze");
}
