// what is published, read back through the storage host. the Worker lists ONE folder per request as JSON
// (`GET https://storage.oceanmetrics.io/<prefix>/?format=json`, cached 60 s; a long folder comes in pages, the next
// one with `&cursor=<cursor>`):
//   { "prefix": "gazetteer/stats/items/", "folders": ["a/"], "objects": [{ "key", "size", "uploaded", "etag" }], "cursor": null }
// this replaces the AWS CLI's sync download of stats.yml (2026-12, S3 retirement): no store CLI and no
// credentials are needed to read what is public.
// TODO(recursive listing): one folder per request is all this needs today (stats/items/ is flat). A reader of a whole
// tree (a prune of files the checkout no longer holds, a count check of stats/<dataset>/<variable>/) must wait for the
// Worker's `?recursive=1`, which is being added in oceanmetrics/places worker/: do not walk folders one by one here.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { STORAGE_ORIGIN } from '../../app/src/lib/storage'

export interface Listed { key: string; size: number; uploaded?: string; etag?: string }
export interface Folder { prefix: string; folders: string[]; objects: Listed[] }
type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** a bucket prefix as the listing wants it: no leading slash, one trailing slash. */
const folderOf = (prefix: string) => `${prefix.replace(/^\/+|\/+$/g, '')}/`

/** the URL of one page of a folder's JSON listing. */
export const listingUrl = (prefix: string, cursor?: string | null) =>
  `${STORAGE_ORIGIN}/${folderOf(prefix)}?format=json${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`

/** the URL of a published object: each segment percent-encoded, a colon kept (place ids carry one). */
export const objectUrl = (key: string) =>
  `${STORAGE_ORIGIN}/${key.split('/').map((s) => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/')}`

/**
 * One folder of the bucket (not its sub-folders): every page of the listing, followed by its cursor. Throws when a
 * page does not answer 200 with the listing's shape, or when the pages do not end (`maxPages`, 1000 objects a page).
 */
export async function listFolder(prefix: string, fetchFn: Fetch = fetch, maxPages = 200): Promise<Folder> {
  const out: Folder = { prefix: folderOf(prefix), folders: [], objects: [] }
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page++) {
    const url = listingUrl(prefix, cursor)
    const res = await fetchFn(url, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`)
    const j = await res.json() as { folders?: unknown; objects?: unknown; cursor?: unknown }
    if (!Array.isArray(j.objects) || !Array.isArray(j.folders)) throw new Error(`${url}: not a folder listing (no "objects" and "folders" arrays)`)
    out.folders.push(...j.folders.map(String))
    for (const o of j.objects as Listed[]) if (typeof o?.key === 'string') out.objects.push(o)
    if (typeof j.cursor !== 'string' || !j.cursor) return out
    if (j.cursor === cursor) throw new Error(`${url}: the listing repeats its cursor`)
    cursor = j.cursor
  }
  throw new Error(`${listingUrl(prefix)}: more than ${maxPages} pages`)
}

/**
 * Download the objects of ONE published folder whose name matches `match` into `dir` (created), `concurrency` at a
 * time; returns the file names, sorted. A name is the key's last segment and must be a plain file name: a listing can
 * never write outside `dir`. Any failed download throws (a partial folder would be read as "these Items are gone").
 */
export async function fetchFolder(prefix: string, dir: string,
                                  opts: { match?: RegExp; fetchFn?: Fetch; concurrency?: number } = {}): Promise<string[]> {
  const { match = /./, fetchFn = fetch, concurrency = 8 } = opts
  const { objects } = await listFolder(prefix, fetchFn)
  const base = folderOf(prefix)
  const todo = objects.map((o) => ({ key: o.key, name: o.key.startsWith(base) ? o.key.slice(base.length) : '' }))
    .filter((o) => o.name && !o.name.includes('/') && !o.name.includes('\\') && o.name !== '.' && o.name !== '..' && match.test(o.name))
  mkdirSync(dir, { recursive: true })
  let next = 0
  const worker = async () => {
    for (let i = next++; i < todo.length; i = next++) {
      const url = objectUrl(todo[i].key)
      const res = await fetchFn(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`)
      writeFileSync(join(dir, todo[i].name), Buffer.from(await res.arrayBuffer()))
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, worker))
  return todo.map((o) => o.name).sort()
}
