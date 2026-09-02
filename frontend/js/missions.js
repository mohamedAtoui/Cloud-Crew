// Missions.
//
// Each objective is a number you have to move, not a question you have to answer, and
// no two objectives use the same interaction. The console stays a console: a target, a
// readout, a control.
//
// The teaching lives beside it rather than inside it. `concept` names the subject,
// `brief` says what you are about to do, `docs` points at Google's own pages, and
// `apis` names the real surface the task touches. The panel shows those on their own
// tabs; `lesson` still belongs to the Tab overlay, after you have felt the thing.
//
// Every URL in `docs` is checked by scripts/check_docs.py. A dead link is a small lie,
// and this game does not tell those.
//
// Difficulty climbs by tightening real thresholds -- shorter clocks, fewer attempts,
// less slack -- never by hiding how the service actually behaves.

export const MISSIONS = [
  {
    id: 'solar-flare',
    number: '01',
    name: 'SOLAR FLARE',
    tagline: 'Flare inbound. Three systems need you.',
    difficulty: 1,
    multiplier: 1,
    objectives: [
      {
        room: 'reactor',
        task: 'surge',
        goal: 'Serve 40 requests, mean trip under 400 ms',
        concept: 'Autoscaling and cold starts',
        brief: `Forty real requests, and you choose how to send them. Cloud Run starts a
          fresh container for every request it cannot already serve, and a fresh container
          has to boot before it answers. Send them in a wide burst and you scale out fast.
          Send them gently and they land on containers that are already awake.`,
        docs: [
          { title: 'About instance autoscaling',
            url: 'https://cloud.google.com/run/docs/about-instance-autoscaling',
            why: 'How Cloud Run decides to add an instance, and when it stops.' },
          { title: 'Configure minimum instances',
            url: 'https://cloud.google.com/run/docs/configuring/min-instances',
            why: 'The knob that buys away cold starts, and what holding one warm costs.' },
          { title: 'Configure concurrency',
            url: 'https://cloud.google.com/run/docs/configuring/concurrency',
            why: 'How many requests one container takes at once. This ship runs at 1, which is why you can see each one.' },
        ],
        apis: ['run  (this service, serving your requests)', 'firestore.documents.create'],
        lesson: `Cloud Run starts a container for every request it cannot already serve,
          and a brand new container has to boot before it answers. Scaling out wide and
          fast buys throughput and pays for it in cold starts. Keeping traffic on warm
          instances is cheaper per request, which is what min-instances is for.`,
      },
      {
        room: 'storage_bay',
        task: 'stow',
        goal: 'Stow all cargo under $150',
        concept: 'Storage classes and minimum durations',
        brief: `Four crates, three shelves, one budget. Every drop is a real upload with
          that storage class set on the object. The prices are Google's London list prices,
          and the trap is real: a cold class bills a minimum number of months whether you
          keep the object that long or not.`,
        docs: [
          { title: 'Storage classes',
            url: 'https://cloud.google.com/storage/docs/storage-classes',
            why: 'What each class costs to keep, to read, and the minimum duration it bills.' },
          { title: 'Cloud Storage pricing',
            url: 'https://cloud.google.com/storage/pricing',
            why: 'The list prices this deck charges you, straight from Google.' },
          { title: 'Object Lifecycle Management',
            url: 'https://cloud.google.com/storage/docs/lifecycle',
            why: 'How to move objects between classes automatically instead of by hand.' },
        ],
        apis: ['storage.objects.insert'],
        lesson: `Storage classes trade storage price against retrieval price, and each
          cold class bills a minimum duration whether you keep the object that long or
          not. Cargo you open constantly belongs somewhere cheap to read; cargo you never
          open belongs somewhere cheap to keep.`,
      },
      {
        room: 'crew_log',
        task: 'flush',
        goal: 'Flush 60 rows before the relay closes',
        concept: 'Batched writes and round trips',
        brief: `Sixty rows, six seconds, two buttons. One sends a document per request.
          The other packs the lot into a single commit. The clock is real and so is the
          network, so this is not a puzzle about Firestore's limits -- it is a
          demonstration that a round trip costs more than a write.`,
        docs: [
          { title: 'Transactions and batched writes',
            url: 'https://cloud.google.com/firestore/docs/manage-data/transactions',
            why: 'How a batched write differs from sixty separate ones.' },
          { title: 'Firestore best practices',
            url: 'https://cloud.google.com/firestore/docs/best-practices',
            why: "Google's own guidance on write throughput and what to avoid." },
        ],
        apis: ['firestore.documents.create', 'firestore.documents.batchWrite'],
        lesson: `Every write costs a network round trip, and round trips dominate.
          Firestore's batch writer carries up to 500 operations in a single request, so
          sixty rows is either sixty trips or one.`,
      },
    ],
  },
  {
    id: 'lockdown',
    number: '02',
    name: 'LOCKDOWN',
    tagline: 'Two locked doors, three badges.',
    difficulty: 2,
    multiplier: 1.25,
    objectives: [
      {
        room: 'admin',
        task: 'badges',
        goal: 'Open both doors',
        concept: 'Holding an identity is not holding a permission',
        brief: `Three badges, two doors you need open. Each badge is a real service
          account, and each swipe really mints a token for it and really attempts the read.
          When a badge fails you get Google's own 403, printed word for word rather than
          our version of it.`,
        docs: [
          { title: 'Service account overview',
            url: 'https://cloud.google.com/iam/docs/service-account-overview',
            why: 'What a service account is, and what holding one does and does not get you.' },
          { title: 'Service account impersonation',
            url: 'https://cloud.google.com/iam/docs/service-account-impersonation',
            why: "How one identity borrows another's -- exactly what a swipe does here." },
          { title: 'IAM overview',
            url: 'https://cloud.google.com/iam/docs/overview',
            why: 'Principals, roles and bindings: the three-part sentence every permission is written in.' },
        ],
        apis: ['iamcredentials.serviceAccounts.generateAccessToken', 'storage.objects.get', 'firestore.documents.get'],
        lesson: `Each badge is a real service account and each swipe really mints a
          token and attempts the read. A badge that lacks the permission gets a genuine
          403 from Google, printed here word for word. Holding an identity is not the
          same as holding a permission.`,
      },
      {
        room: 'admin',
        task: 'matrix',
        goal: 'Predict all nine doors, then verify',
        concept: 'Least privilege, read as a table',
        brief: `Nine cells: three badges against three doors. Fill in what you think
          Google will say, then hit verify and the deck makes all nine calls for real. You
          are predicting Google's answer, not ours -- and one cell is a trap worth finding
          before you look.`,
        docs: [
          { title: 'Use IAM securely',
            url: 'https://cloud.google.com/iam/docs/using-iam-securely',
            why: "Least privilege in Google's own words, and why the key safe stays shut." },
          { title: 'Service account impersonation',
            url: 'https://cloud.google.com/iam/docs/service-account-impersonation',
            why: 'The permission that would let one badge become another, and why none of them has it.' },
        ],
        apis: ['iamcredentials.serviceAccounts.generateAccessToken  (nine real calls)'],
        lesson: `Least privilege, read as a table. Every cell is a real call, so the
          grid you fill in is a prediction about Google's actual answer rather than
          about ours. Note that no badge can open the key safe: none of them may mint a
          token for another identity, which is what stops one compromised badge becoming
          all of them.`,
      },
    ],
  },
  {
    id: 'manifest-repair',
    number: '03',
    name: 'MANIFEST REPAIR',
    tagline: 'The roster query is lying to you.',
    difficulty: 3,
    multiplier: 1.5,
    objectives: [
      {
        room: 'database',
        task: 'repair',
        goal: 'Return the correct roster rows',
        concept: 'A wrong join still returns rows',
        brief: `The roster query runs, returns rows, and is wrong. Assemble the join from
          the fragments and run it against real Postgres. Nothing will error and nothing
          will warn you -- the only way to know which key is right is to read what comes
          back.`,
        docs: [
          { title: 'Joins between tables',
            url: 'https://www.postgresql.org/docs/current/tutorial-join.html',
            why: 'What a join key does, and what happens when it matches the wrong column.' },
          { title: 'Cloud SQL for PostgreSQL best practices',
            url: 'https://cloud.google.com/sql/docs/postgres/best-practices',
            why: "Google's operational guidance for the Postgres instance under this deck." },
        ],
        apis: ['cloudsql  sql.query  (real SELECT on real Postgres)'],
        lesson: `A join on the wrong key still returns rows. It does not error, it does
          not warn, it just quietly answers a different question. The only way to know is
          to run it and read what came back.`,
      },
      {
        room: 'database',
        task: 'index',
        goal: 'Make the lookup 5x faster',
        concept: 'Sequential scans and B-tree indexes',
        brief: `One row hidden in 150,000. Time the lookup, build a real index, time it
          again. The numbers come from EXPLAIN ANALYZE, which is Postgres reporting its own
          execution time -- a plain round trip would bury the difference under about 20 ms
          of network.`,
        docs: [
          { title: 'Using EXPLAIN',
            url: 'https://www.postgresql.org/docs/current/using-explain.html',
            why: 'How to read the plan this deck shows you, node by node.' },
          { title: 'Indexes',
            url: 'https://www.postgresql.org/docs/current/indexes.html',
            why: 'What a B-tree index is, and when Postgres will bother using one.' },
          { title: 'Query Insights',
            url: 'https://cloud.google.com/sql/docs/postgres/using-query-insights',
            why: 'Where you would find this same information on a production Cloud SQL instance.' },
        ],
        apis: ['cloudsql  sql.createIndex', 'cloudsql  sql.explainAnalyze'],
        lesson: `Without an index Postgres reads every row to find the ones you asked
          for. The index is a real one, created for real, and the speedup you measure is
          the real difference between a sequential scan and a lookup.`,
      },
    ],
  },
  {
    id: 'quota-storm',
    number: '04',
    name: 'QUOTA STORM',
    tagline: 'Limits are not suggestions.',
    difficulty: 4,
    multiplier: 1.75,
    objectives: [
      {
        room: 'crew_log',
        task: 'shard',
        goal: 'Write 600 rows in under 800 ms',
        concept: 'Commit size versus round trips',
        brief: `Six hundred rows, 800 ms, and a dial that sets how many go in each commit.
          Turn it and find the curve yourself. The widely-quoted 500-writes-per-batch figure
          is not enforced here, because this project measured 2,000 going through in a
          single commit.`,
        docs: [
          { title: 'Firestore best practices',
            url: 'https://cloud.google.com/firestore/docs/best-practices',
            why: 'Write throughput guidance, including what actually bounds a commit.' },
          { title: 'Quotas and limits',
            url: 'https://cloud.google.com/firestore/docs/quotas',
            why: 'The published limits, so you can compare them against what you just measured.' },
        ],
        apis: ['firestore.documents.batchWrite'],
        lesson: `You will read everywhere that a Firestore batch holds 500 writes. This
          game measured 2,000 going through in a single commit, so that number is not a
          wall we are willing to put in front of you: a commit is bounded by request
          size, not by a fixed count. The thing that actually costs you is round trips.
          Twelve commits of fifty took about a second here; one commit of six hundred
          took roughly half that. Measure the service you have, not the one in the blog
          post.`,
      },
      {
        room: 'storage_bay',
        task: 'claim',
        goal: 'Claim a bucket name that is actually free',
        concept: 'One global bucket namespace',
        brief: `Type a name and the deck really tries to create the bucket, then really
          deletes it if it succeeds. Six attempts. The 409 you will probably get first is
          not your project refusing you -- it is somebody else's bucket, in somebody else's
          project, created before yours.`,
        docs: [
          { title: 'Bucket naming',
            url: 'https://cloud.google.com/storage/docs/naming-buckets',
            why: 'The rules a name must satisfy before Google will even try.' },
          { title: 'Buckets',
            url: 'https://cloud.google.com/storage/docs/buckets',
            why: 'Why the namespace is global, and what that means for naming things.' },
        ],
        apis: ['storage.buckets.insert', 'storage.buckets.delete'],
        lesson: `Bucket names live in one namespace shared by every Google Cloud customer
          on earth. The 409 you get is not your project refusing you, it is somebody
          else's bucket, created before yours, somewhere you will never see.`,
      },
    ],
  },
  {
    id: 'blackout',
    number: '05',
    name: 'BLACKOUT',
    tagline: 'Read the wreckage. Then time the lock.',
    difficulty: 5,
    multiplier: 2,
    objectives: [
      {
        room: 'reactor',
        task: 'triage',
        goal: 'Sort every failure by its real cause',
        concept: 'Reading a failure by its status code',
        brief: `Five calls were made and all five failed, each for a different reason. The
          payloads in front of you are the ones Google actually returned, with the cause
          stripped out and the cards shuffled. Sort them.`,
        docs: [
          { title: 'API design guide: errors',
            url: 'https://cloud.google.com/apis/design/errors',
            why: "Google's own mapping of status codes to what went wrong." },
          { title: 'HTTP status and error codes for JSON',
            url: 'https://cloud.google.com/storage/docs/json_api/v1/status-codes',
            why: 'The Cloud Storage list, including the 412 precondition failure you will see here.' },
        ],
        apis: ['storage.objects.get', 'storage.buckets.insert', 'storage.objects.insert', 'firestore.documents.runQuery'],
        lesson: `403 means you are known and refused. 404 means it is not there, or you
          cannot be told it is there. 409 means somebody got there first. 429 means slow
          down. Reading the difference is most of debugging a cloud system.`,
      },
      {
        room: 'storage_bay',
        task: 'expiry',
        goal: 'Sign a URL that lives long enough and no longer',
        concept: 'Signed URLs are bearer tokens',
        brief: `Set a lifetime, mint a real V4 signed URL, and the deck fetches it twice
          for real: once immediately, once after it has expired. Too short and the first
          fetch fails. Too long and a leaked link stays live long after you stopped meaning
          to share it.`,
        docs: [
          { title: 'Signed URLs',
            url: 'https://cloud.google.com/storage/docs/access-control/signed-urls',
            why: 'What a signed URL carries, and why anyone holding it has your permissions.' },
          { title: 'Service account overview',
            url: 'https://cloud.google.com/iam/docs/service-account-overview',
            why: 'Why this URL is signed through IAM signBlob rather than a private key in the container.' },
        ],
        apis: ['storage  V4 signed URL (signed via iamcredentials signBlob)', 'GET on the signed URL, twice'],
        lesson: `A signed URL is a bearer token in a query string: anyone holding it has
          your permissions until it expires. Too short and the download fails, too long
          and a leaked link stays live. Both fetches here are real.`,
      },
    ],
  },
  {
    id: 'shakedown',
    number: '06',
    name: 'SHAKEDOWN',
    tagline: 'Three things that bite in production.',
    difficulty: 4,
    multiplier: 2,
    objectives: [
      {
        room: 'storage_bay',
        task: 'precondition',
        goal: 'Land your edit without eating anyone else\'s',
        concept: 'Optimistic concurrency and the lost update',
        brief: `Two crew are editing one manifest and the deck really performs the other
          write, so the generation number you are holding really does go stale while you
          look at it. Send yours with no precondition and Cloud Storage will take it --
          and the other edit will be gone, with no error anywhere.`,
        docs: [
          { title: 'Request preconditions',
            url: 'https://cloud.google.com/storage/docs/request-preconditions',
            why: 'ifGenerationMatch, and what a 412 is actually telling you.' },
          { title: 'Object metadata',
            url: 'https://cloud.google.com/storage/docs/metadata',
            why: 'What a generation number is and exactly when it changes.' },
          { title: 'HTTP status and error codes',
            url: 'https://cloud.google.com/storage/docs/json_api/v1/status-codes',
            why: 'The 412 precondition failure in Google\'s own list.' },
        ],
        apis: ['storage.objects.insert  (ifGenerationMatch)', 'storage.objects.get'],
        lesson: `Read-modify-write without a precondition is a bug that does not announce
          itself. Nothing errors, nothing warns, and the other person's work is simply
          not there any more. ifGenerationMatch turns that silent loss into a 412 you can
          retry, which is the entire difference between a race you lose and a race you
          notice.`,
      },
      {
        room: 'crew_log',
        task: 'tally',
        goal: 'Count the rows twice and compare the bill',
        concept: 'Firestore bills reads, not queries',
        brief: `Two ways to answer "how many rows". They return the same number. One
          bills you a document read for every document it touched; the other bills per
          thousand index entries, with a floor of one. Predict both before you run
          either.`,
        docs: [
          { title: 'Aggregation queries',
            url: 'https://cloud.google.com/firestore/docs/query-data/aggregation-queries',
            why: 'count() and how it is billed against index entries.' },
          { title: 'Firestore pricing',
            url: 'https://cloud.google.com/firestore/pricing',
            why: 'The per-document read charge this task makes you predict.' },
          { title: 'Firestore best practices',
            url: 'https://cloud.google.com/firestore/docs/best-practices',
            why: 'When to reach for an aggregation instead of streaming.' },
        ],
        apis: ['firestore.documents.runQuery', 'firestore.documents.runAggregationQuery'],
        lesson: `The cheap way here is often the slower way, which is why latency is a bad
          proxy for cost. Streaming a collection to count it reads every document and
          bills for every one. On sixty rows that is a rounding error; on sixty thousand
          it is the line item you did not budget for.`,
      },
      {
        room: 'admin',
        task: 'oracle',
        goal: 'Sort six real outcomes: worked, missing, refused',
        concept: 'Policy answers a different question than the call does',
        brief: `Every row asks IAM whether the badge holds storage.objects.get, then
          really attempts the read -- once on a file that exists and once on one that
          never did. Say what each attempt did.`,
        docs: [
          { title: 'Testing permissions',
            url: 'https://cloud.google.com/iam/docs/testing-permissions',
            why: 'What testIamPermissions is for, and what it deliberately does not tell you.' },
          { title: 'Troubleshooting access',
            url: 'https://cloud.google.com/iam/docs/troubleshooting-access',
            why: 'How Google itself recommends explaining a denial.' },
          { title: 'HTTP status and error codes',
            url: 'https://cloud.google.com/storage/docs/json_api/v1/status-codes',
            why: 'Why Cloud Storage answers 404 for things you may not know about.' },
        ],
        apis: ['storage.buckets.testIamPermissions', 'storage.objects.get'],
        lesson: `The oracle answers a question about policy. The call answers policy, plus
          service enforcement, plus whether the thing is even there. A badge that
          genuinely holds the permission still gets a 404 for a file that is missing --
          and a badge that does not hold it gets 403 for the real file and the imaginary
          one alike, because telling them apart would leak the existence of the one it
          may not see.`,
      },
    ],
  },
  {
    id: 'deep-dive',
    number: '07',
    name: 'DEEP DIVE',
    tagline: 'Read the machine, then predict it.',
    difficulty: 5,
    multiplier: 2,
    objectives: [
      {
        room: 'reactor',
        task: 'ceiling',
        goal: 'Predict where this service saturates, then prove it',
        concept: 'Concurrency, max-instances and shed load',
        brief: `The spec below is read live from the Cloud Run Admin API -- the revision
          actually serving you, not a number copied into our source. Do the arithmetic,
          commit to how many containers a burst of twelve will produce and how many
          requests get refused, then fire it.`,
        docs: [
          { title: 'About instance autoscaling',
            url: 'https://cloud.google.com/run/docs/about-instance-autoscaling',
            why: 'How Cloud Run decides to add an instance, and when it stops.' },
          { title: 'About concurrency',
            url: 'https://cloud.google.com/run/docs/about-concurrency',
            why: 'Why concurrency=1 makes each request cost a whole container.' },
          { title: 'services.get (Admin API v2)',
            url: 'https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/get',
            why: 'The exact response fields this deck reads live.' },
        ],
        apis: ['run.projects.locations.services.get', 'firestore.documents.list'],
        lesson: `Instances is roughly concurrent requests divided by concurrency, capped
          hard by max-instances. Twelve at once against concurrency 1 and max 5 does not
          give you twelve containers -- it gives you five and a pile of refusals. The
          ceiling is not a failure, it is the setting doing its job, and the only way to
          know where yours is is to read the revision and do the division.`,
      },
      {
        room: 'database',
        task: 'plan',
        goal: 'Make Postgres ignore an index, then make it use one',
        concept: 'The planner costs your options and picks',
        brief: `Fifty thousand rows where nine in ten share a value. Choose which value
          to search for, choose an index to build, and predict whether Postgres will
          bother using it. It builds for real and you read its own EXPLAIN ANALYZE.`,
        docs: [
          { title: 'Using EXPLAIN',
            url: 'https://www.postgresql.org/docs/current/using-explain.html',
            why: 'How to read the plan this deck prints, node by node.' },
          { title: 'Row estimation and statistics',
            url: 'https://www.postgresql.org/docs/current/planner-stats.html',
            why: 'Why the planner ignores an index it considers too expensive.' },
          { title: 'Query Insights',
            url: 'https://cloud.google.com/sql/docs/postgres/using-query-insights',
            why: 'Where you would read the same plan on a production instance.' },
        ],
        apis: ['cloudsql  sql.createIndex', 'cloudsql  sql.explainAnalyze'],
        lesson: `Building an index does not oblige anyone to use it. Postgres costs the
          alternatives against its statistics and takes the cheaper one, and for a value
          that matches most of the table a sequential scan genuinely is cheaper. "It is
          slow, add an index" is a guess; the plan is the answer, and Plan Rows against
          Actual Rows tells you whether the planner even believed the right thing.`,
      },
    ],
  },
  {
    id: 'signals',
    number: '08',
    name: 'SIGNALS',
    tagline: 'Messages you cannot process, and events you have to find.',
    difficulty: 4,
    multiplier: 2,
    objectives: [
      {
        room: 'comms',
        task: 'deadletter',
        goal: 'Get the poison out of the queue without losing the good cargo',
        concept: 'At-least-once delivery, and dead-lettering',
        brief: `Five messages, two of them corrupt. Acknowledge what you can process and
          nack what you cannot. Whatever you nack comes straight back with its delivery
          count one higher, until the dead-letter policy catches it.`,
        docs: [
          { title: 'Handling message failures',
            url: 'https://cloud.google.com/pubsub/docs/handling-failures',
            why: 'Dead-letter topics, and the service-agent grant everyone forgets.' },
          { title: 'Subscription properties',
            url: 'https://cloud.google.com/pubsub/docs/subscription-properties',
            why: 'Ack deadlines, delivery attempts and expiration policy.' },
          { title: 'Pulling messages',
            url: 'https://cloud.google.com/pubsub/docs/subscriber',
            why: 'What a pull actually returns, deliveryAttempt included.' },
        ],
        apis: ['pubsub.topics.publish', 'pubsub.subscriptions.pull',
               'pubsub.subscriptions.acknowledge', 'pubsub.subscriptions.modifyAckDeadline'],
        lesson: `Pub/Sub cannot tell a subscriber that nacked from one that crashed --
          both simply failed to acknowledge, so both get the message again. That is what
          at-least-once means, and it is why every subscriber has to be safe to run twice
          on the same message. A message nobody can process would be redelivered forever;
          the dead-letter policy is the thing that stops one bad frame from blocking
          everything queued behind it.`,
      },
      {
        room: 'bridge',
        task: 'logquery',
        goal: 'Find the incident. Exactly it, nothing else',
        concept: 'Log filters, and why severity is not enough',
        brief: `Seven structured entries just went into Cloud Logging and one is the
          breach. Two other entries are warnings and the reactor also logged something
          harmless, so neither severity nor subsystem alone will isolate it. Build a
          filter that returns one row.`,
        docs: [
          { title: 'Logging query language',
            url: 'https://cloud.google.com/logging/docs/view/logging-query-language',
            why: 'The filter grammar this deck makes you compose.' },
          { title: 'Structured logging',
            url: 'https://cloud.google.com/logging/docs/structured-logging',
            why: 'Why jsonPayload fields are filterable and a text blob is not.' },
          { title: 'Cloud Run logging',
            url: 'https://cloud.google.com/run/docs/logging',
            why: 'Where a Cloud Run service puts the fields you would search in anger.' },
        ],
        apis: ['logging.entries.write', 'logging.entries.list'],
        lesson: `Too broad returns everything and tells you nothing; too narrow returns
          nothing and tells you nothing either. Both are the same mistake pointing in
          opposite directions, and at three in the morning the difference between a
          filter that isolates the incident and one that returns fifty rows is the
          difference between a five minute outage and an hour. Structured fields are what
          make that possible: you cannot filter on a sentence.`,
      },
    ],
  },
  {
    id: 'ledger',
    number: '09',
    name: 'LEDGER',
    tagline: 'What it costs, and what it costs to get it wrong.',
    difficulty: 5,
    multiplier: 2,
    objectives: [
      {
        room: 'observatory',
        task: 'dryrun',
        goal: 'Price three queries before running any of them',
        concept: 'BigQuery bills bytes scanned, not rows returned',
        brief: `The table is the real record of every run of this game. Price
          <code>SELECT *</code>, the same query with a LIMIT, and one that names two
          columns. Dry runs cost nothing and scan nothing, so check your arithmetic for
          free before you spend anything.`,
        docs: [
          { title: 'Controlling costs',
            url: 'https://cloud.google.com/bigquery/docs/best-practices-costs',
            why: 'Why SELECT * is the expensive mistake and LIMIT does not help.' },
          { title: 'Estimating query costs',
            url: 'https://cloud.google.com/bigquery/docs/estimate-costs',
            why: 'Dry runs, and pricing a query before you run it.' },
          { title: 'Partitioned tables',
            url: 'https://cloud.google.com/bigquery/docs/partitioned-tables',
            why: 'The next lever once you have stopped selecting everything.' },
        ],
        apis: ['bigquery.jobs.query (dryRun)', 'bigquery.jobs.query (maximumBytesBilled)'],
        lesson: `LIMIT caps the rows you are returned, not the bytes BigQuery had to read
          to find them -- it does not save you a penny, and believing otherwise is the
          most expensive misunderstanding in the product. Storage is columnar, so the
          bill is decided by which columns you name and how much of the table you make it
          look at. A dry run tells you all of that for free, before the money is spent.`,
      },
      {
        room: 'vault',
        task: 'rotate',
        goal: 'Rotate the code without the reactor ever reading a dead one',
        concept: 'Secret versions, and the alias that moves',
        brief: `A secret is a container; versions hold the material; <code>latest</code>
          is an alias that moves the instant you add a version. Every button here is a
          real operation and the order you press them in is the whole task.`,
        docs: [
          { title: 'Adding a secret version',
            url: 'https://cloud.google.com/secret-manager/docs/add-secret-version',
            why: 'How "latest" moves the moment you add one.' },
          { title: 'Destroying a version',
            url: 'https://cloud.google.com/secret-manager/docs/destroy-secret-version',
            why: 'The irreversible half, and why order matters.' },
          { title: 'Access control',
            url: 'https://cloud.google.com/secret-manager/docs/access-control',
            why: 'Per-secret IAM, and the accessor-versus-viewer split this deck uses.' },
        ],
        apis: ['secretmanager.versions.add', 'secretmanager.versions.access',
               'secretmanager.versions.disable', 'secretmanager.versions.destroy'],
        lesson: `Add, verify, then disable. Do it the other way round and the consumer
          reads a version you already turned off, which is an outage you caused during a
          routine rotation. Note also which identity does what here: the keeper manages a
          secret it is not allowed to read, and its 403 is real. Splitting "can change
          it" from "can see it" is most of what secret management is for.`,
      },
    ],
  },
];

export const missionById = (id) => MISSIONS.find((m) => m.id === id);

/** Every objective across every mission, flattened. */
export const allObjectives = () =>
  MISSIONS.flatMap((m) => m.objectives.map((objective) => ({ mission: m, objective })));
