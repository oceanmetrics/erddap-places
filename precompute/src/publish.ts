// publish each (dataset, variable, place) as soon as it is computed, so a run that takes days (or is cut
// off) has already put everything it finished in the store; since 2026-10-24 never a key of an engine series (NOT_OURS below); the other stats series
// are still published from here. Off unless PRECOMPUTE_PUBLISH names the gazetteer's bucket prefix (stats.yml sets
// `gazetteer`), and a DRY RUN unless PRECOMPUTE_PUBLISH_REALLY=1; the workflow's final publish still runs.
//
// 2026-12 (S3 retirement): nothing here calls a store's CLI. Every file goes through the one publisher of the bucket,
// oceanmetrics/platform scripts/om-publish.sh (`om-publish.sh [--really] <file> <prefix>`: R2, and S3 only while
// OM_STORE still says so; dry run by default; never deletes; the content type from the extension).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { join, posix, relative } from 'node:path'
import { GAZETTEER, REPO } from './paths'
import { ENGINE_SERIES } from './targets'

// 2026-10-24: a series the one engine owns (targets.ts ENGINE_SERIES: dhw_5km CRW_SST and CRW_BAA since week 1, the others
// as week 6 moves them; oceanmetrics/indicators requests.yml, the compare gate and its `daily` job; ledger
// om/plans_todo/2026-10-22_om-restructure_gates.md) is neither written nor deleted from here: not its files under
// stats/<dataset>/<variable>/, not its STAC Items stats/items/<dataset>_<variable>_*.json (the daily job fetches every
// published Item, so its publish would put the engine's Items back). Two writers overwrote each other's files on
// 2026-10-23. Since 2026-10-24 the stats collection is the engine's too (ENGINE_FILES): indicators' daily job rebuilds
// stats/collection.json and its thumbnail from the Items (om-extract stats-collection, oceanmetrics/extract 0.6.5);
// stac.ts keeps its code (frozen repo), but nothing it writes there is uploaded from here.
export const ENGINE_FILES: string[] = ['stats/collection.json', 'stats/stats.thumb.png']
export const NOT_OURS: string[] = [
  ...ENGINE_SERIES.flatMap(([d, v]) => [`stats/${d}/${v}/`, `stats/items/${d}_${v}_`]),
  ...ENGINE_FILES,
]

/**
 * the publisher's `--exclude` patterns, relative to gazetteer/stats/, of every NOT_OURS prefix (stats.yml, ci.ts):
 * om-publish globs run over the whole relative path and `*` crosses `/`, as the AWS CLI's sync patterns they replace did.
 */
export function syncExcludes(): string[] {
  return NOT_OURS.map((p) => `${p.replace(/^stats\//, '')}*`)
}

const ENGINE_NAMES = ENGINE_SERIES.map(([d, v]) => `${d}/${v}`).join(', ')

/** the bucket key (relative to the gazetteer prefix) of a local file under catalog/gazetteer/ */
export function keyOf(file: string): string {
  const key = relative(GAZETTEER, file).split('\\').join('/')
  if (key.startsWith('..')) throw new Error(`${file} is not under ${GAZETTEER}`)
  return key
}

/** whether this repo may write `key` (relative to the gazetteer prefix): never one under `NOT_OURS` */
export function isOurs(key: string): boolean {
  return !NOT_OURS.some((p) => (p.endsWith('/') && key === p.slice(0, -1)) || key.startsWith(p))
}

/**
 * the gazetteer's prefix in the bucket (`gazetteer`), without slashes. A URL is refused: until 2026-12 the setting was
 * the S3 URL of the prefix, and a host that still exports that one must fail loudly, not write somewhere odd.
 */
