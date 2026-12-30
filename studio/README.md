# BookMaster Studio

An owner-only ChatGPT Site paired with BookMaster in Codex. The browser never receives an API key. Only the production engine can make model calls. The Site holds private copies of the latest synced evidence, progress, decisions and downloads in its managed bucket.

Build with `node build.mjs` using Node 24, then run `node test.mjs`. The output is a Worker ES module. Keep the ChatGPT Site restricted to its original owner. The hosting manifest binds BUCKET for durable state. Set BOOKMASTER_SYNC_KEY as a Site secret. The outbound sync client in the private book workspace also requires the matching Site service credential. Never commit credentials or runtime data.

An offline author decision may wait for the next sync. A live authorization or paid action requires a current connection and expires after 90 seconds in transit. Final acceptance and release are distinct. A sleeping workspace can serve previously synced material via Sites, but cannot run the writing engine.

## Dashboard source

This directory mirrors the deployed dashboard. The owner signs into its private ChatGPT Site. The artwork lives in the repository’s [image folders](../assets/images/). Keep the Site private even when the source code is public.

For an offline check, run the following in this directory.

```sh
cp -n .openai/hosting.example.json .openai/hosting.json
node build.mjs
node test.mjs
```

The example identifier is a placeholder for local testing. The Site supplies its actual private hosting configuration and identity headers. Changes in this repository do not deploy automatically. GitHub Pages alone cannot run these handlers.

## Editorial workflow

1. Codex syncs the latest research packet, editorial history and proof downloads to the private Site.
2. The author inspects the Library and decides whether to dismiss, extend or accept the research.
3. After authorization, the writing engine can send approved material to Claude and run the editorial checks with OpenAI. A working draft is read-only. Only a checked page can open a second decision.
4. The author’s acceptance lets the engine save a numbered proof. Previous exports stay available.

The outbound client in `connector/studio_sync.py` runs alongside the private BookMaster engine in Codex. It depends on that engine’s Studio controller, decision journal and spend ledger. It needs no public port or separate web server. The private service credentials are supplied over standard input. Running the offline checks above needs no account or credential and cannot start book production.

The engine, drafts, research data, decision history and spend ledger remain outside this public source tree. No account keys are required in GitHub or the browser.
