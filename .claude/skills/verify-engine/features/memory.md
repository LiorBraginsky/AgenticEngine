# Memory

Engine remembers what the user tells it, recalls it in a later conversation, lets the user correct
a fact, and forgets a fact when asked. After that, the fact is gone from every view and from what
the model is told.

## Sub-features

- `F3.remember`: the brain calls the memory tool, and the fact is listed by `GET /memory/facts`.
- `F3.recall`: a new conversation is given the fact, so its answer uses it.
- `F3.correct`: `POST /memory/edit` replaces the value, and new conversations get the new value.
- `F3.forget`: `POST /memory/forget` removes the fact from `GET /memory/facts` and from what new conversations are told.
- `F3.memory-window` (manual): the Memory window (tray → Open Memory…) shows, edits and forgets facts.

## How to get to it (user POV)

- Say or type "remember that my locker code is 4417". Later, in a new conversation, ask "what is my locker code?".
- Open Memory from the tray to see, edit or forget facts.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS.

Steps:

- **Remember (`F3.remember`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F3`.
  - The scripted brain calls the memory tool for `My locker code is 4417.`
  - Observe: the answer is `Got it, I will remember that.`, and `GET /memory/facts` lists the fact.
  - Evidence: `F3/ws-remember.jsonl`, `F3/facts-after-remember.json`.
- **Recall (`F3.recall`).** A new thread asks for the code. Observe: `Your locker code is 4417.` The brain only says this when the fact is in its prompt. Evidence: `F3/ws-recall.jsonl`.
- **Correct (`F3.correct`).** `POST /memory/edit` with `{target_type:"fact", fact_id, replacement}` answers 204. Observe: a new thread gets `Your locker code is 5521.` Evidence: `F3/http-memory-edit.json` (request and response), `F3/ws-recall-after-edit.jsonl`, `F3/facts-after-edit.json`.
- **Forget (`F3.forget`).** `POST /memory/forget` with `{target_type:"fact", fact_id}` answers 204. Observe: `GET /memory/facts` returns `[]`, and a new thread gets `I do not know your locker code.` Evidence: `F3/http-memory-forget.json` (request and response), `F3/ws-recall-after-forget.jsonl`, `F3/facts-after-forget.json`, `F3/model-requests.json`.
- **Memory window (`F3.memory-window`).** Manual: open it from the tray and check that the edit and the forget show there.

## Gotchas

- Edit and forget answer 204 with no body, not 200.
- Instances run with `EMBEDDING_PROVIDER=none`. The default local embedding model would be downloaded on the first memory turn, so recall here is lexical.
- Never print fact contents from the user's real memory. Only the scripted facts above are used.