export function bucketPrefix(prefix: string): string {
  if (/:\/\//.test(prefix) || /^[a-z0-9]+:/i.test(prefix))
    throw new Error(`PRECOMPUTE_PUBLISH is a bucket prefix such as "gazetteer", not a URL (${prefix}): ` +
                    'the files go through om-publish.sh to the stores OM_STORE names')
  const p = prefix.replace(/^\/+|\/+$/g, '')
  if (!p) throw new Error('PRECOMPUTE_PUBLISH is empty: the bucket root is not a prefix')
  return p
}

/**
 * the arguments of `om-publish.sh` for one local file under catalog/gazetteer/: the file, and the folder of its key
 * under `prefix` (the publisher keeps the file's own name and takes its content type from the extension). A dry run
 * unless `really`. Refuses a key this repo does not own (`NOT_OURS`).
 */
export function publishArgs(file: string, prefix: string, really = false): string[] {
  const key  = keyOf(file)
  if (!isOurs(key)) throw new Error(`${key}: the engine's (${ENGINE_NAMES}; oceanmetrics/indicators), not written from here`)
  const dir = posix.dirname(key)
  return [really ? '--really' : '--dry-run', file, dir === '.' ? bucketPrefix(prefix) : `${bucketPrefix(prefix)}/${dir}`]
}

/**
 * the one publisher of the bucket: $OM_PUBLISH (the workflows check oceanmetrics/platform out and set it), else a
 * platform checkout beside this repo, else ~/Github/oceanmetrics/platform. A missing one stops the run before any work.
 */
export function omPublish(env: Record<string, string | undefined> = process.env, exists: (p: string) => boolean = existsSync): string {
  const tried = env.OM_PUBLISH ? [env.OM_PUBLISH]
    : [join(REPO, '..', 'platform', 'scripts', 'om-publish.sh'), join(homedir(), 'Github', 'oceanmetrics', 'platform', 'scripts', 'om-publish.sh')]
  const hit = tried.find(exists)
  if (!hit) throw new Error(`om-publish.sh not found (${tried.join(', ')}): set OM_PUBLISH to oceanmetrics/platform scripts/om-publish.sh`)
  return hit
}

type Exec = (cmd: string, args: string[]) => Promise<unknown>
export interface PublisherOpts {
  /** upload (om-publish `--really`); default: PRECOMPUTE_PUBLISH_REALLY=1, else a dry run that writes nothing */
  really?: boolean
  /** the om-publish.sh to run; default omPublish() */
  bin?: string
}

/**
 * a publisher: `publish(files)` uploads them in order, one upload at a time across the whole run (the
 * lanes finish items concurrently; collection.json must land after the files it links). A failed upload
 * is logged and counted, never thrown: the computed files stay on disk for the final publish.
 */
export function publisher(prefix = process.env.PRECOMPUTE_PUBLISH ?? '', exec: Exec = promisify(execFile),
                          log: (s: string) => void = console.log, opts: PublisherOpts = {}) {
  let chain: Promise<unknown> = Promise.resolve()
  const stats = { files: 0, failures: 0, skipped: 0 }
  const really = opts.really ?? process.env.PRECOMPUTE_PUBLISH_REALLY === '1'
  // resolved (and the prefix checked) before any work, so a run that cannot publish says so at its first line
  const bin = prefix ? (bucketPrefix(prefix), opts.bin ?? omPublish()) : ''
  const publish = (files: string[]) => {
    if (!prefix) return Promise.resolve()
    // a file or Item of an engine series is the engine's (NOT_OURS): skipped and counted, never uploaded
    const ours = files.filter((f) => isOurs(keyOf(f)))
    if (ours.length < files.length) {
      log(`not uploading ${files.length - ours.length} file(s) of the engine's series (${ENGINE_NAMES}; oceanmetrics/indicators)`)
      stats.skipped += files.length - ours.length
    }
    chain = chain.then(async () => {
      for (const f of ours) {
        try { await exec(bin, publishArgs(f, prefix, really)); stats.files++ }
        catch (e) { stats.failures++; log(`!! upload ${relative(GAZETTEER, f)}: ${e instanceof Error ? e.message.split('\n')[0] : e}`) }
      }
    })
    return chain
  }
  return { publish, stats, enabled: !!prefix, really, done: () => chain }
}
