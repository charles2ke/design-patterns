import type { SystemDesignQuestion } from '../../types/system-design';

export const featureFlags: SystemDesignQuestion = {
  slug: 'feature-flags',
  title: 'Design a feature flag service',
  difficulty: 'Easy',
  companies: ['LinkedIn'],
  prompt:
    'Design a feature flag service for hundreds of backend services and the web and mobile apps. Engineers target users by country, plan or ID, ramp a rollout from 1% to 10%, 50% and 100%, and switch a misbehaving feature off instantly. Flags are checked in hot request paths, ≈ 1M times per second in total, so a check must cost microseconds. Changes must reach every server within 5 s, and a flag-service outage must never take a product down.',
  signals: [
    'Evaluates flags in process from a cached ruleset rather than calling a service per check, and backs this with latency and availability math.',
    'Makes rollouts deterministic and sticky: one exactly specified hash in every SDK, a per-flag salt and ramps that only ever add users.',
    'Keeps products running when the flag service is down: last-known-good rules, code defaults, a bounded startup wait and gap-free versions.',
    'Treats a flag change as a production change: validation, approvals, audit, one-step revert, guarded ramps and removal of stale flags.',
  ],
  requirements: {
    functional: [
      'Create typed flags (boolean, string or number variations), configured separately per environment such as staging and production.',
      'Target users by key and by attribute rules (country, plan, app version), roll out by percentage with sticky assignment, and turn off or revert any flag in one action.',
      'Evaluate flags in backend services through SDKs in several languages; web and mobile apps get values, never rules.',
      'Audit every change, emit exposure events for experiments and report per-flag usage so stale flags can be removed.',
    ],
    nonFunctional: [
      'Latency: a check runs in process in ≤ 3 µs, with no network I/O on the request path.',
      'Propagation: a change, including a kill switch, reaches 99% of running SDKs within 5 s.',
      'Resilience: evaluation survives a control-plane outage, and a process that cannot reach the service still starts within 2 s.',
      'Consistency: at a given ruleset version, every SDK gives a user the same variation; raising a rollout never removes anyone.',
      'Durability: every change is versioned, attributed and kept for 2 years; the management API targets 99.9% availability.',
    ],
    outOfScope: [
      'Experiment analysis (metric pipelines and significance tests); the service only emits exposure events.',
      'User preferences, which belong in a settings service rather than in operator-controlled flags.',
      'Single sign-on and roles for engineers (assume an identity provider) and the management UI.',
    ],
  },
  estimates: [
    'Local checks: 1M evaluations/s × ≤ 3 µs is at most 3 CPU-seconds per second, three cores fleet-wide; per instance, 1M ÷ 5,000 = 200 checks/s, ≤ 0.6 ms of CPU per second.',
    'Remote checks: at ≈ 1 ms per call, a request making 20 sequential checks waits ≈ 20 ms, and the flag service becomes a 1M requests/s dependency of every product.',
    'Ruleset: 2,000 flags × ≈ 1 KB ≈ 2 MB of JSON per environment, small enough for every process to hold; ≈ 300 changes/day is one every 86,400 ÷ 300 = 288 s.',
    'Fan-out: a ≈ 1 KB patch to 5,000 SDKs is 5,000 × 1 KB ≈ 5 MB, versus 5,000 × 2 MB = 10 GB to resend the snapshot, so stream patches and keep snapshots for cold starts.',
    'Cold start: 5,000 instances restarting within 2 minutes pull 10 GB ÷ 120 s ≈ 83 MB/s (≈ 670 Mbps) of snapshots, so serve them from a CDN with jittered retries, not the database.',
    'Exposures: logging every check is 1M/s × 86,400 s = 86.4B events/day; deduplicating per user, flag, variation and day gives 20M daily users × ≈ 10 experiments = 200M/day ≈ 2,300/s, 432× fewer.',
  ],
  api: `Management API (engineers, CI, guardrail monitors; every write is validated and audited)
POST /v1/flags  { "key": "new-checkout", "variations": [false, true] }  -> 201  |  409 (key taken)
PUT  /v1/envs/prod/flags/new-checkout        If-Match: "41"   (per-flag version)
{ "on": true, "offVariation": 0, "targets": [{ "variation": 1, "keys": ["qa-1"] }],
  "rules": [{ "id": "r1", "serve": { "variation": 1 },
              "clauses": [{ "attribute": "plan", "op": "in", "values": ["internal"] }] }],
  "fallthrough": { "rollout": [{ "variation": 1, "weight": 2000 },
                               { "variation": 0, "weight": 8000 }] }, "comment": "ramp to 20%" }
-> 200 { "version": 42, "envVersion": 9184 }
-> 400 (weights must sum to 10000)  |  403 (needs approval)  |  412 (stale If-Match)
POST /v1/envs/prod/flags/new-checkout/revert  { "toVersion": 40 }  -> 200 { "version": 43 }

Server SDKs (per-environment SDK key; served by the CDN and relays, never the database)
GET /sdk/v1/snapshot   If-None-Match: "9183"
-> 200 ETag: "9184" { "envVersion": 9184, "flags": [...] }  |  304 Not Modified
GET /sdk/v1/stream     Accept: text/event-stream   Last-Event-ID: 9184
   id: 9185
   event: patch
   data: { "envVersion": 9185, "key": "new-checkout", "flag": { "version": 43, ... } }

Apps, via the edge evaluator (client-visible flags only; identity comes from the session)
GET /client/v1/flags?appVersion=5.2.0      Authorization: Bearer <session token>
-> 200 { "envVersion": 9185, "values": { "new-checkout": true, "search-ranker": "b" } }`,
  dataModel: `PostgreSQL control plane (~2,000 flags x a few environments; a primary plus a replica)
flags          key text PK ^[a-z0-9-]{1,64}$, never reused (deleted_at keeps a tombstone),
               variations jsonb (one type), owner, temporary bool, expires_on date,
               salt text (random at creation; changing it reshuffles users)
flag_configs   PK (env_id, flag_key); version int (+1 per change, checked by If-Match)
  on bool, off_variation int   on = false serves off_variation to everyone: the kill switch
  targets jsonb                [{ variation, keys }]: individually targeted user keys
  rules jsonb                  ordered [{ id, clauses: [{ attribute, op, values }], serve }]
  fallthrough jsonb            { variation } | { rollout: [{ variation, weight }] }, sum 10000
  client_visible bool          may be returned to web and mobile apps
flag_history   PK (env_id, flag_key, version): config, actor, comment, approval_id, created_at;
               the append-only audit trail and revert source, kept 2 years
environments   id PK, version bigint: +1 per change, under a lock on this row
env_changes    PK (env_id, env_version): flag_key, config jsonb (null = deleted);
               the outbox that relays tail, kept 7 days
flag_usage     PK (env_id, flag_key, day): evaluations, last_seen_at (SDK telemetry)
One transaction per write covers environments, flag_configs, flag_history and env_changes.

Exposures      Kafka -> warehouse: env, flag_key, flag version, variation, reason, user, day`,
  architecture: {
    diagram: ` Engineers, CI, guardrail monitors
        | create, change, revert
        v
 +----------------+   one txn: config,    +-------------------+
 |    Flag API    |   history and the     |    PostgreSQL     |
 | validate, auth |---env_changes row---->|  (control plane)  |
 +----------------+                       +----+---------+----+
                                               |         |
                   tail env_changes in order   |         |
              +--------------------------------+         |
              v                                          v
    +-------------------+                 +----------------------+
    | Relays: SSE       |                 | Snapshot writer ->   |
    | streams + replay  |                 | object store + CDN   |
    +---------+---------+                 +-----------+----------+
              | patches, id = envVersion              | snapshots
              v                                       v
 +---------------------------------------------------------------+
 | Backend services and the edge evaluator: server SDK with an   |
 | in-memory ruleset, evaluated locally in microseconds          |
 +----------+------------------------------------+---------------+
            ^                                    |
            | values of client-visible flags     | exposures, usage
            |                                    v
 +----------+-----------+          +--------------------------------+
 | Web and mobile apps  |          | Event pipeline -> experiments, |
 +----------------------+          | guardrails, stale-flag reports |
                                   +--------------------------------+`,
    flow: [
      'Change: an engineer, CI job or guardrail monitor calls the Flag API, which validates the change, enforces production approvals and commits the config, a history row and the next env_changes row in one transaction.',
      'Fan-out: relays tail env_changes in version order, woken by LISTEN/NOTIFY with a 1 s poll as backstop, and push each change as an SSE patch with the environment version as event ID; a writer publishes snapshots to the CDN.',
      'Startup: a process loads the latest snapshot within 2 s, then opens the stream with Last-Event-ID set to that snapshot’s version, so the relay replays anything newer.',
      'Evaluate: every check runs against the in-memory ruleset in microseconds; web and mobile apps get their user’s values from the edge evaluator, which runs the same SDK.',
      'Telemetry: SDKs batch exposures for experiment flags and per-flag usage counts to the event pipeline, which feeds experiment analysis, guardrail monitors and stale-flag reports.',
    ],
  },
  deepDives: [
    {
      heading: 'Local evaluation in server SDKs',
      points: [
        'Each server SDK holds its environment’s ruleset (≈ 2 MB) in memory and evaluates in a fixed order: off serves the off variation; then individual targets by user key; then rules in order, the first whose clauses all match winning; then the fallthrough.',
        'Each result carries a reason (OFF, TARGET, RULE with its ID, FALLTHROUGH) for debugging. Nothing throws into a request: an unknown or malformed flag, an empty user key or a wrong-typed variation returns the caller’s default with an OpenFeature error code.',
        'A clause on an attribute the context lacks never matches, not even notIn, so country notIn [US] cannot capture users whose country is unknown. Target keys and clause values load into hash maps and sets, so 10,000 targeted keys cost no more than 10.',
      ],
    },
    {
      heading: 'Deterministic, sticky percentage rollouts',
      points: [
        'bucket = the first 4 bytes of SHA-256("flagKey:salt:userKey") as a big-endian unsigned 32-bit integer, mod 10,000: one bucket is 0.01% of users, and every SDK computes the same one with nothing stored. A random per-flag salt keeps the same users from being first into every rollout.',
        'Rollout slices sum to 10,000, and a user gets the slice whose cumulative range holds its bucket. With the on slice first, a ramp from 5% to 20% widens [0, 500) to [0, 2,000), so nobody already enabled is dropped; the UI pins slice order.',
        'Specify the hash down to the UTF-8 encoding, delimiter and byte order, and run shared test vectors in every SDK’s CI. Never use a built-in language hash: Python salts str hashes per process (PYTHONHASHSEED), so users would flip across restarts.',
        'Agreement matters more than the algorithm: LaunchDarkly’s SDKs use SHA-1, Unleash uses MurmurHash and GrowthBook uses FNV-1a. Modulo bias is negligible: 2^32 = 429,496 × 10,000 + 7,296, so 7,296 buckets get one extra hash value, a ≈ 0.0002% skew.',
      ],
    },
    {
      heading: 'Propagation, startup and outages',
      points: [
        'Each write locks its environment’s row, bumps the version and inserts an env_changes row in one transaction, so versions are gap-free and commit in order. A database sequence would not do: its values can commit out of order, and a tailing reader could skip one forever.',
        'Relays push each change over server-sent events, one long-lived HTTP response per SDK, with the environment version as the event ID. A reconnecting SDK sends Last-Event-ID, and the relay replays from its ring of the last 1,000 changes or sends a full snapshot.',
        'The SDK applies a patch only if it carries exactly the next version: duplicates and older versions are ignored and a gap triggers a resync, so its ruleset always equals the control plane at some version and never moves backward.',
        'At startup the SDK waits at most 2 s for a CDN snapshot, then falls back to one baked into the deploy artifact or, failing that, to code defaults while it retries with jittered backoff. If the stream drops, it keeps last-known-good rules and polls the CDN every 30 s.',
      ],
    },
    {
      heading: 'Change safety, audit and flag debt',
      points: [
        'Every change records who, when and why with the full config, so any two versions can be diffed, and production edits can require a second approver. A revert writes an old config as a new version, so history stays append-only.',
        'The Flag API rejects mixed variation types, unknown operators, out-of-range indexes and weights that do not sum to 10,000. SDKs rerun these checks on load: a malformed flag, or one using an operator newer than the SDK, serves code defaults (PARSE_ERROR) instead of failing or guessing.',
        'Guarded ramps: each step (1%, 10%, 50%, 100%) bakes while a monitor compares error rate and p99 latency between users on the new and old variations; a regression past its threshold sets the rollout to 0% and pages the owner.',
        'Flags become debt once fully rolled out. Usage telemetry lists temporary flags past their expiry date, flags serving one variation to everyone for 30 days and flags no SDK evaluated for 30 days; removing one means deleting its code path too.',
        'Never reuse a flag key. The SEC’s 2013 Knight Capital order describes new code that repurposed a flag once used for old "Power Peg" code; one of eight servers missed the deploy, the flag activated Power Peg there, and in 45 minutes the firm lost more than $460 million.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Where flags are evaluated',
      choice: 'In process, by every server SDK',
      rationale:
        'Checks cost microseconds and survive flag-service outages. We give up instant global consistency, and every SDK language must implement identical semantics and hold the ≈ 2 MB ruleset.',
    },
    {
      decision: 'Change delivery',
      choice: 'SSE from relays, with CDN snapshots and polling as fallback',
      rationale:
        'A push reaches SDKs within about a second. Polling every 5 s from 5,000 instances costs 1,000 requests/s and can still use the whole 5 s budget; streaming needs a relay tier and long-lived connections.',
    },
    {
      decision: 'Flags in web and mobile apps',
      choice: 'Server-side evaluation that returns values only',
      rationale:
        'Rules, user lists and unreleased flag names stay private. The cost is a round trip at app start and values that go stale offline, so apps cache the last values and refresh on foreground.',
    },
    {
      decision: 'Consistency model',
      choice: 'Eventual (seconds), with gap-free versions per environment',
      rationale:
        'Strong consistency would need a control-plane read on every check. Each process instead holds an exact prefix of the change history: it may lag by seconds, or longer during an outage, but it always runs a ruleset that really existed.',
    },
    {
      decision: 'Bucketing hash',
      choice: 'SHA-256, first 4 bytes, mod 10,000, with shared test vectors',
      rationale:
        'SHA-256 ships with Go, Java, Python, Node.js and .NET, so SDKs agree without hand-written hash code. MurmurHash or FNV-1a is cheaper but must be ported bit for bit to most languages; built-in language hashes silently break stickiness.',
    },
  ],
  failureModes: [
    'Control plane or database outage: nobody can change flags, but SDKs keep serving last-known-good rules and new processes start from CDN or baked snapshots. Fail over to the replica fast; another incident may need a kill switch.',
    'A bad rule reaches 100%: errors jump for users on the new variation. The guardrail monitor or an engineer reverts to the previous version in one step, which reaches SDKs within seconds; the history shows who changed what.',
    'SDKs disagree on buckets after a new port or an encoding bug, so users flip between variations across services and experiment data is corrupted. Shared test vectors in CI catch it; exposures showing one user in two variations catch the rest.',
    'A flag flips mid-request: a change lands while a request crosses three services, so one sees on and the next off. The entry service evaluates the request’s flags once and passes the values downstream in a header.',
    'Thundering herd: a fleet-wide deploy or relay restart makes thousands of SDKs fetch snapshots and reconnect at once. The CDN absorbs snapshot reads, SDKs reconnect with jittered backoff, and Last-Event-ID replay avoids full snapshots.',
  ],
  code: {
    label: 'TypeScript: SDK-side flag evaluation with deterministic SHA-256 bucketing and a version-ordered ruleset store',
    language: 'TypeScript',
    code: `import { createHash } from 'node:crypto';

export type Value = boolean | string | number;
export const BUCKETS = 10_000; // basis points: one bucket = 0.01% of users
const NAME = /^[a-z0-9-]{1,64}$/; // keys and salts never contain ':', the hash delimiter

// Decoded from snapshot JSON: target keys and clause values become a Map and Sets.
export interface Clause { attribute: string; op: 'in' | 'notIn'; values: ReadonlySet<string> }
export interface Slice { variation: number; weight: number } // weight in basis points
export type Serve = { variation: number } | { rollout: readonly Slice[] };
export interface Rule { id: string; clauses: readonly Clause[]; serve: Serve } // clauses: AND
export interface Flag {
  key: string; version: number; salt: string; on: boolean; offVariation: number;
  variations: readonly Value[]; targets: ReadonlyMap<string, number>; // user key -> variation
  rules: readonly Rule[]; fallthrough: Serve;
}
export interface Context { key: string; attributes: Readonly<Record<string, string>> }
type Reason = 'OFF' | 'TARGET' | 'RULE' | 'FALLTHROUGH';
export interface Outcome { variation: number; reason: Reason; ruleId?: string }
export type ErrorCode = 'PROVIDER_NOT_READY' | 'FLAG_NOT_FOUND' | 'PARSE_ERROR' // OpenFeature
  | 'TYPE_MISMATCH' | 'TARGETING_KEY_MISSING';
export type Detail<V extends Value> = (Outcome & { value: V })
  | { value: V; variation: null; reason: 'ERROR'; error: ErrorCode };

/** SHA-256 of UTF-8 "flagKey:salt:userKey", first 4 bytes as a big-endian uint32, mod 10,000. */
export function bucket(flagKey: string, salt: string, userKey: string): number {
  const input = flagKey + ':' + salt + ':' + userKey;
  return createHash('sha256').update(input, 'utf8').digest().readUInt32BE(0) % BUCKETS;
}

/** The Flag API rejects a flag with a problem (400); SDKs serve code defaults instead. */
export function validate(flag: Flag): string | null {
  const isIndex = (v: number) => Number.isInteger(v) && v >= 0 && v < flag.variations.length;
  const okSlice = (s: Slice) => isIndex(s.variation) && Number.isInteger(s.weight) && s.weight >= 0;
  if (!NAME.test(flag.key) || !NAME.test(flag.salt)) return 'bad key or salt';
  if (new Set(flag.variations.map((v) => typeof v)).size !== 1) return 'mixed or no types';
  if (![flag.offVariation, ...flag.targets.values()].every(isIndex)) return 'bad variation index';
  const ops = flag.rules.flatMap((r) => r.clauses.map((c): string => c.op)); // JSON may be newer
  if (!ops.every((op) => op === 'in' || op === 'notIn')) return 'unknown operator';
  for (const serve of [...flag.rules.map((r) => r.serve), flag.fallthrough]) {
    const slices = 'rollout' in serve ? serve.rollout : [{ ...serve, weight: BUCKETS }];
    const sum = slices.reduce((total, s) => total + s.weight, 0);
    if (!slices.every(okSlice) || sum !== BUCKETS) return 'bad rollout: weights sum to ' + sum;
  }
  return null;
}

function matches(clause: Clause, attrs: Readonly<Record<string, string>>): boolean {
  // Own properties only (never "constructor"); a missing attribute matches neither in nor notIn.
  const value = Object.hasOwn(attrs, clause.attribute) ? attrs[clause.attribute] : undefined;
  return typeof value === 'string' && clause.values.has(value) === (clause.op === 'in');
}

function pick(serve: Serve, flag: Flag, userKey: string): number {
  if (!('rollout' in serve)) return serve.variation;
  let rest = bucket(flag.key, flag.salt, userKey); // slices own [0, w1), [w1, w1 + w2), ...
  for (const slice of serve.rollout) {
    if (rest < slice.weight) return slice.variation; // on slice first: ramps only add users
    rest -= slice.weight;
  }
  throw new Error('unreachable: validated weights sum to ' + BUCKETS);
}

/** Order: off switch, individual targets, rules (the first match wins), fallthrough. */
export function evaluate(flag: Flag, ctx: Context): Outcome {
  if (!flag.on) return { variation: flag.offVariation, reason: 'OFF' };
  const target = flag.targets.get(ctx.key);
  if (target !== undefined) return { variation: target, reason: 'TARGET' };
  const rule = flag.rules.find((r) => r.clauses.every((c) => matches(c, ctx.attributes)));
  if (rule) return { variation: pick(rule.serve, flag, ctx.key), reason: 'RULE', ruleId: rule.id };
  return { variation: pick(flag.fallthrough, flag, ctx.key), reason: 'FALLTHROUGH' };
}

export interface Snapshot { envVersion: number; flags: readonly Flag[] }
export interface Patch { envVersion: number; key: string; flag: Flag | null } // null: deleted

/** One per process; serves the last-known-good rules while the stream or CDN is down. */
export class FlagStore {
  private flags = new Map<string, Flag | null>(); // null: malformed, so code defaults
  private version = 0; // environment version; the first change is 1
  get envVersion(): number { return this.version; } // Last-Event-ID on reconnect

  applySnapshot(snap: Snapshot): boolean { // cold start or resync, from the CDN or a relay
    if (!Number.isSafeInteger(snap.envVersion) || snap.envVersion <= this.version) return false;
    const next = new Map(snap.flags.map((f) => [f.key, validate(f) ? null : f] as const));
    if (next.size !== snap.flags.length) throw new Error('duplicate flag key'); // keeps old rules
    this.flags = next; // one swap, never a half-applied ruleset
    this.version = snap.envVersion;
    return true;
  }

  applyPatch(patch: Patch): 'applied' | 'stale' | 'gap' {
    const { envVersion: v, key, flag } = patch; // NaN or a fraction is never version + 1
    if (v <= this.version) return 'stale'; // a duplicate or reordered delivery
    if (v !== this.version + 1) return 'gap'; // resync: Last-Event-ID replay or a snapshot
    if (flag === null) this.flags.delete(key);
    else this.flags.set(key, flag.key !== key || validate(flag) ? null : flag);
    this.version = v;
    return 'applied';
  }

  /** Never throws on the request path: every error serves the caller's code default. */
  variation(key: string, ctx: Context, fallback: boolean): Detail<boolean>;
  variation(key: string, ctx: Context, fallback: string): Detail<string>;
  variation(key: string, ctx: Context, fallback: number): Detail<number>;
  variation(key: string, ctx: Context, fallback: Value): Detail<Value> {
    const fail = (error: ErrorCode): Detail<Value> =>
      ({ value: fallback, variation: null, reason: 'ERROR', error });
    if (this.version === 0) return fail('PROVIDER_NOT_READY');
    const flag = this.flags.get(key);
    if (!flag) return fail(flag === null ? 'PARSE_ERROR' : 'FLAG_NOT_FOUND');
    if (ctx.key === '') return fail('TARGETING_KEY_MISSING'); // all would share one bucket
    const outcome = evaluate(flag, ctx);
    const value = flag.variations[outcome.variation];
    if (value === undefined || typeof value !== typeof fallback) return fail('TYPE_MISMATCH');
    return { ...outcome, value };
  }
}`,
  },
  followUps: [
    {
      question: 'How would you add prerequisites, so flag B is served only when flag A is on?',
      answer:
        'Give B a list of prerequisites, each a flag key and a required variation, checked right after B’s off switch: if any prerequisite does not serve its required variation for this user, B serves its off variation. The Flag API rejects changes that create a cycle (a depth-first search over the dependency graph) or delete a flag that others require.',
    },
    {
      question: 'How do you run A/B experiments on top of flags?',
      answer:
        'An experiment is a flag whose rollout splits users across variations, frozen while it runs, since changing weights or the salt moves users and biases results. SDKs emit exposures deduplicated per user, flag, variation and day, and analysis joins them to metrics after checking the observed split against the configured one (sample ratio mismatch).',
    },
    {
      question: 'How would you target a segment of millions of users?',
      answer:
        'Small reusable segments (a named list plus rules, shared by many flags) ship in the snapshot. Five million IDs × ≈ 20 bytes ≈ 100 MB is too much for every process, so big memberships live in a key-value store keyed by user; the SDK fetches a user’s segment keys once per request through a short-TTL cache, and only flags using big segments pay that lookup.',
    },
  ],
};
