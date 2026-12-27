# Playback diagnostics

[Playback settings](../README.md#playback-settings) ·
[LG G6 measurements and test steps](g6-playback-tests.md) ·
[Implementation](architecture.md)

Turn on **Settings → Playback → webOS playback fixes → Playback diagnostics
overlay**. It updates about twice a second. Note the TV model, app build,
Server and Web versions, selected tracks, playback position and previous
title. Redact IDs, paths, credentials and server errors before sharing logs
or photos.

## Start with the symptom

| Symptom | What to check first |
| --- | --- |
| Server reports transcoding | Check [video delivery](#hdr-hls-selection) after the session updates. DTS to AAC alone can trigger `Transcode`. |
| High-bitrate video buffers | Try a lower fixed rate. For `RemoteClientBitrateLimit` on a local TV, check how Jellyfin classifies the network. |
| HDR controls stay bright | Dimming needs `range=hdr` or Dolby Vision and direct or copied video. Compare `video=`, `dim=` and the TV picture mode. |
| Subtitles appear twice | Check `burn=`. `on/fixed` means the client corrected duplicate delivery. `on/skip` means the server flag was present and the client left delivery unchanged. |
| PGS keeps loading or skips the first line | Identify the [request, index and cue](#pgs-loading) stages separately. |
| Only ASS animation stutters | Compare [warmup and replay](#ass-animation). Record whether a large PGS track played first. |
| High bitrate options are missing | Open the player's **Quality** submenu. Lists below 60 Mbps keep their native choices. See [quality checks](g6-playback-tests.md#quality-and-settings). |

## HDR HLS selection

**Check the video path first.** `why=` lists server reasons and `vid=`
summarizes the source video. `AudioCodecNotSupported` can appear with either
video copy or video encoding. Wait for `video=` to settle. For a matching
`/Sessions` entry, `IsVideoDirect=true` and `IsAudioDirect=false` confirm
video copy with audio conversion. Check the TV's HDR indicator separately.

To compare the preference on and off, restart the same 4K HEVC HDR10 title
with the same DTS track, subtitles and quality. On Jellyfin Web 12.4, the
native player can choose between same-bandwidth variants. The preference
requires a single eligible HEVC Main 10 PQ stream alongside forced SDR
encodes, with subtitles off or delivered externally. It keeps the requested
bitrate. See the [G6 session results](g6-playback-tests.md#hdr-hls-and-sdr).

| `hls=` | What happened |
| --- | --- |
| `ready` / `miss` | The native player patch matched / the expected call was absent. |
| `off` / `pass` | The setting is off / this request keeps the original URL. |
| `checking` / `selected` | Reading the master / passing the HDR variant to the player. Selection alone cannot confirm video copy. |
| `master` / `timeout` | The master was unavailable or unsuitable, or lookup exceeded 2.5 s. The player uses the original URL. |
| `retry` | The variant failed to start or took over 20 s. The player retries the original URL once. |

## PGS loading

1. **Delivery.** `subs pgs=` describes the first PGS stream on the selected
   source and counts additional tracks. `u` means a delivery URL, `x` external
   streaming support and `e` an external file. VobSub alone shows `vobsub:`.
   Burned-in subtitles need no client renderer.
2. **Request.** `sup=` tracks the latest subtitle request. `waiting` means
   response headers are still pending. For a first BDMV play, compare server
   extraction logs with a replay of the same track. Queuing and network delay
   also contribute. Each range restarts `wait=`, so HTTP `206` covers only
   that range. `cancelled` indicates an abort and `err` a failure without an
   HTTP status.
3. **Rendering.** With `PGS backend=libbitsub`, watch `indexed` and `done`.
   A cue can appear while indexing continues. A complete index can also
   precede the first line by a minute, as in the [G6 test](g6-playback-tests.md#embedded-pgs).

| Field | Meaning |
| --- | --- |
| `player`, `loader` | `ok` means every required rule matched in that script. `miss` leaves its libbitsub code unchanged. Check the console for the failed rule. |
| `glue` | `ok` uses patched WASM bindings, `original` uses the vendor URL and `miss` indicates unresolved imports. |
| `worker` | `starting`, `ready` or `fallback` to the main thread. A dash means no result yet. |
| `indexed` | Parsed entries, including clear events. |
| `first` | Time from renderer creation to the first nonempty cue, including any initial silence. A dash means none yet. |
| `done` | `loading`, elapsed time to the full index from renderer creation, `cancelled` on early disposal or `error` on failure. |

For stale images on legacy `libpgs`, check `target=main` and `obj=on`
together. With `target=auto` the worker can bypass the object reuse fix.
`patch=` counts installed hooks. The `main`, `async` and `render` counters
show which paths ran. Restart the app between comparisons.

## ASS animation

Start in a blank interval several seconds before the effect, then seek back
and replay it. Starting inside the effect skips the opportunity to warm up.
If stutter persists after PGS, repeat the scene in a fresh app session and
compare the [playback order tests](g6-playback-tests.md#ass-memory-and-warmup).

| `warm=` | Interpretation |
| --- | --- |
| `-` | No active warmup. Check the renderer, font format and render-ahead setting. |
| `init` / `scan` | Waiting for the worker or reading the timeline. |
| `skip` | No suitable blank interval before a dense group. |
| `armed` / `busy` | Waiting for the interval or rendering a private preview. |
| Milliseconds or `done` | Preview finished. The number measures its cost. |

`canvas=` shows backing and display sizes. `timeFix=` and `clamp=` describe
clock correction. `rAF` counts page callbacks, `rVFC` video frame callbacks,
`drop` dropped and total video frames, and `long` long tasks. Measuring
subtitle draw gaps requires [separate instrumentation](g6-playback-tests.md#complex-ass-after-pgs).
