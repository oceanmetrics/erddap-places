// where the published files are: THE one place in this repo's TypeScript (app and precompute) that names a storage
// host. no imports, so any module (the hash codec, the help texts, the precompute) can take the base from here.
//
// the AWS S3 bucket the same objects were first published to is frozen, then deleted (2026-12): nothing may request
// it. src/lib/noS3.test.ts fails when any other executed file names the S3 host or bucket, or spells the storage host
// instead of importing it.

/**
 * THE storage base of the app and of the precompute (which imports it): the published catalog on the Ocean Metrics
 * storage host (trailing slash). every read goes here: the host is a Cloudflare Worker over R2 that answers range
 * requests with 206 and `Access-Control-Allow-Origin: *` on the first hop (checked 2026-12-03 with
 * `curl -I -H 'Origin: http://localhost:5179' -H 'Range: bytes=0-99'`), so nothing reads the AWS S3 bucket any more
 * (it is frozen, then deleted).
 */
export const GAZETTEER_BASE = 'https://storage.oceanmetrics.io/gazetteer/'
/** the storage host itself (`https://storage.oceanmetrics.io`): a bucket key appended to it is the object's URL. */
export const STORAGE_ORIGIN = new URL(GAZETTEER_BASE).origin

// the two spellings the same objects had on AWS S3 until the 2026-12 cutover: path-style
// (`s3.us-east-1.amazonaws.com/oceanmetrics.io-public/<key>`, also `s3.amazonaws.com` and `s3-<region>`) and
// virtual-host (`oceanmetrics.io-public.s3[.<region>].amazonaws.com/<key>`), and the CLI's `s3://oceanmetrics.io-public/<key>`.
// they are matched ONLY to be rebased (toStorageUrl): a URL of this shape is never requested
const LEGACY_S3 = [
  /^https?:\/\/s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com\/oceanmetrics\.io-public\//i,
  /^https?:\/\/oceanmetrics\.io-public\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com\//i,
  /^s3:\/\/oceanmetrics\.io-public\//i,
]
/**
 * A URL read out of published data or an old permalink (a manifest row, a STAC href, the Then vs Now `data=` root),
 * moved from the retired S3 bucket to the storage host: same key, same object. Anything else is returned unchanged
 * (a relative href, another host, the storage host itself), so it is safe to apply to every URL that came from data.
 */
export function toStorageUrl(url: string): string {
  for (const re of LEGACY_S3) if (re.test(url)) return `${STORAGE_ORIGIN}/${url.replace(re, '')}`
  return url
}
