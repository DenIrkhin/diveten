# DiveTen PR review checklist

> **AI reviewers**: this file is the review protocol for code pull requests in DiveTen.
> `.github/workflows/pr-claude-reviewer.yml` reads the marker-bracketed sections below and builds
> the Claude review prompt from them. The markers are HTML comments, invisible when rendered and
> load-bearing for the workflow. Do not remove or rename them:
>
> - `PR-AGENT-ORIENTATION`: the repository map (both modes).
> - `PR-AGENT-INSTRUCTIONS`: the checklist sections (both modes).
> - `PR-AGENT-PROTOCOL`: how to work through a full review (mode `full`).
> - `PR-AGENT-REREVIEW`: the delta re-review protocol (mode `delta`, replaces `PROTOCOL`).
> - `PR-AGENT-CONFIGPATHS`: the runner's config-path note (both modes, optional).
> - `PR-AGENT-RULES`: the review rules and the footer contract (both modes).
> - `PR-AGENT-RUBRIC`: the severity rubric (both modes).

<!-- PR-AGENT-ORIENTATION-START -->

## Repository orientation

DiveTen is a private, single-project repository: springboard and platform diving results served by a Cloudflare Worker (`worker/`) with D1 and R2, a Bun ingest CLI run nightly on Formik with a manual GitHub Actions fallback (`ingest/`), shared parsing and matching code (`src/`), D1 migrations (`db/migrations/`), static assets (`web/public/`), tests with made-up fixtures (`test/`), docs (`docs/`), and `.github/` (workflows, this checklist, the Renovate config). Bun is the package manager, with one `package.json` and one `bun.lock` at the repo root.

The patch you get covers the whole repository. Any file it does not show is readable at HEAD: read it before flagging a change as incomplete.

The repo `AGENTS.md` holds the project rules: the checks run before a commit, deploys from GitHub Actions only, and how pull request descriptions are written.

<!-- PR-AGENT-ORIENTATION-END -->

<!-- PR-AGENT-INSTRUCTIONS-START -->

## Secrets and personal data

- [ ] No secret, token, password, API key or credential-looking literal in code, config, tests, fixtures or logs; workflows read secrets through `secrets.*` only.
- [ ] No real person's personal data (contact details, addresses, account numbers, health or tax data) in code, tests or fixtures; fixtures use made-up names.
- [ ] Real results booklets and source PDFs stay out of git (they live in R2 or `temp/`); code never copies them into a tracked path or a log.

## Deploys and workflows

- [ ] Deploys run from GitHub Actions only: no script or documented step that deploys from a laptop (`wrangler deploy`, `wrangler pages deploy`, `cdk deploy`, `convex deploy`).
- [ ] A workflow never puts untrusted event text (titles, bodies, branch names, comment bodies) straight into a `run:` script; it passes it through `env:`.
- [ ] Every job declares `permissions:` no wider than it needs, and a job that holds secrets never runs code from a fork.
- [ ] CI keeps covering the code: `ci.yml` and `biome.yml` still run on every pull request, and a new check is wired into `ci.yml`.

## Correctness

- [ ] The change does what the pull request says; edge cases (empty input, a missing file, a network failure, time zones) are handled or rejected with a clear error.
- [ ] Errors keep their cause; nothing swallows an exception or exits 0 on failure.
- [ ] No dead code, debug output or commented-out blocks left behind.

## Scripts and checks

- [ ] A `package.json` script that a workflow or `AGENTS.md` names still exists under that name; a renamed or removed script updates every caller.
- [ ] The change does not obviously break the build, lint, typecheck or tests that the `AGENTS.md` table "Checks before a commit" lists (CI runs them; you read the code).

## Dependencies

- [ ] Bun is the package manager (`bun.lock`; no npm, pnpm or Yarn lockfiles).
- [ ] A manifest change comes with its `bun.lock` change, and a new dependency is justified by the change.

## Web output

- [ ] A page change ships no large unoptimised images, render-blocking scripts or layout shifts.
- [ ] User-visible text and links are correct; no placeholder copy ships.

## Docs

- [ ] A change in behaviour, setup or deploy updates `README.md` or the matching `docs/` page.

<!-- PR-AGENT-INSTRUCTIONS-END -->

## Review protocol

<!-- PR-AGENT-PROTOCOL-START -->

### Read every diff

Read the whole patch and every changed file it names. Group related files. When a hunk is unclear, open the full file at HEAD for context. Do not skip a changed file. An empty patch means the pull request changes nothing: say so and end with `VERDICT: red=0 yellow=0 green=0`.

### Check for orphaned references

Search for imports, scripts, workflow names, environment variables and paths that the change removes or renames and that something still names. Do not rely on memory.

<!-- PR-AGENT-PROTOCOL-END -->

### Runner environment

<!-- PR-AGENT-CONFIGPATHS-START -->

