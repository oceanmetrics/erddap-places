// the polite side of the precompute, offline: which chunks a run fetches (planChunks), how the units are
// scheduled per server (schedule), and what a per-item upload runs (publish publishArgs, through om-publish.sh).
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { planChunks } from './stats'
import { schedule, hostOf, type Unit } from './schedule'
import { bucketPrefix, isOurs, omPublish, publishArgs, publisher, syncExcludes, ENGINE_FILES, NOT_OURS } from './publish'
import { ENGINE_SERIES } from './targets'
import { readFileSync } from 'node:fs'
import { GAZETTEER } from './paths'

/** a stand-in path for om-publish.sh: the tests never run it (exec is a fake). */
const BIN = '/fake/platform/scripts/om-publish.sh'
/** the bucket key om-publish would write for publishArgs(): `<prefix folder>/<file name>` (the last two arguments). */
const keyIn = (a: string[]) => `${a[a.length - 1]}/${a[a.length - 2].split('/').pop()}`

const win = { start: '2026-01-01', end: '2026-04-17' }

describe('planChunks', () => {
  it('slices the whole window when nothing is done', () => {
    const p = planChunks(win, 90, [])
    expect(p.todo).toEqual([['2026-01-01', '2026-03-31'], ['2026-04-01', '2026-04-17']])
    expect(p.keep).toEqual([])
    expect(p.supersede).toBeNull()
  })
  it("refetches last run's short last chunk to the new end, from its own start", () => {
    const p = planChunks(win, 90, ['2026-01-01_2026-03-31.parquet', '2026-04-01_2026-04-10.parquet'])
    expect(p.keep).toEqual([['2026-01-01', '2026-03-31']])
    expect(p.todo).toEqual([['2026-04-01', '2026-04-17']])
    expect(p.supersede).toBe('2026-04-01_2026-04-10.parquet')
  })
  it('keeps chunks cut at another size: only the gaps are sliced, at the new size', () => {
    // 50-day chunks from the 2 M-value cap; the new cap gives 20-day chunks
    const p = planChunks(win, 20, ['2026-01-01_2026-02-19.parquet', '2026-02-20_2026-04-10.parquet'])
    expect(p.keep).toEqual([['2026-01-01', '2026-02-19'], ['2026-02-20', '2026-04-10']])
    expect(p.todo).toEqual([['2026-04-11', '2026-04-17']])
    expect(p.supersede).toBeNull()                                  // a 50-day chunk is not short at 20 d
  })
  it('fills a hole in the middle (a chunk lost or never fetched)', () => {
    const p = planChunks(win, 30, ['2026-01-01_2026-01-30.parquet', '2026-03-02_2026-03-31.parquet', '2026-04-01_2026-04-17.parquet'])
    expect(p.todo).toEqual([['2026-01-31', '2026-03-01']])
  })
  it('drops files outside the window and files that are not chunks', () => {
    const p = planChunks(win, 90, ['2025-12-01_2025-12-31.parquet', 'notes.parquet', '2026-01-01_2026-04-17.parquet'])
    expect(p.drop).toEqual(['2025-12-01_2025-12-31.parquet', 'notes.parquet'])
    expect(p.todo).toEqual([])
  })
})

// a fake clock: wait() advances it, so rests take no real time. It yields to the other lanes first, as a
// real timer does: a lane that is not waiting runs before the shared clock moves on
function clock() {
  let t = 0
  const wait = async (ms: number) => { await new Promise((r) => setTimeout(r, 0)); t += ms }
  return { now: () => t, wait, at: () => t }
}
const u = (key: string, host: string): Unit => ({ key, host })

