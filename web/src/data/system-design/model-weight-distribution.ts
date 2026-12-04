import type { SystemDesignQuestion } from '../../types/system-design';

export const modelWeightDistribution: SystemDesignQuestion = {
  slug: 'model-weight-distribution',
  title: 'Design model-weight distribution to a GPU fleet',
  difficulty: 'Hard',
  companies: ['Anthropic'],
  prompt:
    'Design the system that distributes a new model version’s weights to a GPU fleet. Assume ≈ 800 GB of safetensors shards and 3,000 GPU hosts in 4 clusters across 2 regions. Every host must stage the new version while the current one serves, without overwhelming the object store or the cross-region links. No corrupted or tampered byte may reach a GPU, and rollback must take minutes.',
  signals: [
    'Does the bandwidth math first: one host needs 800 GB ÷ min(NIC, disk) ≈ 133 s, but 3,000 hosts pulling from the origin are bound by its egress, so peers must carry almost every byte.',
    'Designs a topology-aware swarm: rarest-first chunks, an endgame for the tail, per-peer and total request limits, and sources picked in-rack, then in-cluster, then seeds.',
    'Guarantees integrity end to end: a signed manifest of per-chunk SHA-256 digests, each chunk verified before it is stored or served, and safetensors instead of pickle.',
    'Separates staging from activation: stage on NVMe while the old version serves, activate through a canary and gated waves, roll back from local disk, never wait on stragglers.',
  ],
  requirements: {
    functional: [
      'Publish a model version as safetensors shards plus a signed manifest, and roll it out to chosen clusters.',
      'Stage the version on each target host’s NVMe while the current one serves, reporting progress per host and cluster.',
      'Verify every chunk against the manifest before it is stored, served or loaded, and refetch bad chunks elsewhere.',
      'Activate through readiness gates, a canary and waves, with pause, resume and rollback to the previous version on disk.',
    ],
    nonFunctional: [
      'Speed: ≥ 99% of target hosts staged within 15 minutes of publishing, against a ≈ 2.2-minute floor per host.',
      'Shared links: origin egress ≤ 1% of the naive 2.4 PB and under its 50 GB/s budget; ≈ one copy per remote region crosses the WAN.',
      'Integrity: zero unverified bytes reach a GPU; every chunk matches a digest in a manifest signed by the release pipeline.',
      'Isolation: distribution uses ≤ 80% of a host’s NIC in a low-priority class, and serving p99 rises < 5% while hosts stage.',
      'Rollback: a host is back on the previous version within 5 minutes, loaded from local disk.',
    ],
    outOfScope: [
      'Training, checkpoint conversion and evaluation beyond the golden-prompt gate.',
      'Serving internals such as batching, KV caches and tensor parallelism, covered by the LLM inference serving question.',
      'Object-store internals and WAN provisioning.',
    ],
  },
  estimates: [
    'Per host: 400B parameters × 2 bytes (bf16) = 800 GB, and 800 GB ÷ min(12.5 GB/s NIC, 6 GB/s NVMe) ≈ 133 s ≈ 2.2 min is the floor, so a 15-minute target leaves room for contention and retries.',
    'Naive pull: 3,000 × 800 GB = 2.4 PB, which takes 48,000 s ≈ 13.3 h at a 50 GB/s origin budget; at ≈ 1 GB/s per host, the fleet would ask for 3 TB/s, 60× the budget.',
    'Swarm: one copy per cluster is 4 × 800 GB = 3.2 TB ≈ 0.13% of naive. 8 seeds per cluster each pull a 100 GB stripe at ≈ 1 GB/s in ≈ 100 s, using 32 GB/s of the budget.',
    'WAN: one 800 GB copy per remote region takes ≈ 64 s at a 12.5 GB/s share; if all 1,500 remote hosts pulled across, 1.2 PB would take ≈ 96,000 s ≈ 26.7 h.',
    'Chunks: 800 GB ÷ 64 MB = 12,500, and one hop takes 64 MB ÷ 6 GB/s ≈ 10.7 ms, so relaying through ≈ 12 levels (log2 3,000 ≈ 11.6) adds only ≈ 0.13 s.',
    'Integrity: 12,500 × 32-byte digests = 400 KB, under 1 MB even as hex JSON. Hashing 800 GB on one core at 1–2 GB/s takes ≈ 7–13 min, so 3–6 cores keep pace with 6 GB/s.',
  ],
  api: `POST /v1/releases                      Idempotency-Key: <uuid>
{ "model": "flagship", "version": "2026-03-01.1",
  "manifestUri": "s3://weights/flagship/2026-03-01.1/manifest.json",
  "signature": "<base64 Ed25519 over the manifest bytes>", "keyId": "release-2026q1" }
-> 202 { "releaseId": "rel_81" }  |  400 bad manifest or signature  |  409 version has other bytes

POST /v1/rollouts                      Idempotency-Key: <uuid>
{ "releaseId": "rel_81", "clusters": ["us-1", "us-2", "eu-1", "eu-2"], "canaryHosts": 8,
  "maxDrainPercent": 5, "stagedThreshold": 0.98, "stageDeadlineMin": 15 }
-> 201 { "rolloutId": "ro_9", "state": "STAGING" }  |  409 another rollout is active
POST /v1/rollouts/{id}:pause | :resume | :rollback   -> 200  |  409 not allowed in this state
GET  /v1/rollouts/{id}
-> 200 { "state": "WAVE_2", "clusters": [{ "id": "us-1", "staged": 741, "ready": 412 }] }

Host agent RPCs (gRPC over mTLS; certificates name the host and its cluster)
Tracker.Announce(host, version, rack, bitfield, freeBytes)
  -> peers [{ id, addr, rack, cluster, seed }]: same rack first, then cluster, then seeds
Tracker.ReportState(host, version, STAGING | STAGED | LOADED | READY | FAILED, chunksDone)
Peer.Haves(version)            -> stream: a bitfield, then each chunk index as it verifies
Peer.GetChunk(version, index)  -> 64 MB of bytes | BUSY (no free upload slot) | NOT_FOUND
Peer.Cancel(version, index)`,
  dataModel: `releases          PostgreSQL (rollout controller); unique (model_id, version), immutable
  release_id      text         PK, e.g. rel_81
  model_id        text         e.g. flagship; version text, e.g. 2026-03-01.1
  manifest_uri    text         object-store key of manifest.json and manifest.json.sig
  manifest_sha256 bytea        digest of the exact manifest bytes that were signed
  signer_key_id   text         must be a pinned release key
  total_bytes     bigint       800,000,000,000 = 12,500 chunks of 64,000,000 bytes
  state           text         PUBLISHED | DISTRIBUTING | ACTIVE | RETIRED

rollouts          rollout_id PK, release_id, previous_release_id, policy jsonb,
                  state (STAGING | CANARY | WAVE_n | DONE | PAUSED | ROLLED_BACK)

host_versions     PK (host_id, release_id); also cluster, for per-cluster progress
  state           text         STAGING | STAGED | LOADED | READY | FAILED | EVICTED
  chunks_done     int          progress; a cluster is staged at >= 98% of hosts STAGED
  updated_at      timestamptz  no report for 2 minutes = presumed failed

manifest.json     signed by the release pipeline (Ed25519, key held in a KMS)
{ "model": "flagship", "version": "2026-03-01.1", "chunkBytes": 64000000,
  "files": [{ "path": "model-00001-of-00160.safetensors", "bytes": 5000000000,
              "sha256": "<hex>" }, ...],
  "chunks": ["<sha256 hex>", ...] }
chunk i = bytes [i*64 MB, (i+1)*64 MB) of the files concatenated in order, as in BitTorrent v1

Tracker           in memory per cluster, rebuilt from Announces: host -> rack, seed, bitfield
Host NVMe         /nvme/models/flagship/<version>/*.safetensors, preallocated (800 GB)
                  .verified: bitmap of verified chunks, fsynced; a restarted agent resumes`,
  architecture: {
    diagram: `+------------------+  shards + signed   +---------------------------+
| Release pipeline |  manifest          | Object store, home region |
| (KMS signing key)|------------------->| + replica in the remote   |
+--------+---------+                    | region (one WAN copy)     |
         |                              +-------------+-------------+
         | publish version                            |
         v                                            | ranged GETs,
+------------------+  traffic weights  +--------+     | one copy per
| Rollout          |------------------>| Router |     | cluster
| controller       |                   +--------+     v
| (PostgreSQL)     |                     +------------+-----------+
+--------+---------+                     | 8 seeds per cluster,   |
         |                               | 100 GB stripe each     |
         | targets, desired version      +------------+-----------+
         v                                            |
+------------------+  peer lists,    +----------------v-----------+
| Tracker          |  state reports  | Host agents, 750 per       |
| (per cluster)    |<--------------->| cluster: rarest first,     |
+------------------+                 | same rack first; SHA-256   |
                                     | per chunk; write NVMe;     |
                                     | serve peers (Have, Get)    |
                                     +-------------+--------------+
                                                   | activate
                                                   v
                                     +----------------------------+
                                     | GPUs: drain, load, warm    |
                                     | up, golden prompts, READY  |
                                     +----------------------------+`,
    flow: [
      'Publish: the release pipeline uploads 160 safetensors shards and a manifest of per-file and per-chunk SHA-256 digests, signs the manifest with a KMS-held Ed25519 key and registers the release.',
      'Seed: the object store replicates the version once to the remote region; in each cluster, 8 seeds fetch disjoint 100 GB stripes with ranged GETs, verify each chunk and announce it to the tracker.',
      'Swarm: each host agent checks the manifest signature against its pinned keys, announces itself and fetches chunks rarest first from the tracker’s list: same-rack peers, then other racks, then seeds.',
      'Verify and stage: each chunk is hashed before it is written to NVMe and advertised; a bad copy is dropped and fetched elsewhere. A NOT_FOUND response invalidates that peer’s chunk claim before its request slot is released, so the retry picks another holder. A cluster is staged once ≥ 98% of its hosts report STAGED.',
      'Activate: the controller canaries 8 hosts, then works through clusters in batches that drain ≤ 5% of capacity; each host drains, loads from NVMe, warms up and passes golden prompts before taking traffic.',
      'Roll back or retire: rollback reloads the previous version from local disk; the next release evicts the oldest, so each host keeps 2 versions (1.6 TB).',
    ],
  },
  deepDives: [
    {
      heading: 'Bandwidth math and network topology',
      points: [
        'A host’s floor is ≈ 133 s; the hard part is who sends the bytes. Pulling 2.4 PB from the object store would take 13.3 h, so each expensive link carries a byte once: 8 seeds per cluster pull disjoint 100 GB stripes, and the remote region reads a replica filled by one WAN copy rather than 1,500 hosts pulling across.',
        'The spine inside a cluster is oversubscribed. With 50 racks of 15 hosts, a random peer is in another rack 735 ÷ 749 ≈ 98% of the time, so ≈ 736 of each chunk’s 750 copies would cross it; preferring same-rack peers can cut that to ≈ 50, one per rack, ≈ 15× less.',
        'Chunking makes depth nearly free. A tree over 3,000 hosts is ≈ 12 levels deep; if each level waited for the whole checkpoint, that would take ≈ 12 × 133 s ≈ 27 min. With 64 MB chunks a host forwards chunk i while receiving i + 1, so depth adds only ≈ 12 × 10.7 ms ≈ 0.13 s.',
      ],
    },
    {
      heading: 'Swarm scheduling: which chunk, from whom',
      points: [
        'Agents fetch the rarest chunk first, as in Bram Cohen’s "Incentives Build Robustness in BitTorrent" (2003): rare chunks get copied before their few holders are swamped, and a random tie-break spreads hosts across equally rare chunks.',
        'Endgame handles the tail: once the missing chunks fit in the 16-request window, free slots go to a second holder for chunks already in flight, and the slower copy is canceled when one verifies. BitTorrent’s endgame asks every peer; 2 holders cap the waste at the ≈ 1 GB window.',
        'Limits keep the swarm stable and off serving’s path: transfers use a low-priority class capped at 10 GB/s (80% of the NIC), and a host keeps ≤ 4 requests per peer and 16 in total (≈ 1 GB of buffers). It serves ≤ 8 uploads of ≈ 1.25 GB/s and answers BUSY beyond that, so ≈ 5 sources fill a 6 GB/s disk. BUSY frees the slot with backoff; NOT_FOUND invalidates the peer/chunk claim before the slot is freed.',
        'Every host is ours, so tit-for-tat choking is unnecessary and peer choice optimizes locality; seeds come last within a cluster, so they mostly serve chunks no peer has yet. Uber’s Kraken, Dragonfly (a CNCF project that began at Alibaba) and Meta’s Owl (OSDI 2022) also pair P2P transfer with central trackers or schedulers.',
      ],
    },
    {
      heading: 'Integrity, provenance and access',
      points: [
        'The release pipeline signs the manifest (model, version, chunk size, per-file and per-chunk SHA-256 digests) with an Ed25519 key held in a KMS. Agents pin the release public keys and check the signature before fetching, so a compromised bucket, tracker or peer cannot substitute weights.',
        'A chunk is hashed before it is marked complete, advertised or served, so corruption cannot spread. mTLS rejects bytes altered on the wire, so a mismatch points to the source: the copy is dropped, the peer gets a strike and the chunk is fetched elsewhere. Three strikes ban the peer.',
        'Checkpoints are safetensors: an 8-byte header length, a JSON header of tensor names, dtypes, shapes and offsets, then raw bytes, so loading runs no code. Unpickling can execute arbitrary code, which is why PyTorch 2.6 made torch.load default to weights_only=True; the loader rejects pickle outright.',
        'Weights are encrypted in transit and at rest, and peers serve a version only to authenticated hosts in its target clusters. The loader rehashes files as it reads them, and agents periodically scrub staged versions, including the rollback copy.',
      ],
    },
    {
      heading: 'Staging, activation and rollback',
      points: [
        'Hosts download N+1 while N serves, within a 2-version disk budget (1.6 TB): staging N+1 first evicts N−1, so N stays as the rollback target. A preflight check needs 800 GB free and files are preallocated, so a full disk fails at the start, not at 99%.',
        'Each host passes gates: all 12,500 chunks verified → drained → loaded from NVMe (≈ 133 s at 6 GB/s, versus ≈ 13 min at 1 GB/s from the object store) → warmed up → golden prompts checked against outputs recorded at release → READY. A failed gate restores N.',
        'The controller activates 8 canary hosts first, judged on error rate, latency and evaluation probes, then batches that never drain more than 5% of a cluster (≈ 37 of 750 hosts). Rollback is a reload, not a download: switched hosts reload N from local disk in ≈ 133 s plus warm-up.',
        'Stragglers never block: the controller proceeds once ≥ 98% of a cluster is staged. A host still staging at the 15-minute deadline keeps serving N and fetching; if it has not caught up when its batch comes, it is drained and repaired rather than holding up the wave.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Fan-out topology',
      choice: 'A tracker-guided swarm, seeded once per cluster',
      rationale:
        'A pipelined tree or chain is as fast on paper, but a slow or failed interior node stalls its subtree and needs a repair protocol; caching proxies are simpler but become hot spots. The swarm routes around slow peers at the cost of a tracker and scheduling logic.',
    },
    {
      decision: 'Chunk size',
      choice: '64 MB, so 12,500 chunks per version',
      rationale:
        'Large enough to keep requests, digests (400 KB) and bitfields small; small enough that a hop takes ≈ 11 ms and a bad copy wastes little. 4 MB chunks would mean 200,000 chunks and 6.4 MB of digests; 256 MB would make hops ≈ 43 ms and retries 4× costlier.',
    },
    {
      decision: 'Verification unit',
      choice: 'SHA-256 per chunk, plus per-file digests at load',
      rationale:
        'A per-chunk hash catches a bad copy at the first hop and names the peer that sent it. Whole-file hashes alone would detect corruption only after a 5 GB file arrived from many peers, without knowing which one sent the bad bytes.',
    },
    {
      decision: 'Who schedules transfers',
      choice: 'Hosts pull, guided by tracker hints',
      rationale:
        'Each host knows its bitfield, timeouts and throughput, so it makes the per-chunk choices. Central push would schedule 12,500 × 3,000 = 37.5M transfers per version and react to every slow link; the tracker still shapes locality.',
    },
    {
      decision: 'When bytes move',
      choice: 'Pre-stage on every target host before activation',
      rationale:
        'Activation and rollback become ≈ 2-minute local loads, and distribution can run at low priority. Fetching on demand saves 800 GB of NVMe per host but puts a full download on the critical path of every scale-out and rollback.',
    },
  ],
  failureModes: [
    'Origin or seed throttled: the object store returns 503s or a seed dies, stalling its stripe. Seeds retry with backoff and jitter under a per-cluster quota, the controller reassigns a dead seed’s stripe to the other 7, and hosts can fetch from another cluster.',
    'Corrupt or malicious peer: bit rot or a compromised host serves bad bytes. The per-chunk hash rejects them before they are stored or advertised, 3 bad chunks ban the peer, and the tracker quarantines a host reported by several peers.',
    'Partition or slow rack: a rack’s uplink degrades and requests to it stall. They time out after ≈ 2 s and go to other holders, as a timed-out peer ranks last until it delivers; endgame duplicates cover the tail, and the rollout proceeds once ≥ 98% of hosts are staged.',
    'Disk full during staging: logs or an old version leave too little room. The preflight check refuses to start without 800 GB free, the agent evicts N−1 first and preallocates files, and a host that still cannot fit reports FAILED.',
    'Bad model that distributes cleanly: every byte verifies, but the checkpoint or its config is wrong. Golden prompts and canary metrics catch it before more than 8 hosts take traffic, and the controller pauses and rolls them back from local disk.',
  ],
  code: {
    label:
      'TypeScript: one host’s chunk scheduler with rarest-first picks, rack-aware peers, endgame and SHA-256 checks',
    language: 'TypeScript',
    code: `import { createHash } from 'node:crypto';

export interface Peer {
  id: string; rack: string; cluster: string; seed: boolean; // from the tracker's peer list
  has: ReadonlySet<number>; // verified chunks, from the peer's bitfield and Have messages
}
export interface Req { chunk: number; peer: string }
export interface ChunkResult { status: 'stored' | 'corrupt' | 'banned' | 'ignored'; cancel: Req[] }
export interface SchedulerOptions {
  rack: string; cluster: string; // where this host sits
  maxPerPeer: number; maxInFlight: number; // 4 per peer, 16 in total (16 x 64 MB = ~1 GB)
  endgameCopies: number; maxStrikes: number; // 2 holders per tail chunk; 3 bad chunks ban a peer
  random: () => number; // [0, 1), injected so tests are deterministic
  store: (chunk: number, bytes: Uint8Array) => void; // write + fsync; throws on I/O error
}

export class ChunkScheduler {
  private readonly peers = new Map<string, Peer>();
  private readonly have = new Set<number>();
  private readonly asked = new Map<number, Set<string>>(); // chunk -> peers asked for it
  private readonly load = new Map<string, number>(); // peer -> requests outstanding
  private readonly bad = new Map<string, Set<number>>(); // peer -> chunks it sent corrupted
  private readonly notFound = new Map<string, Set<number>>(); // stale tracker claims, peer -> chunks
  private readonly slow = new Set<string>(); // timed out; ranked last until it delivers
  private readonly hashes: readonly string[];
  private readonly opts: SchedulerOptions;

  constructor(hashes: readonly string[], opts: SchedulerOptions) {
    const limits = [opts.maxPerPeer, opts.maxInFlight, opts.endgameCopies, opts.maxStrikes];
    if (!limits.every((n) => Number.isInteger(n) && n >= 1)) throw new RangeError('limit < 1');
    const ok = hashes.length > 0 && hashes.every((h) => /^[0-9a-f]{64}$/.test(h));
    if (!ok) throw new Error('manifest needs one lowercase hex SHA-256 per chunk');
    this.hashes = [...hashes];
    this.opts = { ...opts };
  }

  get verified(): ReadonlySet<number> { return this.have; } // all this host advertises or serves
  upsertPeer(p: Peer): void {
    if ((this.bad.get(p.id)?.size ?? 0) < this.opts.maxStrikes) {
      this.peers.set(p.id, p);
      const stale = this.notFound.get(p.id);
      if (stale) for (const chunk of stale) if (!p.has.has(chunk)) stale.delete(chunk);
    }
  }
  // The peer left or was banned: free its slots and return them so the caller sends Cancel.
  dropPeer(id: string): Req[] {
    this.peers.delete(id);
    const freed = [...this.asked].filter(([, peers]) => peers.has(id));
    for (const [chunk] of freed) this.release(chunk, id);
    return freed.map(([chunk]) => ({ chunk, peer: id }));
  }

  // Rarest first, with random ties so 750 hosts do not all chase the same chunk.
  nextRequests(): Req[] {
    const peers = [...this.peers.values()]; // O(chunks x peers); production keeps holder counts
    const missing = this.hashes.flatMap((_, chunk) => {
      const holders = this.have.has(chunk) ? [] : peers.filter((p) => p.has.has(chunk));
      return holders.length > 0 ? [{ chunk, holders, tie: this.opts.random() }] : [];
    });
    missing.sort((a, b) => a.holders.length - b.holders.length || a.tie - b.tie);
    const endgame = this.hashes.length - this.have.size <= this.opts.maxInFlight;
    let inFlight = [...this.load.values()].reduce((sum, n) => sum + n, 0);
    const out: Req[] = [];
    for (const copies of endgame ? [1, this.opts.endgameCopies] : [1]) { // one per chunk first
      for (const { chunk, holders } of missing) {
        const asked = this.asked.get(chunk) ?? new Set<string>();
        while (asked.size < copies && inFlight < this.opts.maxInFlight) {
          const p = this.pickHolder(chunk, holders, asked);
          if (p === undefined) break;
          this.asked.set(chunk, asked.add(p.id));
          this.load.set(p.id, (this.load.get(p.id) ?? 0) + 1);
          inFlight++;
          out.push({ chunk, peer: p.id });
        }
      }
    }
    return out;
  }

  // Only awaited copies are hashed; production hashes on a worker pool (32-64 ms per 64 MB).
  onChunk(chunk: number, bytes: Uint8Array, from: string): ChunkResult {
    if (this.asked.get(chunk)?.has(from) !== true) return { status: 'ignored', cancel: [] };
    this.release(chunk, from);
    if (createHash('sha256').update(bytes).digest('hex') !== this.hashes[chunk]) {
      const bad = this.bad.get(from) ?? new Set<number>(); // never asked for this chunk again
      this.bad.set(from, bad.add(chunk));
      if (bad.size < this.opts.maxStrikes) return { status: 'corrupt', cancel: [] };
      return { status: 'banned', cancel: this.dropPeer(from) };
    }
    this.slow.delete(from);
    this.opts.store(chunk, bytes); // a throw leaves the chunk missing, so it is fetched again
    this.have.add(chunk);
    const cancel = [...(this.asked.get(chunk) ?? [])].map((peer) => ({ chunk, peer }));
    for (const r of cancel) this.release(chunk, r.peer);
    return { status: 'stored', cancel };
  }

  // Timeout and BUSY free the slot to ask again; NOT_FOUND uses onNotFound to invalidate the claim.
  release(chunk: number, peer: string, timedOut = false): void {
    const asked = this.asked.get(chunk);
    if (!asked?.delete(peer)) return;
    if (asked.size === 0) this.asked.delete(chunk);
    this.load.set(peer, (this.load.get(peer) ?? 0) - 1); // one entry per peer ever asked
    if (timedOut) this.slow.add(peer);
  }

  // The tracker's bitfield was stale: exclude this peer/chunk before freeing the request slot.
  onNotFound(chunk: number, peer: string): void {
    if (this.asked.get(chunk)?.has(peer) !== true) return;
    const stale = this.notFound.get(peer) ?? new Set<number>();
    this.notFound.set(peer, stale.add(chunk));
    this.release(chunk, peer);
  }

  // Lowest (rank, load, random): same rack, other racks, seeds, other clusters, timed-out peers.
  private pickHolder(chunk: number, holders: Peer[], asked: Set<string>): Peer | undefined {
    const { rack, cluster, maxPerPeer } = this.opts;
    const free = holders.flatMap((p) => {
      const load = this.load.get(p.id) ?? 0;
      if (asked.has(p.id) || load >= maxPerPeer || this.bad.get(p.id)?.has(chunk)
        || this.notFound.get(p.id)?.has(chunk)) return [];
      const near = p.cluster !== cluster ? 3 : p.seed ? 2 : p.rack === rack ? 0 : 1;
      const rank = this.slow.has(p.id) ? 4 : near;
      return [{ p, key: rank * (maxPerPeer + 1) + load + this.opts.random() }];
    });
    return free.sort((a, b) => a.key - b.key)[0]?.p; // load + random() < maxPerPeer + 1
  }
}`,
  },
  followUps: [
    {
      question: 'How would you ship a small update, such as a fine-tune that changed only a few layers?',
      answer:
        'Diff the new manifest’s chunk digests against the staged version’s: chunks with equal digests are copied from local disk, so only changed chunks travel. This needs the writer to keep the shard layout so unchanged tensors stay at the same byte offsets; a header that grew would shift every later chunk. Small adapters such as LoRA weights can be fetched on demand.',
    },
    {
      question: 'What changes if one model replica spans two hosts?',
      answer:
        'Each host needs only its rank’s shards, so the manifest maps files to ranks and an agent fetches ≈ 400 GB, swapping chunks with hosts of the same rank. Readiness becomes per replica: both hosts must load and pass checks before the router sends traffic. Each chunk has half as many holders; full copies cost 2× the disk but let any host take either rank.',
    },
    {
      question: 'How would you prove which weights a host is serving?',
      answer:
        'Each agent reports the manifest digest and signer key ID of the version it loaded; since the loader hashes files as it reads them, the report covers the bytes that reached the GPUs. Where hardware supports remote attestation, a signed measurement of the agent and loaded digests keeps a compromised host from lying, and audits compare reports with the controller’s targets.',
    },
  ],
};
