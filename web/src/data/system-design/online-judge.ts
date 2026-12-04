import type { SystemDesignQuestion } from '../../types/system-design';

export const onlineJudge: SystemDesignQuestion = {
  slug: 'online-judge',
  title: 'Design LeetCode (an online judge with contests)',
  difficulty: 'Medium',
  companies: ['Google', 'Amazon', 'Meta'],
  prompt:
    'Design an online judge like LeetCode. Users browse about 3,000 problems, write code in one of ten languages, Run it on sample tests and Submit it for judging on hidden tests, getting a verdict (Accepted, Wrong Answer, Time Limit Exceeded, Memory Limit Exceeded, Runtime Error or Compile Error) within seconds. Weekly two-hour contests draw 40,000 people to a live ranking. Assume 2M daily active users; all submitted code is hostile.',
  signals: [
    'Treats submitted code as hostile: a second boundary (a microVM or gVisor) around it, with seccomp, cgroup limits, no network and an output cap inside.',
    'Builds a queued judging pipeline in which retries, double clicks and dead workers cannot produce lost, duplicate or stale verdicts.',
    'Makes timing fair and repeatable: CPU time from cgroups, dedicated cores, limits calibrated on reference solutions and a rule for borderline results.',
    'Plans for contest spikes (pre-scaling, cached test data, snapshot standings) and integrity: correct ICPC penalties, rejudges, the freeze and plagiarism checks.',
  ],
  requirements: {
    functional: [
      'Browse and search problems, each with a statement, samples, time and memory limits and an acceptance rate.',
      'Run code on the samples or custom input and see its output, errors and runtime within seconds.',
      'Submit for judging on hidden tests and get a verdict (Output Limit Exceeded too), the first failing test’s index, and peak CPU time and memory.',
      'Contests: registration, a timed window, a live ICPC-style ranking that freezes for the last 30 minutes, rejudges and a plagiarism review afterward.',
    ],
    nonFunctional: [
      'Isolation: hostile code cannot read hidden answers, reach the network, keep anything between submissions or slow other users’ runs.',
      'Latency: verdicts in p50 < 5 s and p99 < 15 s from submit, queueing included, outside contest bursts; Runs in p50 < 3 s.',
      'Fairness: a program’s CPU time varies by less than 5% across judge hosts.',
      'Durability: an acknowledged submission is never lost and gets exactly one final verdict; submit and results are 99.95% available.',
      'Freshness: contest verdicts reach the standings within 5 s; a rejudge corrects the board within minutes.',
    ],
    outOfScope: [
      'Authoring problems and producing or validating test data.',
      'Discussion forums, editorials, payments and interview-prep features.',
      'Interactive problems (see the follow-ups) and IOI-style partial scoring by subtask.',
    ],
  },
  estimates: [
    'Practice: 2M DAU × 3 submissions = 6M/day ÷ 86,400 s ≈ 69/s, plus about as many Runs, so ≈ 140 judge jobs/s outside contests.',
    'Contest: 40,000 participants × 12 submissions = 480,000 ÷ 7,200 s ≈ 67/s over 2 h, but the opening spikes: 1.5 jobs each in the first 5 minutes = 60,000 ÷ 300 s = 200 jobs/s.',
    'CPU: a submission costs ≈ 4 CPU-s (≈ 1.5 s compile + up to 60 tests) and a Run ≈ 2, so practice keeps 69 × 4 + 69 × 2 = 414 cores busy; a contest opening adds up to 200 × 4 = 800, ≈ 1,214 in all.',
    'Fleet: 1,214 ÷ 32 physical cores per host ≈ 38 hosts, ≈ 49 with 30% headroom, versus ≈ 17 for average practice load (414 ÷ 32 × 1.3), so scale from the contest calendar, not queue depth.',
    'Storage: 6M sources × 4 KB ≈ 24 GB/day ≈ 8.8 TB/year. Test data: 3,000 problems × ≈ 50 MB = 150 GB, so every judge host can cache all of it on NVMe, keyed by SHA-256.',
    'Standings: 40,000 rows × ≈ 100 B ≈ 4 MB; a sort is ≈ 40,000 × log2 40,000 ≈ 610,000 comparisons, tens of milliseconds, so rebuild a snapshot every second and serve it through the CDN.',
  ],
  api: `GET  /v1/problems?tag=graphs&cursor=c1  -> 200 { "items": [...], "next": "c2" }
GET  /v1/problems/{slug}  -> 200 { "statement": "...", "samples": [...],
                                   "limits": { "cpuMs": 2000, "memoryBytes": 268435456 } }
POST /v1/runs  { "slug": "merge-intervals", "language": "cpp17", "source": "...", "stdin": "..." }
     -> 202 { "runId": "r_8f2c" }      (omit stdin to run the samples; results kept 24 h)
GET  /v1/runs/{id}  -> 200 { "status": "DONE", "results": [{ "stdout": "...", "cpuMs": 3 }] }

POST /v1/submissions   Idempotency-Key: 5b1f0c7e-2d4a-4f6e-9a51-0c2b7e1d9f33
     { "slug": "merge-intervals", "language": "cpp17", "source": "...", "contestId": "w412" }
     -> 202 { "submissionId": "4419027311", "status": "QUEUED", "etaSec": 4 }
     -> 400 source over 64 KB or unknown language | 403 contest not running | 429
GET  /v1/submissions/{id}  -> 200 { "status": "JUDGED", "verdict": "WA", "failedTest": 17,
                                   "cpuMs": 412, "memoryBytes": 31457280 }
GET  /v1/submissions/{id}/events  (SSE: QUEUED, COMPILING, RUNNING 12/60, JUDGED, then close)

GET  /v1/contests/{id}/standings?page=3  -> 200 { "asOf": "...", "frozen": true,
     "rows": [{ "rank": 41, "user": "...", "solved": 3, "penalty": 187 }] }   (CDN, 1 s)
POST /v1/admin/problems/{slug}/rejudge  { "reason": "test 41 fixed", "contestId": "w412" }
     -> 202 { "jobs": 1834 }   (new testset_hash; a live contest rejudges at contest priority)`,
  dataModel: `problems         PostgreSQL; small, read-mostly, cached by the API tier
  slug text PK, statement, difficulty, tags text[]
  cpu_ms int, memory_bytes bigint, output_bytes bigint
  wall_ms int        -- 2 x cpu_ms + 1000 by default: catches sleeping programs
  checker text       -- 'tokens' | 'float abs=1e-6 rel=1e-6' | 'custom <sha256>'
  testset_hash bytea -- SHA-256 of the test manifest; changes with any test

submissions      PostgreSQL, sharded by user_id; submission_id embeds the shard
  submission_id bigint PK, user_id bigint, problem_slug, contest_id null, language
  idempotency_key uuid, UNIQUE (user_id, idempotency_key)
  status text        -- QUEUED | RUNNING | JUDGED | SYSTEM_ERROR
  attempt int        -- bumped by every lease; a verdict write must match it
  testset_hash, verdict, failed_test, cpu_ms, memory_bytes, submitted_at, judged_at
  INDEX (user_id, problem_slug, submitted_at DESC)

contest_events   outbox, inserted in the verdict transaction on the same shard
  contest_id, submission_id, attempt, user_id, problem_slug, verdict
  at_ms bigint       -- submit time minus contest start: penalties never use judge time
  PRIMARY KEY (contest_id, submission_id, attempt)
  CDC relays rows to the Kafka topic contest-events, keyed by contest_id

Object storage   sources/{submission_id}, testsets/{sha256}/001.in, 001.ans, ...
Judge NVMe cache testsets/{sha256}/ as an LRU, hash checked on download; .ans stays on host
Redis            run:{runId} results (TTL 24 h); one progress channel per submission`,
  architecture: {
    diagram: `              +---------+        +-----+
              | Browser |<-------| CDN |<-- snapshot every second --+
              +--+---+--+        +-----+                            |
          submit |   ^ SSE                                          |
                 v   |                                              |
              +--+---+---------+ insert row +----------------+      |
     +--------|    API tier    |----------->|   PostgreSQL   |      |
     | source +---+----------+-+            |  submissions   |      |
     |            | enqueue  ^              |  + outbox      |      |
     v            v          | progress     +--+----------+--+      |
+----+----+   +---+--------+ | (pub/sub)       ^          | CDC     |
| Object  |   | Queues per | |                 |          v         |
| storage |   | language x | |     verdict     |    +-----------+   |
+----+----+   | priority   | |     if attempt  |    |   Kafka   |   |
     |        +-----+------+ |     is current  |    +-----+-----+   |
     | source       | lease  |                 |          v         |
     | tests  +-----+--------+---------------+ |    +-----------+   |
     |        | Judge host: worker, checker, |-+    | Standings |---+
     +------->| test cache, one run per core |      |  service  |
              | +--------------------------+ |      +-----------+
              | | Firecracker microVM:     | |
              | | seccomp, cgroups v2,     | |
              | | no network device        | |
              | +--------------------------+ |
              +------------------------------+`,
    flow: [
      'The browser posts code with an idempotency key. The API tier checks size, language, rate limit and contest window, stores the source, inserts a QUEUED row and enqueues a job by language and priority.',
      'A judge worker leases the job, bumps the row’s attempt, fetches the source and test set by SHA-256 (usually from its NVMe cache), boots a fresh Firecracker microVM and compiles inside it.',
      'Tests run in order, each as a new process in its own cgroup, with input on stdin. The checker on the host compares output with the hidden answer, and judging stops at the first failure.',
      'Progress (compiling, test 12 of 60) flows through Redis pub/sub to the API node holding the browser’s SSE stream; if the stream drops, the browser polls. The row is the source of truth.',
      'The worker writes the verdict only if its attempt is still current; for contest submissions the same transaction inserts a contest_events row, which CDC relays to Kafka keyed by contest_id.',
      'The standings service folds events into per-user, per-problem cells, rebuilds the board every second (the public view shows submissions made after the freeze as pending) and publishes snapshot pages through the CDN.',
    ],
  },
  deepDives: [
    {
      heading: 'Sandboxing untrusted code',
      points: [
        'Containers share the host kernel, so a single exploitable kernel bug lets hostile code escape. Add a second boundary: a Firecracker microVM per submission puts a guest kernel behind KVM; its NSDI 2020 paper reports under 5 MB of overhead per microVM and boot to application code in under 125 ms. gVisor, a user-space kernel in Go, needs no KVM but slows syscall-heavy code.',
        'Inside the VM, layer defenses: a seccomp-bpf allowlist, installed under no_new_privs, that kills the process on any other syscall; no network device; a read-only root and a small size-capped tmpfs; an unprivileged user; and cgroup v2 limits: cpu.max at one CPU, memory.max, memory.swap.max = 0 and pids.max = 64.',
        'Hidden answers never enter the VM: input arrives on stdin, output leaves through a pipe cut at the output cap, and the checker runs on the host. Function-style problems wrap the user’s function in a generated driver, but the driver shares a process with untrusted code, so it never decides the verdict.',
        'Compilation runs in the VM under its own limits, because compilers can be abused too: #include of /dev/random, template explosions, megabytes of errors. The host enforces wall time, VM memory and the output cap from outside, so even a compromised guest kernel cannot exceed them.',
      ],
    },
    {
      heading: 'Judging pipeline and verdict integrity',
      points: [
        'Submit stores the source, then inserts a QUEUED row unique on (user_id, idempotency_key), so a double click or retry returns the same submission, and enqueues a job. A sweeper re-enqueues rows stuck in QUEUED well past the queue wait, covering a crash between insert and enqueue.',
        'Queues split by language and priority: contest, then Run, then practice, then rejudge (an admin can raise a live contest’s rejudge). A backlog in one language or a mass rejudge never delays contest verdicts, and ≈ 10% of pulls go to lower classes so practice never starves.',
        'A worker leases a job with an SQS-style visibility timeout, extended by heartbeats, and bumps the row’s attempt with UPDATE ... RETURNING. The verdict write adds WHERE attempt = $2, so a worker that stalled past its lease cannot overwrite a newer result; a redelivered job whose row is already JUDGED is acknowledged without running (the rejudge transaction installs the new testset_hash, sets selected rows to QUEUED and increments attempt atomically, then commits before jobs are enqueued).',
        'Progress reaches the browser over SSE: the worker publishes on a Redis channel per submission and the API node holding the stream forwards it. Redis pub/sub delivers at most once, so that node also rereads the row on connect and every few seconds, and a client that loses the stream polls with backoff.',
      ],
    },
    {
      heading: 'Fair timing and resource accounting',
      points: [
        'Account per test: the in-VM supervisor starts each test in a fresh cgroup and reads CPU time, not wall time, from usage_usec in cpu.stat, which counts every thread and child. Memory comes from memory.peak, with oom_kill in memory.events marking a memory kill and memory.swap.max = 0 so swap cannot hide overuse.',
        'Cut noise at the source: one run per physical core with its SMT sibling idle, vCPUs pinned, turbo off and one host model per pool. Reference solutions run on every host as canaries, and a host whose times drift more than 5% from the fleet median is drained.',
        'Languages differ: a JVM spends tens to hundreds of milliseconds starting, and CPython is many times slower than C++ on tight loops, so each language gets a multiplier or its own limit. Every test still gets a fresh process: a warm JVM kept across tests or users would leak state and make timing depend on JIT warm-up.',
        'Limits come from data: run reference solutions in the production sandbox and set each limit to at least 2× the slowest, the default margin (ac_to_time_limit = 2.0) in the 2025-09 Kattis problem package format. A run that finishes within 10% over the limit is rerun once; CPU kills fire at 1.2×, so infinite loops never earn a rerun.',
      ],
    },
    {
      heading: 'Contests at scale and integrity',
      points: [
        'Pre-scale from the contest calendar: 30 minutes before the start, grow the pool from ≈ 17 to ≈ 49 hosts and prefetch the new test sets (4 problems × 50 MB × 49 hosts ≈ 9.8 GB), so the ≈ 200 jobs/s opening burst meets warm caches. If queues still grow, submit returns an ETA for the UI to show.',
        'Ranking follows the ICPC World Finals rules: most problems solved, then least total time, then the earliest last accepted run. A solved problem costs the minutes from the start to its first accepted run plus 20 per earlier rejected run, compile errors excepted; unsolved problems cost nothing. DOMjudge rounds each problem’s time down to whole minutes by default.',
        'Standings fold contest events, which arrive out of order across shards: each user’s cell per problem is recomputed in submit-time order, a higher attempt (a rejudge) replaces the old event and duplicates change nothing. As in DOMjudge, the freeze goes by submission time: the public board shows submissions from the last 30 minutes as pending, without verdicts, while staff see all.',
        'After the contest, normalize accepted code into tokens (identifiers and literals collapsed), hash k-grams and keep fingerprints chosen by winnowing (Schleimer, Wilkerson and Aiken, SIGMOD 2003, which reports experience with MOSS); it catches any shared run of at least w + k − 1 tokens. Fingerprints common to many submissions are ignored, and humans decide.',
      ],
    },
  ],
  tradeOffs: [
    {
      decision: 'Isolation boundary',
      choice: 'Firecracker microVM per submission (gVisor where hosts lack KVM)',
      rationale:
        'A guest kernel between user code and the host stops one kernel exploit from reaching other users, and in-guest cgroups keep accounting exact. The cost is KVM-capable hosts and a boot of up to 125 ms; plain containers are cheaper but share the host kernel with hostile code.',
    },
    {
      decision: 'Sandbox lifetime',
      choice: 'Fresh microVM per submission, fresh process and cgroup per test',
      rationale:
        'Nothing one user writes reaches the next, and per-test cgroups give per-test memory.peak. A VM per test adds up to 60 boots per submission; VMs reused across users are fastest but turn one guest compromise into cross-user leakage.',
    },
    {
      decision: 'Test execution',
      choice: 'Stop at the first failing test',
      rationale:
        'Failing code frees its core at once, saving the most CPU in contests, where many submissions fail, and ICPC needs only pass or fail. We give up a pass count and per-test feedback; IOI-style partial scoring would run every test.',
    },
    {
      decision: 'Result delivery',
      choice: 'SSE progress stream, with polling as the fallback',
      rationale:
        'Updates flow one way, so SSE over plain HTTP suffices without WebSockets. Pub/sub may drop messages, so the row stays the source of truth and clients poll it with backoff; polling alone would multiply read load in contests.',
    },
    {
      decision: 'Contest ranking',
      choice: 'ICPC rules: problems solved, then penalty minutes',
      rationale:
        'Simple, familiar and computable from verdicts and submit times alone. IOI-style subtask scores reward partial progress but need every test run, so they suit long-form or educational contests.',
    },
  ],
  failureModes: [
    'Hostile code (a fork bomb, gigabytes of output, an escape attempt): pids.max makes fork fail with EAGAIN, the output pipe is cut at the cap (OLE), and seccomp kills any process making a forbidden syscall with SIGSYS, which flags it for abuse review.',
    'Contest-start thundering herd: 40,000 people open problems and submit within minutes, so queues grow and verdicts slow. Statements come from the CDN, the fleet is pre-scaled from the calendar, contest jobs outrank practice and submit returns an ETA.',
    'Worker or host dies mid-judge: the submission sits in RUNNING until its lease expires; the job is redelivered and the new attempt makes any late write from the old worker fail. After 3 failed attempts the row becomes SYSTEM_ERROR and an alert fires.',
    'Flaky timing near the limit: the same code gets TLE on one run and AC on the next. A TLE within 10% of the limit is rerun once, canary reference runs watch every host, and hosts drifting more than 5% are drained.',
    'Bad test data found mid-contest: correct solutions fail and the board is wrong. Fix the test (a new testset_hash), rejudge that problem’s contest submissions at contest priority, and replay the standings as corrected events replace old ones.',
  ],
  code: {
    label:
      'TypeScript: judge loop with an injected sandbox, verdict precedence, TLE reruns and a float-tolerant checker',
    language: 'TypeScript',
    code: `export type Verdict = 'AC' | 'WA' | 'TLE' | 'MLE' | 'OLE' | 'RE' | 'CE';

export type Limits = { cpuMs: number; wallMs: number; memoryBytes: number; outputBytes: number };
export type TestCase = { input: string; answer: string }; // answer never enters the microVM
export type Tolerance = { abs: number; rel: number };

/** One test's report; CPU and memory come from that test's own fresh cgroup. */
export interface RunResult {
  exitCode: number | null; // null when killed by a signal
  signal: string | null; // e.g. 'SIGSEGV', 'SIGSYS' (seccomp) or 'SIGKILL' (a limit)
  cpuMs: number; // cpu.stat usage_usec / 1000: every thread and child
  wallMs: number; // timed by the host, outside the VM
  peakMemoryBytes: number; // memory.peak
  oomKilled: boolean; // memory.events oom_kill > 0
  outputBytes: number; // bytes written; stdout keeps at most the cap
  stdout: string;
}

/** A fresh microVM holding one submission's source; it applies its own compile limits. */
export interface Sandbox {
  compile(): Promise<{ ok: boolean; log: string }>;
  run(input: string, limits: Limits): Promise<RunResult>; // kills at 1.2x the CPU limit
  destroy(): Promise<void>;
}

export interface JudgeResult {
  verdict: Verdict;
  failedTest: number | null; // 1-based index of the first failing test
  cpuMs: number; // peak over the tests run
  memoryBytes: number;
  compileLog: string;
}

/** Limits outrank RE, because a run killed at a limit also dies by a signal. */
export function classify(r: RunResult, limits: Limits): Verdict | null {
  if (r.outputBytes > limits.outputBytes) return 'OLE';
  if (r.oomKilled || r.peakMemoryBytes > limits.memoryBytes) return 'MLE';
  if (r.cpuMs > limits.cpuMs || r.wallMs > limits.wallMs) return 'TLE';
  if (r.signal !== null || r.exitCode !== 0) return 'RE';
  return null; // clean exit: the checker decides between AC and WA
}

const NUMBER = /^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$/;
const tokens = (text: string) => text.split(/[ \\t\\n\\v\\f\\r]+/).filter((t) => t !== '');
// rel <= 1 keeps rel * |b| finite, so an overflowed |a - b| can never pass.
const validTol = (tol?: Tolerance) =>
  !tol || (tol.abs >= 0 && tol.abs < Infinity && tol.rel >= 0 && tol.rel <= 1);

/** Case-sensitive token compare that ignores whitespace; with tol, numbers match as doubles. */
export function check(output: string, answer: string, tol?: Tolerance): boolean {
  if (!validTol(tol)) throw new RangeError('need 0 <= abs < Infinity and 0 <= rel <= 1');
  const [got, want] = [tokens(output), tokens(answer)];
  if (got.length !== want.length) return false;
  return want.every((w, i) => {
    const g = got[i] ?? '';
    if (g === w) return true;
    if (!tol || !NUMBER.test(g) || !NUMBER.test(w)) return false; // NaN, inf, 0x1f: exact only
    const [a, b] = [Number(g), Number(w)];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false; // 1e999 overflows
    return Math.abs(a - b) <= Math.max(tol.abs, tol.rel * Math.abs(b));
  });
}

/** Reports cross the VM boundary: a malformed one is an infrastructure fault, retried. */
function validReport(r: RunResult): RunResult {
  const sizes = [r.cpuMs, r.wallMs, r.peakMemoryBytes, r.outputBytes];
  const ended = r.signal === null ? Number.isInteger(r.exitCode) : r.exitCode === null;
  if (ended && sizes.every((n) => n >= 0 && n < Infinity)) return r;
  throw new Error('malformed sandbox report');
}

// Judges one submission in a fresh sandbox, stopping at the first failing test. The worker
// saves the result with UPDATE ... WHERE submission_id = $1 AND attempt = $2.
export async function judge(
  tests: readonly TestCase[],
  limits: Limits,
  newSandbox: () => Promise<Sandbox>,
  tol?: Tolerance,
): Promise<JudgeResult> {
  const { cpuMs, wallMs, memoryBytes, outputBytes } = limits;
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
  if (![cpuMs, wallMs, memoryBytes, outputBytes].every(positive) || wallMs < cpuMs) {
    throw new RangeError('limits must be positive integers with wallMs >= cpuMs');
  }
  if (!tests.length || !validTol(tol)) throw new RangeError('need a test and a valid tolerance');
  const sandbox = await newSandbox();
  try {
    const { ok, log } = await sandbox.compile();
    const result: JudgeResult = {
      verdict: ok ? 'AC' : 'CE', failedTest: null, cpuMs: 0, memoryBytes: 0, compileLog: log,
    };
    if (!ok) return result;
    for (const [i, test] of tests.entries()) {
      let r = validReport(await sandbox.run(test.input, limits));
      // A TLE within 10% of the CPU limit may be timing noise: rerun once; a second TLE stands.
      if (classify(r, limits) === 'TLE' && r.cpuMs * 10 <= cpuMs * 11 && r.wallMs <= wallMs) {
        r = validReport(await sandbox.run(test.input, limits));
      }
      result.cpuMs = Math.max(result.cpuMs, r.cpuMs);
      result.memoryBytes = Math.max(result.memoryBytes, r.peakMemoryBytes);
      const verdict = classify(r, limits) ?? (check(r.stdout, test.answer, tol) ? 'AC' : 'WA');
      if (verdict !== 'AC') return { ...result, verdict, failedTest: i + 1 };
    }
    return result;
  } finally {
    await sandbox.destroy();
  }
}`,
  },
  followUps: [
    {
      question: 'How would you support interactive problems?',
      answer:
        'Run a problem-provided interactor beside the program, connected by two pipes (program stdout to interactor stdin and back), so the program never sees hidden data directly. The interactor decides the verdict and runs in its own sandbox. A program that stops reading can deadlock the exchange, so a wall-clock limit covers both sides, and language templates flush after every line.',
    },
    {
      question: 'How do custom checkers (special judges) fit in?',
      answer:
        'Problems with many valid answers (any shortest path, any valid order) ship a checker that reads the input, the reference answer and the contestant’s output and accepts or rejects; testlib is a widely used C++ library for writing them. Checkers are setter code, so they run sandboxed with limits, compile once per testset_hash and treat contestant output as hostile.',
    },
    {
      question: 'How would you cut latency for problems with many large tests?',
      answer:
        'Run tests in parallel on several cores, each in its own cgroup. The verdict must still name the first failing test in order, so a failure on test 9 cancels tests 10 and up but waits for tests 1–8. Parallelism cuts the wait, not the CPU bill, and sibling runs contend for cache and memory bandwidth, skewing timing, so fan out only in practice and rerun near-limit tests alone on a core.',
    },
  ],
};
