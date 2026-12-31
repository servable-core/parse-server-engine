# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

For fast copy-paste usage (including the `Servable.App.Transaction` reference implementation), see `QUICKREF.md`.

## What this repo is

`@servable/parse-server-engine` — the concrete Parse Server binding for `@servable/server`'s taxonomy. `createApp()` sets up Express + CORS; `adaptApp()` returns the real `Servable.App.{Object,Query,Cloud,User,Role,File,Installation,LiveQuery,Session,Schema,Config,ACL,Transaction,Route,Jobs}`; `doLaunch()` constructs and starts the actual `ParseServer` instance.

## unischema — `launch()` replaces `launchWithMigration`/`launchWithNoMigration`

See `.docs/technical/unischema-plan.md` (workspace root) for the full plan.

`src/launch/index.js` — one function, one path. Always passes the full class `definitions` (`appProtocol.schema.classes.all`) to Parse Server's own `schema` config option, the same way `launchWithMigration` (deleted) always did.

**Why the old split existed, and why it's gone**: `launchWithNoMigration` (also deleted) deliberately *omitted* `definitions` entirely, relying on a prior "migrating" boot having already applied the schema Parse now keeps cached. `@servable/server`'s own boot-time check (`checkSchemaCompatibility`, see that package's `CLAUDE.md`) now decides, *before* this function is ever called, whether the current build's schema is safe to apply (drift-checked against the committed artifact, floor-checked against the database) — so every boot applies the full schema, not just the ones some prior version-comparison decided counted as "a migration." Parse's own `lockSchemas: true` / `deleteExtraFields: false` / `recreateModifiedFields: false` (`doLaunch/index.js`) already make this additive-only and idempotent — a boot that changes nothing just confirms the existing schema matches, exactly like every other boot.

`src/index.js` exports `launch` where it used to export both `launchWithMigration` and `launchWithNoMigration`. If you're looking for the old files, they no longer exist — this is the whole replacement, not a rename.

## State store (utilless) — Servable's boot bookkeeping lives in Parse's own MongoDB

PEAKUB-321. `@servable/server` no longer talks to a separate "utils" MongoDB. It defines a state-store contract (`src/lib/stateStore/index.js` in that package) and calls `engine.createStateStore({ servableConfig })` during boot; this engine implements it in `src/stateStore/`.

- **Where**: plain collections in the engine database (`servableConfig.envs.databaseURI` → parse config → `ENGINE_DATABASE_URI`, same order as `register/transaction/detectReplicaSet.js`): `servable_schema_states` (compatibility floor), `servable_seed_states`, `servable_config_states` (hash-skip records). Backed up and restored together with the data they describe — the reason for the move.
- **Not Parse classes, on purpose**: a class would sit inside the schema the floor guards and the drift check covers, show up in the dashboard/REST, and pick up protocol triggers. Parse ignores collections that aren't in `_SCHEMA`; the `servable_` prefix stays clear of Parse's `_`-prefixed system classes.
- **Own `MongoClient`** (one per URI, process lifetime), not Parse's adapter: the floor check runs before `launch()`, when no `ParseServer` exists yet.
- **`schemaState.recordApplied` is one aggregation-pipeline `findOneAndUpdate` with `$max`** — never a read-then-write (that shape regressed an already-raised floor under interleaved pods; see `@servable/server`'s CLAUDE.md). Artifact hashes go through `$literal`.
- **Unique indexes** (`key`; `type`+`entityId`) plus one retry on `E11000`, so pods upserting a brand-new record at the same time end with one document.
- **`unwrap()`** accepts both mongodb 4.x `ModifyResult` and 6.x document results from `findOneAndUpdate`, so a driver bump doesn't silently break read-backs.
- **Not a lock**: `bootState` is bookkeeping; nothing here excludes concurrent pods.

**This package has no notion of the old utils database — deliberately.** No import code, no `SERVABLE_UTILS_DATABASE_URI`, no extra env var: the store reads and writes the engine database and nothing else. An engine database with no state yet is a legitimate starting point (the floor defaults to 0, and the first boot simply re-runs the hash-skip passes for seeds and configs). Boot-time data migration is precisely what unischema removed; don't add any back here.

Apps that ran an older `@servable/server` and still have state in a separate utils database copy it across once with a throwaway script of their own (for peakub: `peakub/scripts`' `project/servable-migrate-utils-state`, run in development and production — PEAKUB-325), not with anything shipped in this package. Such a copy is optional rather than a correctness prerequisite: seeded rows are matched by `uniqueRef` (a content hash when a seed defines no `ref.js`) and left untouched when unchanged, and `ServableConfig` is fetched by `protocolId` with the same hash early-return, so a first boot against an empty store re-checks that state instead of duplicating it.

`setConfigurations/adapt.js` no longer builds `configuration.lock` (its only content was the utils URI). The unused `agenda` dependency was removed; `Servable.App.Jobs` uses `@hokify/agenda` against the engine database (`configuration.config.parse.databaseURI`), unrelated to the utils database.

Tests: `tests/unit/stateStore.test.js` (URI resolution, fail-closed import, no MongoDB) and `tests/integration/stateStore.test.js` (real MongoDB: floor never lowers under interleaved/concurrent writers, boot-state upserts, import idempotency and precedence). The integration test uses `SERVABLE_TEST_DATABASE_URI`, defaulting to a scratch MongoDB on `127.0.0.1:27018` (`root`/`DATABASE_PASSWORD_TO_CHANGE`), and skips when none is reachable — start a throwaway `mongo:7.0` for it rather than pointing it at a shared dev database.

## Engine options, patches and ensured indexes (2026-11-23)

Design note: `docs/engine-options-and-ensured-indexes.md`. In short:
- `src/options/index.js`: the engine's options, `servableConfig.configuration.config.engine.{isFastObjectGetEnabled, isSchemaControllerReuseEnabled, areDeclaredIndexesEnsured}`, each overridden by its environment variable when it says on/off (`PARSE_FAST_OBJECT_GET`, `PARSE_SCHEMA_CONTROLLER_REUSE`, `SERVABLE_ENSURE_DECLARED_INDEXES`).
- `src/patches/`: changes to Parse's own behaviour, installed by `launch` right after `ParseServer.start()`, never failing the boot. A new one comes with its option and a test against the real SDK / Parse Server.
- `src/indexes/`: `Servable.App.Indexes.ensure` and the schema's `ensuredIndexes`, made after boot one at a time, never awaited, never dropped, through Parse's MongoDB adapter with Parse's own options (so an index Parse made before is found identical). `launch` strips `ensuredIndexes` from what Parse Server receives.
- Tests: `tests/unit/{fastObjectGet,reuseSchemaController,enginePatches,indexes}.test.js`; against a real MongoDB (scratch, 27018): `tests/integration/{indexes,launch}.test.js`. The launch test mounts Parse Server on an Express app that never listens.

## Route cache, cache bypass and session lookups (2026-11-23, audit F3/F7/F8/F9, owner's Q1092 a, Q1094 a, Q1095 a)

- **Route cache** (`src/register/route/cache/`, both stores share `cache/lib/`): only a success is kept (status 200-299 and not marked by `processHttp` as an error answer: Parse codes such as 209 are in the 200s), with its status, Content-Type and the body as sent, once (`cachedAnswer.js`; Redis entries `SRC2 <header>\n<body>`, older entries are misses, never replayed). A window that is not a positive number keeps nothing. Keys never hold a token, only `sha256(token)` cut to 32 hex (`hashSessionToken.js`).
- **Who a signed-in answer belongs to** (2026-11-24, owner's Q1961 b; `cache/lib/readerCredentials.js`): the credentials @servable/server's user resolver reads (`lib/servable/server` `src/launch/wireSchema/register/routes/utils/userResolver.js`): `Authorization: Bearer <access token>` (read with the resolver's own pattern, `getBearerTokenFromRequest.js`) and the session token (`x-servable-session-token` header, then parsed cookies, then the raw Cookie header, a cookie sent twice counted the first time like `cookie.parse`, `getSessionTokenFromRequest.js`). The resolver takes the bearer when it verifies and the session otherwise; the cache cannot verify a JWT, so a `userExists` key names every credential carried: `<address>#s:<digest>.i:<device>`, `<address>#b:<digest>`, or `<address>#b:<digest>+s:<digest>.i:<device>` for both (an entry then only reaches a request with the same two). `<device>` (owner's Q1971 b) is the digest of `x-servable-installation-id`, or `-` when absent or empty: with the legacy device binding on (`AUTH_LEGACY_SESSION_DEVICE_BINDING`, default on, in @servable/server's `authConfig.js`) the resolver answers a session sent from another device anonymously, so that answer is filed apart and never fills the owner's entry; the bearer path checks no device, so a bearer's part has none. No raw id in any key. The namespaces keep a bearer's digest from standing for a session's; `#` never appears in a normalized address. "Signed in" for the templates (`userExists` / `userDoesNotExist`, `cache/index.js`) is carrying either credential, the same rule as the key, so a bearer-only request is never served the shared signed-out answer. Until then the cache read the session only: a bearer-only reader got the signed-out answer (or no cache), and a bearer of one reader sent with another's session was filed under that session. `servable_route_cache_reader_credentials_total{storage, credential}` (session, bearer, session_and_bearer) counts per-reader lookups. A route whose answer depends on any other header (a service token naming a customer elsewhere) must not declare a per-reader cache. Tests: `tests/unit/routeCacheReader.test.js`, `tests/integration/routeCacheBearer.test.js` (Route.define on the real Express app, memory store, no other service), the bearer case of `tests/integration/routeCacheRedis.test.js`.
- **Bypass** (`cache/lib/bypass.js`): `x-servable-reset-cache` is honoured only when it carries the engine option `routeCacheBypassSecret` (env `SERVABLE_CACHE_BYPASS_SECRET`, at least 16 characters, compared in constant time); in-process code sets `request.shouldBypassTheRouteCache = true` instead. Any other header value is ignored, silently. A bypass skips the read and the write.
- **Parse's own cache keys**: `setConfigurations/adapters/sessionKeyHashing.js` subclasses Parse's `RedisCacheAdapter` so `<appId>:user:<token>` keys hold the digest.
- **`_Session._session_token_1`**: declared by the engine itself (`src/indexes/engineOwnedIndexes.js`), unique and sparse, made after boot with the schema's `ensuredIndexes` (same switch); not in any app's artifact.
- **`Servable.App.SessionInvalidations`** (`src/sessionInvalidations/`): reports `{ sessionToken | sessionId | userId | isEverything }` from Parse's `cacheController.user.del` and from `DatabaseController.update/destroy` of `_User`/`_Session`, installed on the first `subscribe` (after Parse has started). No Parse trigger is used (Parse keeps one per class and operation, Servable's protocols own them, `_Session` accepts none). @servable/server's session-user cache listens to it.
- Tests: `tests/unit/{routeCache,sessionKeyHashing,engineOwnedIndexes}.test.js`; real MongoDB/Redis (scratch): `tests/integration/{sessionLookup,routeCacheRedis}.test.js` (`SERVABLE_TEST_REDIS_URI`, default `redis://127.0.0.1:6380`).

## Schema migration skip and lazy fetch snapshot (2026-11-23, audit F4/F6, owner's Q1093 a, Q1096 a)

- **Schema migration at boot** (`src/schemaMigration/`, wired in `src/launch/index.js` and `src/doLaunch/index.js`): Parse's `DefinedSchemas` is skipped when the last completed run changed nothing in `_SCHEMA` and both the definitions' hash (definitions as Parse gets them + the migration options of `doLaunch`'s `PARSE_SCHEMA_MIGRATION_OPTIONS` + Parse Server's version) and `_SCHEMA`'s hash are unchanged. Recorded in `servable_parse_schema_states` (key `parse-definitions`) only after a run that reached `enforceCLPForNonProvidedClass` (Parse logs failures and carries on outside production). Hooks on `DefinedSchemas.prototype.{execute, enforceCLPForNonProvidedClass}`, keyed by the schema options object through a WeakMap (an extra key in Parse's options is logged as invalid). `isSchemaMigrationForced` / `SERVABLE_FORCE_SCHEMA_MIGRATION` runs it anyway. Parse's own start still rewrites each class's `_metadata.indexes` identically (no change). Upstream draft: `docs/upstream-parse-server-defined-schemas.md`.
- **Lazy fetch snapshot** (`src/patches/lazyFetchSnapshot.js`, `isLazyFetchSnapshotEnabled` / `PARSE_LAZY_FETCH_SNAPSHOT`, off): the SDK's `objectCache` string of a query result's object field is computed from the private raw JSON the first time the cache is read, only for raw values `decode` turns into fresh plain values, in unique-instance mode. Wraps `QueryController.find`, `ParseObject.fromJSON`, `ParseObject.prototype._finishFetch` and the state controller's commit (re-wrapped through `CoreManager.setObjectStateController`); a state with pending snapshots gets an `objectCache` accessor that computes them before anyone reads the cache (so `get`/`toJSON` stay lazy, a dirty check or save computes them). Its header lists why the string is the SDK's own. Cost: about 26% less to build a query result, about twice the snapshot cost later on objects that are dirty-checked (decode + encode).
- **Indexes Parse did not declare are out of its migration's reach** (2026-11-24, owner's Q1470 a): DefinedSchemas deletes every index of a class its definitions do not declare, and so dropped the engine's own indexes (`ensuredIndexes`, `_Session._session_token_1`, `Servable.App.Indexes.ensure`) and hand-made ones, every other boot only (it compares with the schema cache Parse loads before `updateSchemaWithIndexes` copies the real indexes into `_SCHEMA`), so `_SCHEMA` flipped, no run ever changed nothing and the skip never happened in backend/main. A third hook, on `DefinedSchemas.prototype.isProtectedIndex`, refuses the deletion of any index the definitions do not declare unless they declared it at the last completed run (`declaredIndexNamesByClass`, recorded with it; no record: nothing undeclared is deleted). Parse still drops an index removed from the definitions and remakes a declared one whose keys changed. Tests: `tests/unit/schemaMigrationEnsuredIndexes.test.js` (Parse's real `updateSchema` over a model of `_SCHEMA` and the real indexes: the flip before, the skip on the second boot after) and the undeclared-index case in `tests/integration/schemaMigration.test.js`.
- Tests: `tests/unit/{schemaMigration,lazyFetchSnapshot}.test.js`; real MongoDB (scratch): `tests/integration/{schemaMigration,emptyTriggers}.test.js` (boots in child processes, `tests/integration/fixtures/bootOnce.mjs`; backend/main's committed `servable.schema.json` read when present). `emptyTriggers` pins what an empty Parse trigger changes (the server's trigger plan registers none where nothing runs).

## Typed route parameters (2026-11-23, owner's Q1230 a, Q1375 a)

Design note: `docs/typed-route-parameters.md`. In short:
- A route that declares `schema.queryString` (`id: 'string'`, `ids: 'string[]'`, `{ type: 'integer', default: 10, minimum: 1 }`, `'*': 'guessed'`…) gets each parameter read as that type, once, before its handler (`src/register/route/parameters/`: `declaration.js` compiles at define time and logs what it cannot read, never failing the boot; `coercion.js` reads; `index.js` builds the per-route reader called first by `process/http.js` and `verbs/function/processFunction.js`). A value that cannot be read, or a required one missing, is a 400 naming every parameter at fault. Opt-in per route: a route without `schema.queryString` reads exactly as before.
- Options: `isQueryValueGuessingEnabled` (`SERVABLE_QUERY_VALUE_GUESSING`, on: undeclared values guessed as before, also what Express's `request.query` holds, `createapp/index.js`; off: text as sent), `areDeclaredRouteParametersTyped` (`SERVABLE_TYPED_ROUTE_PARAMETERS`, on; the kill switch), `areUndeclaredParameterRoutesRefused` (`SERVABLE_REFUSE_UNDECLARED_PARAMETER_ROUTES`, off; with guessing off, an undeclared route that seems to read its parameters throws at define).
- Boot report: `parameters/bootReport.js`, one summary line once definitions pause; `Servable.App.Route.undeclaredParameterRoutes()`.
- Tests: `tests/unit/routeParameters.test.js` (every type, defaults, refusals, the guess proven equal to the former parser by a property test); `tests/integration/typedRouteParameters.test.js` (the real Express app, `Route.define`, processHttp and the function verb over HTTP, guessing on and off, the refusal option; no other service).
- Decided (owner's Q1373 a, 2026-11-23): the text `undefined`/`null` sent for a declared boolean or number is a 400 like any unreadable value, pinned in `routeParameters.test.js`.
- **Declared bodies** (2026-11-24, owner's Q1720 a, reversing Q1372 a; design note's "Declared bodies"): a route that declares `schema.body` (same vocabulary; `guessed` read as `any`, an array without `items` holds any value) gets its JSON body parsed once and checked, never converted, after the query string and before the user is resolved (`parameters/body.js`, `readBodyOf` on the same reader). `null`/missing = no value. Undeclared fields kept as sent unless `'*'`. The handler's `request.body` is the checked object, defaults applied; `native.request.body` stays the raw buffer. Refusal: 400 `Invalid body: …`, the value never quoted (kind and size only). Counted on `servable_route_parameter_refusals_total{route, source}` (`query`|`body`). Option `areDeclaredRouteBodiesChecked` (`SERVABLE_CHECKED_ROUTE_BODIES`, on; acts only on declared routes; off = raw body as before). Ignored and logged at define on get/head/trace and function routes with `files` (`doesRouteParseAJsonBody`, route/index.js). Tests: `tests/unit/routeBody.test.js`, `tests/integration/declaredRouteBodies.test.js`.

## CONNECT routes are refused (2026-11-23, owner's Q1376 a)

`src/register/route/index.js` no longer registers a `method: 'connect'` route as a HEAD route (which, defined before a GET route on the same path, answered that path's HEAD requests, a probe's included). It is refused at define with one `console.error` and never fails the boot: Node's HTTP server hands CONNECT to its own `'connect'` event, never to Express, so no CONNECT route can be served. No option: it was a bug, and no app defines one. Test: `tests/unit/routeMethods.test.js` (the real Express app on loopback, no other service).

## Error answers of routes (2026-11-24, owner's Q1470)

`src/register/route/process/errorStatus.js`: a route that throws is answered with its code as the status only when that code is 200 to 599; a Parse code from 100 to 199 (an informational status: the client got no final answer and the connection closed), a negative one or one above 599 (Express threw, no answer at all) is answered with a 400, a code that is not an integer with a 500. The body is `{ error, code }` (the code was not sent before). Parse's codes in the 200s keep their status: web/main's client reads 209 as signed out. Used by `process/http.js` and `verbs/function/processFunction.js`. Test: `tests/unit/routeErrorStatus.test.js` (both route kinds over a real Express app on loopback).

**A thrown refusal reaches the client** (2026-11-27, owner's Q440 a): `src/register/route/process/errorAnswer.js` builds the
body of both route kinds. An error carrying `refusalCode` (a short name: a letter, then letters, digits, `_`, `-` or `.`,
at most 64 characters) is answered `{ error, code, refusalCode }`, plus `refusalDetails` when the error carries a plain
object under that name, kept only for its text (at most 1,000 characters), finite numbers, true/false, null and lists of
at most 50 of those, at most 30 keys; details without a code are not sent. Nothing else of the error is ever sent (no
stack, no other field). An error without a refusal code is answered exactly as before. The client reads it from the
body (web/main's `@servable/nextjs` keeps the body as `error.details`). Test: `tests/unit/routeErrorRefusal.test.js`.

## The signed reader address (2026-11-27, owner's Q2309 a)

Design: `.docs/technical/ssr-reader-address-design-2026-11-27.md` (workspace root). A server that renders pages for readers
(web/main) calls this one for them, so `req.ip` is that server's for every reader. It sends
`x-servable-reader-address: v1;<signed at, Unix seconds>;<address>;<base64url HMAC-SHA256(secret, "v1\n<signed at>\n<address>")>`.
- `src/readerAddress/index.js`: the check (`checkedReaderAddressOf`: absent, no_secret, malformed, refused, expired,
  verified; accepted 60 s after signing and 10 s before), the middleware `createapp/index.js` installs right after
  `trust proxy` (before CORS, the limiters and every route), `readerAddressOfRequest` (the verified address, else
  `req.ip`). Never a refusal, never a log line per request; `servable_reader_address_checks_total{outcome}` counts every
  request that carried the header.
- The secret: engine option `readerAddressSecret`, environment `SERVABLE_READER_ADDRESS_SECRET` winning, at least 32
  characters (`options/index.js` `readerAddressSecretFrom`). None: no header is believed, everything as before.
- The `fixedByIp` limiter keys on `ipKeyGenerator(readerAddressOfRequest(request))` (an IPv6 address by its /56, the
  library's own default); a handler reads `request.readerAddress` (`adapters/request.js`).
- The format is pinned by a shared test vector, asserted here and in web/main's signer
  (`web/main/@servable/nextjs/routes/lib/readerAddress.test.js`). Tests: `tests/unit/readerAddress.test.js`.

## Limited sessions (2026-12-31, owner's Q940 a; not published yet)

A `_Session` row may carry a `scope` (`{ kind, publicationId }`, `@servable/server` `src/lib/auth/sessionScope.js`): opened for one purpose, on a creator's
own domain. **Closed by default** (`src/register/route/limitedSessions/index.js`): both kinds of route (`process/http.js`, `verbs/function/processFunction.js`)
hand such a session no user, and `requireUser` answers 209 with `refusalCode: 'limitedSession'`.

- A route opens itself with `isOpenToLimitedSessions: true` and exactly one of `scopeOfRequest({ request, params, sessionScope })`, what the request is about,
  read from what the handler itself acts on, or `isAboutTheSessionItself: true`. A mismatch, nothing answered or an error: no user.
- The handler gets `sessionScope`, and its `userResolver` goes through the same door.
- **Parse's own doors** (REST, GraphQL, live queries) refuse these sessions: `src/patches/refuseLimitedSessions.js` replaces `getAuthForSessionToken`.
- `Servable.App.LimitedSessions.areEnforced()` is true only with this engine and this server together; an app opens no limited session without it.
- **Going back to an older engine makes every limited row a full session**: delete the `_Session` rows with a `scope` first.
- Tests: `tests/unit/limitedSessions.test.js`, among them every route backend/main declares, through both entry points.
