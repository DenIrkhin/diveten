# DiveTen — agent notes

Public, MIT-licensed repository (since 2026-11-30) for DiveTen, springboard and platform diving
results: a Cloudflare Worker with D1 and R2, plus a nightly ingest that reads published results
booklets. It was the `725perfect10` folder of `005ultra` until 2026-11-11 and keeps that history.

Agent skills and commands (`/ultra-cycle`, `/ultra-ship`) are symlinked in from the
`725diveten-settings` store and are missing on a fresh clone. Relink them with:

```bash
/Users/Shared/01dev/501agent-config/725diveten-settings/relink-clone.sh /abs/path/to/clone
```

It links `.agents`, `.claude/skills`, `.claude/commands/ultra-*.md` and `.omp/agents`. These
links are gitignored; never commit them.

## Checks before a commit

Read `package.json` scripts before running anything; never assume a script exists. Run checks
from the repo root.

| Folder         | What it is                                         | Checks                                                                                  |
| -------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| repo root      | DiveTen diving results: Cloudflare Worker, D1, R2  | `bun run build`, `bun run lint`, `bun run typecheck`, `bun run test`, `bunx biome ci .` |
| ios/DiveTenKit | Swift package for the iOS app (models, API client) | `swift test --package-path ios/DiveTenKit`, run from the repo root                      |
| ios (app) | The DiveTen iOS app: Xcode project, Access sign-in, tabs, UI tests | `xcodebuild build -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO`; `xcodebuild archive -project ios/DiveTen.xcodeproj -scheme DiveTen -configuration Release -destination 'generic/platform=iOS' -archivePath /tmp/DiveTen.xcarchive CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION=1`, then `bash ios/scripts/check-archive.sh /tmp/DiveTen.xcarchive 1`; `xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone'`, and the same with `name=diveten-iPad` |

Bun discovers the repository suite under `test/` via `bunfig.toml`; ignored proof/snapshot
checkouts under `temp/` are not part of that suite (`.gitignore:20`).

`swift test` and the app need Xcode 27 (Swift 6.2 or later, macOS 26 or later). CI runs `swift test`,
the app build, and the unsigned Release archive with `ios/scripts/check-archive.sh`, in
`.github/workflows/ios.yml` on a pull request that changes `ios/`, `api/` or that workflow, and on a
push to `main` that changes `ios/` (Markdown aside) or `api/`. After those pass, on such a push or a
run the owner starts by hand on `main`, its `testflight` job signs the archive and uploads a build to
TestFlight only when the repository variable `DIVETEN_HOLD_TESTFLIGHT` is exactly `0`; if it is unset
or any other value, the checks still run and nothing is signed or uploaded. A push that changes only
Markdown under `ios/`, or only the workflow, uploads nothing.
Pull requests never upload; `ios/README.md` "TestFlight" has the details.
The UI tests run only on a Mac, on the simulators `diveten-iPhone` and `diveten-iPad`; `ios/README.md`
says how to make them.

DiveTen deploys from GitHub Actions only (`.github/workflows/deploy.yml`). Never deploy it with
`wrangler` locally. Two things on this machine write production. The Formik nightly runner
(`scripts/nightly.ts`) writes only through the Worker's ingest API. The GitHub Actions `deploy` job
runs on every push to `main`, or on a run the owner starts by hand on `main` (its job `if` skips
any other ref), applies the remote D1 migrations and deploys the Worker. It runs on
`formik-diveten`: a fresh runner pod on formik for each job, deleted when the job ends
(503infra/formik-runners). The same pods run `ci`, `biome`, the Claude review, the scheduled
Renovate job (from npm, no Docker), `retry-checkout.yml` and Renovate's pull request checks. The
`ios` test job runs in a throwaway macOS VM on the Mac mini Mixik (`[self-hosted, formik-macos]`) and the
TestFlight job on the self-hosted formik Mac (`[self-hosted, macOS, formik]`); a Renovate pull
request (a `renovate/` branch) skips the `ios` test job, even when the path trigger matches.
Renovate opens pull requests but never merges them: a person merges
after the team reviews. Agents never check out, install, test, ship or merge a `renovate/` branch
on this machine. When a `ci`, `biome`, `ios` or `deploy` run fails only because a checkout got
GitHub's "Repository not found", `retry-checkout.yml` re-runs its failed jobs once after 2 minutes.
`formik-diveten` takes one job at a time, so a slow check is usually waiting in the queue. Cycle
agents never start the nightly, touch `/Users/Shared/01dev/724diveten-nightly`, or read its Keychain
items, and never dispatch or re-run a workflow. Local proof with loopback URLs, isolated state, and
fake credentials remains allowed.

## Divers' records

Never merge or split divers' records, by a code change (a database migration, or a matching rule
loosened so that the import merges more) or by hand, without the owner's yes to the list of those
records. The list names athletes, some of them children: keep it under the ignored `temp/` folder,
never in this repository, a pull request or a log.

## Check the rendered result

Green checks are not enough. Exercise what the change produces and keep timestamped evidence.

- **Worker.** Run `bun run dev:local` (`wrangler dev` with local D1 and R2, see `README.md`), open
  http://127.0.0.1:8788 as the owner, and read `temp/dev-local/wrangler.log`. Add `--fresh --load`
  to rebuild the local data from every booklet. On the live site, `wrangler tail` shows the Worker's
  log.
- **UI.** Drive it with Playwright, map what you see to the acceptance criteria, save a screenshot.

## Pull request descriptions

Written for a non-engineer teammate. Reviewers read the code; this is for everyone else.

- Describe only changes you read in `git diff origin/main...HEAD`.
- Open with one plain sentence: what changed and why.
- Group by area (`## Results pages`, `## Ingest`, `## Tooling`). Only areas that changed.
- 1–3 bullets per area, each an outcome in plain words. Say why when it is not obvious: cost,
  safety, speed, or what it unblocks.
- No function names, file paths, class names, SQL or flag keys. "Behind a flag, off by default" is
  fine.
- Good: "The admin pages now fit phones and tablets, so a meet can be published from the pool deck."
  Bad: "Added a drawer to `renderAdminPage()` in `page.ts` below the `1280 px` breakpoint."
- Title: `<type>(<scope>): <imperative summary>`, under 72 characters. No issue tracker here; never
  invent a ticket ID.

## Next cycle command

When Den asks for the next cycle's command, put the work in a brief and keep the command to one line
that links to it.

1. Write the items to `temp/ultra-cycle/<slug>/brief.md` in the format of the "Brief" section of
   `.claude/commands/ultra-cycle.md`: a title line, base SHA and sources, `## In scope` as a
   `# | Item | Decided change` table with `path:line` citations, `## Not in this cycle` with
   reasons, and `## Constraints`.
2. Pick a slug that has no folder under `temp/ultra-cycle/` and no branch on origin.
3. Give the command with the brief's path:

   ```text
   /ultra-cycle <slug> temp/ultra-cycle/<slug>/brief.md
   ```

The brief carries the scope and the decisions; never paste them into the command. `temp/` is
gitignored, so the brief exists only in this checkout: run the command here.
