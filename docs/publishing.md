# Publishing and releases

## The workflows

The workflows are in `.github/workflows`:

- **Build and publish** (`pages.yml`) runs on every push to `main`, on pull requests, and by hand from the Actions tab. It installs the dependencies, checks them against the registry's signatures, runs the unit tests, builds, keeps the built game with the run, and runs the quick browser checks. On `main` it then publishes the game to GitHub Pages, if Pages is turned on. While Pages is off, the run says "Not published" and ends green.
- **Release** (`release.yml`) runs when a version tag is pushed, and goes on only if the tag is `v` followed by the version in `package.json` and the tagged commit is on `main`. A tag push runs the workflow file as it is in the tagged commit, so that check is only as strong as the rule on who may push a `v*` tag at all (`.github/rulesets/release-tags-creation.json`). It attaches to the release the game, a list of what it is built from (an SBOM), their checksums and, for a public repository, a signed statement of where and from what the files were built. `gh attestation verify zaxxatone.html --repo <owner>/zaxxatone` checks a downloaded copy against that statement; adding `--source-digest <commit>` holds it to a commit you have looked at.
- **CodeQL** (`codeql.yml`), **Scorecard** (`scorecard.yml`) and **Dependency review** (`dependency-review.yml`) look for security problems in the code, in how the repository is set up, and in dependency changes. Most of what they do is only offered for public repositories on GitHub's free plan; on a private one those jobs skip themselves.
- Scorecard runs once a week, when a branch protection rule changes, and when it is started by hand, not on pushes. The Scorecard action prints the event that started it at the top of its log, and a push event carries the email addresses GitHub has for the pusher and for the repository's owner. On a public repository anyone signed in to GitHub can read that log. A ruleset is not a branch protection rule: importing the three here started no run. So after a change that should move the score (a ruleset, a first release), start it by hand: Actions → Scorecard supply-chain security → Run workflow, on `main`. The published result is at <https://scorecard.dev/viewer/?uri=github.com/allensanborn/zaxxatone>.
- **Dependabot** (`.github/dependabot.yml`) proposes updates to the pinned npm packages and actions every week.

## The published site

To turn publishing on, choose **GitHub Actions** under **Settings → Pages → Build and deployment → Source**, then push to `main` or run the workflow by hand. Two things to know first:

- On GitHub's free plan, Pages is only offered for public repositories. On a paid plan a private repository can have a site.
- Either way the site itself is public: anyone with the address can open it.

The address is `https://<owner>.github.io/zaxxatone/`; the workflow run and the Pages settings show it. For this repository that is <https://allensanborn.github.io/zaxxatone/>. The site is served over `https`, which is what phone browsers ask for before they offer the microphone.

## Settings outside the files

The settings that live in GitHub and not in files (branch rules, security features, what Actions may run), and how the repository measures up against the OpenSSF Scorecard check by check, are in [Repository settings](repository-settings.md).
