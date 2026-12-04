import type { SystemDesignQuestion } from '../../types/system-design';

export const metricsMonitoring: SystemDesignQuestion = {
  slug: 'metrics-monitoring',
  title: 'Design a metrics monitoring and alerting system (Datadog / Prometheus)',
  difficulty: 'Medium',
  companies: ['Google', 'Amazon', 'Meta', 'Netflix', 'Uber'],
  prompt:
    'Design an internal metrics monitoring and alerting platform, like Prometheus or Datadog, for about 100,000 hosts and their services. Agents collect counters, gauges and histograms every 10 seconds, teams chart anything from the last hour to the last year, and alert rules must page on-call engineers within a couple of minutes of a real problem. Teams are tenants, and the platform must keep working while the systems it watches fail.',
  signals: [
    'Treats cardinality, not sample volume, as the real limit: knows that a label such as user_id multiplies active series, and caps series per tenant at ingest.',
    'Lays out a write path of replicated in-memory heads with WALs, compressed immutable blocks in object storage and a compactor, and knows which tier serves which query.',
    'Aggregates correctly: rate before sum, counter resets, mergeable histograms instead of averaged percentiles, and rollups that keep count, sum, min and max.',
    'Makes alerts trustworthy: for durations against flapping, grouping and inhibition against storms, redundant Alertmanagers and a dead man’s switch for the platform itself.',
  ],
  requirements: {
    functional: [
      'Ingest counters, gauges and histograms, each series a metric name plus labels, from host agents and from short-lived jobs that push OTLP.',
      'Query with PromQL-style functions (rate, sum by, histogram_quantile) over ranges from minutes to 13 months, for dashboards and debugging.',
      'Run team-owned alert rules every 30 s with a for duration, then group, inhibit, silence and route notifications to pagers and chat.',
      'Isolate tenants: each team sees only its own series and has its own limits on active series, ingestion rate and query cost.',
    ],
    nonFunctional: [
      'Ingest 5M samples/s from 50M active series, with new samples queryable within 15 s of the scrape.',
      'Alert latency: a for: 1m rule pages within 90–130 s of a breach (scrape ≤ 10 s, evaluation ≤ 30 s, for 60 s, group_wait 30 s for a new group), plus ingest and delivery.',
      'Query latency: p99 under 1 s for last-hour panels and under 5 s for year-long panels, which read rollups.',
      'Retention: raw samples for 15 days, 5-minute and 1-hour rollups for 13 months; an acknowledged sample survives losing any one ingester or zone.',
      'Availability: 99.9% for ingest and queries and 99.99% for the alerting path, which runs in a failure domain separate from what it watches.',
    ],
    outOfScope: [
      'Log search and distributed tracing, which are separate systems.',
      'Per-customer and billing analytics over high-cardinality IDs, which belong in a columnar event store.',
      'The dashboard UI and on-call scheduling, which sit on top of our query and alerting APIs.',
    ],
  },
  estimates: [
    'Series: 100,000 hosts × 500 active series = 50M series; one sample per series every 10 s is 50M ÷ 10 = 5M samples/s, sharded by series across many ingesters.',
    'Raw size: 8 B timestamp + 8 B float = 16 B; 5M samples/s × 16 B = 80 MB/s ≈ 6.9 TB/day, so storing points uncompressed is a non-starter.',
    'Compressed: the Gorilla paper (VLDB 2015) reports ≈ 1.37 B per point, so 5M × 1.37 B ≈ 6.85 MB/s ≈ 592 GB/day; 15 days of raw ≈ 8.9 TB once replicas are merged, while 13 months of raw would be ≈ 234 TB.',
    'Rollups: each 5-minute window turns 30 raw samples into 5 aggregates (count, sum, min, max, counter); a 1-year panel reads 8,760 hourly points per series instead of 3,153,600 raw ones, 360× fewer.',
    'Ingesters: RF 3 means 150M in-memory series; at Grafana Mimir’s guide of 1 core and 2.5 GB per 300,000 series, that is ≈ 500 cores and ≈ 1.25 TB of RAM, so memory per series sizes the write tier.',
    'Reads: 15,000 panels refreshed every 30 s = 500 queries/s, while 150,000 rules every 30 s = 5,000 evaluations/s, 10× the dashboard load, so rulers are sharded and get their own queriers.',
  ],
  api: `Write path (an auth gateway sets the tenant in the X-Scope-OrgID header)
POST /api/v1/push         Prometheus remote-write protobuf, snappy-compressed, from agents
  { timeseries: [{ labels: [{ name, value }], samples: [{ timestamp_ms, value }] }] }
  200  stored on 2 of 3 ingesters; resending is safe: a series keeps one value per timestamp
  400  bad label, too old, > 10 min ahead or over the tenant series limit: do not retry;
       the body names the metric and label
  429  ingestion rate limit: back off (Prometheus retries a 429 only if retry_on_http_429)
  5xx  retry with backoff; the agent keeps unsent samples in its WAL
POST /otlp/v1/metrics     OTLP push from short-lived jobs; same validation and limits

Read path
GET  /api/v1/query_range?query=<PromQL>&start=<unix s>&end=<unix s>&step=30s
     e.g. sum by (service) (rate(http_requests_total{env="prod"}[5m]))
  200  { resultType: "matrix", result: [{ metric: { service }, values: [[t, "v"]] }] }
GET  /api/v1/cardinality/label_names?limit=20   labels with the most values

Rules and alerting
PUT  /api/v1/rules/{namespace}  groups: [{ name, interval: 30s, rules: [{ alert, expr, for }] }]
POST /api/v2/alerts             rulers -> every Alertmanager replica, never load-balanced
POST /api/v2/silences           { matchers, startsAt, endsAt, createdBy, comment } -> { silenceID }`,
  dataModel: `Series identity (per tenant)
  labels      sorted name=value pairs incl. __name__; an empty value means "no such label"
  shard key   hash(tenant, sorted labels) -> ring -> 3 ingesters in different zones
  series ref  integer ID an ingester assigns when the series first appears

Ingester head (memory + local SSD), one TSDB per tenant
  series      ref -> labels, open chunk (<= 120 samples = 20 min at 10 s), closed chunks
  postings    "label=value" -> sorted series refs, e.g. service="api" -> [12, 87, 913]
  WAL         128 MB segments, replayed on restart; truncated after each 2 h block upload

Block in object storage (2 h; the compactor merges them into 12 h and 24 h)
  <tenant>/<ULID>/meta.json   minTime, maxTime, source blocks, resolution raw | 5m | 1h
  <tenant>/<ULID>/chunks/     Gorilla chunks: delta-of-delta timestamps, XOR-ed floats
  <tenant>/<ULID>/index       symbols, series -> chunk refs, postings
  rollup chunks               per 5m or 1h window: count, sum, min, max, counter

Alerting state (a hash ring gives each rule group to one ruler)
  rule group  tenant, name, interval 30s, rules[] (alert, expr, for, labels)
  alert       fingerprint(labels) -> pending | firing, activeSince (also in the
              ALERTS_FOR_STATE series), value
  silences    matchers, startsAt, endsAt; gossiped with the notification log`,
  architecture: {
    diagram: `+---------------------------+    +-----------------------+
| 100k hosts: agent scrapes |    | Batch jobs: OTLP push |
| locally, WAL for outages  |    | when they finish      |
+-------------+-------------+    +-----------+-----------+
              | remote write, batched        |
              v                              v
+-------------+------------------------------+-----------+
| Distributors: tenant ID, validation, rate limits;      |
| hash(tenant, labels) -> 3 ingesters, 2 acks            |
+-----------+--------------------------------------------+
            v
+-----------+-----------+ 2 h blocks +--------------+   +--------------+
| Ingesters (RF 3):     |----------->| Object       |<->| Compactor:   |
| WAL, head, series cap |            | storage      |   | dedupe,      |
+-----------+-----------+            +------+-------+   | 12 h + 24 h, |
            |                               v           | rollups      |
            |                      +--------+-------+   +--------------+
            | last 13 h            | Store gateways |
            |                      +--------+-------+
            v                               v  older than 12 h
+-----------+-------------------------------+---------+
| Query frontend (split by day, cache) -> queriers:   |
| merge ingesters + blocks, dedupe replicas, PromQL;  |
| separate querier pools for dashboards and rules     |
+---------+---------------------------+---------------+
          ^                           ^
+---------+--------+    +-------------+------+    +------------------+
| Grafana          |    | Rulers, sharded:   |--->| Alertmanager x 3 |
| dashboards       |    | each group / 30 s  |    | (gossip): group, |
+------------------+    +--------------------+    | inhibit, silence |
Meta-monitoring + always-firing Watchdog          +--------+---------+
--> external heartbeat service                             v pager, chat`,
    flow: [
      'Every 10 s each host’s agent scrapes local exporters, records up = 0 for failed targets, drops denied labels and remote-writes compressed batches, buffering them in its WAL while the backend is down.',
      'Distributors read the tenant ID set by the auth gateway, validate labels and timestamps, apply rate limits, hash tenant plus sorted labels onto the ring and write each series to 3 ingesters in different zones, acknowledging after 2.',
      'Ingesters enforce series limits, write a WAL, append to an in-memory head and upload a block every 2 h; the compactor dedupes replicas, builds 12 h and 24 h blocks and writes 5-minute and 1-hour rollups.',
      'The query frontend splits Grafana’s queries by day, serves cached days and fans out to queriers, which read the last 13 h from ingesters and older blocks, or rollups for long ranges, via store gateways.',
      'Rulers split rule groups through a hash ring and evaluate each every 30 s on their own queriers; firing and resolved alerts go to all 3 Alertmanager replicas, and firing ones are re-sent every minute.',
      'Alertmanager groups alerts, waits 30 s to batch a new group, applies inhibitions and silences and notifies pager or chat; replicas gossip so one page goes out, and the Watchdog alert keeps an external heartbeat alive.',
    ],
  },
  deepDives: [
    {
      heading: 'Collection and the cardinality problem',
      points: [
        'Pull, as in Prometheus scraping, gives health for free: each scrape records up = 1 or 0, so a dead target shows up instead of going quiet; push suits short-lived jobs and NAT. Our host agent does both, like Prometheus’s agent mode (2021): it scrapes locally, pushes batches and buffers in a WAL during outages.',
        'A series is a metric name plus its full label set, so series multiply: 50 endpoints × 8 status codes × 3 methods × 200 pods = 240,000 for one metric. A user_id or request_id label makes that unbounded, and churn hurts too: a pod label that changes on every deploy leaves dead series in ingester memory for hours.',
        'Defend at every layer: agents drop risky labels with relabel rules; ingesters cap each tenant’s in-memory series (Grafana Mimir’s default is 150,000 before replication) and reject new ones with a 400 naming the metric; a cardinality API ranks labels by value count, and a series-growth alert pages the owners.',
      ],
    },
    {
      heading: 'Write path: replicated heads, blocks and compaction',
      points: [
        'Distributors hash tenant plus sorted labels onto a ring and write each series to 3 ingesters, succeeding once 2 acknowledge, as Cortex and Grafana Mimir do. Zone-aware placement puts the copies in 3 zones, and shuffle sharding pins each tenant to a subset of ingesters, so a noisy tenant cannot hurt everyone.',
        'Each ingester runs a Prometheus TSDB per tenant: samples go to a WAL, then to an in-memory head with one open chunk per series, cut at 120 samples (20 minutes at 10 s). Every 2 hours the head becomes an immutable block: chunks plus an inverted index from label pairs to sorted series IDs, so a selector is a postings intersection.',
        'Chunks use Gorilla encoding (Pelkonen et al., VLDB 2015, Facebook): timestamps become deltas of deltas, so a steady 10 s interval costs 1 bit, and each value is XORed with the previous one, so an unchanged value costs 1 bit. The paper measured ≈ 1.37 bytes per 16-byte point; the Prometheus docs quote 1–2 bytes per sample.',
        'The compactor merges all ingesters’ blocks for each 2 h range, dropping the replicas’ duplicate samples (vertical compaction), then joins those into 12 h and 24 h blocks, as Mimir does by default. Queriers read the last 13 h from ingesters and anything older than 12 h through store gateways; the overlap covers blocks not yet queryable.',
      ],
    },
    {
      heading: 'Rollups and aggregations that stay correct',
      points: [
        'Rollups keep count, sum, min and max per series and window, so an average stays exact as sum ÷ count and a one-sample spike survives in max; Thanos adds a counter aggregate that respects resets. Thanos downsamples to 5 minutes after ≈ 40 hours and to 1 hour after ≈ 10 days, to speed up long queries rather than to save space.',
        'Never average percentiles: the mean of 200 hosts’ p99s is not the fleet’s p99, and summary quantiles cannot be aggregated. Histogram buckets can: sum each bucket’s rate across hosts, then interpolate, as in histogram_quantile(0.99, sum by (le) (rate(http_seconds_bucket[5m]))), with a bucket edge at each SLO threshold.',
        'A 12-bucket classic histogram costs 14 series per label set, counting _sum and _count, and the bucket width caps its accuracy. Native histograms (stable since Prometheus v3.8) keep sparse exponential buckets in one series, and DDSketch (Masson, Rim and Lee, VLDB 2019, Datadog) bounds every quantile’s relative error while staying fully mergeable.',
        'Counters only rise until their process restarts at 0, so increase treats any drop as a reset: samples 10, 20, 5, 15 grow by 10 + 5 + 10 = 25, not 5. Apply rate per series and then sum, never the reverse, since one reset inside a sum looks like a reset of the total. Prometheus also extrapolates to the window edges, so results can be non-integers.',
      ],
    },
    {
      heading: 'Alerting people can trust',
      points: [
        'Rulers evaluate each group every 30 s, and each label set the expression returns is an alert instance. A new instance is pending and fires only if it holds at every evaluation for the rule’s for duration, so a 60 s breach never pages a for: 2m rule. A pending instance that clears just disappears; a firing one sends a resolved notice.',
        'Failover must not reset timers or lose pages. If a ruler dies, the ring hands its groups to peers, and Mimir’s ruler restores long for timers from the ALERTS_FOR_STATE series, so a for: 30m rule does not start over. Firing alerts are re-sent every minute with an end time 4 minutes ahead, so a lost send does no harm and a dead ruler’s alerts expire.',
        'Alertmanager turns many alerts into few pages: it groups by labels such as alertname and cluster, waits group_wait (30 s by default) to batch a new group, sends changes at most every group_interval (5 min) and repeats every repeat_interval (4 h). Inhibit rules mute symptoms while a matching cause fires; silences mute planned work.',
        'Rulers send every alert to all 3 Alertmanager replicas, never through a load balancer, as Alertmanager’s README advises; replicas gossip a notification log and each waits its position × 15 s, so a partition yields duplicates, not silence. A separate meta-monitoring cluster watches the platform, and an always-firing Watchdog alert feeds an external heartbeat.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Collection model',
      choice: 'Host agents scrape locally and push with remote write',
      rationale:
        'We keep pull’s up signal and per-target control without the backend dialing 100,000 hosts through NAT and firewalls, and the agent’s WAL rides out backend outages. We lose a central list of what should exist, so an inventory check alerts on agents that go silent.',
    },
    {
      decision: 'Storage tier',
      choice: 'Recent hours in ingester memory, older data as blocks in object storage',
      rationale:
        'Object storage is cheap, durable and needs no rebalancing, so most components stay stateless. A single Prometheus on local disk is simpler and fast for one team, but one machine’s memory caps it and its history dies with the disk. We pay in components and upload delay.',
    },
    {
      decision: 'Retention',
      choice: 'Raw for 15 days, 5-minute and 1-hour rollups for 13 months',
      rationale:
        'Raw data for 13 months would take ≈ 234 TB, against ≈ 8.9 TB for 15 days, and hourly rollups cut a year-long panel’s reads 360×. Thanos notes that rollup blocks are nearly as big as raw ones, so the saving comes from deleting raw early, and old incidents lose 10 s zoom.',
    },
    {
      decision: 'Percentiles',
      choice: 'Histograms or mergeable sketches instead of client-side summaries',
      rationale:
        'Bucket counts add across hosts and time, so a fleet-wide p99 can be sliced by any label after the fact. Summaries compute accurate per-process quantiles that cannot be combined; histograms give up some precision, bounded by the bucket layout or a sketch’s relative error.',
    },
    {
      decision: 'Where rules run',
      choice: 'Central sharded rulers over the shared store',
      rationale:
        'Central rules see every host and cluster, so they can aggregate globally, and one place enforces limits. A Prometheus per cluster, evaluating next to the data, pages faster and survives a central outage; our separate meta-monitoring covers that gap.',
    },
  ],
  failureModes: [
    'Cardinality explosion: a deploy adds a request_id label and one service mints millions of series, filling ingester memory. The tenant’s series limit rejects new series with a 400 naming the metric, a series-growth alert pages the owners, and a relabel rule drops the label.',
    'Ingester crash: its in-memory head is lost, but each series has 2 other replicas, so writes still reach quorum and queriers dedupe the survivors. On restart it replays its WAL before serving; with zone-aware placement, only a second failure in another zone can break quorum.',
    'Monitoring down during an incident: a network or region failure takes out the platform along with what it watches, just when dashboards matter most. It runs in its own failure domain, meta-monitoring watches it, and the external heartbeat pages when the Watchdog stops.',
    'Alert storm: a core switch fails and thousands of host alerts fire, burying the cause. Grouping by alertname and cluster turns them into a few pages, an inhibit rule mutes host alerts while the switch alert fires, and a paging gateway caps pages per team and summarizes the rest.',
    'Late or skewed samples: an agent replays a long backlog, or a host clock drifts. With no out-of-order window (the default), the TSDB rejects samples older than a series’ newest or ≈ 1 h behind the head; samples > 10 min ahead are refused, and node_timex_offset_seconds flags drift.',
  ],
  code: {
    label: 'TypeScript: alert-rule evaluator with pending, firing and resolved states, plus a reset-aware increase()',
    language: 'TypeScript',
    code: `import { createHash } from 'node:crypto';

export type Labels = Readonly<Record<string, string>>;
export type Breach = { labels: Labels; value: number }; // one series the expression returned
export type Rule = { name: string; forMs: number; labels: Labels };
export interface AlertInstance {
  labels: Labels;
  state: 'pending' | 'firing'; // inactive instances are simply absent
  activeSince: number; // first breaching evaluation of the current run
  value: number;
}
export type RuleState = { lastEvalMs: number; alerts: ReadonlyMap<string, AlertInstance> };
export type Notification = { kind: 'firing' | 'resolved'; fingerprint: string; labels: Labels };
export type Sample = { t: number; v: number }; // t in epoch ms

export const INITIAL_STATE: RuleState = { lastEvalMs: -1, alerts: new Map() };

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Order-independent identity of a label set; an empty value means the label is absent. */
export function fingerprint(labels: Labels): string {
  const pairs = Object.entries(labels).filter(([, v]) => v !== '');
  pairs.sort(([a], [b]) => byKey(a, b));
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

/** As in Prometheus: series labels minus __name__, rule labels win, alertname is set. */
function alertLabels(series: Labels, rule: Rule): Labels {
  const merged = Object.entries({ ...series, ...rule.labels, alertname: rule.name });
  // fromEntries defines own properties, so even "__proto__" stays a plain label.
  return Object.fromEntries(merged.filter(([k, v]) => k !== '__name__' && v !== ''));
}

/** One evaluation by the group's owning ruler (one writer, no locks); never mutates prev. */
export function evaluateRule(
  prev: RuleState,
  breaching: readonly Breach[],
  nowMs: number,
  rule: Rule,
): { state: RuleState; notifications: Notification[] } {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError('bad nowMs');
  if (!Number.isSafeInteger(rule.forMs) || rule.forMs < 0) throw new RangeError('bad forMs');
  if (rule.name === '') throw new RangeError('rule needs a name');
  if (nowMs < prev.lastEvalMs) throw new RangeError('evaluation time went backward');
  if (nowMs === prev.lastEvalMs) return { state: prev, notifications: [] }; // retry: no-op

  const alerts = new Map<string, AlertInstance>(); // breaching series only, so bounded
  const notifications: Notification[] = [];
  for (const { labels: series, value } of breaching) {
    const labels = alertLabels(series, rule);
    const fp = fingerprint(labels);
    // Two series that collapse into one label set would share a timer; Prometheus rejects it.
    if (alerts.has(fp)) throw new Error('duplicate alert label set ' + JSON.stringify(labels));
    const old = prev.alerts.get(fp);
    const activeSince = old?.activeSince ?? nowMs;
    const firing = old?.state === 'firing' || nowMs - activeSince >= rule.forMs;
    if (firing && old?.state !== 'firing') {
      notifications.push({ kind: 'firing', fingerprint: fp, labels });
    }
    alerts.set(fp, { labels, state: firing ? 'firing' : 'pending', activeSince, value });
  }
  for (const [fp, old] of prev.alerts) {
    // A pending instance that clears vanishes quietly (flap protection); a firing one resolves.
    if (old.state === 'firing' && !alerts.has(fp)) {
      notifications.push({ kind: 'resolved', fingerprint: fp, labels: old.labels });
    }
  }
  notifications.sort((a, b) => byKey(a.fingerprint, b.fingerprint));
  return { state: { lastEvalMs: nowMs, alerts }, notifications };
}

/**
 * Observed counter growth over time-sorted samples; any drop is a restart from 0, so
 * 10, 20, 5, 15 -> 25. Unlike PromQL increase(), no extrapolation to the window edges.
 */
export function increase(samples: readonly Sample[]): number | undefined {
  let total = 0;
  let distinct = 0;
  let prev: Sample | undefined;
  for (const s of samples) {
    if (!Number.isSafeInteger(s.t)) throw new RangeError('timestamps must be integer ms');
    if (!Number.isFinite(s.v) || s.v < 0) throw new RangeError('counters are finite and >= 0');
    if (prev !== undefined && s.t <= prev.t) {
      if (s.t < prev.t) throw new RangeError('samples must be sorted by time');
      // Replicas return identical copies, merged here; two values at one time are corruption.
      if (s.v !== prev.v) throw new RangeError('two values for one timestamp');
      continue;
    }
    if (prev !== undefined) total += s.v >= prev.v ? s.v - prev.v : s.v;
    prev = s;
    distinct += 1;
  }
  return distinct < 2 ? undefined : total; // growth needs two distinct timestamps
}`,
  },
  followUps: [
    {
      question: 'How would you alert on an SLO instead of a raw threshold?',
      answer:
        'Alert on error-budget burn rate. A 99.9% SLO leaves a 0.1% budget; burning it 14.4× faster than sustainable spends 2% of a 30-day budget in an hour. The Google SRE Workbook pages when both the 1-hour and 5-minute error ratios exceed 14.4 × 0.1%, and when the 6-hour and 30-minute ratios exceed 6 × 0.1% (5% of the budget); the short window lets the page clear soon after recovery.',
    },
    {
      question: 'Product wants latency per customer for 5 million customers. Do you add a customer_id label?',
      answer:
        'No. 5 million values times the existing label combinations would blow through any tenant’s series limit, and most of those series would sit nearly idle in ingester memory. Keep bounded labels such as tier and region, attach exemplars (trace IDs of sample requests) so an outlier leads to its request, and send per-customer data as events to a columnar store that answers top-K queries.',
    },
    {
      question: 'How does the design change across several regions?',
      answer:
        'Each region keeps its own write path, storage, rulers and Alertmanagers, so it can still alert on itself when cut off; no page should depend on a WAN link. Global dashboards fan out to each region’s query frontend and merge the results, marking data as partial when a region is unreachable. Global rules run on small recording-rule aggregates that each region forwards, and each region’s meta-monitoring watches a neighbor.',
    },
  ],
};
