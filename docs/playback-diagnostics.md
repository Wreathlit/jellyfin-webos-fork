# Playback diagnostics and LG G6 tests

[Playback settings](../README.md#playback-settings) ·
[HDR HLS at 120 Mbps](#lg-g6-hdr-hls-test) ·
[Rapid HDR restart](#lg-g6-rapid-hdr-restart) ·
[G6 regression results](#lg-g6-regression-test) ·
[PGS startup](#lg-g6-pgs-startup-test) ·
[PGS followed by ASS](#lg-g6-playback-order-test) ·
[ASS warmup](#lg-g6-ass-warmup-test)

Turn on **Playback → webOS playback fixes → Playback diagnostics overlay**.
The [overlay](../frontend/js/injected/diagnostics/overlay.js) refreshes about
twice a second. Record the TV model, app build, Jellyfin Server and Web
versions, playback position, track type and what played immediately before it.
Redact item IDs, file paths and server error text before sharing a photo.

## Start with the symptom

| Symptom | What to check |
| --- | --- |
| Unexpected video transcode | Read `why=` for the server's reasons and `vid=` for codec, profile, bit depth and level. For HDR with incompatible audio, [check HLS selection](#hdr-hls-selection). |
| High-bitrate file buffers | Try a lower fixed quality. For `RemoteClientBitrateLimit` on a local TV, check how Jellyfin classifies the TV's network. |
| HDR UI stays bright | Compare `range=` with `video=` and `dim=`. Dimming needs HDR/DV and direct or copied video. An HDR source can still be transcoded. |
| Subtitles appear twice | Check `burn=` and the server's video path. `on/fixed` means the client corrected a duplicate delivery declaration. `on/skip` means the flag was present but no rewrite was made. |
| PGS spinner on a first play | Check `sup=waiting` against server extraction logs. For a BDMV, compare the same title and track on replay. |
| First PGS line is missing | Check `player` and `loader`, then see whether `indexed` rises while `done=loading`. |
| Only the first dense ASS effect jumps | Compare `warm=` on first playback and after seeking back. Starting directly inside the effect misses the warmup interval. |
| ASS keeps jumping after PGS | Replay the same ASS scene in a fresh app session. Compare it with the [two-track test](#lg-g6-playback-order-test). |

`rAF` counts page animation callbacks. `rVFC` measures video frame callbacks
when available. `drop` shows dropped and total video frames, and `long`
summarizes long tasks. None of these directly counts subtitle draws.
The draw timings below came from instrumented playback.

## HDR HLS selection

For a repeatable comparison, start the same 4K HEVC HDR10 title twice with
the same DTS track, subtitles and 120 Mbps quality. Turn **Prefer HDR video
copy over HLS** off for one run. Restart playback after changing it.
Check `video=` once the session updates. Both runs may report
`why=AudioCodecNotSupported`. Check the TV's HDR indicator or picture mode
separately. The [G6 test](#lg-g6-hdr-hls-test) shows how to confirm video
copy when the server still reports transcoding.

On Jellyfin Web 12.4 the native player can receive several variants at the
same bandwidth. The preference applies when the server offers exactly one
compatible HEVC Main 10 PQ option alongside forced SDR encodes. It preserves
the requested quality and requires subtitles to be off or delivered separately
to the client. The overlay reports the selection step in `hls=`.

| Value | Meaning |
| --- | --- |
| `ready` / `miss` | The player patch matched / the expected native call did not match. |
| `off` / `pass` | The setting is disabled / this request keeps the original URL. |
| `checking` / `selected` | Reading the master / handed the HDR variant to the player. Check the session for the actual video result. |
| `master` / `timeout` | The master was unavailable, ambiguous or unsuitable, or its lookup exceeded 2.5 seconds. The native player gets the original URL. |
| `retry` | The preferred variant failed to start or took over 20 seconds. The native player retries the original URL once. |

## Read the subtitle fields

**Delivery.** `subs pgs=` summarizes the first PGS stream on the selected
source and counts additional PGS tracks. With VobSub only, it shows
`vobsub:` instead. Flags `u`, `x` and `e` indicate a delivery URL, support
for external streaming and an external file respectively. Burned-in
subtitles need no client renderer.

**Request.** `sup=` follows the most recently started subtitle request.
`waiting 42s` means the client is still waiting for response headers.
This can include server extraction and network delay. After headers arrive,
look for the HTTP status, size when available and `wait=` in milliseconds.
Each range request starts a new timer. A `206` alone cannot confirm that
the whole track loaded. `cancelled` means the request was aborted and
`err` indicates a failed request without an HTTP status.

**PGS with `libbitsub`.** The backend line shows progress for a recognized
streaming PGS renderer. Both timers start when the renderer is created.

| Field | Meaning |
| --- | --- |
| `player`, `loader` | `ok` means all expected rules matched in that script. `miss` leaves its libbitsub code unchanged. Check the console for the failed rule. `-` means no result yet. |
| `glue` | `ok` means the worker received patched WASM bindings. `original` uses the vendor URL. `miss` means unresolved imports prevented the rewrite. `-` means no result yet. |
| `indexed` | Entries parsed so far, including clear events. |
| `first` | Time to the first nonempty cue, including initial silence and frame preparation. `-` means none yet. |
| `done` | `loading`, final index time, `cancelled` if disposed during indexing, or `error` on renderer failure. |
| `worker` | `starting`, `ready` or `fallback` to the main thread. `-` means no worker event yet. |

**Legacy `libpgs`.** For stale text, check `target=main` and `obj=on`.
Only that combination removed flashes in the original comparison. With
`target=auto`, the worker may bypass the main-thread object reuse fix.
`patch=` counts installed hooks. The `main`, `async` and `render` counters
show which paths actually ran. Restart the app between comparisons.

**ASS.** `canvas=` reports backing and display dimensions. `timeFix=` and
`clamp=` describe clock correction. `warm=` tracks a separate operation.

| `warm` | Interpretation |
| --- | --- |
| `-` | No active warmup session. Check the renderer, font format and render-ahead setting. |
| `init` / `scan` | Waiting for the worker or reading the subtitle timeline. |
| `skip` | No suitable blank interval before a dense group. |
| `armed` / `busy` | Waiting for an eligible interval or rendering the preview. |
| Milliseconds or `done` | Preview finished. A number gives its cost, independent of when the subtitle appears. |

## LG G6 regression test

On 2026-12-27, an LG OLED65G6 ran client 1.2.2 (`1e5dbbf`) against
Jellyfin 12.4. The app stayed open through two embedded PGS tracks, the
ASS comparison and the HDR to SDR switch. Server cache state was uncontrolled.

### PGS startup and cancellation

The player, loader and worker bindings all reported `ok`. Both tracks used
the worker. Times in the table start at renderer creation.

| MKV track | Index entries | First nonempty cue | Index complete |
| --- | ---: | ---: | ---: |
| First, reloaded from the start | 2,630 | 3.104 s | 10.227 s |
| Second title | 2,896 | 2.538 s | 12.336 s |

On the 55.9 MiB first track, the first 21 entries arrived within 373 ms of
reloading. At **film time 2.163 s**, WebGL2 was drawing cue 0 within its
2.002–2.336 s interval. Only 764 entries had been indexed.

- Disabling at entry 65 aborted the in-flight request, removed the canvas
  and cleared the loading indicator. Both `sup` and `done` showed `cancelled`.
  No further requests started in the 1.3 s before re-enabling the track.
  The reload finished in 9.204 s.
- Seeking from 2.6 s to 174 s cleared the old cue while the index extended
  only to 31.865 s. Disabling and immediately re-enabling left the old
  index at 143 entries. The replacement finished in 9.662 s with one canvas.
- After the first track and again at the final SDR pause, page WASM capacity
  was 1.06 MiB. The bitmap worker measured 60.75 and 64.75 MiB respectively.
  These figures describe linear memory capacity, including reusable space.

### Complex ASS after both PGS tracks

Both passes ran from 22:00.698 to 22:26 at 1080p with `wasm-blend` and a
23.976 fps target. The first pass spent 1.747 s warming the effect during
the blank interval. No preview frame reached the visible canvas.

| Measurement | First pass | Replay |
| --- | ---: | ---: |
| First regular render, subtitle time | 22:12.441 | 22:12.443 |
| Worker renders in the first 2 s of the effect | 43 | 48 |
| Longest gap between canvas draws | 99 ms | 90 ms |
| Draw gaps ≥100 ms | 0 | 0 |
| Canvas draw time P95 | 5.6 ms | 4.4 ms |
| Subtitle draws/s | 21.5 | 21.2 |
| Page animation callbacks/s | 59.8 | 59.9 |

The effect started at 22:12.420. The rates and P95 cover 22:12.5–22:25.5.
The previous near-second stall did not recur, though some draws were more
than one 41.7 ms frame apart. The TV updated video time roughly every
200 ms, so subtitle timestamps cannot establish exact panel timing.

### HDR to SDR

With a 4K HDR10 source, `why=AudioCodecNotSupported` appeared both when
the session reported video transcoding and when it reported video copy.
The UI stayed undimmed during `video=transcode`. With DTS 5.1 selected and
`video=directstream`, UI brightness dropped to 30% and the subtitle canvas
to 50%. Exiting removed dimming. The next 1080p SDR direct play remained
undimmed through pause.

On the 4K MKV, PGS track 20 still showed `sup=waiting` after about 38 s.
Exiting cancelled the request before response headers arrived. This alone
cannot distinguish extraction time from server queuing or network delay.
This run did not cover cold BDMV extraction, changing Auto quality or
cancelling a server connection.

## LG G6 HDR HLS test

On 2026-12-27, both titles that previously triggered video transcoding
played in **4K HDR10 with video copy at the existing 120 Mbps setting**.
The LG OLED65G6 ran client 1.2.2 (IPK SHA-256 prefix `34a6bb8b6ba9`) with
Jellyfin 12.4. The app stayed open between titles. Each playback request
allocated 119.36 Mbps to video and 0.64 Mbps to audio.

| Source video bitrate | DTS 5.1 track | Subtitle track | Playback positions checked in `/Sessions` |
| ---: | ---: | --- | --- |
| 45.16 Mbps | 2 | ASS 0 | 48 and 53 s |
| 65.89 Mbps | 1 | PGS 20 | 16.5, 38.6, 43.4 and 258.8 s |

Both runs showed `hls=selected` and the native player loaded `main.m3u8`.
The TV entered HDR mode on both titles. The overlay showed
`video=directstream`, `range=hdr` and 30% UI brightness. The matching
sessions reported `PlayMethod=Transcode` and `AudioCodecNotSupported`.
In each case `IsVideoDirect=true` and `IsAudioDirect=false` confirmed
that Jellyfin copied the 3840×2160 HEVC video and converted DTS to AAC.

On the second title the worker indexed 3,978 PGS entries in 7.319 s.
The first nonempty cue arrived 47.403 s after renderer creation, including
the wait for subtitle content. Subtitles displayed correctly on the TV.
Server cache state was uncontrolled. The preference was on for both runs,
so they do not isolate the cause of the earlier SDR transcodes.

## LG G6 rapid HDR restart

On 2026-12-27 the LG OLED65G6 ran the revised client 1.2.2 (IPK SHA-256
prefix `da175085f579`) against Jellyfin 12.4. The app stayed open throughout.
**The new HDR stream survived the previous playback's two-second exit timer.**

| Playback | Requested bitrate | Result |
| --- | ---: | --- |
| First HDR10 title, ASS track 0 | 120 Mbps | 4K HEVC video copy, DTS 5.1 converted to AAC |
| Immediate replay of the same title | 140 Mbps | Same video and audio paths, HDR confirmed on the TV |
| Second HDR10 title, PGS track 20 | 120 Mbps | 4K HEVC video copy, DTS 5.1 converted to AAC, HDR and subtitles confirmed on the TV |
| 1080p SDR title, PGS track 6 | — | Direct Play, HDR dimming cleared and stayed off through pause |

The startup adjustment raises lower request budgets to
120 Mbps and preserves higher values from Auto. All three HDR requests
selected `main.m3u8`. The matching sessions reported `IsVideoDirect=true`
and `IsAudioDirect=false`, even though the second title briefly showed
`video=transcode` before the session update.

### Restart timing

Return to the first title's details and immediately start it again. Times
below are relative to leaving fullscreen. The TV sampled HLS state about
every 80 ms and the overlay refreshed more slowly.

| Elapsed | Observation |
| ---: | --- |
| 0.676 s | The player logged a new playback URL. |
| 1.572 s | The native player had selected the HDR branch while the shell still showed `exiting`. |
| 2.092 s | The shell showed `idle` while `hls=selected` and `main.m3u8` remained active. |
| 5.055 s | The video fired `playing`, 4.379 s after the new URL was logged. |
| 5.766 s | The overlay showed `range=hdr`, `video=directstream` and `dim=on`. |

The timer expired while the player was waiting for video to start.
Local tests also cover expiry during the playlist lookup and retry after
startup failure. Neither condition was induced on the TV.

### PGS and SDR checks

On the second HDR title the worker indexed 3,978 entries in 5.983 s.
The first nonempty cue took 67.595 s including the wait for subtitle
content. Server cache state was uncontrolled. On the SDR title the first
cue appeared after 1.397 s and indexing finished after 9.207 s with
2,630 entries. The session reported `DirectPlay` and the overlay showed
`hls=pass`. The UI and subtitle canvas remained undimmed on a second
check while paused at 15.392 s.

## LG G6 PGS startup test

**Test setup for all three comparisons.** LG OLED65G6, Chromium 132,
client 1.2.2, Jellyfin Server and Web 12.4, tested on 2026-12-15.
The bitmap renderer was `libbitsub` 1.11.0. Results describe these tracks
and builds. Server cache state was uncontrolled.

1. Start an MKV with embedded PGS and a known early cue from the beginning.
   On a slow load, look for a visible cue while `done=loading`.
2. In a separate run, seek beyond the partial index. Old text should clear
   until indexing catches up. Disable or switch tracks before completion
   and check that the old track stays off.
3. Let another run finish. Confirm that `done` becomes numeric and the
   subtitles keep advancing.

The 55.9 MiB track had 2,630 entries. The first cue started at film time
2.002 s. These console measurements start at WebGL2 initialization.

| Run | First 21 entries indexed | First cue event | First cue index, zero-based |
| --- | ---: | ---: | ---: |
| Original, run 1 | 0.459 s | 31.303 s | 14 |
| Original, run 2 | 0.456 s | 7.562 s | 9 |
| Progressive rendering | 1.083 s | 2.703 s | 0 |

The viewer saw the opening line around two seconds into playback. The overlay
started 82 ms earlier than the console timer and reported `first=2785ms`
and `done=28407ms`. All three runs used main-thread fallback. The next test
covers worker initialization and memory reuse.

## LG G6 playback-order test

1. In a fresh session, play and replay a complex ASS scene.
2. Restart the app. Play two large PGS tracks in sequence, waiting for
   numeric `done` on each. Check the opening line and `worker=ready`.
3. Without restarting, return to the same ASS scene. Compare both passes
   with step 1. A first-use pause that disappears on replay belongs in the
   [warmup test](#lg-g6-ass-warmup-test).

| Track | Entries | First cue | Final index | Page WASM | Worker WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 2,630 | 2.236 s | 10.151 s | 1.06 MiB | 61.06 MiB |
| Second | 2,896 | 2.694 s | 8.121 s | 1.06 MiB | 66.44 MiB |

WASM values show linear memory capacity. Freed parser allocations can be
reused without shrinking that capacity. In a separate local parser test,
two synthetic tracks of 55.96 and 56.97 MiB used 61.81 MiB sequentially
with disposal and 121.38 MiB with both parsers alive.

A worker-only build retained a 61,216,461-byte SUP download on the page.
Stopping the idle worker barely helped. Releasing the completed download
removed the repeated stalls. The table measures repeat playback of the
1080p ASS animation from 22:12.5 to 22:25.5. Garbage collection samples
cover about 27 seconds including the lead-in.

| Run | Draw gaps ≥100 ms | Draw time P95 | Page callbacks/s | GC sample time |
| --- | ---: | ---: | ---: | ---: |
| Fresh app, ASS only | 0 | 3.5 ms | 59.8 | 2.63 s |
| Main-thread fallback, one PGS then ASS | 61 | 140.8 ms | 20.2 | 10.54 s |
| Worker fix, two PGS then ASS | 66 | 136.7 ms | 18.2 | 10.93 s |
| Same session, idle worker stopped | 72 | 129.4 ms | 18.2 | 10.70 s |
| Same session, retained download released | 1 | 4.1 ms | 59.6 | 2.71 s |
| Worker and download fixes, two PGS then ASS | 1 | 5.2 ms | 59.5 | 2.60 s |

With both fixes, page ArrayBuffer backing storage fell from 60.20 MiB to
1.81 MiB. A separate first-use delay remained on two ASS styles.

## LG G6 ASS warmup test

Start a fresh ASS session in the blank interval before a dense animation.
The test clip was blank from 21:58.000 to 22:12.420. Start around 22:01,
check `warm=` and watch for premature text. Play to 22:26, seek back and
repeat. Keep the same 1080p canvas, fonts, animations and 23.976 fps target.

| Run | Worker renders in first 2 s | Slowest render in first 2 s | Longest draw gap |
| --- | ---: | ---: | ---: |
| Before warmup | 6 | 941.9 ms | 966 ms |
| Initial warmup | 48 | 38.9 ms | 99 ms |
| Initial warmup, replay | 49 | 33.5 ms | 82 ms |
| Listener order probe (`31c6308`) | 3 | 990.1 ms | 1,014 ms |
| Early listener (`6aabb96`) | 46 | 42.6 ms | 99 ms |
| Early listener, replay | 47 | 35.5 ms | 97 ms |

Render counts start at subtitle time 22:12.420. Draw gaps cover the effect
through 22:25.5. Two styles were active among 21 overlapping events 250 ms
into the effect. Opening them with a large WOFF2 font cost about 0.9 s each.

The G6 dispatched worker messages in registration order even with a later
capture listener. The probe disabled warmup (`warm=-`). Registering before
the player restored it (`warm=1914ms`). The first nonempty frames used
subtitle times 22:12.429 and 22:12.426. An isolated worker delivered the
normal render reply while withholding the event list and private frames.
In a separate 15-sample comparison, positions, dimensions, pixel checksums
and change flags matched with and without warmup.
