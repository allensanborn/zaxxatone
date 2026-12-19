# Zaxxatone

An isometric flying game that trains you to play in tune on an Otamatone, or any other instrument, or your voice. The pitch you play is the altitude of the ship.

**[Play it in your browser](https://allensanborn.github.io/zaxxatone/)**, with nothing to install. Or put it on your Home Screen, Dock or desktop with its own icon, and play it with no network: see [Playing](docs/playing.md#as-an-app).

![A flight on a laptop: the ship in its hoop, note bars ahead, the trail behind and the pitch strip at the left](docs/img/flight-laptop.jpg)

- The song comes towards the ship as floating bars, one for each note. Play a note in tune to fly through its bar.
- The trail behind the ship shows where your pitch has been, and the engines burn brighter the closer you are to the note.
- The pitch strip at the side shows every note within reach. In Touch mode it is what you play, like the ribbon on an Otamatone's stem.
- It comes with a warm-up scale and ten public-domain Christmas tunes, and you can add your own from MIDI files.

<p align="center">
  <img src="docs/img/songs.jpg" width="30%" alt="The song list on a phone">
  <img src="docs/img/flight-phone.jpg" width="30%" alt="A flight in Touch mode on a phone, with the pitch strip at the left">
  <img src="docs/img/results.jpg" width="30%" alt="The results sheet after a flight">
</p>

## Three ways to play

- **Instrument:** the microphone listens, and the pitch you play flies the ship. Any octave counts.
- **Touch:** no instrument needed. Press and slide on the pitch strip. Two players with a device each can fly the same tune together: see [A duet](docs/playing.md#a-duet) (on trial: open the game with `?duet` at the end of its address).
- **Demo:** the ship flies the tune by itself, so you can hear it and see where the notes lie.

Headphones are best in Instrument mode. Nothing leaves your device: the sound is analysed in the page and is never recorded, stored or sent. (In a duet the two devices line up by ticking at each other, and that is all that passes between them.)

## Build it yourself

The whole game is one HTML file that needs no server and no network. With Node 22:

```
npm ci
npm run build    # writes dist/zaxxatone.html
npm test
```

## Documentation

- [Playing](docs/playing.md): where to get the game, where it runs, what is on the screen, the options.
- [The songs](docs/songs.md): the tunes, adding your own, and how the tunes were checked.
- [How it works](docs/how-it-works.md): sound, pitch detection, timing, scoring and drawing.
- [Privacy and security](docs/privacy-and-security.md): what the game can do on your device, and how that is kept small. To report a vulnerability, see [SECURITY.md](SECURITY.md).
- [Development](docs/development.md): the commands, what the tests cover, the builds and the source layout.
- [Publishing and releases](docs/publishing.md): the workflows, the published site, releases and how to check one.
- [Repository settings](docs/repository-settings.md): the settings GitHub keeps outside the files, and the OpenSSF Scorecard check by check.
- [Not tested, and known limits](docs/limits.md): what has been tried on real devices so far, and what has not.

## Credits and licence

- The game's own code is under the [MIT licence](LICENSE).
- Scenery and spacecraft art: [Space Kit](https://kenney.nl/assets/space-kit) by Kenney, CC0 1.0 (see [assets/LICENSE.md](assets/LICENSE.md)).
- Trees, gifts, candy canes, snowmen and lamps are drawn at run time with [Isomer](https://github.com/jdan/isomer) by Jordan Scales, MIT licence (bundled; the licence text is in the built file).
- The tunes are in the public domain.

The name is a nod to Zaxxon, Sega's isometric arcade game of 1982, and to the Otamatone, the instrument made by Maywa Denki. This project has no connection with either company and is not endorsed by them; both names belong to their owners.
