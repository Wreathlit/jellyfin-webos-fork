# LG G6 playback tests

[Read the overlay](playback-diagnostics.md) · [Architecture](architecture.md) ·
[Earlier comparisons](#earlier-comparisons)

## Review build on 2026-12-27

**The previous one-second ASS stall did not recur after two large PGS tracks.**
Each ASS pass had one draw gap just over 100 ms near 22:18.8. The TV also
kept HDR10 during DTS conversion and cleared dimming when switching to SDR.

| Test environment | Value |
| --- | --- |
| TV | LG OLED65G6PCA, firmware 43.22.54, webOS SDK 11.2.0 |
| Client | 1.2.2, [`f69ca86`](https://github.com/Wreathlit/jellyfin-webos-fork/commit/f69ca86653b6ac453dde5c39730bfe381feb5e5e), IPK SHA-256 prefix `76088aeef8c3` |
| Server and Web | Jellyfin 12.4 |
| Sequence | Two SDR MKVs with embedded PGS → animated ASS → HDR10 with PGS → SDR → Playback settings |

Keep the app open throughout. Server cache state was uncontrolled. The
timings below describe these tracks and this session.

### Embedded PGS

Start each title from the beginning and wait for a numeric `done`. All
three tracks used the `libbitsub` worker. The player, loader and WASM
bindings each reported `ok`.

| Title in playback order | Indexed entries | First nonempty cue | Full index |
| --- | ---: | ---: | ---: |
| First 1080p SDR | 2,630 | 2.194 s | 11.929 s |
| Second 1080p SDR | 2,896 | 2.431 s | 11.508 s |
| Later 4K HDR10, track 20 | 3,978 | 67.410 s | 6.483 s |

Both timers start at renderer creation. `first` measures a renderer event
and includes the wait for subtitle content. The first two titles produced
cues before indexing ended.
On the HDR title the index finished about a minute before the first cue.
The viewer confirmed display and clearing on the first title and normal
subtitles on the HDR title.

After the second title, the old index and request cleared. The ASS player
had one subtitle canvas and no active PGS load. After both ASS passes the
page's WebAssembly linear memory capacity measured 1.06 MiB. This figure
excludes workers and does not measure total memory use.

### Complex ASS after PGS

Pause near 22:01, before the effect at 22:12.420. Play to 22:26, seek back
and repeat. Both passes started at 22:00.872 with 2,995 ASS events, a
1920×1080 canvas, `wasm-blend`, animations enabled and a 23.976 fps target.
The overlay already showed `warm=1973ms` before sampling began.

| Measurement | First pass | Replay |
| --- | ---: | ---: |
| First regular nonempty render, subtitle time | 22:12.462 | 22:12.445 |
| Worker renders in the first 2 s of the effect | 47 | 48 |
| Slowest worker render in those 2 s | 35.3 ms | 44.4 ms |
| Longest gap between canvas draws | 108 ms | 102 ms |
| Draw gaps ≥100 ms | 1 | 1 |
| Canvas draw time P95 | 4.5 ms | 4.2 ms |
| Subtitle draws/s | 21.9 | 21.6 |
| Page animation callbacks/s | 59.8 | 59.8 |

The draw and page metrics cover 22:12.5–22:25.5. No nonempty canvas draw
preceded the first regular render in either sample. The viewer reported
smooth animation with no obvious early text. The TV exposed
`requestVideoFrameCallback` but delivered no callbacks in either sample.
The measurements cannot establish exact panel timing.

**Watch 22:18.8 on future runs.** The earlier `1e5dbbf` passes peaked at
99 and 90 ms near the same point, with no gaps ≥100 ms. Two passes per
build are insufficient to establish a regression. Repeat this scene with
the same fonts, resolution and playback order before attributing a change.

### HDR HLS and SDR

1. With quality on **Auto**, play the 3840×2160 HEVC Main 10 HDR10 title
   with DTS 5.1 track 1 and PGS track 20. The HLS request allocated
   119.36 Mbps to video and 0.64 Mbps to audio, **120 Mbps total**.
2. Verify `hls=selected`, `main.m3u8` and `video=directstream`. The matching
   session reported `PlayMethod=Transcode` and `AudioCodecNotSupported`.
   `IsVideoDirect=true` and `IsAudioDirect=false` confirmed HEVC copy and
   DTS to AAC conversion. The TV entered HDR mode. UI brightness was 30%
   and the subtitle canvas had a 50% brightness filter.
3. Exit and play a 1080p SDR title for at least ten seconds, then pause.
   Dimming turned off on exit. At idle the PGS index was gone. The SDR
   title stayed undimmed through pause with `video=directplay`, `hls=pass`,
   `subs pgs=no-pgs` and `sup=none`.

### Quality and settings

- **During HDR playback**, open **Quality** twice without choosing a rate.
  Both lists had 17 rows. The client added 120, 100 and 95 Mbps once each,
  retained the native 80 and 60 Mbps rows and kept all 11 lower rates.
- **After SDR playback**, open **Settings → Playback**, leave and re-enter.
  Once the native fields loaded, both network selectors showed Auto and
  one entry each for 120, 100, 95 and 80 Mbps. A single **webOS playback
  fixes** section appeared last. All five switches and two sliders were
  initialized. The legacy PGS controls stayed hidden.

This run left the quality settings unchanged. It did not exercise fixed-rate
selection, cold BDMV extraction, cancellation during indexing, rapid HDR
restart, forced HLS fallback or server switching.

## Earlier comparisons

These observations come from **other builds** of client 1.2.2 on the same
G6 with Jellyfin 12.4. The [original test records](https://github.com/Wreathlit/jellyfin-webos-fork/blob/5f5fdd5e187ff78631612fda2a557d1b2eeebcee/docs/playback-diagnostics.md)
include full timings and worker memory measurements.

### PGS startup and cancellation

On 2026-12-15, the 55.9 MiB track's opening cue began at film time 2.002 s.
With main-thread fallback the original renderer first reached cue 14 or 9
after 31.303 or 7.562 s. Progressive rendering reached cue 0 after 2.703 s.
Those console timers started at WebGL2 initialization. The overlay measured
2.785 s to the first cue and 28.407 s to the full index.

On 2026-12-27, `1e5dbbf` drew cue 0 at film time 2.163 s with 764 of 2,630
entries indexed. Disabling at entry 65 aborted the request, cleared the
canvas and reported `cancelled`. Seeking to 174 s while the index ended at
31.865 s cleared the old cue. Immediate disable and re-enable left a single
canvas and the new index finished in 9.662 s.

### ASS memory and warmup

The 2026-12-15 playback order comparison used the same 13 s effect window.
A worker-only build retained a 61,216,461-byte SUP download on the page.
Releasing it reduced page ArrayBuffer storage from 60.20 to 1.81 MiB.
Garbage collection samples include the lead-in, about 27 s total.

| Replay condition | Draw gaps ≥100 ms | Draw time P95 | Page callbacks/s | GC sample time |
| --- | ---: | ---: | ---: | ---: |
| Fresh app, ASS only | 0 | 3.5 ms | 59.8 | 2.63 s |
| Main-thread fallback after one PGS | 61 | 140.8 ms | 20.2 | 10.54 s |
| Worker fix after two PGS tracks | 66 | 136.7 ms | 18.2 | 10.93 s |
| Same session, idle worker stopped | 72 | 129.4 ms | 18.2 | 10.70 s |
| Same session, retained download released | 1 | 4.1 ms | 59.6 | 2.71 s |
| Worker and download fixes after two tracks | 1 | 5.2 ms | 59.5 | 2.60 s |

A separate first-use stall involved two WOFF2 styles among 21 overlapping
events. The longest draw gap was 966 ms before warmup. The G6 dispatched
worker messages in registration order. A late listener (`31c6308`) missed
warmup and the gap reached 1,014 ms. Registering before the player
(`6aabb96`) restored warmup and reduced the gaps to 99 and 97 ms.

### HDR selection and rapid restart

On 2026-12-27, IPK `34a6bb8b6ba9` copied both 4K HDR10 titles at 120 Mbps
with DTS 5.1 converted to AAC. The 45.16 Mbps source used ASS track 0 and
the 65.89 Mbps source used PGS track 20. Both entered HDR. The preference
was on throughout, so these runs cannot isolate the earlier transcode cause.

With IPK `da175085f579`, the tester returned to the first title's details
page and resumed immediately. Auto requested 120 Mbps initially and 140 Mbps on replay.
The new URL appeared 0.676 s after exit. The player selected HDR at 1.572 s.
The previous session reached idle at 2.092 s while `main.m3u8` remained
active. Playback started at 5.055 s and HDR dimming appeared by 5.766 s.
The second HDR title still copied video at 120 Mbps. Its PGS index finished
in 5.983 s. Switching to SDR cleared dimming through pause.
