# Jellyfin for LG webOS · Wreathlit fork

This fork runs the Jellyfin Web interface served by your Jellyfin server on
**LG TVs with webOS 5.0 or later**. It adds high-bitrate playback options,
HDR and Dolby Vision overlay controls, and fixes for ASS animation and PGS
subtitle startup. It also improves Magic Remote clicks, focus and Pause handling.

[Build and install](#build-and-install) · [Playback settings](#playback-settings) ·
[Diagnostics and G6 tests](docs/playback-diagnostics.md) ·
[Architecture and maintenance](docs/webos-container-refactor-assessment.md)

> **Before installing** — This fork uses the official app ID
> `org.jellyfin.webos`. Installing the IPK replaces an existing installation
> under that ID. The two builds cannot sit side by side. Look for
> **webOS playback fixes** in Playback settings to identify this fork.

## Build and install

The [build workflow](.github/workflows/build.yml) publishes the IPK and
manifest in the `jellyfin_webos` artifact. To build locally, use Node.js
22 or 24 with npm and run these commands from the repository root.

```sh
npm ci
npm run check
npm test
npm run package
npm run manifest
```

The build writes `build/org.jellyfin.webos_<version>_all.ipk`.
The optional manifest step records the IPK filename and SHA-256 hash in
`build/org.jellyfin.webos.manifest.json`. Building and testing require no TV.

To install a local build, enable Developer Mode on the TV and pair it with
the webOS CLI included in the project. The first command lists paired
devices and can display pairing details. Keep its output private and check
that the intended TV is the default before deploying.

```sh
npm exec -- ares-setup-device --list
npm run deploy
npm run launch
```

On first launch, choose a discovered server or enter its full URL, for
example `http://jellyfin.local:8096`. If discovery fails, try the URL first.
The [upstream README](https://github.com/jellyfin/jellyfin-webos/blob/master/README.md)
covers additional SDK and Docker options.

## Playback settings

Open **Playback** in Jellyfin Web settings and scroll to **webOS playback fixes**.
The [feature registry](frontend/js/injected/core/features.js) defines the controls.

| Control | Default | When to change it |
| --- | --- | --- |
| [Prefer HDR video copy over HLS](docs/playback-diagnostics.md#hdr-hls-selection) | On | For HEVC HDR10/HDR10+ with incompatible audio, prefer the server's HDR copy option. Turn off to compare native HLS selection. |
| HDR/DV UI brightness | 30% | Adjust the playback UI and ASS/PGS brightness from 5% to 100%. Video pixels stay unchanged. |
| HDR/DV subtitle opacity | 62% | Adjust ASS/PGS overlay opacity from 25% to 100%. |
| Allow LPCM/PCM audio copy | Off | Try with a receiver and audio path that support multichannel PCM. Applies to Direct Play only. |
| Fix ASS time rollback | On | Correct small backward clock samples. Toggle to compare timing jitter. |
| Disable ASS render-ahead | On | Keep real-time rendering for animated ASS. Turning this off permits the player's frame cache. |
| Force PGS main-thread renderer | On | Keep enabled with the object reuse fix on legacy `libpgs`. |
| Patch PGS object reuse | On | Prevent old subtitle images from reappearing on legacy `libpgs`. |
| Playback diagnostics overlay | Off | Show playback decisions, subtitle progress and timing on the TV. |

Restart playback after changing HLS, audio copy or renderer settings. The two
legacy PGS controls disappear when the client detects `libbitsub`. Progressive
PGS loading and ASS font warmup run automatically on compatible players.

**Video quality.** The fork adds 80, 95, 100 and 120 Mbps options. The
in-player menu needs an existing option of at least 60 Mbps to show them.
Selecting a quality in the player, including **Auto**, stops the startup
bitrate adjustment for that session. A saved fixed quality also takes
precedence on later starts. If playback buffers, try a lower fixed rate.

**Subtitle playback.** Jellyfin's native burn-in settings still apply.
For a missing first subtitle, check `subs pgs=`, `sup=` and `PGS backend=`.
For a jumpy ASS effect with smooth video, check `warm=` and note whether you
just played a large PGS track. The [diagnostics guide](docs/playback-diagnostics.md)
explains both cases and includes repeatable tests on an LG G6.

## Relationship to upstream

This repository preserves the history of
[jellyfin/jellyfin-webos](https://github.com/jellyfin/jellyfin-webos).
Merge `d9dca2f` incorporates upstream `407a130` and
[PR #331](https://github.com/jellyfin/jellyfin-webos/pull/331). The fork
already waited for device information before loading Jellyfin Web. It also
continues after a five-second timeout and applies late capability updates.

[CONTRIBUTORS.md](CONTRIBUTORS.md) credits upstream contributors.
See the [MPL 2.0 license](LICENSE) and the
[bundled webOS TV library license](frontend/webOSTVjs-1.2.11/LICENSE-2.0.txt).

## Platform baseline

The package ships JavaScript without transpilation. `npm run check:baseline`
checks the frontend against Chromium 68 with ES2019 syntax and the TV's
discovery service against Node.js 8 with ES2017 syntax. The build host uses
a newer Node.js version. Keep this browser table and
[the checker](tools/check-baseline.js) in sync when changing the baseline.

| Not available | Since |
| --- | --- |
| `Array.prototype.flat` / `flatMap` | Chromium 69 |
| `globalThis`, `queueMicrotask` | Chromium 71 |
| public class fields (`x = 1`) | Chromium 72 |
| `Object.fromEntries`, `String.prototype.matchAll` | Chromium 73 |
| private class fields (`#name`) | Chromium 74 |
| numeric separators (`1_000`) | Chromium 75 |
| `Promise.allSettled` | Chromium 76 |
| `?.`, `??` | Chromium 80 |
| `??=`, `\|\|=`, `&&=`, `String.prototype.replaceAll`, `Promise.any` | Chromium 85 |
| `.at()` | Chromium 92 |
| `Object.hasOwn` | Chromium 93 |
| class static initialization blocks | Chromium 94 |
| `findLast` / `findLastIndex` | Chromium 97 |
| `structuredClone` | Chromium 98 |
