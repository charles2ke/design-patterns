import type { SystemDesignQuestion } from '../../types/system-design';

export const distributedMessageQueue: SystemDesignQuestion = {
  slug: 'distributed-message-queue',
  title: 'Design a distributed message queue (Kafka)',
  difficulty: 'Hard',
  companies: ['Amazon', 'Microsoft', 'Meta', 'LinkedIn', 'Uber'],
  prompt:
    'Design a company-wide event backbone: a distributed message queue like Apache Kafka. Producers publish to named topics at up to 800,000 messages/s (≈ 800 MB/s); many consumer groups read each topic independently and can replay the last 3 days. Keep per-key order, never lose an acknowledged message when a broker or availability zone fails, and explain the broker internals, not just "use Kafka".',
  signals: [
    'Models topics as partitioned append-only logs (segments, sparse indexes, page cache) and explains why consumers own offsets instead of the broker deleting messages.',
    'Defines "committed" through the ISR, the high watermark, acks=all and min.insync.replicas, and states what each failure costs: lost data, blocked writes or nothing.',
    'Separates the guarantees: per-key order from partitioning, no duplicates from idempotent producers, and exactly-once only inside Kafka through transactions.',
    'Sizes partitions, brokers, disk and network from throughput and retention, and plans for rebalances, lag, poison records, hot keys and a lost AZ.',
  ],
  requirements: {
    functional: [
      'Producers publish records with an optional key to named topics; records with the same key are delivered in the order written.',
      'Many consumer groups read a topic independently; within a group, each partition has one owner at a time.',
      'Consumers commit their position and can rewind to any retained offset or timestamp.',
      'Topics keep data by time or size (3 days here) or, for changelogs, the latest record per key.',
      'Operators add brokers and move partitions between them without downtime.',
    ],
    nonFunctional: [
      'Throughput: 800 MB/s (800,000 messages/s of 1 KB) at peak and 400 MB/s on average, with headroom to double.',
      'Latency: p99 ≤ 10 ms per acks=all produce request, cross-AZ replication included; p99 ≤ 100 ms from send to delivery for caught-up consumers.',
      'Durability: no acknowledged record is lost when one broker or one availability zone fails.',
      'Availability: 99.95% for produce and consume; a partition gets a new leader within ≈ 10 s of a broker crash.',
    ],
    outOfScope: [
      'Cross-region disaster recovery, beyond the MirrorMaker 2 follow-up.',
      'Stream processing such as joins, windows and aggregations.',
      'Schema registry, authentication and ACL management.',
    ],
  },
  estimates: [
    'Ingress: 800,000 msg/s × 1 KB = 800 MB/s ≈ 6.4 Gbps at peak, 400 MB/s on average. With full 16 KiB batches (the batch.size default), 800 MB ÷ 16,384 B ≈ 48,800 batches/s, so the broker’s unit of work is the batch.',
    'Replication: RF 3 means 800 MB/s × 3 = 2.4 GB/s of disk writes, and two followers pull 2 × 800 MB/s = 1.6 GB/s across AZs, so cross-AZ transfer is a major cost line.',
    'Egress: assume three groups read everything, 3 × 800 MB/s = 2.4 GB/s, plus 1.6 GB/s of follower fetches = 4 GB/s; caught-up readers hit the page cache, so disks mostly serve writes.',
    'Storage: 400 MB/s × 259,200 s (3 days) ≈ 104 TB, × 3 replicas ≈ 311 TB. With tiered storage, brokers keep 12 h, 400 MB/s × 43,200 s × 3 ≈ 52 TB (a sixth), and object storage holds one ≈ 104 TB copy.',
    'Partitions: if one consumer processes ≈ 5 MB/s, a group needs 800 ÷ 5 = 160 consumers and ≥ 160 partitions; 320 (2.5 MB/s, 2,500 msg/s each) leave 2× headroom, since keyed topics are hard to repartition.',
    'Brokers: 12 (4 per AZ) with 10 Gbps NICs ≈ 1.25 GB/s: 4 GB/s ÷ 12 ≈ 333 MB/s out (27%), 200 MB/s of disk writes each. After an AZ loss, 8 brokers serve 3.2 GB/s (one follower left): 400 MB/s (32%), so it fits.',
  ],
  api: `Kafka binary protocol over TCP + TLS; clients learn each partition's leader from Metadata.

Produce(acks = -1 (all) | 1 | 0, timeout_ms = 30000, transactional_id?,
        [topic, partition, record_batch])   // batch: producer_id, epoch, base_sequence
  -> [partition, error, base_offset]
  errors: NOT_LEADER_OR_FOLLOWER (refresh metadata, retry) | NOT_ENOUGH_REPLICAS (ISR < 2,
          nothing appended) | REQUEST_TIMED_OUT (retry; idempotence dedups)
          | OUT_OF_ORDER_SEQUENCE_NUMBER | MESSAGE_TOO_LARGE

Fetch(replica_id = -1 consumer | broker id, max_wait_ms = 500, isolation_level,
      [topic, partition, fetch_offset, current_leader_epoch])
  -> [partition, error, high_watermark, last_stable_offset, records]
     consumers get records < HW (read_uncommitted) or < LSO (read_committed)
  errors: OFFSET_OUT_OF_RANGE (reset per auto.offset.reset) | FENCED_LEADER_EPOCH

ListOffsets(topic, partition, timestamp = -2 earliest | -1 latest | epoch ms) -> offset
ConsumerGroupHeartbeat(group_id, member_id, member_epoch, subscribed_topic_names)
  -> member_epoch, heartbeat_interval_ms, assignment | FENCED_MEMBER_EPOCH (rejoin)
OffsetCommit(group_id, member_epoch, [topic, partition, offset]) -> ok
OffsetFetch(group_id, [topic, partition]) -> offset | -1 (none: use auto.offset.reset)
InitProducerId(transactional_id?, transaction_timeout_ms) -> producer_id, producer_epoch
CreateTopics(events, num_partitions = 320, replication_factor = 3,
             configs = {min.insync.replicas: 2, retention.ms: 259200000}) -> ok`,
  dataModel: `Partition events-7 = directory events-7/ under log.dirs; segment files are named
by their base offset (20 digits), and the active segment rolls at 1 GiB or 7 days:
  00000000000041200000.log        record batches in offset order
  00000000000041200000.index      sparse, mmapped: 8-byte entries (relative offset int32,
                                  file position int32), one per ~4 KiB of log
  00000000000041200000.timeindex  12-byte entries (timestamp int64, relative offset int32)
  00000000000041200000.txnindex   aborted transactions, for read_committed fetches
  leader-epoch-checkpoint         (leader_epoch, start_offset) pairs, used to truncate

RecordBatch v2   header incl. base_offset int64, partition_leader_epoch, crc, attributes
                 (codec, transactional), producer_id, producer_epoch, base_sequence;
                 then records compressed together (offset/timestamp deltas, key, value, headers)
Producer state   per partition: producer_id -> epoch, last 5 batches' sequences and offsets

KRaft metadata log: PartitionRecord, then PartitionChangeRecord deltas (ISR changes, elections)
  topic_id uuid, partition_id, replicas [1, 5, 9], isr [1, 5, 9], leader 1, leader_epoch,
  partition_epoch, eligible_leader_replicas (KIP-966)

__consumer_offsets  compacted, 50 partitions, RF 3; group g lives in partition
                    abs(hashCode(g)) % 50, whose leader is g's group coordinator
  key (group_id, topic, partition) -> offset, leader_epoch, metadata, commit_timestamp

Topic events     320 partitions, RF 3 (one replica per AZ via broker.rack),
                 min.insync.replicas 2, retention.ms 259200000 (3 days),
                 remote.storage.enable true, local.retention.ms 43200000 (12 h)`,
  architecture: {
    diagram: `          +------------------------------------+
          | Producers: partition =             |
          | murmur2(key) % 320; each batch has |
          | producer ID, epoch and sequence    |
          +------------------------------------+
             | Produce, acks=all    ^ ack once the HW
             v                      | passes the batch
+-------------------------------+   Fetch(LEO)   +---------------------+
| Broker 1 (AZ a), leader of    |<---------------| Brokers 5 (AZ b)    |
| events-7: appends batches to  |--------------->| and 9 (AZ c):       |
| the active segment (page      |  records, HW   | followers           |
| cache); HW = min LEO over     |                +---------------------+
| the ISR {1, 5, 9}; rejects    | AlterPartition +---------------------+
| acks=all while ISR < 2        |--------------->| KRaft quorum (3):   |
|                               |<---------------| leader, leader      |
+-------------------------------+  leader, ISR   | epoch, ISR          |
     | Fetch(offset)       | rolled              +---------------------+
     v -> records < HW     v segments
+---------------------+  +----------------------+
| Consumer groups:    |  | Object storage:      |
| commit offsets to   |  | segments older than  |
| __consumer_offsets  |  | 12 h (tiered)        |
+---------------------+  +----------------------+`,
    flow: [
      'A producer maps each record to a partition with murmur2(key) % 320, batches per partition for linger.ms and sends compressed batches to each leader with acks=all, tagged with producer ID, epoch and sequence.',
      'The leader rejects the request with NOT_ENOUGH_REPLICAS while the ISR has fewer than 2 replicas, answers a retried duplicate with its original offsets, appends new batches to the active segment and parks the request.',
      'Followers in the other two AZs long-poll Fetch from their log end offsets (LEO). Each fetch reports progress, so the leader raises the high watermark to the smallest LEO among ISR and recently caught-up followers and answers the parked requests the HW now covers.',
      'The KRaft quorum stores each partition’s replicas, leader, leader epoch and ISR. Leaders report ISR changes with AlterPartition; when a broker dies, the controller elects a new leader from the ISR and bumps the epoch.',
      'Consumers fetch their assigned partitions from the group’s committed offsets, receive only records below the high watermark, process them and then commit new offsets to the group coordinator in __consumer_offsets.',
      'Rolled segments are copied to object storage and deleted locally after 12 hours (local.retention.ms); the broker serves older offsets from the remote tier and deletes remote segments past 3 days (retention.ms).',
    ],
  },
  deepDives: [
    {
      heading: 'The log: segments, sparse indexes and the page cache',
      points: [
        'A partition is an append-only log split into segment files named by their first offset. Only the active segment takes writes, and it rolls at 1 GiB or 7 days (segment.bytes, segment.ms). Retention deletes whole closed segments once their newest record is older than retention.ms (7 days by default, 3 here).',
        'Each segment has a sparse, memory-mapped offset index with an 8-byte entry (relative offset, file position) per ≈ 4 KiB of data (log.index.interval.bytes = 4096). A read binary-searches for the nearest earlier entry and scans a few KiB; a time index maps timestamps to offsets the same way.',
        'Kafka keeps no record cache of its own: appends land in the OS page cache, nothing is fsynced on the write path by default, and durability comes from replicas in other AZs. Over plaintext, sendfile moves cached data straight to the socket (zero-copy); TLS encrypts in user space, so Kafka skips sendfile then.',
        'Producers compress whole batches (lz4, zstd, snappy or gzip), and with the default compression.type=producer the broker keeps the producer’s codec instead of recompressing. On compacted topics the log cleaner eventually keeps only the latest record per key; a null-value tombstone deletes a key and is dropped after delete.retention.ms (24 h).',
      ],
    },
    {
      heading: 'Replication: the ISR and the high watermark',
      points: [
        'Each partition has a leader and RF − 1 followers, spread across AZs by rack-aware assignment (broker.rack). Followers fetch like consumers from their log end offset (LEO), so each fetch acknowledges everything before it, and the leader sets the high watermark (HW) to the smallest LEO in the ISR plus recently caught-up followers.',
        'The in-sync replica set (ISR) is the leader plus followers that caught up within replica.lag.time.max.ms (30 s; 10 s before Kafka 2.5). Caught up means reaching what the leader had at the previous fetch, so a follower that keeps pace under constant writes never lags out. A stalled one leaves after 30–45 s; recent caught-up non-ISR followers still hold the HW at their LEO until they catch up and rejoin.',
        'Records below the HW are on every ISR member: consumers read only those, so they never see data a failover could erase, and acks=all is answered once the HW passes the batch. With min.insync.replicas 2, acks=all produces fail with NOT_ENOUGH_REPLICAS while the ISR is smaller, and since Kafka 3.7 the HW freezes too. The price: losing 2 of 3 replicas blocks writes.',
        'On a leader failure the KRaft controller (production-ready since 3.3; ZooKeeper was removed in 4.0) elects a new leader from the ISR and bumps the leader epoch. Every batch records its epoch, so replicas truncate divergent tails by epoch (KIP-101) rather than by a stale HW. Unclean leader election stays off by default.',
      ],
    },
    {
      heading: 'Producers: partitioning, ordering and exactly-once',
      points: [
        'The Java producer sends a keyed record to murmur2(key) % partitions, so a key stays in one partition and in order; adding partitions moves keys (half of them when the count doubles). Keyless records use sticky partitioning (KIP-480, Kafka 2.4), filling one batch before moving on.',
        'Retries can duplicate or reorder: a timed-out batch may have been written, and with 5 requests in flight a retry can land after a later batch. Idempotent producers, on by default in current clients (KIP-679), number batches per partition; the leader keeps each producer’s last 5, returns the original offsets for a duplicate and rejects gaps.',
        'Transactions make writes to several partitions, plus the consumed offsets, atomic: the coordinator writes commit or abort markers into each partition, and read_committed consumers stop at the last stable offset (LSO) and skip aborted batches. InitProducerId bumps the epoch to fence zombies, and a transaction open past transaction.timeout.ms (60 s) is aborted.',
        'Exactly-once ends at Kafka’s edge: one transaction covering consume, produce and offset commit makes a topic-to-topic pipeline exactly-once, but an email or database write outside Kafka can still repeat after a crash, so external sinks need idempotent writes keyed by topic, partition and offset.',
      ],
    },
    {
      heading: 'Consumer groups, lag and operations',
      points: [
        'A group splits partitions among its members, one owner each, so parallelism is capped by the partition count. Each group commits offsets to the compacted __consumer_offsets topic, and processing before committing gives at-least-once. Lag, end offset minus committed offset per partition, is the key alert.',
        'Rebalances used to stop the world: under the classic eager protocol every member gives up its partitions. Cooperative rebalancing (KIP-429, 2.4) moves only partitions that change owner, static membership (2.3) lets a restarting member keep its partitions, and KIP-848, GA in 4.0, assigns on the broker through heartbeats.',
        'A poison record blocks its partition, because offsets advance in order and consumer groups have no per-message ack or broker dead-letter queue. The application or framework (Kafka Connect, Spring Kafka) retries a few times, writes the record to a dead-letter topic with error headers and commits past it.',
        'Tiered storage (KIP-405, production-ready in 3.9) copies rolled segments to object storage, so brokers keep 12 h locally and a replacement broker copies hours of data, not days. Partition reassignment moves replicas onto new brokers while they serve traffic, under throttles so catch-up traffic cannot starve clients.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Write durability',
      choice: 'acks=all with RF 3 and min.insync.replicas 2',
      rationale:
        'An acknowledged record is on at least two brokers in different AZs, so one broker or AZ loss loses nothing. acks=1 saves a cross-AZ round trip but loses acknowledged writes if the leader dies before followers copy them.',
    },
    {
      decision: 'Partition count',
      choice: '320 for the busiest topic, ≈ 2.5 MB/s each',
      rationale:
        'More partitions allow more consumers and spread load, but add files, metadata, failover elections and rebalance work. Too few cap parallelism, and adding them later to a keyed topic moves keys.',
    },
    {
      decision: 'Delivery model',
      choice: 'Consumers pull with long-polling fetches',
      rationale:
        'Each consumer reads at its own pace in large batches, a slow group just builds lag, and replay is a fetch from an older offset. Push needs per-consumer flow control; long polling (fetch.max.wait.ms 500) avoids empty polls.',
    },
    {
      decision: 'Message lifecycle',
      choice: 'Retained log with consumer-owned offsets, not per-message deletes',
      rationale:
        'Many groups share one stored copy and replay by offset or time, and the broker tracks one offset per group and partition. We give up SQS-style per-message acks, delays and visibility timeouts; a poison record stalls its partition.',
    },
    {
      decision: 'Disk flushing',
      choice: 'Page cache plus replication, no fsync per write',
      rationale:
        'Writes stay sequential and cheap, and an acknowledged record survives a broker crash on the other AZs’ replicas. Losing power in every replica’s AZ at once could drop recent writes; fsync per batch closes that at a steep throughput cost.',
    },
  ],
  failureModes: [
    'Leader crash: after missed heartbeats (broker.session.timeout.ms, 9 s) the controller elects a new leader from the ISR and bumps the epoch. Producers see disconnects or NOT_LEADER_OR_FOLLOWER, refresh metadata and retry, and idempotence drops duplicates; writes pause ≈ 10 s.',
    'Stalled follower: while it stays in the ISR the HW cannot advance, so acks=all requests wait and may time out and retry; after 30–45 s it leaves and commits resume on 2 replicas. Alert on UnderReplicatedPartitions, as one more loss blocks writes.',
    'AZ outage: rack-aware placement leaves each partition 2 of 3 replicas, still meeting min ISR, and the 3-node KRaft quorum keeps a majority. Leaders move to the 8 surviving brokers (≈ 32% of NIC); on return, the AZ’s replicas catch up under throttles.',
    'Poison record: a consumer that keeps failing stalls that partition, and its lag grows alone. After N attempts the record goes to a dead-letter topic and the consumer commits past it; alert on per-partition lag and dead-letter rate.',
    'Hot key: one key at 20% of traffic puts 160 MB/s on one partition, 32× what its one consumer can process, so its lag grows without bound. Alert on per-partition bytes-in and lag; salt the key into sub-keys (losing order across them) or give it its own topic.',
  ],
  code: {
    label: 'TypeScript: a partition leader with ISR shrink and expand, a high watermark and acks=all gated by min ISR',
    language: 'TypeScript',
    code: `// Leader side of one partition in one leader epoch, after Kafka's Partition and Replica classes.

export interface ProduceResult {
  readonly baseOffset: number;
  readonly lastOffset: number;
  acked: boolean; // acks=all: set once the high watermark (HW) passes lastOffset
}

export interface LeaderConfig {
  readonly followerIds: readonly string[]; // the leader itself is always in sync
  readonly minInsyncReplicas: number; // topic min.insync.replicas; 3.7+ caps it at the RF
  readonly replicaLagTimeMaxMs: number; // broker default 30000
  readonly now: () => number; // injected monotonic millisecond clock
}

interface Follower {
  leo: number; // log end offset = latest fetch offset (acks all before it); drops after data loss
  fetchMs: number; // when that fetch arrived
  fetchLeaderLeo: number; // the leader's LEO at that moment
  caughtUpMs: number; // latest time it held everything the leader had
}

export class NotEnoughReplicasError extends Error {}

export class PartitionLeader<V> {
  private readonly log: V[] = []; // production: 1 GiB segment files, deleted by retention
  private readonly followers = new Map<string, Follower>();
  private readonly isr: Set<string>; // in-sync followers; Kafka commits changes via the controller
  private waiting: ProduceResult[] = []; // acks=all requests parked until the HW passes them
  private hw = 0; // consumers see offsets below it
  private readonly cfg: LeaderConfig;
  private readonly minIsr: number;

  constructor(cfg: LeaderConfig) {
    const ids = cfg.followerIds;
    if (ids.includes('') || new Set(ids).size !== ids.length) throw new RangeError('follower ids');
    const ok = (n: number) => Number.isSafeInteger(n) && n > 0;
    if (!ok(cfg.minInsyncReplicas) || !ok(cfg.replicaLagTimeMaxMs)) throw new RangeError('config');
    this.cfg = cfg;
    this.minIsr = Math.min(cfg.minInsyncReplicas, ids.length + 1);
    const t = cfg.now(); // every replica starts in sync with the empty log
    const fresh: Follower = { leo: 0, fetchMs: t, fetchLeaderLeo: 0, caughtUpMs: t };
    for (const id of ids) this.followers.set(id, { ...fresh });
    this.isr = new Set(ids);
  }

  state() { return { hw: this.hw, leo: this.log.length, isrFollowers: [...this.isr] }; }

  // acks=all. Production first drops retried batches by producer ID + sequence (idempotence)
  // and fails a waiter after request.timeout.ms (30 s); its batch may still commit later.
  produce(values: readonly V[]): ProduceResult {
    if (values.length === 0) throw new RangeError('empty batch');
    if (this.isr.size + 1 < this.minIsr) throw new NotEnoughReplicasError('NOT_ENOUGH_REPLICAS');
    const baseOffset = this.log.length;
    for (const v of values) this.log.push(v);
    const result = { baseOffset, lastOffset: this.log.length - 1, acked: false };
    this.waiting.push(result);
    this.advanceHighWatermark(); // a leader-only ISR commits at once
    return result;
  }

  fetch(followerId: string, offset: number): { records: V[]; hw: number } {
    const f = this.followers.get(followerId);
    if (f === undefined) throw new RangeError('unknown follower ' + followerId);
    this.checkOffset(offset);
    const now = this.cfg.now();
    // Kafka's rule: a follower that keeps pace under steady writes never counts as lagging.
    if (offset === this.log.length) f.caughtUpMs = now;
    else if (offset >= f.fetchLeaderLeo) f.caughtUpMs = f.fetchMs;
    f.leo = offset;
    f.fetchMs = now;
    f.fetchLeaderLeo = this.log.length;
    if (offset >= this.hw) this.isr.add(followerId);
    this.advanceHighWatermark();
    return { records: this.log.slice(offset), hw: this.hw }; // capped by replica.fetch.max.bytes
  }

  // Kafka runs this every replicaLagTimeMaxMs / 2: a stalled follower leaves in ~30-45 s.
  tick(): void {
    const now = this.cfg.now();
    for (const [id, f] of this.followers) {
      const stale = now - f.caughtUpMs > this.cfg.replicaLagTimeMaxMs;
      if (stale && f.leo < this.log.length) this.isr.delete(id);
    }
    this.advanceHighWatermark();
  }

  // Consumer fetch (read_uncommitted): only records below the HW are visible.
  read(offset: number): V[] {
    this.checkOffset(offset);
    return this.log.slice(offset, Math.max(offset, this.hw));
  }

  private advanceHighWatermark(): void {
    // Kafka 3.7+ freezes the HW below min ISR, so committed data is on >= minIsr replicas. Include
    // recently caught-up followers outside the ISR too, so continuous writes cannot outrun rejoin.
    if (this.isr.size + 1 >= this.minIsr) {
      const now = this.cfg.now();
      let next = this.log.length;
      for (const [id, f] of this.followers) {
        const recentlyCaughtUp = now - f.caughtUpMs <= this.cfg.replicaLagTimeMaxMs;
        if (this.isr.has(id) || recentlyCaughtUp) next = Math.min(next, f.leo);
      }
      this.hw = Math.max(this.hw, next); // the HW never moves backwards
    }
    for (const r of this.waiting) r.acked = r.lastOffset < this.hw;
    this.waiting = this.waiting.filter((r) => !r.acked);
  }

  private checkOffset(offset: number): void {
    const ok = Number.isSafeInteger(offset) && offset >= 0 && offset <= this.log.length;
    if (!ok) throw new RangeError('OFFSET_OUT_OF_RANGE'); // int64 in Kafka; exact to 2^53 here
  }
}`,
  },
  followUps: [
    {
      question: 'How do you add partitions to a keyed topic without breaking per-key order?',
      answer:
        'Adding partitions changes murmur2(key) % N, so a key’s new records can land on a different partition and be processed before its older ones. Options: over-provision at creation; pause producers, let consumers drain to zero lag, then add partitions and resume; or create a larger topic, move producers to it, and start each consumer group on it from the earliest offset once the group has drained the old topic.',
    },
    {
      question: 'How would you replicate across regions?',
      answer:
        'MirrorMaker 2, built on Kafka Connect, copies topics asynchronously to a cluster in another region and prefixes them with the source alias (us-west.events), so active-active flows do not loop. It also translates and copies consumer group offsets. Failover loses whatever had not replicated yet, and consumers may reprocess records since the last offset checkpoint.',
    },
    {
      question: 'Can Kafka serve as a work queue with per-message acknowledgment?',
      answer:
        'Not with consumer groups, whose parallelism is capped by partitions. Share groups (KIP-932, production-ready in 4.2) let many consumers read one partition: each record is locked to one consumer for 30 s by default and accepted, released or rejected; it is delivered at most 5 times by default, then archived or, since 4.4, optionally sent to a dead-letter topic. Per-key order is lost.',
    },
  ],
};
