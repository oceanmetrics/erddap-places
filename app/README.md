# app — erddap-places in the browser

Svelte 5 + Vite + TypeScript. The whole pipeline runs client-side: a place polygon and an ERDDAP
dataset in, daily statistics out, with no server of ours in the request path.

```
places_index.parquet ─► Place picker (14,734 places, 22 collections)       (src/lib/PlacePicker.svelte)
layers.json ─► titles, PMTiles, credits, citations                         (src/lib/gazetteer.ts)
<collection>/places.parquet ─► ONE polygon, read when the run needs it     (placeGeometry())
        │
place GeoJSON ─┐
               ├─ gridMask()  → cells + area weights   (src/lib/gridMask.ts)
ERDDAP axes  ──┘
                 griddapUrl() → one .parquet per lobe  (src/lib/erddap.ts)
                 DuckDB-WASM  → slab ⋈ mask, per day   (src/lib/engine.ts + ../sql/stats_daily.sql)

  a listed target skips the two lines above for the statistics: the whole precomputed series is read
  (src/lib/precomputed.ts) and only ONE time step is fetched live, for the map (griddapSliceUrl() →
  ../sql/last_step.sql); planRun() chooses, and the full path above stays for everything else
```

`src/App.svelte` picks a place from the whole published gazetteer (the place index and the layers
manifest; the 18 `places` rows also come with their geometry in `places.parquet`, read with hyparquet,
WKB decoded by `src/lib/wkb.ts`), reads the polygon of any other place when the run needs it, splits it
into lobes (one griddap request each, grouped by side of the antimeridian so PMNM works), and
computes daily `CRW_SST` from PacIOOS `dhw_5km`.

## The page (MBON re-layout, 2026-10-08)

One page, built with the MBON UI kit [`@marinebon/ui`](https://github.com/marinebon/ui) (v0.4.0,
installed from the git tag), laid out like calcofi.io/explore: the map is the page and everything
else floats over it. `src/Shell.svelte` holds the frame and swaps the **lens** in place;
`src/App.svelte` is the Statistics lens, `src/lib/thenNow/ThenNow.svelte` the Then vs Now lens (a lazy
chunk). Before/after screenshots: `../docs/ui-assessment.md` and `../docs/ui-assessment/after/`.

- **Header** (kit `Header`): MBON wordmark, *erddap-places*, "place statistics from ERDDAP, in your
  browser", the lens word (*Statistics* · *Then vs Now*), Help ▾ (below), Feedback, the theme toggle. The dark
  theme switches the basemap to Esri World Dark Gray in place (`setBasemap()` flips two raster layers;
  no `setStyle`, so the place and cell layers stay).
