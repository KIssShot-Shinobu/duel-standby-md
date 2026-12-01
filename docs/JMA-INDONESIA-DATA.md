# Japan (JMA) earthquake data for the Indonesia region

Research date: 2026-11-27. Every claim below was checked against a live endpoint, not recalled.

## Short answer

Japan does **not** operate a real-time seismic network for Indonesia — JMA's monitoring
area is Japan and its immediate surroundings. But JMA does publish two things that
cover Indonesia:

| Source | What it is | Indonesia coverage | Latency |
| --- | --- | --- | --- |
| [海外で発生した顕著な地震の解析結果](https://www.data.jma.go.jp/eqev/data/world/index.html) | Curated archive of notable global earthquakes with CMT / W-phase / source-process analysis | **29 events, 2009-09-30 → 2026-08-15** (extracted below) | Days to weeks after the event |
| [JMAXML VXSE53](https://www.data.jma.go.jp/suishin/cgi-bin/catalogue/make_product_page.cgi?id=Jishin) | 地震情報（震源・震度に関する情報） | Capability confirmed: the catalogue lists *"震源要素等 of large earthquakes that occurred in foreign countries"* as report content | Minutes, but only when JMA judges the event significant for Japan |
| [JMA 地震情報](https://www.data.jma.go.jp/multi/quake/index.html?lang=jp) / [P2PQuake](https://api.p2pquake.net/v2/history?codes=551) | Domestic earthquake bulletins | **None** — verified: live P2PQuake feed epicentres sit at 40.4N 140.6E, Japanese territory | Seconds, Japan only |

So: Japan has **no routine Indonesia feed**. What it has is (1) a high-quality
retrospective analysis archive that does cover Indonesia, and (2) a real-time
channel that *can* carry foreign epicentres but is driven by Japanese tsunami
concern, not by Indonesian seismicity.

## What was extracted

[`docs/jma-indonesia-quakes.csv`](<docs/jma-indonesia-quakes.csv>) — 29 rows, UTF-8 with BOM (opens correctly in Excel).

| Field | Meaning |
| --- | --- |
| `date_jst`, `time_jst` | Origin time in **Japan Standard Time (UTC+9)**, as JMA publishes it |
| `latitude`, `longitude` | **Centroid** of the moment tensor, not the epicentre |
| `depth_km` | Centroid depth |
| `mw` | Moment magnitude from JMA's CMT analysis |
| `region_ja` | JMA's Japanese region name, verbatim |
| `jma_cmt_url` | Moment tensor diagram (HTML) |
| `jma_wphase_url` | W-phase analysis (PDF) |
| `jma_source_process_url` | Finite-fault source process (PDF) |
| `jma_download_url` | Source-process data bundle (ZIP) |

Coverage: **Mw 6.6 – 8.6**, 2009-09-30 (Padang, Mw 7.5) to 2026-08-15 (Flores, Mw 7.7).
All 29 have a CMT solution; 26 have W-phase; 17 have a source-process PDF.

Sanity checks against independently known events: Padang 2009 (7.5), Simeulue 2010
(7.7), Sumatra 2012 (8.6), Mentawai 2016 (7.8), Palu 2018 (7.5), Lombok 2018 (6.9) —
all present with plausible coordinates and depths.

### How the Indonesia filter was built

Two filters, because either one alone is wrong:

- **Region name** (primary): `インドネシア` plus Indonesian sea/region names —
  バンダ海 (Banda Sea), モルッカ海 (Molucca Sea), フローレス海 (Flores Sea),
  セレベス海 (Celebes Sea), plus islands.
- **Bounding box** (cross-check only): lat −11.1…6.1, lon 94.9…141.1.

Why name-based must win:

- 4 **Philippine** Mindanao events fall *inside* the box — a bbox-only filter would
  have wrongly reported them as Indonesia.
- 3 Indonesian events fall *outside* the box (Sumatra's western offshore, lon
  92.5–94.4) — a bbox-only filter would have dropped them.

Both error directions were measured, not assumed.

## Limits — read before using this as a feed

1. **Not a catalogue.** Only "notable" events are published — nothing below Mw 6.6
   appears, and there is no completeness guarantee. BMKG's `gempaterkini` (M5.0+)
   is strictly denser.
2. **Retrospective.** Analysis is published days to weeks later. It is useless for
   an alert, excellent for verification.
3. **No tsunami field.** Unlike BMKG's `Potensi`, this archive says nothing about
   tsunami potential.
4. **Centroid ≠ epicentre.** Coordinates are the moment-tensor centroid; for large
   megathrust events these differ from the rupture nucleation point by tens of km.
5. **JST + Japanese names.** Time is UTC+9, and region names are Japanese prose.
6. **HTML only.** There is no JSON API for this page — it must be scraped, and the
   table layout is the de-facto contract.

## Why not just use it in `.gempa`?

It would make the plugin worse as a primary source: no small quakes, no tsunami
flag, and alerts arriving days late. The current BMKG pipeline
([lib/gempa-source.js](<lib/gempa-source.js>)) is faster and denser.

Where JMA genuinely adds value:

- **Second opinion on big events.** For Mw ≥ 6.5, JMA publishes a moment tensor
  when BMKG publishes only a magnitude. A CMT link on a strong-quake alert
  (`.gempa`, not the DM) would be a real quality gain — it tells you the fault
  geometry, which magnitude alone does not.
- **Historical backfill.** 29 Indonesia-region events with fault mechanisms since
  2009 is a usable reference set for a `.gempa sejarah` command.
- **Magnitude cross-check.** When BMKG revises magnitudes seconds apart, JMA's Mw
  is a stable independent number.

## If integration is wanted

Suggested shape, consistent with the existing plugin:

```
lib/gempa-jma.js      parse the archive table (no API, 24 h cache)
plugins/...           .gempa jma        -> recent Indonesia-region analyses
                      alert enrichment  -> attach CMT link for Mw >= 7.0
```

Deliberately **not** wired into the alert sweep: a days-late source must never be
allowed to delay or duplicate a live BMKG alert.

## Sources

- [JMA 海外で発生した顕著な地震の解析結果](https://www.data.jma.go.jp/eqev/data/world/index.html) — the archive this dataset was parsed from.
- [気象庁情報カタログ 地震情報等](https://www.data.jma.go.jp/suishin/cgi-bin/catalogue/make_product_page.cgi?id=Jishin) — confirms VXSE53 carries foreign large-quake epicentre elements.
- [JMAXML publishing feed](https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml) — live feed for earthquake/volcano XML.
- [P2PQuake JSON API v2](https://api.p2pquake.net/v2/history?codes=551) — verified domestic-only.
