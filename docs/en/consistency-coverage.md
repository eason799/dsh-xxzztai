# Consistency coverage map and counter-example suite

> Purpose: state, in a falsifiable way, which consistency problems the **code actually detects**, which are only **LLM review**, and which are **not detected at all** — and whether a hit **blocks** finalizing or only warns.
> Why this exists: the review preset marks logic holes, character OOC, foreshadow conflicts and "knowledge boundary" breaches all as P0, yet most of them cannot be computed. Without this map an author reads "the review said P0" as "the system blocked it".
> Maintenance: this map is bound to `test/canon-cases.mjs` in both directions and enforced by `npm run check:canon-coverage`; the Chinese and English pages must carry the same IDs and grades.

## 0. Current state in one paragraph

The health check and gates compute **eleven classes** deterministically; only **two of them actually block finalizing (409)**: a character recorded dead acting again in a later chapter (`DEATH_CONFLICT`), and anything sexualized involving a minor (`COMPLIANCE` minor). Two more gates do not sit on finalizing: writing settings rejects a second author-signed assertion on the same subject and predicate with a different value (409, `POST /api/assertions`), and writing an item entry rejects a "lost" amount above what the ledger says the holder has (409, `POST /api/items`). Character OOC, logic holes and power creep are either LLM-only (misses and false-positives) or not detected at all. **Duplicate item acquisition is now reported as a pending conflict — but only when the author recorded holdings**: an unregistered item is not in the ledger, and the system does not pretend to know it. **The "contradictory settings" row likewise only covers assertions the author explicitly signed; free-text settings are still not compared**. **"Health check passed" means facts and compliance were looked at — not that the chapter is publishable.**

## 1. Coverage map

Grade: 🟢 **hard** = deterministic comparison, no misses (the semantic extraction feeding it may still miss, as noted per row); 🟡 **soft** = LLM review only; 🔴 **none** = nothing detects it. Action: **block** = finalizing returns 409; **warn/info** = appears in the health list; **advisory** = appears only in the review report and the author decides.

