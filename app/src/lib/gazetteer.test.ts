// the gazetteer Parquet -> place list -> griddap lobes. runs against the repo copy of
// places.parquet offline; the live fetch (storage host, then the S3 fallback) is skipped when the
// network is unavailable or ERDDAP_OFFLINE=1.
import { describe, expect, it, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GAZETTEER_BASE, STORAGE_ORIGIN, PLACES_ATTRIBUTION, toStorageUrl, gazetteerBase, gazetteerFetch, idGroups, loadPlaces, readParquetPlace, placeBbox, placeLobes, placesPmtilesUrl, unionBbox, type Place } from './gazetteer'
import { PMTiles } from 'pmtiles'
import { configureGazetteer, loadIndex, loadLayers, placeGeometry } from './gazetteer'

const DIR   = path.dirname(fileURLToPath(import.meta.url))
const LOCAL = path.resolve(DIR, '../../../catalog/gazetteer/places/places.parquet')
// shared with the python twin (catalog/tests/test_bbox.py), so the two rules cannot drift
const BBOX_CASES = JSON.parse(fs.readFileSync(path.resolve(DIR, '../../../catalog/tests/union_bbox_cases.json'), 'utf8')).cases as
  Array<{ name: string; boxes: number[][]; want: number[] }>

const online = async () => {
  if (process.env.ERDDAP_OFFLINE) return false
  try { return (await fetch(GAZETTEER_BASE + 'catalog.json', { signal: AbortSignal.timeout(15_000) })).ok } catch { return false }
}

describe('places.parquet (local copy)', () => {
  let places: Place[]
  beforeAll(async () => { places = await loadPlaces(fs.readFileSync(LOCAL).buffer as ArrayBuffer) })

  // places 2.0.0 (2026-10-20): the 18 NMS sanctuaries only; the Pitcairn EEZ (MRGID:8439) and PSGID:939 were removed
  it('lists the 18 sanctuaries with decoded geometry, and nothing else', () => {
    expect(places).toHaveLength(18)
    expect(new Set(places.map((p) => p.gazetteer))).toEqual(new Set(['NMS']))
    expect(places.every((p) => p.place_id.startsWith('NMS:'))).toBe(true)
    const hi = places.find((p) => p.place_id === 'NMS:HIHWNMS')!
    expect(hi.name).toMatch(/Humpback/)
    expect(hi.geometry.type).toBe('MultiPolygon')
    expect(hi.bbox[0]).toBeCloseTo(-159.5998, 3)
  })

  it('splits PMNM at the antimeridian into two lobes, each inside [-180, 180]', () => {
    const lobes = placeLobes(places.find((p) => p.place_id === 'NMS:PMNM')!)
    expect(lobes).toHaveLength(2)
    expect(lobes[0].bbox[0]).toBeGreaterThanOrEqual(-180)
    expect(lobes[0].bbox[2]).toBeLessThanOrEqual(0)     // western lobe, negative longitudes
    expect(lobes[1].bbox[0]).toBeGreaterThanOrEqual(0)  // eastern lobe, positive longitudes
    expect(lobes[1].bbox[2]).toBeLessThanOrEqual(180)
  })

  it('publishes PMNM with a bbox that crosses 180 (west > east), not one spanning the globe', () => {
    const pm = places.find((p) => p.place_id === 'NMS:PMNM')!
    const [lobeW, lobeE] = placeLobes(pm)
    expect(pm.bbox[0]).toBe(-180)                                     // the parquet's own bbox spans the globe
    expect(placeBbox(pm)).toEqual([lobeE.bbox[0], Math.min(lobeW.bbox[1], lobeE.bbox[1]),
                                   lobeW.bbox[2], Math.max(lobeW.bbox[3], lobeE.bbox[3])])
    expect(placeBbox(pm)[0]).toBeGreaterThan(placeBbox(pm)[2])
  })

  it('keeps the bbox of a place that does not cross the antimeridian', () => {
    const fk = places.find((p) => p.place_id === 'NMS:FKNMS')!
    expect(placeBbox(fk)).toEqual(fk.bbox)
  })

  it('keeps a place that does not cross the antimeridian in one request', () => {
    const fk = placeLobes(places.find((p) => p.place_id === 'NMS:FKNMS')!)
    expect(fk).toHaveLength(1)
    expect(fk[0].nParts).toBeGreaterThan(0)
    expect(fk[0].bbox[2]).toBeLessThan(-80)
  })

  // the precompute reads a reference collection's private parquet this way (Marine Regions, indicators#3)
  it('readParquetPlace reads one place of a parquet on disk, the same as loadPlaces', async () => {
    const one = await readParquetPlace(fs.readFileSync(LOCAL).buffer as ArrayBuffer, 'places', 'NMS:FKNMS')
    const all = places.find((p) => p.place_id === 'NMS:FKNMS')!
    expect(one).toEqual({ ...all, collection: 'places' })
  })

  // one place per group (the gazetteer's writer): a place read touches one group, not a scan of every place_id
  it('idGroups keeps the groups whose place_id statistics admit the id, and any group without statistics', () => {
    const group = (n: number, min?: string, max?: string) => ({ num_rows: BigInt(n), columns: [{ meta_data: {
      path_in_schema: ['place_id'], statistics: min === undefined ? undefined : { min_value: min, max_value: max } } }] })
    const md = { row_groups: [group(2, 'MRGID:3293', 'MRGID:5668'), group(2, 'MRGID:5669', 'MRGID:5670'), group(1), group(2, 'MRGID:8403', 'MRGID:8439')] } as any
    expect(idGroups(md, 'MRGID:5670')).toEqual([{ rowStart: 2, rowEnd: 4 }, { rowStart: 4, rowEnd: 5 }])
    expect(idGroups(md, 'MRGID:9999')).toEqual([{ rowStart: 4, rowEnd: 5 }])
  })

  it('readParquetPlace rejects an id that is not in the file with "no place …"', async () => {
    await expect(readParquetPlace(fs.readFileSync(LOCAL).buffer as ArrayBuffer, 'mr_eez', 'MRGID:0'))
      .rejects.toThrow('no place MRGID:0 in the mr_eez collection')
  })
})

