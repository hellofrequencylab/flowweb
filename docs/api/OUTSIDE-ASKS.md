# Outside asks: a yes or no for a program that is not FlowWeb (FW-C-291)

A program on the same machine can ask the Owner one fixed question and read the answer, without a token and
without talking to fwd's port. It drops a small file in a folder; FlowWeb shows a small card; the Owner says
yes or no in a paired browser; FlowWeb writes the answer file. No answer means no.

## Turning it on

Off until `$FW_HOME/outside-asks/config.json` exists:

```json
{ "folder": "/absolute/path/to/the/folder", "link": "https://example.invalid/#batch/" }
```

`link` is optional. When set, the card shows "See the full list" pointing at `link` + the ask's id. The
address comes from this file only, never from an ask.

The folder holds two folders, made by whoever installs it:

| Folder | Who writes | Who reads | Suggested mode |
|---|---|---|---|
| `asks/` | the outside program | fwd | owned by the program's user, readable by fwd's user |
| `answers/` | fwd | the outside program | owned by fwd's user, mode 0750, group of the program |

The permissions matter: a "yes" is only worth something if nothing but fwd can write `answers/`.

## The ask: `asks/<id>.json`

`<id>` matches `^[a-z0-9]{8,32}$`. A plain file (not a link, one name), at most 1024 bytes, written whole
(write `<id>.tmp`, then rename). Exactly these keys:

```json
{ "v": 1, "id": "<the file's id>", "sentence": "sort_batch", "count": 1200, "checksum": "<64 lowercase hex>" }
```

- `sentence` is a key into the list in `packages/daemon/src/outside/asks.ts`. The Owner reads FlowWeb's words
  for that key with the count in it. No text from the file is shown.
- `count` is a whole number from 1 to 1,000,000.
- `checksum` is the sha256 the program made of the exact thing it wants a yes for.
- An id is read once. Changing the file afterwards changes nothing.
- A file with a good name and a bad body is answered no at once. A file with any other name is not opened.
- At most 5 asks are open at once; more wait in the folder.

## The answer: `answers/<id>.json`

```json
{ "v": 1, "id": "...", "answer": "yes", "checksum": "<the checksum on the Owner's screen>", "reason": "owner", "at": "2026-12-30T21:00:00.000Z" }
```

`answer` is `yes` or `no`. `reason` is `owner` (the Owner answered), `expired` (nobody answered within the
approval lifetime, `approvals.default_ttl_minutes`, 4 hours unless changed), `stopped` (the kill switch was
on) or `bad_request` (then `checksum` is null). The program must act only when `answer` is `yes`, `reason`
is `owner` and `checksum` equals the checksum of what it still holds, and only once per id.

## What is recorded

The card is an approve card behind a pending approval whose payload hash is the checksum, so the database's
own rules apply: only the configured Owner approves, the answered hash must equal the asked one, an expired
approval cannot be approved, and nothing is approved while the kill switch is on. The answer route takes
only these cards, only from a paired browser session (the CLI token is refused), and records the Owner, the
time, the checksum and the session id in `approvals`, `decision_cards` and two events.
