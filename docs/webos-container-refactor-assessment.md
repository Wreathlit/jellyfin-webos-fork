# webOS Container Refactor Assessment

This note records the now-started behavior-preserving module refactor and the
current decision to keep deferring a full Jellyfin client rewrite.

It is intentionally a planning and tracking document. The accepted work is the
incremental injected-runtime split; it does not mean a new standalone client has
been accepted for implementation.

## Current Shape

The app is already a Jellyfin Web container:

- `frontend/index.html` owns the local webOS shell page.
- `frontend/js/index.js` handles server selection, discovery, iframe handoff,
  webOS device info, and injection of local assets into the hosted Jellyfin Web
  page.
- `frontend/js/webOS.js` (~3,200 lines, down from ~7,080) is the injected
  `NativeShell` / `AppHost` coordinator. It owns AppHost bridging, playback
  lifecycle state tracking, PlaybackInfo and `/Sessions` fetch/XHR interception,
  HDR UI dimming arbitration and its correction window, burned-in subtitle
  delivery correction, subtitle fetch diagnostics, and Pause key compatibility.

  Extracted modules under `frontend/js/injected/`:
  - `core/runtime.js` (module namespace + shared DOM/timing helpers),
    `core/urls.js` (URL/query helpers), `core/features.js` (feature registry
    driving load/save/broadcast and settings UI), `core/mediaStreams.js`
    (stream classification);
  - `playback/profilePatches.js` (device profile transforms),
    `playback/hdrDecisions.js` (HDR/Dolby Vision, video-delivery, and rotation
    copy-gating decisions), `playback/playbackInfoPatches.js` (PlaybackInfo
    bitrate and subtitle-delivery transforms);
  - `subtitles/scriptPatches.js` (ASS/PGS script transformations, `libbitsub`
    detection, the PGS constructor hook, and `subtitles.assTimeSync` clock
    evaluation), `subtitles/assWarmup.js` (ASS event timing and offscreen
    warmup during empty intervals) and
    `subtitles/runtime.js` (script interception queue, ASS worker hooks,
    monotonic media time, `libbitsub` backend selection and progressive PGS
    rendering, and legacy `libpgs` guards/counters);
  - `ui/pointerFirstClick.js` (pointer direct activation),
    `ui/headerPin.js` (header pinning + observer), `ui/qualityMenu.js` (action-
    sheet quality menu + native select patching), `ui/settingsInjection.js`
    (Playback Settings DOM injection, registry-driven checkboxes, HDR sliders,
    route hooks);
  - `diagnostics/overlay.js` (on-screen diagnostics HUD driven by a read-only
    snapshot callback).
- `frontend/css/webOS.css` contains local CSS fixes for TV layout, HDR UI
  brightness, and subtitle overlays.
- `services/service.js` provides Jellyfin UDP discovery.

The largest maintenance risk is not the shell itself. The risk is that many
independent runtime patches still depend on Jellyfin Web internals that can
move between upstream releases, even after the first pure-decision modules were
split out of the main injected script.

## Refactor Direction

If this is pursued, the target should be a rewritten webOS container and patch
framework, not a rewritten Jellyfin client.

The recommended direction is still to load the server-hosted Jellyfin Web UI in
an iframe, then inject a local compatibility layer. The difference is that the
compatibility layer should be modular and lifecycle-driven.

Suggested modules:

- `shell`: server list, auto discovery, iframe handoff, redirect/origin checks,
  webOS device info, and local persistence.
- `bridge`: AppHost implementation, postMessage protocol, and feature override
  synchronization.
- `playback-core`: playback state machine, current item/mediaSource tracking,
  PlaybackInfo request context, and playback-start fallback windows.
- `network-patches`: fetch/XHR hooks, bitrate enforcement, device profile
  patches, subtitle profile reporting, and delivery diagnostics.
- `ui-patches`: quality menu injection, settings injection, pointer/focus
  behavior, and header/focus fixes.
- `hdr`: HDR/Dolby Vision detection, UI dimming, subtitle brightness and
  opacity, PlaybackInfo/metadata/UI text fallback.