describe('schedule', () => {
  it('rests a failing server and moves on to its next place; the other server never waits', async () => {
    const c = clock(), order: string[] = []
    let flaky = 0
    const res = await schedule([u('a1', 'pacioos'), u('a2', 'pacioos'), u('b1', 'cmems'), u('b2', 'cmems')], {
      ...c, restMs: [600_000], log: () => {},
      run: async (x) => {
        order.push(`${x.key}@${c.at() / 60_000}`)
        if (x.key === 'a1' && flaky++ === 0) throw new Error('fetch failed')
        return 'done'
      },
    })
    // a1 fails at t=0, the pacioos lane rests 10 min, a2 runs, then a1 again; cmems ran at t=0 throughout
    expect(order).toEqual(['a1@0', 'b1@0', 'b2@0', 'a2@10', 'a1@10'])
    expect(res.done.map((x) => x.key).sort()).toEqual(['a1', 'a2', 'b1', 'b2'])
    expect(res.failed).toEqual([])
  })
  it('keeps a unit that progresses before it fails going until the deadline, after the shortest rest', async () => {
    const c = clock(), at: number[] = []
    let left = 10                                                   // chunks to fetch; each try finishes 2, then a 503
    const res = await schedule([u('pmnm', 'pacioos')], {
      ...c, restMs: [10, 30, 60].map((m) => m * 60_000), maxAttempts: 2, log: () => {},
      run: async (_x, _a, progress) => {
        at.push(c.at() / 60_000)
        for (let i = 0; i < 2 && left; i++) { left--; progress() }
        if (left) throw new Error('503 Service Unavailable')
        return 'done'
      },
    })
    expect(at).toEqual([0, 10, 20, 30, 40])                         // 5 tries (> maxAttempts), 10 min apart: no back-off growth
    expect(res.done.map((x) => x.key)).toEqual(['pmnm'])
    expect(res.failed).toEqual([])
  })
  it('gives a unit up after MAX_ATTEMPTS tries in a row with no progress, counted from its last progress', async () => {
    const c = clock()
    let n = 0
    const res = await schedule([u('a1', 'h')], {
      ...c, restMs: [60_000], maxAttempts: 2, log: () => {},
      run: async (_x, _a, progress) => { if (n++ === 1) progress(); throw new Error('fetch failed') },
    })
    expect(n).toBe(4)                                               // no progress, progress (resets), no progress, no progress
    expect(res.failed.map((f) => f.unit.key)).toEqual(['a1'])
  })
  it('still stops a progressing unit at the deadline (deferred, not failed)', async () => {
    const c = clock()
    const res = await schedule([u('a1', 'h')], {
      ...c, deadline: 35 * 60_000, restMs: [10 * 60_000], maxAttempts: 2, log: () => {},
      run: async (_x, _a, progress) => { progress(); throw new Error('503') },
    })
    expect(c.at()).toBe(35 * 60_000)
    expect(res.deferred.map((x) => x.key)).toEqual(['a1'])
    expect(res.failed).toEqual([])
  })
  it('backs off longer after consecutive failures, and gives a unit up after MAX_ATTEMPTS', async () => {
    const c = clock(), at: number[] = []
    const res = await schedule([u('a1', 'h'), u('a2', 'h')], {
      ...c, restMs: [10, 30, 60].map((m) => m * 60_000), maxAttempts: 2, log: () => {},
      run: async () => { at.push(c.at() / 60_000); throw new Error('503 Service Unavailable') },
    })
    expect(at).toEqual([0, 10, 40, 100])                            // rests 10, 30, 60 between the four tries
    expect(res.failed.map((f) => [f.unit.key, f.error])).toEqual([['a1', '503 Service Unavailable'], ['a2', '503 Service Unavailable']])
  })
  it('hands the last error of a given-up unit to the caller, so the run can tell an outage from an error', async () => {
    const boom = new Error('503 Service Unavailable')
    const res = await schedule([u('a1', 'h')], { ...clock(), restMs: [1], maxAttempts: 1, log: () => {}, run: async () => { throw boom } })
    expect(res.failed[0].cause).toBe(boom)
  })
  it('starts nothing after the deadline: the rest is deferred, as is a unit stopped mid-way', async () => {
    const c = clock()
    const res = await schedule([u('a1', 'h'), u('a2', 'h'), u('a3', 'h')], {
      ...c, deadline: 60_000, log: () => {},
      run: async (x) => { await c.wait(45_000); return x.key === 'a2' ? 'deferred' : 'done' },
    })
    expect(res.done.map((x) => x.key)).toEqual(['a1'])
    expect(res.deferred.map((x) => x.key)).toEqual(['a2', 'a3'])
  })
  it('never rests past the deadline', async () => {
    const c = clock()
    const res = await schedule([u('a1', 'h'), u('a2', 'h')], {
      ...c, deadline: 5 * 60_000, restMs: [60 * 60_000], log: () => {},
      run: async () => { throw new Error('fetch failed') },
    })
    expect(c.at()).toBe(5 * 60_000)
    expect(res.deferred.map((x) => x.key).sort()).toEqual(['a1', 'a2'])
  })
  it('lanes are servers', () => {
    expect(hostOf('https://pae-paha.pacioos.hawaii.edu/erddap')).toBe('pae-paha.pacioos.hawaii.edu')
  })
})

