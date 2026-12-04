import type { SystemDesignQuestion } from '../../types/system-design';

export const proximityService: SystemDesignQuestion = {
  slug: 'proximity-service',
  title: 'Design a proximity service (Yelp / nearby places)',
  difficulty: 'Medium',
  companies: ['Google', 'Meta', 'OpenAI', 'Uber'],
  prompt:
    'Design the nearby-places search behind an app like Yelp: given the user’s location, show restaurants, shops and gyms within a chosen radius (500 m to 20 km), filtered by category and "open now", ranked by distance or rating, and paginated. Owners add, edit and close places; a closure must vanish from results within a minute. Assume 80M places and 40M daily users who search about 6 times a day.',
  signals: [
    'Explains why separate lat and lng indexes cannot answer "within r of a point", and picks a cell scheme (geohash, quadtree, S2) that turns a circle into a few key ranges.',
    'Gets the geometry right: cells narrow with cos(latitude), circles cross cell edges, the 180° meridian and the poles, and every candidate gets an exact distance check.',
    'Sizes the index (≈ 2.6 GB for 80M places), sees that it fits in RAM, and replicates it to every search node instead of sharding a read-heavy workload.',
    'Separates retrieval from ranking: filters before the limit, "open now" in each place’s time zone, a Bayesian-average rating, cursor pagination and honest radius expansion.',
  ],
  requirements: {
    functional: [
      'Search by lat, lng and radius (500 m–20 km) with optional category and "open now" filters, sorted by distance or by a rating-and-distance score.',
      'Return 20 results per page with a stable cursor; when fewer than 10 places match, widen the radius up to 50 km and report the radius used.',
      'Fetch a place’s details (name, address, hours, rating, photos) by ID.',
      'Owners create, edit, move and close places.',
    ],
    nonFunctional: [
      'Search p99 < 200 ms server-side at ≈ 8,300 searches/s peak, with 99.99% availability.',
      'Freshness: creates, moves and closures reach search within 1 minute at p99.',
      'Completeness: no place inside the radius is ever missed, including at cell edges, near the poles and across the 180° meridian.',
      'Durability: an acknowledged edit is never lost; if the change pipeline stalls, search keeps serving the last good index.',
    ],
    outOfScope: [
      'Writing, moderating and ranking reviews and photos; search reads only each place’s rating sum and count.',
      'Map tiles, address geocoding and routing.',
      'Personalized ranking, ads and sponsored placement.',
    ],
  },
  estimates: [
    'Search load: 40M DAU × 6 = 240M searches/day ÷ 86,400 s ≈ 2,780/s; an evening peak of ≈ 3× gives ≈ 8,300/s.',
    'Edits: ≈ 500k/day ÷ 86,400 s ≈ 5.8/s, or ≈ 480 searches per edit; at ≈ 2 KB per change event that is ≈ 1 GB/day of CDC, so every node can apply every edit.',
    'Geo index: 8 B cell ID + 8 B place ID + 2 × 8 B coordinates = 32 B × 80M ≈ 2.6 GB, plus a 32 B ranking summary per place ≈ 5.1 GB: it fits in RAM on every search node.',
    'Details: ≈ 2 KB × 80M = 160 GB in a DB sharded by place_id; a 20-result page per search means 8,300 × 20 ≈ 166k detail reads/s at peak, mostly from cache.',
    'Cells: a length-6 geohash cell is ≈ 1.22 × 0.61 km at the equator but only ≈ 0.42 km wide at 70° N; its 3 × 3 block covers a 500 m circle only up to ≈ 65.8°.',
    'Query cost: ≤ 32 cells × 2 binary searches of ≈ 27 steps (log2 80M ≈ 26.3); covers span ≈ 2–5× the circle, so 1,000 matches ≈ 5,000 distance checks ≈ 0.5 ms at 100 ns each, ≈ 4 cores at 8,300/s.',
  ],
  api: `GET /v1/places/search?lat=37.7793&lng=-122.4193&radius_m=2000&category=cafe&open_now=true
    &sort=distance|best&limit=20&cursor=<opaque>
  200 { "radiusM": 5000,           // radius used: x2.5 per retry while < 10 places match
        "places": [{ "id": "p_8f3k2", "name": "Blue Fern Cafe", "lat": 37.7801,
                     "lng": -122.4187, "distanceM": 103, "rating": 4.6, "openNow": true }],
        "nextCursor": "eyJyIjo1MDAwLCJzIjoxMDMsImlkIjoicF84ZjNrMiJ9.<hmac>" }  // null at end
  400 lat outside [-90, 90], lng outside [-180, 180), radius_m outside [500, 20000], bad cursor

GET /v1/places/{placeId}
  200 { "id", "name", "address", "lat", "lng", "categoryIds", "hours", "timeZone",
        "rating", "ratingCount", "status", "version": 42 }   ETag: "42"      404 unknown

POST /v1/places                    Idempotency-Key: 5f1c0e2a-...
  { "name", "address", "lat", "lng", "categoryIds", "hours", "timeZone" }
  201 { "id": "p_9a1x7", "version": 1 }   // a retry with the same key returns the same 201
  422 point out of range, exactly (0, 0), or far from the geocoded address

PATCH /v1/places/{placeId}         If-Match: "42"
  { "status": "closed" } | { "lat", "lng" } | { "hours" }
  200 { "version": 43 }   412 changed since read   422 bad point`,
  dataModel: `places                  -- source of truth, sharded by hash(place_id)
  place_id      int8 PK       -- random 64-bit, never reused; an opaque string in the API
  name, address text
  lat, lng      float8        -- |lat| <= 90, -180 <= lng < 180, never exactly (0, 0)
  category_ids  int4[]        -- a 64-bit mask in the search summary
  hours         jsonb         -- weekly local-time intervals + dated overrides
  time_zone     text          -- IANA name, e.g. "Europe/Oslo"; DST applied at query time
  status        text          -- open | closed | deleted
  rating_sum    int8, rating_count int4   -- written by the reviews service
  version       int8          -- +1 per edit; ETag / If-Match; carried by CDC events

place_changes   Kafka topic, key = place_id: { place_id, version, op, lat, lng, summary }
snapshots       blob store, hourly: { kafka_offsets, geo[], summaries[], checksum }

geo node memory (full copy on every node, ~5.1 GB; x2 while swapping snapshots)
  geo        sorted (cell u64, place u64, lat f64, lng f64), 32 B each;
             cell = 9-char geohash in 45 bits, so a prefix is one contiguous range
  summaries  place -> { category mask u64, rating_sum u32, rating_count u32,
                        schedule_id u32, status u8, version u64 }   -- ~32 B
  schedules  schedule_id -> (weekly hours, IANA zone, overrides), shared by places
  overlay    place -> newest (version, entry or tombstone) since the snapshot,
             merged into every query (~21k edits/hour)`,
  architecture: {
    diagram: `+--------+  search  +----------------+ circle, filters +--------------+
| Client |--------->| Search service |---------------->| Geo node x N |
+--------+          | widen, rank,   |<----------------| full index:  |
    |               | paginate       | ids + meters    | sorted keys  |
    | owner edit    +----------------+                 | + overlay    |
    v                       | 20 ids                   +--------------+
+------------+              v                            ^         ^
| Places API |      +--------------+ miss +----------+   | tail    |
+------------+      | Detail cache |----->| DB read  |   |         |
    |               +--------------+      | replicas |   |         |
    | version+1             ^ evict       +----------+   |         |
    v                       |                            |         |
+-----------+  CDC  +---------------+                    |         |
| Places DB |------>| place_changes |--------------------+         |
| (sharded) |       | (Kafka)       |                              |
+-----------+       +---------------+                              |
    |                                                         load |
    | hourly export + offsets   +------------------+  snapshot     |
    +-------------------------->| Snapshot builder |---------------+
                                +------------------+`,
    flow: [
      'An owner’s edit goes through the Places API, which validates the point, bumps version and commits to the sharded Places DB; CDC publishes the row to place_changes, keyed by place_id.',
      'Every hour a snapshot builder takes a consistent DB export, records the Kafka offsets it reflects, and writes the sorted geo array, summaries and schedules to blob storage.',
      'A geo node loads the newest snapshot, replays place_changes from those offsets into its overlay, and joins the load balancer once caught up; then it tails the topic, seconds behind.',
      'A stateless search service validates the request and asks any geo node for the top 1,000 exact-radius matches that pass the category, status and "open now" filters, ordered by the requested final score.',
      'The geo node covers the circle with ≤ 32 geohash cells, scans their key ranges in the array and overlay, and returns candidates in the requested final order; it widens the radius if fewer than 10 match, then pages.',
      'Details for the 20 ids come from the detail cache (misses go to regional DB replicas; CDC events evict changed entries), returned with the radius used and a cursor.',
    ],
  },
  deepDives: [
    {
      heading: 'Choosing a spatial index',
      points: [
        'Indexes on lat and lng cannot answer "within 2 km": a query range-scans one of them, reading every place in a 4 km latitude band around the planet, and filters longitude afterward. A spatial index needs one key order in which points close in both dimensions sit close together.',
        'Geohash (Gustavo Niemeyer, 2008) bisects longitude and latitude alternately and spells each 5 bits as a base-32 character (no a, i, l or o). A cell is a prefix, so its places are one contiguous run of sorted keys, but neighbors across an edge may share nothing: points a meter apart around (0, 0) start with s, e, k and 7.',
        'A quadtree splits a square only where it holds more than, say, 100 places, so it adapts to density, but it is a pointer structure that is awkward to update concurrently. Google’s S2 has 64-bit cell IDs at levels 0–30, more uniform cells, and a coverer that fits a circle with a few cells (8 by default).',
        'PostGIS (ST_DWithin on a GiST-indexed geography column), Elasticsearch (geo_distance on geo_point, kept by Lucene in a block k-d tree) or Uber’s H3 hexagons (16 resolutions) also work. The whole geo array is only ≈ 2.6 GB, so each node keeps 9-character geohashes as 45-bit integers in a sorted array.',
      ],
    },
    {
      heading: 'Covering the circle without missing places',
      points: [
        'Geohash cells have a fixed size in degrees, so their east–west width shrinks with cos(latitude). The popular "user’s cell plus its 8 neighbors" is exact only when the circle reaches less than one cell north, south, east and west of the user, and near a pole no length satisfies that.',
        'Instead, bound the circle with Jan Philip Matuschek’s bounding coordinates: latitude ± r/R and longitude ± asin(sin(r/R) ÷ cos(lat)). The tempting (r/R) ÷ cos(lat) is too narrow at high latitudes, because the circle touches its east and west bounds poleward of its center, at latitude asin(sin(lat) ÷ cos(r/R)).',
        'If lat ± r/R reaches a pole, every meridian is within reach and the box spans all longitudes; if lng ± Δlng passes ±180°, the box splits in two. The boxes are covered at the finest geohash length that needs ≤ 32 cells (typically 7–8 for 50 m, 6 for 500 m, 5 for 2 km and 4 for 20 km), and each cell is one key range.',
        'Cells over-fetch (a cover typically spans ≈ 2–5× the circle’s area), so every candidate gets an exact haversine check on the same 6,371 km sphere as the box. The box is padded by 1 mm: without it, rounding can leave a place exactly r away just outside the box, in a cell that is never scanned.',
      ],
    },
    {
      heading: 'Filters, ranking and pagination',
      points: [
        'The geo node applies the category mask, status and "open now" before ranking; "open now" is computed per query from the place’s weekly hours in its IANA time zone. It selects the top 1,000 by the requested final score (distance or Bayesian rating × distance decay), not by distance before a "best" sort; production keeps that top set in a bounded heap.',
        'Ratings use a Bayesian average (C × m + Σ stars) ÷ (C + n) with prior m = 3.8 and weight C = 20: two 5-star reviews give (76 + 10) ÷ 22 ≈ 3.91, while 2,000 reviews averaging 4.6 give (76 + 9,200) ÷ 2,020 ≈ 4.59. The "best" sort multiplies this by a distance decay.',
        'Pages use an opaque, signed cursor holding the radius used and the last result’s (score, place_id); the next page re-runs the search and returns only results after it. OFFSET re-ranks from scratch, so a place that opens or closes between requests shifts later results into skips or repeats. The cursor’s price is that users cannot jump to an arbitrary page.',
        'When fewer than 10 places match, the service retries with 2.5× the radius, up to 50 km, and returns the radius it used, so the app can say "nothing within 2 km, showing within 5 km" instead of silently mixing distances.',
      ],
    },
    {
      heading: 'Serving fresh results from replicated nodes',
      points: [
        'Every geo node holds the full ≈ 5.1 GB index, so any node answers any query, no shard runs hot over a city center, and reads scale by adding nodes. Nodes are sized by RAM (two snapshots while swapping) and redundancy rather than CPU.',
        'A node boots from the newest hourly snapshot, replays place_changes from its recorded offsets, and serves once caught up. Later edits (≈ 21k per hour) go into an overlay that each query merges with the base array, skipping base entries the overlay replaced; the next snapshot folds them in.',
        'Each event carries the row’s version, and a node applies it only if it is newer than what it holds, so redelivery and reordering are harmless; a delete is a versioned tombstone. Keying the topic by place_id keeps each place’s events in order within one partition.',
        'Freshness is measured: nodes export consumer lag and the age of the newest applied event, and leave the load balancer beyond 30 s of lag. The same events evict the detail cache (60 s TTL as a backstop), and no cache stores "open now", which changes with the clock.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Spatial index',
      choice: 'Geohash keys in a sorted in-memory array',
      rationale:
        'Prefix ranges and binary search are simple, compact (32 B per place) and cheap to rebuild hourly. We accept cells that narrow with latitude and covers that over-fetch ≈ 2–5×; S2 is more uniform and covers tighter but adds a library dependency.',
    },
    {
      decision: 'Index placement',
      choice: 'Full copy on every node, not regional shards',
      rationale:
        'At ≈ 5.1 GB the index fits in RAM, so there is no scatter-gather, no hot shard and no special case at shard borders. In exchange every node applies every edit (only ≈ 5.8/s), and RAM per node grows with the catalog.',
    },
    {
      decision: 'Result accuracy',
      choice: 'Exact haversine filter after the cell scan',
      rationale:
        'Whole cells would include places well outside the radius and shift with the grid; the filter costs one distance check per candidate. We keep the spherical model: its error against the ellipsoid is typically within 0.3%, ≈ 6 m on a 2 km search.',
    },
    {
      decision: 'Freshness',
      choice: 'Hourly snapshot plus a CDC tail, not rebuilds alone',
      rationale:
        'A closure reaches search in seconds instead of at the next rebuild, and rebuilds stay hourly. The price is a Kafka topic, an idempotent versioned apply, an overlay merged into every query, and lag monitoring.',
    },
  ],
  failureModes: [
    'Missed places at cell edges, near the poles or across 180°: users in Fiji or Svalbard see thin or empty results. Bounding coordinates, the pole and antimeridian cases and the 1 mm pad prevent it; CI compares random and edge-case searches with a brute-force scan.',
    'A geo node lags place_changes, so a place closed minutes ago still appears. Nodes leave the load balancer beyond 30 s of lag, alerts fire on lag and event age, and the search service drops results whose freshly fetched details say closed.',
    'A 20 km search in a dense metro scans hundreds of thousands of entries, or a chain’s 20k-place import bloats the overlay; p99 climbs. Nodes keep the top 1,000 by the requested final score in a bounded heap; only distance ordering can stop at a spatial bound, while "best" needs a safe score upper bound or a full cover scan. Bulk imports wait for a snapshot.',
    'Bad coordinates: (0, 0) "Null Island", swapped lat/lng or a flipped sign put a café in the ocean, invisible to its neighbors. The Places API rejects or flags points far from the geocoded address, and a snapshot build fails loudly on an out-of-range point; nodes keep the last good one.',
    'Stale "open now": a cached page says open at 22:05 for a place that closed at 22:00, or a daylight saving switch shifts hours. The flag is computed per query from weekly hours and the IANA time zone, never cached, and holiday hours arrive as ordinary versioned edits.',
  ],
  code: {
    label:
      'TypeScript: geohash radius search that stays exact at cell edges, near the poles and across the antimeridian',
    language: 'TypeScript',
    code: `export interface Place { id: string; lat: number; lng: number }
export interface Hit<P extends Place> { place: Readonly<P>; meters: number }
export interface Box { south: number; west: number; north: number; east: number }
export type GeoIndex<P extends Place> = readonly { hash: string; place: Readonly<P> }[];

export const EARTH_RADIUS_M = 6_371_000; // mean radius; boxes and distances use the same sphere
export const MAX_RADIUS_M = 50_000;
export const MAX_LIMIT = 1_000; // matches returned after requested ranking
export const INDEX_LENGTH = 9; // 45-bit keys (packed into a u64 in production), ~4.8 m cells
export const MAX_CELLS = 32; // a cover uses the finest length that needs at most this many cells
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz'; // ascending ASCII, so string order = bit order
const RAD = Math.PI / 180;
const latBits = (len: number): number => Math.floor(2.5 * len); // bits alternate and
const lngBits = (len: number): number => Math.ceil(2.5 * len); // longitude goes first
const isPoint = (lat: number, lng: number) => Math.abs(lat) <= 90 && lng >= -180 && lng < 180;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const [a, b] = [Math.sin(((lat2 - lat1) * RAD) / 2), Math.sin(((lng2 - lng1) * RAD) / 2)];
  const h = a * a + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * b * b;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Slot after \`bits\` halvings; v >= mid goes up. Midpoints are exact, so slots never misround. */
function bisect(v: number, lo: number, hi: number, bits: number): number {
  let slot = 0;
  for (let b = 0; b < bits; b++) {
    const mid = (lo + hi) / 2;
    [slot, lo, hi] = v >= mid ? [2 * slot + 1, mid, hi] : [2 * slot, lo, mid];
  }
  return slot;
}
const rowOf = (lat: number, length: number): number => bisect(lat, -90, 90, latBits(length));
const colOf = (lng: number, length: number): number => bisect(lng, -180, 180, lngBits(length));

/** Interleaves column and row bits, column first, then spells each 5 bits as one character. */
function cellHash(row: number, col: number, length: number): string {
  const r = row.toString(2).padStart(latBits(length), '0');
  const c = col.toString(2).padStart(lngBits(length), '0'); // as long as r or one bit longer
  const bits = [...c].map((bit, i) => bit + r.charAt(i)).join('');
  return bits.replace(/[01]{5}/g, (five) => BASE32.charAt(parseInt(five, 2)));
}

export function encode(lat: number, lng: number, length: number): string {
  if (!isPoint(lat, lng)) throw new RangeError(\`bad point \${lat},\${lng}\`);
  if (!Number.isInteger(length) || length < 1 || length > 12) throw new RangeError('length 1-12');
  return cellHash(rowOf(lat, length), colOf(lng, length), length);
}

/** Cell bounds: [south, north) x [west, east), except that the top row also holds latitude 90. */
export function decode(hash: string): Box {
  if (!/^[0-9b-hjkmnp-z]{1,12}$/.test(hash)) throw new RangeError(\`bad geohash "\${hash}"\`);
  const box: Box = { south: -90, west: -180, north: 90, east: 180 };
  for (let k = 0; k < 5 * hash.length; k++) { // replay the halvings, longitude first
    const up = (BASE32.indexOf(hash.charAt(Math.floor(k / 5))) >> (4 - (k % 5))) & 1;
    const [lo, hi] = k % 2 === 0 ? (['west', 'east'] as const) : (['south', 'north'] as const);
    box[up ? lo : hi] = (box[lo] + box[hi]) / 2;
  }
  return box;
}

/** Matuschek's bounding coordinates of the circle, split in two at the antimeridian. */
export function boundingBoxes(lat: number, lng: number, radiusMeters: number): Box[] {
  const d = (radiusMeters + 0.001) / EARTH_RADIUS_M; // +1 mm: rounding may add a cell, never drop
  const [south, north, sinDLng] = [lat - d / RAD, lat + d / RAD, Math.sin(d) / Math.cos(lat * RAD)];
  if (south <= -90 || north >= 90 || sinDLng >= 1) { // a pole is inside: every meridian is hit
    return [{ south: Math.max(south, -90), west: -180, north: Math.min(north, 90), east: 180 }];
  }
  const dLng = Math.asin(sinDLng) / RAD; // d / cos(lat) is too narrow near the poles
  const box = (west: number, east: number): Box => ({ south, west, north, east });
  if (lng - dLng < -180) return [box(lng - dLng + 360, 180), box(-180, lng + dLng)];
  if (lng + dLng >= 180) return [box(lng - dLng, 180), box(-180, lng + dLng - 360)];
  return [box(lng - dLng, lng + dLng)];
}

/** Every cell of the finest length whose cover of the boxes needs at most MAX_CELLS cells. */
export function coverCells(boxes: readonly Box[]): string[] {
  for (let len = INDEX_LENGTH; ; len--) {
    const spans = boxes.map((b) => [rowOf(b.south, len), rowOf(b.north, len),
      colOf(b.west, len), colOf(b.east, len)] as const);
    const count = spans.reduce((n, [r0, r1, c0, c1]) => n + (r1 - r0 + 1) * (c1 - c0 + 1), 0);
    if (count > MAX_CELLS && len > 1) continue; // go coarser; length 1 has only 32 cells
    return spans.flatMap(([r0, r1, c0, c1]) =>
      range(r0, r1).flatMap((row) => range(c0, c1).map((col) => cellHash(row, col, len))));
  }
}

/** Immutable snapshot sorted by hash. A bad row fails the build; nodes keep the last snapshot. */
export function buildIndex<P extends Place>(places: Iterable<P>): GeoIndex<P> {
  const rows = [...places].map((p) =>
    ({ hash: encode(p.lat, p.lng, INDEX_LENGTH), place: Object.freeze({ ...p }) }));
  if (new Set(rows.map((r) => r.place.id)).size < rows.length) throw new Error('duplicate id');
  return rows.sort((a, b) => cmp(a.hash, b.hash));
}

function lowerBound<P extends Place>(index: GeoIndex<P>, key: string): number {
  let [lo, hi] = [0, index.length];
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    [lo, hi] = (index[mid]?.hash ?? key) < key ? [mid + 1, hi] : [lo, mid];
  }
  return lo;
}

/** Up to limit places within radiusMeters that pass keep, in the requested final order. */
export function nearby<P extends Place>(index: GeoIndex<P>, lat: number, lng: number,
  radiusMeters: number, limit: number, keep: (p: Readonly<P>) => boolean = () => true,
  order: (a: Hit<P>, b: Hit<P>) => number =
    (a, b) => a.meters - b.meters || cmp(a.place.id, b.place.id)): Hit<P>[] {
  if (!isPoint(lat, lng)) throw new RangeError(\`bad point \${lat},\${lng}\`);
  if (!(radiusMeters > 0 && radiusMeters <= MAX_RADIUS_M)) throw new RangeError('bad radius');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new RangeError('bad limit');
  const hits: Hit<P>[] = []; // production keeps a max-heap of size limit to bound memory
  for (const cell of coverCells(boundingBoxes(lat, lng, radiusMeters))) {
    // Hashes sharing a prefix form one contiguous run; '{' sorts right after 'z'.
    for (const { place } of index.slice(lowerBound(index, cell), lowerBound(index, cell + '{'))) {
      const meters = haversineMeters(lat, lng, place.lat, place.lng); // cells over-fetch: filter
      if (meters <= radiusMeters && keep(place)) hits.push({ place, meters });
    }
  }
  return hits.sort(order).slice(0, limit);
}`,
  },
  followUps: [
    {
      question: 'How would you support "search this area" as the user pans the map?',
      answer:
        'The viewport is already a lat/lng box: split it at 180° if needed, cover it with ≤ 32 cells, and filter candidates by the box, not by distance. Rank by rating rather than distance and cap at ≈ 200 pins. At low zoom, return counts per coarse cell; with sorted keys, a cell’s count is the difference of two binary searches.',
    },
    {
      question: 'What changes if the catalog grows 50× and no longer fits on one node?',
      answer:
        'At 4B places the geo array alone is ≈ 128 GB, so shard by cell-key ranges sized by place count, not area: dense cities get many small ranges, empty ocean a few huge ones. A search sends each cover cell only to the shards it overlaps, usually one or two, and merges their nearest-1,000 lists; S2’s Hilbert order usually needs fewer ranges per region than geohash’s Z-order.',
    },
    {
      question: 'How do you return the 20 nearest places with no radius at all?',
      answer:
        'Grow the radius (1, 4, 16, then 50 km) until at least 20 places pass the filters; everything within the final radius was checked, so its nearest 20 are exact. Or search best-first: a priority queue of cells keyed by minimum distance to the user, splitting coarse cells, until the 20th hit is nearer than the next cell.',
    },
  ],
};