- `subtitle`: ASS timing fix, ASS render-ahead control, PGS renderer patches,
  and subtitle diagnostics.
- `diagnostics`: overlay, counters, feature state, and recent PlaybackInfo /
  subtitle delivery summaries.

The first implementation step should be behavior-preserving extraction, not a
new feature pass. Existing storage keys and feature defaults should remain
compatible so real-device testing is comparable.

## What Refactoring Would Improve

A container rewrite or module extraction can improve:

- patch ownership and reviewability;
- ability to enable, disable, and diagnose each workaround independently;
- resilience when Jellyfin Web changes a route, menu, bundle, renderer class, or
  request shape;
- merge conflict size when upstream webOS app changes;
- clearer separation between core playback request patches and optional UI
  injection.

It will not by itself remove all upstream compatibility cost. As long as this
app uses server-hosted Jellyfin Web, patches that touch menus, renderer scripts,
subtitle workers, or Jellyfin Web playback state will remain version-sensitive.

## Bitrate Handling Finding

The current bitrate issue should not be treated as a reason to rewrite the
whole container.

Jellyfin Web mainly generates the quality menu client-side from static bitrate
configurations and current media information. The server does not primarily
"send down" the displayed bitrate menu. The server decides DirectPlay,
DirectStream, or Transcode from PlaybackInfo inputs, including:

- `MaxStreamingBitrate` / `maxStreamingBitrate`;
- the posted device profile;
- `DeviceProfile.MaxStreamingBitrate`;
- `DeviceProfile.MaxStaticBitrate`;
- media source bitrate and stream compatibility;
- user/server remote bitrate limits when the server classifies the client as
  remote.

For the current intended LAN scenario, the existing core approach is mostly
sound:

- force PlaybackInfo query/body max bitrate;
- raise device profile streaming and static bitrate caps;
- keep this active during startup, before normal `PLAYING` state is reached.

The quality menu DOM injection should be considered auxiliary UI only. It is
not a reliable core playback control because it depends on upstream action-sheet
DOM shape and timing.

## Recommended Near-Term Bitrate Improvement

Do a small migration only if bitrate failures continue:

- add one local webOS max playback bitrate setting, defaulting to the highest
  known local option;
- use that value as the single source for PlaybackInfo URL/body/profile patches;
- optionally synchronize Jellyfin Web local settings such as the Video LAN and
  Video remote max bitrate keys so upstream code starts from the desired value;
- consider disabling automatic bitrate detection for Video in this webOS LAN
  profile if real-device traces show it writes lower values back;
- keep quality menu injection as display enhancement, not as the playback
  authority.

This is much smaller than a container rewrite and directly targets the observed
failure mode.

## PGS startup on Jellyfin Web 12.4

