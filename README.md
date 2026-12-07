# NexaIQ Growth Platform: build pack (tenant 1: MediTEC Devices)

This pack is everything needed to build the MediTEC pilot system end to end in one repo with Claude Code: web app on Vercel, worker on Railway, data on Supabase.

It is written as the shared NexaIQ platform with MediTEC as the first tenant. Nothing MediTEC-specific goes in code; it lives in `config/meditec.tenant.json` and the `tenants` table. RFQwise (distributor quoting) will later run on the same platform.

## What gets built

| # | Module | What it does |
|---|---|---|
| 1 | Buyer discovery | Pulls FDA data, merges firms, scores them with written reasons, researches the top tier, finds and verifies contacts |
| 2 | Outreach | Drafts one specific email per contact, runs a code-only pre-send guard, puts drafts in MediTEC's Gmail, schedules follow-ups, triages replies |
| 3 | Spec intake | Public two-door RFQ page (our range / your design) with file uploads |
| 4 | Fit check | Checks each request against MediTEC's capability list, drafts the reply and the engineer brief |
| 5 | Tracker + dashboard | Pipeline view, weekly metrics vs baseline, Google Sheet mirror, weekly digest email |
| 6 | Product radar | Monthly patents + new FDA clearances in MediTEC's categories, matched to likely buyers (flagged as needing patent-attorney review) |
| 7 | Learning loop | Approver edits and outcomes become reviewed lessons and scoring-weight suggestions |

## Repo recommendation

**New repo: `nexaiq-growth`.** Not `nexaiq-workbench`: that repo has its one-UI rule and holds the RFQwise experiments. A clean repo with the tenant model from day one is what both MediTEC and RFQwise will run on. Keep the RFQwise marketing site in its own repo, as it is now.

## How to use this pack with Claude Code

1. Create the repo, copy this whole folder into it (keep the paths).
2. Open Claude Code in the repo. It reads `CLAUDE.md` first.
3. Say: "Read docs/BUILD_PACK.md and build phase 0, then stop and show me." Then phase by phase (section 9 of the build pack). Each phase ends with a "done when" check.
4. Fill `.env.local` from `.env.example`. Run the migration in `supabase/migrations/`.

## Files

```
CLAUDE.md                          rules Claude Code follows in this repo
docs/BUILD_PACK.md                 the full spec: architecture, modules, agents, models, connectors, UI, worker schedule, build order, tests
supabase/migrations/0001_init.sql  complete Postgres schema with row-level security
prompts/*.md                       one file per AI agent: model, input, output schema, prompt
config/meditec.tenant.json         MediTEC's settings: capabilities, claims, exclusions, sending rules (fill in at discovery)
.env.example                       every key the system needs
railway.json                       Railway config for the worker service
```

## Honest expectations

A working end-to-end system in a day is realistic as a first pass: every module wired, every agent running on real data. Making it good (scoring weights, research accuracy, email quality, fit-check judgement) happens over the pilot weeks with real feedback. Several facts in this pack are marked **VERIFY**: API field names, plan limits and prices that must be confirmed against live docs on build day.