- **Title sentence** (kit `Sentence` + `Chip`), dataset → place → method → time. Statistics:
  "**Sea surface temperature** (NOAA Coral Reef Watch, 5 km, daily) in **Florida Keys NMS**,
  **area-weighted mean** of 462 cells, **7 Sep – 6 Oct 2026**"; Then vs Now: "**Sea surface
  temperature** in **Florida Keys NMS** on **5 Aug**: **Then** 1985–2005 climatology vs **Now**
  2026". Each bold part is a chip whose popover holds the same picker as the Controls tab. The second
  line is the colour scale of the map layer and the counts ("map: 6 Oct 2026 · 462 cells · 278 on the
  boundary"); with the anomaly on it carries the headline ("76 % of the sanctuary more than +1 °C
  warmer", shown once the sanctuary mask is in). The words come from `src/lib/sentence.ts`.
- **Controls** pane (kit `Controls`), top left: ① **Place** (the whole gazetteer, see "Place picker"
  below; or click the map) ② **Dataset & variable** (datasets grouped by cadence, then the variable in words)
  ③ **Method** (the lens: *Window statistics* | *Then vs Now*; for statistics the charted statistic,
  the area-weight note and the window; for Then vs Now, Then, Now, the anomaly, the day, and under
  *More options* the palette and smoothing) ④ **Share** (Download CSV, Parquet, PNG of the view, Copy
  link, Copy citation, *Cite this data*, and *Reproduce: requests, mask, SQL and timing*, closed).
- **No Run button**: a change runs after 250 ms; the run tokens still abort and supersede, so a
  chip change never stacks requests. A dataset change waits for its time extent before running.
- **Time strip** (kit `TimeStrip`), bottom, with two tabs in its header (app 0.2.0, kit 0.3.0):
  **Plot** and **Table**. Plot: Statistics draws the daily series (the chosen statistic
  solid, the other mean dashed, the p10–p90 band; key in the strip bar) over a context of the window
  again on each side (or, for a target with a precomputed file, the **whole precomputed series**, about a
  year), with the **window as the brush**: drag a new one and it runs (capped at 90 days). A live run
  fetches only the window; a precomputed one fetches only the latest map slice. Then vs Now draws the day-of-year chart (Then years blue, Now
  red, the previous year orange, the Then mean dashed), ◀ ▶ ▶| step and play the day, a brush picks a
  day, and *anomaly series* switches to the Now year's anomaly.
  **Table** (Statistics only): the per-day, per-class or monthly table, scrolling inside the strip
  (the date column stays put on a phone). The brush belongs to the Plot tab. The header's **⬇ menu**
  downloads *CSV*, *Parquet* (the rows inside the window, precomputed or live) or *PNG of
  plot* (the chart rebuilt at 900 × 340 px, serialised as SVG, drawn through an `<img>` onto a canvas
  at 2×, and composed by `viewPng()` under the title sentence and over the data stamp, no new
  dependency; `…_plot.png` so it never collides with the map's *PNG of the view*). The **Expand**
  button fills the stage (Esc restores; `height` is unchanged, so the map padding and `--map-bottom`
  do not move). The table used to be a right-edge pane (`ep-table`); `show=table` still works and
  opens the strip on its Table tab.
- **Right-edge pill** (Then vs Now only): *Exceedance · 76 % > +1 °C* (the pixel and km² breakdown).
  Folded by default.
- **Panes** remember their position per viewport class (the kit, `localStorage`); which are open is
  in the URL (below). On a phone (< 640 px) they are bottom sheets and start as bars, so the map
  shows; that folding is never written to the URL.
- **Footer** (kit `Footer`), one line: built by Ocean Metrics · the data release ("NOAA Coral Reef
  Watch — Daily Global 5km SST + DHW · ERDDAP 2.29 · data through 6 Oct 2026") · "updating… <step>"
  or the timings ("30 rows · 159 kB · 2.3 s (mask 0.19 s)") · source.
- **Help, the tour and feedback**: see the section below.
- **Errors** are a dismissable `Notice` over the map; the old status box, "N days requested" line
  and meta line are gone (their content is in the footer and under Share → Reproduce).

**app 0.2.0** (2026-10-08): the table is the Time strip's second tab (was a right-edge pane), the strip
gets a ⬇ download menu (CSV, Parquet, PNG of plot) and Expand, and the kit moves to 0.3.0 (smaller
Sentence and Chip, the selected tab in accent, `TimeStrip` tabs / `expandable`); the app's own
sentence font-size overrides are gone, the kit default is the size.

**app 0.2.1** (2026-10-08): a picked place with a precomputed file shows its whole series in the Time
strip at once (about a year of daily values, or the full monthly record), with the window as a brush
inside it; the table, the downloads and the sentence use the rows inside the window, and the map fetches
only the latest time step live ("Precomputed stats first" below). 0.2.0 had cut the precomputed rows to
the 30-day window, so the strip looked the same as the live run.

**app 0.3.0** (2026-10-08): the Place picker lists the whole gazetteer index (14,734 places in 22
collections; the 10,585 polygons are selectable) instead of the 20-row `places.parquet`. A place outside
the 20 reads its polygon when the run needs it (one range-read of its collection's Parquet, with the bytes
in the status line), the map draws its outline from that collection's PMTiles, and the credit line, the
Data sources row and *Cite this data* carry the collection's own credit, citation and licence. The 20
precomputed places keep their fast path. `gridMask()` also got faster for polygons with tens of thousands
of vertices (below).

**app 0.3.13** (2026-12-03): nothing reads the AWS S3 bucket. It is frozen, then deleted; every object is on R2 behind
`https://storage.oceanmetrics.io`, which answers range requests with 206 and CORS on the first hop. `src/lib/storage.ts`
is the one file that names the storage host (`GAZETTEER_BASE`, imported by the app and the precompute); the gazetteer,
the precomputed statistics, the Then vs Now files and the help texts read it, and there is no fallback host. A URL read
out of published data or an old permalink (`data=`) that still names the bucket is moved to the storage host
(`toStorageUrl()`), never requested. The precompute lists the published Items with the Worker's JSON folder listing
(`precompute/src/published.ts`) and publishes through `oceanmetrics/platform` `scripts/om-publish.sh`, as do
`catalog/publish_places.sh`, `catalog/integrate_erin_layers.sh` (both a dry run unless `--really`) and `stats.yml`.
`src/lib/noS3.test.ts` (and the precompute's) fails when executed code names the S3 host, the bucket or its CLI.

**app 0.3.12** (2026-10-22): the places client is the npm package, not a copy. `src/lib/places/` (the vendored
places client 0.2.0 and its four local patches, 667 lines) is gone; the app depends on `@oceanmetrics/places` ^0.5.2,
which absorbed the patches: `loadIndex()` exported, the index downloaded with one GET, `search()`'s `geomType` filter
(before `limit`), and an index without `group_id` still loading. The picker's lean index read stays as it was: the
11 columns are now the app's own `INDEX_COLUMNS` in `gazetteer.ts`, passed as the client's `indexColumns`, so
`license`, `attribution`, `version` and `updated` stay null on every row. Search, grouping, the polygon-only picker hits
and the manifest give the same answers as the copy did (checked against the live index and manifest). Two upstream
changes reach the app: `Layer.access` (`listLayers()` drops `unlisted` rows; every live row is `public`, and a manifest
without the field counts as public), and since client 0.4.0 `getPlace()` reads no parquet for a `kind: "raster"` layer,
so a raster collection without a `raster.feature_url` (`mr_goas`, `mr_high_seas`) now fails with "no place … in the
… collection" after an index lookup instead of after the bucket's 403. `precompute/` takes `@oceanmetrics/catalog`
^0.2.0 from npm instead of the `file:` link to `platform/`, so its `erddap-grid` profile tests run on the runner too.
Entry JS 595.5 -> 597.2 KB (the package carries client code the copy did not: `identify`, derived layers,
`mergeGeometries`); no budget raised. A fix of the client wiring only: the app stays frozen.

**app 0.3.11** (2026-10-22): frozen, with a "moving to" banner. A one-line `Notice` (kind `info`, dismissible for the
session, sessionStorage key `om-freeze-dismissed`) opens the page: "ERDDAP Places is frozen. Its statistics move to Ocean
Metrics Indicators in build week 2 (2026-11-06 to 11-12), when this address redirects.", with the link "Open this view
in Indicators ↗". The link is `redirectFor(hash).url` (`src/lib/redirect.ts`, the map written in `../docs/redirects.md`, one
test per rule): Statistics goes to the Indicators Place view with `ind=erddap:<dataset>:<variable>:<stat>` (`mean_wt` ->
`mean`, `mean` -> `mean_unw`), Then vs Now to the same view for `dhw_5km`, not exact until build week 2. **Nothing is
activated**: no 404 page, no JavaScript redirect, no DNS. The hash on screen is mirrored into `chrome.hash` by each lens, so
the link follows the view without a new listener. The banner takes its height from the stage (the shell is a flex
column), and on a phone it is a tight band so the page does not start to scroll. About carries the freeze line; bug fixes
only from here. Entry JS 594.5 -> 595.5 KB, entry CSS 18.2 KB; no budget raised. The redirect is activated only after the
parity checklist [`docs/parity.md`](docs/parity.md) passes: every user-visible behaviour of this app, row by row, with where it
lives in Ocean Metrics and the build week it is due.

**app 0.3.10** (2026-10-21): a link opens the dataset it names, or says why not. The indicators viewer's "Compute it
now" link named ERDDAP's dataset id (`dataset=noaa_aoml_seascapes_8day`), not the STAC collection id the app writes
(`erddap/noaa_aoml_seascapes_8day`), and the app replaced any dataset it did not recognise with CRW SST without a word
(Channel Islands × Seascapes and Albania × IMERG both opened SST). `resolveDataset()` (`catalog.ts`) now takes the
collection id, the id without `erddap/`, or ERDDAP's dataset id, each ignoring case (the IMERG collection id is
`erddap/imerg_monthly_global_precip`, its dataset id `IMERG_monthly_global_precip`), never a pending dataset; a dataset or
variable the link names and the app cannot show raises a dismissible notice saying what it shows instead
(`linkMismatch()`).

**app 0.3.9** (2026-10-20): a busy ERDDAP is waited for, not given up on. PacIOOS answered `dhw_5km` axis requests
in 13–19 s and 45 days of one pixel in 27–31 s, so the 15 s axis timeout failed every live run of a place that is not
precomputed (Jobos Bay NERR × bleaching alert: "pae-paha.pacioos.hawaii.edu did not answer (no response within 15 s, 2
tries)"). Axes and the map slice now wait 45 s per attempt, the info request 30 s, and the status line names the host
while it waits.

**app 0.3.8** (2026-10-20): the precomputed places are the 18 NOAA sanctuaries only. The picker heading is
"National Marine Sanctuaries (precomputed)" (it was "Sanctuaries & places"), the `places` rows sort A–Z, and the
map credits NOAA ONMS alone. `places` 2.0.0 dropped the Pitcairn EEZ (`MRGID:8439`, Marine Regions geometry its
publisher asked us not to republish) and `PSGID:939` (a Navigator gid mislabelled "Tortugas Ecological Reserve";
the reserve is `PSGID:AIFL11` in `protectedseas_mpa`), so both now run live like any other gazetteer place.

**app 0.3.7** (2026-10-16): a search lists each place once. The same place in several layers (Florida
Keys NMS is in `places`, `noaa_sanctuaries`, `mpa_inventory` and twice in `noaa_hapc`) shares a `group_id` in
the index, and the picker asks the client for `search(q, { group: true, prefer: ['places'] })` (places client
0.2.0): the precomputed `places` copy is the hit, and its row says "also in N other layers" (the names on hover).
"florida keys" gives 10 hits instead of 14. The list with no query is unchanged (one section per collection).

**app 0.3.6** (2026-10-12): the precomputed files now hold each dataset's full record (CRW from
1985; the precompute is incremental per chunk, so only the first run fetches it), and a window inside
a precomputed series is no longer capped to 90 days (`capStart()`): a brush can span decades, since no
slab is fetched for it. The live path keeps the cap. A precomputed file may take 20 s to load (was 6 s).

**app 0.3.5** (2026-10-09): a slow or failing ERDDAP no longer holds up a precomputed place. PacIOOS
answered an info request in 20 s and then dropped the map's slice, so the strip waited on ERDDAP while
its S3 file was ready, and the map failed with the browser's bare "Failed to fetch". Now (1) a precomputed
target shows its strip without waiting for ERDDAP's time extent (runs may start 2.5 s after a dataset
pick; the extent is waited for only by the live path and by the map), (2) every ERDDAP request has a
per-attempt timeout and one retry (`fetchRetry()`), and a final failure names the host and what happened
("pae-paha.pacioos.hawaii.edu did not answer (no response within 15 s, 2 tries)"), with a *retry map*
button beside "map: unavailable", and (3) the precompute publishes each lobe's grid axes in the
provenance JSON, so a precomputed place's map makes one ERDDAP request (the slice) instead of three.

