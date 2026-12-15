# The songs

Warm-up scale; Jingle Bells (chorus alone, and verse with chorus); Good King Wenceslas; Silent Night; We Wish You a Merry Christmas; The First Noel; O Come, All Ye Faithful; Deck the Halls; Angels We Have Heard on High; Joy to the World.

## Adding a tune to the source

Songs live in `src/songs.js` in a small text notation:

```
C4  F#4  Bb3     a note lasting one beat
E4:2  D4:.5      a note lasting that many beats
R  R:2           a rest
+:3              tie: extend the previous note by three more beats
|                bar line (checked against the time signature)
```

To add a tune, add an entry with `id`, `title`, `by`, `level`, `bpm`, `beatsPerBar`, optional `pickup`, and the `melody`. The parser refuses bars that do not add up, and the unit tests check every built-in song.

## Your own songs

**Add a MIDI file** at the bottom of the song list reads a `.mid` file and adds its tune under "Your songs". Nothing is uploaded: the file is read in the page and the tune is kept in the browser's storage.

- A MIDI file usually holds several parts. The game lists them, leaves out the drum channel, and guesses which one is the melody (the part's name, how high it sits, and whether it plays one note at a time or chords). The guess can be changed in the "Part to follow" list before adding.
- The game needs one note at a time, so where a part plays several notes together the top one is taken.
- The tune is moved by whole octaves, if needed, to sit around the staff. Any octave counts when you play, so this only affects where the guide notes sound.
- The tempo is the one in force at the first note. Tempo changes later in the file are ignored.
- A tune can be up to 1,500 notes and 5,000 beats long. A longer one is cut there, and the page says so. There is room for 30 tunes of your own.

## How the tunes were checked

Every tune is in the public domain and was written out by hand, then checked two ways:

1. Against a second, independent transcription made without sight of the first. Eight of ten agreed note for note; the two differences were looked at individually.
2. Against engraved scores from the [Mutopia Project](https://www.mutopiaproject.org/) where it has one: O Come, All Ye Faithful; Good King Wenceslas; Silent Night; Joy to the World; The First Noel. This caught one wrong rhythm (a dotted figure in Silent Night), now fixed.

Still open:

- **Joy to the World**, the note on "room" in "prepare Him *room*" the first time it is sung: this version has E, one hymnal engraving has G (the same engraving has E when the line repeats). Kept as E.
- **Jingle Bells, We Wish You a Merry Christmas, Deck the Halls** and **Angels We Have Heard on High** are not in Mutopia, so they rest on the two transcriptions agreeing.
- Carols are printed with small variations from book to book; these follow the commonest versions.
