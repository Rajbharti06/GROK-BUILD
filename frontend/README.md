# Beespatch frontend

React, TypeScript and Vite provide two views of the same Café Flora project. The [room server](../room/src/server.mjs) owns versions, approvals, pins and check results. Each tab receives the latest room over Server-Sent Events.

## Interactive browser demo

[Try the judge walkthrough](https://daronljubic.github.io/GROK-BUILD/) with no login or setup. **Send example** starts a guided build. Switch roles in one tab or open the second role in another tab of the same browser.

The Pages build uses the same [room workflow](../room/src/core.mjs) and check ledger as the server. It uses the local rule-based planner, browser storage and a saved Grok illustration. The [browser adapter](src/pages/room.mjs) keeps files and versions on the device. **Start over** clears this demo across tabs in the same browser profile. Live Grok needs the [room server](../README.md#run-it-locally).

To reproduce the public build, install dependencies and run these commands from the repository root.

```sh
pnpm -C frontend install --frozen-lockfile
pnpm -C frontend build:pages
pnpm -C frontend test:pages
```

Serve the contents of `frontend/dist-demo/` from any static HTTPS origin. GitHub Pages serves this directory from the root of the hosting fork’s `gh-pages` branch with a `.nojekyll` file. No model credentials are needed. The Chrome test mounts the build at `/GROK-BUILD/` and rejects requests outside the site.

## Develop with Vite

Use Node.js 24 and pnpm 11. Run all commands from the repository root.

Start the room in one terminal.

```sh
pnpm -C room start
```

Install dependencies and start Vite in another terminal.

```sh
pnpm -C frontend install --frozen-lockfile
pnpm -C frontend dev
```

Open [client](http://127.0.0.1:5173/?as=client) and [lead](http://127.0.0.1:5173/?as=lead) at the Vite origin. Use the port printed by Vite if it changes. Vite proxies `/room` to `http://127.0.0.1:8787`, so use the root URL with the role query for hot reload.

Keep model credentials on the room server. Setting `MOCK=true` in the root `.env` forces the offline template after a server restart. Development and built views share the same room when using the same server.

## Build and test

```sh
pnpm -C frontend build
pnpm -C frontend test:sharing
```

The build type-checks the app and writes `frontend/dist/`. The room server serves it at `/room/cafe`. Without a build the server falls back to the simpler [plain interface](../room/web/).

The [sharing test](tests/sharing.mjs) launches installed Google Chrome through Playwright, starts a temporary offline server and uses separate browser contexts. It covers the mobile client, desktop lead, delayed approval conflict, version comparison, sign-off, reset and blocked retry. It leaves the running demo room alone.

## Code map

- [API](src/api.ts) and [room updates](src/useRoom.ts) handle actions, snapshots and reconnects.
- [Preview](src/Preview.tsx) shows sandboxed version pages, comparisons and comment pins.
- [Review panel](src/ReviewPanel.tsx) handles requests, task edits, pins and check results.
- [Board and activity](src/Board.tsx) show progress and agent history.
- [Artwork](ARTWORK.md) records the generated café images and prompts.
