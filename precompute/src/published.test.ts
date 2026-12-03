// reading what is published through the storage host's JSON folder listing (published.ts), offline: the shape recorded
// from https://storage.oceanmetrics.io/gazetteer/index/?format=json on 2026-12-03, pages by cursor, and the download of
// one folder's Items. regression (2026-12 S3 retirement): this replaced an `aws s3 sync` from the bucket.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchFolder, listFolder, listingUrl, objectUrl } from './published'

const HOST = 'https://storage.oceanmetrics.io'
const obj = (key: string, size = 3) => ({ key, size, uploaded: '2026-11-30T20:54:26.217Z', etag: 'x' })
/** a storage host over in-memory pages and objects; `log` is every URL asked for. */
function host(pages: Record<string, unknown>, objects: Record<string, string> = {}) {
  const log: string[] = []
  const fetchFn = async (url: string) => {
    log.push(url)
    if (url in pages) return new Response(JSON.stringify(pages[url]), { status: 200 })
    if (url in objects) return new Response(objects[url], { status: 200 })
    return new Response('', { status: 404, statusText: 'Not Found' })
  }
  return { fetchFn, log }
}
const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'published-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('the storage host listing', () => {
  it('asks for one folder as JSON on the storage host, with the cursor of the next page', () => {
    expect(listingUrl('gazetteer/stats/items')).toBe(`${HOST}/gazetteer/stats/items/?format=json`)
    expect(listingUrl('/gazetteer/stats/items/')).toBe(`${HOST}/gazetteer/stats/items/?format=json`)
    expect(listingUrl('gazetteer', '1-JTdC=')).toBe(`${HOST}/gazetteer/?format=json&cursor=1-JTdC%3D`)
    expect(objectUrl('gazetteer/stats/dhw_5km/CRW_SST/NMS:FKNMS.parquet')).toBe(`${HOST}/gazetteer/stats/dhw_5km/CRW_SST/NMS:FKNMS.parquet`)
    expect(objectUrl('gazetteer/a b/x#1.json')).toBe(`${HOST}/gazetteer/a%20b/x%231.json`)
    expect(listingUrl('gazetteer') + objectUrl('k')).not.toMatch(/amazonaws|s3/)
  })

  it('reads a folder in one page: its objects and its sub-folder names', async () => {
    const h = host({ [`${HOST}/gazetteer/index/?format=json`]: {
      prefix: 'gazetteer/index/', folders: [], cursor: null,
      objects: [obj('gazetteer/index/README.md', 5198), obj('gazetteer/index/layers.json', 140617)] } })
    const f = await listFolder('gazetteer/index', h.fetchFn)
    expect(f).toEqual({ prefix: 'gazetteer/index/', folders: [], objects: [obj('gazetteer/index/README.md', 5198), obj('gazetteer/index/layers.json', 140617)] })
    expect(h.log).toEqual([`${HOST}/gazetteer/index/?format=json`])           // one request: one folder, not a tree
  })

  it('follows the cursor until the last page', async () => {
    const u = `${HOST}/gazetteer/?format=json`
    const h = host({
      [u]: { prefix: 'gazetteer/', folders: ['_history/', 'erddap/'], objects: [obj('gazetteer/AGENTS.md')], cursor: 'c 1' },
      [`${u}&cursor=c%201`]: { prefix: 'gazetteer/', folders: ['stats/'], objects: [obj('gazetteer/catalog.json')], cursor: 'c2' },
      [`${u}&cursor=c2`]: { prefix: 'gazetteer/', folders: [], objects: [obj('gazetteer/versions.json')], cursor: null },
    })
    const f = await listFolder('gazetteer/', h.fetchFn)
    expect(f.folders).toEqual(['_history/', 'erddap/', 'stats/'])
    expect(f.objects.map((o) => o.key)).toEqual(['gazetteer/AGENTS.md', 'gazetteer/catalog.json', 'gazetteer/versions.json'])
    expect(h.log).toHaveLength(3)
  })

  it('fails loudly: a status, a body that is not a listing, a cursor that repeats, pages without end', async () => {
    await expect(listFolder('gazetteer/nope', host({}).fetchFn)).rejects.toThrow(/gazetteer\/nope\/\?format=json: 404/)
    const u = `${HOST}/x/?format=json`
    await expect(listFolder('x', host({ [u]: { message: 'hello' } }).fetchFn)).rejects.toThrow(/not a folder listing/)
    const loop = { prefix: 'x/', folders: [], objects: [], cursor: 'same' }
    await expect(listFolder('x', host({ [u]: loop, [`${u}&cursor=same`]: loop }).fetchFn)).rejects.toThrow(/repeats its cursor/)
    let n = 0
    const endless = async () => new Response(JSON.stringify({ prefix: 'x/', folders: [], objects: [], cursor: `c${n++}` }))
    await expect(listFolder('x', endless, 5)).rejects.toThrow(/more than 5 pages/)
  })
})

describe('fetching the published stats Items (ci.ts fetch-items)', () => {
  const P = 'gazetteer/stats/items'
  const list = (keys: string[]) => ({ [`${HOST}/${P}/?format=json`]: { prefix: `${P}/`, folders: [], objects: keys.map((k) => obj(k)), cursor: null } })

  it('downloads the matching objects of the one folder into the directory, under their own names', async () => {
    const keys = [`${P}/a_x_NMS-CINMS.json`, `${P}/b_y_MRGID-5670.json`, `${P}/index.html`]
    const h = host(list(keys), { [`${HOST}/${keys[0]}`]: '{"id":"a"}', [`${HOST}/${keys[1]}`]: '{"id":"b"}', [`${HOST}/${keys[2]}`]: '<html>' })
    const dir = join(tmp(), 'items')
    const names = await fetchFolder(P, dir, { match: /\.json$/, fetchFn: h.fetchFn })
    expect(names).toEqual(['a_x_NMS-CINMS.json', 'b_y_MRGID-5670.json'])
    expect(readdirSync(dir).sort()).toEqual(names)
    expect(readFileSync(join(dir, names[0]), 'utf8')).toBe('{"id":"a"}')
    expect(h.log.some((u) => u.endsWith('index.html'))).toBe(false)
    expect(h.log.every((u) => u.startsWith(`${HOST}/`))).toBe(true)          // nothing but the storage host
  })

  it('never writes outside the directory, whatever key a listing names', async () => {
    const keys = [`${P}/../../evil.json`, `${P}/sub/deep.json`, 'other/prefix.json', `${P}/ok.json`]
    const h = host(list(keys), { [`${HOST}/${P}/ok.json`]: '{}' })
    const root = tmp(), dir = join(root, 'items')
    expect(await fetchFolder(P, dir, { match: /\.json$/, fetchFn: h.fetchFn })).toEqual(['ok.json'])
    expect(readdirSync(root)).toEqual(['items'])
    expect(readdirSync(dir)).toEqual(['ok.json'])
  })

  it('a download that fails stops the fetch: a partial folder would read as Items that are gone', async () => {
    const h = host(list([`${P}/a.json`, `${P}/b.json`]), { [`${HOST}/${P}/a.json`]: '{}' })
    await expect(fetchFolder(P, join(tmp(), 'items'), { fetchFn: h.fetchFn, concurrency: 1 })).rejects.toThrow(/items\/b\.json: 404/)
  })
})
