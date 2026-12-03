// the guard of the 2026-12 S3 retirement, shared by the app's and the precompute's test suites: the AWS bucket the
// gazetteer was first published to is frozen, then deleted, so no code that RUNS may name its host or bucket, or
// call the `aws s3` CLI. every tracked text file of the repo is read, except what is not executed:
//   tests and their fixtures, documentation (*.md, docs/), git bookkeeping, and spikes' recorded results.
// a file that must still name S3 is in ALLOW with the reason; nothing else may.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

/** what names S3: the hosts, the bucket, the CLI's URL scheme and the CLI itself. */
const S3_WHERE = /amazonaws\.com|oceanmetrics\.io-public|\bs3:\/\//i
const S3_CLI   = /\baws\s+s3(api)?\b/                 // the command as typed, lower case: "the AWS S3 bucket" is prose
// the CLI started as a child process, where no line reads `aws s3`: exec('aws', ['s3', 'cp', ...]) (precompute/src/publish.ts until 2026-12)
const S3_SPAWN = /\b(?:exec|execFile|execFileSync|execSync|spawn|spawnSync)\w*\(\s*['"`]aws['"`\s]/
export const S3_NAMES = { test: (line: string) => S3_WHERE.test(line) || S3_CLI.test(line) || S3_SPAWN.test(line) }
/** the storage host, which only the one base file of each language may spell (STORAGE_OWNERS). */
export const STORAGE_HOST = /storage\.oceanmetrics\.io/

/** not executed: tests, fixtures, documentation. */
export const NOT_EXECUTED: RegExp[] = [
  /\.test\.[cm]?[jt]s$/, /(^|\/)tests?\//, /(^|\/)(__fixtures__|fixtures)\//, /(^|\/)test_[^/]+\.py$/, /(^|\/)conftest\.py$/,
  /\.md$/i, /^docs\//, /(^|\/)old\//, /^LICENSE$/,
]
/** binary or generated data, never read as code. */
const NOT_TEXT = /\.(parquet|pmtiles|png|jpe?g|gif|webp|ico|tiff?|woff2?|pdf|zip|gz|wasm|duckdb|fgb)$/i

/** the files that may name S3, each with the reason. Keep it short: an entry is a promise that the file requests nothing there. */
export const ALLOW: Record<string, string> = {
  'app/src/lib/storage.ts':
    'the read-time rebase: the patterns of the old S3 URLs (path-style, virtual-host, s3://) that toStorageUrl() moves to the storage host; matched, never requested',
}

/**
 * the one file per language that spells the storage host: every other TypeScript / Svelte source of the app and the
 * precompute imports it, and every catalog shell script sources it (STORAGE_SCOPE; comment lines are not code).
 */
export const STORAGE_OWNERS: Record<string, string> = {
  'app/src/lib/storage.ts': 'TypeScript (app and precompute): GAZETTEER_BASE, STORAGE_ORIGIN',
  'catalog/storage.sh'    : 'shell (the catalog scripts): OM_STORAGE_BASE, GAZETTEER_URL',
}
/** where the one-owner rule holds. */
export const STORAGE_SCOPE = /^((app|precompute)\/src\/.*\.(ts|svelte)|catalog\/[^/]+\.(sh|ts))$/
/** a line that is only a comment (`//`, `*`, `/*`, `#`, `<!--`). */
export const isComment = (line: string) => /^\s*(\/\/|\*|\/\*|#|<!--)/.test(line)

export interface Hit { file: string; line: number; text: string }

export const isExecuted = (file: string) => !NOT_EXECUTED.some((re) => re.test(file)) && !NOT_TEXT.test(file)

/** every tracked file of the repo (git ls-files), relative to its root with `/`. */
export function trackedFiles(root = REPO): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean)
}

/** the lines of `files` (executed ones only) that match `pattern`, leaving out the files of `allow`. */
export function scan(pattern: { test(line: string): boolean }, allow: Record<string, string>, files: string[] = trackedFiles(), root = REPO,
                     skipLine: (line: string) => boolean = () => false): Hit[] {
  const hits: Hit[] = []
  for (const file of files) {
    if (!isExecuted(file) || file in allow) continue
    let text: string
    try { text = fs.readFileSync(path.join(root, file), 'utf8') } catch { continue }      // deleted in the work tree
    if (text.includes('\u0000')) continue                                                  // binary after all
    text.split('\n').forEach((l, i) => { if (pattern.test(l) && !skipLine(l)) hits.push({ file, line: i + 1, text: l.trim().slice(0, 160) }) })
  }
  return hits
}

export const show = (hits: Hit[]) => hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')
