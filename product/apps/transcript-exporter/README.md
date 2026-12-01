# Transcript Exporter

A Firefox extension for local, portable conversation snapshots. JSON is the canonical format; HTML is an inert projection. No private API requests are issued by the extension.

## Automatic archive (userscript preview)

Build from the repository root:

    bun nx run transcript-exporter:build

Install `product/apps/transcript-exporter/dist/transcript-exporter.user.js` once in Tampermonkey or Violentmonkey. Initialize a local receiver token, and start the receiver:

    node product/apps/transcript-exporter/scripts/receiver.mjs --init-token
    node product/apps/transcript-exporter/scripts/install-receiver-service.mjs ~/Transcripts

The second command installs and starts a systemd user service (Linux). On other systems, start `node product/apps/transcript-exporter/scripts/receiver.mjs ~/Transcripts` with your local login service manager. Keep the checkout and Node executable at stable paths; on NixOS rerun the installer after changing the Node store path. To disable the service, run `systemctl --user disable --now transcript-receiver.service`.

Enter the token once using the userscript manager menu **Pair local transcript archive**. Keep the token private. The receiver binds only to 127.0.0.1:17383; do not expose the port. No per-conversation startup or export click is required. The userscript queues validated snapshots in script-private storage until the receiver acknowledges a durable write. Pending storage is bounded to 128 snapshots / 64 MiB per script instance's observed queue state (concurrent tabs can temporarily exceed this); no pending snapshot is silently evicted. It never sends transcripts to an external service.

Opening or updating a conversation triggers capture after the rendered messages settle. If page-world fetch observation is available, ordinary conversation responses are assembled and archived, and an idle page can request older pages via normal UI scrolling. User interaction interrupts pagination. If network observation is missing, only visible DOM coverage is saved; no direct ChatGPT API requests are issued. Revision completeness, same-ID DOM updates, injection timing and live ChatGPT compatibility need real-browser validation. Partial DOM snapshots remain distinct from observed complete snapshots; identical semantic snapshots are deduplicated at the receiver.

The existing viewer reads the same archive directory:

    node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts

Use the userscript menu to view pending count or retry delivery. A full outbox or receiver error is reported in that menu. Do not remove the script before draining pending snapshots; disable manager sync for private archive data.

## Firefox baseline install

Run from the repository root:

    bun nx run transcript-exporter:build

Open Firefox's `about:debugging#/runtime/this-firefox` and load `product/apps/transcript-exporter/dist/manifest.json` as a temporary add-on. The old HTML extension is not used. Unload it separately if it is installed.

## Export

Open a ChatGPT conversation and select **Acquire & export history (JSON)** or HTML. The exporter reuses an active observation when possible; otherwise it starts observation and reloads the conversation. It scrolls through older pages only until the observed cursor chain reaches its beginning, then exports. A stalled, cancelled or incomplete acquisition fails without saving a misleading complete snapshot. Finish generation and clear drafts before an automatic reload. To acquire revisions, use manual observation and the page's version controls. Automatic revision discovery is not implemented.

Manual observation remains available: start observation, refresh the tab, and scroll to load earlier history or select historical versions. Export observed JSON. Observation is limited to one tab, ten minutes, and 32 MiB of captured response bytes. It ends on export, discard, or navigation away. It does not prove freshness. To export only rendered messages, use the visible export action or the per-message buttons. Visible coverage is partial.

JSON and HTML default to `Downloads/Transcripts`. For atomic JSON storage at an absolute local path, register the new Native Messaging host:

    node product/apps/transcript-exporter/scripts/install-native-host.mjs

Enter your archive directory in the popup and save it. The native host uses a separate extension identity and protocol. It does not migrate old settings. HTML always uses Downloads.

Start the independent viewer:

    node product/apps/transcript-viewer/src/cli.mjs ~/Downloads/Transcripts

## Verification

    bun nx run transcript-exporter:verify

The Node tests cover request scope, byte forwarding, partial projection, and native protocol to filesystem. Browser integration and authenticated ChatGPT capture must pass separately. Image/file bytes, complete citations, and rich rendering are not yet implemented. Never put real archives in a public Git checkout.

### Troubleshooting zero captures
The **Transcript archive status** menu reports route recognition, DOM node counts, generation state, page tap handshake, capture attempts, queued snapshots, and actual acknowledged writes independently. Zero pending entries alone is not evidence of a successful capture. Rebuild and replace the installed userscript when updating; pairing settings are preserved under the same name and namespace. No transcript content or receiver token appears in the status report.

Version 0.2.2 decouples validated network acquisition from DOM availability. A response chain can be archived without matching DOM attributes; freshness remains unverified and coverage refers only to the observed chain. When available, DOM agreement still guards against stale paths. Automatic history scrolling still requires recognizable rendered message nodes. Network assembly rejections are visible in the status menu.

Version 0.3.0 preserves observed non-hidden tool calls, tool results, commentary, and attachment metadata. System messages, hidden records and private reasoning are excluded. Attachment bytes and omitted tool outputs are not reconstructed. Existing v1 snapshots remain readable.

Automatic receiver observations are stored in `.transcripts.sqlite3` using compressed content-addressed messages and exact observation paths. Manual JSON and HTML exports remain portable. Node 22.13 or newer is required for the receiver/viewer. Existing JSON archives remain readable and can be compacted explicitly with the viewer's `compact.mjs` command. Keep the database and any WAL files together when backing up a running archive; prefer stopping the receiver and viewer first.
