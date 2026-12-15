# Transcript exporter

Capture conversations from ChatGPT into a local archive.

## Set up the archive

Use Node.js 22.13 or later, Bun, a userscript manager, and a Linux systemd user session. Run all commands from the repository root.

1. Build the userscript.

   ```sh
   bun install --frozen-lockfile
   bun nx run transcript-exporter:build
   ```

2. Install `dist/transcript-exporter.user.js` from this directory in Tampermonkey or Violentmonkey. Disable manager sync for archive data.
3. Create the receiver token and install the socket-activated service.

   ```sh
   node product/apps/transcript-exporter/scripts/receiver.mjs --init-token
   node product/apps/transcript-exporter/scripts/install-receiver-service.mjs ~/Transcripts
   ```

   Keep the token private. Do not expose the receiver outside loopback.
   Only the user socket is enabled at boot. A queued connection starts Node;
   it exits after 5 seconds without open connections or in-flight requests.
   The socket remains listening. Close active ChatGPT tabs before invoking
   the installer to migrate a previous eager service. The installer preserves
   the archive and token and attempts to restore the previous unit files and
   enable/active states if installation fails.
4. Open ChatGPT. Select **Pair local transcript archive** in the userscript menu and enter the token.
5. Open a conversation. Use **Transcript archive status** to check **Acknowledged this page**. Open the [viewer](../transcript-viewer/README.md) to read the archive.

## Update

Rebuild the userscript and replace the installed script when browser code changes. Remove the previous temporary Firefox extension if installed. Keep the existing script identity and pairing. Stop the receiver after server code changes; the socket starts the updated
server at the next request. Do not stop the socket during normal updates.

```sh
systemctl --user stop transcript-receiver.service
```

To migrate an existing eager installation or update the Node path on NixOS,
close ChatGPT tabs and run (without sudo):

```sh
node product/apps/transcript-exporter/scripts/install-receiver-service.mjs
```

With no directory argument the installer recovers the archive path from
its previous unmodified unit, verifies the loaded unit and directory, and
preserves the token. If the unit has drop-ins/local modifications or no
existing archive, pass the intended existing directory explicitly. A static
service is expected; only the socket is enabled.

To keep Node warm for longer, set a user service drop-in (milliseconds):

```ini
[Service]
Environment=TRANSCRIPT_RECEIVER_IDLE_MS=30000
```

The Live publisher sends unchanged-frame heartbeats every 15 seconds to
preserve the 90-second Live Frame lease. The five-second default allows
Node to exit between isolated heartbeats without changing the client,
archive format or liveness semantics. Actual duty cycle depends on all
tabs, active generation, retry and artifact requests. It is not guaranteed
to reach zero with ChatGPT open. Measure cold delivery latency and churn;
increase the timeout if repeated startup is more expensive than residency.

To revert to the previous eager service implementation, stop and disable the
socket and service, remove only the installer-managed socket unit, restore the
previous receiver checkout and rerun that version's service installer. Keep
the original archive path and pairing token. Do not remove archive data.

## Troubleshoot delivery

Check the service and inspect its logs.

```sh
systemctl --user status transcript-receiver.socket transcript-receiver.service
journalctl --user -u transcript-receiver.service -n 50 --no-pager
```

Use **Transcript archive status** to inspect capture, pending snapshots, and delivery. Rendered text is an ephemeral observation for timeline alignment; the userscript does not copy page CSS or replay page layout. If no ordinary conversation response has been observed, reopen the conversation after generation finishes. Select **Retry pending snapshots** after restoring the receiver. Do not remove the userscript while snapshots are pending.

## Attachment and revision acquisition

The userscript can archive a file of at most 256 KiB when an observed attachment has a matching direct download link in its source message. The receiver accepts up to 16 MiB of automatic attachment data per UTC day. Other attachments remain on demand. The userscript never requests an unobserved provider API.

Revision discovery uses exposed read-only expansion controls. If ChatGPT does not expose such a control, revision coverage remains incomplete.

## Verify

```sh
bun nx run transcript-exporter:verify
```

On an isolated Linux loopback test environment with port 17383 free, also run
`python3 product/apps/transcript-exporter/tests/socket-activation-integration.py`.
This exercises real inherited descriptors across two receiver generations with
a synthetic archive. It does not invoke the systemd user manager.

See [Firefox acceptance](../../../.github/workflows/firefox-runtime.yml) for browser tests. The [acquisition code](src/userscript.mjs) and [receiver](native/receiver.mjs) define runtime behavior.

## Presentation artifacts

Rendered rich blocks are collected only when their literal anchors uniquely match a saved source block. Open the original conversation to collect older artifacts. The receiver validates and stores the inert presentation in the same CAS as attachments. No extra provider requests are issued. The collector keys each block by the SHA-256 identity of its provider message, part position and exact source text, plus the block index. Candidate caching is weakly keyed by the archive-owned snapshot; acknowledged blocks retain only compact keys, not copies of the response text. Rebuild the userscript (0.6.5) to apply this change. Archive and receiver formats are unchanged.

Explicit completed stream messages are queued immediately, even if the transport later closes without a terminal marker. The receiver can also preserve a bounded rendered excerpt after a unique, durably identified user prompt. This evidence has distinct provenance and does not claim provider identity or completion. No provider requests or reloads are issued by the exporter.

