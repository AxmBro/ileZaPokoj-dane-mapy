#!/usr/bin/env bash
# Pobiera poprzednie wydanie i publikuje nowe na GitHubie; te same kroki w workflow i na komputerze.
# Usage: bash pipeline/release.sh all [--dry-run]       awaryjna budowa na komputerze, gdy GitHub nie widzi serwera PRG
#        bash pipeline/release.sh previous              wypisuje katalog wydania Latest, czyli tego, które ma serwer (pusto = brak)
#        bash pipeline/release.sh publish [--dry-run]   pakuje out/current i tworzy wydanie
# --dry-run zostawia gotowe archiwum i notatkę w release/, na GitHubie nic nie powstaje.
set -euo pipefail
# Bez tego błąd wewnątrz $(previous) nie zatrzymuje budowy: Bash wyłącza set -e w podstawieniu.
shopt -s inherit_errexit
cd "$(dirname "$0")/.."

readonly REPO="${GITHUB_REPOSITORY:-AxmBro/ileZaPokoj-dane-mapy}"

previous() {
  local tag
  tag=$(gh release list --repo "$REPO" --limit 50 --json tagName,isLatest -q '[.[] | select(.isLatest) | .tagName][0] // ""')
  [[ -n "$tag" ]] || return 0
  rm -rf prev
  mkdir prev
  gh release download "$tag" --repo "$REPO" --dir prev --pattern "$tag.tar" --pattern "$tag.tar.sha256" >&2
  (cd prev && sha256sum -c "$tag.tar.sha256" && tar -xf "$tag.tar") >&2
  echo "prev/${tag#dane-}"
}

publish() {
  local dir prg
  dir=$(date -u +%Y%m%d-%H%M%S)
  rm -rf release
  mkdir release
  cp -r out/current "release/$dir"
  (cd release && tar -cf "dane-$dir.tar" "$dir" && sha256sum "dane-$dir.tar" >"dane-$dir.tar.sha256")
  prg=$(node -p "new Date(require('./out/current/manifest.json').sources.prg.lastModified).toISOString().slice(0, 10)")
  cat >release/notes.md <<NOTES
- **Adresy** (\`addr-*\`): Państwowy Rejestr Granic, Główny Urząd Geodezji i Kartografii, plik z $prg, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Opracowano na podstawie materiałów państwowego zasobu geodezyjnego i kartograficznego, dane przetworzone.
- Zawartość plików, użycie i metoda budowy: [README](https://github.com/$REPO#readme).
NOTES
  if [[ "${1:-}" == --dry-run ]]; then
    echo "Próba: release/dane-$dir.tar gotowe, wydania nie ma."
    return
  fi
  gh release create "dane-$dir" "release/dane-$dir.tar" "release/dane-$dir.tar.sha256" \
    --repo "$REPO" --title "Dane mapy $dir" --notes-file release/notes.md
}

all() {
  local head prev
  # Tag wydania wskazuje main na GitHubie, więc dane muszą pochodzić z tego samego kodu.
  if [[ "${1:-}" != --dry-run ]]; then
    head=$(gh api "repos/$REPO/commits/main" -q .sha)
    if [[ "$(git rev-parse HEAD)" != "$head" || -n "$(git status --porcelain)" ]]; then
      echo "Wydanie tylko z czystego kodu równego main na GitHubie." >&2
      exit 1
    fi
  fi
  prev=$(previous)
  # CI: brak danych testowych albo poprzedniego wydania ma zatrzymać, a nie pominąć bramkę.
  CI=1 node pipeline/run-pipeline.ts --prev="$prev"
  publish "${1:-}"
}

case "${1:-}" in
  all | previous | publish) "$@" ;;
  *) sed -n '3,6s/^# //p' "$0" >&2; exit 2 ;;
esac
