# Beespatch · Meet the hive

<p>
  <img src="frontend/public/images/bees/wave-bee-animated.webp" width="82" alt="Pip waving">
  <img src="frontend/public/images/bees/caller-bee-animated.webp" width="82" alt="Atlas on the headset">
  <img src="frontend/public/images/bees/coder-bee-animated.webp" width="82" alt="Nova coding">
  <img src="frontend/public/images/bees/queen-bee-animated.webp" width="82" alt="Echo with the crown">
  <img src="frontend/public/images/bees/sunglasses-bee-animated.webp" width="82" alt="Fixer in shades">
</p>

**[Try the interactive bee demo](https://daronljubic.github.io/GROK-BUILD/)** · **[Watch the two-minute video](https://raw.githubusercontent.com/Rajbharti06/GROK-BUILD/refs/heads/main/docs/Dispatch-Hive-Demo.mp4)** · [English captions](docs/Dispatch-Hive-Demo.vtt) · MP4, 26.7 MB

Follow Lena’s Sunday hours request from the first message to the queen’s seal in **Done**. This recording uses the browser demo with local rules, animated bees and synthetic narration.

**[Download the offline demo (ZIP)](https://github.com/Rajbharti06/GROK-BUILD/raw/refs/heads/main/docs/Dispatch-Hive.zip)**

Extract the ZIP and open **Dispatch-Hive.html** in Chrome or Edge. Click the bee beside the tour or choose **Meet the hive**. Each agent shows its job and the latest event from this room. The queen stamps the newest approved card in **Done** with its real check count. Bees respect your device’s reduced motion setting.

The download runs locally with the same browser rules as the online demo. It keeps its own history and uses no live AI or API key. To rebuild the download after installing the frontend dependencies, run `pnpm -C frontend build:portable` and open `frontend/.qa/Dispatch-Hive.html`. Run `pnpm -C frontend test:pages --portable` to test that file in Chrome.

![Beespatch with the animated bee crew](docs/images/dispatch-hive.png)

## Take the tour

Choose **Send example** and follow the five steps. Switch between client and lead, change Sunday closing time from 14:00 to 16:00 and sign off the checked revision. No login, installation or API key is needed.

The GitHub Pages demo runs the project workflow and checks in your browser. It uses local rules and a saved Grok illustration. For live agent calls, see [Run it locally](#run-it-locally) and [Grok Build evidence](docs/grok-build.md).

[![Beespatch checks](https://github.com/Rajbharti06/GROK-BUILD/actions/workflows/dispatch.yml/badge.svg)](https://github.com/Rajbharti06/GROK-BUILD/actions/workflows/dispatch.yml) · [How we used Grok Build](docs/grok-build.md)

**Beespatch turns approved client feedback into checks that run on every revision.**

Beespatch was called Dispatch while we built it. The recorded videos, screenshots and offline download still show that name.

Café Flora’s owner pins a later closing time on the Sunday row. The lead sends it to the agents. Both can see what changed, verify that the booking button still works and sign off in the browser.

Built for Imploa’s **Beyond the Terminal** challenge at Grok Build Hackathon Vienna, 18 December 2026.

**[Download the 1:56 live Grok Build video](https://raw.githubusercontent.com/Rajbharti06/GROK-BUILD/main/docs/Dispatch-demo.mp4)** · [Captions](docs/Dispatch-demo.vtt) · [Six café builds](docs/cafe-flora/README.md) · [Live agent evidence](docs/grok-build.md#live-grok-build-agents)

The video uses browser captures from a live Grok Build run, edited for time with synthetic narration. At 1:31, a third browser tries to approve the outdated page. The opening statistic comes from the [2025 Stack Overflow Developer Survey](https://survey.stackoverflow.co/2025/ai).

![The Café Flora workspace after the client approves v2](docs/images/approved.png)

## Run it locally

From a clean checkout, run these commands at the repository root with Node.js 24 and pnpm 11. No API key is required.

```sh
pnpm -C frontend install --frozen-lockfile
pnpm -C frontend build
pnpm -C room start
```

Open the [client view](http://127.0.0.1:8787/room/cafe?as=client) and [lead view](http://127.0.0.1:8787/room/cafe?as=lead) side by side. Both tabs update live.

## Try the two-minute demo

1. **Client** · Under **Ask for a change**, choose **Use example** or enter `Open Sundays from 09:00 to 14:00 and add a Reserve a table button` and select **Send request**.
2. **Lead** · Review the two tasks and choose **Approve & build**. Both tabs show v1.
3. **Client** · Select **Add pin**, click the Sunday row, enter `Close at 16:00 instead.` and select **Post pin**.
4. **Lead** · Choose **Send to agents**, then **Before / after**. Sunday now ends at 16:00. The check ledger replaces the old closing time and rechecks the booking link, page markup, menu and Monday–Saturday hours.
5. **Client** · Try **Reserve a table** to jump to the booking section. Choose **Approve v2**. The project board records the decision under **Done**. Approval never publishes the site.

![The lead compares Café Flora’s Sunday hours in v1 and v2](docs/images/compare.png)

**Try a color change.** Pin the café banner and write `Make it look different and green`. The lead selects **Send to agents** once. The Planner chooses a theme, and the server applies the [approved styles](room/src/theme.mjs). Argus checks the color and reruns the existing checks. Earlier versions and their approvals stay intact. Other hero choices are blue, rose, amber, plum and classic.

**Follow a pin on the Project board.** A pin starts in **To do** on the page where the client left it. The lead chooses **Send to agents** to start the build. The new version appears in **In review** with the pin ID and any attachment. The client previews and approves that version to move the card to **Done**. A pending pin blocks new sign-off on its original page. Earlier approvals stay attached to their own versions.

If the Planner needs more detail or cannot support a pin, the reason stays on that pin. Either person can select **Revise pin** and **Save revision**. The lead can then review the new wording and send it. If nobody will make the change, the lead chooses **Won’t do** or the client chooses **Withdraw pin**. The closed pin stays visible with the name of the person who closed it, and no longer holds up sign-off.

**Use your own café photo or video.** Choose **Attach file** in a request, a new pin or **Revise pin**. Select a JPEG, PNG, WebP, MP4 or WebM, then check the preview. For a banner request, the lead reviews the file and chooses **Approve & build**. On a banner pin the lead chooses **Send to agents** once. If Beespatch asks for a missing photo, attach it and choose **Save revision** without retyping the pin. Videos use the browser’s codecs and playback controls. Files attached to other sections and PDF or TXT documents are references for the lead.

**Generate a concept.** With live Grok connected, describe a scene like `Our café from outside with a striped awning and outdoor tables` and choose **Generate illustration**. This uses credits. Grok supplies vector shapes for an illustration. You can inspect or remove the draft before sending it. Upload your own file for an actual photo or video.

**Storage and sharing.** The server stores one file per message, up to 25 MiB each and 100 files or 100 MiB per room, including generated drafts. Anyone with access to the room can view shared files. The agents receive the text and file type. File contents, names and upload URLs stay on the room server. **Reset demo** deletes the uploads along with the versions.

**Undo a specific edit.** After a color change, rename the reservation button or change the hours. Pin the banner and ask `Bring back the previous background`. Beespatch finds the last different theme, keeps the newer text and hours, and creates a new checked version. The **View v…** button under Checks opens the source. Try `Redo the background` or `Use the background from v1` from the client request box.

Memory belongs to this room. It comes from saved pages and survives a restart. Undo and redo track the banner media, hero theme, Sunday hours and existing booking, menu and hours link labels separately. Name one field at a time. Removing a link needs a human. The Planner receives up to 16 recent field changes, up to three clarification exchanges from the same pin or request and the verified restore target when available. Resetting the demo clears that history.

**Try a blocked change.** In the offline demo, request `Open Monday from 07:00 to 15:00` and approve the plan. The protected weekday check fails. The previous page and its passing checks stay intact. Choose **Discard plan** to drop the blocked request and return to signing off the current version.

## How the agents work

The **Planner** proposes testable tasks. The **Builder** edits the banner or hours table. **Argus** runs the [checks](room/src/checks.mjs) in JavaScript. If any fail, the **Fixer** gets one repair attempt and Argus reruns every active check.

Open **Activity** to see which steps used Grok or the offline template. Server-Sent Events keep the React and TypeScript views in sync. [Grok Build contributed the server guard](docs/grok-build.md) that rejects a delayed approval after a newer version arrives.

## Run the live agents

The recorded demo uses the [Grok Build SDK](https://docs.grok.com/build/agents-window/sdk/typescript) with Auto. Install the optional server package with `pnpm -C room install --frozen-lockfile --ignore-scripts`. Create a local `.env` at the repository root or use server environment variables. Keep credentials out of the frontend.

| Server setting | Use |
| --- | --- |
| `DISPATCH_BUILD_KEY` | Grok Build user key with CLI and SDK sign-in permission. Takes priority when both keys are present. |
| `DISPATCH_BUILD_MODEL` | Defaults to `auto`. Availability of named models depends on the account. |
| `XAI_API_KEY` | An alternative using the separate model API. `GROK_MODEL` defaults to `grok-4.7` on this route. |
| `MOCK` | Set to `true` to enforce offline mode. Otherwise an absent key also selects the offline template. |
| `ALLOW_OFFLINE_FALLBACK` | Defaults to `false` with a configured key. Set to `true` only if you want templates to take over on a provider failure. |

Restart the room server. The header shows the selected mode. **Activity** records the source of each step. Try “hi” with a live key. The Planner asks what you want to change, both tabs show its reply and the original page stays intact. If a live request fails, Beespatch reports the error and keeps the last verified page. Grok Build agents run in disposable directories with built-in tools disabled. The server applies the proposed data to the café page and Argus checks the result.

## Scope and trust

- **Offline** supports Sunday hours, a reservation link, hero themes and simple banner uploads. Generating illustrations requires live Grok. Unsupported changes go to a human. The sandboxed preview takes no bookings.
- **Usage** · Live calls send relevant requests and page content to the configured provider and can consume credits. The per-run and daily spending checks are local estimates. They do not enforce a provider billing cap.
- **Local use** · Roles have no authentication. Keep the server on loopback with sample data. The room persists in `data/cafe/`. **Reset demo** replaces the shared project. Set `ROOM_DATA_DIR` to a separate directory for an independent demo.

## Verify the demo

After building the frontend, run the following from the repository root. The tests use temporary rooms and simulated model responses. The browser test needs Google Chrome installed.

```sh
pnpm -C room test
pnpm -C room smoke
pnpm -C room repair
pnpm -C frontend test:sharing
```

With a server key configured, `node room/scripts/smoke.mjs --live` and `node room/scripts/repair.mjs --live` exercise the real provider and fail if a step falls back. These opt-in runs can consume credits. Each uses separate temporary storage and an independent usage ledger.

[Frontend development](frontend/README.md) · [Generated café imagery and prompts](frontend/ARTWORK.md) · [Credits for The-Orchestrator, Onceshot and ARGUS](room/NOTICE) · [Earlier supplier prototype](backend/README.md)
