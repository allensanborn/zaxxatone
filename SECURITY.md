# Security policy

Zaxxatone is a single web page that runs entirely in the browser. It has no server, no accounts and no network traffic of its own, so the things worth protecting are the player's device and what the page is allowed to do there: the microphone, the browser's storage for this address, and the files a player chooses to open.

## Supported versions

Fixes go into the latest version only: the `main` branch, the site published from it, and the newest release. Older releases are not patched; the fix is to take the newest one.

## Reporting a vulnerability

Please report it privately, not in a public issue or pull request.

- Use GitHub's private vulnerability reporting: on this repository's **Security** tab choose **Report a vulnerability**, or go straight to <https://github.com/allensanborn/zaxxatone/security/advisories/new>.
- If that form is not offered to you, open an issue that says only that you have a security report and asks for a private channel. Do not put the details in it.

A good report says what an attacker can do, gives the steps or a file that shows it (a crafted MIDI file, a value for the browser's storage, a link), and names the browser and version you saw it in.

## What to expect

This is a small project looked after in spare time, so these are aims, not a contract:

- an acknowledgement within 7 days;
- an assessment, and a plan if the report holds, within 14 days;
- a fix published within 90 days of the report, sooner for anything that can be used against players of the published site.

Disclosure is coordinated: please keep the details private until a fix is out or 90 days have passed, whichever comes first. When the fix is published, the advisory is published with it and credits you, unless you would rather it did not.

## In scope

- Anything that lets a file, a link or stored data run script in the page, read or send out the player's data, or get at the microphone without the player asking for it.
- Anything that makes the page hang, crash or stay broken across visits (a MIDI file or stored data that does this counts).
- The build and release process: the workflows under `.github/`, the pinned dependencies, and what ends up in the published files.

## Out of scope

- Attacks that need a browser, extension or device that is already compromised, or physical access to an unlocked device.
- Reading or changing the game's own stored data from another page at the same address. Browser storage belongs to the address, and on GitHub Pages every project of one owner shares an address; the game treats what it reads back as untrusted for that reason, and keeps nothing there that is worth stealing (options, best scores, and tunes the player added).
- Vulnerabilities in GitHub, in a browser, or in a dependency that do not affect this project. Please report those to their own maintainers.

How the page defends itself is described in [Privacy and security](docs/privacy-and-security.md).
