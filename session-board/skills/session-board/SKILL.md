---
name: session-board
description: Use when starting or progressing work in a session tracked by session-board. Classify, define, update substate.
---

# session-board — session workflow

Every session is a card. Stages: `idea → defined → with-ai → in-review → (fixing) → done`. Stage, substate and label
values are English identifiers: pass them exactly as written here. Keep answering the user in the user's own language.

Hooks derive the substate by themselves most of the time (reading, writing, tests, approval, turn end). Your job
is to provide the information the hooks cannot see.

## When starting new work (in the first turn, before starting the work — mandatory)

If the session is not classified, call the two tools below before your first reply. If you see the note
`[session-board] This session is not classified yet…` in the user message, you skipped this step:
do it now.

1. `session_classify(delegation, risk, verification, work_type?)`
   - delegation: `human` (the user does it) | `ai-assisted` | `ai-does-human-approves` (the AI does it, the user
     approves) | `autonomous`
   - risk: `low` (reversible) | `medium` | `high` (irreversible / leaves the machine: publishing, payment, email,
     deletion)
   - verification: `test` | `visual` (look at the result) | `sources` (check sources) | `expert` (ask an expert)
   - work_type: `code` | `research` | `data` | `writing` | `design`
   - Rule: delegation cannot be `autonomous` while risk is `high`. If unsure, choose `high`.
2. `session_define(topic, purpose, acceptance_criteria, context_refs)` — make the acceptance criteria verifiable
   ("tests pass", "file X contains Y"); `context_refs` are file paths / URLs. `topic` (keep it short: 1–2 words, about 12
   characters, e.g. "Paywall"; it is never cut, so a long one squeezes the title) is the tag at the head of the sidebar row; `purpose` (one sentence) says why the user opened the chat
   and shows in the row tooltip. Write both in the user's language; when the chat's goal changes, call
   `session_define` again with the new topic/purpose.

If the user already gave the classification or the criteria, use them; if you cannot infer them, ask a single
question.

## While working

- If you stop to wait for information from the user: `session_set_substate("awaiting-info", note=...)`.
- If access / a key is missing: `session_set_substate("awaiting-access", note=...)`.
- If you wrote code, run the verification command (tests); a turn that ends without running tests leaves the card
  in `written-not-tested` and it does not move to review.
- You cannot set `approved` / `done`: only the user approves (or it happens automatically when risk is `low` +
  verification is `test` and the tests pass).
- If the same work is not accepted within 3 review rounds, the card goes back to `idea` with the note
  "acceptance criteria must be rewritten": clarify the criteria with the user and rewrite them with `session_define`.
