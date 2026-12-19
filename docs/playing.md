# Playing Zaxxatone

## Getting the game

The whole game is one HTML file, `zaxxatone.html`. It needs no server and no network. The file is built, not kept in the repository, so there are four ways to get it:

- **The published site**: <https://allensanborn.github.io/zaxxatone/>. This is the one to use on a phone. It also has the single file to save and play offline, at <https://allensanborn.github.io/zaxxatone/zaxxatone.html>. (A copy of this repository under another owner publishes to that owner's address, once GitHub Pages is turned on for it: see [Publishing and releases](publishing.md).)
- **A release**, once there is one: `zaxxatone.html` is attached to each release on the repository's Releases page.
- **The latest build**: on the Actions tab, open the newest "Build and publish" run and download the `zaxxatone` artifact. Runs keep it for 30 days.
- **Build it yourself**: `npm ci && npm run build` writes `dist/zaxxatone.html`.

## As an app

The published site is also an app: it can have an icon of its own (the ship, with its green trail and red, green and gold sparks) on a Home Screen, a Dock or a desktop, opens without the browser's bars around it, and plays with no network once it has been opened once with one.

- **iPhone or iPad:** in Safari (or another browser on iOS 16.4 and later) open the Share menu, then Add to Home Screen. There is no install button to offer there, so the menu says this at the bottom.
- **Android (Chrome):** the menu has an Install the app button; or use Chrome's menu, Install app (or Add to Home screen).
- **Windows, Linux, ChromeOS, Mac (Chrome or Edge):** the menu has an Install the app button; or use the install icon at the right of the address bar.
- **Mac (Safari 17 and later):** File, Add to Dock.

The app is the same page, with the same sound check. Installed from Chrome or Edge it shares the browser's options, best scores and added tunes. On an iPhone or iPad, and from Safari's Add to Dock on a Mac, the app keeps its own, apart from the browser's: it starts with the default options and no added tunes, and what you add in the app stays in the app (add a MIDI file again to have it in both). It keeps a copy of the game's own files (the page, the sprite sheet, the manifest and the icons) for offline use and asks the network for a new one first, so a new release opens as soon as there is a connection. The menu's Diagnostics say whether the copy for offline use is ready. The one-file `zaxxatone.html` is not an app; it needs no network anyway. What this keeps and what it does not is in [Privacy and security](privacy-and-security.md).

## Where it runs

- **On a computer:** open the file in Chrome, Edge or Firefox and allow the microphone when asked. (Not checked in Safari, which may refuse the microphone to a page opened from disk.)
- **On a phone or tablet:** browsers only give the microphone to pages served over `https`, so the game has to come from a web host: the published site, or any other static host, since the game is a single file. Touch and Demo modes work without that. Instrument mode in Safari on an iPhone or iPad is the least certain: see [Not tested, and known limits](limits.md).
- **Inside a preview viewer that blocks the microphone** (the Claude artifact viewer does): Touch and Demo work, and the page says plainly that Instrument mode is not available there.

Headphones are best. Without them the game hears its own guide notes through the microphone. It measures that echo during the count-in, keeps the guide notes short while it listens, and takes them out of what it hears before it reads your pitch. Even so the ship is a little later to each note than with headphones (see [Not tested, and known limits](limits.md)). The count-in is when the game listens to the room and to its own guide notes, so it hears you best if you wait for the song to begin before you play. It is also why, in Instrument mode with the guide notes on, the count-in sounds the first note once a beat and does not click as it does in the other modes; with the metronome on, or the guide volume under a fifth, it clicks as well.

## Three ways to play

