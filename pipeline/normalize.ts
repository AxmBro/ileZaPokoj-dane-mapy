// Klucze nazw i numerów wspólne dla budowy i odczytu. `keyOf` musi dawać ten sam klucz co odczyt we wtyczce, inaczej
// adres nie trafia w zapisany wiersz; pary do sprawdzenia są w fixtures/street_keys.json.
const MARKS = /[\u0300-\u036f]/g;

/** Klucz miejscowości: małe litery, bez diakrytyków i interpunkcji. */
export const fold = (text: string) =>
  text
    .toLocaleLowerCase("pl")
    .normalize("NFD")
    .replace(MARKS, "")
    .replace(/ł/g, "l")
    .replace(/[„”"'«»()]/g, "")
    .replace(/[.\-–]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const TYPE_WORD = /^(?:ulica|ul|aleja|aleje|al|plac|pl|rondo|osiedle|os|skwer|bulwar|wybrzeze)\s+/;
const TITLE_WORDS: [RegExp, string][] = [
  [/\b(?:swietego|swietej|sw)\b/g, "sw"],
  [/\b(?:ksiedza|ks)\b/g, "ks"],
  [/\b(?:generala|gen)\b/g, "gen"],
  [/\b(?:doktora|dr)\b/g, "dr"],
];

/** Klucz ulicy: bez rodzaju ("ul.", "al.") i ze skróconymi tytułami. */
export const keyOf = (name: string) => {
  let key = fold(name).replace(TYPE_WORD, "");
  for (const [pattern, short] of TITLE_WORDS) key = key.replace(pattern, short);
  return key;
};

type HouseNumber = { n: number; sfx: string };

/** Numer PRG -> część liczbowa i sufiks: "12 A" = 12 + "a", "84/92" = 84 + "/92", "BN" = 0 + "bn". */
export function parseNumber(raw: string): HouseNumber {
  const text = raw.toLowerCase().replace(/\s+/g, "");
  const match = text.match(/^(\d{1,7})(.*)$/);
  return match ? { n: Number(match[1]), sfx: match[2] } : { n: 0, sfx: text };
}

/** Budynek pod dwoma numerami ("84/92", "17-19") albo numer z lokalem ("84/2"); inaczej null. */
export function compositeOf({ n, sfx }: HouseNumber) {
  const match = sfx.match(/^([a-z]?)[/-](\d{1,5})([a-z]?)$/);
  return match && { a: n, aSfx: match[1], b: Number(match[2]) };
}
