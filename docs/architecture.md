# Architecture and maintenance

[Build and install](../README.md#build-and-install) ·
[Playback diagnostics](playback-diagnostics.md) · [G6 tests](g6-playback-tests.md)

The IPK contains a webOS shell and a discovery service. The server supplies
Jellyfin Web. The shell injects playback, settings and remote control modules
into that page. A Web upgrade can change the DOM, compiled scripts or worker
protocol without changing the IPK. Recheck those interfaces after upgrades.

## Launch and injection

1. [Discovery](../services/service.js) broadcasts on UDP 7359 every 15 s.
   Replies expire after 75 s. New subscriptions and expiry send snapshots.
   The [picker](../frontend/js/shell/serverList.js) also accepts deltas and
   ignores late verification replies after removal, address changes or
   unsubscribe.
2. [Connection](../frontend/js/shell/connection.js) checks server identity,
   loads the Web manifest and requests the bundle. Cancelling retires the
   attempt's callbacks and refreshes the picker if saved servers changed.
3. [Handoff](../frontend/js/shell/handoff.js) waits up to 5 s for device
   information. Navigation starts the 45 s injection timeout. A late reply
   can update only the accepted document. Cross-origin redirects require
   server ID validation. Bridge messages must match the frame, origin and
   document token. Navigation or cleanup revokes authorization.
4. [`index.js`](../frontend/js/index.js) defines `injectedScriptUrls` and
   `injectedStyleUrls`. The app, [test harness](../tests/helpers/injectedRuntime.js)
   and [asset check](../tools/check-injected-assets.js) share these lists.
   [`core/runtime.js`](../frontend/js/injected/core/runtime.js) registers
   `window.__JellyfinWebOSPatchRuntime` first. [`webOS.js`](../frontend/js/webOS.js)
   loads last, exposes `NativeShell` and runs each initialization step
   separately. Check the console for a failed `runInitStep`.

## Module map

| Task | Implementation |
| --- | --- |
| Shared helpers | [URL helpers](../frontend/js/injected/core/urls.js), [stream types](../frontend/js/injected/core/mediaStreams.js) |
| Playback settings | [Feature definitions](../frontend/js/injected/core/features.js), [settings DOM](../frontend/js/injected/ui/settingsInjection.js), [CSS](../frontend/css/webOS.css) |
| Remote input and navigation | [First click](../frontend/js/injected/ui/pointerFirstClick.js), [header position](../frontend/js/injected/ui/headerPin.js), Pause compatibility in `webOS.js` |
| Bitrate and capabilities | [Quality menu](../frontend/js/injected/ui/qualityMenu.js), [device profiles](../frontend/js/injected/playback/profilePatches.js) |
| Playback lifetime | [Active item, source and prefetch](../frontend/js/injected/playback/sessionState.js), [Sessions probes and response ordering](../frontend/js/injected/playback/sessionProbe.js) |
| Requests and diagnostics | [Fetch and XHR hooks](../frontend/js/injected/playback/networkHooks.js), [PlaybackInfo summary](../frontend/js/injected/playback/playbackInfoSummary.js), [subtitle request timing](../frontend/js/injected/diagnostics/subtitleFetch.js) |
| Delivery and burn-in | [HDR and video decisions](../frontend/js/injected/playback/hdrDecisions.js), [PlaybackInfo transforms](../frontend/js/injected/playback/playbackInfoPatches.js) |
| Native HDR HLS playback | [Player hook and fallback](../frontend/js/injected/playback/hdrHls.js), [variant selection](../frontend/js/injected/playback/hdrHlsPlaylist.js) |
| Player scripts and workers | [Inspection queue](../frontend/js/injected/subtitles/scriptLoader.js), [script transforms and ASS clock](../frontend/js/injected/subtitles/scriptPatches.js), [shared Worker hooks](../frontend/js/injected/subtitles/runtime.js) |
| Subtitle rendering | [PGS and libbitsub](../frontend/js/injected/subtitles/pgsRuntime.js), [ASS worker state](../frontend/js/injected/subtitles/assRuntime.js), [ASS warmup](../frontend/js/injected/subtitles/assWarmup.js) |
| TV measurements | [Diagnostics overlay](../frontend/js/injected/diagnostics/overlay.js) reads snapshots from `webOS.js` and the subtitle runtime. |

## Playback and delivery

**Session ownership.** Keep one current PlaybackInfo request and at most
one candidate for the next item or version. Request identity distinguishes
replays of the same URL. A completed prediction can survive exit until
selection confirms the next title. Discard it if another title wins.
An explicit exit cancels outstanding work, even before fullscreen. A delayed
exit timer from the old title must preserve the new lookup.

**Request ordering.** Fetch and XHR share the session. Check response status,
parse a text PlaybackInfo response once and capture its original diagnostics
before any rewrite. Apply XHR corrections at `readystatechange` DONE before
the player consumes the response. Pass unrelated requests through and let
playback continue if inspection fails.

**Video delivery.** A codec match alone cannot confirm copy. Require the
current item when known and reject conflicting device or source IDs from
`/Sessions`. Ignore stale reads, including those for another version of the
same item. A boolean `IsVideoDirect` or a string `true` or `false` overrides
the prediction. With only `PlayMethod=Transcode` and an absent or malformed
flag, keep the remaining probes scheduled.

**Bitrate and codecs.** Raise lower profile ceilings to 120 Mbps. The
PlaybackInfo startup adjustment ends after 15 s, 16 requests or a quality
choice, whichever comes first. A saved fixed rate on either network disables
it. Auto can retain a number from bandwidth detection. Keep subtitle script
detection independent of bitrate changes.

Allow HEVC copy during audio conversion only when eligible for Direct Play.
Keep problematic DVD/MPEG claims out of the profile. Forcing H.264 High 10
on the G6 caused decoder failure and a second request. The PCM option adds
`pcm_s16le`, `pcm_s24le`, `pcm_bluray` and `pcm_dvd` only to existing video
Direct Play audio lists.

**HDR HLS.** For [eligible streams](playback-diagnostics.md#hdr-hls-selection),
pass the preferred same-origin variant to the native video element. Keep
the master URL in the player and preserve resume time and bitrate. Leave
adaptive ladders and ambiguous playlists alone. Retry the master once on
startup failure. Test [rapid restarts](g6-playback-tests.md#hdr-selection-and-rapid-restart)
across the previous session's two-second exit timer.

**Burn-in.** Respect `subtitleburnin`. Both `all` and `allcomplexformats`
exclude External ASS/SSA and PGS, while `onlyimageformats` excludes PGS.
The duplicate subtitle fix changes External/Hls to Encode only when the
source `TranscodingUrl` sets `alwaysBurnInSubtitleWhenTranscoding` to `true`
or `1` and video encoding is expected. Check request constraints, including
signed rotation. Preserve client subtitles on video copy and Direct Play.
Never infer this flag from saved preferences or synthesize subtitle URLs.

## Subtitle lifecycle

The script queue transforms a shared HLS and PGS chunk once. One Worker
wrapper dispatches to separate ASS and PGS handlers. Inspect real bundle
contents before changing a rule. Leave unknown scripts untouched.

- **ASS.** Listen when constructing `subtitles-octopus-worker.js`, before the
  player registers its listener. Verify the init message. Warmup requires
  real-time `wasm-blend`, animations, a WOFF2 font and at least eight events
  overlapping 250 ms into the group. Wait for two advancing timestamps in a
  blank interval with 4–15 s remaining. Render the preview, then a blank
  frame to restore change detection. Consume both private replies even on
  track changes. A seek can wait for the worker.
- **Progressive PGS.** Start one render loop after two timestamps. Withhold
  the last partial cue until its end is known. Clear pixels on seeks beyond
  the index. A matching renderer may start before `updateMediaSession`.
  Keep its progress and request timing, clearing stale diagnostics when the
  item or version changes.
- **Worker and download lifetime.** For recognized `libbitsub` assets, patch
  the WASM bindings to remove bare `core-js` imports and resolve the WASM URL.
  Revoke temporary module URLs on completion, failure, retry, termination or
  timeout. Release the completed download after the consumer takes its byte
  view. Disposal aborts range retries and releases only that renderer's
  parser. Guard deferred callbacks against restarting it. Preserve VobSub
  and the shared worker.
- **Compatibility.** If required match counts differ, skip all `libbitsub`
  edits for that script. Bundle contents override filename hints. Restore
  legacy `libpgs` controls when inspection rules out a provisional match.

## Changing the client

- **Modules.** Add injected files to Git and the shell lists. Place providers
  before consumers and use literal names with `Runtime.define` and `Runtime.get`.
  Load shell files in [index.html](../frontend/index.html) before `js/index.js`.
  The [shell harness](../tests/helpers/shellRuntime.js) follows that order.
- **Settings.** Define defaults and labels in `core/features.js`. Mirror
  boolean keys in `sanitizeFeatureOverrides()` in the shell. The two HDR
  sliders stay local to the hosted page. Prefer visible settings pages over
  cached copies. Recheck reused action sheets and keep the 80 ms follow-up
  for late quality labels.
- **Local tests.** Run `npm run check` and `npm test`. The runtime harness
  supplies a clock, DOM and request stubs. Deliver mutation records explicitly.
  Export asynchronous suites as functions or promises for [the runner](../tests/run.js).
  Its default timeout is 30 s per async suite (`WEBOS_TEST_SUITE_TIMEOUT_MS`).
- **TV tests.** [Build the IPK](../README.md#build-and-install) and repeat
  the [G6 sequence](g6-playback-tests.md). For shell changes, check early,
  late and missing device callbacks, discovery focus, cancellation and
  server switching. For playback changes, also test fixed quality, low-rate
  menus and HLS fallback. Unit tests cannot verify the server's compiled
  player or the TV's event ordering.

These local comparisons count operations in simulated scenarios. Use the TV
to measure responsiveness.

| Local regression scenario | Before | After |
| --- | ---: | ---: |
| [Eight discovery replies](../tests/unit/shellRuntime.test.js), saved-list reads | 44 | 8 |
| [Two menus and seven labels](../tests/unit/qualityMenuMutations.test.js), immediate menu scans | 9 | 2 |
| [Ten unrelated body updates](../tests/unit/settingsMutations.test.js), settings refreshes | 10 | 0 |
