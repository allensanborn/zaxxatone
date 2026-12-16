# Repository settings

What can be kept in files is kept in files: the workflows, the pinned dependencies, the security policy, the licence. The rest lives in GitHub's settings, which no file controls. This page lists those settings, so the repository can be set up the same way again, and says what each is for.

The yardstick is the [OpenSSF Scorecard](https://scorecard.dev), which scores a repository from 0 to 10 on a list of checks. The last section goes through the checks one by one.

## Free plan: what needs a public repository

On GitHub's free plan several of the features below are only offered for public repositories: GitHub Pages, rulesets and branch protection, code scanning (CodeQL and the published Scorecard result), dependency review, artifact attestations, secret scanning with push protection, and private vulnerability reporting. On a private repository the jobs that depend on them do not run, and nothing fails. The CodeQL and dependency-review jobs show as skipped, with no message. "Build and publish" notes "Not published" on its run and "Release" notes "Released without provenance". Scorecard runs a second job in place of the first, which publishes nothing and keeps the result with the run. Making the repository public, or moving to a paid plan, is a decision for its owner.

## Settings to turn on

**General**

- Repository name: `zaxxatone`. Do this first: the reporting link in `SECURITY.md`, the commands in these pages and the published address all assume it.
- Pull Requests: allow squash merging and rebase merging, not merge commits (the rulesets below ask for a linear history). Turn on "Always suggest updating pull request branches" and "Automatically delete head branches".
- Releases: turn on **release immutability**, so that a published release and its tag can no longer be changed.

**Rules → Rulesets** (public repository, or a paid plan)

Import the files in [`.github/rulesets`](../.github/rulesets) with New ruleset → Import a ruleset. Each file is also exactly what the API takes: `gh api repos/OWNER/REPO/rulesets --input <file>`.

- `main-one-maintainer.json`: for a project with one maintainer. The default branch cannot be deleted or force-pushed, has a linear history, and changes only through pull requests whose checks ("Test and build", "Browser checks") have passed on the latest `main`. No approval is asked for, because nobody can approve their own pull request. Nobody is exempt, the owner included, so direct pushes to `main` stop working: that is the point.
- `main-with-reviewers.json`: the same, plus two approving reviews, review by the code owner, approval of the last push by someone other than its author, and the CodeQL and dependency-review checks. Use it in place of the first once there are at least two other people who review. Do not import it while the repository is private: the three CodeQL checks it waits for come from a job that is skipped as a whole there, so they never report, and every pull request would wait for them for ever.
- `release-tags.json`: a tag named `v…` can never be moved or deleted, by anyone.
- `release-tags-creation.json`: only a repository admin can create a tag named `v…`. Pushing a version tag starts the release workflow, and the copy of the workflow that runs is the one in the tagged commit, so the right to push such a tag is the right to publish a release. This rule keeps that right with the admins. It is a file of its own so that its exemption covers creating a tag and nothing else. After importing it, check that its bypass list reads "Repository admin".

On import GitHub adds a setting of its own to the pull request rule, switched on: `require_extra_approval_for_unattributed_changes`. It is newer than these files and is not in them, so GitHub's default applies. GitHub's own description of it could not be read when this was written. Other projects report that it makes a pull request opened by an app wait for one approval from a person, even where the ruleset asks for none, and that switching it off in the ruleset lifts that. Here, with it on, the first two pull requests both read as ready to merge without an approval: one from Dependabot, and one opened by a coding agent under the owner's account, with its commits in the agent's name.

**Actions → General**

- Actions permissions: allow actions created by GitHub, plus `ossf/scorecard-action@*`. Turn on "Require actions to be pinned to a full-length commit SHA".
- Approval for running fork pull request workflows: require approval for all external contributors.
- Workflow permissions: "Read repository contents and packages permissions", and leave "Allow GitHub Actions to create and approve pull requests" off.

**Pages**

- Build and deployment → Source: **GitHub Actions**. The next run of "Build and publish" on `main` publishes the game. The site is public even if the repository is not.

**Advanced Security** (called "Code security" on some plans)

- Dependency graph, Dependabot alerts and Dependabot security updates: on. (Version updates are already configured by `.github/dependabot.yml`.)
- Private vulnerability reporting: on. `SECURITY.md` sends reporters there.
- Secret scanning and push protection: on.
- Code scanning: leave CodeQL **default setup** off. `.github/workflows/codeql.yml` is the advanced setup, and the two should not run side by side.

**Your own GitHub account** (your profile picture → Settings → Emails; not a repository setting)

- Turn on "Keep my email addresses private" before you merge anything in a public repository. GitHub writes the address on your account into the commits it makes for you on the website: a squash merge of your own pull request records you as its author, and a rebase merge of anyone's records you as its committer. With the setting on it uses your no-reply address. GitHub's sample push events show the same no-reply address where an event names the pusher and the owner, which matters because some actions print the event in their log ([Publishing](publishing.md#the-workflows) has the case that came up here).

**Outside GitHub**

- Register the project at <https://www.bestpractices.dev> and work through the questionnaire for the OpenSSF Best Practices badge. Scorecard reads the badge level from there.

## Scorecard, check by check

"In the files" is what this repository already does. "Still needed" is what the files cannot do.

| Check | In the files | Still needed | Best reachable |
|---|---|---|---|
| Binary-Artifacts | No executables or built files are committed. The built game is made by the workflow, not kept in git. | | 10 |
| Branch-Protection | The rulesets above. | Import one. The score is tiered and stops at the first tier not met. | 4 with one maintainer, 8 with one reviewer besides the author, 10 with two |
| CI-Tests | "Build and publish" runs the tests on every pull request. | Changes have to arrive as pull requests. | 10 |
| CII-Best-Practices | | The badge from bestpractices.dev: in progress 2, passing 5, silver 7, gold 10. Silver and gold ask for more than one person. | 5 with one maintainer |
| Code-Review | `CODEOWNERS` | A second person who approves changes. Unreviewed changes by a human score 0. | 0 with one maintainer |
| Contributors | | Contributors from at least three organisations. | 3 for now: the first run counted one |
| Dangerous-Workflow | No workflow runs on `pull_request_target` or puts untrusted text into a script. | | 10 |
| Dependency-Update-Tool | `.github/dependabot.yml` | Dependabot turned on. | 10 |
| Fuzzing | Property-based tests with fast-check (`tests/properties.test.js`), run with the unit tests. | | 10 |
| License | `LICENSE` (MIT) | | 10 |
| Maintained | | A repository more than 90 days old with a commit most weeks. | 0 until it is 90 days old, then 10 |
| Packaging | | Not counted: the game is not published as a package. | not scored |
| Pinned-Dependencies | Every action is pinned to a commit, and npm installs from the lockfile with exact versions and checksums. No workflow pipes a download into a shell. One download is not checked against anything in this repository: the browser for the browser checks, with the system packages it needs (`npx playwright install --with-deps chromium`). Which browser build that is follows from the pinned Playwright version. | | 10 |
| SAST | `.github/workflows/codeql.yml` | Code scanning available (a public repository), and changes arriving as pull requests so that each is analysed. | 10 |
| Security-Policy | `SECURITY.md` | | 10 |
| Signed-Releases | `.github/workflows/release.yml` attaches signed build provenance to each release. | A public repository (attestations), and a first release. Not scored while there is no release. | 10 |
| Token-Permissions | Every workflow starts read-only and gives a job a write permission only where it is used. | | 10 |
| Vulnerabilities | The Scorecard workflow asks the OSV database about the lockfile once a week, when a branch protection rule changes and whenever it is started by hand, on a private repository too. Its first run, on 15 December 2026, found none. | Dependabot alerts on, to hear about new ones between runs. | 10 |

Two of the checks cannot be satisfied by one person however the repository is set up (Code-Review and Contributors), and Maintained only needs time to pass.

The first run on GitHub, on 15 December 2026, with the repository private and none of the settings above made yet, scored 7.0 overall. Every check that the files decide scored 10: Binary-Artifacts, Dangerous-Workflow, Dependency-Update-Tool, Fuzzing, License, Pinned-Dependencies, SAST, Security-Policy, Token-Permissions and Vulnerabilities. Contributors scored 3. Branch-Protection, CII-Best-Practices, Code-Review and Maintained scored 0. CI-Tests, Packaging and Signed-Releases were not scored, for want of a pull request, a package and a release. While the repository is private the result is not published; it is kept with each run of the Scorecard workflow, as a file and in the job's log.

The first published run came later the same day, once the repository was public, and scored the same, check for check. Pages, private vulnerability reporting, secret scanning and the two rulesets for release tags were on by then, none of which Scorecard scores; the ruleset for `main` was imported twenty seconds after that run read the branch, so Branch-Protection still read 0. The published result is at <https://scorecard.dev/viewer/?uri=github.com/allensanborn/zaxxatone>, and the four checks that scored 0 were also filed under Security → Code scanning.

A run later that day, the last one a push started, scored 7.5. Branch-Protection read 4 with the ruleset for `main` in place, CI-Tests 10 now that changes arrive as pull requests, and CII-Best-Practices 2. Code-Review and Maintained still read 0 and Contributors 3; every other check that was scored read 10.

Branch-Protection would read 8 instead of 4 if the ruleset asked for one approval and exempted the owner from it. That would score better and protect nothing, so the ruleset here does not do it.

## Things that are pinned by hand

Dependabot keeps the npm packages and the actions up to date. It does not know about:

- `.node-version`: the exact Node release used to build and test. Move it to the newest release of the same major line now and then, and when Node publishes a security release.
- `runs-on: ubuntu-24.04` in the workflows: the runner image. (`scorecard.yml` says `ubuntu-latest`, as the Scorecard service's own example does.)
- `tools/requirements.txt`: the two Python libraries the sprite-sheet tool uses.
- The browser that `npm run e2e` drives belongs to the pinned Playwright version: after a Playwright update, `npx playwright install chromium` fetches the matching one.
