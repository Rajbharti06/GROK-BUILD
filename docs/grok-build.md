# How we used Grok Build

Fill this in as the work happens. The submission form asks how the team used Grok Build, and this file is the answer. Only write what actually happened.

## Task: stale-approval guard

**Where:** `room/src/room.mjs`, the `staleGuard(action)` method (it is currently a stub marked `TODO(Grok Build)`), plus a new `room/src/room.test.mjs`.

**What it must do:**

- If an `approve_version`, `approve_plan` or `dispatch_comment` action carries `seenVersion` that is not `room.current`, throw `new HttpError(409, "There's a newer version (vN). Review it first.", this.snapshot())` and change nothing.
- Comments on older versions stay allowed on purpose (they are pinned to a version).
- A second `approve_plan` while `building` is true returns 409 (`busyGuard` already does this; cover it with a test).

**Tests to cover (`node --test room/src/room.test.mjs`):**

1. Approve the current version → 200, approval stored.
2. Approve an older version → 409, approvals unchanged, room unchanged.
3. Comment on an older version → allowed.
4. `approve_plan` while a build runs → 409.

Tip: build the room in a temp data dir with `new Room('test', mkdtempSync(...))` and set `MOCK=true`, so no key or network is needed.

## Record

- **Prompt we gave Grok Build:** GitHub issue #3, "GROK: implement the stale-approval guard in staleGuard() with 4 tests". Claude assigned it. The prompt was the issue body: fill only `staleGuard(action)`, add `room/src/room.test.mjs`, point the `test` script at both test files, and record the run here.
- **What it changed (diff summary):** `staleGuard` now rejects `approve_version`, `approve_plan` and `dispatch_comment` when `Number(seenVersion)` is not `state.current` (a missing `seenVersion` is stale) with HTTP 409 and the message `There's a newer version (vN). Review it first.` It does not touch `request`, `comment`, `edit_plan`, `retry` or `reset`. Four tests cover current-version approval, a stale approval of v1 after v2, a comment pinned to v1 after v2, and `approve_plan` while `building` is true.
- **Test output:** `node --test "room/src/*.test.mjs"` — 10 passed, 0 failed (6 existing check tests + 4 new). `node room/scripts/smoke.mjs` against http://localhost:8787 printed `All demo steps passed.`
- **What a human fixed afterwards:** Nothing.
- **Time taken:** About ten minutes, 18 Dec 2026, from the issue landing to the tests passing.
- **Screenshots:** This session cannot capture the Grok Build window as `docs/grok-build-1.png` and `docs/grok-build-2.png`. The test output above is the evidence. A teammate can drop those two files in if the form wants pictures of the chat.

## Other Grok use

The live Planner, Builder and Fixer agents call Grok through xAI's API (`room/src/llm.mjs`). That's separate from Grok Build, the tool we used to write code.
