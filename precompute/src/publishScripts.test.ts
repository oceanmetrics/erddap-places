// the catalog's two publishing scripts (catalog/publish_places.sh, catalog/integrate_erin_layers.sh), run for real
// against fakes: a fake om-publish that records each call (the pattern of oceanmetrics/indicators
// tests/test_publish_scripts.py), a fake curl that serves the "published" root files, and fake rashid, git, duckdb,
// portolan and aws. Only the upload step runs (--upload-only) on a fixture catalog (GAZETTEER_DIR), so nothing in the
// checkout changes and nothing leaves the machine.
//
// regression (2026-12 S3 retirement): the scripts wrote to the S3 bucket with the AWS CLI and `portolan push`. they
// now read the storage host and publish only through om-publish.sh, as a DRY RUN unless --really.
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REPO } from './paths'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const ERIN = ['boem_wind_leases', 'boem_wind_planning_rescinded', 'boem_ocs_planning', 'boem_program_11_draft', 'boem_pacific_og_leases', 'noaa_aoa_socal']
const child = (slug: string) => ({ rel: 'child', href: `./${slug}/collection.json`, type: 'application/json', title: slug })
const row = (version: string, updated: string) => ({ current_version: version, updated, asset_count: 2, total_size_bytes: 10 })

/** a sandbox: fake tools first on PATH, a fixture catalog, and the "published" root files the fake curl serves. */
function sandbox(localSlugs: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'publish-scripts-')))
  dirs.push(root)
  const bin = join(root, 'bin'), gaz = join(root, 'gazetteer'), store = join(root, 'store'), log = join(root, 'calls.jsonl')
  for (const d of [bin, gaz, store, join(root, 'home')]) mkdirSync(d)
  const tool = (name: string, body: string) => { writeFileSync(join(bin, name), `#!${process.execPath}\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  const record = (name: string) => `require('fs').appendFileSync(process.env.CALLS, JSON.stringify(['${name}', ...process.argv.slice(2)]) + '\\n')`
  // om-publish: records its arguments, and the content of a single file it is given (the merged root files)
  tool('om-publish', `${record('om-publish')}
const fs = require('fs'), a = process.argv.slice(2), src = a[a.length - 2]
if (fs.existsSync(src) && fs.statSync(src).isFile()) fs.copyFileSync(src, process.env.SENT + '/' + (a.includes('--as') ? a[a.indexOf('--as') + 1] : require('path').basename(src)))`)
  // curl: `-o <file> <url>` copies the published file of that name; anything else prints a status line
  tool('curl', `${record('curl')}
const fs = require('fs'), a = process.argv.slice(2), o = a.indexOf('-o'), url = a[a.length - 1]
if (o < 0) { console.log('HTTP/2 200'); process.exit(0) }
const f = process.env.STORE + '/' + url.split('/').pop()
if (!fs.existsSync(f)) { console.error('curl: (22) 404'); process.exit(22) }
fs.copyFileSync(f, a[o + 1])`)
  for (const t of ['rashid', 'git', 'duckdb', 'portolan', 'aws', 'Rscript', 'uv', 'rclone']) tool(t, record(t))
  // the local catalog: the root files and one folder per collection of this checkout
  writeFileSync(join(gaz, 'catalog.json'), JSON.stringify({ type: 'Catalog', links: [{ rel: 'root', href: './catalog.json' }, ...localSlugs.map(child)] }))
  writeFileSync(join(gaz, 'versions.json'), JSON.stringify({ updated: '2026-12-01T00:00:00+00:00',
    collections: Object.fromEntries(localSlugs.map((s) => [s, row('2.1.0', '2026-12-01T00:00:00+00:00')])) }))
  for (const s of localSlugs) { mkdirSync(join(gaz, s)); writeFileSync(join(gaz, s, 'collection.json'), '{}') }
  // what is published: the other publisher's collections (oceanmetrics/places), and an older places row
  writeFileSync(join(store, 'catalog.json'), JSON.stringify({ type: 'Catalog', links: [{ rel: 'root', href: './catalog.json' }, child('noaa_efh'), child('mr_eez')] }))
  writeFileSync(join(store, 'versions.json'), JSON.stringify({ updated: '2026-11-30T00:00:00+00:00',
    collections: { noaa_efh: row('1.0.0', '2026-11-30T00:00:00+00:00'), places: row('2.0.0', '2026-10-20T00:00:00+00:00') } }))
  mkdirSync(join(root, 'sent'))
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin:${process.env.PATH ?? ''}`, HOME: join(root, 'home'), TMPDIR: root,
    CALLS: log, STORE: store, SENT: join(root, 'sent'), GAZETTEER_DIR: gaz, OM_PUBLISH: join(bin, 'om-publish'),
    // a second lock on the door: were the fake git ever not the one found, the real one has no repository to act on
    GIT_DIR: join(root, 'no-such-repo'), GIT_WORK_TREE: root,
  }
  const run = (script: string, args: string[], over: Record<string, string | undefined> = {}) => {
    const e: Record<string, string> = { ...env }
    for (const [k, v] of Object.entries(over)) { if (v === undefined) delete e[k]; else e[k] = v }
    const r = spawnSync('bash', [join(REPO, 'catalog', script), ...args], { env: e, encoding: 'utf8', cwd: root })
    const calls: string[][] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    return { status: r.status, out: r.stdout + r.stderr, calls, of: (t: string) => calls.filter((c) => c[0] === t).map((c) => c.slice(1)) }
  }
  const sent = (name: string) => JSON.parse(readFileSync(join(root, 'sent', name), 'utf8'))
  return { root, gaz, run, sent }
}