- **Instrument:** the microphone listens, and the pitch you play flies the ship. Any octave counts: an Otamatone set an octave above or below the written tune scores the same.
- **Touch:** no instrument needed (two players can fly together: see [A duet](#a-duet)). Press and slide on the pitch strip at the side of the screen, the game's stand-in for the ribbon on an Otamatone's stem. Anywhere else on the screen works too, and so do the arrow keys, with Space to sustain. With two fingers down, the one that came last plays; lift it and the other has the note back. Good for learning how a tune goes.
- **Demo:** the ship flies the tune by itself so you can hear it and see where the notes lie.

## A duet

Two players, each with a device of their own, fly the same tune at the same moment in Touch mode, and compare scores at the end (or just play it together). The two devices agree on when to start by sound alone: nothing passes between them but ticks.

**On trial.** The duet shows only when the game is opened with `?duet` at the end of its address: <https://allensanborn.github.io/zaxxatone/?duet>. Without it the game is as it was.

1. On both devices open that address and choose **Touch**. Set the same **Speed** on both.
2. On one, choose **Start a duet** and tap a song. It first checks that it can hear itself, with a few short tones; if it cannot, it says **Turn the volume up** and waits until it can. Then it starts to tick, twice a second.
3. On the other, choose **Join a duet** and tap the same song. It checks itself the same way, then listens for the ticks, finds their beat and answers with a higher tone in between: tick, tock.
4. When the first device hears the tocks fall where they should, it counts down eight ticks, each a step higher than the last, and both show the count. Both then let go of the microphone, and two seconds later the tune's own count-in follows on both, together. (While its microphone is open a phone plays quietly; the flight itself is at full volume.)

For that to work the devices have to hear each other and themselves: keep them within a metre or so, with the volume well up, and without headphones or a Bluetooth speaker that the microphone cannot hear. The browser asks for the microphone on both; it is used for the ticks and for nothing else (see [Privacy and security](privacy-and-security.md)). Each device keeps its own score. The song is not passed across, so picking the same one, at the same speed, is up to the players. Pausing, or leaving the page, puts that device out of step; go back to the song list and start again. Either order works: the one that joins can be waiting before the other starts. A device that cannot hear itself, or hears no answer, for a minute and a half gives up and says so.

This has been tried only in a simulated room and between two copies of the game in one browser, not yet on two real devices: see [Not tested, and known limits](limits.md).

## What you see

<p align="center">
  <img src="img/flight-phone.jpg" width="300" alt="A flight in Touch mode on a phone: the pitch strip at the left, the ship in the hoop, note bars ahead and the trail behind">
</p>

- **Note bars.** Each note is a bar in the air: its length is how long the note lasts, its thickness is the tolerance you chose, and its name is written at the front. Bars cast a shadow on the runway.
- **The hoop** sits at the ship's position on the note that is due now. The line through the ship is your pitch: put it inside the bar.
- **Arrows** above or below the ship tell you which way to move when you are off, by shape as well as colour.
- **The engines** are the ship's own answer. The closer you are to the note, the longer and whiter the two flames and the more red, green and gold sparks they throw: full burn in the middle of the tolerance band, about half at its edge, a glimmer when you are far off, and down to an ember with no sparks when nothing is sounding. A ring of sparks marks the moment you lock on to a note. In Instrument mode the engines stay out during the count-in, while the microphone is checked for echo: until that is done the game cannot tell its own sound from yours. On a device set to reduce motion there are fewer sparks, no flicker and no ring.
- **The trail** is green where you were in tune, amber where you were close, red where you were off.
- **The pitch strip** at the side of the screen is a ruler of every pitch within reach: the song's range and two semitones past each end. It is as long as the screen allows, so it has a scale of its own, larger than the ship's. The song's notes are marked and named on it, the note that is due is lit in green, as wide as the tolerance, and a marker shows where you are and names the note you are on. Past either end the marker stops, and an arrowhead says which way you have gone. In Touch mode the strip is what you play: the pitch is exactly where your finger is, with no steps between the notes, as on the instrument, and the longer the strip, the easier it is to land on a note. Two things differ from the instrument: up is higher here, as everywhere else on the screen, where an Otamatone's ribbon has its high notes at the head end; and every semitone is the same height, where the ribbon packs the high notes closer together.
- **The meter** at the bottom shows the note name and how many cents flat or sharp you are.
- **The results sheet** gives a score, your overall tendency ("you tend to play 30 cents flat") and a strip with one mark per note: colour for how much of the note was in tune, height above or below the line for sharp or flat.
- **The flight report** is the last flight in numbers: what the game heard at each note, or where your finger was, and what it made of it. None of it is sound. The button is on the results sheet, on the pause sheet, and under Diagnostics on the front page. If the ship did not follow you, copy the report and pass it on with a word about what you saw.

## Options

- **Speed** 50 to 100 %, to learn a tune slowly.
- **Tolerance:** Relaxed (±70 cents), Standard (±45) or Strict (±25).
- **Guide sound:** short pings at the start of each note (shorter still while the microphone can hear the speakers), a sustained tone (headphones only, because a held tone reaching the microphone cannot be told from your playing; the game switches itself back to pings if it hears one), or off.
- **Metronome**, **guide volume**, **ship position** (centre or left, which shows more of what is coming), **pitch strip** (at the left or the right edge) and a **timing offset** for Bluetooth audio.
- **Sound check** shows what the microphone hears, as a note name and cents, before you start.
