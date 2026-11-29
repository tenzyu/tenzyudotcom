# Experimental transcript extension

The original manifest still installs the existing HTML-only extension. To enable the experimental JSON exporter, run from the repository root:

    node product/apps/chatgpt-partial-html-export/scripts/stage-transcript-extension.mjs

Load the printed directory's manifest in Firefox's temporary add-on debugger. This staged variant adds opt-in WebRequest observation. Start observation in the popup, reload the conversation, then manually load history or versions. Select Export observed JSON + HTML. No private endpoint is called by the extension. Observation ends after export, discard, navigation to a different conversation, or ten minutes.

If the observed tail does not match the visible tail, refresh or export visible JSON. A matching tail is not proof that generation has finished or that the content is fresh. Visible export and the new per-message JSON button always label coverage partial. JSON and its inert HTML projection use Firefox Downloads, including when the legacy HTML exporter is configured to use the native host.

Start the independent viewer using the download directory:

    node product/apps/transcript-viewer/src/cli.mjs ~/Downloads

This staged variant is a prototype. Node tests cover the response tap, packaging and text projection. Actual Firefox stream forwarding, currentness, revision capture, offline assets, native JSON transport, and authenticated ChatGPT compatibility require verification. Do not treat it as a complete archive.
