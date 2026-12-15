# How it works

- **Sound out** is synthesised with the Web Audio API: there are no samples and no MIDI playback library. (The Web MIDI API is for talking to hardware instruments; playing notes inside a browser is Web Audio's job.) The built-in songs are plain note lists, and MIDI files are read into the same form (see [The songs](songs.md#your-own-songs)).
- **Sound in** comes from `getUserMedia` with the browser's echo cancellation, noise suppression and automatic gain switched off, because they are built for speech and bend an instrument's pitch. A YIN-style detector in `src/pitch.js` finds the fundamental; `src/tracker.js` smooths it, rejects octave slips, folds the player's octave onto the tune's, and gates out the game's own echo.
- **Timing:** everything is scheduled on the audio clock. What you play is judged against where the song was when you heard it, allowing for output latency and the length of the analysis window.
- **Scoring** (`src/scoring.js`): each note leaves out a short grace period at its start (longer after a big leap, since a slide instrument has to travel) and then counts how much of the note was within tolerance. Brief silences, such as re-pressing a repeated note, are not counted against you.
- **Drawing** is Canvas 2D in a 2:1 isometric projection, drawn back to front.