**app 0.3.4** (2026-10-09): kit 0.4.0. The Controls run the full height of the stage, with the Time strip
beside them (`Controls fill`). The Place list (the app's `PlacePicker`, `fill`), the dataset Picker and
the Then vs Now sanctuary Picker take the pane's height instead of 10–11 rem, so the Place tab no longer
leaves dead space under a four-row list. obis-hex uses the same kit layout. The feedback dialog has no
honeypot input: Chrome autofill still filled the renamed `xq_note_check` trap (0.3.2) along with the email,
and the script dropped a person's feedback as spam. A bot posts to the script directly, so the trap caught
nobody; the payload sends `website: ""`.

**app 0.3.3** (2026-10-09, issue #6): the Controls pane ends 12 px above the Time strip, like its gap
below the sentence bar. Kit 0.3.1 measures the strip's top (an overlay `TimeStrip` reports what it covers
to the Panes of its container), which replaces the app's `max-height` override that guessed it from
`--map-bottom` and let the pane touch the strip. The map credits only what is on screen: the places
source carries no credit of its own, and the attribution control names the gazetteers (NOAA ONMS,
MarineRegions.org, ProtectedSeas) of the places drawn in the view (`placesAttribution()`, refreshed when
the map settles). The Esri basemap credit is one short line ("© Esri — GEBCO, NOAA, …"), with the full
list in its hover title and in Help → Data sources.

**app 0.3.2** (2026-10-09): the real cause of Ben's "Sent" with nothing behind it. Chrome autofill
filled the hidden honeypot input, named `website`, together with the email, and the script dropped the
submission as a bot with an `ok:true, skipped` receipt the dialog read as sent. The input is now named
`xq_note_check` (a name no autofill classifies; `data-lpignore`/`data-1p-ignore` for password managers),
the payload key stays `website`, and a `skipped` receipt is a failure with the reason "dropped it as spam
(a hidden field was filled, usually by browser autofill)" and the issue fallback.

**app 0.3.1** (2026-10-09): the feedback dialog says "Sent" only on the Apps Script's JSON receipt;
any other 200 (Google's HTML error or sign-in page) is a failure with the *open a GitHub issue* fallback.
The map in the picture is copied after a synchronous `redraw()` instead of in a render event, which a
throttled tab never fired (the capture then hung and the dialog could not open again), and the capture is
capped at 15 s, after which the dialog opens without the picture.

### URL grammar

| key | lens | what |
|---|---|---|
| `place`, `dataset`, `variable`, `from`, `to` | Statistics | the run, as before. `place` is the gazetteer `place_id`, which may hold a space (`BOEM:OCS-A+0506`; `+` and `%20` both read as a space) or several colons (`ONMS:florida-keys-national-marine-sanctuary:northern-section`) |
| `coll` | Statistics | the gazetteer collection (`boem_wind_leases`), written **only** when the `place_id` exists in more than one collection (three BOEM ids do); absent = the first collection in manifest order |
| `stat` | Statistics | the charted statistic (`mean_wt` default, omitted; `mean`, `min`, `max`, `p10`, `p90`, `sd`) |
| `lens` | both | `then-now`; absent = Statistics |
| `place`, `variable`, `md`, `then`, `now`, `swipe`, `anom`, `pal`, `data`, `dataset` | Then vs Now | as before |
| `show`, `hide` | both | comma lists of panes that differ from the default: `controls`, `time`, and `table` (Statistics: the Time strip's Table tab is active) / `exceedance` (Then vs Now). The active tab has no key of its own |

Two **query** switches sit before the hash and are never part of a view (a copied link drops them):
`?tour=off` suppresses the welcome card and the tour (screenshots use it), `?tour=on` replays the tour,
and `?modal=about|sources|keys` opens a Help modal (`?modal=sources` is the data sources page).
`?theme=light|dark` is the kit's.

**Compatibility**: `mode=then-now` (every Then vs Now link before 2026-10-08) still opens Then vs
Now; `src/Shell.svelte` rewrites it to `lens=then-now` in place with `history.replaceState`
(`migrateHash()` in `src/lib/view.ts`), and `mode=stats` / `lens=stats` are dropped. Every other key
is kept, so an old link opens the same view. Switching lens carries the place over (a sanctuary into
Then vs Now; CRW SST for that place back into Statistics) and pushes a history entry, so Back returns.

### Place picker (app 0.3.0)

`src/lib/PlacePicker.svelte` (logic in `src/lib/placePicker.ts`, tested) is the kit Picker's look
(search box, *A–Z | by group*, groups, keyboard) written for 14,734 rows; the kit's `Picker` filters the
items it is given and has no hook for a query, so it cannot sit on that many rows or run a ranked search.

- **Selectable**: polygons only (`geom_type` MultiPolygon or Polygon: 10,585 of 14,734). A mask needs an
  area, so lines and points (CalCOFI lines and stations, maritime limits, state lateral boundaries, most of
  GEBCO) are not listed, and the Place tab says "Polygon places only; lines and points are not maskable".
  A link to a line or point place shows that error instead of masking.
- **No query**: a curated list of collections in this order: `places` ("National Marine Sanctuaries
  (precomputed)", each row marked "✓ precomputed"), `noaa_marine_monuments`, `noaa_nerrs`,
  `mpa_inventory`, `noaa_hapc`, `fws_critical_habitat_proposed`, `boem_wind_leases`,
  `boem_pacific_og_leases`, `boem_ocs_planning`, `boem_program_11_draft`, `noaa_aoa_socal`,
  `usace_danger_zones`, `noaa_vessel_routing_measures`, `noaa_state_submerged_lands`. Each group shows its
  first 50 rows by name and then "… N more, type to search". `noaa_submarine_cables` (2,816),
  `boem_wind_planning_rescinded` (3,325), and the collections that are not curated (`noaa_sanctuaries`,
  `gebco_undersea`) sit behind one "show N more collections" row. About 520 DOM rows, never 14,000.
- **A query**: the client's ranked `search(q, { geomType, group: true, prefer: ['places'] })` over every
  polygon place (name or `place_id`, every word must match; exact name, prefix, word prefix, substring, then
  area), one hit per place (copies sharing a `group_id` fold into the `places` copy, else the layers.json
  `search_rank` order; `alsoIn()` names the others), grouped by collection. At most about 200 rows, and no collection takes more than its share (200 / the collections
  with hits, 10 to 50 rows), so a word that matches 900 cable areas still shows the wind leases;
  each group says how many more matches it has.
- **Selection** is (collection, `place_id`): `place_id` is NOT unique across collections. `placeId` and
  `coll` are the state; `resolvePlace()` picks the first collection in manifest order when `coll` is absent
  or does not hold the id. Results (`shownRun`) carry `coll` only for an ambiguous id, so file names get the
  collection only then (`resultFileName()`), and the permalink matches.

### Data from the gazetteer (app 0.3.0)

Everything is read from the **storage host** (`https://storage.oceanmetrics.io/gazetteer/`, a Worker over R2 that answers range requests
with 206 and CORS on the first hop). The AWS S3 bucket is retired: nothing requests it, and a URL read out of published
data or an old permalink that still names it is moved to the storage host (`toStorageUrl()`, `src/lib/storage.ts`). `configureGazetteer()` points
the places client (`@oceanmetrics/places` from npm, since app 0.3.12; before that a vendored copy in `src/lib/places/`) there, sets
its `indexColumns` to the app's `INDEX_COLUMNS`, and wraps its `fetch` (`meteredFetch()`).

- the layers manifest (`index/layers.json`, canonical, falling back to `layers.json`; 37 kB, 22 layers: slug == collection == PMTiles source-layer; top-level `base_direct` is the redirect-free S3 host): title, credit, citation,
  licence, paint. Its `pmtiles` URLs name the storage host; `loadLayers()` rewrites each to
  `<bucket>/<slug>/places.pmtiles` (the path-style bucket URL the rest of the app uses; same bucket as `base_direct`).
  Reference raster rows (`kind: 'raster'`, places client 0.3.0: the Marine Regions `mr_*` collections) are dropped there: no PMTiles, no parquet.
  `loadReferenceLayers()` returns the ones with a `raster.feature_url` (credit, citation, and the geometry source below).
- `index/places_index.parquet` (1.1 MB, one GET): `loadIndex()` reads 11 of its columns (`group_id` only when the file has it) and leaves
  `license`, `attribution`, `version` and `updated` null; a credit comes from the manifest by collection. Read
  through hyparquet's range reads it took ~140 sequential requests (10 s); the client downloads
  the file whole (0.8 s; the vendored copy's patch, upstream since `@oceanmetrics/places` 0.5.2). The index loads alongside the datasets and the 18 places, and a failure leaves the 18
  places working.
- `<collection>/places.parquet` (WKB, split at ±180): `placeGeometry()` reads ONE place with the client's
  `getPlace(id, { slug, unwrap: false })` (the slug pins the collection exactly), a row-group filtered range read,
  cached in a plain `Map` by (collection, `place_id`). **What it costs is the collection's row-group layout.**
  First measured 2026-10-08 on the 1.0.0 files: `boem_wind_leases` 2.7 MB, `noaa_hapc` 22 MB, `mpa_inventory` ~26–30 MB of
  its 69 MB (overlapping Morton row groups). The 15 wave-1 collections were then republished as 1.0.1 with tiny row groups:
  `MPAINV:CA136` is 1.1 MB (a footer read once, ~1 MB, plus its row groups), `noaa_sanctuaries` is 47 one-row groups
  (a sanctuary ~141 kB in all). `places/places.parquet` is still ONE 4.5 MB row group, so the 18 precomputed ids keep the
  whole-file fast path (`loadPlaces()`). The run's status says "loading X polygon from <collection> (1.0 MB of 70.8 MB so far)…"
  (bytes counted as the response streams, the file size from the HEAD hyparquet makes); the polygon's request is listed under
  Share → Reproduce and its bytes are in the footer's kB.
- **Reference collections (Marine Regions, `mr_*`: EEZs and the rest): geometry from the publisher, one feature per selection** (2026-10-20).
  VLIZ asked us not to republish the geometry, so the bucket holds metadata only and `mr_eez/places.parquet` answers **403**
  (the run used to fail with "fetch with range failed 403"). `placeGeometry()` sees the collection's layers.json row
  (`kind: "raster"`, `raster.feature_url`), builds the request with `featureUrl()` (`{source_id}` = the index row's `source_id`, else
  `place_id` without `MRGID:`), and reads the answer (a GeoJSON FeatureCollection, `application/json`, CORS `*`; Albania 338 kB in 0.3 s,
  Fiji's EEZ 365 kB) through `fetchRetry()`: 30 s per attempt, one retry, errors that name `geo.vliz.be`. Name and area come from the index
  row (else `geoname`, `area_km2`), the bbox from the geometry, and the Place carries `sourceUrl` so Share → Reproduce lists the WFS request.
  The status line says "loading X polygon from Marine Regions (one feature, 338 kB)…". Nothing is stored or republished; one request per
  selection, then the in-memory cache. Marine Regions already cuts its geometries at ±180 (Fiji arrives as parts at -180..-176 and 172..180),
  so `placeLobes()` and `placeBbox()` work unchanged; `referenceGeometry.test.ts` pins that and has a live test (skipped offline) on MRGID:5670.
  The credit is the collection's `attribution_html` (CC BY 4.0, VLIZ) in *Cite this data* and Help → Data sources; the map draws no outline for such a place
  (the publisher's tiles are not a source of ours), only its cells.
- **Dateline**: the index unwraps places cut at ±180 (bbox and `centroid_lon` may exceed 180: NMS:PMNM is 177.8..199.0,
  centroid 188), so `indexBounds()` fits that bbox directly. The 10–15 rows that still read -180..180 (upstream's list) get
  null until their geometry is loaded, and then `placeMapBounds()` walks it. The polygon itself stays split at ±180 for the lobes.
- The 18 `places` ids (the `NMS:*` sanctuaries; since places 2.0.0 not the Pitcairn EEZ or `PSGID:939`) come from `loadPlaces()` (4.5 MB, already in memory) and are the only ones with
  precomputed statistics and Then vs Now rasters (`hasPrecomputed()` is asked only for the `places` collection).
- **Map**: the `places` source (all 18 faint, click to select) is always there. A selected place of another
  collection adds ONE extra `VectorTileSource` (that collection's PMTiles from the bucket, source-layer = slug)
  with its selected fill and outline, replacing the `places` source's selected layers; it is swapped when the
  collection changes (`{#key}` in `MapView.svelte`). Its other features get a near-transparent fill so a click
  on one selects it (a click on a feature of the extra source wins over the `places` layer under it). The
  map's credit gets the collection's `attribution_html` (`collectionAttribution()`, nothing for `places` or for
  a string `PLACES_ATTRIBUTION` already says). The cells are inserted below the outline of whichever source is on.
- **Credits**: *Cite this data* adds the collection's manifest `citation` and licence between the dataset's and
  the gazetteer's; Help → Data sources gets a row for the collection (title, citation, licence link). Both read the
  run on screen (`LensApi.placeLayer()`).
- **Mask cost of a big polygon**: weighting each boundary cell clips the polygon to the cell, O(vertices) each,
  so a single 79,000-vertex ring (the monuments collection's Papahanaumokuakea) took 54 s and froze the tab.
  `reduceRing()` in `gridMask.ts` first collapses the runs of vertices that stay beyond one side of the rectangle
  (once per grid row, then per cell): 0.8 s, the same weights to 1e-13 (`gridMask.test.ts`).

### Help, the tour and feedback (U4, 2026-10-08)

After calcofi.io/explore's "Help, the tour and feedback" and obis-hex's U4, so the two MBON apps
behave alike. The logic is plain TypeScript under `src/lib/help/` and `src/lib/feedback/`, tested in
`src/lib/help/help.test.ts`; the components only wire it. Each lens registers a `LensApi`
(`src/lib/help/lensApi.ts`) with the Shell, so the tour and the keys can open its tabs and panes.

- **Welcome card** ("Start here", `src/lib/help/Welcome.svelte`, words in `start.ts`): on a first
  visit (localStorage `erddap-places-welcome`), and from Help ▾ → *Start here*. Two doors:
  *Sea surface temperature in a sanctuary this month* (FKNMS × `dhw_5km` CRW_SST, the dataset's last 30
  days) and *Then vs Now: this day against the 1985–2005 climatology* (FKNMS, today less a week, so
  the archive has it). Three worked questions: the Seascapes classes of Monterey Bay; CMEMS
  chlorophyll in Channel Islands over the whole record (Oct 2021 – Feb 2025, 41 months: a monthly grid
  may now run its whole record, where a daily grid stays capped at 90 days); the Florida Keys anomaly
  on 5 Aug 2023 with the exceedance open. Each is a real link; a click opens it in place.
- **Tour** (`Tour.svelte`, stops in `tour.ts`; Help ▾ → *Take the tour*, the `?` key, `?tour=on`, or
  the card's button): a ring and a card, no library; Back / Next / Done, ← → PageUp PageDown Home End
  Esc, focus returns where it was, the ring only animates without `prefers-reduced-motion`, and the
  tabs and panes go back as they were when it ends. Stops: the sentence → ① Place → ② Dataset &
  variable → ③ Method (and the lens switch) → the legend line → the Time strip (brush, Expand) → the
  Table tab and ⬇ menu (Then vs Now: the exceedance pill) → ④ Share → Help.
- **Help ▾**: *Take the tour*, *Guide* (marinebon.org/tools/erddap-places/), *Start here*, *About*
  (what the app is, how it computes, the gazetteer and the ERDDAP servers it reads, who built it, the
  licence and version, and the view's citation), *Data sources and attribution* (one row per ERDDAP
  collection in the catalog, built from the STAC: provider, server, citation, licence, DOI when the
  collection links one; then the gazetteer, NOAA ONMS, MarineRegions, ProtectedSeas, the Then vs Now
  rasters, the Esri basemaps and the software), *Keyboard*, *Register a product*, *Source code*.
  The modals are native `<dialog>`s (`Modal.svelte`).
- **Keys** (`keys.ts`): `?` tour, `t` theme, `1`–`4` the Controls tabs, `l` the other lens, `←` `→`
  the day in Then vs Now, `Esc` closes (the open menu first, then an expanded Time strip). Never while typing, with a modifier, or on something that
  owns its arrows (tabs, sliders, pane titles, the map, the Time strip).
- **Feedback** (the header button; `src/lib/feedback/`, a lazy chunk): a note, an optional email
  ("optional, so we can reply; not published"), a picture of the view (html-to-image 1.11.13, pinned
  exactly as MarineSensitivity/atlas and obis-hex, with the MapLibre canvases composited in, the
  swipe's clip kept) with a rectangle, arrow and text mark-up in one of three colours (pink by
  default, yellow, blue: `colors.ts`, the one place a canvas colour is written), and a checkbox
  "include a link to this view" (on by default, since every view is a permalink; unticked, the `url`
  key is absent from the payload).
  - **Send** is the one button, always shown. It is enabled once there is a note (and the email, if
    given, looks like one) and an endpoint is configured (`VITE_FEEDBACK_URL`, or the localStorage key
    `erddap-places.feedback_url`, `endpoint.ts`). `postFeedback.ts` POSTs `payload.ts`'s body as
    `text/plain` to the shared Ocean Metrics Apps Script (`scripts/feedback/Code.gs`, runbook
    `docs/feedback.md`), which writes a Google Sheet row, mails the recipients (the screenshot inline,
    a copy to the submitter) and opens a GitHub issue labelled with the kind, the screenshot committed
    as `feedback/<id>.png`. The email goes to the Sheet and the mail only, never into the issue. States:
    Sending, Sent, or failed. **Only the script's JSON receipt (`{ok:true,…}`) is "Sent"** (app 0.3.1):
    Apps Script answers HTTP 200 with an HTML page when the deployment is not public, needs
    authorisation, or hits Google's transient "unable to open the file" error, and the first live
    deployment said "Sent" on such pages while nothing reached the Sheet, the mail or GitHub.
  - **Fallback**, the inline link *open a GitHub issue* in the one-line notice under Send. The notice
    reads "Sending is not set up yet; open a GitHub issue instead" when there is no endpoint (Send is
    then disabled), and "<reason>; open a GitHub issue instead" after a failed send. The link opens a
    prefilled issue in a new tab (title and body carry the note, the view URL if ticked, the sentence,
    the lens, the data line, the app version, the viewport and the theme; the picture goes to the
    clipboard with a "paste it" hint; the URL stays under 7,500 characters by cutting the note, never
    the details), for people with a GitHub login. There is no Copy report or Download PNG. The email
    is never in the issue.
  *Register a product* is the same dialog with "what did you build?". Tests: `feedback/feedback.test.ts`, `feedback/feedbackDialog.svelte.test.ts` (Send disabled
  without an endpoint, the link, no copy or download button).
- **Cite this data** (④ Share, and About): the dataset's citation (producer, title, ERDDAP page,
  access date, licence, DOI), the gazetteer's, and the app's with the view's link, with a copy
  button (`cite.ts`). Then vs Now cites the CoralTemp rasters instead of an ERDDAP dataset.

### Size budget

`npm run size-budget` (after `npm run build`; also run by the Pages workflow) gzips the entry JS,
the entry CSS and the lazy Then vs Now chunk, and sums the self-hosted fonts:

| part | before (2026-10-08, `26e61cd`) | after (kit 0.1.0) | budget |
|---|---|---|---|
| entry JS, gzip | 548.9 KB | 570.7 KB | 620 KB |
| entry CSS, gzip | 10.6 KB | 16.5 KB | 20 KB |
| Then vs Now chunk JS + CSS, gzip | 28.9 KB | 34.8 KB | 40 KB |
| fonts (woff2, raw; a page fetches only the faces it uses) | 0 | 514 KB | 560 KB |

Help, the tour and feedback (U4) added 8.2 KB to the entry JS (570.7 → 578.9 KB: the welcome card,
the tour, the modals, the sources and the citations), 1.0 KB to the entry CSS (17.5 KB) and 0.2 KB to
the Then vs Now chunk (35.0 KB); no budget was raised. App 0.2.0 (the Time strip's tabs, ⬇ menu and PNG of plot, kit 0.3.0): entry JS 581.5 KB, entry CSS 17.8 KB, the
Then vs Now chunk 35.0 KB; no budget raised. App 0.2.1 (whole precomputed series, one-slice map): entry JS 582.5 KB, CSS and
chunks unchanged; no budget raised. The feedback dialog and html-to-image are their
own lazy chunks (`FeedbackDialog-*`, `capture-*`: 9.3 KB gzip), fetched on the first Feedback click,
with a line of their own (budget 15 KB); the script fails if html-to-image (its `fontEmbedCSS` option
name) shows up in the entry.

There was no budget before the re-layout; these are the first, set with ~8 % headroom over the
measured sizes. App 0.3.0 (the place index, the manifest, the picker, the extra map source and the client): entry JS 591.1 KB
(+8.6 KB), entry CSS 18.1 KB, the other chunks unchanged; no budget raised, and the client stays in the entry (it shares
hyparquet with `loadPlaces()`). The DuckDB engine (wasm + worker, ~15 MB gzip, fetched on first query) is listed by
the script, not budgeted. The data bytes per view are unchanged (FKNMS 30 days: one 159 kB griddap
Parquet; Then vs Now first view: 6 range requests, 56 kB).

## The pipeline

- **Pickers**: place (the whole gazetteer, grouped by collection), ERDDAP dataset, variable, date window
  (clamped to the dataset's live time extent).
- **Map** (`src/lib/MapView.svelte`, the whole stage): the 18 gazetteer
  sanctuaries as vector tiles from `places.pmtiles` (plus the selected place's own collection, "Data from the gazetteer"), outlined, with the selected one filled and a click
  anywhere in a place selecting it; after a run, the **last time step** of the slab as one square per
  masked grid cell, hover showing the value and the area weight. Fits the place bbox on selection,
  padded so the Controls pane and the Time strip do not cover it (`fitPadding()`).
- **Tabledap**: a dataset whose collection says `erddap:protocol: "tabledap"` takes a different
  path — bbox + window constraints instead of axis vectors, `pointMask()` instead of `gridMask()`,
  and a **monthly** roll-up with `n_casts`; the chart becomes a monthly mean with a min–max band and
  the map draws the sample stations as circles.
- **Export** (④ Share, and the Time strip's ⬇ menu): the result table as **CSV** or **Parquet** (DuckDB's own `COPY … TO` writer, read back
  with `copyFileToBuffer`), named after the place, dataset, variable and window, e.g.
  `erddap-places_NMS-HIHWNMS_erddap-dhw_5km_CRW_SST_2026-05-28_2026-06-26.parquet`; a **PNG of the
  view** (`src/lib/png.ts`: the map canvas read in its `render` event, the sentence above, the dataset
  and the link stamped below); and a **PNG of the plot** (the Time strip's ⬇ menu, `svgCanvas()` in the
  same file).
- **Reproduce** (Share tab, closed): the exact griddap URL(s) used, the mask summary (cells, lobes,
  total area weight, partial boundary cells) and the rendered SQL of both queries, with *Copy all*.
- **Precomputed stats first** (`src/lib/precomputed.ts`): the daily precompute publishes
  `stats/<dataset_id>/<variable>/<place_id>.parquet` (the dataset's full record, 1985 on for CRW;
  `dataset_id` is `Dataset.datasetId`, e.g. `dhw_5km`). A window the file covers is not capped to
  `MAX_DAYS` (`capStart()`): the cap is the live path's, one slab, so a brush can span decades. When a run starts for a griddap
  target that `stats/collection.json` lists (its `rel: "item"` links, fetched once from the bucket URL
  like then-now, because the storage host's 302 has no CORS header, and cached; no HEAD per run, so an
  unpublished combination costs no request), `run()` reads the whole file with hyparquet (no DuckDB-WASM
  needed; kept in memory, so a brushed window does not download it again) and `planRun()` decides:
  - **strip `precomputed`, map `slice`** (the file covers the window's start): the Time strip draws the
    WHOLE series at once (`series`, ~a year; its x-domain is the file's span, and the window is the brush
    inside it, so you can drag a different window anywhere in the file), while `rows`, the Table tab, the
    CSV / Parquet downloads and the sentence's window are the rows inside the window, cut out of the same
    series (`inWindow()`; same columns as a live run: `frac_area` / `pct_cells` become `fraction` /
    `percent_cells`, `date` is epoch ms). The statistics SQL is not run. The map needs one live request:
    the same griddap URL as a full run (axis vectors, `erddap:lat_descending`, the longitude clamp, one
    request per lobe, the catalog's format rung) but `[(t):1:(t)]` for the window's last day, never past
    the dataset's last step (`griddapSliceUrl()`), run through `last_step.sql` only. `shownRun` is set
    as soon as the file is read (permalink, file names, Reproduce), the strip note reads "precomputed to
    6 Oct 2026 · map: live 8 Oct 2026" (compact "precomputed 6 Oct · map 8 Oct" below 1500 px,
    `sourceLabel()`), and the footer says what loaded: "364 rows (precomputed 7 Oct 2026) + 1 slice · 23 kB ·
    2.0 s". Reproduce lists the Parquet URL, its provenance JSON and the one-slice URL. The sentence's
    cell count is the local mask, as always. If the slice fails the series stays, the note says
    "map: unavailable" beside a *retry map* button (the same run again: the series stays, only the map
    is asked for), and the toast names the host (`mapFailMessage()`).
  - **ERDDAP off the strip's path**: the extent (`info/<id>/index.json`) is memoised and shared, and a
    precomputed target waits for it at most 4 s (`EXTENT_WAIT_MS`) before drawing the strip; the run
    gate opens 2.5 s after a dataset pick without it (`EXTENT_GATE_MS`, `gateFor`). The map then waits
    for the extent (bounded by `fetchRetry`); without one the slice is never past the file's last day
    and its instant is the provenance's `end_datetime` (`planRun()`). The live path still waits for
    the extent before its first request.
  - **Axes from the provenance**: the provenance JSON carries each lobe's bbox and the longitude /
    latitude axis values the precompute masked with (`axes`, from precompute 0.3.5 on). `lobeAxes()`
    uses them when the lobe count and bboxes match the app's own `placeLobes()`, so the map's one
    ERDDAP request is the slice; otherwise (an older provenance, a changed polygon) it asks ERDDAP for
    the axes as before. Reproduce lists the provenance as the axes' source.
  - **Timeouts** (`src/lib/fetchRetry.ts`): every ERDDAP fetch (extent, axes, slab) has a per-attempt
    timeout and one retry on a network error, a timeout or a 5xx; a 4xx is the server's answer and is
    not retried. Extent 30 s, axes 45 s, the map slice 45 s, a whole live window 120 s (`INFO_TIMEOUT_MS`,
    `AXIS_TIMEOUT_MS`, `SLICE_TIMEOUT_MS`: PacIOOS was up but answered axes in 13–19 s and one pixel's 45 days in
    27–31 s on 2026-10-20, so the old 15 s failed every live run). A timeout is
    never reported as an abort (`isAbort()` would swallow it); the caller's own abort passes through.
  - **strip `live`, map `window`**: a window that starts before the file or after its end, an empty file
    (`NMS:MNMS`), a missing file, a tabledap target, or a slow host (6 s) takes the full live path
    (the whole window slab, `stats_daily.sql` / `stats_categorical.sql` and `last_step.sql` in
    DuckDB-WASM), as before; the reason is a `console.debug`.
  - **Downloads**: CSV and Parquet export the rows inside the window (the same on both paths; the
    table on screen), not the whole file; the file names carry the window. *PNG of plot* draws what the
    strip draws, the whole series.
  Tests: `precomputed.test.ts` on the closed-form fixtures in `src/lib/__fixtures__/stats/`
  (`make_stats_fixture.sh`: names, listing, `planRun()` cases, `inWindow()`, labels, `parseProvenance()`,
  `lobeAxes()`), `fetchRetry.test.ts` and `erddap.test.ts` (`griddapSliceUrl()`).
- **Permalink**: written on every successful run (the run on screen, plus `stat`, `show`, `hide`)
  and read on load, so a shared link reproduces the view.

## Then vs Now (`#lens=then-now`)

A second view: the *Sanctuaries Climate Change* Shiny app (shiny.marinebon.app/nms-cc) without a
server. Pick a sanctuary, a day of the year, **Then** (the `1985–2005` or `2003–2012` climatology, or
any custom year range averaged in the browser) and **Now** (the latest archived year or any year),
and swipe between the two maps on one shared colour scale; toggle the **anomaly** (Now − Then, with
the pixels and km² above +1 °C inside the sanctuary); read the day-of-year chart of every year (Then
years blue, Now red, the chosen day marked) and the Now year's anomaly series. Rasters are 366-band
COGs read one band at a time with geotiff.js over HTTP range requests (FKNMS on S3: 6 requests,
56 kB for a first view, 16 kB per further day); the chart is one DuckDB-WASM query over the place's series Parquet. Everything is in the hash,
so every view is a permalink. The code is a lazy chunk in `src/lib/thenNow/`; the mapping from the
Shiny controls, the design decisions and what is not done are in [`docs/then-now.md`](docs/then-now.md),
the data contract in [`AGENTS.md`](AGENTS.md).

## Run

```sh
npm install
npm run dev      # http://localhost:5179/
npm run test     # vitest: WKB decode, gazetteer/lobes, gridMask counts, ERDDAP URL shapes, SQL,
                 # then-now (URL state, band calendar, COG reads + averaging on the fixture, scales, series SQL),
                 # App/MapView mount (jsdom + a fake maplibre-gl: no effect loops),
                 # time-extent parse + window clamp, FKNMS mask budget, run tokens
                 # (live PacIOOS/gazetteer tests skip when offline)
npm run build    # → dist/ (base './', so it works from any GitHub Pages path)
npm run check    # svelte-check + tsc
npm run size-budget   # after build: entry JS / CSS / Then vs Now chunk / feedback chunks / fonts against the budget
```

`ERDDAP_OFFLINE=1 npm run test` forces the live-network tests to skip.

Offline then-now: `npm run dev`, then `http://localhost:5179/#lens=then-now&place=NMS:TEST&data=/__then-now-fixture/`
(the committed fixture, served by a dev-only middleware in `vite.config.ts`).

## Notes

- `sql/` lives at the **repo root**, not in `app/`: `engine.ts` pulls the templates in with
  `import.meta.glob('../../sql/*.sql', { query: '?raw' })`, so the same SQL is runnable with the
  native `duckdb` CLI.
- `@duckdb/duckdb-wasm` is pinned exactly (1.29.0) and excluded from the dep optimizer; its wasm and
  worker bundles are imported with `?url` and self-hosted (no jsDelivr in the critical path).
- `static/` is the Vite public dir (empty: the app has no static place files any more).
  `src/lib/__fixtures__/*.geojson` are the four test sanctuaries (public NOAA data, from
  `noaa-onms/onmsR`).
- **Categorical grids** (`CLASS` in AOML Seascapes, `CRW_BAA` in `dhw_5km`) are marked in the
  catalog with `erddap-places:categorical` and an `erddap-places:classes` label map. They run
  `sql/stats_categorical.sql` instead of `stats_daily.sql`: per date × class, the number of cells,
  the area weight, the area-weighted `fraction` (sums to 1 per date) and the percent of cells. The
  chart is a stacked area of the class proportions (`Plot.areaY` with `offset: 'normalize'`), the
  colours being seascapeR's reversed ColorBrewer Spectral ramp (`src/lib/palette.ts`).
- **One run at a time** (`src/lib/runToken.ts`): each `run()` takes a token and an `AbortController`
  from `Runs`, which aborts whatever was in flight; every await checkpoint (extent, axes, slab,
  DuckDB) returns early when `stale()`, and the signal goes into every `fetch`. The results also
  carry the variable they came from (`shownVar`), so a superseded SST run can no longer render
  through the newly-picked categorical template as "class NaN" rows. The pickers stay live while a
  run is in flight; since the re-layout there is no Run button: a change runs after 250 ms
  (`App.svelte`, the run-on-change effect keyed on place × dataset × variable × window).
- **Never put place geometry in deep `$state`** (verified 2026-09-15): Svelte 5's reactive proxy
  wraps every nested coordinate array, and `gridMask` reads each vertex many times — masking FKNMS
  (13 parts, 39,645 vertices) takes **0.24 s on plain arrays and 67 s through the proxy** (TBNMS:
  202 s), which is the main-thread freeze that was seen in the browser. `App.svelte` keeps
  `places`/`datasets`/`rows`/`urls` in `$state.raw` and calls `plainPlace()` (`src/lib/gazetteer.ts`)
  before `placeLobes`/`gridMask`; `structuredClone` cannot do that job (DataCloneError on a proxy).
  `maskPerf.test.ts` is the regression: the decode + lobes + weighted mask of FKNMS, plain and
  `proxy()`-wrapped, must finish in under 1 s. Selecting a place does no geometry work at all — the
  whole pipeline waits for Run — and the mask time is printed in the status line.
- **Time extent comes from the server, not the catalog** (`src/lib/extent.ts`): the STAC
  `cube:dimensions.time.extent` end is `null`/stale, so on dataset selection the app reads
  `<base>/info/<datasetID>/index.json` (the `time` `actual_range` row, seconds since epoch, with the
  `time_coverage_*` globals as the fallback) and caches it. The picker shows "data through
  2026-06-26"; the default window is the last 30 days ending at the **dataset's** last time step
  (widened to ~8 steps for a coarser product, so the 8-day Seascapes grid gets 65 days), and a
  user window is clamped to the extent — a start after the end snaps back and says so in the status
  line instead of 404ing on `"Start" is greater than the axis maximum=…`. `averageSpacing` from the
  same info table labels the chart x-axis and status ("8-day steps"), and the extent's own endpoints
  go into the griddap constraint verbatim so a non-noon axis (MUR is 09:00Z) cannot be overshot.
- **Map** (`src/lib/MapView.svelte`, `svelte-maplibre` + `pmtiles`): **MapLibre GL is pinned to
  major version 5** (`svelte-maplibre` 1.3.x, which peers on 4/5) — MapLibre 6 ships its worker as a
  module worker that Vite's dep optimizer breaks. The basemap is Esri's keyless *World Ocean Base*
  raster tiles, attributed in the map's own attribution control in one short line (the full list is its
  hover title). The places source has no credit of its own: the control names only the gazetteers of the
  places drawn in the view (`placesAttribution()` over `queryRenderedFeatures`, on every `idle`). The
  places come straight from the published `places/places.pmtiles` through the `pmtiles://` protocol,
  source layer **`places`** (`PLACES_SOURCE_LAYER` in `src/lib/gazetteer.ts`; its fields are `place_id`, `name`, `gazetteer`,
  `area_km2`), so selecting or drawing a place costs no geometry work in JS at all. **The PMTiles
  URL is the bucket's, not the storage host's** (`placesPmtilesUrl()`): `storage.oceanmetrics.io`
  answers with a 302 that has no `Access-Control-Allow-Origin`, and browsers reject a cross-origin
  redirect without it before following, so range requests through the host fail with status 0 from
  any other origin (verified 2026-10-08). Until the Caddy vhost adds CORS to the redirect, nothing
  that uses range requests may go through it. The basemap is
  Esri's keyless *World Ocean Base* (`OCEAN_TILES`, an ArcGIS REST `/tile/{z}/{y}/{x}` template —
  row before column, unlike XYZ).
- **Drive the camera through `bind:bounds` only** (fixed 2026-09-15, regression test
  `src/lib/mapView.svelte.test.ts`): svelte-maplibre's camera `$effect` *reads* the bindable
  `center`/`zoom`/`bounds` props and eases the map when they differ from `map.getCenter()`, while
  its `moveend` handler *writes* them back. Calling `map.fitBounds()` from our own effect — or
  passing a constant `center={[lng, lat]}` array, which is never `compare`-equal to the `LngLat` the
  map returns — makes the two chase each other until Svelte throws
  `effect_update_depth_exceeded`; on the deployed build that froze the page with the status at
  "reading the dataset time extent…" and an empty map. `MapView.svelte` now keeps one `$state.raw`
  bounds value, writes it only when the `bounds` prop changes (it never reads it, so the map's
  write-back cannot restart the effect) and hands it to `<MapLibre bind:bounds fitBoundsOptions>`,
  which settles via `boundsEqual()` — longitude-wrapping, so an east-of-180 fit (PMNM) works. The
  place is already selected on first paint (hash or default), so the first fit is asked for before
  the map exists and lands on an unsized container, where it is dropped — the page then opened on
  the whole world. `onload` re-assigns a fresh `LngLatBounds` once (an event handler, not an effect)
  so the fit happens for real.
- **Map defaults** (`MapView.svelte`): the default place is FKNMS; the style carries
  `projection: { type: 'globe' }` (the Then vs Now swipe maps stay Mercator: two synced globes with a
  clipped image-source overlay were not verified); the map's fullscreen button is added in `onload`
  with `container` = the enclosing `.lens`, so the sentence bar, legend, panes and Time strip stay
  (`.lens:fullscreen` in `app.css` gives it the page background); the selected place has a 2.5 px
  `selected-outline` line layer and the cell / station layers are inserted `beforeId` it, so the
  outline stays on top after a run.
- **Cell squares** (`src/lib/cells.ts`): after a run, `sql/last_step.sql` returns the masked cells of
  the newest time step (mask coordinates, weight, value) and `cellSquares()` turns them into a
  GeoJSON square each, sized by the **median gap between the distinct cell coordinates** (so the
  holes the mask leaves cannot inflate the step) — `lon ± dx/2`, `lat ± dy/2`. Antimeridian-safe: a
  cell set spanning more than 180° is put in the `[0, 360)` frame, so a square at 179.975 runs
  179.95 → 180.05 instead of wrapping the globe; `placeMapBounds()` does the same for the map fit,
  and only walks geometry for such a place (every other place uses its stored bbox). Continuous
  variables are coloured with a viridis ramp (`rampStops()` in `src/lib/palette.ts`), categorical
  ones with the chart's own class colours.
- **Export and permalink** (`src/lib/download.ts`, `src/lib/permalink.ts`, both DuckDB-free so they
  test in plain Node): CSV is written from the rows on screen (`toCsv`, RFC 4180 quoting, ISO days);
  Parquet goes back through DuckDB (`engine.toParquet()` inserts the rows as Arrow, `COPY … TO
  'export.parquet' (FORMAT PARQUET)`, `copyFileToBuffer`, `dropFile`) rather than re-running the
  statistics, so the file is exactly the table that is shown. The hash is read **synchronously in
  the component script**, not in `onMount`, so the dataset-extent effect cannot default the window
  over a window that came from the link (`hashWindow`); it is rewritten with `history.replaceState`
  on every successful run. File names, the permalink and the reproduce panel all come from
  `shownRun` — the run the results belong to, never the live pickers.
- **Tabledap** (`tabledapUrl()` / `tabledapPlaceConstraints()` in `src/lib/erddap.ts`,
  `pointMask()` in `src/lib/gridMask.ts`, `sql/stats_tabledap.sql` + `sql/points_tabledap.sql`):
  the column list is joined with `%2C` and each constraint encodes **only** its comparison
  characters (`%3E=`, `%3C=`), `=` staying literal and a string value quoted with `%22` — the shape
  ERDDAP 2.30 accepts (verified against `erddap.calcofi.io`, which returns `.parquetWMeta` with
  CORS). There is no lattice: the distinct positions come back out of the slab
  (`SELECT DISTINCT longitude, latitude`), go through turf point-in-polygon and return as the same
  `mask` table the grid path uses, every kept station with weight 1. The roll-up is **monthly**
  (`date_trunc('month', …)`) with `n_casts` counting the distinct time × position events behind the
  measurements, because one cast contributes many depths. Long format: `erddap-places:long_format`
  names the `measurement_type` / `measurement_value` columns, the request filters
  `measurement_type="…"`, and `valueExpr(v, 's', longFormat)` reads the value column. The default
  window is **five years**, and when the server publishes no `time` `actual_range` or
  `time_coverage_*` (CalCOFI does not), the extent falls back to the collection's
  `cube:dimensions.time.extent`.
- Datasets and variables come from the STAC Collections under `erddap/` in the catalog
  (`src/lib/catalog.ts`): `cube:variables` fills the variable picker, `erddap:cors`/`erddap:formats`
  choose the format rung, `erddap:lat_descending` orients the latitude constraint, and a Kelvin unit
  becomes a `- 273.15` in the SQL (`valueExpr`).
- The gazetteer base URL is one constant, `GAZETTEER_BASE` in `src/lib/storage.ts`
  (`https://storage.oceanmetrics.io/gazetteer/`); there is no fallback host.
- SQL template loading/rendering lives in `src/lib/sql.ts`, separate from `engine.ts`, so the
  templates can be rendered and run in plain Node against the native `duckdb` CLI (`sql.test.ts`).
- ERDDAP wants each constraint's `[` `]` percent-encoded and nothing else, and it rejects an
  ascending constraint on a **descending** axis — `latitude` on the CRW grid must be `[(hi):1:(lo)]`.

## DuckDB-WASM gotchas (verified 2026-09-15)

- No ICU extension in the WASM build, so `TIMESTAMPTZ::DATE` is unimplemented; `sql/stats_daily.sql`
  goes through `make_timestamp(epoch_ms(time) * 1000)::DATE` instead (UTC day).
- `import.meta.glob` paths are relative to the importing file: `src/lib/engine.ts` reaches the repo-root
  `sql/` as `../../../sql/*.sql`.
- Arrow returns DATE values to JS as epoch milliseconds; format with `new Date(v)`.
