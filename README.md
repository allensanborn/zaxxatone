# Zaxxatone

An isometric flying game that trains you to play in tune on an Otamatone (or any other instrument, or your voice). The pitch you play is the altitude of the ship. The ship stays in the middle of the screen and only moves up and down; the song scrolls towards it as a row of floating bars, one per note, and a trail behind the ship shows where your pitch has been.

It starts with a warm-up scale and ten public-domain Christmas tunes, and you can add your own from MIDI files.

The name is a nod to Zaxxon, Sega's isometric arcade game of 1982, and to the Otamatone, the instrument made by Maywa Denki. This project has no connection with either company and is not endorsed by them; both names belong to their owners.

## Play it

The whole game is one HTML file, `zaxxatone.html`. It needs no server and no network. The file is built, not kept in the repository, so there are four ways to get it:

- **The published site**, if GitHub Pages is turned on for the repository (see [Publishing](#publishing-and-releases)): `https://<owner>.github.io/zaxxatone/`. This is the one to use on a phone.
- **A release**, once there is one: `zaxxatone.html` is attached to each release on the repository's Releases page.
- **The latest build**: on the Actions tab, open the newest "Build and publish" run and download the `zaxxatone` artifact. Runs keep it for 30 days.
- **Build it yourself**: `npm ci && npm run build` writes `dist/zaxxatone.html`.

Then:

- **On a computer:** open the file in Chrome, Edge or Firefox and allow the microphone when asked. (Not checked in Safari, which may refuse the microphone to a page opened from disk.)
- **On a phone or tablet:** browsers only give the microphone to pages served over `https`, so the game has to come from a web host: the published site, or any other static host, since the game is a single file. Touch and Demo modes work without that.
- **Inside a preview viewer that blocks the microphone** (the Claude artifact viewer does): Touch and Demo work, and the page says plainly that Instrument mode is not available there.

Headphones are best. Without them the game hears its own guide notes through the microphone; it measures that echo during the count-in and ignores it, but a loud speaker close to the microphone still makes pitch tracking harder.

## Three ways to play

- **Instrument:** the microphone listens, and the pitch you play flies the ship. Any octave counts: an Otamatone set an octave above or below the written tune scores the same.
- **Touch:** no instrument needed. Press and slide on the pitch strip at the side of the screen, the game's stand-in for the ribbon on an Otamatone's stem. Anywhere else on the screen works too, and so do the arrow keys, with Space to sustain. Good for learning how a tune goes.
- **Demo:** the ship flies the tune by itself so you can hear it and see where the notes lie.

## What you see

- **Note bars.** Each note is a bar in the air: its length is how long the note lasts, its thickness is the tolerance you chose, and its name is written at the front. Bars cast a shadow on the runway.
- **The hoop** sits at the ship's position on the note that is due now. The line through the ship is your pitch: put it inside the bar.
- **Arrows** above or below the ship tell you which way to move when you are off, by shape as well as colour.
- **The engines** are the ship's own answer. The closer you are to the note, the longer and whiter the two flames and the more red, green and gold sparks they throw: full burn in the middle of the tolerance band, about half at its edge, a glimmer when you are far off, and down to an ember with no sparks when nothing is sounding. A ring of sparks marks the moment you lock on to a note. In Instrument mode the engines stay out during the count-in, while the microphone is checked for echo: until that is done the game cannot tell its own sound from yours. On a device set to reduce motion there are fewer sparks, no flicker and no ring.
- **The trail** is green where you were in tune, amber where you were close, red where you were off.
- **The pitch strip** at the side of the screen is a ruler of every pitch within reach: the song's range and two semitones past each end. It is as long as the screen allows, so it has a scale of its own, larger than the ship's. The song's notes are marked and named on it, the note that is due is lit in green, as wide as the tolerance, and a marker shows where you are and names the note you are on. Past either end the marker stops, and an arrowhead says which way you have gone. In Touch mode the strip is what you play: the pitch is exactly where your finger is, with no steps between the notes, as on the instrument, and the longer the strip, the easier it is to land on a note. Two things differ from the instrument: up is higher here, as everywhere else on the screen, where an Otamatone's ribbon has its high notes at the head end; and every semitone is the same height, where the ribbon packs the high notes closer together.
- **The meter** at the bottom shows the note name and how many cents flat or sharp you are.
- **The results sheet** gives a score, your overall tendency ("you tend to play 30 cents flat") and a strip with one mark per note: colour for how much of the note was in tune, height above or below the line for sharp or flat.

## Options

- **Speed** 50 to 100 %, to learn a tune slowly.
- **Tolerance:** Relaxed (±70 cents), Standard (±45) or Strict (±25).
- **Guide sound:** short pings at the start of each note, a sustained tone (headphones only, because a held tone reaching the microphone cannot be told from your playing; the game switches itself back to pings if it hears one), or off.
- **Metronome**, **guide volume**, **ship position** (centre or left, which shows more of what is coming), **pitch strip** (at the left or the right edge) and a **timing offset** for Bluetooth audio.
- **Sound check** shows what the microphone hears, as a note name and cents, before you start.

## How it works

- **Sound out** is synthesised with the Web Audio API: there are no samples and no MIDI playback library. (The Web MIDI API is for talking to hardware instruments; playing notes inside a browser is Web Audio's job.) The built-in songs are plain note lists, and MIDI files are read into the same form, see below.
- **Sound in** comes from `getUserMedia` with the browser's echo cancellation, noise suppression and automatic gain switched off, because they are built for speech and bend an instrument's pitch. A YIN-style detector in `src/pitch.js` finds the fundamental; `src/tracker.js` smooths it, rejects octave slips, folds the player's octave onto the tune's, and gates out the game's own echo.
- **Timing:** everything is scheduled on the audio clock. What you play is judged against where the song was when you heard it, allowing for output latency and the length of the analysis window.
- **Scoring** (`src/scoring.js`): each note leaves out a short grace period at its start (longer after a big leap, since a slide instrument has to travel) and then counts how much of the note was within tolerance. Brief silences, such as re-pressing a repeated note, are not counted against you.
- **Drawing** is Canvas 2D in a 2:1 isometric projection, drawn back to front.

## The songs

Warm-up scale; Jingle Bells (chorus alone, and verse with chorus); Good King Wenceslas; Silent Night; We Wish You a Merry Christmas; The First Noel; O Come, All Ye Faithful; Deck the Halls; Angels We Have Heard on High; Joy to the World.

Songs live in `src/songs.js` in a small text notation:

```
C4  F#4  Bb3     a note lasting one beat
E4:2  D4:.5      a note lasting that many beats
R  R:2           a rest
+:3              tie: extend the previous note by three more beats
|                bar line (checked against the time signature)
```

To add a tune, add an entry with `id`, `title`, `by`, `level`, `bpm`, `beatsPerBar`, optional `pickup`, and the `melody`. The parser refuses bars that do not add up, and the unit tests check every built-in song.

### Your own songs

**Add a MIDI file** at the bottom of the song list reads a `.mid` file and adds its tune under "Your songs". Nothing is uploaded: the file is read in the page and the tune is kept in the browser's storage.

- A MIDI file usually holds several parts. The game lists them, leaves out the drum channel, and guesses which one is the melody (the part's name, how high it sits, and whether it plays one note at a time or chords). The guess can be changed in the "Part to follow" list before adding.
- The game needs one note at a time, so where a part plays several notes together the top one is taken.
- The tune is moved by whole octaves, if needed, to sit around the staff. Any octave counts when you play, so this only affects where the guide notes sound.
- The tempo is the one in force at the first note. Tempo changes later in the file are ignored.
- A tune can be up to 1,500 notes and 5,000 beats long. A longer one is cut there, and the page says so. There is room for 30 tunes of your own.

### How the tunes were checked

Every tune is in the public domain and was written out by hand, then checked two ways:

1. Against a second, independent transcription made without sight of the first. Eight of ten agreed note for note; the two differences were looked at individually.
2. Against engraved scores from the [Mutopia Project](https://www.mutopiaproject.org/) where it has one: O Come, All Ye Faithful; Good King Wenceslas; Silent Night; Joy to the World; The First Noel. This caught one wrong rhythm (a dotted figure in Silent Night), now fixed.

Still open:

- **Joy to the World**, the note on "room" in "prepare Him *room*" the first time it is sung: this version has E, one hymnal engraving has G (the same engraving has E when the line repeats). Kept as E.
- **Jingle Bells, We Wish You a Merry Christmas, Deck the Halls** and **Angels We Have Heard on High** are not in Mutopia, so they rest on the two transcriptions agreeing.
- Carols are printed with small variations from book to book; these follow the commonest versions.

## Security

The game is one page with no server behind it. What it can do on a player's device, and how that is kept small:

- **Nothing leaves the device.** The page makes no network requests, and its content security policy holds it to that: it may run only the script and styles it was built with (named by their hashes), may load pictures only from its own address (on GitHub Pages that is everything under `<owner>.github.io`), and may not fetch, post a form or open a connection anywhere. Script that somehow got into the page would not run. That is the half that matters, because a policy cannot stop a page from being sent to another address: what keeps data in is that nothing but the game's own script runs.
- **The microphone** is asked for only when something is about to listen: when you start a flight in Instrument mode, open the sound check, or resume a flight after the microphone was let go. The sound is analysed in the page and is never recorded, stored or sent. The microphone is let go when nothing is listening: at once when you go back to the song list, leave the sound check or hide the page, and after 20 seconds on a paused flight or on the results of a finished one (so that carrying straight on, or flying again, does not ask twice). Letting go means stopping the stream, which is what clears the browser's recording mark.
- **MIDI files** are read in the page and go nowhere. A file is somebody else's data, so nothing in it is trusted: every read stays inside the file, files over 3 MB or with more than 200,000 notes are refused, and what comes out is held to the limits above. A damaged file is refused with a reason or read as far as it makes sense.
- **Stored data.** The browser keeps your options, best scores and added tunes under the key `zaxxatone:v1` (what an earlier version kept under `pitch-pilot:v1` is carried over). Browser storage belongs to the address, not to the page, and other pages at the same address can write there, so everything read back is checked again on every visit: anything of the wrong kind or size is replaced by its default, and a tune that does not hold together is dropped.
- **Dependencies.** One library is bundled into the game (Isomer, MIT). The tools that build and test it are pinned to exact versions in `package.json`, installed from the lockfile, and none of their install scripts are run. Every GitHub Action is pinned to a commit.

To report a vulnerability, see [SECURITY.md](SECURITY.md). The checks behind this section are described under [Development](#development): unit tests for each limit, property-based tests that feed the readers made-up and damaged input, and browser checks that try to break the policy from inside the page.

## Development

Node 22 (the exact release is in `.node-version`).

```
npm ci             # the exact versions in the lockfile; no package's install scripts are run (.npmrc)
npm run build      # writes dist/zaxxatone.html and dist/site/
npm run build:embed  # the same, plus dist/embed/ (see below)
npm test           # unit tests and property-based tests
npx playwright install chromium   # once: the browser the end-to-end checks drive
npm run e2e:quick  # browser checks that do not depend on timing (under a minute); CI runs these
npm run e2e        # every end-to-end check, flying whole songs in real time (about ten minutes)
```

`npm test` covers pitch detection, tracking, scoring, the songs, MIDI import, stored data, the engine feedback, the pitch strip, and the opening and letting go of the microphone (against a stand-in for the browser). `tests/properties.test.js` uses [fast-check](https://fast-check.dev) to feed the MIDI reader, the stored-data check and the song builder thousands of made-up inputs (well-formed, damaged and plain random) and holds every result to the limits.

`npm run e2e` flies whole songs with a synthetic player fed in where the microphone would be: in tune, flat, sharp, an octave out, wrong notes, silent, late, in a noisy room, and with the game's own sound echoed back into the "microphone". It also clicks through the screens at phone, tablet and laptop sizes, plays by touch and keyboard, presses and slides on the pitch strip at three screen sizes, pauses and resumes, tries a missing and a refused microphone, runs a real `getUserMedia` stream from Chromium's fake capture device and watches the stream itself to see the microphone let go (on leaving the sound check by its button, by another sheet opening over it or by the page being hidden; on going back to the song list; when the page is hidden in mid-flight; 20 seconds into a pause; 20 seconds after a flight), pauses and resumes such a flight each of those ways and checks that the tune goes on from the beat it stopped at, adds tunes from MIDI files through the file picker and flies them, gives the file picker damaged and hostile files, starts the page on damaged and hostile stored data, tries to break the content security policy from inside the page, runs the two-file build inside a sandboxed frame, and flies at set distances from the note to see the engines answer.

The end-to-end checks steer the game through a handle, `window.__zx`, which the page only sets up in a browser that is under automation (`navigator.webdriver`). It is not there for a player.

`npm run build` writes the game twice. `dist/zaxxatone.html` is one self-contained file with the art inside it. `dist/site/` is what gets published: the same page as `index.html` with the sprite sheet beside it as `atlas.png`, plus a copy of the single file. Nothing under `dist/` is committed.

`npm run build:embed` also writes `dist/embed/`: the site page without a content security policy of its own. That one is for a viewer that adds scripts of its own to the page it shows and applies its own policy, as the Claude artifact viewer does; the page's policy would refuse the viewer's scripts. It is not what gets published.

Source layout:

- `src/pitch.js`, `src/tracker.js`, `src/scoring.js`, `src/songs.js`, `src/midi.js`, `src/store.js` (the check on stored data), `src/fx.js` (engine level and sparks), `src/strip.js` (what the pitch strip covers, marks and names): the logic, free of browser APIs and covered by `tests/`.
- `src/audio.js` (synth and scheduler), `src/mic.js` (microphone), `src/game.js` (one flight, from count-in to results).
- `src/world.js`, `src/sprites.js`, `src/render.js`: scenery, sprites and drawing.
- `src/main.js`, `src/styles.css`, `src/index.template.html`: screens and wiring.
- `tools/build.mjs`: bundles everything into one HTML file (and the two-file build for publishing), and works out the content security policy from what it bundled (the policy names the script and styles by their hashes, which is why `.gitattributes` gives every checkout the same line endings). `tools/build-atlas.py`: rebuilds the sprite sheet from the source art (not needed for a normal build; the sheet is committed). `tools/signals.mjs` and `tools/midifile.mjs` make the synthetic sound and the MIDI files the tests use.

## Publishing and releases

The workflows are in `.github/workflows`:

- **Build and publish** (`pages.yml`) runs on every push to `main`, on pull requests, and by hand from the Actions tab. It installs the dependencies, checks them against the registry's signatures, runs the unit tests, builds, keeps the built game with the run, and runs the quick browser checks. On `main` it then publishes the game to GitHub Pages, if Pages is turned on. While Pages is off, the run says "Not published" and ends green.
- **Release** (`release.yml`) runs when a version tag is pushed, and goes on only if the tag is `v` followed by the version in `package.json` and the tagged commit is on `main`. A tag push runs the workflow file as it is in the tagged commit, so that check is only as strong as the rule on who may push a `v*` tag at all (`.github/rulesets/release-tags-creation.json`). It attaches to the release the game, a list of what it is built from (an SBOM), their checksums and, for a public repository, a signed statement of where and from what the files were built. `gh attestation verify zaxxatone.html --repo <owner>/zaxxatone` checks a downloaded copy against that statement; adding `--source-digest <commit>` holds it to a commit you have looked at.
- **CodeQL** (`codeql.yml`), **Scorecard** (`scorecard.yml`) and **Dependency review** (`dependency-review.yml`) look for security problems in the code, in how the repository is set up, and in dependency changes. Most of what they do is only offered for public repositories on GitHub's free plan; on a private one those jobs skip themselves.
- **Dependabot** (`.github/dependabot.yml`) proposes updates to the pinned npm packages and actions every week.

To turn publishing on, choose **GitHub Actions** under **Settings → Pages → Build and deployment → Source**, then push to `main` or run the workflow by hand. Two things to know first:

- On GitHub's free plan, Pages is only offered for public repositories. On a paid plan a private repository can have a site.
- Either way the site itself is public: anyone with the address can open it.

The address is `https://<owner>.github.io/zaxxatone/`; the workflow run and the Pages settings show it. The site is served over `https`, which is what phone browsers ask for before they offer the microphone.

The settings that live in GitHub and not in files (branch rules, security features, what Actions may run), and how the repository measures up against the OpenSSF Scorecard check by check, are in [docs/repository-settings.md](docs/repository-settings.md).

## Not tested, and known limits

- **No real instrument and no real phone were involved.** Everything above was checked with synthetic sound in headless Chromium. How a real Otamatone's tone, a phone's microphone processing, iOS audio routing or Bluetooth latency behave is unknown until somebody plays it.
- The Otamatone's exact range was not confirmed; the game does not depend on it because any octave counts.
- MIDI import was checked with files written by the test tools (a tune among bass, chords and drums; upbeats; chords in the melody part) and with made-up and damaged files, not against a collection of MIDI files from the wild. A file whose melody shares a part with its accompaniment will pick up accompaniment notes wherever the melody rests.
- Best scores and settings are kept in the browser's local storage, per device and per address: the published site and a copy opened from disk do not share them.
- **Parts of the workflows have not run.** They need a public repository or a first release, and when they were written there was neither, so these are unproven until the day they first run: publishing to Pages, CodeQL, the published Scorecard result, dependency review, and the whole release workflow. What was checked instead: the workflow files pass `actionlint` and `zizmor`; the commands the release workflow runs (the version check, the SBOM, the checksums and their comparison in the publishing job) were run by hand; the step that asks whether Pages is on was run against a stand-in for GitHub's answer; the site folder was served from a `/zaxxatone/` sub-path and played in headless Chromium. The rest has run on GitHub: the install, the check of the registry's signatures, the unit tests, the build, the browser checks, and the Scorecard job for a private repository.
- The rulesets in `.github/rulesets` were checked against GitHub's published description of its API, not imported into a repository.

## Credits and licences

- The game's own code is under the [MIT licence](LICENSE).
- Scenery and spacecraft art: [Space Kit](https://kenney.nl/assets/space-kit) by Kenney, CC0 1.0 (public domain). Recoloured and packed into `assets/atlas.png` by `tools/build-atlas.py`. See `assets/LICENSE.md`.
- Trees, gifts, candy canes, snowmen and lamps are drawn at run time with [Isomer](https://github.com/jdan/isomer) by Jordan Scales, MIT licence (bundled; the licence text is in the built file).
- The tunes are in the public domain. The Mutopia Project's engravings were used only to check them.
