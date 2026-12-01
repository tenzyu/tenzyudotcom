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
3. Create the receiver token and install the service.

   ```sh
   node product/apps/transcript-exporter/scripts/receiver.mjs --init-token
   node product/apps/transcript-exporter/scripts/install-receiver-service.mjs ~/Transcripts
   ```

   Keep the token private. Do not expose the receiver outside loopback.
4. Open ChatGPT. Select **Pair local transcript archive** in the userscript menu and enter the token.
5. Open a conversation. Use **Transcript archive status** to check **Acknowledged this page**. Open the [viewer](../transcript-viewer/README.md) to read the archive.

## Update

Rebuild the userscript and replace the installed script when browser code changes. Remove the previous temporary Firefox extension if installed. Keep the existing script identity and pairing. Restart the receiver after server code changes.

```sh
systemctl --user restart transcript-receiver.service
```

On NixOS, rerun the service installer if the Node executable path changes.

## Troubleshoot delivery

Check the service and inspect its logs.

```sh
systemctl --user status transcript-receiver.service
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

See [Firefox acceptance](../../../.github/workflows/firefox-runtime.yml) for browser tests. The [acquisition code](src/userscript.mjs) and [receiver](native/receiver.mjs) define runtime behavior.

## Presentation artifacts

Rendered rich blocks are collected only when their literal anchors uniquely match a saved source block. Open the original conversation to collect older artifacts. The receiver validates and stores the inert presentation in the same CAS as attachments. No extra provider requests are issued.

Explicit completed stream messages are queued immediately, even if the transport later closes without a terminal marker. The receiver can also preserve a bounded rendered excerpt after a unique, durably identified user prompt. This evidence has distinct provenance and does not claim provider identity or completion. No provider requests or reloads are issued by the exporter.