// regression (2026-12 S3 retirement): the AWS bucket is frozen, then deleted. every spelling the same object had
// there is rebased to the storage host (same key), and nothing else is touched
describe('toStorageUrl (the read-time rebase of URLs in published data and old permalinks)', () => {
  const key = 'gazetteer/rasters/dhw_5km/CRW_SST/NMS:FKNMS/2024.tif'
  it.each([
    ['path-style, regional',    `https://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/${key}`],
    ['path-style, global',      `https://s3.amazonaws.com/oceanmetrics.io-public/${key}`],
    ['path-style, dash region', `https://s3-us-east-1.amazonaws.com/oceanmetrics.io-public/${key}`],
    ['virtual-host',            `https://oceanmetrics.io-public.s3.amazonaws.com/${key}`],
    ['virtual-host, regional',  `https://oceanmetrics.io-public.s3.us-east-1.amazonaws.com/${key}`],
    ['plain http',              `http://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/${key}`],
    ['the CLI spelling',        `s3://oceanmetrics.io-public/${key}`],
  ])('%s -> the storage host, same key', (_, url) => {
    expect(toStorageUrl(url)).toBe(`https://storage.oceanmetrics.io/${key}`)
  })
  it('keeps a folder root (the Then vs Now data root) and its trailing slash', () => {
    expect(toStorageUrl('https://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/gazetteer/')).toBe(GAZETTEER_BASE)
    expect(toStorageUrl('https://oceanmetrics.io-public.s3.amazonaws.com/gazetteer/')).toBe(GAZETTEER_BASE)
  })
  it.each([
    '', './items/x.json', '/__then-now-fixture/', `${STORAGE_ORIGIN}/${key}`,
    'https://example.org/s3.us-east-1.amazonaws.com/oceanmetrics.io-public/x',         // not the host
    'https://s3.us-east-1.amazonaws.com/another-bucket/x',                             // not our bucket
    'https://geo.vliz.be/geoserver/MarineRegions/wfs?request=GetFeature',
  ])('leaves %j alone', (url) => { expect(toStorageUrl(url)).toBe(url) })
})