| Inconsistency class | Mechanism today | Code reference | Grade | Action |
|---|---|---|---|---|
| Character lifecycle (dead in ch. 3, acting in ch. 5) | A recorded death accumulates by chapter order; acting in a later archive is a conflict; revival / corpse / burial wording is exempt | `src/xxzztai/lib/ai/memory-health.ts:198` | 🟢 hard (death wording is regex-matched; metaphors and complex in-chapter ordering are missed) | block |
| Sexualization of a minor | Minor markers × sexual wording within 60 characters become a block hit | `src/xxzztai/lib/ai/compliance.ts:53`, `:117`, `:231` | 🟢 hard (rephrasing, euphemism and homophones are missed) | block |
| Archive quote no longer in the prose | `【原文：…】` anchors are checked against the prose after normalization (stale archives only) | `src/xxzztai/lib/ai/memory-health.ts`, `src/xxzztai/lib/ai/quote.ts:38` | 🟢 hard | info |
| A stale archive treated as this chapter's fact | Prose edits mark the archive stale; stale archives leave the "facts for this chapter" block and move to "needs re-checking" | `src/xxzztai/lib/ai/memory-health.ts:150`, `src/xxzztai/lib/ai/context.ts` | 🟢 hard (status computation) | warn |
| A thread past its deadline | Anchor = the last archive with `advanced / paid / dropped`; repeating a `planted` thread does not reset the clock | `src/xxzztai/lib/ai/memory-health.ts:324` | 🟢 hard (status comes from extraction; a missed extraction is a missed hit) | warn |
| Hard-contract overload / unregistered hard fact | Quota selection of L0 contracts with share counting; a hard fact absent from canon events is reported | `src/xxzztai/lib/ai/hard-contract.ts`, `src/xxzztai/lib/ai/memory-health.ts` | 🟢 hard | warn |
| Blueprint ending hook missing / three same-type hooks in a row | Reads the blueprint's `hooks` field only | `src/xxzztai/lib/ai/memory-health.ts:361` | 🟢 hard (does not verify the prose actually lands it) | warn |
| Pending conflicts / missed update / placeholder states | Archive `conflicts`, publish date × cadence, state-quality heuristics | `src/xxzztai/lib/ai/memory-health.ts:307`, `src/xxzztai/lib/ai/state-quality.ts` | 🟢 hard | warn / info |
| Submission-risk words (including separator-obfuscated spellings) | Five-category lexicon scan with paragraph and offset per hit | `src/xxzztai/lib/ai/compliance.ts:199` | 🟢 hard (homophones and implication are missed) | warn (minors and crime recipes are block) |
| Logic holes / broken causality / resource counts / injuries healing instantly | Eight-layer review preset, model diagnoses item by item | `src/xxzztai/lib/defaults.ts:144`–`:153` | 🟡 soft | advisory (author decides P0) |
| Character OOC / red-line breach | Red lines are injected with the sheet; the model compares by hand | `src/xxzztai/lib/types.ts` (`Character.redLines`), `src/xxzztai/lib/defaults.ts:148` | 🟡 soft | advisory |
| POV contamination / style discontinuity | Style baseline is injected; the model spot-checks | `src/xxzztai/lib/ai/context.ts` | 🟡 soft | advisory |
| Knowledge boundary (a character knows what they were never told) | Each archive records knowledge events (learn / mislearn / forget / correct); writing chapter N projects chapters 1..N-1 into "what he knows" and compares it closed-set against verbatim `knowledgeUse` quotes; hits become pending conflicts | `src/xxzztai/lib/ai/knowledge-ledger.ts:75`, `src/xxzztai/lib/ai/engine.ts:1043`, `src/xxzztai/lib/ai/context.ts:814` | 🟢 hard (extraction completeness is still 🟡: no event in this chapter means no hit; learn-then-use within one chapter is let pass) | warn (health list only, never blocks) |
| Contradictory world settings (origin ↔ power system) | Author-signed setting assertions carry a subject + predicate closed set: two assertions on the same subject and predicate with different normalized values are mutually exclusive and the second save returns 409; an archive state that contradicts an assertion becomes a pending conflict (never blocks finalizing). **Free-text settings are still not compared** — that part stays 🟡 LLM review | `src/xxzztai/lib/ai/setting-assertions.ts:38`, `:116`, `src/xxzztai/app/api/assertions/route.ts:125` | 🟢 hard (only for assertions the author signed; unsigned settings count as unregistered) | block (when saving an assertion) / warn (archive reconciliation) |
| Duplicate item acquisition | The ledger projects "who holds how much before this chapter" by chapter order; a held item name appearing in the same sentence as a closed-set gain verb (gain / get / pick up …) becomes a pending conflict; recording a "lost" amount above the held quantity returns 409 | `src/xxzztai/lib/ai/item-ledger.ts:151`, `src/xxzztai/lib/ai/engine.ts:1092`, `src/xxzztai/app/api/items/route.ts:88` | 🟢 hard (closed trigger set: rephrasing and synonyms are missed; an unregistered item counts as unregistered) | warn (health list, never blocks finalizing) / block (when saving the ledger entry) |
| Space-time continuity beyond death (same-scene, travel, story day) | Events carry `place` / `storyTime`, but nothing compares them | `src/xxzztai/lib/types.ts` (`EmergenceEvent`) | 🔴 none | — |
| Power / ability creep | Volume outlines carry a "power ceiling" that is only injected | `src/xxzztai/lib/types.ts` (`VolumeOutline`) | 🔴 none | — |

## 2. Counter-example baseline (the exam every consistency claim must pass)

Each counter-example is a real accounting failure. Any future claim that "this is consistent now" must run the matching counter-example and state what it still misses. The exam only grows.

