# Storage and preparation performance design

Recorded: 2026-10-09; trusted ClientText update: 2026-10-11. The original frontend design at `3107a34` includes the local readiness work in `595caf1` and the preceding normalized storage, durable save, and Dictionary worker changes. TM added IndexedDB v10/API v17; ClientText added browser v11/API v18, with bounded persistence in browser v12 and class variants in v13. Measurements are local observations, not guaranteed startup times or hosted deployment confirmation.

Use this design when adding another content mode with comparable original content, editable fields, saved work, recovery, and shared editing. StatDescription and ClientText workbook adapters are implemented in source; deployment remains separate.

StatDescription also uses trusted browser facts as of 2026-10-13 (API v22, IndexedDB v20). New ZIP preparation no longer builds or retains proof trees. V2 identities use original ZIP and parser/duplicate configuration; accepted v1 identities retain their root scalar without rebuilding a tree. Browser validation and immutable originals, atomic saves, exact pending commands, history and guarded recovery remain. V20 removes existing browser tree caches, while API v22 prunes only obsolete mutable cache fields and unreachable replaced blobs. Earlier tree/proof timing measurements below describe the retired preparation path. See [trusted StatDescription storage](local_first_server_storage.md#trusted-statdescription-parsing) for trust limits and cleanup commands.

The trusted ClientText follow-up uses API schema v19 and browser v14. Browser parsing is the content authority; the API retains immutable originals, descriptors/summaries and sparse affected work/history. New imports do not build complete compact manifests or Merkle trees. Reusable browser originals are keyed by artifact hash, parser version and role, with authored state isolated by workspace scope. Cold and cached activation report through the existing workspace initialization coordinator. The older manifest/proof measurements below describe the previous storage path, not trusted-client preparation timings.

StatDescription source advancement uses browser v18/API v20. Browser v19/API v21 add complete-only SD staging: incomplete stages move to scoped recovery archives, rejected pending commands retain their payloads for review, and server resets advance revisions. An absent immutable selected-language tag is Missing only; a present incomplete block is Missing + Error. Derived presence comes from immutable originals or verified baseline facts, not padded editor text or UI flags. Existing v19/v21 presence/count corrections add no schema/version bump; full export preserves untouched absent tags without manufacturing blank blocks. Authored drafts and promotion candidates still require complete text before staging. ClientText blank handling is unchanged. Source advancement omits inherited saves identical to the incoming English/translation/metadata, carries metadata-only corrections as Saved with factual old/new provenance, and prioritizes Dropped review for lost translations. Browser cleanup is resumable per scoped workspace; it protects authored destination work and pending operations. Shared cleanup verifies retained originals, identical accepted file hashes, or a server-verified pair of predecessor/current file witnesses with identical English and metadata and emits revisioned staging resets while retaining history and immutable collections. Cached room rejoin compares local-only saved work against the accepted shared state before queueing it, so reconstructed room caches cannot erase or silently ignore that work.

The [Workspace Status Contract](workspace_statuses.md) governs status and recovery meaning. [Local-first Server Storage](local_first_server_storage.md) governs accepted baseline retention, publication, exports, server payloads, and rollout. Read those documents before changing their boundaries.

## Why storage became part of responsiveness

The original single-user design could keep a complete working object in memory and serialize it to LocalStorage. Online collaboration introduces independent durable facts: accepted originals, selected-language saved translations, dropped copies, drafts, queued submissions, shared revisions, conflicts, replay cursors, and acknowledgement receipts. They must survive reloads and commit consistently across the page and save worker.

LocalStorage is synchronous and cannot atomically update these records across stores. Rewriting a whole workspace on every small save also makes the cost grow with total original content. IndexedDB provides transactions, indexes, worker access, and smaller updates. It still incurs structured cloning, object allocation, result delivery, and garbage collection. Moving data to IndexedDB does not automatically make a full-workspace read inexpensive. IndexedDB was introduced in May 2026 before online collaboration; the later per-file refactor removes aggregate habits that collaboration made more expensive.

The current design therefore distinguishes durable records from materialized read views. Ordinary saves operate on affected units. Opening a workspace may materialize a complete view, but must avoid repeated reads, copies, and thousands of independent callbacks.

## Ownership and data layers

New managed SD publication uses [client-prepared snapshots and bounded dispositions](sd_client_publication.md). ZIP parsing, duplicate choices, aggregate summaries and source comparison run in the browser. The API streams original verification, pages frozen affected records, and accepts their complete disposition set atomically; it does not load parsed source catalogs for this path. Existing legacy requests and compatibility exporters retain their original contracts. On-demand recall uses the requested historical file through the browser's existing source worker, rather than hydrating every historical catalog on the API.

| Layer | Authority and lifetime | Rules |
| --- | --- | --- |
| Accepted original | Exact hashed original and accepted parser/duplicate configuration; complete browser baseline or verified reusable cache | Immutable source authority. Includes original English, original translations and entry metadata. StatDescription uses [ZIP-only source storage](sd_baseline_storage.md), without membership proofs or duplicate SD source text in SQLite. UI decoration, saves, shared edits and recovery do not rewrite it. |
| Durable authored work | Per-language staged translations, recovery/provenance, drafts, submissions, history, operations and receipts | Persist facts with captured scopes and revisions. Dropped text is separate recovery evidence, never fallback current text. |
| Workspace/editor views | Detached source, overlaid descriptions, computed statuses, search rows and editor models | Derived, independently mutable read views. Do not persist status booleans as authority. Rendering edits cannot mutate the baseline. |
| Assistance cache | Dictionary/TM snapshots, compiled indexes and English matches | Rebuildable memory data. Same-scope older generations are valid until a completed replacement is applied; hard scope changes invalidate them. |

`baseline_files` is reusable by game/source identity. Workspace and collaboration work additionally require account, branch and selected-language isolation. The browser still loads content into memory for editing; IndexedDB is the durable source of facts rather than a prohibition on memory caches.

## Scope and asynchronous fences

Capture identity before the first await, queue insertion, IndexedDB request or worker message. Do not read a mutable selected version later to choose the destination of already-started work.

- Workspace identity: account, game, branch (initially `default`) and source hash; explicit content groups also capture version/group IDs.
- Translation and collaboration identity: workspace identity plus selected language; preserve role/access context guards in the UI and requests.
- Dictionary scope: account, selected language, game and effective access context. Source/branch changes can reuse the dictionary index while invalidating editor results.
- TM durable scope: account/profile and selected language. Units carry game scope and source/branch provenance; the compiled assistance index also captures selected game/access context.
- Editor result identity: scope plus source, branch, file, editor session and exact English input. Inline/full handoff must retain the intended session and draft ancestry.
- Hard context change: advance the relevant epoch immediately, cancel obsolete requests, and reject late publication.
- Same-scope Dictionary change: advance cache generation; allow a query pinned to an older completed generation unless a newer result has already been applied.

`OfflineStore.activateVersion` also fences the durable active pointer. A token is allocated per account/game/branch pointer before awaits. Superseded activation is checked before and inside pointer writes, and an already queued older pointer transaction is aborted when a newer selection starts. A late activation rejects with `WORKSPACE_ACTIVATION_SUPERSEDED` and `stale: true`; it must not overwrite the active pointer or cached context, even if the newer selection fails. Independent pointer keys remain independent.

## Normalized IndexedDB records

IndexedDB v15 retains the v9/v10 scoped stores in [normalizedStore.js](../public/normalizedStore.js), the authored ClientText stores introduced in v11, and reusable workbook caches:

| Store group | Purpose |
| --- | --- |
| `baseline_files`, `baseline_assets` | Accepted per-file originals; archive decisions and proof/tree assets |
| `translation_workspaces`, `workspace_files`, `workspace_records` | Workspace metadata, factual per-file overrides, staged/recovery/provenance records |
| `translation_drafts` | Durable private checkpoints and captured base/source references |
| `collaboration_rooms`, `collaboration_files`, `collaboration_operations`, `collaboration_records` | Accepted shared state, authored operations, conflicts, carries and recovery |
| `save_submissions`, `save_receipts` | Durable submitted commands and idempotent commit evidence |
| `storage_migrations` | Resumable normalization readiness and progress |
| `tm_units`, `tm_meta`, `tm_outbox`, `tm_records` | Active/suppressed units, local/cloud revisions, pending mutations, conflicts, history and receipts |
| `clienttext_workspaces` | Scoped ready workspace metadata and bindings to reusable originals |
| `clienttext_original_caches`, `clienttext_original_assets`, `clienttext_original_units` | Complete reusable original metadata, exact workbook packages and immutable per-ID baselines, keyed by hash/parser/role |
| `clienttext_assets`, `clienttext_units` | Legacy per-workspace originals/proofs; removed only after resumable cache conversion commits |
| `clienttext_saved`, `clienttext_drafts`, `clienttext_history`, `clienttext_outbox`, `clienttext_receipts` | Per-ID authored values/reviews, private drafts, history, captured retry commands and durable save evidence |
| `clienttext_requests` | Scoped publication, collection and comment request journals with stable IDs |
| `clienttext_memory`, `clienttext_memory_history` | Local field-aware TM projection from valid durable and accepted shared saves |

Aggregate source/workspace/room objects are adapters for consumers, not another copy to rewrite on every save. Existing revision stores remain available. Legacy aggregate KV data remains frozen recovery evidence; once normalized readiness is established, normalized absence is authoritative. Do not dual-write aggregates or clear storage to bypass a blocked upgrade.

### Trusted ClientText preparation

Fresh publication uploads workbook packages, per-role descriptors and workload summaries, plus actual carried work. Parsing and duplicate/structure checks still happen locally. Descriptors do not contain original units or proof trees. Saves send fingerprints and original targets only for the affected ID. Repeated original files reuse complete caches across versions; drafts, saved values, history and retries stay under their full workspace scope. Save operations leave the immutable cache valid. Warm activation still materializes the editing view and overlays current work.

`node scripts/validate-clienttext-samples.cjs --trusted` validated all 307,459 Thai/French IDs, including byte-identical no-op exports. Each workbook's descriptor and initial summary totaled 598–599 JSON bytes. Local Node parsing took 8.4–15.2 seconds per workbook and descriptor/summary calculation took 2.1–3.0 seconds. `--trusted --german` validated 158,386 more IDs with 596–600 bytes per workbook, 7.4–7.9 seconds parsing and 2.4–3.2 seconds summary calculation. These measurements exclude browser IndexedDB writes, downloading, view activation and network upload; they are not whole-workspace initialization timings.

`node scripts/clienttext-trusted-storage-browser-fixture.cjs --production-french --keep` used a disposable normal browser origin and real worker/native IndexedDB with the complete French pair (157,909 IDs across 216 sheets). Parsing took 5.19 + 4.96 seconds; descriptor transport/build took 5.30 seconds and first cache writes 28.71 seconds. First materialization from IndexedDB took 3.93 seconds; a fresh-page load took 3.32 seconds. Reusing the originals in another account/version/group took 70 ms with zero original-unit writes. Hot in-memory views took about 4 ms. Reads stayed bounded at 128 records and original files retained their checksums. These times cover the cache fixture, not downloading, Dictionary preparation or complete editor initialization; cache reuse avoids parsing but cannot eliminate the first IndexedDB materialization.

`node scripts/clienttext-browser-fixture.cjs --trusted-cache-only --keep` validates the actual shared initialization screen for cold and cached opens, all four themes, parser-v1 originals and native legacy workspace conversion. An injected lost API acknowledgement replays the exact old save body/mutation ID and accepts its receipt without uploading manifests. Incomplete original caches rewrite bounded batches and verify the durable record count before becoming ready or retiring legacy originals, including retries arriving in a different record order.

### Previous bounded manifest preparation

Workbook ZIP size does not represent the size of its parsed data. The supplied Thai workbook has 149,550 IDs: its parsed-unit JSON is about 152 MB, compact manifest 145 MB and proof tree 30 MB. Returning database rows with both units and compact metadata, or journaling both predecessor and incoming witnesses for every carried ID as one value, can exceed Chromium's serialization limit.

The previous manifest path introduced primary-key pages of at most 128 rows and discarded unneeded compact copies per page. Import batches validated accepted compact metadata and enqueued writes without a separate existence read per ID. Worker inputs and outputs still stream bounded collections, with oversized individual records fragmented into transferable bytes. Legacy journal/proof fragments remain readable for conversion and exact queued-request replay. Small committed journal headers reference completed fragments, preserving request IDs and scope guards.

That path loaded each predecessor proof tree once per workbook and read necessary proof chunks for individual saves. Equivalent hashing reused bounded scratch/cache data; the Thai manifest benchmark improved from 28.7 to 13.3 seconds with the same baseline ID and Merkle root. Prepared SQL statements and one-transaction copies reduced a local synthetic 20,000-ID staging/finalization fixture from 3.94 to 1.74 seconds. Capability-gated gzip reduced its compact JSON from 20.36 to 3.29 MB. Trusted preparation eliminates those manifest uploads and proof calculations; the historical measurements are not its current upload costs.

### Atomic saves and deferred navigation

[pendingSaves.js](../public/pendingSaves.js), [saveWorkerClient.js](../public/saveWorkerClient.js), [saveWorker.js](../public/saveWorker.js) and [offlineStore.js](../public/offlineStore.js) separate navigation from durable save acknowledgement:

1. Capture and detach the command, its scope, stable job ID, expected base and checkpoint revision.
2. Journal the compact submission durably before releasing the current editor. Prepare and paint the destination before dispatching heavy queued work where the navigation path holds the queue.
3. Execute the same affected-file storage command in the save worker or direct fallback.
4. Commit translation facts, history, exact recovery/checkpoint consumption, collaboration retry work and receipt together.
5. Publish Saved/status only after durable acknowledgement. Consume only the submitted checkpoint revision; newer typing remains recoverable.
6. On uncertain worker completion, retry the same job ID/content and read its receipt. Never create a fresh ID and blindly resend. Reload replays durable submissions with their original identity and scope.

Receipts verify command signatures. A reused ID with different content is an error. UI callbacks run after durable acknowledgement and must not turn an observer failure into a duplicate saved revision. Remote event changes and replay cursor commit together; a mutation acknowledgement does not skip unseen events.

TM learning prepares only the saved file's complete English/target entry pairs, then joins the same affected-file transaction. It does not rescan the workspace or modify the immutable baseline. Nonblank syntax/structure-compatible pairs are eligible; unresolved Dropped text and drafts are not. Unit identity uses raw source and canonical context within language/game scope. Corrections update the active unit and append history; tombstones prevent automatic relearning. Revision and mutation checks preserve replay safety across local saves and cloud events.

Core normalization shares the API's field limits: source/target 32,768 characters, note/condition/remarks 4,096, filepath 2,048, and at most 128 stat IDs of 1,024 characters each. Oversized auxiliary learning is excluded without failing the translation save. Explicit imports/edits must validate before queuing; wire mutations additionally respect 100-unit and 1 MiB limits.

## Combined activation and immutable source reuse

Before the optimization, opening could separately read source, materialize workspace, fetch imported baseline, and then copy original content again for rendering. Profiling showed repeated copies, allocation and garbage collection rather than Dictionary worker activity.

The implemented activation path is:

1. Capture the workspace scope and complete any required readiness conversion.
2. In one readonly transaction, capture metadata, workspace file rows, workspace records, accepted original rows and baseline assets in parallel.
3. Wait for the readonly transaction to complete. IndexedDB responses are already detached values.
4. Materialize source, workspace overlays and retained baseline views cooperatively outside the transaction.
5. Return `{ workspace, source, baseline, scope, sourceBaselineId }` where the provider can prove accepted source provenance.
6. Apply selected-language translations/statuses to the detached source, wait for the first Dictionary snapshot and prepare cached shared work before releasing the local initialization gate.

`materializeActivation` checks work inside array/object copying, stable merge sorting, recovery assembly and file overlays. `runActivation` targets 4 ms slices, checking the clock after 32 generator steps and yielding through an actual task. This is a cooperative target, not a bound on native IndexedDB cloning, a single primitive operation, browser GC or OS scheduling.

Do not insert task yields into an active readwrite transaction: the browser can close the transaction between tasks and break atomic work. The post-transaction capture/assembly split is deliberate. Captured rows remain a consistent snapshot if the live workspace changes during assembly.

The source, workspace descriptions and imported baseline source are independent views. [index.js](../public/index.js) reuses the supplied detached source only when `sourceBaselineId`, archive ID, game, account, branch, source hash and description count agree and the source array does not alias the imported baseline. Legacy or unproven adapters retain the baseline as authority and copy it. A marker alone is not permission to trust an arbitrary mutable source.

The accepted baseline need not be recursively frozen in production; freezing the whole corpus itself costs time. Tests use deeply frozen baselines to enforce the invariant. Language changes during preparation rerun the overlay with the latest language before publication.

### Transaction-local read reuse

Immutable baseline reads are shared within one transaction, including in-flight selected reads requested by room and workspace adapters. Missing baseline rows remain uncached because an import may insert them later in that transaction. Caches end at transaction boundaries.

Baseline asset reads are reused only in readonly transactions. Assets may be replaced by a same-identity import, so readwrite reads must see subsequent puts. Avoid broad process-level caching of mutable assets under an assumed immutable identity.

## Bounded selected reads

Thousands of point requests can occupy the event loop with success callbacks even when individual requests are small. [normalizedStore.js](../public/normalizedStore.js) and [normalizedRooms.js](../public/normalizedRooms.js) use an adaptive strategy:

- Fewer than 128 selected keys: preserve exact point/index reads. Ordinary one-file saves and draft lookups remain narrow.
- Larger selections: deduplicate and sort encoded keys, then process batches of at most 128 keys.
- Count the bounded range between the first and last key before materializing it.
- If the range exceeds eight rows per selected key, use exact requests for that batch; otherwise read the range and retain only rows with the expected scope and selected keys/paths.
- Deduplicate results by primary key, preserve established requested-file/per-path order where required, and keep absent baseline rows insertable.

The row-count guard prevents a sparse selection from decoding an unlimited interval of unrelated recovery text. It is a row bound, not a byte bound: an exceptionally large row can still be expensive. Increasing batch size or overfetch allowance needs a profile and recovery/isolation tests.

Room selection preserves operation closure: if an operation spans several files, all its member paths and required operation IDs enter the final selection. It reads headers for selected recovery groups without hydrating their unrelated file members. Cold sparse reconnect discovers actual shared/authored/recoverable work instead of expanding every immutable manifest original into workspace descriptions. Partial projections must not erase unloaded groups or load cold import-recovery archives merely to save one file.

The exact selected originals are hydrated only after the final affected-path set is known. Granular room/workspace writes remain atomic and preserve unchanged rows, ordering, carries, conflicts and recovery identity.

## Dictionary preparation and two cache generations

[dictionaryMatching.js](../public/dictionaryMatching.js) is a shared DOM-free engine used by [dictionaryWorker.js](../public/dictionaryWorker.js) and the cooperative main-thread fallback. HTML rendering and translation diagnostics remain on the main thread.

The worker owns the trie and compiled matching state. Plain snapshots contain definitions, replacements, alternates, notes and game membership. Matching preserves game overrides, alternate normalization, keyword handling, longest-first ordering, boundaries, overlap rules and escaped-text coordinates. Each query owns its matching state.

- `ready` is the completed index available to queries; `building` constructs its replacement.
- A query pins `ready` when it begins and retains it until completion/cancellation.
- Publication changes the ready pointer atomically. Queries already pinned to the old snapshot finish consistently.
- A pinned old ready index becomes `retired`. Another build waits until it is released, limiting the runtime to two compiled indexes. Raw transfer/capture snapshots can still occupy additional memory.
- Queries run round-robin in approximately 4 ms cooperative slices. At most four query slices occur before one available build slice, so queries remain responsive and rebuilds eventually progress.
- An active same-scope build finishes. Only the newest pending input is then built; continuous edits do not repeatedly discard construction.

[dictionaryWorkerUi.js](../public/dictionaryWorkerUi.js) coalesces actual changes with a 150 ms trailing delay and 500 ms maximum delay. Capture detaches rows in bounded work, journals affected IDs, recopies changed rows/membership before sealing, and restarts on wholesale replacement. Never submit Vue proxies or label a mixed capture as a completed revision.

[dictionaryWorkerClient.js](../public/dictionaryWorkerClient.js) transfers bounded plain packets, attaches request ID/scope epoch/cache generation, cancels queries, and retains the plain published snapshot for failure recovery. Worker creation failure, a five-second startup handshake timeout, or crash activates the same cooperative engine on the main thread. Keep rendered assistance while fallback rebuilds; do not introduce a synchronous rebuild. Routine preparation/refresh remains silent. An actionable failure is shown only when worker and fallback cannot prepare.

An open file batches decoded English blocks/table fields once. Translation typing and popup navigation reuse captured results synchronously. On a new publication, refresh assistance without replacing translation text, drafts, inputs, selection, focus, scroll, held dictionary row order or editor session. An open autocomplete popup keeps its results until it closes. Paste, highlights, suggestions and notes use one captured snapshot; dictionary Add/Jump/Edit validates current editable IDs and duplicate creation against the live model.

Closing an editor cancels its queries, not app-level background preparation. Full/inline opening, handoff, draft recovery, restored translations and table/source-diff paths share preparation; reuse exact-English matches when scope/input identity permits. Opening a file does not run an optional full-workspace diagnostic scan.

## TM retrieval and preparation

ClientText bulk preparation uses one detached `prepareMemoryBatch` session for the captured TM library, game and minimum percentage. Preparation, fuzzy traversal and edit distance yield cooperatively; exact/context queries use prepared source/context maps without rereading the corpus for every field. All highest-score distinct-target alternatives are considered, with an explicit overflow result when they exceed the review-choice limit. Candidates write in batches of at most 128 (the UI flushes 64) using selected-unit reads and per-unit candidate indexes, never one full-scope candidate scan per field. Stop retains completed durable batches and already computed candidates in the active scope.

Private review buffers and conflict recoveries live in additive IndexedDB v27 stores, outside workbook values and MTL transport. Whole-ID Save resolves accepted TM claims in the existing transaction with authored text, history, learned TM, draft consumption and receipt. Scope/field/descriptor/base-target guards and review revisions reject changed work; old retry command hashes remain unchanged when no TM claim is present. Protocol-v3 local recovery archives include proposals and edited/rejected review text and restore active claims inert. See [bulk ClientText suggestions](translation_memory.md#bulk-clienttext-suggestions).

Run `node scripts/test-clienttext-tm-performance.cjs` for the synthetic 200,000-pair/1,000-query check, including yielding and zero original corpus reads during queries. `node scripts/clienttext-browser-fixture.cjs --tm-bulk-only --keep` validates Offline and published workbook selection, preparation without draft/history/export changes, per-field review, Save-and-next, native receipt/history, restart and v3 backup/restore. It also checks inline/full native controls and all four desktop themes. These fixtures use disposable browser/API state, never production translations or external inference.

[translationMemory.js](../public/translationMemory.js) is shared by the worker, cooperative fallback, save capture and Node checks. It groups eligible units by game and raw source, then builds exact/safe-variable maps, source lengths and bigram postings. Game-specific raw sources override All. A query first retrieves exact/context matches and verified variable adaptations, then uses admissible length/bigram lower bounds and banded Unicode Levenshtein distance for fuzzy candidates. It has no fixed candidate shortlist: pruning preserves the deterministic top results. Exact identity is raw English; NFC/case/whitespace normalization affects only fuzzy lookup. Ambiguity considers every target variant, including variants beyond the visible result limit.

[tmWorkerClient.js](../public/tmWorkerClient.js) transfers bounded detached packets and fragments large fields. [tmWorker.js](../public/tmWorker.js) publishes completed generations atomically. Queries pin their index until completion/cancellation; a retired pinned index delays the next build, keeping at most two compiled generations. Construction and retrieval yield in approximately 4 ms slices, with captured scope epochs and cancellable requests. Worker failure restores the last published snapshot into the same cooperative engine before building the newest input. Raw snapshots, transfer buffers and garbage can consume memory beyond the compiled index limit.

Insertion validates the live unit's shared/local revisions and the captured editor session, English and draft after any confirmation. It creates a draft only. Prefill additionally requires an unambiguous compatible raw exact/context result and rechecks every row across awaits. Background TM changes preserve current text and actionable errors.

ClientText save-and-next retains its durable workbook Save and resource-outbox acknowledgement. A resource write or ordinary upload acknowledgement can return only its changed committed TM units/conflicts from the same transaction; the editor applies that patch only to the matching account/language and exact prior local snapshot version. Catching up an unchanged server event cursor can advance that version without replacing the library. Unrelated units and the SD worker generation stay intact. A stale/missing patch, peer content change, bootstrap or advanced receipt replay retains the background snapshot path; ordinary change notifications first compare cheap local metadata and skip an already accepted version. Late older snapshots cannot replace newer acknowledged work. This adds no database schema or server API change.

StatDescription saves use the same contract. The save transaction returns only its learned units/conflicts, and the ordinary save acknowledgement applies them before the change notification, whose metadata check then skips the full snapshot. TM cloud upload acknowledgements return the same per-command patch; the editor records the resulting local version on the sync client so its run-end publication reuses the visible library. StatDescription patches also update the compiled worker index once its pinned queries finish. The worker updates the affected source groups and appends postings for new sources, reusing the packed snapshot postings. Suggestions can use a learned pair as soon as its patch is indexed. Missing or stale storage patches keep the background snapshot path. Worker failure rebuilds from the latest accepted library.

On 2026-11-12, a signed-out native-browser run on the production-shaped corpus (16,248 parsed descriptions, 11 language blocks per file) with 40,000 learned TM units measured the save acknowledgement and its 600 ms quiet window at 1.70-1.81 s before and 0.87-1.52 s after, with no full TM snapshot read after Save. Before the fix each save read and republished the whole 40,000-unit library (`getTranslationMemory` 955-983 ms plus 351-377 ms of main-thread long tasks); after it, only a 5-6 ms `getTranslationMemoryState` check remained. TM size scales the old cost linearly, which is the reported degradation for long-running teams. These are local fixture observations, not hosted/user-device latency guarantees.

ClientText matching prepares compatible field/form groups, reuses canonical English/Unicode data, scores duplicate sources once and uses admissible length/bigram bounds. It ranks candidates before generating diagnostics and diffs for the returned results. Raw workbook literals, audio-marker canonicalization, game/form eligibility, context scores and deterministic ordering retain their existing meanings. Immutable shared TM unit identities are reused when a one-ID save replaces a library array.

On 2026-11-08, a disposable native-browser Offline workbook with 50,000 synthetic shared ClientText TM pairs measured Save-and-next at 2,587 ms before and 147 ms after with Dictionary visible, and 3,638 ms before and 341 ms after with TM visible. Cloud scheduling was paused during these timings to isolate local Save/navigation. The four final 1,000/50,000-pair runs observed no full shared TM snapshot read during Save or the following 300 ms, and verified the saved ID, matching durable receipt/history and next selection. An additional 50,000-pair run with the real disposable API enabled measured 154 ms with TM visible, no full snapshot reads through acknowledgement plus three seconds and explicit cursor catch-up, an empty pending queue, and a maximum observed event-loop gap of 53 ms. A separate 58,200-pair dialogue corpus measured matching at 11,095 ms before, 91 ms for a cold prepared snapshot and 2 ms for a repeated query. These are local fixture observations, not hosted/user-device latency guarantees; account synchronization, retries and atomic-save tests remain separate checks.

The read-only Monday-labelled PoE2 ZIP benchmark (`2026-10-05_POE2_StatDescriptions.zip`, SHA-256 `1a2a6115f7807e0c95d0d4f537dac0d8fd3eb1f2c551d1e48d8ff14ee4d3f884`) yielded 30,103 eligible Thai pairs and 26,277 distinct sources. A local Node run built the index in 314 ms and matched seven exact, typo, polarity, variable, short, table and multiline queries identically to exhaustive search; indexed query times ranged from 2 to 264 ms. Retained heap after explicit GC was 68 MiB. These are single-run Node observations, not browser latency guarantees. A separate synthetic 100,000-source check exercises construction/cancellation and reports its larger memory footprint.

Reproduce with `node --expose-gc scripts/test-translation-memory-performance.cjs <zip-path>`; omit the path for the synthetic corpus. Archive decoding uses the sibling API's installed parser/JSZip. It does not mutate the input ZIP or import units into browser storage. Keep exhaustive equivalence checks when adjusting pruning or score normalization.

## Local readiness and background work

[workspaceInitialization.js](../public/workspaceInitialization.js), [index.js](../public/index.js), [cloudUi.js](../public/cloudUi.js) and [collaborationIntegration.js](../public/collaborationIntegration.js) make the readiness boundary explicit:

1. Establish local profile, game, selected language and active source.
2. Load/verify local content, recover queued local work, prepare translation/status/search views, prepare the first Dictionary generation, and reconcile the cached shared room.
3. Publish the usable local workspace and complete Initialization.
4. Start session/network synchronization in a later task after the prepared workspace has had a paint opportunity. Remote synchronization does not own the local readiness gate.

An uncached source download or missing required version facts still needs the appropriate explicit network work. Cached opening should not wait for authentication/network synchronization when local facts are sufficient. Background jobs retain captured contexts, preserve editing, remain silent when healthy, and show relevant failures until resolved. Updating remote work refreshes affected rows rather than reapplying the full corpus.

Lookup rows are lazy: preparing a hidden lookup panel previously walked/reactively copied the whole corpus. [editorLookup.js](../public/editorLookup.js) builds the required visible scope on demand and uses scoped indexes rather than eagerly rendering hidden rows.

Committed saves mark Lookup's index stale without changing its displayed snapshot. The next explicit search/filter action or panel activation refreshes that index; ClientText revisions do not reload the reference catalog. Index construction reads raw committed state, and unchanged queries reuse their results, so ordinary saves and record navigation do not subscribe to or rescan the workbook corpus. Context/access changes and DNT visibility still invalidate immediately.

### ClientText Lookup and workbook comparisons

The ClientText sidebar selects one release group before reading its data. The active workbook shares its in-memory originals. A different ClientText group uses `scanReference` to read pages of up to 128 records with matching saved values, without populating the two-workbook cache used for editing. The search index retains projected fields. Exact text pairs share result cards, with positions linking each card to individual matching records. Switching groups invalidates the previous index. Opening the version selector reads metadata only.

[Version comparison](../public/clientTextVersionCompare.js) is read-only. The [reference reader](../public/clientTextReferences.js) checks the active account, role, game, branch, workbook bindings, language and selected field before publishing a result. The original and local save are keyed reads. Between authorized team workbooks, the reader requests the latest history event for one record with `limit=1`. When the open workbook is private, it reads bounded pages of team changes so private IDs and query text never enter a request. The separate `sdeditor-clienttext-references` database holds verified team work by account, version, group, language and signature. Its own cursor advances with each committed page. Reading one record's history leaves this cursor unchanged. Neither path can mark a workspace synchronized or modify its outbox.

Explicit **Prepare** processes one file at a time with a dedicated worker. It checks the accepted hash, parser, game and record count. A batch has at most 128 units and waits for its IndexedDB transaction before the worker sends another. Only completed files with a verified durable count can be bound to ready workspaces. Cancellation never removes an existing original or a newer import. The reference parser currently limits compressed files to 64 MiB, shared strings XML to 64 MiB and individual worksheets to 32 MiB expanded. It stops at its limits without falling back to the full importer.

Run `node scripts/clienttext-local-browser-check.cjs --lookup-versions` with `CLIENTTEXT_LOCAL_POE2` set to the open Thai workbook. Set `CLIENTTEXT_REFERENCE_POE2` and `CLIENTTEXT_REFERENCE_COUNT` for a distinct cold original. Repeat with `--limited-heap`. Add `--cancel-prepare` for a separate run that cancels during download, opening and parsing before retrying. This fixture uses an isolated profile and local downloads. Its 24 reference versions share an immutable original, so their comparison cost can be measured separately from preparation. Collect process memory separately from the page heap to include worker and native allocations. Exercise actual group access with `node scripts/editor-lookup-browser-fixture.cjs` and private and team comparisons with `node scripts/clienttext-browser-fixture.cjs --version-compare-only`.

In a local Chrome run with a 2,400 MiB JavaScript heap limit, the November 16 Thai PoE2 workbook (155,928 records) retained 653 MiB of page heap after searching for “Vorana” and after ten returns from Dictionary. The same check on `8ff4334` retained 874 and 875 MiB respectively. The new viewer retained 653 MiB after one and 24 prepared versions. Preparing the October 13 workbook (150,808 records) with a broad search open took 29 seconds. Sampled private memory across the test browser processes peaked at about 1.6 GiB during that step. These are measurements for the two files on this machine. Larger workbooks and real network latency still need separate checks.

## Measurements and remaining work

The supplied Thai logs show selected-version opening decreasing from 53.3 s to 5.4 s after local readiness/read reuse changes, then 5.1 s after the activation/batching pass. Cached startup decreased from 37.7 s to 4.4 s. These are observed user runs, not controlled before/after measurements; the large early reduction includes moving remote synchronization beyond the local gate, not only faster disk access. Parent and child log rows overlap and must not be added together.

The later profiled opening was 5.5 s: cached-source read 1.0 s, activation 3.2 s, cached collaboration 1.2 s. Displayed 0.0 s means below the one-decimal display precision, not literally no work.

The user also reported saving decreasing from 2.5–3.5 s to under 40 ms during the same development period. The exact measurement boundary was not supplied. Preserve this as an observed user-facing saving result, not a transaction-only or remote-acknowledgement benchmark. Deferred navigation, granular writes and background work all affect perceived saving; future measurements should separate journaling, local commit and remote synchronization.

The 15.46 capture showed 18,730 IndexedDB success events in five seconds and substantial cloning/GC; this motivated batched selections. The 16.18 capture still showed 6,670 events and timer overhead. Captures cover different windows, so these counts are evidence of work patterns, not a controlled event-count improvement percentage.

Open follow-ups, **not implemented by these patches**:

| Finding | Next design step and constraint |
| --- | --- |
| Activation yielded 127 times with about 534 ms in timer waits; typical waits were about 4.3 ms | Evaluate a shared task scheduler that yields through actual tasks without repeated nested `setTimeout(0)` clamping. Keep injectable deterministic scheduling and fair query/build progress. Promises/microtasks alone do not let input/rendering run. |
| Initialization can appear paused in an inactive tab | Distinguish focus from `document.hidden`. Inactive timers are throttled; animation frames may stop. Current paint helpers check visibility before requesting a frame but do not fully protect against becoming hidden while awaiting it. Make paint waits settle across visibility transitions, with cleanup/cancellation and scope fences. Browsers can suspend a tab entirely, so promise no guaranteed hidden-tab throughput. |
| `continueManagedVersion` reads the entire cached source just to test its length before activation reads it again | Add a cheap readiness-aware source-existence/count operation, preserving legacy conversion/absence semantics and scope. Do not infer existence from an unready migration marker or unrelated baseline. |
| Sparse cached connection rebuilds complete manifests and baseline-derived maps | Cache/reuse validated immutable derived data under accepted baseline identity; separate language-specific baseline states. Account/access and room state remain separately scoped. Do not reuse mutable edited descriptions as accepted originals. |
| Activation remains a several-second phase | Split log timings into storage result delivery and cooperative construction before choosing more changes. Native structured clone and GC cannot be made interruptible by inserting JS budget checks. |

The 16.18 profile contained only a short blur/focus transition, so it does not establish a prolonged hidden-tab stall. Validate that case explicitly before attributing all delay to throttling.

### Measurement policy

- Preserve user production files and storage. Reproduce on disposable normal-mode origins/profiles; test mode bypasses real IndexedDB/authenticated startup.
- Record corpus size/shape, languages, alternates, large entries, affected paths, cache warmth, visibility, hardware/browser, network condition and whether profiling was enabled.
- Capture local readiness separately from subsequent remote work; report parent/child overlaps clearly.
- Measure query p50/p95, rebuild duration, serialization/transfer cost, storage request counts, construction CPU, GC and frame/input gaps. A native API callback leaf is not automatically disk time.
- Use deterministic scheduler assertions for fairness, cancellation and publication. Avoid machine-dependent timing thresholds in automated checks.
- Test a cold initialization, a cached reopen, immediate editor interaction and a delayed open after CPU settles. Use a longer capture or successive windows where the profiler limits capture to five seconds.
- Include hidden-to-visible and visible-to-hidden transitions; do not use keyboard focus alone as visibility evidence.
- Local synthetic fixture timings are not hosted production guarantees. Retest after deployment with comparable inputs and capture windows.

### Managed SD collection exports (2026-10-17)

Modern StatDescription content-group collections now reuse verified parsed originals,
then verified persisted ZIPs, before requesting the original again. The dedicated
source worker checks the ZIP hash, size, directory paths and expansion limits and
extracts only collected paths in batches of at most 64. A detached immutable file
cache retains at most two accepted descriptors, 2,048 files and 16 MiB of serialized
file data. Its key includes the complete finalized archive descriptor, including
ZIP identity, parser and duplicate decisions. It never contains authored targets,
collection results, permissions or authenticated pending requests. Each collection
still fetches its own authorized manifest and preserves the captured operation's
account/access/game/version/group/language fences. Abort disposes only that export's
worker. Corrupt persisted bytes are replaced only after a fresh download verifies.
Legacy collection parsing and ClientText behavior retain their existing paths.

The output is partial at the complete Saved-file boundary: ZIP paths equal the
collected manifest, even when the verified original cache holds the whole source.
A save stages the complete selected-language array for that file, so unchanged
conditional entries within a Saved file are included. One SD file contains one
description declaration; its stat header, English, conditions/variables, remarks,
and original other-language blocks remain intact. The selected language comes
only from the frozen Saved array. Unrelated files, unsaved drafts, pending uploads
and separate Dropped copies are excluded. Synthetic checks cover three originals,
one Saved file with two entries and a separately retained Dropped file. Every
selected-language entry and path in all six real-corpus outputs also matches the
Saved fixture rows: Thai 731 files/1,121 entries, German 764/1,166, Japanese
333/584 and French 1,000/1,515, with zero unrelated paths.

The companion API materializes each Saved row once inside the snapshot transaction,
validates completeness before retaining that same projection, and computes named
version catalog counts only in the final access-filtered projection. An optional
SD-only `projection=files` manifest query sends filepath, target and revision without
the duplicate `units` alias or editing/history metadata. Default responses, stored
cutoffs, request hashes, receipts, Dropped snapshots and ClientText manifests keep
their formats. No schema migration is needed. The frontend also accepts older API
responses that ignore the query; an API redeploy is needed for the server-side gains.

Two local runs used the audit's unchanged 23,189,013-byte ZIP (21,294 non-directory
entries / 20,547 descriptions), with exactly the same fixture targets: Thai 731,
German 764, Japanese 333 and French 1,000 Saved files. French is a stress fixture,
not a production team workload. Edge 155 reported 28 logical processors and 32 GiB
device memory. The browser/IndexedDB/worker and application API caches started cold;
the OS disk cache was not flushed. There was no injected network latency. The final
run had no concurrent browser fixtures.

| Sequence | Audit total incl. catalog (s) | Final total incl. catalog (s) | Final download flow (s) | Baseline lookup to ready (s) | Entries inflated |
| --- | ---: | ---: | ---: | ---: | ---: |
| Thai cold | 6.40 | 1.78 | 1.17 | 0.454 | 731 |
| German | 6.98 | 0.82 | 0.69 | 0.196 | 33 |
| Japanese | 6.71 | 0.32 | 0.20 | 0.002 | 0 |
| French | 7.24 | 0.99 | 0.86 | 0.287 | 236 |
| Thai repeat | 6.62 | 0.49 | 0.35 | 0.005 | 0 |
| Thai after page reload | Not measured | 0.97 | 0.83 | 0.383 | 731 |

These are real local HTTP/native IndexedDB/current collection-method/FileSaver
runs against an isolated on-disk API, rather than synthetic sparse extraction
estimates. The harness supplies scope/UI state instead of mounting the whole app.
The new method reconciles catalog metadata asynchronously; the comparison total
explicitly awaits that reconciliation to match the audit's boundary. Baseline
lookup includes its nested network/cache/worker phases: do not add them twice.
Only the first run downloads the original; reload verifies the persisted ZIP.
Every run and every expanded UTF-16LE/BOM entry is byte-identical to the audit's
ZIP output, and the source ZIP hash is unchanged.

The final cold original transfer took 108 ms at the browser boundary, 76 ms at the
loopback proxy, and 5 ms of API preparation before streamed response headers.
These overlapping boundaries are not separate additive network/server CPU costs.
Snapshot response-ready server times were 377/162/86/203/108 ms for the five-team
sequence; catalog server times were 610/131/125/131/137 ms. The first snapshot
includes preparation (1,462 public-file projections for 731 Saved files); warm
snapshots use one projection per Saved file. Catalogs compute four team counts
once each. Thai manifest payload fell from about 1.44 MB to 0.27 MB. Browser
encoding/compression remains on its existing path (77-305 ms in the final run).
Maximum sampled timer lag was 66.7 ms in that run; an earlier concurrent run had
312 ms, so this does not establish a frame-time or hosted latency guarantee.

Validation passed: all 3,254 frontend tests, all 548 API tests and API syntax
checks, including focused collection/source and workspace/storage/collaboration
regressions. Native source-recovery, SD export progress/cancellation and ClientText
export browser fixtures passed. Coverage includes parser/duplicate invalidation,
corruption and retry, bounded/detached caches, worker failure fallback, Abort during
work, retained receipts, frozen paging, fresh authorization even with warm originals
and revoked access. Explicit partial-export regressions check a Saved file's whole
entry array and separately retained Dropped work.

The broad managed-version default and import-only browser fixtures and the mixed
ClientText/SD browser fixture now pass after updating fixture setup/selectors for
the current publishers, ended HEAD requirement, normalized activation, completed
export dialogs and ended-window warnings. The mixed fixture verifies independent
identical-ZIP groups online and offline, explicit Dropped review when the new
original lacks the selected translation, and predecessor discovery across an
omitted-content version. These fixture repairs do not change production behavior.

Private reproducible inputs, scripts, phase/HTTP results, byte checks and logs remain
under ignored `temp/sd-collection-optimization-20261017/`; the original audit remains
under `temp/sd-collection-audit-20261016/`. No game source, target text, sessions or
generated collections are added to Git. These changes are source implementation
and local evidence, not a deployment or production benchmark.

## ClientText implementation and measured preparation

[contentAdapters.js](../public/contentAdapters.js) supplies shared serialization/history/lookup/TM contracts; ClientText preserves raw `@`, actual newlines and literal `\n` rather than applying StatDescription editor transformations. Field kind and grammatical form constrain memory matching; heading, workbook role, sheet and record/field IDs remain context/provenance. Gender enum cells, blanks, grammatical `NONEXISTENT` sentinels, unreviewed Outdated values, conflicted records and source-only carries do not teach TM. Turkish Normal/Possessive forms treat `NONEXISTENT` as literal text and retain independent form contexts. Accepted shared events teach the local projection, independently of legacy cloud TM.

Workbook parsing, descriptor/summary preparation and full export run through the ClientText worker. Legacy manifest hashing remains available for compatibility checks. Immutable units are written in resumable batches, then materialized once for editing; a save touches its unit, draft, history, outbox, receipt and memory projection atomically. Worker/transaction uncertainty retries the identical job ID. Polling reuses unchanged saved objects and status caches, and event pages commit their cursor with accepted work. An acknowledgement cannot skip unread events. This avoids routing a 100,000-plus-row workbook through StatDescription aggregate storage.

ClientText save commands may carry `origin: 'save'` or `origin: 'restore'`. An explicit origin belongs to the signed command, local history, durable retry outbox and accepted server history/event; retrying a job with a different origin is rejected. Commands that omitted origin retain their original signature and exact queued HTTP bodies. This is additive metadata on existing stores/tables, with no browser or API schema migration. The API advertises supported origins through `clientTextSaveOrigins` in its content policy. `getDraftSummaries(scope)` reads bounded pages of only the scoped draft store and returns unit ID, revision and update time for list filters/counters; draft values and original workbooks stay outside that projection.

The initial disposable normal-mode browser run used the attached production workbooks: **149,550 Thai units, 89,659 French normal units and 68,250 French Gender units**. Combined preparation took **53.5 s** and storage **73.1 s**. Cached Thai opening took **6.1 s** and full export **8.2 s**; French paired opening took **9.35 s** and paired export **15.5 s**. A second successful production-file run under concurrent load recorded **97.8 s** preparation, **139.5 s** storage and **2.75 s** maximum event-loop lag; Thai opening/export took **6.0/8.15 s**, and French pair opening/export **7.72/12.36 s**. Different load conditions prevent a direct before/after speed comparison. These are local phase observations, not a hosted service benchmark or a promise for every machine.

After bounded reads/writes/worker transport and equivalent hashing changes, the same three files passed again: **43.65 s** preparation, **22.23 s** local storage and **9 ms** maximum measured event-loop lag across 658 timer ticks. Cached Thai opening/edit/export took **2.90/0.90/5.20 s**; French Normal/Gender opening/edit/paired export took **2.89/0.93/6.09 s**. All 307,459 IDs, theme layouts, F2 saves, workload fills and untouched workbook package parts were checked. This local import/export run does not measure network publication. `node scripts/clienttext-browser-fixture.cjs --production --keep` reproduces it; `CLIENTTEXT_PRODUCTION_DIRECTORY` overrides the sample folder.

The separate `--large-journal` browser case persists and reloads a **294,954,780-byte** carry checkpoint, beyond the old 257,949,696-byte single-value limit. It verifies bounded writes, exact hydrated text after reload, preservation of the previous complete checkpoint on injected fragment failure, same-ID retry and deletion. Resume reads accepted compact records directly instead of rehashing all original units on the UI thread. API gzip routes and limits are covered by the sibling API tests; local browser fixtures do not establish hosted CORS or deployment.

The implementation checkpoint passed **346 focused checks** before later integration fixes; use current suite output for the final count. The disposable shared-publication/collection browser fixture also passed, followed by draft reload, injected failed-original-upload recovery, cached publication resume, proof-verified saves and frozen collection export. Mixed new StatDescription/ClientText group switching and both frozen collection formats passed. Repeated-original StatDescription versions also passed independent group saves, cancelled selection and actual offline activation of both groups. A cached immutable baseline and a ready group workspace are separate facts: opening a new group creates empty independent work from the verified retained original; it does not reuse another group's saves. Collaboration stays detached through version confirmation and central workspace activation, and resumes only when loaded workspace metadata matches the selected group/version. Production-file and synthetic local checks do not establish hosted authentication/deployment or restoration from production backups.

## Shared editor presentation

[editorComponents.js](../public/editorComponents.js) owns the native field/highlight layer, file tools, Preview, Dictionary rows and autocomplete DOM used by StatDescription and ClientText. [editorSession.js](../public/editorSession.js) supplies the presentation controller and captures account/game/branch/version/group/source/language/access plus unit/field/session identity. Format codecs, statuses, durable saves and sync remain with their mode-specific owners. Full fields follow StatDescription's English-above-translation layout; inline fields retain side-by-side blocks. ClientText forms, Gender metadata, class variants, review hashes and Developer notes remain adapter features.

Each format adapter exposes context, stable field descriptors, actions, tool controllers, capabilities and extension slots. Fields include exact source/target, control type, token ranges, diagnostics and metadata, including hidden workbook fields. Actions delegate edit, insert, copy, focus, selection capture/restore, save and navigation to the existing mode owners. Shared components consume the controller facade; SD recovery rules and ClientText workbook rules stay outside their templates. Individual Lookup, TM, History and Comments panels are registered inside the shared Tools component.

The ClientText field controller maps native textarea offsets back to raw strings. Ordinary edits preserve untouched CRLF; paste, Dictionary, TM and highlight insertions preserve exact supplied raw text. Bounded per-field checkpoints reconcile native Undo/Redo with exact raw newline bytes, while textarea DOM values use the browser's normalized line endings. Highlight ranges escape source text and attributes and accept Dictionary matches only for the exact field English. Late handlers and deferred caret/focus callbacks reject replaced scopes, units and fields. A completed Dictionary pack waits until the current autocomplete popup closes before replacing its captured results.

[editorReferenceCatalog.js](../public/editorReferenceCatalog.js) prepares read-only reference groups for cross-mode Lookup within the selected release and authorized language. Cached originals are reused; explicit preparation may fetch missing originals. Preparation never activates a workspace, joins a room, stages translations or replaces the active draft. StatDescription references prepared without an activated workspace use a bounded session cache; ClientText reuses its verified original cache. Mode/group filters retain opaque ClientText unit/field identities, and the shared Comments panel keeps its existing audience, unread, polling and access guards under a group-scoped ClientText identity.

## Disposable dialogue audio cache

ClientText dialogue playback uses a separate, bounded media cache in the companion API and the browser's ordinary HTTP cache. Audio is fetched only after a playback action. This cache has no authored-data or baseline-retention role, adds no IndexedDB stores or SQLite rows, and may evict clips by age or least-recent use. See [Dialogue audio](dialogue_audio.md) for the endpoint, configuration and validation boundary.

## Extending to another content mode

Keep the storage/lifecycle design common and place format-specific behavior behind an adapter. Start with explicit unit and field identities; do not make an array position or display name the durable ID if it can change.

| Adapter responsibility | Required contract |
| --- | --- |
| Parse and accepted configuration | Produce detached original units, ordered source fields, original language fields, validation metadata and accepted duplicate/parser decisions. |
| Unit/field identity | Stable path/unit ID plus stable field ID where a unit has several independently editable fields; define source advancement behavior when fields are added, reordered or removed. |
| Count/shape validation | Describe expected editable field count/order/types and explicit blank semantics. Do not assume every mode is one array of English lines. |
| Original witness/hash | Include all original fields needed for equality, Missing/Revised decisions, recovery and export; preserve canonical encoding/parser configuration in accepted identity. |
| Overlay and status | Apply selected-language staged work to an independent view and derive status facts from original/staged/recovery provenance. No persisted UI flags. |
| Serialize/export | Ordinary local export uses verified originals plus durably staged Saved text, including completed local saves still awaiting upload. Managed collections use their frozen server-accepted Saved manifest. Preserve untouched fields and encoding. Private drafts, uncommitted local submissions and unresolved Dropped copies are not fallback export text. |
| Assistance units | Supply exact decoded source text and field IDs to batched matching, then map escaped coordinates back to the renderer without reparsing on every translation keystroke. |
| Recovery and advancement | Preserve old source/field metadata with text and stable recovery ID; explicitly reconcile shape changes without silently promoting or discarding evidence. |

Reuse scopes, activation snapshots, atomic submission/receipt commands, affected-unit projections and worker assistance as infrastructure. Add a content-mode discriminator wherever identities or parser/serializer contracts could otherwise collide. A mode-specific source change remains a hard editor-result fence even if Dictionary scope is unchanged.

### Implementation checklist

1. Read the status/baseline contracts and identify the accepted source authority for the new mode.
2. Define stable unit/field IDs, canonical source identity, blank/shape rules and serializable plain payloads.
3. List durable facts, derived views and cache ownership separately. Prove edits cannot mutate accepted originals.
4. Capture full scope before awaits; test late replies, account/language/source/branch changes and overlapping activation writes.
5. Keep ordinary saves/queries bounded by affected units. Define bulk thresholds and overfetch guards using realistic record distributions.
6. Commit authored work, exact recovery consumption, history, retry operation and receipt atomically. Replay with the original command identity.
7. Capture bulk readonly rows consistently, close the transaction, then yield during construction. Never split atomic writes across tasks.
8. Reuse validated detached views and immutable derived data rather than cloning them again in each consumer.
9. Prepare local necessities before the gate, defer remote work, and preserve user editing during reconciliation.
10. Route every opening/recovery/handoff/render path through shared preparation and preserve popup snapshot consistency.
11. Exercise unsupported workers, uncertainty, interrupted conversion, absent source evidence and fallback preparation.
12. Validate real IndexedDB and keyboard interaction in disposable desktop profiles, including all four themes and visibility changes.

## Code and validation entry points

| Change | Implementation | Focused checks |
| --- | --- | --- |
| Normalized rows, bounded reads, transaction-local reuse and cooperative activation | [normalizedStore.js](../public/normalizedStore.js) | `node scripts/test-normalized-storage.cjs` |
| Room operation closure, recovery headers and partial projections | [normalizedRooms.js](../public/normalizedRooms.js) | `node scripts/test-normalized-rooms.cjs`, `node scripts/test-collaboration-storage.cjs`, `node scripts/test-collaboration-sparse-sync.cjs` |
| Pointer fencing, submissions/receipts and compatibility | [offlineStore.js](../public/offlineStore.js), [saveWorkerClient.js](../public/saveWorkerClient.js) | `node scripts/test-storage-upgrade.cjs`, `node scripts/test-save-worker.cjs`, `node scripts/test-editor-drafts-storage.cjs` |
| Local initialization gate and immutable render reuse | [index.js](../public/index.js), [workspaceInitialization.js](../public/workspaceInitialization.js), [collaborationIntegration.js](../public/collaborationIntegration.js) | `node scripts/test-collaboration-lifecycle.cjs`, `node scripts/test-initialization-phases.cjs`, `node scripts/test-workspace-initialization.cjs`, `node scripts/test-managed-versions.cjs` |
| Worker matching/capture/fallback | [dictionaryMatching.js](../public/dictionaryMatching.js), [dictionaryWorkerClient.js](../public/dictionaryWorkerClient.js), [dictionaryWorkerUi.js](../public/dictionaryWorkerUi.js) | `node scripts/test-dictionary-worker.cjs`, `node scripts/test-dictionary-worker-client.cjs`, `node scripts/test-editor-dictionary-index.cjs` |
| TM matching, worker fallback, draft insertion, durable learning and cloud replay | [translationMemory.js](../public/translationMemory.js), [tmWorkerClient.js](../public/tmWorkerClient.js), [tmUi.js](../public/tmUi.js), [tmCloudSync.js](../public/tmCloudSync.js) | `node scripts/test-translation-memory.cjs`, `node scripts/test-translation-memory-worker.cjs`, `node scripts/test-tm-ui.cjs`, `node scripts/test-tm-storage.cjs`, `node scripts/test-tm-cloud-sync.cjs` |
| Editor/lookup/render paths | [editorLookup.js](../public/editorLookup.js), [inlineEditor.js](../public/inlineEditor.js), [index.js](../public/index.js) | `node scripts/test-editor-lookup.cjs`, `node scripts/test-editor-lookup-ui.cjs`, `node scripts/test-editor-opening.cjs`, `node scripts/test-inline-editor.cjs`, `node scripts/test-render-safety.cjs` |
| Shared native fields, session adapters and cross-mode references | [editorComponents.js](../public/editorComponents.js), [editorSession.js](../public/editorSession.js), [editorReferenceCatalog.js](../public/editorReferenceCatalog.js) | `node scripts/test-editor-components.cjs`, `node scripts/test-editor-session.cjs`, `node scripts/test-editor-reference-catalog.cjs`, `node scripts/clienttext-layout-browser-fixture.cjs` |
| ClientText parsing, trusted descriptors/cache, atomic saves, events and raw field adapters | [clientTextCodec.js](../public/clientTextCodec.js), [clientTextState.js](../public/clientTextState.js), [clientTextStore.js](../public/clientTextStore.js), [clientTextSync.js](../public/clientTextSync.js), [contentAdapters.js](../public/contentAdapters.js) | `node scripts/test-clienttext-codec.cjs`, `node scripts/test-clienttext-state.cjs`, `node scripts/test-clienttext-store.cjs`, `node scripts/test-clienttext-sync.cjs`, `node scripts/test-clienttext-ui.cjs`, `node scripts/test-content-adapters.cjs` |

Use [normalized-storage-browser-fixture.cjs](../scripts/normalized-storage-browser-fixture.cjs) for real IndexedDB behavior, source/workspace isolation, pointer races and dense versus scattered selections. Use [startup-performance-browser-fixture.cjs](../scripts/startup-performance-browser-fixture.cjs) for 20,000 controlled rows, all four desktop themes, hidden lookup laziness, immutable baseline reuse, local/remote gating and typing/focus/caret/scroll/layout preservation. Its controlled provider is not a production ZIP import or full hosted network test.

Extend existing tests rather than adding a framework. Syntax-check touched JavaScript and run `git diff --check`; `npm test` is an intentional frontend stub. Current frontend rollout requires API schema v21 and separate API checks first. New ClientText v4 preparation/publication also requires the API's advertised parser capability; this parser extension adds no schema migration. TM's disposable normal-mode browser check is `node scripts/tm-browser-fixture.cjs --check`; ClientText uses `node scripts/clienttext-browser-fixture.cjs --check`, with `--turkish-forms-only` for Turkish keyboard, save/reload, history and export checks. `node scripts/validate-clienttext-samples.cjs --all-languages <folder>` validates the supplied workbook set without writing originals. Browser fixtures do not establish hosted OAuth/CORS or production restoration readiness.
