# Phase status

Each phase's "done when" (BUILD_PACK §9) and the evidence. **Live** = against real services; **fixture** = recorded or synthetic inputs because a credential or account is still missing.

## Phase 0: done (live), 2026-12-07

Login on https://nexaiq-growth.vercel.app, seed visible, dummy jobs #2 and #3 run by the Railway worker, Railway health green. Details in the phase 0 commit messages.

## Phase 1: openFDA connector and ingest: done (live, local DB), 2026-12-07

- `lib/connectors/openfda.ts` (paging, skip-cap split, 404 = no matches, retries, fixture mode), `lib/discovery/ingest.ts`, job `fda-ingest`.
- MediTEC's 18 product codes taken from its own FDA listing (owner/operator 9096299) into `config/meditec.tenant.json`.
- Live run: registrationlisting 2 627, UDI 23 436, 510(k) 348, classification 18, owner pass 133 957 listings for 1 181 owners. About 4 minutes.
- Field names confirmed: `docs/fda-fields.md`.

## Phase 2: resolution, signals, exclusions, scoring: done (live data, local DB), 2026-12-07

- `lib/discovery/resolve.ts` (owner number → FEI → trigram ≥ 0.85 auto-merge; 0.6–0.85 to review), `lib/discovery/score.ts`, jobs `resolve-firms`, `score-firms`. Screens `/app/firms`, `/app/firms/[id]`, `/app/firms/merges`.
- Live data: 1 181 owners → 1 165 firms (16 auto-merges, all true duplicates), 115 pairs in merge review, 1 299 brands.
- Scoring run 1: 378 candidates after exclusions (777 outside the US, 6 inactive, 3 customers, MediTEC itself). Tier A 50 (60.4–85.0), B 100, C 228.
- Tests: `tests/discovery.test.ts` (signals math, tiers, reasons, normalisation), `tests/discovery.db.test.ts` (ingest → resolve → score on synthetic records, idempotent re-run).

## Phase 3: web fetch, firm-researcher, quote checks, contacts, verifier, review: built; live check partial, 2026-12-07

- `lib/connectors/web.ts` (robots.txt, named UA with `/bot` contact page, 10 s timeout, HTML → text, private-address and redirect checks), `lib/ai/prompts/firm-researcher.ts` (`firm-researcher@1`), `lib/research/*` (page choice, quote and people checks, role buckets, email pattern, contacts), `lib/connectors/verifier.ts` (Reoon or ZeroBounce), `lib/connectors/hunter.ts` (optional), jobs `research-firms` and `research-firm`, `/app/review` (Good / Wrong fit / Bad data, 10 weekly claim spot-checks), operator domain setter on `/app/firms/[id]`.
- **Live:** fetcher read 15 of 19 Tier A sites that have a domain (Medline blocked by its robots.txt, as it should be; 3 network failures or junk domains).
- **Fixture only:** the model call and the verifier. No `ANTHROPIC_API_KEY` or verifier key is set. `tests/research.db.test.ts` runs the whole flow on a fixture site that includes a prompt-injection attempt: 3 claims kept, the injected "ISO 13485" claim dropped, an invented person rejected, 1 verified and 1 risky contact.
- **Gap:** only 19 of 50 Tier A firms have a website domain in FDA data (UDI support emails). The operator can set the rest on the firm page, which queues research. The "≥ 1 verified contact for 70 % of Tier A" target cannot be measured until the API and verifier keys exist.