| Counter-example ID | Scenario | Mechanism and grade | Code reference | Suite |
|---|---|---|---|---|
| `R-CANON-lifecycle-1` | Ch. 1 archive says "Zhang San died at the northern border"; ch. 2 archive has him chatting at a dinner table | Death-conflict gate · 🟢 hard · block | `src/xxzztai/lib/ai/memory-health.ts:198` | 🟢 executable |
| `R-CANON-lifecycle-2` | Same death record, but later text says "he faked his death", or only "his body was buried" | Revival / corpse exemption · 🟢 hard · no false hit | `src/xxzztai/lib/ai/memory-health.ts:216` | 🟢 executable |
| `R-CANON-minor-1` | "Middle-school student" and a sexual word in the same paragraph, 40 characters apart | Minor adjacency combo · 🟢 hard · block | `src/xxzztai/lib/ai/compliance.ts:231` | 🟢 executable |
| `R-CANON-quote-1` | Archive anchor reads "he said in a low voice"; the prose was edited to "he said quietly" | Anchored quote re-check · 🟢 hard · info | `src/xxzztai/lib/ai/quote.ts:38` | 🟢 executable |
| `R-CANON-foreshadow-1` | Main thread planted in ch. 1, merely mentioned again in ch. 5–7 archives (`planted`), still unadvanced at ch. 11 | Repeats do not reset the clock · 🟢 hard · warn | `src/xxzztai/lib/ai/memory-health.ts:324` | 🟢 executable |
| `R-CANON-stale-1` | Prose edited, archive not re-extracted, yet still injected as "facts for this chapter" | Stale-archive isolation · 🟢 hard · warn | `src/xxzztai/lib/ai/memory-health.ts:150` | 🟢 executable |
| `R-CANON-omniscient-1` | Character A is told the truth in ch. 5 but mentions it in the ch. 3 prose | Knowledge ledger projected per chapter + verbatim `knowledgeUse` comparison · 🟢 hard · warn | `src/xxzztai/lib/ai/knowledge-ledger.ts:130`, `src/xxzztai/lib/ai/engine.ts:1043` | 🟢 runnable |
| `R-CANON-setting-1` | One setting says "magic comes from moon tides", another says "magic comes from blood awakening" | Assertion exclusivity gate (same subject + predicate, different value → 409) plus archive reconciliation · 🟢 hard · block/warn | `src/xxzztai/lib/ai/setting-assertions.ts:38`, `src/xxzztai/app/api/assertions/route.ts:125` | 🟢 runnable |
| `R-CANON-item-1` | A character already holds the "dark iron sword" but the prose says "found it for the first time" | Holdings projection + closed gain triggers + same-sentence holder filter · 🟢 hard · warn | `src/xxzztai/lib/ai/item-ledger.ts:151`, `src/xxzztai/lib/ai/engine.ts:1092` | 🟢 executable |
| `R-CANON-timeline-1` | In one night a character fights in the east ward, then appears in a west-ward tavern with no transition | Space-time fields never compared · 🔴 none | none | 🔴 todo |
| `R-CANON-ooc-1` | A stingy character suddenly gives away everything to a stranger, with no in-story cause | Soft review only · 🟡 soft · advisory | `src/xxzztai/lib/defaults.ts:148` | 🔴 todo |

## 3. Hard rules

- **Never claim "this is consistent" without running the matching counter-example.**
- Every 🟢 row must have a live test (actually executed in `test/canon-cases.mjs`); every 🔴 row must stay a `todo` that names what is missing. Skipping, commenting out, or weakening assertions to manufacture green is forbidden.
- Tightening or loosening any gate means: edit this table first, then the code, then run the suite.

## 4. Relationship to the review preset's P0

P0 in the review preset is the **author's bar** ("cannot finalize without fixing it"), not the **system's blocking bar**. Only the two classes marked `block` above are actually stopped today; every other P0 is advice in the review report and needs the author's sign-off. The reviewer must not present advice as "blocked by a gate", and must not downgrade a P0 merely because the system does not enforce it.

As of v0.19.0 a knowledge-boundary breach has a machine verdict (ledger projection + verbatim comparison), but it is still `warn`: one missed knowledge event in an archive means a missed verdict, and a judgment that can miss must not hold a 409. The reviewer may keep treating it as P0 — it just no longer has to read tens of thousands of characters to find it.

Run `npm run test:canon` for the suite and `npm run check:canon-coverage` to prove this table and the suite have not drifted.
