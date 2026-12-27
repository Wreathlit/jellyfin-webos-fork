# webOS container architecture and maintenance

[Build and install](../README.md#build-and-install) ·
[Playback diagnostics and TV tests](playback-diagnostics.md)

**Decision.** Keep the server-hosted Jellyfin Web interface. The webOS shell
handles discovery, startup and the TV bridge. Modules in the hosted page adapt
playback, remote input and settings. This lets a server update its interface
without a new IPK, but a change to its DOM, player protocol or compiled
scripts can affect the patches. Retest those boundaries after Web upgrades.

## From launch to playback

1. [The discovery service](../services/service.js) broadcasts on UDP 7359
   every 15 seconds and expires results older than 75 seconds. Discovery
   updates can be deltas. A new subscription or expiry sends a snapshot so
   the picker can remove stale cards.
2. [The shell](../frontend/js/index.js) wires the [server picker](../frontend/js/shell/serverList.js)
   to the [connection handler](../frontend/js/shell/connection.js). Each
   attempt verifies server identity, loads the Web manifest and requests
   the injection bundle. Cancellation retires callbacks for that attempt.
3. The [iframe bridge](../frontend/js/shell/handoff.js) waits up to five
   seconds for `webOS.deviceInfo()` before navigating. Navigation starts the
   45-second injection timeout. A late reply can update only the accepted
   document. The bridge checks its origin before injecting scripts. Redirects
   to another origin require validation against the expected server ID.
   Bridge messages must match the authorized frame, origin and document
   token. Navigation or cleanup revokes the old authorization.
4. [`webOS.js`](../frontend/js/webOS.js) exposes `NativeShell`, coordinates
   playback state and initializes the injected modules. Named `runInitStep`
   calls isolate startup failures. Check the console for a failed step if
   one feature disappears while others still work.

## Where to make changes

The [injected modules](../frontend/js/injected/) register with
`window.__JellyfinWebOSPatchRuntime`. The shell loads `webOS.js` last.

| Task | Implementation |
| --- | --- |
| Shared helpers and module registration | [`core/runtime.js`](../frontend/js/injected/core/runtime.js), [URL helpers](../frontend/js/injected/core/urls.js), [stream types](../frontend/js/injected/core/mediaStreams.js) |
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

## Playback decisions

**Bitrate.** The profile raises lower streaming and static ceilings to
120 Mbps. The separate PlaybackInfo adjustment lasts up to 15 seconds
or 16 requests per startup window. A player choice ends the adjustment
for that session. A saved fixed quality also disables it. The saved Auto
flag distinguishes an explicit choice from a bitrate written by bandwidth
detection. Keep subtitle script detection independent of this adjustment.

**Audio and video.** The profile permits HEVC/H.265 copy during audio
conversion only if the codec remains eligible for Direct Play. It removes
known problematic DVD/MPEG claims. Forcing H.264 High 10 on the tested TV
caused a decoder failure and a second playback request. The optional PCM
setting adds `pcm_s16le`, `pcm_s24le`, `pcm_bluray` and `pcm_dvd` only to
existing video Direct Play audio lists. The PCM setting leaves HLS output
profiles unchanged.

**HDR HLS.** When only audio is incompatible and the same-bandwidth variants
offer a single [eligible HDR stream](playback-diagnostics.md#hdr-hls-selection),
the Jellyfin Web 12.4 native player hook passes its URL to the video
element while keeping the master URL in the player. It preserves
the resume time and bitrate budget. If the variant fails to start, the
player retries the master once. Explicit exits cancel pending work even
before the first fullscreen announcement. The previous title's delayed
transition to idle preserves a new lookup and its PlaybackInfo. See the
[G6 results at 120 Mbps](playback-diagnostics.md#lg-g6-hdr-hls-test) and
the [rapid restart trace](playback-diagnostics.md#lg-g6-rapid-hdr-restart).

**Burn-in.** The native `subtitleburnin` mode limits which External
profiles the fork offers. `all` and `allcomplexformats` exclude both ASS/SSA
and PGS. `onlyimageformats` excludes PGS. HLS video profiles allow subtitle
tracks in the manifest.

**Always burn in subtitle on transcoding** can cause a duplicate overlay.
The response patch changes External/Hls subtitles to Encode only if the
source's `TranscodingUrl` sets `alwaysBurnInSubtitleWhenTranscoding` to
`true` or `1` and the server is expected to encode video. Preserve client
rendering on direct and video-copy paths. Never infer the server flag from
a saved preference or invent subtitle URLs.

**HDR and delivery.** A matching codec in an HLS URL alone cannot establish
video copy. The burn-in check predicts copy using request constraints,
including exact signed rotation when a rotation list is present. For UI
dimming, a matching live `/Sessions` result with `IsVideoDirect` takes
precedence over a PlaybackInfo prediction. Match the device, item and source
before applying it. Unknown delivery and video encoding leave dimming off.
Keep a completed next-episode prediction separate until the matching
media session starts. Discard late responses on exit, replay or source
change, including responses for a different version of the same item.

Keep `fetch` and XHR behavior aligned. Check status before reading a
PlaybackInfo response, preserve unrelated requests and handle inspection
errors without interrupting playback. XHR must apply corrections at
`readystatechange` DONE before the player consumes the response.

## Renderer compatibility

- **ASS.** Subscribe at construction of `subtitles-octopus-worker.js`, then
  verify the init message before requesting events. Real-time `wasm-blend`
  with a WOFF2 font and animations enabled can warm a dense group. At
  least eight events must overlap 250 ms into the group. Two advancing
  timestamps before clock correction must fall in a blank interval with
  4–15 seconds of real time left. The worker renders the preview and then
  the blank frame to restore change detection. Consume both replies even
  if the track changes. A seek during this work can wait for the worker.
- **`libbitsub` PGS.** The player hook starts one render loop after two
  timestamps arrive. Withhold the last partial cue until its end is known,
  clear old pixels on a seek beyond the index and restore normal lookup on
  completion. A disposed renderer must never restart. Release only its own
  parser, including after a fallback to the main thread.
- **Worker and download lifetime.** For recognized same-origin hashed
  assets, remove bare `core-js` side-effect imports from the WASM bindings
  and pass the resolved WASM URL. Revoke the temporary module URL on reply,
  retry, error, termination or import timeout. A separate compiled loader
  patch clears the retained PGS download after the consumer takes its byte
  view. Disposing a track aborts its requests, including range retries.
  Guard pending idle callbacks before touching the parser. Preserve VobSub
  and the shared worker. If any required rule matches too few or too many
  times, skip all libbitsub edits for that script.
- **Legacy `libpgs`.** Keep its main-thread and object reuse fixes separate.
  Bundle contents take precedence over filename hints. If a transform
  misses, inspect the actual player constructor, loader assignments and
  worker imports before changing the match. Unknown scripts should load
  unchanged.

## Refactoring sequence

The [G6 HDR HLS test](playback-diagnostics.md#lg-g6-hdr-hls-test) is the
playback baseline. Keep each step independently testable and reversible.

1. **Shared injection list.** The harness and asset checks read the shell's
   manifest. The asset check compares it with the files on disk and derives
   dependencies from module registrations and lookups. A shell test answers
   downloads in reverse order and checks the assembled bundle.
2. **Phase 4, playback and subtitles.** The session owns playback identity
   and the next candidate. Its probe rejects stale replies and retries only
   while the same read is current. Fetch and XHR share this session. A text
   XHR parses PlaybackInfo once, records the original diagnostics and then
   applies any burn-in correction before the player reads the response.
   The script queue transforms a shared HDR HLS and PGS player chunk once.
   A single Worker wrapper dispatches to separate PGS and ASS handlers.
3. **Phase 5, shell and DOM.** The picker reads saved servers once per
   refresh. Each observer batch scans a quality dialog once and keeps the
   80 ms follow-up for late labels. The settings observer checks changed
   subtrees and native quality controls, skipping its own additions.

| Local regression scenario | Before | After |
| --- | ---: | ---: |
| [Eight discovery replies](../tests/unit/shellRuntime.test.js), saved-list reads | 44 | 8 |
| [Two menus and seven labels](../tests/unit/qualityMenuMutations.test.js), immediate menu scans | 9 | 2 |
| [Ten unrelated body updates](../tests/unit/settingsMutations.test.js), settings refreshes | 10 | 0 |

For phase 4, repeat the two-PGS-to-ASS test, rapid HDR restarts, fallback
to the master and the HDR-to-SDR switch. For phase 5, check Auto and fixed
qualities, low-bitrate menus, focus after discovery, cancelled connections
and server switching. Use the G6 to assess responsiveness. DOM and storage
operation counts alone cannot establish a frame rate improvement.

## Change and test checklist

- **New module.** Register it in `injectedScriptUrls` or `injectedStyleUrls`
  in `index.js`. Put providers before consumers and use literal module
  names with `Runtime.define` and `Runtime.get`. The
  [asset check](../tools/check-injected-assets.js) requires injected files
  to be tracked by Git.
- **Shell scripts.** Load them in [index.html](../frontend/index.html)
  before `js/index.js`. The [shell harness](../tests/helpers/shellRuntime.js)
  follows the order of local `js/` scripts in that page.
- **New setting.** Define the default, parsing and display metadata in
  `core/features.js`. Mirror boolean keys in `sanitizeFeatureOverrides()`
  in the shell. The two HDR sliders stay local to the hosted page.
- **Regression tests.** Run `npm test` for asset order, syntax, engine
  baseline, version consistency and unit tests. The
  [runtime harness](../tests/helpers/injectedRuntime.js) provides a
  deterministic clock, DOM and request stubs. Deliver mutation records
  explicitly. Export asynchronous suites as functions or promises so
  [the runner](../tests/run.js) awaits them. The default timeout for an
  asynchronous suite is 30 seconds (`WEBOS_TEST_SUITE_TIMEOUT_MS`).
- **TV checks.** Run `npm run check` and build the IPK. For startup changes,
  test an early, late and missing device callback. For renderer changes,
  repeat the [G6 comparisons](playback-diagnostics.md#lg-g6-pgs-startup-test).
  Check [cancellation, repeated playback and HDR to SDR switching](playback-diagnostics.md#lg-g6-regression-test)
  in one app session to catch stale state across titles.
  Unit tests simulate the player and cannot verify the server's compiled
  bundle or the TV's event ordering.