/** the positional arguments of an om-publish call (options and their values dropped): [local, prefix] */
const target = (call: string[]) => {
  const pos: string[] = []
  for (let i = 0; i < call.length; i++) {
    if (['--exclude', '--include', '--last', '--as', '--type', '--cache-control'].includes(call[i])) i++
    else if (!call[i].startsWith('--')) pos.push(call[i])
  }
  return pos
}
const STORE_CLI = ['aws', 'rclone', 'portolan']

describe('catalog/publish_places.sh (the upload step)', () => {
  it('is a dry run by default: the collection, then the two merged root files, all through om-publish --dry-run', () => {
    const s = sandbox(['places', 'erddap'])
    const r = s.run('publish_places.sh', ['9.9.9', '--upload-only'])
    expect(r.status, r.out).toBe(0)
    const pub = r.of('om-publish')
    expect(pub.map(target)).toEqual([[join(s.gaz, 'places'), 'gazetteer/places'],
                                     [expect.stringMatching(/\/catalog\.json$/), 'gazetteer'],
                                     [expect.stringMatching(/\/versions\.json$/), 'gazetteer']])
    expect(pub.every((c) => c[0] === '--dry-run')).toBe(true)
    expect(pub.flat()).not.toContain('--really')
    expect(pub.flat().some((a) => a.startsWith('--delete'))).toBe(false)
    // the collection: local bookkeeping and the other publisher's h3/ left out, collection.json after the data
    expect(pub[0]).toEqual(['--dry-run', '--exclude', '.portolan/*', '--exclude', 'h3/*', '--exclude', '.gitignore',
                            '--last', 'versions.json', '--last', 'collection.json', join(s.gaz, 'places'), 'gazetteer/places'])
    expect(pub[1].slice(0, 3)).toEqual(['--dry-run', '--as', 'catalog.json'])
    expect(pub[2].slice(0, 3)).toEqual(['--dry-run', '--as', 'versions.json'])
    // the root files are read from the storage host, and no store CLI runs
    expect(r.of('curl').map((c) => c[c.length - 1])).toEqual(['https://storage.oceanmetrics.io/gazetteer/catalog.json',
                                                              'https://storage.oceanmetrics.io/gazetteer/versions.json'])
    expect(r.calls.filter((c) => STORE_CLI.includes(c[0]))).toEqual([])
    expect(r.of('rashid')).toHaveLength(1)                       // the gate still runs first
    expect(r.calls[0][0]).toBe('rashid')
    expect(r.out).toMatch(/dry run: nothing was uploaded/)
    expect(r.out).not.toMatch(/^published:/m)
  })

  it('keeps the other publisher\'s collections in the root files and changes only the places link and row', () => {
    const s = sandbox(['places', 'erddap'])
    expect(s.run('publish_places.sh', ['9.9.9', '--upload-only']).status).toBe(0)
    const cat = s.sent('catalog.json')
    expect(cat.links.filter((l: any) => l.rel === 'child').map((l: any) => l.href))
      .toEqual(['./noaa_efh/collection.json', './mr_eez/collection.json', './places/collection.json'])   // not ./erddap: only places is this script's
    const ver = s.sent('versions.json')
    expect(Object.keys(ver.collections).sort()).toEqual(['noaa_efh', 'places'])
    expect(ver.collections.places.current_version).toBe('2.1.0')
    expect(ver.collections.noaa_efh.current_version).toBe('1.0.0')
    expect(ver.updated).toBe('2026-12-01T00:00:00+00:00')
  })

  it('uploads only with --really, and says where it published', () => {
    const s = sandbox(['places'])
    const r = s.run('publish_places.sh', ['9.9.9', '--upload-only', '--really'])
    expect(r.status, r.out).toBe(0)
    expect(r.of('om-publish').map((c) => c[0])).toEqual(['--really', '--really', '--really'])
    expect(r.out).toMatch(/^published: https:\/\/storage\.oceanmetrics\.io\/gazetteer\/places\/collection\.json$/m)
    expect(r.calls.filter((c) => STORE_CLI.includes(c[0]))).toEqual([])
  })

  it('--no-upload publishes nothing; a preview host is read when OM_STORAGE_BASE names one', () => {
    const s = sandbox(['places'])
    const none = s.run('publish_places.sh', ['9.9.9', '--upload-only', '--no-upload'])
    expect(none.status, none.out).toBe(0)
    expect(none.of('om-publish')).toEqual([])
    expect(none.of('curl')).toEqual([])
    const s2 = sandbox(['places'])
    const r = s2.run('publish_places.sh', ['9.9.9', '--upload-only'], { OM_STORAGE_BASE: 'https://preview.example/' })
    expect(r.of('curl').map((c) => c[c.length - 1])[0]).toBe('https://preview.example/gazetteer/catalog.json')
  })

  it('stops before any upload when the publisher is missing, or when a published root file cannot be read', () => {
    const s = sandbox(['places'])
    const r = s.run('publish_places.sh', ['9.9.9', '--upload-only', '--really'], { OM_PUBLISH: undefined })
    expect(r.status).not.toBe(0)
    expect(r.out).toMatch(/om-publish\.sh not found \(set OM_PUBLISH/)
    expect(r.of('om-publish')).toEqual([])
    const s2 = sandbox(['places'])
    rmSync(join(s2.root, 'store', 'catalog.json'))
    const r2 = s2.run('publish_places.sh', ['9.9.9', '--upload-only', '--really'])
    expect(r2.status).not.toBe(0)
    expect(r2.out).toMatch(/cannot read https:\/\/storage\.oceanmetrics\.io\/gazetteer\/catalog\.json/)
    expect(r2.of('om-publish')).toEqual([])                      // never a root file merged into nothing
  })
})

describe('catalog/integrate_erin_layers.sh (the upload step)', () => {
  it('is a dry run by default: six collections and the merged root files, and no verify, commit or push', () => {
    const s = sandbox(ERIN)
    const r = s.run('integrate_erin_layers.sh', ['--upload-only'])
    expect(r.status, r.out).toBe(0)
    const pub = r.of('om-publish')
    expect(pub.map(target).map((t) => t[1])).toEqual([...ERIN.map((x) => `gazetteer/${x}`), 'gazetteer', 'gazetteer'])
    expect(pub.every((c) => c[0] === '--dry-run')).toBe(true)
    expect(pub.flat().some((a) => a.startsWith('--delete'))).toBe(false)
    expect(r.of('git')).toEqual([])
    expect(r.of('duckdb')).toEqual([])
    expect(r.calls.filter((c) => STORE_CLI.includes(c[0]))).toEqual([])
    expect(r.out).toMatch(/dry run: nothing was uploaded, verified, committed or pushed/)
    // the published root files keep the other publisher's rows and gain the six
    expect(s.sent('catalog.json').links.filter((l: any) => l.rel === 'child').map((l: any) => l.href))
      .toEqual(['./noaa_efh/collection.json', './mr_eez/collection.json', ...ERIN.map((x) => `./${x}/collection.json`)])
    expect(Object.keys(s.sent('versions.json').collections).sort()).toEqual([...ERIN, 'noaa_efh', 'places'].sort())
    expect(s.sent('versions.json').collections.places.current_version).toBe('2.0.0')        // not this script's: untouched
  })

  it('uploads, verifies on the storage host, commits and pushes only with --really', () => {
    const s = sandbox(ERIN)
    const r = s.run('integrate_erin_layers.sh', ['--upload-only', '--really'])
    expect(r.status, r.out).toBe(0)
    expect(r.of('om-publish').every((c) => c[0] === '--really')).toBe(true)
    expect(r.of('om-publish')).toHaveLength(8)
    expect(r.of('git').map((c) => c[0])).toEqual(['add', 'commit', 'push'])       // the fake git: nothing is committed
    const urls = r.of('curl').map((c) => c[c.length - 1])
    expect(urls.every((u) => u.startsWith('https://storage.oceanmetrics.io/gazetteer/'))).toBe(true)
    expect(r.of('duckdb')[0].join(' ')).toContain("read_parquet('https://storage.oceanmetrics.io/gazetteer/boem_wind_leases/places.parquet')")
    expect(r.calls.filter((c) => STORE_CLI.includes(c[0]))).toEqual([])
  })

  it('--no-upload publishes nothing and pushes nothing, even with --really', () => {
    const s = sandbox(ERIN)
    const r = s.run('integrate_erin_layers.sh', ['--upload-only', '--no-upload', '--really'])
    expect(r.status, r.out).toBe(0)
    expect(r.of('om-publish')).toEqual([])
    expect(r.of('git')).toEqual([])
  })
})
