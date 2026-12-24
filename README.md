# ileZaPokoj - dane mapy

> **In English:** address points for the whole of Poland, rebuilt every month from the national register (PRG, CC BY 4.0) by an automated pipeline: compact files per county, a place index and a small decoder. A release is published only when all quality gates pass. Ready-made files are in [Releases](../../releases), the code is MIT. The rest of this README is in Polish.

Raz w miesiącu automat buduje pliki z punktami adresowymi całej Polski (ok. 8,6 mln) z Państwowego Rejestru Granic (PRG). Gotowe pliki są w [wydaniach](../../releases), bez opłat i do dowolnego użycia na [warunkach licencji](#licencje).

Korzysta z nich [ileZaPokoj](https://www.ilezapokoj.pl), wtyczka do przeglądarki, która pokazuje oferty pokoi na mapie. Adres oferty znajduje w przeglądarce użytkownika, bez zapytań do zewnętrznych serwerów geokodowania.

## Wydanie

Każde wydanie to [GitHub Release](../../releases) `dane-RRRRMMDD-GGMMSS` z dwoma plikami: archiwum `.tar` i jego sumą SHA-256. W archiwum jest katalog `RRRRMMDD-GGMMSS/`:

| Plik | Zawartość |
|---|---|
| `addr-<TERYT powiatu>.bin.gz` | punkty adresowe powiatu: miejscowość, ulica, numer, współrzędne |
| `addr-index.json.gz` | miejscowość -> powiaty, bbox powiatów |
| `manifest.json` | źródło z datą, licencja, rozmiar i SHA-256 każdego pliku |
| `counts.json` | liczba punktów w powiatach i gminach, odniesienie bramek następnego wydania |
| `graph-index.json.gz` | pusta lista, zostaje dla programów sprawdzających dawny układ wydania |

Plik powiatu to kontener nazwanych strumieni z numerem `format` w nagłówku. Czytający bierze strumienie po nazwie i pomija nieznane, więc nowe dane nie psują starszego programu. Zmiana znaczenia istniejącego strumienia wymaga nowej magii pliku.

Wydania do `dane-20261208-151206` włącznie zawierają też grafy dróg z OpenStreetMap (ODbL 1.0). Metoda ich budowy jest w kodzie pod tagiem danego wydania.

## Użycie

Pobranie i sprawdzenie najnowszego wydania:

```bash
gh release download --repo AxmBro/ileZaPokoj-dane-mapy --pattern 'dane-*'
sha256sum -c dane-*.tar.sha256
tar -xf dane-*.tar
```

Odczyt adresu w Node 24.12 lub nowszym, z katalogu głównego tego repo (`1261` to TERYT Krakowa):

```js
import fs from "node:fs";
import zlib from "node:zlib";
import { createAddrIndex, decodeAddr, lookup } from "./pipeline/addr-format.ts";

const file = zlib.gunzipSync(fs.readFileSync("20261208-151206/addr-1261.bin.gz"));
const index = createAddrIndex(decodeAddr(file));
const { status, chosen } = lookup(index, { place: "Kraków", street: "Rajska", number: "1" });
console.log(status, chosen.lat, chosen.lon); // exact 50.06488 19.92963
```

Serwowanie bez przestoju (tak robi serwer wtyczki):

1. Rozpakuj nowy katalog obok poprzedniego, np. `static/data/20261208-031700/`.
2. Na końcu podmień wskaźnik `static/data/manifest.json` na `{"dir": "20261208-031700"}`.
3. Wskaźnik serwuj z `Cache-Control: no-cache`, katalogi z datą z `Cache-Control: public, max-age=31536000, immutable`, wszystko z `Access-Control-Allow-Origin: *`.
4. Trzymaj dwie ostatnie wersje. Cofnięcie = wskaźnik na poprzedni katalog.

Pliki `.gz` serwuj bez `Content-Encoding` - klient rozpakowuje je sam.

## Jak powstaje

1. Workflow [`dane-mapy.yml`](.github/workflows/dane-mapy.yml) rusza 8. dnia miesiąca i ponawia codziennie do 11., dopóki nie ma wydania z tego miesiąca, albo ręcznie. Gdy serwer PRG nie odpowiada, kończy z ostrzeżeniem i próbuje następnego dnia; błąd zgłasza dopiero, gdy ostatnie wydanie ma ponad 45 dni.
2. Pobiera `POLSKA.zip` z PRG (ok. 0,6 GB) i poprzednie wydanie, do porównania.
3. Czyta punkty prosto z archiwum, przelicza współrzędne z PUWG 1992 na WGS84 i zapisuje po jednym pliku na powiat.
4. Sprawdza gotowe pliki bramkami jakości. Czerwona bramka nie publikuje nic, a użytkownicy zostają na poprzednich danych.
5. Z gałęzi `main` powstaje wydanie. Przebieg z innej gałęzi to próba bez wydania, z dodatkowymi testami, które celowo psują dane.

| Bramka | Co łapie |
|---|---|
| `zip-integrity`, `prg-schema`, `prg-count` | uszkodzone archiwum, zmienione kolumny, zgubione rekordy |
| `input-fresh`, `prg-quality` | stare dane, puste pola, zepsute kodowanie |
| `powiat-complete`, `powiat-delta` | brak powiatu albo gminy, nagły ubytek lub przyrost |
| `prev-match` | adresy z poprzedniego wydania, które zniknęły, zmieniły położenie albo leżą daleko od powiatu |
| `known-addr`, `offer-addr` | błąd wspólny obu wydaniom: stałe adresy o znanym położeniu |
| `roundtrip`, `traps` | różnicę między danymi a gotowym plikiem, znane pułapki numeracji |
| `addr-files`, `manifest-integrity` | podmieniony, uszkodzony albo za duży plik |

Gdy staną bramki porównawcze, najpierw sprawdź, czy adresy z raportu są w źródle pod innym kodem:

- **Są** (gmina przeszła do innego powiatu): uruchom workflow ręcznie i w polu `allow` wpisz nazwy bramek, które mają tylko ostrzec. Nadanie wsi praw miejskich niczego nie zatrzymuje, bo bramka pomija ostatnią cyfrę kodu gminy.
- **Nie ma ich** (źródło zgubiło gminy): nie używaj `allow`, zostaw poprzednie wydanie i spróbuj później. Tak było z paczką PRG z 2026-12-23: przed zmianą podziału kraju 1 stycznia brakowało w niej 12 gmin, czyli 32 tys. adresów.

Cofnięcie złego wydania: `gh release edit <poprzednie wydanie> --latest`. Kto pobiera `releases/latest`, wróci do poprzednich danych.

## Struktura

Całość to TypeScript, który Node uruchamia bez kompilacji i bez pakietów z npm. TypeScript z `devDependencies` służy tylko do sprawdzania typów.

| Plik w `pipeline/` | Co robi |
|---|---|
| `run-pipeline.ts` | uruchamia kroki po kolei; padnięty krok zatrzymuje publikację |
| `fetch.ts` | pobiera PRG, z wznawianiem |
| `prg-read.ts`, `prg-format.ts`, `tsv.ts` | czyta punkty z archiwum strumieniowo, bez rozpakowania na dysk |
| `addr-build.ts`, `addr-format.ts`, `normalize.ts` | buduje pliki powiatów; format, wyszukiwanie i klucze nazw |
| `manifest.ts` | składa katalog wydania i manifest z sumami |
| `gates.ts` | bramki jakości na gotowych plikach |
| `falsify.ts` | psuje dane i sprawdza, że publikacja staje na właściwej bramce |
| `release.sh` | pobiera poprzednie wydanie, pakuje i publikuje nowe |
| `private-fixtures.ts` | zapisuje prywatne dane testowe z sekretu runnera |
| `fixtures/` | dane testowe: znane adresy, pary kluczy ulic |

## Budowa lokalna

Wymaga Node 24.12 lub nowszego i programu `unzip` z obsługą Deflate64 (sprawdza to `unzip -v`; na Windows jest w Git Bash), ok. 1,4 GB RAM i 1,3 GB dysku. Po pobraniu danych całość trwa ok. 2 minut.

```bash
node pipeline/run-pipeline.ts --prev=<rozpakowany katalog poprzedniego wydania>
npm ci && npm run check && npm test
```

Wynik trafia do `out/current`. Pobranie poprzedniego wydania, budowę z bramkami i spakowanie nowego robi `bash pipeline/release.sh all --dry-run` (wymaga `gh`). Bez `--dry-run` publikuje wydanie: to droga awaryjna, gdy GitHub nie ma połączenia z serwerem PRG. Bez `--prev` bramki porównawcze są lokalnie pomijane. Tak samo `offer-addr`, która czyta prywatne dane testowe z `pipeline/fixtures/private/`: nie ma ich w repo, na runnerze dostarcza je sekret `PRIVATE_FIXTURES`. W forku bez sekretu i bez poprzedniego wydania wpisz te bramki w polu `allow`.

## Kafle mapy strony

Osobny workflow [`kafle.yml`](.github/workflows/kafle.yml), uruchamiany ręcznie albo pushem na gałąź `kafle/**` (próba bez wydania): kafle PNG `{z}/{x}/{y}.png` Krakowa i okolic stylem [OpenStreetMap Carto](https://github.com/gravitystorm/openstreetmap-carto) (ten sam wygląd co mapa na openstreetmap.org) dla mapy na stronie, serwowane jako pliki statyczne, bez zapytań do zewnętrznych serwerów kafli. Zoom 10-12 obejmuje szerszy prostokąt, 13-15 samo miasto. Rysuje [`pipeline/render_tiles.py`](pipeline/render_tiles.py) metakaflami 8x8, tak jak serwer kafli OSM, żeby podpisy nie urywały się na krawędziach.

Wydanie `kafle-RRRRMMDD-GGMMSS` (tylko z `main`) zawiera archiwum kafli, jego sumę SHA-256 i `tiles.json` (liczba kafli i rozmiar per zoom). Wydanie kafli nie dostaje znacznika `Latest`, bo serwer pobiera dane mapy z `releases/latest`.

## Licencje

- Kod: MIT ([`LICENSE`](LICENSE)).
- Adresy: Państwowy Rejestr Granic, Główny Urząd Geodezji i Kartografii, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Opracowano na podstawie materiałów państwowego zasobu geodezyjnego i kartograficznego. Przetworzenie: wybór pól, normalizacja nazw, podział na powiaty, kompresja. Datę pliku źródłowego i datę pobrania podaje `manifest.json` (`sources`).
- Adresy testowe w `pipeline/fixtures/known_addresses.json`: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- Kafle mapy: dane © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/); styl OpenStreetMap Carto, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Przy wyświetlaniu wymagany widoczny podpis "© OpenStreetMap" z odnośnikiem do https://www.openstreetmap.org/copyright.
