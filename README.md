# DiveTen

Results for springboard and platform diving, Quebec first. DiveTen reads the results booklets that
meets publish, stores them as structured data, and shows them on a phone at
`diveten.i-den.click`.

It runs as one Cloudflare Worker (`worker/`) with a D1 database and an R2 bucket. Ingestion runs nightly
on Formik via a pinned chat command schedule invoking `scripts/nightly.ts`: it first re-reads stored
booklets that an older parser read, then finds new booklets, reads them with `pdftotext`, and posts the
results to the Worker. Both passes share a budget of 90,000 D1 rows a UTC day.

## Checks

Needs Bun 1.4 and, for ingest, `pdftotext` from poppler.

```bash
bun install
bun run build
bun run lint
bun run typecheck
bun run test
bunx biome ci .
```

CI runs the same checks on every pull request. Deploys run only from GitHub Actions after a merge
to `main`.

## Check a parse locally in Postgres

`bun run debug:pg` reads every booklet on the source pages and loads the parse into a private local
Postgres, so a parser change can be checked before anything reaches Cloudflare. It needs Homebrew
`postgresql@18` and `pdftotext`, and never writes to Cloudflare.

```bash
bun run debug:pg                    # PDFs from the source pages, cached by SHA-256 in temp/debug-pg/pdfs/
bun run debug:pg --pdf-dir <dir>    # the PDFs in <dir> instead; no network
psql -h 127.0.0.1 -p 5499 diveten_debug -c 'select * from diveten.booklet_summary'
bun run debug:pg --stop             # stop the cluster
```

The script creates and starts its own cluster on first use (data in `temp/debug-pg/data`, port 5499,
127.0.0.1 only, trust auth). Each run drops and recreates schema `diveten`: tables `booklet`, `event`,
`entry`, `dive` and `problem`, and views `booklet_summary` (worst booklet first), `failed_checks` (dives
whose printed points or totals do not add up) and `problems_by_reason`. `--pg-url` points it at another
loopback Postgres instead; port 5432 is refused.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): sources, data model, and the reasons behind each
  choice.
- [docs/PLAN.md](docs/PLAN.md): milestones and what is done.
- [docs/SETUP.md](docs/SETUP.md): one-time Cloudflare, GitHub, and Healthchecks.io steps.
- [AGENTS.md](AGENTS.md): rules for coding agents.
