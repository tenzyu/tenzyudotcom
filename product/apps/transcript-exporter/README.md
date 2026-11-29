# Transcript Exporter

A Firefox extension for local, portable conversation snapshots. JSON is the canonical format; HTML is an inert projection. No private API requests are issued by the extension.

## Install

Run from the repository root:

    bun nx run transcript-exporter:build

Open Firefox's `about:debugging#/runtime/this-firefox` and load `product/apps/transcript-exporter/dist/manifest.json` as a temporary add-on. The old HTML extension is not used. Unload it separately if it is installed.

## Export

Open a ChatGPT conversation. In the popup, start observation, refresh the tab, and scroll to load earlier history or select historical versions. Export observed JSON. Observation is limited to one tab, ten minutes, and 32 MiB of captured response bytes. It ends on export, discard, or navigation away. It does not prove freshness. To export only rendered messages, use the visible export action or the per-message buttons. Visible coverage is partial.

JSON and HTML default to `Downloads/Transcripts`. For atomic JSON storage at an absolute local path, register the new Native Messaging host:

    node product/apps/transcript-exporter/scripts/install-native-host.mjs

Enter your archive directory in the popup and save it. The native host uses a separate extension identity and protocol. It does not migrate old settings. HTML always uses Downloads.

Start the independent viewer:

    node product/apps/transcript-viewer/src/cli.mjs ~/Downloads/Transcripts

## Verification

    bun nx run transcript-exporter:verify

The Node tests cover request scope, byte forwarding, partial projection, and native protocol to filesystem. Browser integration and authenticated ChatGPT capture must pass separately. Image/file bytes, complete citations, and rich rendering are not yet implemented. Never put real archives in a public Git checkout.
