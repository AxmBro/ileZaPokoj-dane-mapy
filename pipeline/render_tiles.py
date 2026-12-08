# Kafle PNG 256 px stylem OpenStreetMap Carto z bazy PostGIS (osm2pgsql flex) dla prostokatow i zakresow zoomow.
# Uzycie: python3 render_tiles.py <mapnik.xml> <outdir> <zoomy>:<zach>,<pld>,<wsch>,<pln> [...]
#   np. 10-12:19.4,49.8,20.5,50.3 13-15:19.75,49.95,20.25,50.15
# Wynik: <outdir>/{z}/{x}/{y}.png i <outdir>/tiles.json (liczba kafli i bajtow per zoom, prostokaty).
# Pulapka: kafel rysowany osobno tnie i dubluje podpisy na krawedziach, wiec rysujemy metakafle 8x8 z buforem
# (tak rysuje renderd na tile.openstreetmap.org) i dopiero tniemy je na kafle.
import json, math, os, sys, time

import mapnik

TILE = 256
META = 8
BUFFER = 128
HALF = 20037508.342789244  # pol obwodu Ziemi w EPSG:3857, metry


def lon_to_x(lon, z):
    return int((lon + 180.0) / 360.0 * 2 ** z)


def lat_to_y(lat, z):
    r = math.radians(lat)
    return int((1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0 * 2 ** z)


def parse_job(arg):
    zooms, box = arg.split(":")
    z0, z1 = (int(v) for v in zooms.split("-"))
    w, s, e, n = (float(v) for v in box.split(","))
    return z0, z1, (w, s, e, n)


def render_zoom(m, z, box, outdir):
    w, s, e, n = box
    x0, x1 = lon_to_x(w, z), lon_to_x(e, z)
    y0, y1 = lat_to_y(n, z), lat_to_y(s, z)
    size = 2 * HALF / 2 ** z
    count, total = 0, 0
    for mx in range(x0 - x0 % META, x1 + 1, META):
        for my in range(y0 - y0 % META, y1 + 1, META):
            nx = ny = min(META, 2 ** z)
            m.resize(nx * TILE, ny * TILE)
            m.buffer_size = BUFFER
            left, top = -HALF + mx * size, HALF - my * size
            m.zoom_to_box(mapnik.Box2d(left, top - ny * size, left + nx * size, top))
            im = mapnik.Image(nx * TILE, ny * TILE)
            mapnik.render(m, im)
            for dx in range(nx):
                for dy in range(ny):
                    x, y = mx + dx, my + dy
                    if not (x0 <= x <= x1 and y0 <= y <= y1):
                        continue
                    data = im.view(dx * TILE, dy * TILE, TILE, TILE).tostring("png256")
                    path = os.path.join(outdir, str(z), str(x))
                    os.makedirs(path, exist_ok=True)
                    with open(os.path.join(path, f"{y}.png"), "wb") as f:
                        f.write(data)
                    count += 1
                    total += len(data)
    return {"zoom": z, "tiles": count, "bytes": total, "x": [x0, x1], "y": [y0, y1]}


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__ or "Uzycie: python3 render_tiles.py <mapnik.xml> <outdir> <zoomy>:<bbox> [...]")
    xml, outdir, jobs = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), [parse_job(a) for a in sys.argv[3:]]
    # Sciezki symboli i fontow w mapnik.xml sa wzgledne do katalogu stylu.
    os.chdir(os.path.dirname(xml))
    # Fonty stylu z pakietow systemu (workflow kafle.yml); Mapnik sam ich nie szuka. register_fonts sam schodzi w podkatalogi
    # (os.walk), a drugi argument to lista rozszerzen, nie flaga - True dawalo TypeError.
    mapnik.register_fonts("/usr/share/fonts")
    m = mapnik.Map(TILE, TILE)
    mapnik.load_map(m, xml)
    started, stats = time.time(), []
    for z0, z1, box in jobs:
        for z in range(z0, z1 + 1):
            row = render_zoom(m, z, box, outdir)
            row["bbox"] = list(box)
            stats.append(row)
            print(f"z{z}: {row['tiles']} kafli, {row['bytes'] / 1048576:.1f} MB", flush=True)
    summary = {
        "style": os.environ.get("CARTO_VERSION", ""),
        "mapnik": mapnik.mapnik_version(),
        "seconds": round(time.time() - started),
        "tiles": sum(r["tiles"] for r in stats),
        "bytes": sum(r["bytes"] for r in stats),
        "zooms": stats,
    }
    with open(os.path.join(outdir, "tiles.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=1)
    print(f"razem: {summary['tiles']} kafli, {summary['bytes'] / 1048576:.1f} MB, {summary['seconds']} s")
    if summary["tiles"] == 0:
        sys.exit("ALARM: zero kafli")


if __name__ == "__main__":
    main()
