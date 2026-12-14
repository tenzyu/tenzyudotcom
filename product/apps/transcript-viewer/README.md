# Transcript viewer

Browse and organize a local conversation archive.

## Open the archive

Use Node.js 22.13 or later and Bun. Run from the repository root.

```sh
bun install --frozen-lockfile
bun nx run ui:build
node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts
```

Open the loopback URL printed by the command. Use the same archive directory as the [exporter](../transcript-exporter/README.md).

## Resolve a database lock

The first start after a schema change converts observation references before serving the viewer. Full-text indexing resumes in a separate worker after startup; browse conversations while it runs. Search is unavailable until indexing completes. If startup reports a database lock, stop the receiver and other viewers, then start one viewer. After it starts, restart the receiver. Do not delete the database, WAL, or shared-memory files.

## Live sync

Keep the userscript and receiver running. Select a conversation from either sidebar section. Saved history and new identified messages share one timeline. A saved message takes precedence over a provisional message with the same provider ID. Rendered browser text without provider IDs is shown only after a unique match to the last two plain-text messages; it is not saved as a message. If alignment fails, the viewer reports that content is not aligned. Historical observation paths do not receive live updates. Live frames expire after 90 seconds without a heartbeat; disconnecting does not select a different conversation. Explicitly completed visible stream messages are saved as partial observations; full GET observations define the conversation graph.

## Merged history

The merged view is a derived projection, not a concatenation of snapshots. The latest observed network path selects the current branch. For a partial path, the viewer walks predecessor evidence from all archived active paths to recover an earlier prefix and fills interior gaps only when a unique observed network ancestry chain connects both adjacent anchors; a known direct parent can bridge disjoint observations. Stream chronology is provisional and used only when stronger provider evidence is absent. A complete network path replaces the branch, except for an aligned newer committed stream suffix. Observed adjacency is a precedence constraint: a denser observation can refine an earlier edge if all candidate predecessors are on one proven ancestry chain. Topological reduction and binary lifting keep these checks bounded; incomparable branches and cycles remain unresolved. Revision paths are not automatically spliced into the active path. Missing observations cannot be reconstructed. Original paths and original JSON downloads are unchanged; no archive migration is required.

## Download merged JSON

The header's **Download merged JSON** action exports the latest durable Merged view, regardless of the selected original path, event filter, search, or visible row limit. The file contains the active path in order, full archived message and tool payloads (not lazy previews), attachment references, and per-message source observation references. Superseded provider branches, provisional identified live messages, presentation artifacts, and attachment bytes are not included. Independently saved rendered observations, legacy evidence and conservatively aligned excerpts are included under renderedEvidence; they do not create provider messages or affect activePath, messageCount, or provider coverage. The `merged-conversation` format is a derived reading/export document, not a schema-v1 source observation for reimport; it does not assert provider completeness. Coverage is complete only if an observed-complete path exactly matches the selected path. Original observations and their exact-byte archive API remain unchanged. Exports exceeding 128 MiB fail without returning a truncated JSON file.

## Presentation artifacts

The userscript captures individually matched rendered blocks from the open source conversation. A reference identifies the exact archived message part and block; the DOM association uses a unique ordered group of literal text anchors, not a provider-certified revision ID. Ambiguous or unsupported blocks are not associated. Artifacts share the attachment CAS budget (8 GiB by default), with a 512 KiB payload limit, at most eight candidates per scan and 128 stored blocks per conversation visit. Reopen the original conversation with the updated userscript to collect old rendered content. Artifacts replace their source block in the timeline, never the whole page. No provider JavaScript, external resource URLs or page CSS are replayed. SVG geometry and supported paint are preserved; HTML is replayed semantically, not pixel-identically. Unsupported dynamic content remains explicitly unavailable.

## Rich content

Absolute HTTP(S) links open only on explicit navigation in a separate tab without a referrer or opener. Unknown destinations, provider-only references and unsupported schemes remain inert. Short user messages size to their content; long content wraps at the reading width. Code keeps its whitespace and has a copy action; wide tables scroll inside the message. Archived rich layouts and resolved static diagrams render locally. Diagrams with unresolved geometry are not rendered as partial figures. Interactive controls and unavailable media are shown as read-only representations; open the source conversation for the original interaction.

## Browse conversations

The sidebar uses compact rows with individual timestamps. Collapse **Live conversations** to prioritize saved conversations. Activity entries show a single truncated line; click to expand the full content. Tools and activity have distinct icons. The viewer uses the shared `@tenzyu/ui` components and compiled stylesheet; build `ui` after updating its source.

## Organize conversations

Open a conversation and select its group label (or **Organize**) beside the header metadata. Enter a slash-delimited group path such as `Engineering/splitcast/Capture` and comma-separated tags, then select **Save**. Existing group paths and tags appear as input suggestions. The sidebar displays collapsible nested groups; selecting a parent group filter includes descendants. Use the star in the conversation header to add or remove a favorite. Favorites are shortcuts, not additional archive copies, and obey the sidebar filters. Group paths, tags and favorites are stored in `labels` in `.transcripts.sqlite3`; sidebar width is stored in `settings`. Drag the sidebar separator to resize it.

## Manage attachments

- Select **ChatGPT** to open the source conversation and locate the message with the installed userscript.
- Select **Open local** to open archived bytes. Browser support depends on the file type.
- Select **Find download** after downloading a file in ChatGPT. Choose the matching file and select **Move into archive**. The viewer removes the Downloads copy only after it verifies the archive association and checks that the source file has not changed.

