// regression (2026-12 S3 retirement): the AWS bucket is read-only, then deleted. no executed file of this repo may
// name the S3 host or bucket or call `aws s3` (ALLOW lists the exceptions with their reasons), and the storage host is
// spelled in one file per language (STORAGE_OWNERS). the precompute runs the same scan (precompute/src/noS3.test.ts).
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ALLOW, REPO, S3_NAMES, STORAGE_HOST, STORAGE_OWNERS, STORAGE_SCOPE, isComment, isExecuted, scan, show, trackedFiles } from './__fixtures__/noS3'

describe('no executed code names S3', () => {
  const files = trackedFiles()

  it('reads the repo: the app, the precompute, the catalog scripts and the workflows are all in the scan', () => {
    const scanned = files.filter(isExecuted)
    for (const f of ['app/src/lib/gazetteer.ts', 'app/src/App.svelte', 'app/vite.config.ts', 'precompute/src/publish.ts',
                     'catalog/publish_places.sh', 'catalog/integrate_erin_layers.sh', 'catalog/build_then_now.py',
                     '.github/workflows/stats.yml', '.github/workflows/pages.yml', '.github/workflows/obis-h3.yml'])
      expect(scanned, f).toContain(f)
    // tests, fixtures and documentation are not executed code
    for (const f of ['app/src/lib/gazetteerIndex.test.ts', 'app/src/lib/__fixtures__/gazetteer/layers.json', 'catalog/README.md', 'CLAUDE.md'])
      expect(scanned, f).not.toContain(f)
  })

  it('the pattern knows every spelling, and not the R2 bucket or the storage host', () => {
    for (const s of ['https://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/gazetteer/', 'https://oceanmetrics.io-public.s3.amazonaws.com/x',
                     's3://some-bucket/key', 'aws s3 sync a b', 'aws  s3 cp a b', 'aws s3api list-objects-v2', 'OCEANMETRICS.IO-PUBLIC',
                     "await exec('aws', cpArgs(f, prefix))", 'spawnSync("aws", ["s3", "cp"])', 'execFile(`aws`, args)'])
      expect(S3_NAMES.test(s), s).toBe(true)
    for (const s of ['https://storage.oceanmetrics.io/gazetteer/', 'oceanmetrics-io-public-enam', 'draws3://x', 'laws s3', 'the AWS S3 bucket is retired', "exec('awsome', [])", "await exec(p, publishArgs(f, prefix, really))"])
      expect(S3_NAMES.test(s), s).toBe(false)
  })

  it('finds a planted S3 URL in an executed file, and skips it in a test file and in an allowed file', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'nos3-'))
    try {
      const line = "const u = 'https://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/gazetteer/'\n"
      for (const f of ['a.ts', 'a.test.ts', 'ok.ts', 'README.md']) fs.writeFileSync(path.join(dir, f), `// first\n${line}`)
      const hits = scan(S3_NAMES, { 'ok.ts': 'allowed for the test' }, ['a.ts', 'a.test.ts', 'ok.ts', 'README.md'], dir)
      expect(hits.map((h) => `${h.file}:${h.line}`)).toEqual(['a.ts:2'])
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('no executed file names the S3 host, the bucket or the aws s3 CLI', () => {
    const hits = scan(S3_NAMES, ALLOW, files)
    expect(hits, `executed code names S3 (read from ${'`'}GAZETTEER_BASE${'`'} / OM_STORAGE_BASE, publish through om-publish.sh):\n${show(hits)}`).toEqual([])
  })

  it('every allow-list entry exists, has a reason and still needs its exemption', () => {
    for (const [file, why] of Object.entries(ALLOW)) {
      expect(fs.existsSync(path.join(REPO, file)), file).toBe(true)
      expect(why.length, file).toBeGreaterThan(20)
      expect(scan(S3_NAMES, {}, [file]).length, `${file} no longer names S3: drop it from ALLOW`).toBeGreaterThan(0)
    }
    expect(Object.keys(ALLOW).length).toBeLessThanOrEqual(2)       // a longer list is a review, not an edit
  })

  it('the storage host is spelled in one file per language: the others import or source it', () => {
    for (const f of Object.keys(STORAGE_OWNERS)) { expect(fs.existsSync(path.join(REPO, f)), f).toBe(true); expect(STORAGE_SCOPE.test(f), f).toBe(true) }
    const code = files.filter((f) => STORAGE_SCOPE.test(f))
    expect(code.length).toBeGreaterThan(60)
    const hits = scan(STORAGE_HOST, STORAGE_OWNERS, code, REPO, isComment)
    expect(hits, `spell the storage host only in ${Object.keys(STORAGE_OWNERS).join(', ')}:\n${show(hits)}`).toEqual([])
  })
})
