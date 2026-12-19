# Desktop guest mirror v1 (candidate; not a release)

**Mobile transport:** the existing ox-browser-v1 paired WebSocket. No new listening CDP port. The existing relay supplies peer/principal/role, not fields in the phone request. Local device browser grant must be control for this first version. Ordinary Chrome commands retain their existing wire format. A desktop guest target is encoded as a UUID (without the shell's "browser:" prefix).

Requests are validated in embedded-mirror.mjs. All requests have type=request, id and action. Lists use mirrorList → {tabs:[{target,title,origin}]}. Other calls include target and phone-generated view.

- mirrorOpen(width,height): current device viewport in CSS pixels. A fresh view gets a full state; do not reload or clone the original guest.
- mirrorSync(epoch,rev): return a delta, a full state on a gap, or unchanged. Do not block gestures waiting on an outstanding long poll. A desktop change may notify the active phone with {type:"mirrorDirty",view}; it carries no page content. Coalesce before sending. Disconnect/revocation tears down subscriptions.
- mirrorAct(epoch,rev,ref,op): click, fill(text), tap(frame,x,y), drag(frame,x,y,toX,toY). Raster coordinates are normalized to the displayed region, not to the phone. Reject a stale action, never replay input; phone reads state again afterwards.
- mirrorClose(): release that view; also release on disconnect. Restore any device-metrics override only if still owned by that view.

Responses: {kind:"full"|"delta"|"unchanged",epoch,rev,base?,nodes?,remove?,order?}. Full has nodes in reading order. Delta contains changed/new nodes; remove lists obsolete refs; optional order replaces reading order. base is the revision to which the delta applies. epoch changes on document replacement. Node: {ref,kind:"text"|"heading"|"button"|"link"|"input"|"image"|"raster",text?,frame?,image?,width?,height?}. A raster/image update is a bounded JPEG/WebP data URI inside this authorized channel, not an arbitrary URL for the phone to fetch. Full-page fallback is one raster node. Phone scroll is local except explicit gestures on a raster region. Static pages send no repeated frames. Desktop and phone must bound single messages below the relay limit.

**Local integration:** the browser agent driver takes a local authenticated bridge with call({peer,principal,role}, request), release(peer,view) and optional subscribe(onDirty). Desktop must check a dedicated connector identity (not a self-declared principal on the normal employee pipe), bind a real guest to that view, check stale references and undo transient emulation on release. Missing bridge means unsupported, not fake data.

**Employee debugging is a separate API, not a phone gesture.** Agents need direct access to CDP commands, results and subscribed events for authorized browser targets, including performance/layout diagnostics, so they can improve the renderer without a new mobile action for each investigation. Do not forward an anonymous instance-wide debugger or silently attach to other profiles from this phone relay.

The desktop candidate (`86a7667`) registers `browser.cdp.send`,
`browser.cdp.subscribe`, `browser.cdp.poll` and `browser.cdp.unsubscribe`.
For example: subscribe with the authorized **desktop** tab id, domains
`["DOM","Performance"]` and events `["*"]`; run `DOM.getDocument` with
`{depth:-1}` before watching DOM edits. Poll with the returned subscriptionId
and advance afterSeq to nextSeq. A poll also carries mirrorStats, including
bytes and render/capture time. Read `Performance.getMetrics` on the same tab.
Unsubscribe on exit. The phone closing its view does not unsubscribe the agent.

Regression: run `node --test mobile/embedded-mirror.test.mjs mobile/browser.test.mjs`.
Integration: `node mobile/mirror-cdp.integration.cjs <desktop-source-directory> --relay`
creates a throwaway Electron profile and fixture and exercises a real Hub
login, ticket, WebSocket relay, Connector, SDK and guest on loopback. It
never attaches to the operator's running desktop. Use `--usb <home-LAN-IP>`
instead of `--relay` for the handset. The latter hardware test requires the
separate viewerQa and viewerQaAndroidTest APKs installed on the authorized
USB test handset on that Wi-Fi. It pairs an in-memory QA session to a
short-lived fixture Hub; it does not use or log real pairing credentials.