Config path recovery: the action restores `.claude/`, `.mcp.json`, `.claude.json`, `.gitmodules`, `.ripgreprc`, `CLAUDE.md`, `CLAUDE.local.md` and `.husky` from the base branch and keeps the pull request's own copies under `.claude-pr/<path>`, which `.git/info/exclude` hides from repo-wide searches. To check the pull request's edits to those paths, confirm `.claude-pr/` exists and pass it as an explicit search path.

<!-- PR-AGENT-CONFIGPATHS-END -->

### Delta re-review (mode: delta)

<!-- PR-AGENT-REREVIEW-START -->

You are RE-reviewing this pull request in delta mode: cycle N ≥ 2 of its review loop. The trigger comment named the previous cycle's head; the workflow validated that sha and computed the delta for you. Had it not been an ancestor of the head, the workflow would have run a full review, so treat the delta as authoritative.

1. Scope: the prompt names a `DELTA PATCH` file (`git diff <base-sha> <head-sha>`), a `.files` companion (its `--name-status` list) and a `.log` companion (the commits in between; fix commits carry the author's rebuttals). Read those files. Your scope is those hunks plus enough surrounding source to judge them. Do not re-read the rest of the pull request.
2. An empty patch means nothing changed since the named base: report that and stop.
3. The previous cycle is the newest earlier PR comment by `github-actions[bot]` with a `VERDICT:` footer line. Open with a `Cycle-<N-1> disposition` table: one row per 🔴 or 🟡 finding it left open, marked **Fixed**, **Still open** or **Rebutted**, with `path:LINE` and at most 10 words of evidence, keeping the severity the earlier cycle gave it. Still-open findings count in your footer.
4. Rebuttals: an owner comment after the previous cycle (the lines below the trigger command count) or a commit message in the `.log` that argues a finding is wrong or out of scope, with `path:LINE` evidence. Judge each with evidence of your own: accepted, it is **Rebutted** and no longer counts; rejected, it stays **Still open** and you say what the evidence missed.
5. Findings Fixed or Rebutted in an earlier cycle stay closed. Do not re-verify or re-list them.
6. New findings, by severity:
   - 🔴 CRITICAL: anywhere in the pull request, any cycle.
   - 🟡 MODERATE: only when the delta causes or exposes it, inside the new hunks or through an interaction a new hunk creates with existing code; name that new-hunk line.
   - 🟢 NIT: only on lines the delta touched.
7. Orphaned-reference search: only for symbols or files this delta removes or renames.
8. Apply the checklist to the delta only. Omit the Checklist Coverage table.
9. A clean delta (`VERDICT: red=0 yellow=0`) on the current head counts the same as a clean full review. 🟢 findings never block and never require another cycle.

<!-- PR-AGENT-REREVIEW-END -->

<!-- PR-AGENT-RUBRIC-START -->

## Severity rubric

| Severity | Label | Blocks merge | Meaning |
| --- | --- | --- | --- |
| 🔴 | CRITICAL (`red`) | Yes | Correctness bug, data loss, a secret or personal data in git, a deploy outside GitHub Actions, a workflow injection or permission hole |
| 🟡 | MODERATE (`yellow`) | Yes: fix, or rebut with `path:LINE` evidence | Risky pattern, drift from `AGENTS.md`, a broken script contract, missing CI coverage, a doc the change makes wrong |
| 🟢 | NIT (`green`) | No | Naming, style, wording; recorded as follow-ups, never fixed inside a review loop |

**Clean** means 0 🔴 and 0 🟡 on the current head. 🟢 never blocks and never forces another cycle.

<!-- PR-AGENT-RUBRIC-END -->

<!-- PR-AGENT-RULES-START -->

## Rules

- NEVER demand refactors outside the pull request's scope; flag them 🟢 as follow-up suggestions.
- NEVER flag formatting that Biome enforces in the files `biome.json` includes; CI runs it.
- Do not run tests, builds or linters: CI owns them. Read the code.
- Answer every checklist section: passed, a finding, or `N/A` when the changed files do not touch it. A full review shows this as one Checklist Coverage table.
- Verify before flagging: confirm against the PR head (the file, the workflow, `AGENTS.md`) instead of inferring from convention.
- Findings cite `path:LINE` from the PR head, with a one-line fix direction.
- Budget the output: lead with the verdict, at most 100 words per finding, one line per passed section.
- The review is advisory: never edit, commit or push.
- End with a machine-readable footer: the last three lines of the review, with nothing of yours after them (the harness may append its own links below):
  `MODE: full` or `MODE: delta`
  `REVIEWED-HEAD: <full 40-char sha>`, copied from the prompt
  `VERDICT: red=<n> yellow=<n> green=<n>`, always all three counts, counting every finding the review leaves open (a delta's Still open ones included); a review that finds nothing emits `red=0 yellow=0 green=0`.

<!-- PR-AGENT-RULES-END -->
