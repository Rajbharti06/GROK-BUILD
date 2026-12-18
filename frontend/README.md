# Dispatch · Beyond the Terminal

Clients, teams, and AI agents build and review projects together.

## Open the project

Run `pnpm install --frozen-lockfile` and `pnpm dev` from the directory containing this file. Use Node.js 24 and pnpm. Open the address printed by Vite. You can also open the generated **Dispatch.html** in Chrome or Edge for an offline demo.

## Try it

1. **Project board** opens first. Create a card, assign it to a teammate or agent, add a comment, then drag it to the next stage. The menu on a card lets you edit, move, duplicate or delete it.
2. Select the chat icon beside **Nova** for design, **Atlas** for backend engineering or **Echo** for testing. Use **Run agent** on an assigned card to get a response you can save to that card. Try asking Atlas to plan a backend task.
3. In **Team chat**, mention one or more agents with `@Nova`, `@Atlas`, `@Echo` or `@Dispatch`. You can attach files up to 1 MB. **Share** adds demo members and sets the active identity for this tab.
4. **Preview** shows a sample client website. Pin feedback and select **Request change** or ask Nova to make the headline 10% bigger. Inspect the proposal and save a new version. **Edit** also lets you create a revision manually.
5. Check the mobile layout and try the form. It validates and stores sample table requests inside Dispatch. No reservation leaves the app. Older versions keep their own comment pins.
6. Approve the latest revision to move the review card to **Done**. You can reopen it or save another version to start review again. Approval never publishes a site.

## Agent modes

The offline file and default server use **Local guide** replies. These rules handle common requests about tasks, feedback and preview edits. The board starts with sample tasks, progress and activity.

For live answers, install and sign in to the Codex CLI, set `DISPATCH_CODEX=1` in an untracked `.env.local` file and restart the server. Use the loopback address on that computer. Live requests use the signed-in account and can count toward its usage limits. Choose **Workspace settings → Local-only agents** to switch back.

Codex receives the prompt, recent conversation text, preview fields, task summaries and open feedback. A task run includes the selected card’s description and recent comments. Attached file contents and saved booking details are excluded. The CLI runs in a temporary directory with shell and app tools disabled. The agents offer replies, task cards and preview edits. A person chooses what to save. The agents cannot edit the repository or deploy the project.

## Sharing and storage

A regular board uses local browser storage. The standalone file and server use separate storage. **Share → Create shared link** starts a shared copy on the current server. Open the same link in another browser to join. The default address works only on the host computer.

Everyone who has the link and can reach the server can edit, switch identities and reset the room. Use sample data and trusted participants. Room data includes team chat, attachments and table requests. SQLite stores it in the server’s temporary directory, where it may be cleared. Direct chat history stays in the browser. Saving a response to a task makes that response visible on the board.

## Verification

- `pnpm build` type-checks the React app and builds both `dist/` and `Dispatch.html`.
- `pnpm test:ui` uses installed Chrome to check the standalone build, including the board, local agents, mobile controls, preview editor and review flow.
- `pnpm test:sharing` checks two independent browsers on the running server, file downloads, private chat isolation, provider errors, cancellation and retry. The default URL is `http://127.0.0.1:5173/`. Set `TEST_URL` to test another local port.
- The automated suites use local guides or simulated provider responses. To check a live connection, ask each bot the same question and look for the **Codex** label.

Initial tasks live in `src/tasks.ts`. See [the image prompts](ARTWORK.md) for the artwork.
