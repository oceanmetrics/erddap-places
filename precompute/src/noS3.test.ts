// regression (2026-12 S3 retirement): the same repo-wide scan the app runs (app/src/lib/noS3.test.ts), in this suite
// too, because stats.yml runs only the precompute's tests: no executed file of the repo may name the S3 host or bucket
// or call the `aws s3` CLI, outside the short allow-list in app/src/lib/__fixtures__/noS3.ts.
import { describe, expect, it } from 'vitest'
import { ALLOW, REPO, S3_NAMES, STORAGE_HOST, STORAGE_OWNERS, STORAGE_SCOPE, isComment, scan, show, trackedFiles } from '../../app/src/lib/__fixtures__/noS3'

describe('no executed code names S3 (precompute, catalog scripts, workflows)', () => {
  const files = trackedFiles()
  it('scans this package, the catalog scripts and the workflows', () => {
    for (const f of ['precompute/src/publish.ts', 'precompute/src/published.ts', 'precompute/src/ci.ts', 'catalog/storage.sh',
                     'catalog/publish_places.sh', 'catalog/integrate_erin_layers.sh', '.github/workflows/stats.yml'])
      expect(files, f).toContain(f)
  })
  it('none of them names the S3 host, the bucket or the aws s3 CLI', () => {
    const hits = scan(S3_NAMES, ALLOW, files)
    expect(hits, `executed code names S3:\n${show(hits)}`).toEqual([])
  })
  it('the precompute takes the storage host from app/src/lib/storage.ts, the catalog shell from catalog/storage.sh', () => {
    const mine = files.filter((f) => STORAGE_SCOPE.test(f) && !f.startsWith('app/'))
    expect(mine).toContain('precompute/src/request.ts')
    const hits = scan(STORAGE_HOST, STORAGE_OWNERS, mine, REPO, isComment)
    expect(hits, show(hits)).toEqual([])
  })
})
