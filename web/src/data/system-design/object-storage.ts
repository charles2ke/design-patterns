import type { SystemDesignQuestion } from '../../types/system-design';

export const objectStorage: SystemDesignQuestion = {
  slug: 'object-storage',
  title: 'Design an object storage service (Amazon S3)',
  difficulty: 'Hard',
  companies: ['Google', 'Amazon', 'Microsoft'],
  prompt:
    'Design a regional, multi-tenant object store like Amazon S3. Customers create buckets, PUT, GET (whole or by byte range) and DELETE objects, and LIST them by prefix; big objects use multipart upload, buckets can keep every version, and writes can be conditional. Plan for 40 PB in 100 billion objects (400 KB on average, most far smaller), growing 2 PB a month, with peaks of 300,000 GETs and 15,000 PUTs per second. Losing an availability zone must lose no data.',
  signals: [
    'Separates metadata from data: a key-range index, each range a Raft group, maps keys to versions and placements; storage nodes hold immutable, checksummed extents.',
    'Picks an erasure code that survives losing an AZ (at most m shards per AZ, so k ≤ 2m with three AZs) and explains why RS(10,4) cannot.',
    'Writes data first and commits metadata last, so no reader sees a version without its bytes, retries are safe and failed uploads leave only garbage.',
    'Knows the API contract: versions and delete markers, conditional writes as compare-and-set, and ListObjectsV2 paging with CommonPrefixes in UTF-8 byte order.',
  ],
  requirements: {
    functional: [
      'Create buckets; PUT, GET (whole or a byte range), HEAD and DELETE objects, verifying a checksum end to end on every upload.',
      'LIST keys by prefix, rolling keys that contain a delimiter into CommonPrefixes, in pages of up to 1,000 with a continuation token.',
      'Multipart upload of objects up to 50 TB: up to 10,000 parts sent in parallel and retried independently, then completed or aborted.',
      'Versioning: each PUT adds a version, DELETE adds a delete marker, old versions stay readable by ID, and lifecycle rules expire them.',
      'Conditional writes: If-None-Match: * creates only if no current version exists; If-Match writes only if the ETag still matches.',
    ],
    nonFunctional: [
      'Durability: designed for 11 nines a year per object; losing a whole AZ loses no acknowledged write.',
      'Availability: 99.99% of requests succeed, even through an AZ outage or a bad deploy.',
      'Consistency: strong read-after-write for GET, HEAD and LIST after every PUT and DELETE; conditional writes are atomic.',
      'Latency: p99 time to first byte under 100 ms for GETs up to 1 MB; p99 under 200 ms for PUTs up to 1 MB.',
      'Scale: no per-bucket ceiling; a hot prefix splits until it serves at least 3,500 writes and 11,000 reads per second, answering 503 SlowDown meanwhile.',
    ],
    outOfScope: [
      'Authentication, IAM and bucket policies, and encryption key management.',
      'Cross-region replication, CDN caching and static website hosting.',
      'Archive storage classes with restore delays, plus billing and usage analytics.',
    ],
  },
  estimates: [
    'Writes: ≈ 5,000 PUTs/s on average (a third of the 15,000 peak) × 400 KB = 2 GB/s ≈ 5.2 PB a month. Growth is only 2 PB, so ≈ 3.2 PB a month is overwritten or deleted, which GC must reclaim as fast.',
    'Raw capacity: 40 PB × 1.5 for RS(8,4) = 60 PB, versus 120 PB with 3 replicas. At 16 TB used per 20 TB drive: 60 PB ÷ 16 TB = 3,750 drives, plus 2 PB × 1.5 ÷ 16 TB ≈ 190 more a month.',
    'Metadata: 100B objects × ≈ 500 B (key, version ID, ETag, size, checksum, placement) = 50 TB; × 3 Raft replicas = 150 TB of SSD, in 5,000 ranges of ≈ 10 GB.',
    'Metadata load: (300,000 + 15,000) ops/s ÷ 5,000 ranges ≈ 63 ops/s per range on average, trivial for one Raft group, so skew, not the mean, decides when ranges split.',
    'Disk reads: 3,750 HDDs × ≈ 100 random IOPS = 375,000 IOPS; 300,000 GETs/s would keep them 80% busy, so a flash cache absorbs hot reads. Striping small objects over 8 shards would need 2.4M IOPS.',
    'Bandwidth: 300,000 GETs/s × 400 KB = 120 GB/s ≈ 960 Gbit/s of egress. Peak ingest, 15,000 × 400 KB = 6 GB/s, is up to 18 GB/s of disk writes as 3 replicas, two-thirds crossing AZs; coding later rewrites it at 1.5× (9 GB/s).',
  ],
  api: `PUT /{bucket}/{key}   body <= 5 GB   x-amz-checksum-crc64nvme: <base64>
  If-None-Match: *  |  If-Match: "<etag>"   optional; checked atomically at commit
-> 200 ETag, x-amz-version-id | 400 BadDigest | 412 | 404 (If-Match, nothing current)
-> 409 ConditionalRequestConflict: a concurrent delete won; retry
GET /{bucket}/{key}[?versionId=<id>]   Range: bytes=0-1048575
-> 200 | 206 | 404 (x-amz-delete-marker: true if a marker is current) | 405 (id is a marker)
DELETE /{bucket}/{key}   -> 204, x-amz-version-id of the new delete marker
DELETE /{bucket}/{key}?versionId=<id>   -> 204; that version is gone for good

GET /{bucket}?list-type=2&prefix=logs/&delimiter=/&max-keys=1000
    &continuation-token=<t>&start-after=<key>
-> 200 { Contents: [{ Key, ETag, Size }], CommonPrefixes: [{ Prefix }], KeyCount,
         IsTruncated, NextContinuationToken }   400 InvalidArgument for a bad token
GET /{bucket}?versions&prefix=logs/   -> every version and delete marker

POST /{bucket}/{key}?uploads   -> 200 { UploadId }
PUT /{bucket}/{key}?partNumber=N&uploadId=U   N 1-10000, 5 MiB-5 GiB (last may be smaller)
-> 200 ETag; re-sending part N replaces it
POST /{bucket}/{key}?uploadId=U   { Parts: [{ PartNumber, ETag }] }   If-None-Match: *
-> 200 ETag: "<md5 of part MD5s>-<count>" | 400 InvalidPart, InvalidPartOrder,
   EntityTooSmall | 412 | 409 (start a new upload)
DELETE /{bucket}/{key}?uploadId=U   -> 204; parts are garbage-collected

Any request -> 503 SlowDown while a hot range splits; retry with jittered backoff`,
  dataModel: `Metadata: key ranges over (bucket_id, key); each range is a Raft group, one replica per AZ
versions    one row per version or delete marker
  bucket_id   uint64  -> buckets (name, owner, versioning, lifecycle rules)
  key         bytes   UTF-8, 1-1,024 bytes, ordered by raw bytes
  seq         uint64  per-key commit order, assigned by the range leader
  version_id  string  opaque, unique; returned as x-amz-version-id
  is_marker   bool    delete marker: no data; hides the key from GET and LIST
  etag, size  string, int64
  crc64nvme   uint64  full-object checksum, verified on write and read
  placement   bytes   [(extent_id, offset, length)] or a stripe layout
  created_at, storage_class, user_metadata
  primary key (bucket_id, key, seq DESC): newest version first
current     (bucket_id, key) -> seq of the newest version unless it is a marker;
            same Raft commit as versions; LIST scans only this index
uploads     (bucket_id, key, upload_id) -> parts [(number, etag, size, placement)]
range_map   start key -> (Raft group, replicas, leader hint); cached by front ends

Data: storage nodes keep chunks in a local key-value store (like ShardStore in S3)
extents     extent_id -> state, replica or shard locations, live bytes
  open        append-only, 1 replica in each of 3 AZs; sealed at ~1 GB
  coded       RS(8,4): 8 data + 4 parity shards, 4 per AZ, each on its own rack
  blocks      64 KB; CRC32C over data, extent ID and offset, checked on read and by scrubbers
gc          compact extents under 50% live; free unreferenced bytes after 24 h`,
  architecture: {
    diagram: `          Clients: SDKs, CLI, apps (HTTPS)
                        |
                        v
    +-------------------------------------------+
    | Front ends (stateless, in every AZ):      |
    | auth, throttling, checksums, range lookup |
    +-------+-------------------------+---------+
            |                         |
            | PUT 2: commit (CAS)     | PUT 1: write bytes,
            | GET 1: newest version   |   wait for durable acks
            |                         | GET 2: read the range
            v                         v
+-----------------------+   +-----------------------------------+
| Metadata ranges       |   | Storage nodes   AZ a | AZ b | AZ c |
| (a Raft group each):  |   | open extents: 1 replica per AZ    |
| versions, current     |   | sealed: RS(8,4), 4 shards per AZ  |
| index, uploads        |   | 64 KB blocks with CRC32C          |
+-----------+-----------+   +-----------------+-----------------+
            ^                                 ^
            | split, merge,                   | seal and code,
            | move by load                    | scrub, repair, GC
+-----------+-----------+   +-----------------+-----------------+
|     Range manager     |   | Extent manager, background jobs   |
+-----------------------+   +-----------------------------------+`,
    flow: [
      'PUT: a front end authenticates, finds the key’s range leader in its cached range map and streams the body, computing MD5 and CRC64NVME; a checksum mismatch returns 400 BadDigest before anything commits.',
      'Data first: an object under 4 MB is appended to an open extent with a replica in each AZ; a larger one is cut into RS(8,4) stripes, 4 shards per AZ. Storage nodes ack once the bytes are durable.',
      'Commit: the range leader checks any If-Match or If-None-Match condition and commits the version (placement, ETag, checksum) and its current-index entry through Raft; then the front end returns 200.',
      'GET: the leader, holding a lease, returns the newest version; the front end reads the byte range from one replica or data shard, checks CRCs and, if a shard is slow or bad, decodes from any 8 of 12.',
      'LIST: the leader scans the current-object index from the later of the prefix and the continuation token, rolling keys that contain the delimiter into CommonPrefixes, and crosses into the next range if needed.',
      'Background: open extents are sealed at ≈ 1 GB, coded RS(8,4) and their replicas dropped; scrubbers reread every shard, repair rebuilds lost ones, and GC compacts extents hollowed out by deletes.',
    ],
  },
  deepDives: [
    {
      heading: 'Metadata: key ranges, consensus and splits',
      points: [
        'Keep metadata and bytes apart: the metadata tier maps (bucket, key) to versions and placements; storage nodes hold immutable extents and know nothing of keys. Partition by key range, not hash: LIST by prefix then scans one or a few adjacent ranges in order, where Dynamo-style hashing would hit every node.',
        'Each range is a Raft group of 3 replicas, one per AZ. Writes commit on a majority and the leader serves reads under a lease, so a GET or LIST that starts after a PUT returns sees it: the strong read-after-write consistency S3 has offered for GET, PUT and LIST since December 2020.',
        'Ranges split at ≈ 10 GB or when hot: a range manager tracks request rates, splits a hot range at its load midpoint and moves the halves to idle nodes. S3 documents the visible result: at least 3,500 writes and 11,000 reads per second per partitioned prefix, and 503 SlowDown while it scales.',
      ],
    },
    {
      heading: 'Durability: erasure coding that survives an AZ',
      points: [
        'Three replicas cost 3× and survive any 2 losses. Reed–Solomon RS(k, m) adds m parity shards to k data shards and rebuilds from any k, so RS(8,4) stores 12 ÷ 8 = 1.5× and survives any 4 lost shards.',
        'Placement must survive a whole AZ: with 3 AZs none may hold more than m shards, so k + m ≤ 3m, that is k ≤ 2m. RS(8,4) fits with 4 per AZ, as does RS(6,3); RS(10,4), common inside one data center, cannot: 14 shards over 3 AZs put at least 5 in one. After an AZ loss, RS(8,4) has 8 shards left, zero margin.',
        'Code extents, not objects: coding a 4 KB object into 12 pieces multiplies IOPS and metadata. Objects append to open extents with a replica per AZ; sealed extents are coded in the background and their replicas dropped, the lazy scheme Windows Azure Storage describes (USENIX ATC 2012).',
        'Repair is the price: rebuilding a lost drive that held 16 TB reads 8 × 16 = 128 TB, versus 16 TB with replicas, ≈ 43 minutes at 50 GB/s of spare bandwidth. Local reconstruction codes cut those reads: Azure’s LRC(12,2,2) stores 1.33× and rebuilds a lost data fragment from 6 fragments, not 12 (Huang et al., USENIX ATC 2012).',
      ],
    },
    {
      heading: 'Write path: data first, metadata last',
      points: [
        'The invariant: a version becomes visible only after every byte it references is durable. A PUT writes data, waits for storage acks, then commits metadata; a crash in between leaves unreferenced bytes, never a version pointing at nothing, so readers need no repair logic.',
        'Retries are safe. If the commit never happened, a retry is just a new PUT. If only the response was lost, an unconditional retry adds an identical version, and an If-None-Match: * retry gets 412, which the client resolves by comparing ETags.',
        'Multipart: up to 10,000 parts of 5 MiB–5 GiB (the last may be smaller) are stored independently; completion validates the part list (InvalidPart, InvalidPartOrder, EntityTooSmall) and commits one version. S3 raised its object limit from 5 TB to 50 TB in December 2025, part limits unchanged: 10,000 × 5 GiB ≈ 53.7 TB.',
        'A single PUT’s ETag is the MD5 of its bytes (for plaintext or SSE-S3 objects); a multipart ETag is the MD5 of the binary part MD5s plus "-" and the part count, so it never matches a whole-file MD5. Full-object CRC64NVME checksums fill the gap: CRCs compose, so part CRCs and lengths yield the object’s CRC.',
      ],
    },
    {
      heading: 'Versioning, conditional writes and LIST semantics',
      points: [
        'With versioning on, each PUT appends a version and a DELETE without a version ID appends a delete marker that becomes current: GET returns 404 with x-amz-delete-marker: true and LIST skips the key, yet old versions stay readable by ID. Deleting the marker undeletes the object; lifecycle rules expire old versions and markers.',
        'A conditional write is a compare-and-set the range leader evaluates at commit. If-None-Match: * (S3, August 2024) succeeds only if no current version exists, a current delete marker counting as none; If-Match (November 2024) only if the current ETag matches, else 412, or 404 if none is current. Among racing conditional writes the first to commit wins.',
        'ListObjectsV2: keys in UTF-8 binary order; max-keys defaults to 1,000, also the cap; each CommonPrefix (keys rolled up through the first delimiter after the prefix) counts as one entry only when strictly after the effective StartAfter or continuation-token cursor; IsTruncated plus an opaque NextContinuationToken signal more. StartAfter may be any key, even a missing one.',
        'Pitfalls the sample handles: JavaScript compares strings by UTF-16 code units, which sorts U+FF21 after an emoji where UTF-8 sorts it first; CommonPrefixes at or before the effective StartAfter/continuation cursor are filtered before counting; and a page that ends on a CommonPrefix skips every key under it.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Durability scheme',
      choice: 'RS(8,4) on sealed extents; 3 replicas only while an extent is open',
      rationale:
        'Coding halves raw capacity (60 PB instead of 120 PB) and still survives an AZ loss. The price: 8× repair reads, a background pass that rewrites every byte once, and slower degraded reads; replicas keep small PUTs fast.',
    },
    {
      decision: 'Metadata partitioning',
      choice: 'Key ranges with load-based splits, not hashing',
      rationale:
        'LIST by prefix becomes an ordered scan of one or a few ranges. In exchange, keys that start with a timestamp send every new write to the last range, which no split spreads, and every front end must cache and refresh a range map.',
    },
    {
      decision: 'Consistency',
      choice: 'Strong read-after-write via Raft leaders with leases, synchronous across 3 AZs',
      rationale:
        'Clients read and list their own writes at once, and an acknowledged write survives losing any AZ. Every write pays a cross-AZ round trip, and a leader failover pauses its range for seconds; async copies would be faster but could lose acknowledged writes.',
    },
    {
      decision: 'Small-object layout',
      choice: 'Pack objects into ≈ 1 GB extents, not one file each',
      rationale:
        'No file per object, so a read needs no inode or directory lookups, and coding gets large units; Haystack (OSDI 2010) likewise packs photos into large volume files. Deletes leave holes, though, so GC must copy live data out of sparse extents, spending disk bandwidth.',
    },
  ],
  failureModes: [
    'AZ outage: metadata ranges keep a 2-of-3 majority and elect new leaders in seconds; reads decode from the 8 surviving shards; new writes go to 2 replicas in each healthy AZ. If the AZ is gone for good, repair rebuilds its shards elsewhere, most-degraded stripes first.',
    'Silent corruption (bit rot, misdirected writes): a block’s CRC32C, which also covers its extent ID and offset, fails on read; the front end decodes from other shards and queues a repair. Scrubbers reread every shard on a cycle, catching latent errors before a second fault hits.',
    'Hot range from a busy prefix or a viral object: its leader saturates and p99 rises. The leader sheds load with 503 SlowDown, clients back off with jitter, and the range manager splits it by load and moves the halves; one hot key cannot be split, so a flash cache serves its reads.',
    'PUT that wrote data but failed before the commit: the client sees an error or timeout, no version exists, and a retry writes the data again. GC frees the orphaned bytes after a 24-hour grace; an alarm on orphan volume catches front ends crashing in a loop.',
    'A bug or bad deploy that corrupts data on many nodes, a correlated failure coding cannot fix: deploy one AZ at a time behind canaries, verify checksums end to end, keep old versions, and test storage code against executable models, as S3 does for ShardStore (SOSP 2021).',
  ],
  code: {
    label: 'TypeScript: versioned bucket index with conditional puts, delete markers and ListObjectsV2 paging',
    language: 'TypeScript',
    code: `// Metadata index for one versioned bucket. In production each key range is a Raft group and put
// and delete are one compare-and-set on the range leader, so GET and LIST see acknowledged writes.
import { Buffer } from 'node:buffer';

export interface Version { versionId: string; etag: string | null } // etag null: delete marker
export type Condition = { ifNoneMatch: '*' } | { ifMatch: string };
export type PutResult = { status: 200; versionId: string } | { status: 404 | 412 };
export interface ListPage { contents: { key: string; etag: string }[]; commonPrefixes: string[];
  keyCount: number; isTruncated: boolean; nextContinuationToken?: string }
interface Cursor { after: string; group: boolean } // group: also skip every key under "after"

// S3 lists keys in UTF-8 byte order. JS "<" compares UTF-16 units, so it sorts U+FF21 (UTF-8
// EF BC A1) after an emoji (UTF-16 D83D DE00, UTF-8 F0 9F 98 80): the wrong way round.
export function compareKeys(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// No lone surrogates, so startsWith and indexOf on UTF-16 agree with the same on UTF-8 bytes.
function utf8(s: string, what: string, minBytes = 0, maxBytes = Infinity): string {
  const n = Buffer.byteLength(s, 'utf8');
  if (/\\p{Cs}/u.test(s) || n < minBytes || n > maxBytes) throw new RangeError('invalid ' + what);
  return s;
}

// At or before the cursor, or under its CommonPrefix. Keys sharing a prefix are contiguous in
// byte order, so this holds for a leading run of the sorted keys and binary search applies.
function passed(key: string, c: Cursor): boolean {
  return compareKeys(key, c.after) <= 0 || (c.group && key.startsWith(c.after));
}

// Tokens are opaque to clients (encrypt and MAC them in production); here base64url(flag + key).
function encodeToken(c: Cursor): string {
  return Buffer.from((c.group ? 'P' : 'K') + c.after, 'utf8').toString('base64url');
}
function decodeToken(token: string): Cursor {
  const s = Buffer.from(token, 'base64url').toString('utf8');
  const c = { after: s.slice(1), group: s[0] === 'P' };
  if (/^[KP]/.test(s) && encodeToken(c) === token) return c;
  throw new RangeError('invalid continuation token'); // S3 answers 400 InvalidArgument
}

export class BucketIndex {
  private readonly history = new Map<string, Version[]>(); // per key, oldest first
  private readonly live: string[] = []; // current-object index LIST scans, byte order
  private nextId = 1n; // production version IDs are opaque and unique, not a counter

  versionsOf(key: string): readonly Version[] { return this.history.get(key) ?? []; }

  get(key: string): { versionId: string; etag: string } | undefined {
    const v = this.history.get(key)?.at(-1); // undefined (404) if a delete marker is current
    return v?.etag == null ? undefined : { versionId: v.versionId, etag: v.etag };
  }

  // The check and the append are one atomic step, like the compare-and-set on the range leader.
  put(key: string, etag: string, cond?: Condition): PutResult {
    if (etag === '') throw new RangeError('invalid etag');
    const cur = this.get(utf8(key, 'key', 1, 1024)); // a current delete marker counts as none
    if (cond && 'ifNoneMatch' in cond && cur) return { status: 412 };
    if (cond && 'ifMatch' in cond && cur?.etag !== cond.ifMatch) return { status: cur ? 412 : 404 };
    return { status: 200, versionId: this.append(key, etag) };
  }

  // With versioning on, a DELETE without a version ID always inserts a new delete marker.
  delete(key: string): string { return this.append(utf8(key, 'key', 1, 1024), null); }

  listObjectsV2(req: { prefix?: string; delimiter?: string; startAfter?: string;
    maxKeys?: number; continuationToken?: string } = {}): ListPage {
    const { prefix = '', delimiter = '', startAfter = '', maxKeys = 1000 } = req;
    for (const s of [prefix, delimiter, startAfter]) utf8(s, 'list parameter');
    if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new RangeError('invalid maxKeys');
    const from = req.continuationToken === undefined ? { after: startAfter, group: false }
      : decodeToken(req.continuationToken); // a token lies past StartAfter, so it wins
    let i = this.bound((k) => compareKeys(k, prefix) < 0 || passed(k, from));
    const page: ListPage = { contents: [], commonPrefixes: [], keyCount: 0, isTruncated: false };
    for (let key = this.live[i]; key?.startsWith(prefix); key = this.live[i]) {
      const at = delimiter === '' ? -1 : key.indexOf(delimiter, prefix.length);
      const item = { after: at < 0 ? key : key.slice(0, at + delimiter.length), group: at >= 0 };
      i = this.bound((k) => passed(k, item));
      if (item.group && passed(item.after, from)) continue;
      if (item.group) page.commonPrefixes.push(item.after); // one entry for the whole group
      else page.contents.push({ key, etag: this.get(key)?.etag ?? '' }); // live keys have one
      page.keyCount += 1; // a page never holds more than 1,000 entries
      if (page.keyCount === Math.min(maxKeys, 1000) && this.live[i]?.startsWith(prefix)) {
        return { ...page, isTruncated: true, nextContinuationToken: encodeToken(item) };
      }
    }
    return page;
  }

  private append(key: string, etag: string | null): string {
    const versionId = 'v' + this.nextId++;
    if (!this.history.has(key)) this.history.set(key, []);
    this.history.get(key)?.push({ versionId, etag }); // until lifecycle rules expire versions
    const i = this.bound((k) => compareKeys(k, key) < 0); // same commit as history in production
    const listed = this.live[i] === key;
    if (etag !== null && !listed) this.live.splice(i, 0, key); // O(n) here; a B-tree in production
    if (etag === null && listed) this.live.splice(i, 1);
    return versionId;
  }

  // Index of the first live key for which keep is false; keep must hold for a leading run.
  private bound(keep: (key: string) => boolean): number {
    let [lo, hi] = [0, this.live.length];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const k = this.live[mid];
      [lo, hi] = k !== undefined && keep(k) ? [mid + 1, hi] : [lo, mid];
    }
    return lo;
  }
}`,
  },
  followUps: [
    {
      question: 'Can you get below 1.5× storage overhead?',
      answer:
        'Not if every stripe must survive an AZ loss with 3 AZs: k ≤ 2m caps efficiency at 1.5×. With n AZs the bound is n ÷ (n − 1): 1.33× with 4 AZs, 1.2× with 6, at the cost of wider stripes and costlier repair. Otherwise relax the guarantee, as S3 One Zone-IA keeps data in one AZ, or code across regions: Facebook’s f4 (OSDI 2014) cut its effective replication factor from 2.8 to 2.1 with XOR across data centers.',
    },
    {
      question: 'How would you replicate a bucket to another region?',
      answer:
        'Asynchronously, from a change log: each range appends committed versions and delete markers to a log in the same Raft commit; a replicator copies the bytes, then commits each version under the same version ID in the target region, so retries are idempotent. Alert on lag, the age of the oldest unreplicated commit; synchronous replication would add a cross-region round trip to every PUT.',
    },
    {
      question: 'How would you deliver object-created and object-deleted events reliably?',
      answer:
        'Write each event to an outbox in the same Raft commit as the version, so no committed change is missed and no aborted one is published. A relay per range drains it to a queue at least once; consumers deduplicate on (key, version ID). Order holds only per key: S3’s own notifications are at-least-once, may arrive out of order and carry a sequencer to order events for one key.',
    },
  ],
};
