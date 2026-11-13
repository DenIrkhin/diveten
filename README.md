# DiveTen

Results for springboard and platform diving, Quebec first. DiveTen reads the results booklets that
meets publish, stores them as structured data, and shows them on a phone at
`diveten.i-den.click`.

It runs as one Cloudflare Worker (`worker/`) with a D1 database and an R2 bucket. Ingestion runs nightly
on Formik via a pinned chat command schedule invoking `scripts/nightly.ts`: it finds new booklets, reads
them with `pdftotext`, and posts the results to the Worker. On nights with nothing new it re-reads up to
7 stored booklets that an older parser read.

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

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): sources, data model, and the reasons behind each
  choice.
- [docs/PLAN.md](docs/PLAN.md): milestones and what is done.
- [docs/SETUP.md](docs/SETUP.md): one-time Cloudflare, GitHub, and Healthchecks.io steps.
- [AGENTS.md](AGENTS.md): rules for coding agents.
