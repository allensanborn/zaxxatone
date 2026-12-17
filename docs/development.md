# Development

Node 22 (the exact release is in `.node-version`).

```
npm ci             # the exact versions in the lockfile; no package's install scripts are run (.npmrc)
npm run build      # writes dist/zaxxatone.html and dist/site/
npm run build:embed  # the same, plus dist/embed/ (see below)
npm test           # unit tests and property-based tests
npx playwright install chromium   # once: the browser the end-to-end checks drive
                   # (or point ZAXXATONE_CHROMIUM at a Chromium you already have)
npm run e2e:quick  # browser checks that do not depend on timing (under a minute); CI runs these
npm run e2e        # every end-to-end check, flying whole songs in real time (about ten minutes)
npm run screenshots  # retakes the pictures in docs/img from the built game (about a minute)
```

## What the tests cover

`npm test` covers pitch detection, tracking, taking the guide notes out of the sound, scoring, the songs, MIDI import, stored data, the engine feedback, the pitch strip, the fingers of Touch mode, the clock the picture goes by, the flight report, and the opening and letting go of the microphone (against a stand-in for the browser). `tests/echo.test.mjs` flies whole songs through the microphone in simulated rooms (`tests/sim/flight.mjs`): the game's own code does the flying, and what is made up is the audio clock, a room in which the speakers reach the microphone late, coloured by a small speaker (which may distort) and with a tail of reflections, a microphone (which may clip, and may hand its sound over in large blocks), and a player. It runs many times faster than real time, which is what makes it possible to ask of every change whether the ship still follows the player, and only the player. `tests/properties.test.js` uses [fast-check](https://fast-check.dev) to feed the MIDI reader, the stored-data check and the song builder thousands of made-up inputs (well-formed, damaged and plain random) and holds every result to the limits.

`npm run e2e` flies whole songs with a synthetic player fed in where the microphone would be: in tune, flat, sharp, an octave out, wrong notes, silent, late, in a noisy room, and with the game's own sound echoed back into the "microphone", up to several times louder than the player. It also clicks through the screens at phone, tablet and laptop sizes, plays by touch and keyboard, presses and slides on the pitch strip at three screen sizes, plays with real touch input (one finger and two, a lift that is never reported, a press at the very edge of the screen), pauses and resumes, tries a missing and a refused microphone, puts Safari's rule about a page's audio session in front of the microphone and opens it through that, runs a real `getUserMedia` stream from Chromium's fake capture device and watches the stream itself to see the microphone let go (on leaving the sound check by its button, by another sheet opening over it or by the page being hidden; on going back to the song list; when the page is hidden in mid-flight; 20 seconds into a pause; 20 seconds after a flight), pauses and resumes such a flight each of those ways and checks that the tune goes on from the beat it stopped at, adds tunes from MIDI files through the file picker and flies them, gives the file picker damaged and hostile files, starts the page on damaged and hostile stored data, tries to break the content security policy from inside the page, runs the two-file build inside a sandboxed frame, and flies at set distances from the note to see the engines answer.

The end-to-end checks steer the game through a handle, `window.__zx`, which the page only sets up in a browser that is under automation (`navigator.webdriver`). It is not there for a player.

## The builds

`npm run build` writes the game twice. `dist/zaxxatone.html` is one self-contained file with the art inside it. `dist/site/` is what gets published: the same page as `index.html` with the sprite sheet beside it as `atlas.png`, plus a copy of the single file, and what makes that page an app: `manifest.webmanifest`, `icons/` and `sw.js` (the worker, from `src/sw.js`, with the list of files it keeps and a cache name taken from a hash of them written in). The page's policy allows the manifest and the worker from its own address and nothing more. Nothing under `dist/` is committed.

The icons are in `assets/icons/`, committed, made from Kenney's render of the ship by `tools/build-icons.py` (it needs the same source pack as `tools/build-atlas.py`; see there). A normal build only copies them.

`npm run build:embed` also writes `dist/embed/`: the site page without a content security policy of its own. That one is for a viewer that adds scripts of its own to the page it shows and applies its own policy, as the Claude artifact viewer does; the page's policy would refuse the viewer's scripts. It is not what gets published.

## Screenshots

`npm run screenshots` retakes the pictures in `docs/img`, which the README shows, from the built game in headless Chromium. It flies two songs in real time, steered through the same handle as the end-to-end checks, so it takes about a minute. Run it after a change to how the game looks, and look at the pictures before committing them.

## Source layout

- `src/pitch.js`, `src/tracker.js`, `src/scoring.js`, `src/songs.js`, `src/midi.js`, `src/store.js` (the check on stored data), `src/fx.js` (engine level and sparks), `src/strip.js` (what the pitch strip covers, marks and names), `src/fingers.js` (which press plays), `src/clock.js` (the audio clock, made even), `src/notch.js` (the game's own guide notes, taken out of what the microphone heard) and `src/report.js` (the flight report): the logic, free of browser APIs and covered by `tests/`.
- `src/audio.js` (synth and scheduler), `src/mic.js` (microphone), `src/game.js` (one flight, from count-in to results).
- `src/world.js`, `src/sprites.js`, `src/render.js`: scenery, sprites and drawing.
- `src/main.js`, `src/styles.css`, `src/index.template.html`: screens and wiring.
- `tools/build.mjs`: bundles everything into one HTML file (and the two-file build for publishing), and works out the content security policy from what it bundled (the policy names the script and styles by their hashes, which is why `.gitattributes` gives every checkout the same line endings). `tools/build-atlas.py`: rebuilds the sprite sheet from the source art (not needed for a normal build; the sheet is committed). `tools/signals.mjs` and `tools/midifile.mjs` make the synthetic sound and the MIDI files the tests use. `tools/screenshots.mjs` takes the pictures in `docs/img`.
