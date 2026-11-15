---
name: session-board
description: Use when starting or progressing work in a session tracked by session-board. Classify, define, update substate.
---

# session-board — session workflow

Every session is a card. Stages: `fikir → tanimli → yapay-zekada → incelemede → (duzeltmede) → bitti`
(idea → defined → with the AI → in review → (fixing) → done). Stage, substate and label values are Turkish
identifiers: pass them exactly as written here. Keep answering the user in the user's own language.

Hooks derive the substate by themselves most of the time (reading, writing, tests, approval, turn end). Your job
is to provide the information the hooks cannot see.

## When starting new work (in the first turn, before starting the work — mandatory)

If the session is not classified, call the two tools below before your first reply. If you see the note
`[session-board] This session is not classified yet…` in the user message, you skipped this step:
do it now.

1. `session_classify(delegation, risk, verification, work_type?)`
   - delegation: `ben` (me) | `yz-destekli` (AI-assisted) | `yz-yapar-ben-onaylarim` (AI does it, I approve) |
     `otonom` (autonomous)
   - risk: `dusuk` (low: reversible) | `orta` (medium) | `yuksek` (high: irreversible / leaves the machine:
     publishing, payment, email, deletion)
   - verification: `test` | `goz` (eyeball) | `kaynak` (sources) | `uzman` (expert)
   - work_type: `kod` (code) | `arastirma` (research) | `veri` (data) | `yazi` (writing) | `tasarim` (design)
   - Rule: delegation cannot be `otonom` while risk is `yuksek`. If unsure, choose the high risk.
2. `session_define(acceptance_criteria, context_refs)` — make the acceptance criteria verifiable ("tests pass",
   "file X contains Y"); `context_refs` are file paths / URLs.

If the user already gave the classification or the criteria, use them; if you cannot infer them, ask a single
question.

## While working

- If you stop to wait for information from the user: `session_set_substate("bilgi-bekliyor", note=...)`.
- If access / a key is missing: `session_set_substate("erisim-bekliyor", note=...)`.
- If you wrote code, run the verification command (tests); a turn that ends without running tests leaves the card
  in `yazildi-test-edilmedi` (written, not tested) and it does not move to review.
- You cannot set `onaylandi` / `bitti` (approved / done): only the user approves (or it happens automatically when
  risk is `dusuk` + verification is `test` and the tests pass).
- If the same work is not accepted within 3 review rounds, the card goes back to `fikir` with the note
  "kriter yeniden yazılmalı" (criteria must be rewritten): clarify the criteria with the user and rewrite them with
  `session_define`.
