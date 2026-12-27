# Jellyfin for LG webOS · Wreathlit fork

This client runs your server's Jellyfin Web interface on **LG TVs with webOS
5.0 or later**. It adds high-bitrate quality choices, HDR video copy over HLS,
HDR and Dolby Vision overlay controls, earlier PGS subtitles and smoother ASS
animation. It also adjusts Magic Remote clicks, focus and Pause handling.

[Build and install](#build-and-install) · [Playback settings](#playback-settings) ·
[Troubleshooting](docs/playback-diagnostics.md) · [LG G6 tests](docs/g6-playback-tests.md) ·
[Architecture and maintenance](docs/architecture.md)

> **Installing this fork replaces the app with ID `org.jellyfin.webos`.**
> It shares the official app ID, so the two builds cannot run side by side.
> Look for **webOS playback fixes** in Playback settings to identify this fork.

## Build and install

Download the `jellyfin_webos` artifact from a successful
[GitHub Actions run](https://github.com/Wreathlit/jellyfin-webos-fork/actions/workflows/build.yml)
or build locally with Node.js 22 or 24 and npm. No TV is needed for the build.

```sh
npm ci
npm run check
npm test
npm run package
npm run manifest
```

The package is `build/org.jellyfin.webos_<version>_all.ipk`. The optional
manifest step writes its filename and SHA-256 to `build/org.jellyfin.webos.manifest.json`.

Enable Developer Mode and pair the TV with the webOS CLI. With the project
dependencies installed and the IPK in `build/`, check the default device
before deploying. Keep the device list private as it can include pairing details.

```sh
npm exec -- ares-setup-device --list
npm run deploy
npm run launch
```

Select a discovered server or enter its full URL, such as `http://jellyfin.local:8096`.
If discovery fails, try the URL. The [upstream README](https://github.com/jellyfin/jellyfin-webos/blob/master/README.md)
covers additional SDK and Docker options.

## Playback settings

Open **Settings → Playback → webOS playback fixes**. Restart playback after
changing HLS, audio copy or renderer options.

| Control | Default | Effect |
| --- | --- | --- |
| [Prefer HDR video copy over HLS](docs/playback-diagnostics.md#hdr-hls-selection) | On | Keeps compatible HDR10/HDR10+ video when only audio needs conversion. |
| HDR/DV UI brightness | 30% | Adjusts the UI and subtitle brightness from 5% to 100% without changing video pixels. |
| HDR/DV subtitle opacity | 62% | Adjusts ASS and PGS opacity from 25% to 100%. |
| Allow LPCM/PCM audio copy | Off | Advertises PCM support for Direct Play. Check receiver and ARC/eARC support first. |
| Fix ASS time rollback | On | Corrects small backward clock samples. |
| Disable ASS render-ahead | On | Renders animations in real time to avoid replaying cached frames out of sync. |
| Force PGS main-thread renderer | On | Keeps legacy `libpgs` on the path that supports the object reuse fix. |
| Patch PGS object reuse | On | Prevents stale images when legacy `libpgs` reuses an object ID. |
| [Playback diagnostics overlay](docs/playback-diagnostics.md) | Off | Shows playback decisions, subtitle loading and timing. |

The two legacy PGS switches disappear with `libbitsub`. Progressive PGS
loading and ASS warmup run automatically on supported players. Jellyfin's
subtitle burn-in settings still apply.

**Video quality.** The client fills in missing 80, 95, 100 and 120 Mbps
choices. The in-player list needs an existing option of at least 60 Mbps.
At startup, Auto can raise a lower request to 120 Mbps and keeps higher
values. A saved fixed quality takes precedence. Choosing any quality in the
player, including Auto, ends the adjustment for that session. If playback
buffers, try a lower fixed rate.

## Project and license

This fork preserves the history of [jellyfin/jellyfin-webos](https://github.com/jellyfin/jellyfin-webos).
Merge `d9dca2f` includes upstream `407a130` and [PR #331](https://github.com/jellyfin/jellyfin-webos/pull/331).
See [contributors](CONTRIBUTORS.md), the [MPL 2.0 license](LICENSE) and
the [webOS TV library license](frontend/webOSTVjs-1.2.11/LICENSE-2.0.txt).

## Platform baseline

JavaScript ships without transpilation. `npm run check:baseline` checks the
frontend for Chromium 68 and the discovery service for Node.js 8, using
ES2019 and ES2017 syntax checks respectively. Keep this browser table in
sync with [the checker](tools/check-baseline.js).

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
