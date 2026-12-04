import type { SystemDesignQuestion } from '../../types/system-design';

export const gameLeaderboard: SystemDesignQuestion = {
  slug: 'game-leaderboard',
  title: 'Design a real-time game leaderboard',
  difficulty: 'Easy',
  companies: ['Google', 'Meta', 'Airbnb'],
  prompt:
    'Design the leaderboard for an online multiplayer game with about 50 million players per season and 12 million daily actives. Game servers report the result of every finished match. Players see the global top 100, their own exact rank with the five players above and below them, and a board of just their friends. Rank changes should appear within a few seconds, and standings reset when a new season starts each month.',
  signals: [
    'Explains why rank is costly in a database (it counts every row above the player) and picks a structure with O(log N) rank, such as a sorted set or per-score counts.',
    'Pins down the score semantics (best, sum or rating) and makes updates idempotent: match IDs for sums, absolute totals written with ZADD GT to the derived index.',
    'States a tie policy players understand, such as competition ranks, and encodes the tie-break within the 2^53 exact-integer range of a double score.',
    'Treats the ranking index as derived and rebuildable from a durable store, and covers season rollover, forged results and hot top-of-board reads.',
  ],
  requirements: {
    functional: [
      'Accept match results from game servers and add each player’s points to their season total.',
      'Show the top 100 of the current season or of any finished season.',
      'Show a player’s exact rank and points with the five players above and below them.',
      'Show a friends board that ranks the player among up to 500 friends.',
      'Start a new season every month and keep each finished season’s final standings.',
    ],
    nonFunctional: [
      'Freshness: an accepted result is reflected in ranks within 5 s at p99.',
      'Read latency: p99 under 50 ms for top-100, rank and friends reads at a peak of ≈ 6,250/s.',
      'Correctness: retried, redelivered or reordered results never count twice and never lower a total.',
      'Durability: a result is acknowledged only after a replicated database commit; losing Redis delays ranks but loses no points.',
      'Availability: 99.9% for reads; game servers can report results while the ranking index is down.',
    ],
    outOfScope: [
      'Matchmaking and the game simulation; game servers are trusted to compute results.',
      'The social graph; an existing service returns a player’s friend IDs.',
      'Reward fulfillment and the internals of anti-cheat models; a fraud service flags suspicious accounts.',
    ],
  },
  estimates: [
    'Writes: 12M daily players × 8 matches = 96M score updates/day ÷ 86,400 s ≈ 1,110/s on average, ≈ 3,300/s at a 3× evening peak.',
    'Reads: 12M × 15 board views = 180M/day ≈ 2,080/s, ≈ 6,250/s at peak; at most 3 sorted-set calls per view plus writes ≈ 22,000 Redis commands/s, well within one primary.',
    'Memory: 50M members × ≈ 100 B (skip-list node, hash entry and a short player ID; confirm with MEMORY USAGE) ≈ 5 GB for the live season’s key, so one primary with replicas holds it.',
    'Rank in SQL: COUNT(*) on a points index walks every entry above the player, ≈ 25M for a median player, so 2,080 rank views/s would walk ≈ 52B entries/s. A sorted set is O(log N): log2(50M) ≈ 25.6.',
    'Tie-break bits: a 31-day season is 2,678,400,000 ms < 2^32 ≈ 4.29B, so time takes 32 bits and totals must stay below 2^21 = 2,097,152 to keep scores exact under 2^53; the 1,000,000-point cap does.',
    'Rebuild: 50M season_scores rows in batched ZADDs at an assumed 200,000 members/s ≈ 250 s ≈ 4 minutes, needed only if the primary and every replica are lost.',
  ],
  api: `POST /v1/matches                    game servers only (mTLS); matchId is the idempotency key
{ "matchId": "m_7f3k2", "endedAt": "2026-12-04T10:15:02.120Z",
  "awards": [{ "playerId": "p_1842", "points": 60 }, { "playerId": "p_77", "points": 0 }] }
-> 201 Created  { "seasonId": "2026-12", "status": "applied" }
-> 200 OK       { "seasonId": "2026-12", "status": "duplicate" }   (same matchId and awards)
-> 409 Conflict (matchId reused with different awards)
-> 400 Bad Request (points outside 0..100, repeated player, no awards or more than 100)
-> 422 (season already final, or endedAt in the future)  |  403 Forbidden (not a game server)

GET /v1/seasons/{seasonId}/top?limit=100             (limit <= 100; served from a 1 s cache)
-> 200 { "asOf": "2026-12-04T10:15:03Z", "players": 48211907,
         "entries": [{ "rank": 1, "playerId": "p_5", "points": 3410 }, ...] }

GET /v1/seasons/{seasonId}/players/{playerId}?around=5                       (around <= 25)
-> 200 { "rank": 41, "points": 1250, "players": 48211907,
         "entries": [5 above, the player, 5 below] }   (equal points share a rank: T41)
-> 404 Not Found (no result for this player this season)

GET /v1/seasons/{seasonId}/friends                     (the caller and up to 500 friends)
-> 200 { "entries": [{ "position": 1, "playerId": "p_77", "points": 1310 }, ...] }`,
  dataModel: `match_results     PostgreSQL, partitioned by season_id; one row per accepted match
  season_id       text         '2026-12', derived from ended_at
  match_id        text         set by the game server; primary key (season_id, match_id), and
                               a retry repeats ended_at, so it collides in the same partition
  server_id       text         authenticated game server (mTLS identity)
  ended_at        timestamptz  rejected if in the future or in a final season
  awards          jsonb        [{ player_id, points 0..100 }], 1..100 distinct players

season_scores     one row per (season, player); changed in the same transaction
  season_id       text         primary key (season_id, player_id)
  player_id       text
  points          int          0..1,000,000: LEAST(points + award, 1000000)
  reached_at      timestamptz  set to now() only when points change; the earlier time wins a tie
  banned          boolean      set by moderation; the projector turns it into ZREM
  row_version     bigint       incremented on every score or moderation change; never reset
  final_rank      int          competition rank, written when the season turns final
  final_position  int          unique display order; index (season_id, final_position)

seasons           season_id primary key, starts_at, ends_at, state: open | grace | final

Redis (primary + 2 replicas): a derived index, rebuildable from season_scores
  lb:{2026-12}:scores    sorted set; member = player_id,
                         score = points * 2^32 + (2^32 - 1 - ms from season start to reached_at)
  lb:{2026-12}:versions  hash; player_id -> last applied row_version, retained after removal`,
  architecture: {
    diagram: `+--------------+  POST /v1/matches  +-------------+
| Game servers |------------------->|  Match API  |
|   (mTLS)     |  matchId, awards   +------+------+
+--------------+                           | one transaction: match
                                           | row + points per player
                                           v
                   +----------------------------------------------+
                   | PostgreSQL: match_results, season_scores     |
                   | (source of truth and final standings)        |
                   +-----------------------+----------------------+
                                           | CDC, key = (season, player)
                                           v
                   +----------------------------------------------+
                   | Kafka --> Projector: ZADD GT absolute totals |
                   +-----------------------+----------------------+
                                           |
                                           v
+-------------+  ZRANGE REV, ZREVRANK  +--------------------------+
| Leaderboard |----------------------->| Redis lb:<season>        |
|     API     |  ZCOUNT, ZMSCORE       | primary + read replicas  |
+--+-------+--+                        +--------------------------+
   ^       | friend IDs
   |       v
   |   +--------------+
   |   | Social graph |
   |   +--------------+
Players (top 100 cached for 1 s per API server)`,
    flow: [
      'A game server posts each finished match with its matchId over mTLS; the Match API checks the caller, the awards (0–100 points, distinct players) and the season derived from endedAt.',
      'In one PostgreSQL transaction it inserts the match row (an existing matchId means a duplicate or a conflict) and adds each player’s points to season_scores, moving reached_at only when a total changes.',
      'CDC streams each changed season_scores row to Kafka keyed by season and player; the projector encodes points and reached_at into one score and applies ZADD GT to the season’s key.',
      'Reads: each API server refreshes the top 100 every second with ZRANGE 0 99 REV WITHSCORES; a rank request runs ZREVRANK, a ZRANGE of five positions on each side and ZCOUNT; a friends board is one ZMSCORE over friend IDs from the social graph, sorted in memory.',
      'Season end: after a 15-minute grace period the season turns final, a job writes final_rank and final_position to season_scores for past-season reads, and UNLINK removes the old key.',
    ],
  },
  deepDives: [
    {
      heading: 'Why rank needs more than a database index',
      points: [
        'With an index on (season_id, points) the top 100 is cheap, but a rank is not: SELECT COUNT(*) WHERE points > mine walks every entry above the player, ≈ 25M for a median player of 50M. A stored rank column is worse: a player who gains 60 points passes everyone in between, so one result can rewrite thousands of rows.',
        'A Redis sorted set pairs a hash table (O(1) ZSCORE) with a skip list (Pugh, CACM 1990) whose links record how many nodes they span, so summing spans along a search yields a rank. Redis promotes a node a level with probability 1/4; ZADD, ZREVRANK and ZCOUNT are O(log N), ZRANGE by position O(log N + M), and inserts only relink neighbors.',
        'For bounded integer scores, a Fenwick tree (Fenwick, 1994) over the number of players at each total answers "how many have more points" in O(log S) for S possible totals, however many players there are. The code sample uses one, and the same counts give percentiles.',
      ],
    },
    {
      heading: 'Score semantics, ties and idempotent updates',
      points: [
        'Pick the semantics first. A best-score board keeps each player’s maximum, which ZADD GT (Redis 6.2+) maintains idempotently. This board sums season points, 0–100 per match and capped at 1,000,000; a replayed ZINCRBY would count a match twice, so (season_id, match_id) keys match_results, and totals change in the same transaction.',
        'Redis receives absolute totals, never increments, through ZADD GT. Totals only grow, so a redelivered, reordered or stale change cannot lower a score. A Redis-only design would run SET NX EX on a per-match key and ZINCRBY in one Lua script, with a TTL longer than any retry window.',
        'Ties: Redis orders equal scores by member bytes, which players read as arbitrary. We show competition ranks (1, 2, 2, 4) and list ties by who got there first: score = points × 2^32 + (2^32 − 1 − ms since season start). Doubles are exact only up to 2^53, so totals must stay below 2^21; a rank is 1 + ZCOUNT from (points + 1) × 2^32 to +inf.',
      ],
    },
    {
      heading: 'Source of truth, rebuilds and seasons',
      points: [
        'PostgreSQL is the source of truth and Redis a derived index. The Match API answers only after the transaction commits to a synchronous standby, so a Redis outage delays rank updates but loses nothing; the projector drains the Kafka backlog when Redis returns.',
        'Each source row has a monotonic row_version that changes with points or moderation. A Redis Lua script compares it with lb:{2026-12}:versions and applies the row only when it is newer; the score and version keys share a hash tag so the check and write are atomic in Redis Cluster. Newer unbanned rows use ZADD GT, newer banned rows use ZREM, and the version hash keeps its tombstone after removal.',
        'A rebuild can scan season_scores while CDC stays live because both use that same version-fenced script. If a scan read an unbanned row at v7 and a ban at v8 lands first, the delayed v7 write is ignored instead of resurrecting the player. A nightly job compares pages with ZMSCORE to repair other drift.',
        'Each season has its own keys (lb:{2026-12}:scores and lb:{2026-12}:versions), so a reset is a new empty pair, and a result’s season comes from its ended_at. After a 15-minute grace period a job writes final_rank with RANK() OVER (ORDER BY points DESC), which gives competition ranks, and final_position in display order; past boards are range reads on (season_id, final_position), and UNLINK frees the keys in the background.',
      ],
    },
    {
      heading: 'Scaling out, friends boards and percentiles',
      points: [
        'A sorted set is one key, so it lives in one Redis Cluster hash slot on one node; at ≈ 5 GB and ≈ 22,000 commands/s that node suffices. Beyond that, score-range shards hold totals in [b(i), b(i+1)): the top 100 usually comes from the highest shard, and a position is 1 + the local ZREVRANK + the cached ZCARDs of higher shards, but totals drift upward, so boundaries need re-splitting.',
        'Hash shards by player stay balanced without re-splitting, but reads scatter and gather: rank = 1 + the sum of ZCOUNT above the player on every shard, and the top 100 merges each shard’s top 100. With 8 shards every rank fans out to 8 ZCOUNT calls instead of 1.',
        'Friends boards fan out on read: fetch up to 500 friend IDs, read their scores with one ZMSCORE (Redis 6.2+, O(N) in the IDs requested) and sort in memory. Keeping a sorted set per player, updated on every result, would cost ≈ 3,300 × 100 = 330,000 writes/s at 100 friends each.',
        'Far from the top, "top 37%" says more than rank 18,402,117 of 50M. Percentiles come from a histogram of players per total (the Fenwick counts, or ZCOUNT over score bands refreshed each minute) and stay cheap even when hash shards make exact ranks a fan-out.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Ranking index',
      choice: 'Redis sorted set for the live season, rebuilt from PostgreSQL',
      rationale:
        'O(log N) rank and neighbors from ≈ 5 GB of memory. A database index serves the top 100 well but counts rows for every rank; the cost is a second store, a CDC projector and a rebuild path.',
    },
    {
      decision: 'Tie policy',
      choice: 'Competition ranks; ties listed by who reached the total first',
      rationale:
        'Equal points share a rank (T41), which players accept as fair. Unique ranks make prize cutoffs exact; with shared ranks everyone tied at a cutoff qualifies, so rewards can exceed the slots.',
    },
    {
      decision: 'Sharding beyond one node',
      choice: 'Hash shards with scatter-gather reads',
      rationale:
        'Balanced without boundary moves as totals drift upward. Score-range shards make the top 100 one read and a rank one local call plus cached counts, but need re-splitting and concentrate top-board traffic on one shard.',
    },
    {
      decision: 'Long-tail rank',
      choice: 'Exact rank for everyone, with top X% derived from it',
      rationale:
        'Exact rank is one O(log N) call at this scale, and players chase exact positions. Histogram percentiles are the fallback if hash shards make ranks a fan-out; they are nearly free but hide small moves.',
    },
    {
      decision: 'Delivering updates',
      choice: 'Clients poll while the board is open; the top 100 is cached for 1 s',
      rationale:
        'Simple, cacheable and within the few-second goal. Pushing the top 100 over WebSockets would send every change to every open board; push is kept for rare events such as a friend passing you.',
    },
  ],
  failureModes: [
    'Duplicate or reordered results: a game server retries after a timeout, or CDC redelivers. The match_id key turns a retry into 200 duplicate and a reused ID with different awards into 409 plus an alert, and ZADD GT ignores any stale total.',
    'Redis primary loss: Sentinel promotes a replica, but asynchronous replication can drop the newest writes, so the projector rewinds its Kafka offsets a few minutes and replays absolute totals; if every copy is lost, rebuild from season_scores in ≈ 4 minutes.',
    'Hot top-of-board reads at season end or during a streamed tournament: each API server caches the top 100 for 1 s, so Redis sees one ZRANGE per server per second, and rank reads spread over replicas; alert on Redis CPU and p99 latency.',
    'Forged results: clients never report scores. Only game servers with mTLS certificates can post, points are bounded per match, and anomaly checks (points per hour, win streaks) hold outliers for review; a ban increments row_version and removes the member, while the retained version fence rejects delayed score writes.',
    'Season rollover race: a match ending at 23:59:58 is reported after midnight. Its season comes from ended_at, so it lands in the old season during the 15-minute grace period; later reports get 422 and are logged, and future ended_at values are rejected.',
  ],
  code: {
    label:
      'TypeScript: Fenwick-tree season board with idempotent match results, competition ranks and neighbors',
    language: 'TypeScript',
    code: `// One season's board as in Redis (score = points * 2^32 + 2^32 - 1 - ms): a matchId counts once,
// totals only grow, ties list the earliest achiever first; a Fenwick tree replaces the skip list.
export const MAX_MATCH_POINTS = 100;
export const MAX_SEASON_POINTS = 1_000_000;
export const MAX_PLAYERS_PER_MATCH = 100;
const ID = /^[A-Za-z0-9_-]{1,64}$/; // no ':' or ',', so a match fingerprint is unambiguous
export type Award = { playerId: string; points: number }; // points: integer 0..MAX_MATCH_POINTS
export type Standing = { playerId: string; points: number; rank: number }; // rank: 1, 2, 2, 4

function checkInt(n: number, min: number, max: number, name: string): number {
  if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
  throw new RangeError(name + ' must be an integer in ' + min + '..' + max);
}

export class SeasonLeaderboard {
  readonly maxPoints: number;
  private readonly tree: Uint32Array; // Fenwick tree: total p is counted at maxPoints - p + 1
  private readonly ties = new Map<number, Set<string>>(); // total -> players, earliest first
  private readonly totals = new Map<string, number>(); // player -> season points
  private readonly matches = new Map<string, string>(); // matchId -> awards, like match_results

  constructor(maxPoints = MAX_SEASON_POINTS) {
    this.maxPoints = checkInt(maxPoints, 1, 2 ** 24, 'maxPoints');
    this.tree = new Uint32Array(maxPoints + 2); // ~4 MB at the 1,000,000-point cap
  }

  get size(): number { return this.totals.size; } // ZCARD

  /** Applies a match once: 'applied' (201), 'duplicate' (200) or 'conflict' (409). */
  recordMatch(matchId: string, awards: readonly Award[]): 'applied' | 'duplicate' | 'conflict' {
    if (!ID.test(matchId)) throw new RangeError('invalid matchId');
    checkInt(awards.length, 1, MAX_PLAYERS_PER_MATCH, 'awards.length');
    const seen = new Set<string>();
    for (const { playerId, points } of awards) {
      if (!ID.test(playerId) || seen.has(playerId)) throw new RangeError('bad playerId');
      checkInt(points, 0, MAX_MATCH_POINTS, 'points');
      seen.add(playerId);
    }
    const fingerprint = awards.map((a) => a.playerId + ':' + a.points).sort().join(',');
    const prior = this.matches.get(matchId);
    if (prior !== undefined) return prior === fingerprint ? 'duplicate' : 'conflict';
    this.matches.set(matchId, fingerprint); // after validation, so a bad report burns no ID
    for (const { playerId, points } of awards) {
      const old = this.totals.get(playerId);
      const next = Math.min(this.maxPoints, (old ?? 0) + points); // saturates at the season cap
      if (old === next) continue; // an unchanged total keeps its place among the ties
      if (old !== undefined) this.place(playerId, old, -1);
      this.totals.set(playerId, next);
      this.place(playerId, next, 1);
    }
    return 'applied';
  }

  rank(playerId: string): number | undefined { // competition rank: 1 + players with more points
    const points = this.totals.get(playerId);
    return points === undefined ? undefined : this.countAbove(points) + 1;
  }

  top(k: number): Standing[] {
    return this.slice(1, checkInt(k, 0, 100, 'k')); // the API caps limit at 100
  }

  /** The player and up to n neighbors on each side in display order; undefined if unranked. */
  around(playerId: string, n: number): Standing[] | undefined {
    checkInt(n, 0, 25, 'n'); // the API caps around at 25
    const points = this.totals.get(playerId);
    if (points === undefined) return undefined;
    let position = this.countAbove(points) + 1;
    for (const id of this.ties.get(points) ?? []) { // O(ties); skip-list spans make it O(log N)
      if (id === playerId) break;
      position++;
    }
    return this.slice(Math.max(1, position - n), Math.min(n, position - 1) + 1 + n);
  }

  private place(playerId: string, points: number, delta: 1 | -1): void { // +1 appends, -1 removes
    const tied = this.ties.get(points) ?? new Set<string>();
    if (delta === 1) this.ties.set(points, tied.add(playerId));
    else if (tied.delete(playerId) && tied.size === 0) this.ties.delete(points);
    for (let i = this.maxPoints - points + 1; i < this.tree.length; i += i & -i) {
      this.tree[i] = (this.tree[i] ?? 0) + delta;
    }
  }

  private countAbove(points: number): number { // as score-range shards add up higher ZCARDs
    let sum = 0;
    for (let i = this.maxPoints - points; i > 0; i -= i & -i) sum += this.tree[i] ?? 0;
    return sum;
  }

  private slice(from: number, count: number): Standing[] { // from: a 1-based display position
    const out: Standing[] = [];
    for (let pos = from; out.length < count && pos <= this.size; pos = from + out.length) {
      let [i, left] = [0, pos]; // Fenwick descent: the last index whose prefix count is < pos
      for (let bit = 2 ** (31 - Math.clz32(this.tree.length - 1)); bit > 0; bit >>= 1) {
        const c = this.tree[i + bit] ?? Infinity; // past the end of the tree
        if (c < left) [i, left] = [i + bit, left - c];
      }
      const points = this.maxPoints - i; // index i + 1 holds the total at pos
      const rank = pos - left + 1; // the first position with this total
      let skip = left - 1; // players with this total shown before pos
      for (const playerId of this.ties.get(points) ?? []) {
        if (out.length === count) break;
        if (skip-- <= 0) out.push({ playerId, points, rank });
      }
      if (from + out.length === pos) throw new Error('index out of sync'); // never spin
    }
    return out;
  }
}`,
  },
  followUps: [
    {
      question: 'How would you add regional and weekly boards?',
      answer:
        'Each one is another totals row per player and another sorted set, written by the same transaction and projector: lb:{2026-12:eu}:scores or lb:{2026-W49}:scores, each with a matching version hash. Fix a player’s region for the season so they never sit on two regional boards. A result then costs one row update and one ZADD GT per board it belongs to, and a weekly key pair is dropped after its week plus the grace period.',
    },
    {
      question: 'What changes if the score is a skill rating that can go down?',
      answer:
        'Elo-style ratings move both ways, so ZADD GT would ignore real drops, and a plain ZADD lets a replayed old rating roll a player back. Version each row instead: the projector sends the rating with season_scores.version, and a Lua script applies it only if that version is newer than the one stored in a hash beside the sorted set. The tie encoding and the 2^53 budget still apply.',
    },
    {
      question: 'How would you show how far a player moved since yesterday?',
      answer:
        'Snapshot the distribution, not 50M ranks. At each day boundary store a histogram of players per total (GROUP BY points: at most 1,000,001 rows), and have a player’s first result of the day save their previous total and the date in season_scores. Yesterday’s rank is 1 + the players above that total in the histogram, or above the current total if they have not played today.',
    },
  ],
};
