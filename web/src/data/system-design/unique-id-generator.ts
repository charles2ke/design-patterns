import type { SystemDesignQuestion } from '../../types/system-design';

export const uniqueIdGenerator: SystemDesignQuestion = {
  slug: 'unique-id-generator',
  title: 'Design a unique ID generator (Snowflake-style)',
  difficulty: 'Easy',
  companies: ['Netflix'],
  prompt:
    'Design the ID generator that services in several regions use to mint primary keys for customer signups, orders and messages. IDs must be 64-bit integers that sort roughly by creation time and stay unique forever: across restarts, deploys, region failovers and misbehaving clocks. Minting cannot depend on a central bottleneck or a network call per ID. Plan for a platform-wide peak of 1 million IDs per second.',
  signals: [
    'Compares auto-increment, ticket servers, UUIDv4, UUIDv7 and Snowflake on size, ordering, coordination and failure behavior before choosing.',
    'Derives the bit layout from requirements: 41 bits of milliseconds for ≈ 70 years, worker bits for the process count, sequence bits for bursts.',
    'Assigns and recycles worker IDs with leases, and knows two live holders of one worker ID mint duplicates no matter how good the clocks are.',
    'Distrusts clocks: handles backward steps, sequence exhaustion and restarts so no (time, worker, sequence) triple is reused, and fails closed when unsure.',
  ],
  requirements: {
    functional: [
      'Mint a unique, positive 64-bit integer ID in process for any service in any region, with no network call per ID.',
      'IDs from one worker strictly increase; IDs from different workers sort by creation time to within clock skew.',
      'Mint batches of up to 4,096 IDs through a regional ID service for scripts, backfills and languages without the library.',
      'Decode any ID into its timestamp, region, worker and sequence for debugging and time-range queries.',
    ],
    nonFunctional: [
      'Zero duplicates, ever: uniqueness survives restarts, deploys, failovers and clock steps, and the generator fails closed rather than risk one.',
      'Throughput: 1M IDs/s at platform peak and 450k IDs/s in the busiest region, with no per-ID coordination.',
      'Latency: an in-process mint is a clock read plus integer math; the batch API answers within 5 ms at p99 inside a region.',
      'Availability: 99.99% per region; an etcd outage shorter than 15 s is invisible to callers.',
      'Fit: IDs stay positive in a signed 64-bit BIGINT for ≈ 69.7 years from a 2026-01-01 epoch and travel as strings in JSON.',
    ],
    outOfScope: [
      'Secret or unguessable tokens such as session IDs, reset links and public share codes; those need CSPRNG randomness.',
      'Gap-free, strictly consecutive numbering such as legally required invoice sequences.',
      'Choosing the databases and sharding schemes of the services that store these IDs.',
    ],
  },
  estimates: [
    'Per worker: 12 sequence bits = 4,096 IDs per ms × 1,000 ≈ 4.1M IDs/s, so one worker could carry the whole 1M IDs/s platform peak; sequence space is never the bottleneck.',
    'Lifetime: 2^41 ms = 2,199,023,255,552 ms ÷ (1,000 × 86,400 × 365.25) ≈ 69.7 years, so a 2026-01-01 epoch lasts until 2095-09-07.',
    'Workers: 10 bits = 1,024, and 2 region bits leave 256 per region. The busiest region runs ≈ 180 minting pods (450k ÷ 180 = 2,500 IDs/s each) and a 25% deploy surge needs 225, so worker IDs are the scarce resource.',
    'Storage: (16 − 8) bytes × 1 billion rows = 8 GB saved per copy of the key versus a UUID. InnoDB repeats the primary key in every secondary index, so a table with 3 of them saves 4 × 8 = 32 GB.',
    'JavaScript: Number.MAX_SAFE_INTEGER is 2^53 − 1, and IDs pass it once the offset reaches 2^53 ÷ 2^22 = 2^31 ms ≈ 24.9 days, so every ID after 2026-01-25 must travel as a JSON string.',
    'Coordination: ≤ 256 leases ÷ 10 s ≈ 26 etcd keepalives/s per region against 450k IDs/s minted, so etcd load grows with processes, never with IDs.',
  ],
  api: `Library: the primary path, in process, no network hop
    const clockUncertaintyMs = () => clockMonitor.errorBoundMsOrInfinity()
    const gen = new Snowflake({ workerId: 45, leaseValid, highWaterMarkMs, clockUncertaintyMs })
  leaseValid = () => !closing && performance.now() - lastRenewalSentAt < 30_000
  gen.nextId()      -> 122285031313035264n   (bigint)
                       throws ClockMovedBackwardsError (back > 5 ms), ClockUncertaintyError
                       (uncertainty > 50 ms), or lease lapsed
  toJsonId(id)      -> "122285031313035264"  (JSON always carries a string)
  fromJsonId(text)  -> bigint; RangeError for "", " 7", "0x7", "007" or >= 2^63 -> HTTP 400

POST /v1/ids:batch          regional ID service, for scripts and other languages
{ "count": 500 }            1..4096 per call
-> 200 OK  { "ids": ["122285031314083840", "122285031314083841", "..."] }
-> 400 Bad Request (count missing or outside 1..4096)
-> 503 Service Unavailable, Retry-After: 1  (clock unsafe, clock moved back > 5 ms, or lease lapsed)
No idempotency key: a retried call mints fresh IDs; unused IDs are harmless gaps.

GET /v1/ids/{id}            decode, for debugging and support tools
-> 200 OK  { "timestamp": "2026-12-04T10:37:03.411Z", "region": "us-east",
             "workerId": 45, "sequence": 0 }
-> 400 Bad Request (not a canonical decimal string, or above 2^63 - 1)`,
  dataModel: `ID: signed 64-bit BIGINT; bit 63 stays 0, so IDs are never negative in any language
  bits 62..22  41  ms since EPOCH = 2026-01-01T00:00:00Z (lasts until 2095-09-07)
  bits 21..12  10  worker = region * 256 + node
  bits 11..0   12  sequence within the ms, 0..4095
  id = (ms - EPOCH) << 22 | worker << 12 | sequence

Region slots (fixed in code, never reassigned)
  us-east 0: workers 0..255   us-west 1: 256..511   eu-west 2: 512..767   3: spare

etcd keys (one 5-node cluster per region; a region only claims its own slot)
  /idgen/<region>/workers/<n>  value: pod name; attached to a 30 s lease, renewed every 10 s
  /idgen/<region>/hwm/<n>      value: last ms used; no lease
  claim:   txn if create_revision(workers/<n>) == 0
             then put workers/<n> with the lease, delete hwm/<n> with prev_kv
  release: txn if create_revision(workers/<n>) == my claim revision
             then put hwm/<n> = lastTimestampMs, delete workers/<n>; then revoke the lease
  So a hwm that exists at claim time always comes from a clean release.

Tables that use the IDs (example)
  orders
    order_id     BIGINT     primary key; its uniqueness check is the last line of defense
    customer_id  BIGINT     not null, also a Snowflake ID
    created_at   timestamp  not null; redundant with the ID but readable
  Time range: order_id >= (t0 - EPOCH) << 22 AND order_id < (t1 - EPOCH) << 22
  Shard by hash(order_id), never by its low bits: the sequence restarts at 0 every ms`,
  architecture: {
    diagram: `  Product services in us-east           Scripts, backfills and
  (signup, orders, messages)            jobs in other languages
          |                                       |
          | nextId() in process                   | POST /v1/ids:batch
          v                                       v
  +-----------------------------+     +---------------------------+
  | Service pod                 |     | ID service pod            |
  | Snowflake library           |     | same library, own worker  |
  | worker 45, lastMs, sequence |     | returns string IDs        |
  +---+--------------------+----+     +-------------+-------------+
      |                    |                        |
      | INSERT, BIGINT PK  | claim, renew every     | claim, renew,
      v                    | 10 s, release + hwm    | release
  +----------------+       v                        v
  | Service DB     |   +--------------------------------------------+
  | orders, users  |   | etcd, 5 nodes, us-east only                |
  +----------------+   | /idgen/us-east/workers/<n>   30 s lease    |
                       | /idgen/us-east/hwm/<n>       last ms used  |
                       +--------------------------------------------+

  Every host: chrony with smeared time servers only, steps only at boot;
  trusted clock monitor supplies a conservative error bound before each wall-clock read
  us-west (region 1) and eu-west (region 2) run the same stack`,
    flow: [
      'Claim: at startup a pod picks a free number in its region’s slot and runs an etcd txn that creates /idgen/<region>/workers/<n> on a 30 s lease and deletes that worker’s high-water mark, returning the old value.',
      'Warm-up: the host must have a valid conservative clock-error estimate of at most 50 ms. If a high-water mark came back, the generator starts above it; if not, the number is new or its last holder crashed, so the pod waits out the 1 s clock-skew allowance first. It renews the lease every 10 s, retrying failures every second.',
      'Mint: a service calls nextId() in process. The library reads the clock, takes the next sequence number or the next millisecond, confirms the lease is still valid and packs time, worker and sequence into a bigint.',
      'Store: the service inserts the row with the ID as its BIGINT primary key and returns the ID to clients as a decimal string.',
      'Batch: scripts and other languages call POST /v1/ids:batch on the regional ID service, which runs the same library under its own worker IDs and returns up to 4,096 IDs per call.',
      'Release: on clean shutdown the pod stops minting, then a txn that checks it still owns the worker key writes its last-used ms as the high-water mark and deletes the key, freeing the number at once.',
    ],
  },
  deepDives: [
    {
      heading: 'Choosing an ID scheme',
      points: [
        'A database auto-increment is compact and ordered, but every insert funnels through one writer, minting stops when that primary fails, sharding or merging databases breaks it, and it leaks volume: order 1,000,482 tells a competitor roughly how many orders exist.',
        'Ticket servers centralize the counter: Flickr’s 2010 design ran REPLACE INTO plus LAST_INSERT_ID() on two MySQL servers, one with auto-increment-increment 2 and offset 1, the other with offset 2. Leasing blocks of 1,000 IDs per call cuts round trips, but then IDs lose time order across app servers.',
        'UUIDv4 needs no coordination: 122 random bits put the odds of any collision among 1B IDs at about 1 in 10^19. But it costs 16 bytes, and random keys land all over a B-tree, so inserts touch cold pages and split them everywhere.',
        'UUIDv7 (RFC 9562, 2024) puts a 48-bit Unix-millisecond timestamp ahead of the random bits, which restores insert locality, and PostgreSQL 18 ships a uuidv7() function. It is still 128 bits and does not fit the BIGINT columns and 64-bit APIs many services already have.',
        'Snowflake packs time, worker and sequence into 64 bits: minted locally with no per-ID coordination, roughly time-ordered and BIGINT-sized. The price is managing worker IDs and distrusting clocks, the subject of the next three dives.',
      ],
    },
    {
      heading: 'Bit layout and capacity',
      points: [
        'We use sign bit 0, 41 bits of milliseconds since 2026-01-01, 10 worker bits and 12 sequence bits. Twitter’s 2010 Snowflake had the same 41/10/12 budget, splitting the worker field into 5 datacenter and 5 worker bits under a November 2010 epoch.',
        'Two region bits come out of the worker field: worker = region × 256 + node. Regions mint from disjoint ranges, so they never coordinate, not even during a failover, when the surviving region simply mints more IDs under its own bits.',
        'Other budgets exist. Instagram’s 2011 scheme ran inside each PostgreSQL shard with 41 time bits, a 13-bit logical shard ID and a 10-bit sequence; that uses all 64 bits, so a signed bigint turns negative after 2^40 ms ≈ 34.8 years. Sonyflake defaults to 39 bits of 10 ms units (≈ 174 years), 8 sequence bits and 16 machine bits.',
        'Fix the split before launch, because changing it later means a new format version. Twelve worker bits and ten sequence bits would allow 4,096 workers at 1.02M IDs/s each; we keep more sequence headroom because worker IDs come from leases, not hardware.',
        'IDs are k-sorted, not totally ordered: within one millisecond, worker 46 always sorts after worker 45, and clock skew between hosts reorders events by up to the skew. Use ID order for pagination and rough time ranges, never as proof that one event happened before another.',
      ],
    },
    {
      heading: 'Assigning worker IDs safely',
      points: [
        'Each pod claims a free number in its region’s slot with an etcd txn that succeeds only if /idgen/<region>/workers/<n> does not exist yet, attaching the key to a 30 s lease that it renews every 10 s. If the pod dies, etcd deletes the key when the lease expires.',
        'A holder that cannot renew must stop before anyone else can claim its number. The library treats the lease as lapsed 30 s after it sent its last successful renewal, measured on the monotonic clock; etcd cannot expire the lease any earlier, so a partitioned or paused pod stops first.',
        'On clean shutdown the pod stops minting, then a txn that checks it still owns the key writes its last-used ms to /idgen/<region>/hwm/<n> and deletes the worker key. The next claim deletes and returns that mark, and the new holder starts above it.',
        'After a crash there is no mark, because the previous claim consumed it. The old holder stopped before its lease expired, so the new holder only waits out the worst clock offset between the two hosts: each host must provide a conservative clock-error estimate no greater than 50 ms, and the new holder waits 1 s. The two healthy hosts can differ by at most 100 ms, within that quarantine.',
        'Kubernetes StatefulSet ordinals are the simpler static option and keep at most one pod per identity, but force-deleting a pod on an unreachable node can break that guarantee. Either way, two live holders of one worker ID mint duplicates almost at once, so the BIGINT primary key’s uniqueness check is the last line of defense.',
      ],
    },
    {
      heading: 'Clocks, leap seconds and restarts',
      points: [
        'Wall clocks step after an NTP correction, a VM migration or an operator fixing the date. Twitter’s 2010 Snowflake refused to mint while its clock was behind its last timestamp and advised running NTP so that it never steps back; chrony’s common makestep 1.0 3 steps only during the first three updates, then slews.',
        'The clock monitor supplies a fresh, conservative absolute error bound, checked before every wall-clock read; it returns Infinity when its measurement is missing or stale. Missing, invalid or >50 ms uncertainty throws ClockUncertaintyError and fails readiness; a forward jump therefore cannot mint future timestamps merely because a skew alert fired.',
        'Our backward policy: a regression of up to 5 ms keeps minting on the last-used millisecond and spends its remaining sequence numbers, waiting only if they run out. A larger regression throws ClockMovedBackwardsError, so the pod fails readiness and pages instead of reusing time.',
        'Leap seconds: smear them rather than step. Google’s public NTP spreads a leap second linearly over 24 hours, noon to noon UTC, so its clocks are up to ≈ 0.5 s off UTC at the leap. A host flipping between smeared and unsmeared servers trips the regression check, so the fleet never mixes the two.',
        'Sequence exhaustion: the 4,097th ID in one millisecond waits for the next one. Borrowing future milliseconds would hide the stall, but a restart that reads the real clock could reissue them. The sample spins for the wait, which a server would replace with a short sleep so it doesn’t block Node’s event loop.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'ID format',
      choice: '64-bit Snowflake over 128-bit UUIDv7',
      rationale:
        'Half the bytes in every index, and it fits existing BIGINT columns and 64-bit APIs. We give up coordination-free minting: Snowflake needs worker leases and clock discipline, while UUIDv7 needs neither.',
    },
    {
      decision: 'Where minting runs',
      choice: 'Embedded library; a regional ID service only for other callers',
      rationale:
        'No network hop or shared outage on the hot path. We give up central control: every language needs a correct port, and every minting process consumes one of its region’s 256 worker IDs.',
    },
    {
      decision: 'Clock regression policy',
      choice: 'Absorb up to 5 ms backward; fail closed above 50 ms uncertainty',
      rationale:
        'Routine NTP corrections cause no errors, and unbounded forward jumps cannot mint IDs. We accept that a host with a broken or unmonitored clock returns 503s until it is drained and fixed.',
    },
    {
      decision: 'Worker ID assignment',
      choice: 'etcd leases with a 30 s TTL instead of static config',
      rationale:
        'Pods come and go, and hand-edited config drifts into duplicates; leases recycle numbers automatically. We give up minting through long etcd outages, because a pod stops 30 s after its last renewal.',
    },
    {
      decision: 'JSON representation',
      choice: 'Decimal strings, never JSON numbers',
      rationale:
        'Every ID after the first ≈ 25 days is above 2^53 − 1, so a JavaScript JSON parser can silently round it; Twitter added id_str in 2010 for this reason. Clients treat IDs as opaque, because text order breaks when IDs grow from 18 to 19 digits in 2033.',
    },
  ],
  failureModes: [
    'Duplicate worker ID (a split brain, a force-deleted StatefulSet pod, a copied config): two processes mint identical IDs. Inserts into one table fail with duplicate-key errors, which page; leases that stop before expiry prevent it, and an audit matches etcd holders to running pods.',
    'Clock moves too far or its error estimate is unavailable: nextId throws ClockUncertaintyError above 50 ms (or ClockMovedBackwardsError for a regression beyond 5 ms), and the pod fails readiness before minting. This prevents a crashed holder’s forward-dated IDs from being reused after its lease and the 1 s reassignment quarantine.',
    'Sequence exhaustion in a burst (a 4,096-ID batch, a backfill loop): each extra 4,096 IDs costs a wait of up to 1 ms, so 1M IDs on one worker take ≥ 244 ms (1,000,000 ÷ 4,096 ≈ 244.1). A wait-count metric reveals hot workers; spread big jobs across ID service pods.',
    'etcd outage: renewals fail, and 30 s after each pod’s last successful renewal the region stops minting, failing signups and orders. Renewals every 10 s, retried every second, hide outages under 15 s; a 5-node cluster survives two failed members, and the first failed renewal alerts.',
    'A JavaScript client parses IDs as numbers: 122285031313035264 and 122285031313035265 become the same double, printed as 122285031313035260, which the server decodes as worker 44, sequence 4,092. Send strings, reject numeric IDs at the API boundary and add a contract test.',
  ],
  code: {
    label: 'TypeScript: Snowflake IDs with bigint packing, a bounded clock-regression policy and strict JSON string IDs',
    language: 'TypeScript',
    code: `// 64-bit ID: sign bit 0 | 41-bit ms since EPOCH_MS | 10-bit worker | 12-bit sequence.
// Worker = region * 256 + node, leased from the region's etcd, so regions never collide.
export const EPOCH_MS = Date.UTC(2026, 0, 1); // fixed forever: every decoder depends on it
export const LAST_MS = EPOCH_MS + 2 ** 41 - 1; // 2095-09-07T15:47:35.551Z
export const MAX_WORKER_ID = 1023;
export const MAX_SEQUENCE = 4095;
export const MAX_BACKWARD_MS = 5; // absorbs small NTP corrections; larger steps fail closed
export const MAX_CLOCK_UNCERTAINTY_MS = 50; // must be covered by the host's trusted clock monitor
export const MAX_POLLS = 1_000_000; // bounds the spin so a frozen clock cannot hang the caller
const TIME_SHIFT = 22n;
const WORKER_SHIFT = 12n;

export class ClockMovedBackwardsError extends Error {
  readonly backwardMs: number;
  constructor(backwardMs: number) {
    super(\`Clock moved backwards by \${backwardMs} ms; refusing to mint IDs\`);
    this.name = 'ClockMovedBackwardsError';
    this.backwardMs = backwardMs;
  }
}

export class ClockUncertaintyError extends Error {
  readonly uncertaintyMs: number;
  constructor(uncertaintyMs: number) {
    super(\`Clock uncertainty \${uncertaintyMs} ms exceeds the safe bound; refusing to mint IDs\`);
    this.name = 'ClockUncertaintyError';
    this.uncertaintyMs = uncertaintyMs;
  }
}

export interface SnowflakeOptions {
  workerId: number;
  now?: () => number; // wall-clock ms (Date.now); injected for tests
  clockUncertaintyMs: () => number; // fresh trusted bound; Infinity when missing or stale; checked on every read
  leaseValid?: () => boolean; // false once the worker ID lease may have expired
  highWaterMarkMs?: number; // last ms used by the previous holder of this worker ID
}

function isIntIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export class Snowflake {
  private readonly workerBits: bigint;
  private readonly now: () => number;
  private readonly clockUncertaintyMs: () => number;
  private readonly leaseValid: () => boolean;
  // Node runs this single-threaded; a multithreaded port must update both fields under a lock.
  private lastMs: number;
  private sequence = MAX_SEQUENCE; // so the high-water-mark ms counts as fully used

  constructor(opts: SnowflakeOptions) {
    const { workerId, highWaterMarkMs: hwm = EPOCH_MS - 1 } = opts; // default: nothing used yet
    if (!isIntIn(workerId, 0, MAX_WORKER_ID)) throw new RangeError(\`Bad workerId \${workerId}\`);
    if (!isIntIn(hwm, EPOCH_MS - 1, LAST_MS)) throw new RangeError(\`Bad highWaterMarkMs \${hwm}\`);
    this.workerBits = BigInt(workerId) << WORKER_SHIFT;
    this.now = opts.now ?? Date.now;
    this.clockUncertaintyMs = opts.clockUncertaintyMs;
    this.leaseValid = opts.leaseValid ?? (() => true);
    this.lastMs = hwm;
  }

  /** Shutdown: make leaseValid() return false, write this to etcd, then revoke the lease. */
  get lastTimestampMs(): number {
    return this.lastMs;
  }

  nextId(): bigint {
    let ms = Math.max(this.read(), this.lastMs); // a tolerated regression stays on lastMs
    let seq = ms === this.lastMs ? this.sequence + 1 : 0;
    // Never borrow a future ms on exhaustion: a restart reading the real clock could reuse it.
    if (seq > MAX_SEQUENCE) [ms, seq] = [this.waitPast(ms), 0];
    // Checked after the clock read: a pause past here only delays an ID stamped under the lease.
    if (!this.leaseValid()) throw new Error('Worker ID lease lapsed; refusing to mint IDs');
    this.lastMs = ms; // commit only after every check, so a throw changes nothing
    this.sequence = seq;
    return (BigInt(ms - EPOCH_MS) << TIME_SHIFT) | this.workerBits | BigInt(seq);
  }

  private read(): number {
    const uncertaintyMs = this.clockUncertaintyMs();
    if (
      !Number.isFinite(uncertaintyMs) ||
      uncertaintyMs < 0 ||
      uncertaintyMs > MAX_CLOCK_UNCERTAINTY_MS
    ) {
      throw new ClockUncertaintyError(uncertaintyMs);
    }
    const ms = this.now();
    if (!isIntIn(ms, EPOCH_MS, LAST_MS)) throw new RangeError(\`Clock reading \${ms} out of range\`);
    if (this.lastMs - ms > MAX_BACKWARD_MS) {
      throw new ClockMovedBackwardsError(this.lastMs - ms); // fail closed: pod unready, page
    }
    return ms;
  }

  // Spinning (normally < 1 ms) blocks Node's event loop; a service would sleep or park instead.
  private waitPast(ms: number): number {
    for (let i = 0; i < MAX_POLLS; i++) {
      const t = this.read();
      if (t > ms) return t;
    }
    throw new Error(\`Clock stuck at \${ms} ms after \${MAX_POLLS} reads\`);
  }
}

function checkId(id: bigint): bigint {
  if (id < 0n || id >= 1n << 63n) throw new RangeError('ID must be in [0, 2^63 - 1]');
  return id;
}

export function parseId(id: bigint): { timestampMs: number; workerId: number; sequence: number } {
  checkId(id);
  return {
    timestampMs: EPOCH_MS + Number(id >> TIME_SHIFT),
    workerId: Number((id >> WORKER_SHIFT) & BigInt(MAX_WORKER_ID)),
    sequence: Number(id & BigInt(MAX_SEQUENCE)),
  };
}

/** IDs pass Number.MAX_SAFE_INTEGER 2^31 ms (~24.9 days) after the epoch, so JSON uses strings. */
export function toJsonId(id: bigint): string {
  return checkId(id).toString();
}

/** Canonical decimal only: BigInt() alone would accept '', ' 7', '0x7', '+7' and '007'. */
export function fromJsonId(text: string): bigint {
  if (!/^(?:0|[1-9][0-9]{0,18})$/.test(text)) throw new RangeError('ID must be a decimal string');
  return checkId(BigInt(text));
}`,
  },
  followUps: [
    {
      question: 'How would you expose IDs publicly without leaking creation time or volume?',
      answer:
        'A Snowflake ID reveals when it was minted, and sampled worker and sequence fields hint at fleet size and traffic. Give each record a random public token (128 bits from a CSPRNG, uniquely indexed) that maps to the internal ID, or encrypt the 63 value bits with FF1 from NIST SP 800-38G (radix 2) to get another value below 2^63. Neither is authorization, and a permutation key is hard to rotate.',
    },
    {
      question: 'How do IDs stay unique across regions, including during a failover?',
      answer:
        'Region bits make it structural: us-east owns workers 0–255, us-west 256–511 and eu-west 512–767, and each region claims numbers only from its own etcd. During a failover the surviving region must fit the extra load into its own 256 numbers, with bigger pods or the ID service, and must never borrow the failed region’s range: that region may only be partitioned and still minting.',
    },
    {
      question: 'How would you migrate an existing auto-increment table to Snowflake IDs?',
      answer:
        'Widen INT to BIGINT with an online schema change and make every API return IDs as strings first. Then switch inserts to Snowflake IDs: a day after the epoch they already exceed 3 × 10^14, far above old values, so keys stay unique and ordered. Then drop AUTO_INCREMENT: MySQL moves its counter past explicit inserts, so a stray default insert would land in the Snowflake range.',
    },
  ],
};
