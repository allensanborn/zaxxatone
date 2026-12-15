# Pitch Pilot

An isometric flying game that trains you to play in tune on an Otamatone (or any other instrument, or your voice). The pitch you play is the altitude of the ship. The ship stays in the middle of the screen and only moves up and down; the song scrolls towards it as a row of floating bars, one per note, and a trail behind the ship shows where your pitch has been.

It starts with a warm-up scale and ten public-domain Christmas tunes, and you can add your own from MIDI files.

## Play it

The whole game is one file: [`dist/pitch-pilot.html`](dist/pitch-pilot.html). It needs no server and no network.

- **On a computer:** open the file in Chrome, Edge or Firefox and allow the microphone when asked. (Not checked in Safari, which may refuse the microphone to a page opened from disk.)
- **On a phone or tablet:** browsers only give the microphone to pages served over `https`, so the game has to be on a web host first. This repository can publish itself to GitHub Pages (see [Publishing](#publishing)); any other static host will do as well, since the game is a single file. Touch and Demo modes work without that.
- **Inside a preview viewer that blocks the microphone** (the Claude artifact viewer does): Touch and Demo work, and the page says plainly that Instrument mode is not available there.

Headphones are best. Without them the game hears its own guide notes through the microphone; it measures that echo during the count-in and ignores it, but a loud speaker close to the microphone still makes pitch tracking harder.

## Three ways to play

- **Instrument:** the microphone listens, and the pitch you play flies the ship. Any octave counts: an Otamatone set an octave above or below the written tune scores the same.
- **Touch:** no instrument needed. Press and slide up and down on the screen (or use the arrow keys, with Space to sustain) to set the height. Good for learning how a tune goes.
- **Demo:** the ship flies the tune by itself so you can hear it and see where the notes lie.

## What you see

- **Note bars.** Each note is a bar in the air: its length is how long the note lasts, its thickness is the tolerance you chose, and its name is written at the front. Bars cast a shadow on the runway.
- **The hoop** sits at the ship's position on the note that is due now. The line through the ship is your pitch: put it inside the bar.
- **Arrows** above or below the ship tell you which way to move when you are off, by shape as well as colour.
- **The engines** are the ship's own answer. The closer you are to the note, the longer and whiter the two flames and the more red, green and gold sparks they throw: full burn in the middle of the tolerance band, about half at its edge, a glimmer when you are far off, and down to an ember with no sparks when nothing is sounding. A ring of sparks marks the moment you lock on to a note. In Instrument mode the engines stay out during the count-in, while the microphone is checked for echo: until that is done the game cannot tell its own sound from yours. On a device set to reduce motion there are fewer sparks, no flicker and no ring.
- **The trail** is green where you were in tune, amber where you were close, red where you were off.
- **The meter** at the bottom shows the note name and how many cents flat or sharp you are.
- **The results sheet** gives a score, your overall tendency ("you tend to play 30 cents flat") and a strip with one mark per note: colour for how much of the note was in tune, height above or below the line for sharp or flat.

## Options

- **Speed** 50 to 100 %, to learn a tune slowly.
- **Tolerance:** Relaxed (±70 cents), Standard (±45) or Strict (±25).
- **Guide sound:** short pings at the start of each note, a sustained tone (headphones only, because a held tone reaching the microphone cannot be told from your playing; the game switches itself back to pings if it hears one), or off.
- **Metronome**, **guide volume**, **ship position** (centre or left, which shows more of what is coming) and a **timing offset** for Bluetooth audio.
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
- The tempo is the one in force at the first note. Tempo changes later in the file are ignored. Only the first 1500 notes of a very long file are used.

### How the tunes were checked

Every tune is in the public domain and was written out by hand, then checked two ways:

1. Against a second, independent transcription made without sight of the first. Eight of ten agreed note for note; the two differences were looked at individually.
2. Against engraved scores from the [Mutopia Project](https://www.mutopiaproject.org/) where it has one: O Come, All Ye Faithful; Good King Wenceslas; Silent Night; Joy to the World; The First Noel. This caught one wrong rhythm (a dotted figure in Silent Night), now fixed.

Still open:

- **Joy to the World**, the note on "room" in "prepare Him *room*" the first time it is sung: this version has E, one hymnal engraving has G (the same engraving has E when the line repeats). Kept as E.
- **Jingle Bells, We Wish You a Merry Christmas, Deck the Halls** and **Angels We Have Heard on High** are not in Mutopia, so they rest on the two transcriptions agreeing.
- Carols are printed with small variations from book to book; these follow the commonest versions.

## Development

```
npm install        # esbuild and Isomer
npm run build      # writes dist/pitch-pilot.html and dist/artifact/
npm test           # unit tests: pitch detection, tracking, scoring, songs, MIDI import, engine feedback
npm run e2e        # end-to-end checks in headless Chromium (needs Playwright; takes about nine minutes)
```

`npm run e2e` flies whole songs with a synthetic player fed in where the microphone would be: in tune, flat, sharp, an octave out, wrong notes, silent, late, in a noisy room, and with the game's own sound echoed back into the "microphone". It also clicks through the screens at phone, tablet and laptop sizes, plays by touch and keyboard, pauses and resumes, tries a missing and a refused microphone, runs a real `getUserMedia` stream from Chromium's fake capture device, adds tunes from MIDI files through the file picker and flies them, runs the two-file build inside a sandboxed frame, and flies at set distances from the note to see the engines answer (brightest and most sparks dead on, none when silent, held still while paused, fewer when the device asks for reduced motion).

`npm run build` writes the game twice. `dist/pitch-pilot.html` is one self-contained file with the art inside it; it is committed, so the game can be opened straight from a checkout. `dist/artifact/` holds the same page as `index.html` with the sprite sheet beside it as `atlas.png`; it is what gets published, and it is not committed. After changing anything the build reads (`src/`, `assets/`, `tools/build.mjs`, the dependencies), build and commit `dist/pitch-pilot.html` along with the change: the workflow below fails if the committed file is not what the sources build.

## Publishing

`.github/workflows/pages.yml` runs on every push to `main`, on pull requests, and by hand from the Actions tab. It installs the dependencies, runs the unit tests, builds, and checks that the committed `dist/pitch-pilot.html` is up to date. The end-to-end checks are not part of it: they need a browser and run in real time.

On `main` it then publishes the game to GitHub Pages, if Pages is turned on for the repository. While Pages is off, the run says "Not published" and ends green.

To turn publishing on, choose **GitHub Actions** under **Settings → Pages → Build and deployment → Source**, then push to `main` or run the workflow by hand. Two things to know first:

- On GitHub's free plan, Pages is only offered for public repositories. On a paid plan a private repository can have a site.
- Either way the site itself is public: anyone with the address can open it.

The address is `https://<owner>.github.io/pitch-pilot/`; the workflow run and the Pages settings show it. What is published is the two-file build, plus `pitch-pilot.html` (the single file) at the same address for anyone who wants to save the game and play it offline. The site is served over `https`, which is what phone browsers ask for before they offer the microphone.

Source layout:

- `src/pitch.js`, `src/tracker.js`, `src/scoring.js`, `src/songs.js`, `src/midi.js`, `src/fx.js` (engine level and sparks): the logic, free of browser APIs and covered by `tests/`.
- `src/audio.js` (synth and scheduler), `src/mic.js` (microphone), `src/game.js` (one flight, from count-in to results).
- `src/world.js`, `src/sprites.js`, `src/render.js`: scenery, sprites and drawing.
- `src/main.js`, `src/styles.css`, `src/index.template.html`: screens and wiring.
- `tools/build.mjs`: bundles everything into one HTML file (and the two-file build for publishing). `tools/build-atlas.py`: rebuilds the sprite sheet from the source art (not needed for a normal build; the sheet is committed). `tools/signals.mjs` and `tools/midifile.mjs` make the synthetic sound and the MIDI files the tests use.

## Not tested, and known limits

- **No real instrument and no real phone were involved.** Everything above was checked with synthetic sound in headless Chromium. How a real Otamatone's tone, a phone's microphone processing, iOS audio routing or Bluetooth latency behave is unknown until somebody plays it.
- The Otamatone's exact range was not confirmed; the game does not depend on it because any octave counts.
- MIDI import was checked with files written by the test tools (a tune among bass, chords and drums; upbeats; chords in the melody part), not against a collection of MIDI files from the wild. A file whose melody shares a part with its accompaniment will pick up accompaniment notes wherever the melody rests.
- Best scores and settings are kept in the browser's local storage, per device and per address: the published site and a copy opened from disk do not share them.
- **The publishing steps of the workflow have not run.** GitHub Pages was off when the workflow was written, so the upload and the deployment are unproven until a first deployment goes through. What was checked instead: the workflow file passes `actionlint`, the step that asks whether Pages is on was run against a stand-in for GitHub's answer ("on", "on but deploying from a branch", "off", refused), and the site folder it puts together was served from a `/pitch-pilot/` sub-path and played in headless Chromium.

## Credits and licences

- Scenery and spacecraft art: [Space Kit](https://kenney.nl/assets/space-kit) by Kenney, CC0 1.0 (public domain). Recoloured and packed into `assets/atlas.png` by `tools/build-atlas.py`. See `assets/LICENSE.md`.
- Trees, gifts, candy canes, snowmen and lamps are drawn at run time with [Isomer](https://github.com/jdan/isomer) by Jordan Scales, MIT licence (bundled; the licence text is in the built file).
- The tunes are in the public domain. The Mutopia Project's engravings were used only to check them.
