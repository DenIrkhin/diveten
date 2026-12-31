# DiveTen

Results for springboard and platform diving, Quebec first. DiveTen reads the results booklets and
result lists that meets publish, stores them as structured data, and shows them on a phone at `diveten.com`.
`diveten.i-den.click` still answers for app versions 1.0.0 to 1.0.2.

Built by [Denis Irkhin](https://ai-prod.i-den.click/diveten).

It runs as one Cloudflare Worker (`worker/`) with a D1 database and an R2 bucket. Ingestion runs nightly
on Formik via a pinned chat command schedule invoking `scripts/nightly.ts`: it first re-reads stored
booklets that an older parser read, then finds new booklets, reads them with `pdftotext`, and posts the
results to the Worker. Both passes share a budget of 1,000,000 D1 rows a UTC day.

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

CI runs the same checks on every pull request, Renovate's included, in a fresh runner pod on
formik (`formik-diveten`). Deploys run only from GitHub
Actions, from `main`: after a merge, or by a manual run on `main` (other refs are refused).

## Run the app locally

`bun run dev:local` serves the real Worker on Cloudflare's local stack: `wrangler dev` runs it in
workerd with a local D1 and R2 under `.wrangler/state`, after `wrangler d1 migrations apply --local`.
Use it to check new booklets in the app, public pages and `/admin`, before anything reaches
Cloudflare. It needs `pdftotext` for a load and never passes `--remote`.

```bash
bun run dev:local                    # serve the local data as it is
bun run dev:local --fresh            # delete .wrangler/state first: empty local D1 and R2
bun run dev:local --load             # also load every booklet on the source pages and in the listed
                                     # booklets with the real ingest; PDFs cached by SHA-256 in
                                     # temp/dev-local/pdfs/
bun run dev:local --pdf-dir <dir>    # load the PDFs in <dir> instead; no network
```

Open the app as the owner at http://127.0.0.1:8788 and the admin pages at
http://127.0.0.1:8788/admin. Cloudflare Access only runs at Cloudflare's edge, so the script starts a
loopback stand-in for it on port 8786 that signs one token for `owner@example.com`, and port 8788
adds that token to every request. Port 8785 serves the same app as a signed-in reader who is not the
owner (`viewer@example.com`): app pages work and `/admin` answers 403, which is how a reader sees
the published meets. The Worker itself listens on 8787 and the booklet page for a load
on 8789, all on 127.0.0.1. A load publishes nothing: new meets wait in `/admin`. In production the
nightly then publishes by default every complete meet that starts on or after 2026-08-15 and passes
the admin's checks (`POST /api/ingest/publish`), and its report says why each other meet is left
alone (`<k> left alone (<reasons>)`); earlier meets wait for the owner, except those of a province
other than Quebec that `PROVINCES_PUBLIC` opens that start on or after 2010-09-01, which publish the
same way. An Ontario meet publishes by itself only when it was read from a listed Ontario booklet
(`ONTARIO_BOOKLETS`). A meet that starts before 2010-09-01 never publishes by itself. A meet read from the
federation's results database always waits for the owner. Set
`DEV_LOCAL_INGEST_TOKEN` to choose the Worker's ingest token and call that step on the local
Worker. A load prints a table
per booklet and writes it, with the problem lines, to `temp/dev-local/load-report.md`. Booklets from
the source pages then get their original link back in the local D1, so the app and `/admin` show and
link the real site, as in production. The script prints `dev-local ready` when the app answers and
serves until Ctrl-C.

Query the local D1 while it runs, or after:

```bash
bunx wrangler d1 execute diveten --local --command "SELECT m.name, m.published, count(e.id) AS events FROM meet m LEFT JOIN event e ON e.meet_id = m.id GROUP BY m.id ORDER BY m.start_date"
bunx wrangler d1 execute diveten --local --command "SELECT url, parser_version FROM source_file ORDER BY url"
```

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): sources, data model, and the reasons behind each
  choice.
- [docs/PLAN.md](docs/PLAN.md): milestones and what is done.
- [docs/SETUP.md](docs/SETUP.md): one-time Cloudflare, GitHub, and Healthchecks.io steps.
- [AGENTS.md](AGENTS.md): rules for coding agents.

## License

MIT; see [LICENSE](LICENSE). The code is open source. The meet results that DiveTen stores live in
Cloudflare (its D1 database and R2 storage), behind sign-in, and are not part of this repository.