Set `TRANSCRIPT_DOWNLOADS_DIR` before starting the viewer if your Downloads directory is not `~/Downloads`.

## Compact existing JSON archives

Existing JSON must be imported before the viewer can display it. Stop the viewer and receiver before migration. Choose a backup directory outside the archive, on the same filesystem.

```sh
systemctl --user stop transcript-receiver.service
node product/apps/transcript-viewer/src/compact.mjs \
  ~/Transcripts ~/Transcripts-legacy-backup
systemctl --user start transcript-receiver.service
```

The command moves verified originals to the backup directory. Inspect the reported `retained` and `invalid` counts before removing any backup. Open the viewer again and select **Storage** to inspect archive usage.

## Set storage budgets

Set `TRANSCRIPT_DATABASE_MAX_BYTES` for the receiver and viewer to change the default 4 GiB SQLite page budget. Writes fail when the budget is exhausted. Existing observations are retained. Set `TRANSCRIPT_ATTACHMENT_MAX_BYTES` to change the default 8 GiB allocation budget for CAS objects and references. Existing attachments are retained. Both budgets exclude temporary files and backups; the database budget also excludes its WAL.

## Back up the archive

Stop the receiver and viewer before copying the entire archive directory. Include hidden files and directories. Keep the archive outside Git.

## Verify

```sh
bun nx run transcript-viewer:verify
```

See [Firefox acceptance](../../../.github/workflows/firefox-runtime.yml) for browser tests. The [viewer](src/viewer.jsx), [server](src/server.mjs), and [storage package](../../packages/transcript-storage/src/index.mjs) define runtime behavior.

Rendered evidence is saved independently of provider history when a unique plain user prompt from an already committed stream observation anchors the visible browser tail. The evidence is not a provider message or proof of completion. The latest extending text is saved under a 64 MiB / 4,096-record budget, and the canonical assistant message takes precedence in the merged timeline. Inspect the evidence separately using the header action. Unidentified or unaligned content is not falsely promoted to a complete provider archive.

Rendered observations are durable independently of the 90-second live lease. Exact text duplicates are content-addressed; distinct rendered versions remain inspectable, including after restart. The separate store retains up to 4,096 observations / 64 MiB of logical text and metadata (compressed on disk); new observations are explicitly refused at the limit. The general database budget still applies. Storage shows count and logical bytes. Open an old conversation to backfill its visible tail. Two consecutive unique archived user prompts in observed order can anchor missing excerpts; terminal excerpts have an unverified end, conflicts stay unbound, and canonical readable assistant messages take precedence. A conversation with no provider observations is listed separately and can be exported with an empty canonical path. Raw observations are bounded rendered text, not complete conversation snapshots or reconstructed Markdown; inspect them independently. Title search is available for rendered-only conversations; canonical full-text search does not index raw evidence.

### Structured rendered recovery

Version 0.6.2 captures bounded, inert semantic presentation trees independently of provider message identity. Visible text is derived from the tree, and recovered excerpts retain the exact matching subtree: headings, emphasis, code, tables, safe links, supported static SVG, and allowlisted grid/card/typography tokens. Source CSS, executable markup, form values and external resource loads are not replayed. The same presentation renderer is used for source-bound artifacts and recovered responses. Old text-only observations remain readable but cannot reconstruct discarded formatting; reopen the original conversation to recapture. A v8 additive SQLite migration preserves old observation identities. Structured records store the tree once; text is derived for reading/export. The existing logical byte quota includes serialized structure. Byte/node limits can truncate older content, and ambiguous alignment stays unbound; no pixel-identical or provider-complete claim is made.

### Mixed-format recapture and recovery

A valid anchored response remains readable when further observations differ. Reconciliation groups candidate text independently from provider identity, chooses a deterministic maximal interval (stronger boundaries, then observed presentation, then extent and stable provenance), and labels multiple distinct observed versions as possible responses. Up to three alternatives are readable inline; the raw inspector and merged export retain all observations. Repeated or reversed prompt anchors are still rejected, and canonical assistant messages supersede recovered evidence. A new incompatible observation is not grounds for deleting a previously recoverable turn. When no terminal response can be aligned, the latest saved observation can be read separately without inventing message identity.

### Observable archive completeness

The Viewer and Merged JSON export use the same durable evidence projection (renderedEvidence.completeness). It partitions observed user turns into provider-native-backed readable replies, identified replies without native provenance, recovered/unverified replies and prompts without an observed reply. Native provenance is derived from the actual admitted snapshot capture method, not from the existence of a provider ID. It separately reports selected structured/text-only recovery, unverified end boundaries, multiple observed versions, raw observation coverage, unavailable/reference-only parts and provider-path evidence. A prompt without an observed reply is a coverage gap, not proof that an assistant answer existed. Raw observations not represented by selected excerpts may be duplicates, alternative versions or unaligned observations; the inspector retains them. No claim about unobserved history, current provider freshness or complete asset/presentation fidelity is made.

During a current live lease, the same panel also shows browser acquisition findings and a Receiver-derived rendered admission receipt. After the lease expires, transient network/delivery details are unknown; durable evidence remains available. No additional service or migration is required. Reconciliation, timeline and completeness share the same readable-turn predicate. Recovered structured content remains the preferred representation of equivalent text; a longer text-only observation cannot silently displace a structured observation of equal boundary strength. Incompatible observations remain alternatives, not canonical provider messages. Stronger identity/boundary evidence can legitimately change display preference, with remaining evidence available separately. Explicit storage refusal, supported presentation subset and actual provider edits remain limits.