describe('gazetteerFetch', () => {
  it('requests the storage base once and names the URL and status of a failure', async () => {
    const urls: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (u: any) => { urls.push(String(u)); return new Response('', { status: urls.length === 1 ? 200 : 503, statusText: 'x' }) }) as any
    try {
      expect((await gazetteerFetch('/catalog.json')).ok).toBe(true)
      await expect(gazetteerFetch('stats/collection.json')).rejects.toThrow(/gazetteer unreachable for stats\/collection\.json: .*: 503/)
      expect(urls).toEqual([`${GAZETTEER_BASE}catalog.json`, `${GAZETTEER_BASE}stats/collection.json`])   // no second host
    } finally { globalThis.fetch = real }
  })
})

describe('published gazetteer', () => {
  it('fetches places.parquet over the network and decodes PMNM into 2 lobes', async () => {
    if (!(await online())) return
    const res    = await gazetteerFetch('places/places.parquet')
    const buf    = await res.arrayBuffer()
    const places = await loadPlaces(buf)
    expect(buf.byteLength).toBeGreaterThan(1e6)
    expect(places.length).toBe(18)
    expect(placeLobes(places.find((p) => p.place_id === 'NMS:PMNM')!)).toHaveLength(2)
    expect(gazetteerBase()).toBe(GAZETTEER_BASE)
  }, 120_000)

  it('credits the places source with the attribution the published PMTiles carry', async () => {
    if (!(await online())) return
    const meta = await new PMTiles(placesPmtilesUrl()).getMetadata() as { attribution?: string }
    expect(meta.attribution).toBe(PLACES_ATTRIBUTION)
  }, 60_000)

  it('reads the live manifest and index: every vector layer on the storage host, more than 14,000 places', async () => {
    if (!(await online())) return
    configureGazetteer()                                  // the storage host, no fakes (an earlier test may have configured one)
    const layers = await loadLayers()
    expect(layers.length).toBeGreaterThanOrEqual(22)         // 42 on 2026-10-20, with the Marine Regions reference collections left out
    expect(layers.every((l) => l.pmtiles === `${GAZETTEER_BASE}${l.slug}/places.pmtiles`)).toBe(true)
    const rows = await loadIndex()
    expect(rows.length).toBeGreaterThan(14_000)
    const have = new Set(rows.map((r) => r.collection))
    expect(layers.every((l) => have.has(l.slug))).toBe(true)
    expect(rows.every((r) => r.attribution === null)).toBe(true)
    expect(rows.filter((r) => r.collection === 'places')).toHaveLength(18)
    // the index unwraps places cut at the antimeridian (xmax may exceed 180); NMS:PMNM is ~177.8..199
    expect(rows.find((r) => r.place_id === 'NMS:PMNM')!.bbox[2]).toBeGreaterThan(180)
    // collections republished with small row groups: one MPA of the 69 MB mpa_inventory is a few MB at most, not 30
    const mpa = rows.find((r) => r.place_id === 'MPAINV:CA136')!
    let bytes = 0
    const p = await placeGeometry(mpa, { onProgress: (b) => { bytes = b } })
    expect(p.geometry.type).toMatch(/Polygon/)
    expect(bytes).toBeGreaterThan(0)
    expect(bytes).toBeLessThan(3_000_000)
  }, 120_000)
})

describe('unionBbox (the shared antimeridian cases)', () => {
  for (const c of BBOX_CASES) it(c.name, () => expect(unionBbox(c.boxes)).toEqual(c.want))
  it('refuses an empty list', () => expect(() => unionBbox([])).toThrow())
})
