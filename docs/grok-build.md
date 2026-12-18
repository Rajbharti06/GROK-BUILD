# How we used Grok Build

A client taps **Approve v1** on a slow connection. While the request is in transit, the lead finishes v2. Which version did the client actually review?

We used Grok Build to make the server reject that late approval. The client sees the newer page and can decide again.

## The original contribution

[Issue #3](https://github.com/Rajbharti06/GROK-BUILD/issues/3) contains the task Claude assigned to Grok Build. [Merged pull request #5](https://github.com/Rajbharti06/GROK-BUILD/pull/5) and [commit `c2351aa`](https://github.com/Rajbharti06/GROK-BUILD/commit/c2351aa1d7e13f1638925aac143ac6f7d08a4b78) show the implementation.

Grok Build filled in `staleGuard(action)` in [the room](../room/src/room.mjs), added [four tests](../room/src/room.test.mjs), updated the test command and documented the run.

For `approve_version`, `approve_plan` and `dispatch_comment`, the server compares the caller’s `seenVersion` with the current version before making changes. A mismatch returns **HTTP 409** with a fresh room snapshot. A comment can still be pinned to an older version.

| Original test | Expected result |
| --- | --- |
| Approve the current version | Store the approval |
| Approve v1 after v2 exists | Return 409 and leave approvals unchanged |
| Comment on v1 after v2 exists | Keep the pin on v1 |
| Approve a plan while a build is running | The existing busy guard returns 409 |

The pull request recorded **10 passing tests** across the six existing checks and four new tests. The original smoke run reported `All demo steps passed.`

## See the guard in action

![Beespatch warns the client that a newer version is ready for review after a delayed approval](images/stale.png)

The [browser test](../frontend/tests/sharing.mjs) delays a third browser’s v1 approval request while the other two browsers finish v2. It then releases the request to the room server. The test verifies the server’s 409 response, the empty approval list and the refreshed Sunday hours. The screenshot shows the product handling this conflict.

## Later integration and verification

The team subsequently added checks for an outdated target supplied with a current `seenVersion`, repeat sign-off, concurrent plan edits, retries and blocked builds. The browser test also follows a revised image pin from To do through In review to Done, verifies sign-off survives a reload and checks that an unrelated open pin stays separate. The expanded room suite passed **66 tests**, including file validation, video seeking, attachment privacy, version memory, sign-off and retry cases. The isolated smoke test also passed with the offline template.

To reproduce from the repository root, follow the [build instructions](../README.md#run-it-locally) and run these commands with Google Chrome installed.

```sh
pnpm -C room test
pnpm -C room smoke
pnpm -C frontend test:sharing
```

## Live Grok Build agents

We also integrated the [Grok Build SDK](https://docs.grok.com/build/agents-window/sdk/typescript) into the product. Each stage runs as a separate [local coding agent](../room/src/build-sdk.mjs) using an empty working directory and no built-in tools. The [server](../room/src/llm.mjs) sends a bounded task and parses its JSON result. Only the server can apply edits. Argus independently checks them in JavaScript.

![Beespatch activity showing Grok Build planning and building v1, followed by the Argus checks](images/activity.png)

On 18 December we ran the full café flow with **Auto** through the SDK. Both the HTTP smoke test and the three-browser demo recorded two Planner and two Builder results from Grok Build. Neither run used the offline fallback. We also tested a live greeting before the two revisions. The Planner requested details without proposing an edit. Live requests now stop on failure unless the operator explicitly enables template fallback.

| Step | Observed result |
| --- | --- |
| First build | Sunday changed from closed to 09:00–14:00, with a working reservation link. Four checks passed. |
| Version memory | After a green theme and a button rename, Grok Build identified the earlier classic background. Beespatch restored that field from v1 while preserving the new button. In an isolated room, a redo after a server restart reproduced v3 exactly. |
| Client media | In an isolated room, the live Grok Build Planner accepted a photo added to an unchanged banner pin. All six checks passed. In a separate request it applied an illustration generated from a café exterior description. The room validated the geometry and kept the files local. |
| Banner pin | In a separate live run, Grok Build interpreted a green color request on the hero. The local theme renderer applied the palette. Argus passed all five checks and the earlier sign-off stayed on v1. |
| Pinned correction | Sunday changed to 09:00–16:00. C3 replaced C1. The booking link, protected content and markup checks stayed green. |
| Late approval | The server rejected v1 with HTTP 409, returned v2 and left approvals empty. The client then approved v2. |
| Separate repair exercise | [A test fixture](../room/scripts/repair.mjs) deliberately used 13:00 instead of 16:00. The live Fixer corrected it in one attempt. The booking banner stayed byte-for-byte identical. All four checks then passed. |

After [configuring the SDK](../README.md#run-the-live-agents), reproduce these runs with `node room/scripts/smoke.mjs --live` and `node room/scripts/repair.mjs --live`. Each command checks the source of the result. Live calls may consume credits. Continuous integration uses offline fixtures and simulated provider replies.

The original issue record reported about ten minutes from assignment to passing tests, with no immediate human correction. The later safeguards and SDK integration were separate team work.