describe('publish', () => {
  // 2026-12 (S3 retirement): a file is handed to the one publisher of the bucket (om-publish.sh <file> <prefix>), which
  // keeps the file's name, takes the content type from the extension, and is a dry run unless --really
  it('hands a file to om-publish with the folder of its key under the prefix, colon and all; a dry run by default', () => {
    const f = join(GAZETTEER, 'places', 'NMS:FKNMS.parquet')
    expect(publishArgs(f, 'gazetteer/')).toEqual(['--dry-run', f, 'gazetteer/places'])
    expect(publishArgs(f, 'gazetteer', true)).toEqual(['--really', f, 'gazetteer/places'])
    const deep = join(GAZETTEER, 'stats', 'a_series', 'x', 'NMS:CINMS.provenance.json')
    expect(publishArgs(deep, '/gazetteer', true)).toEqual(['--really', deep, 'gazetteer/stats/a_series/x'])
    expect(publishArgs(join(GAZETTEER, 'AGENTS.md'), 'gazetteer')).toEqual(['--dry-run', join(GAZETTEER, 'AGENTS.md'), 'gazetteer'])
    // nothing of a store's CLI is left in the arguments
    expect(publishArgs(f, 'gazetteer', true).join(' ')).not.toMatch(/s3|aws|--delete|--content-type/)
  })
  it('refuses a URL as the prefix (the setting was the S3 URL until 2026-12) and an empty one', () => {
    for (const bad of ['s3://oceanmetrics.io-public/gazetteer', 'https://storage.oceanmetrics.io/gazetteer', 'r2:bucket/gazetteer'])
      expect(() => bucketPrefix(bad), bad).toThrow(/a bucket prefix such as "gazetteer", not a URL/)
    expect(() => bucketPrefix('/')).toThrow(/the bucket root is not a prefix/)
    expect(bucketPrefix('/gazetteer/')).toBe('gazetteer')
    // a publisher that cannot work says so before any item is computed
    expect(() => publisher('s3://oceanmetrics.io-public/gazetteer', async () => {}, () => {}, { bin: BIN })).toThrow(/not a URL/)
  })
  it('finds the publisher: OM_PUBLISH, else a platform checkout beside the repo or under ~/Github; a missing one stops', () => {
    expect(omPublish({ OM_PUBLISH: '/x/om-publish.sh' }, () => true)).toBe('/x/om-publish.sh')
    expect(() => omPublish({ OM_PUBLISH: '/x/om-publish.sh' }, () => false)).toThrow(/om-publish\.sh not found \(\/x\/om-publish\.sh\): set OM_PUBLISH/)
    const beside = omPublish({}, (p) => p.endsWith(join('platform', 'scripts', 'om-publish.sh')))
    expect(beside).toBe(join(GAZETTEER, '..', '..', '..', 'platform', 'scripts', 'om-publish.sh'))
    expect(() => omPublish({}, () => false)).toThrow(/set OM_PUBLISH to oceanmetrics\/platform scripts\/om-publish\.sh/)
  })
  it('is a dry run unless told to upload: --really only with the option (PRECOMPUTE_PUBLISH_REALLY=1 in the workflow)', async () => {
    const calls: string[][] = []
    const exec = async (cmd: string, a: string[]) => { calls.push([cmd, ...a]) }
    const f = join(GAZETTEER, 'erddap', 'x', 'collection.json')
    const dry = publisher('gazetteer', exec, () => {}, { bin: BIN })
    await dry.publish([f])
    const wet = publisher('gazetteer', exec, () => {}, { bin: BIN, really: true })
    await wet.publish([f])
    expect(calls).toEqual([[BIN, '--dry-run', f, 'gazetteer/erddap/x'], [BIN, '--really', f, 'gazetteer/erddap/x']])
    expect([dry.really, wet.really]).toEqual([false, true])
  })
  it('uploads in order, one at a time, and counts a failure without throwing', async () => {
    const calls: string[] = []
    const exec = async (_: string, a: string[]) => { calls.push(a[1].split('/').pop()!); if (a[1].endsWith('bad.json')) throw new Error('AccessDenied') }
    const p = publisher('gazetteer', exec, () => {}, { bin: BIN, really: true })
    const at = (f: string) => join(GAZETTEER, 'erddap', 'x', f)
    void p.publish([at('x.parquet'), at('bad.json')])
    void p.publish([at('collection.json')])
    await p.done()
    expect(calls).toEqual(['x.parquet', 'bad.json', 'collection.json'])
    expect(p.stats).toEqual({ files: 2, failures: 1, skipped: 0 })
  })
  // 2026-10-24 (ledger week 1, week 6): a series the one engine owns (targets.ts ENGINE_SERIES: dhw_5km CRW_SST and
  // CRW_BAA so far; oceanmetrics/indicators requests.yml) is never written from here, neither its files nor its STAC
  // Items under stats/items/ (the daily job fetches the published Items and its publish would put them back:
  // regression, the engine's dhw_5km Items); the other stats series are still this repo's until the engine takes them
  it('NOT_OURS is every engine series\' directory and Item prefix', () => {
    // week 1: dhw_5km; week 6, series by series (oceanmetrics/indicators scripts/parity_units.tsv)
    expect(ENGINE_SERIES.slice(0, 3)).toEqual([['dhw_5km', 'CRW_SST'], ['dhw_5km', 'CRW_BAA'],
                                               ['IMERG_monthly_global_precip', 'precipitation']])
    expect(NOT_OURS).toEqual([...ENGINE_SERIES.flatMap(([d, v]) => [`stats/${d}/${v}/`, `stats/items/${d}_${v}_`]),
                              ...ENGINE_FILES])
    expect(NOT_OURS.slice(0, 2)).toEqual(['stats/dhw_5km/CRW_SST/', 'stats/items/dhw_5km_CRW_SST_'])
    expect(syncExcludes()).toEqual([...ENGINE_SERIES.flatMap(([d, v]) => [`${d}/${v}/*`, `items/${d}_${v}_*`]),
                                    'collection.json*', 'stats.thumb.png*'])
    expect(syncExcludes()).toContain('items/IMERG_monthly_global_precip_precipitation_*')
  })
  // 2026-10-24: stats/collection.json (and its thumbnail) is the engine's: indicators' daily job rebuilds it from the
  // Items (om-extract stats-collection); stac.ts still writes a local one, which must never reach the bucket
  it('never uploads stats/collection.json or its thumbnail, the engine\'s since 2026-10-24', async () => {
    expect(ENGINE_FILES).toEqual(['stats/collection.json', 'stats/stats.thumb.png'])
    const calls: string[] = []
    const p = publisher('gazetteer', async (_: string, a: string[]) => { calls.push(keyIn(a)) }, () => {}, { bin: BIN, really: true })
    const st = (f: string) => join(GAZETTEER, 'stats', f)
    void p.publish([st('stats.thumb.png'), st('collection.json'), join(GAZETTEER, 'erddap', 'x', 'collection.json')])
    await p.done()
    expect(calls).toEqual(['gazetteer/erddap/x/collection.json'])
    expect(p.stats).toEqual({ files: 1, failures: 0, skipped: 2 })
    expect(isOurs('stats/collection.json')).toBe(false)
    expect(isOurs('stats/stats.thumb.png')).toBe(false)
    expect(() => publishArgs(st('collection.json'), 'gazetteer')).toThrow(/the engine's/)
    expect(syncExcludes()).toContain('collection.json*')
  })
  it('never uploads an engine series\' file or Item and still uploads another stats key', async () => {
    const calls: string[] = []
    const logs: string[] = []
    const p = publisher('gazetteer', async (_: string, a: string[]) => { calls.push(keyIn(a)) }, (s) => logs.push(s), { bin: BIN, really: true })
    const st = (f: string) => join(GAZETTEER, 'stats', f)
    void p.publish([st('dhw_5km/CRW_SST/NMS:CINMS.parquet'), st('dhw_5km/CRW_BAA/NMS:CINMS.provenance.json'),
                    st('items/dhw_5km_CRW_SST_NMS-CINMS.json'), st('items/dhw_5km_CRW_BAA_NMS-PMNM.json'),
                    st('IMERG_monthly_global_precip/precipitation/NMS:CINMS.parquet'),
                    st('items/IMERG_monthly_global_precip_precipitation_NMS-CINMS.json'),
                    st('a_series/x/NMS:CINMS.parquet'), st('b_series/y/NMS:CINMS.parquet'),
                    st('items/a_series_x_NMS-CINMS.json'), st('collection.json')])
    void p.publish([join(GAZETTEER, 'erddap', 'dhw_5km', 'collection.json')])
    await p.done()
    expect(calls).toEqual(['gazetteer/stats/a_series/x/NMS:CINMS.parquet',
                           'gazetteer/stats/b_series/y/NMS:CINMS.parquet',
                           'gazetteer/stats/items/a_series_x_NMS-CINMS.json',
                           'gazetteer/erddap/dhw_5km/collection.json'])
    expect(calls.some((c) => c.includes('dhw_5km_') || c.includes('/stats/dhw_5km/'))).toBe(false)
    expect(calls.some((c) => c.includes('IMERG'))).toBe(false)
    expect(p.stats).toEqual({ files: 4, failures: 0, skipped: 7 })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^not uploading 7 file\(s\) of the engine's series \(dhw_5km\/CRW_SST, dhw_5km\/CRW_BAA, IMERG_monthly_global_precip\/precipitation/)
    expect(() => publishArgs(st('dhw_5km/CRW_SST/x.parquet'), 'gazetteer')).toThrow(/the engine's/)
    expect(() => publishArgs(st('items/dhw_5km_CRW_BAA_NMS-CINMS.json'), 'gazetteer')).toThrow(/the engine's/)
    expect(keyIn(publishArgs(st('a_series/x/x.parquet'), 'gazetteer'))).toBe('gazetteer/stats/a_series/x/x.parquet')
    expect(isOurs('stats/dhw_5km/CRW_BAA/x.parquet')).toBe(false)
    expect(isOurs('stats/dhw_5km/CRW_BAA')).toBe(false)
    expect(isOurs('stats/items/dhw_5km_CRW_SST_NMS-CINMS.json')).toBe(false)
    expect(isOurs('stats/IMERG_monthly_global_precip/precipitation/NMS:CINMS.parquet')).toBe(false)
    expect(isOurs('stats/items/IMERG_monthly_global_precip_precipitation_NMS-CINMS.json')).toBe(false)
    expect(isOurs('stats/dhw_5km_other/x.parquet')).toBe(true)
    expect(isOurs('stats/items/x.json')).toBe(true)
    expect(isOurs('stats/collection.json')).toBe(false)       // the engine's since 2026-10-24 (ENGINE_FILES)
    expect(isOurs('stats/a_series/x/x.parquet')).toBe(true)
    expect(isOurs('places/places.parquet')).toBe(true)
  })
  // 2026-12 (S3 retirement): the workflow reads what is published through the storage host and writes only through
  // the one publisher (om-publish.sh): no store CLI, no S3 URL, never a delete, the engine's series excluded
  it('stats.yml publishes only through om-publish: never a store CLI or a delete, and nothing of an engine series', () => {
    const wf = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'stats.yml'), 'utf8')
    // the run lines, continuation lines joined, comments dropped
    const lines = wf.replace(/\\\n\s*/g, ' ').split('\n').map((l) => l.replace(/^\s*#.*$/, '').trim()).filter(Boolean)
    expect(lines.filter((l) => /\baws\b|\bs3:\/\/|amazonaws|\brclone\s+(copy|sync|delete|purge|move)\b|--delete\b|\bportolan push\b/.test(l))).toEqual([])
    const cmds = lines.filter((l) => l.startsWith('"$OM_PUBLISH" '))
    expect(cmds).toHaveLength(2)
    let statsPublishes = 0
    for (const c of cmds) {
      expect(c, c).toMatch(/^"\$OM_PUBLISH" "\$PUBLISH_MODE" /)          // a dry run or --really, set once for the step
      // the positional arguments: options and their values dropped
      const [src, dest] = c.replace(/^"\$OM_PUBLISH" "\$PUBLISH_MODE"/, '').replace(/--(exclude|include|last|type|as) \S+/g, '')
        .split(/\s+/).filter((a) => a && a !== '"${excl[@]}"').map((a) => a.replace(/^["']|["']$/g, ''))
      expect(dest, c).toMatch(/^gazetteer\//)
      expect(dest, c).not.toMatch(/^gazetteer\/stats\/(dhw_5km|items)/)
      // the publish of the whole gazetteer/stats prefix must exclude every engine series (the patterns from ci.ts)
      if (dest === 'gazetteer/stats') {
        statsPublishes++
        expect(src).toBe('catalog/gazetteer/stats')
        expect(c, c).toContain('"${excl[@]}"')
        expect(c, c).toContain("--exclude 'outage.json'")
      }
    }
    expect(statsPublishes).toBe(1)
    expect(wf).toContain("done < <(cd precompute && npx tsx src/ci.ts sync-excludes)")
    expect(wf).toContain('excl+=(--exclude "$p")')
    // the per-collection loop skips stats/ (and the Then vs Now folders built on the mini)
    expect(wf).toMatch(/case "\$name" in stats\|rasters\|climatology\|series\) continue ;; esac/)
    expect(wf).toContain('2026-10-24')
    // --really only when the dispatch is not a sync_dry_run; the per-item publisher gets the bucket prefix, not a URL
    expect(wf).toContain("PUBLISH_MODE: ${{ inputs.sync_dry_run && '--dry-run' || '--really' }}")
    expect(wf).toContain("PRECOMPUTE_PUBLISH: ${{ (github.event_name == 'schedule' || inputs.publish) && 'gazetteer' || '' }}")
    expect(wf).toContain("PRECOMPUTE_PUBLISH_REALLY: ${{ (github.event_name == 'schedule' || inputs.publish) && '1' || '' }}")
    // the published Items come through the storage host's listing (ci.ts fetch-items), and the workflow stays off
    expect(wf).toContain('npx tsx src/ci.ts fetch-items')
    expect(wf).not.toMatch(/^\s*schedule:/m)
  })
  it('does nothing without a prefix', async () => {
    const p = publisher('', async () => { throw new Error('should not run') }, () => {})
    await p.publish([join(GAZETTEER, 'stats', 'x.parquet')])
    expect(p.enabled).toBe(false)
  })
})
