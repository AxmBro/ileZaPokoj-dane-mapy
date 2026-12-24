# AGENTS - ileZaPokoj-dane-mapy

Zasady dla agentów AI i osób, które zmieniają to repo. Repo jest **publiczne**: wszystko, co trafi do gita, jest widoczne na zawsze, także po usunięciu.

## Co wolno opublikować

| Tak | Nie |
|---|---|
| kod automatu, bramki, testy falsyfikujące | prywatne dane testowe (adresy z ofert) - tylko sekret `PRIVATE_FIXTURES` |
| adresy budynków instytucji (biblioteki, urzędy, uczelnie) do bramki `known-addr`; bramka staje, gdy wpis jest też na liście prywatnej | ścieżki z dysku, nazwy kont, adresy serwera, e-maile, tokeny |
| liczby z pomiarów potrzebne kodowi (progi, mnożniki) z jednym zdaniem skąd | odnośniki do prywatnych repo i notatek (`src/...` wtyczki, notatki z researchu, nazwy prób) |

Plik z prywatnymi danymi idzie wyłącznie do `pipeline/fixtures/private/` (w `.gitignore`), a na runner przez sekret: `node pipeline/private-fixtures.ts` zapisuje go z `PRIVATE_FIXTURES` (JSON `{ "nazwa_pliku.json": [...] }`). Zmiana tych plików = nowa wartość sekretu (`gh secret set PRIVATE_FIXTURES`), nie commit.

## Sprawdzenie przed push

```bash
git ls-files | grep -iE "private/|offer_addr"          # musi być pusto
git grep -nIE "Users|AppData|NOTATKI|src/|@gmail|[.]ps1|vps-" -- ':!AGENTS.md'      # musi być pusto
git grep -nIP "[\x{2013}\x{2014}\x{2026}\x{201E}\x{201D}]" -- ':!pipeline/normalize.ts' ':!AGENTS.md'   # musi być pusto
```

`pipeline/normalize.ts` celowo ma półpauzę i cudzysłowy w regexach - czyta nimi nazwy z danych; `AGENTS.md` zawiera same wzorce.

## Forma

- Teksty dla ludzi po polsku, identyfikatory po angielsku. Wyjątek: krótki opis po angielsku na górze README, aktualny razem z polskim. Myślnik wyłącznie ASCII `-`, strzałka `->`.
- Komentarz w kodzie = kontrakt: wejście, wyjście, pułapka, skąd liczba. Bez historii zmian, dat poprawek i opowieści - to jest w git.
- README opisuje stan obecny dla osoby z zewnątrz: co powstaje, jak użyć, jak zbudować, licencje.
- Commity: `type(scope): konkret` po polsku, opis "dlaczego" przy nietrywialnej zmianie.

## Zmiana kodu

- Klucz ulicy (`keyOf` w `pipeline/normalize.ts`) musi dawać ten sam wynik co odczyt we wtyczce; zmiana = nowa para w `pipeline/fixtures/street_keys.json` i zielony `npm test`.
- Format plików (`addr-format.ts`, `manifest.ts`) to kontrakt z wtyczką: zmiana bez zmiany dekodera po stronie wtyczki zepsuje mapę u użytkowników.
- Zero pakietów w czasie działania i jeden język: sam Node. Najdłuższym krokiem jest pobieranie, więc szybszy język nie skróci przebiegu.
- Grafów dróg i tras nie przywracaj bez programu, który je czyta: były 3/4 wydania i 2/3 czasu pobierania, a wtyczka liczy odległość w linii prostej.
- Nowa bramka w `gates.ts` ma scenariusz w `falsify.ts` (wejście, które ją oblewa).
- Przed wydaniem: `npm run check`, `npm test` i ręczny przebieg `dane-mapy` z gałęzi (próba bez wydania, z `falsify.ts`).