The [LG G6 test](../README.md#lg-g6-pgs-startup-test) on 2026-12-15 showed
why subtitle delivery and rendering need separate diagnostics. With a large
embedded PGS track, the original player had 21 entries indexed within half a
second of WebGL2 initialization in both completed runs. The first cue events
arrived 31.303 and 7.562 seconds after initialization. In the patched run,
the viewer saw cue 0 at its expected film time, about two seconds in. The
first nonempty cue event preceded completion of the index by 25.622 seconds.

The fix fits the existing module split.

- [`scriptPatches.js`](../frontend/js/injected/subtitles/scriptPatches.js)
  recognizes the Jellyfin Web player code and wraps construction of its
  `PgsRenderer` instance. For that player, the runtime also inspects the
  same-origin vendor chunk. A targeted rewrite drops the extra reference
  to the complete PGS download in the range loader's last result. The
  loader checks for disposal after awaiting the shared worker, before it
  sends `beginPgs`. The separate WASM glue patch recognizes the server's
  wasm-bindgen exports and removes bare `core-js` side-effect imports.
- [`runtime.js`](../frontend/js/injected/subtitles/runtime.js) checks the
  streaming interface and starts the existing frame loop once two timestamps
  are available. The partial lookup excludes the open-ended last cue and
  clears stale pixels after a seek beyond the index. The final index restores
  normal lookup. The loop guard handles load completion and track disposal.
  The worker hook intercepts the shared `libbitsub` initialization handshake
  for same-origin hashed assets. It resolves the WASM URL against the
  document base, passes the corrected module URL to the worker and revokes
  it on completion, cancellation or timeout.
  PGS disposal releases the specific parser even before its first index
  or after a range failure sends the retry to the main thread. Deferred
  setup, retry parsing and prefetch steps skip disposed renderers.
  Other sessions, including VobSub, can continue using the shared worker.
- [`overlay.js`](../frontend/js/injected/diagnostics/overlay.js) reads
  `libbitsubPgsLoad` from the subtitle snapshot. The `indexed`, `first` and
  `done` fields distinguish parsing progress, the first nonempty cue and
  index completion. The `worker` field reports the renderer's own state.
  The existing `sup=` field reports the subtitle request.

When updating Jellyfin Web, check the player constructor and the renderer's
`indexed` event, lookup and frame-loop lifecycle against the new build.
[`libbitsubPgs.test.js`](../tests/unit/libbitsubPgs.test.js) exercises the
injected hook with a simulated renderer.
[`libbitsubWorker.test.js`](../tests/unit/libbitsubWorker.test.js) covers
module loading, URL lifetime, failure and cancellation. Repeat the
[G6 playback-order test](../README.md#lg-g6-playback-order-test) to verify
the actual bundle still matches, the first cue appears on screen and
subsequent ASS animations remain responsive.

## When To Reconsider The Larger Refactor

Revisit the container/module refactor if any of these become true. Status as of
the 2026-08 review, which is the point of writing them down:

- **Met, and substantially mitigated.** `frontend/js/webOS.js` crossed 7,000 lines
  with ~218 top-level mutable variables across ten unrelated subsystems. The
  incremental extraction pass has now split UI patches, subtitle runtime, and
  the diagnostics overlay into dedicated modules, trimming `webOS.js` by ~55%
  (to ~3,200 lines) while keeping playback lifecycle and HDR/PlaybackInfo state
  cohesively together.
- **Met, and since fixed.** Settings/menu injection and playback request patches
  keep interfering with each other — the bitrate-force window doubled as the
  "playback is starting" signal the subtitle script interceptor read, so a
  quality pick silently changed subtitle patch behaviour. The two signals are
  separate now, and `ui/qualityMenu.js`, `ui/settingsInjection.js`, and
  `subtitles/runtime.js` communicate only through explicit callbacks.
- Not met. Upstream Jellyfin Web changes repeatedly break the same class of
  patches.
- **Updated 2026-12-15.** PGS now has two backend-specific paths. Content
  detection keeps the legacy `libpgs` timing and object-reuse fixes separate
  from progressive `libbitsub` startup. Both fit the existing subtitle modules.
- **Met, and since addressed.** Diagnostics need structured state from several
  independent patches — `diagnostics/overlay.js` now consumes a single read-only
  snapshot callback (`getDiagnosticsSnapshot()` + `subtitles.runtime.getDiagnostics()`)
  instead of reaching across dozens of top-level mutable globals.
- Not met. The app needs to support non-LAN scenarios with different bitrate
  policies.

The extraction seam established earlier now covers both pure decision modules
and isolated runtime subsystems (`ui/*`, `subtitles/runtime.js`,
`diagnostics/overlay.js`). If further splitting is ever warranted, the next
candidate would be an explicit HDR/delivery arbitrator module; for now, keeping
playback lifecycle, PlaybackInfo interception, and HDR arbitration together in
`webOS.js` avoids over-fragmentation.

## Current Decision

The large client rewrite is still out of scope, but the behavior-preserving
module refactor has started. The first accepted direction is to keep the hosted
Jellyfin Web iframe and split the injected compatibility layer into ordered
runtime modules, written to the platform baseline (Chromium 68 / ES2018; see
"Platform baseline" in README.md, enforced by `npm run check:baseline`).

Current migration constraints:

- preserve existing storage keys and feature defaults;
- keep `frontend/js/webOS.js` behavior available while pure logic and registries
  are extracted;
- avoid changing ASS/PGS renderer behavior during early infrastructure stages;
- add low-cost Node checks for injected asset manifests and pure decision
  logic before moving larger runtime hooks.

Completed migration steps:

- `frontend/js/injected/core/runtime.js` provides the private injected module
  namespace plus shared DOM and rate-tracking utilities.
- `frontend/js/injected/core/urls.js` owns shared URL pathname and query
  parameter helpers.
- `frontend/js/injected/core/features.js` owns boolean feature metadata, numeric
  setting metadata for HDR UI brightness / subtitle opacity, and stored value
  parsers, driving persistence, override broadcast, and settings UI rendering.
- `frontend/js/injected/core/mediaStreams.js` owns shared video/subtitle stream
  type classification.
- `frontend/js/injected/playback/profilePatches.js` owns the pure device profile
  compatibility transform, with focused Node coverage for bitrate, video
  capability, subtitle delivery, audio-transcode video-copy, and LPCM behavior.
- `frontend/js/injected/playback/hdrDecisions.js` owns pure HDR/Dolby Vision,
  video-delivery, and video rotation copy-gating classification, with focused
  Node coverage for metadata, media-source selection, PlaybackInfo payloads,
  rotation checks, and copied/direct playback eligibility.
- `frontend/js/injected/playback/playbackInfoPatches.js` owns pure
  PlaybackInfo URL/body max-bitrate patching and nested device-profile body
  traversal, while `webOS.js` keeps fetch/XHR interception, playback-start force
  windows, and diagnostic side effects.
- `frontend/js/injected/subtitles/scriptPatches.js` owns pure ASS/PGS renderer
  script text replacement, `libbitsub` detection and player integration, and
  `subtitles.assTimeSync` clock-sample evaluation.
- `frontend/js/injected/subtitles/assWarmup.js` selects blank intervals
  before dense events, sends private render requests to the ASS worker
  and consumes only its own offscreen results. It checks the original
  timestamps before clock correction and the video's playback state.
  The constructor hook registers the listener on matching Octopus workers
  before the player subscribes. The initialization message determines
  whether to keep that listener. Track replacement stops scheduling and
  drains queued replies. Termination removes the listener immediately.
- `frontend/js/injected/subtitles/runtime.js` owns script interception queueing,
  ASS worker interception, monotonic media time clamping, `libbitsub` backend
  latching and progressive PGS startup, and legacy `libpgs` runtime guards/counters.
- `frontend/js/injected/ui/pointerFirstClick.js`, `ui/headerPin.js`,
  `ui/qualityMenu.js`, and `ui/settingsInjection.js` own the independent UI
  patches, route hooks, and DOM observers.
- `frontend/js/injected/diagnostics/overlay.js` owns the on-screen playback
  diagnostics HUD driven by a read-only snapshot callback.

Continue to prefer narrow behavior-preserving changes. Only reconsider a full
client rewrite if the iframe-based patch model itself becomes the blocker.

Useful failure classification:

- `ContainerBitrateExceedsLimit` or similar bitrate-limit reasons mean the
  requested/profile bitrate is still too low or was overridden.
- `RemoteClientBitrateLimit` with `IsInLocalNetwork: False` means the server
  network configuration is misclassifying the TV as remote.
- codec/container/audio/subtitle transcode reasons are not fixed by adding more
  bitrate menu options.
- missing 95/100/120 Mbps text in the menu is not important if PlaybackInfo
  still results in DirectPlay.

## References Checked

- Jellyfin Web `qualityOptions.js`
- Jellyfin Web `playbackmanager.js`
- Jellyfin Web `appSettings.js`
- Jellyfin server `MediaInfoController.cs`
- Jellyfin server `MediaInfoHelper.cs`
- Jellyfin documentation: Transcoding, Bitrate and Resolution
- Jellyfin PRs: jellyfin-web#6071 and jellyfin#12644