The receiver now durably stores distinct bounded rendered tails from the existing authenticated live-frame protocol, even when the provider message identity or network capture is unavailable. The 90-second live lease does not expire these observations. Unverified raw text is separate from provider history; no additional provider request is made. The updated userscript reports the durable receipt or an explicit quota rejection in Transcript archive status. Older userscripts already sending renderedTail work with the new receiver, but do not report this receipt. Rebuild the script for status reporting. The SQLite migration is additive; back up the archive before updating. Reopen an affected conversation to capture its currently rendered text; unavailable history is not fabricated.

Version 0.6.2 extends rendered tails with a validated semantic presentation tree. The transport verifies that text is exactly its deterministic projection; older text-only frames remain supported. The receiver acknowledges whether a structured or text-only observation was stored. Reopen an affected conversation to recapture available formatting. Only safe semantic HTML, allowlisted layout/typography tokens, safe navigation links, and supported static SVG are retained; arbitrary CSS, script, hidden content and composer values remain excluded.

### Acquisition diagnostics and admission (0.6.3)

The page tap observes ordinary Fetch and XMLHttpRequest calls using one GET admission policy. Only the previously supported conversation/history/revision URLs can supply snapshot bodies; the existing Fetch SSE parser remains restricted to its established POST route. Unknown same-origin request metadata is counted, with bounded redacted route shapes and coarse MIME categories, but their bodies, query values, headers and request data are never inspected. XHR SSE is reported as unsupported, not treated as a completed message. No provider API requests, credentials, iframe probing or hidden bootstrap extraction are added.

Network diagnostics separate hook installation/replacement, Resource Timing before/after installation, request classification, transport/response/scope/body/budget rejection and captured responses. Resource Timing is bounded and may be incomplete; a request before installation or a changed route shape is evidence, not proof of a conversation endpoint. No native request observed does not prove that no request occurred. Schema recognition uses the same decoder as history assembly and precedes replacement of the current initial epoch. An unrecognized JSON shape cannot erase an admitted epoch.

A fixed, bounded acquisition-status contract is attached to the current live frame. Native admission/assembly is route-scoped; request counters and outbox counts are current-page diagnostics, not per-conversation proof. The existing provider outbox is replayable after a Receiver restart and removes snapshots only after a matching durable receipt. The Receiver generates its rendered admission status inside the SQLite transaction: persisted, not observed, or rejected (budget). A 200 response or a connected live lease alone is not proof of durable coverage. Unknown/forged diagnostic fields cannot create archive messages or claim persistence. The protocol is additive and does not change SQLite schema 8. Older clients remain supported.

A captured rendered tail is durable only after a matching Receiver admission. If the receiver is unreachable, the current tail is retried; a browser crash/close or non-monotonic change before acknowledgement can still lose an unpersisted rendered version. Durable provider snapshots are queued independently. Storage quotas refuse new observations explicitly; existing evidence is not silently evicted. These are explicit limits, not completeness guarantees. If the tap is late or unavailable, reopen the original page using the normal browser UI; if an unsupported schema is observed, its sanitized diagnostic can guide an evidence-based adapter update. Do not delete the local archive to recover. The currently failing authenticated ChatGPT transport/route has not been identified by the synthetic fixtures.

### Native conversation tree acquisition (0.6.4)

The published Hansard Browser 0.8.0.0 extension (Chrome Web Store ID oomaaocfbpeljjedgjdclolbdgihpdgd, inspected provider module SHA-256 ee4fb8e493965a20b54c1d1e0d866de8d5c4e2f5c7bda58a4674388a22a62416) uses the singular GET detail route /backend-api/conversation/{uuid} and the mapping/current_node response shape. The previous allowlist admitted only the plural paginated detail route. Both known contracts now feed the same schema admission, outbox, storage and Viewer. No Hansard code is redistributed; the implementation is independent. The provider documentation is at https://www.hansard.dev/imports/browser-capture/ .

A tree is admitted only for the exact current conversation and with no query parameters. Validate the root, reciprocal edges, reachability, uniqueness and selected path; do not infer branch order from timestamps. Preserve visible alternative leaf suffixes using the existing revision navigation model (anchors designate the selected branch at divergence, not identity equality). The graph provides visible parent identities. Hidden messages and opaque metadata remain excluded; legacy channel-less assistant text is accepted only when explicitly public and terminal-completed. A tree whose active turn is explicitly generating is deferred without replacing a prior admitted epoch. The tree node count and branch expansion are bounded (50,000 nodes, 200,000 alternate-edge traversals, existing 20 MiB response budget). Oversized or malformed data is rejected rather than falsely declared complete. Mixed tree and page history cannot create a single epoch; a late history page cannot corrupt a tree observation.

The existing passive, signed-in page observation boundary is unchanged: no session token lookup, credential capture, automatic full-account scan, new host permissions or extra API request. The authenticated user session still needs to issue an ordinary detail request (e.g. when opening a conversation). If none is observed, the structured DOM fallback remains usable. The exact provider behavior on the user's authenticated Firefox session is not verified by the synthetic fixture. Hansard's broader background scan/retry scheduler is a separate design opportunity, not a feature claimed here.
