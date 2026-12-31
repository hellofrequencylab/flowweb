# Wiki pages (FW-C-293)

A program on this machine writes the pages of an offline wiki with a local AI. FlowWeb shows its progress, pauses it, and takes the Owner's yes or no to each page. The program is not FlowWeb, holds no FlowWeb token and never talks to fwd's port. The two meet in one folder.

## Switching it on

Write `$FW_HOME/wiki-pages/config.json`: `{ "folder": "/absolute/path" }`. Without that file fwd reads nothing and writes nothing, and the web pages show nothing.

| In the folder | Written by | Rights |
|---|---|---|
| `out/status/status.json`, `out/drafts/<id>.json` | the program | fwd's account reads, never writes |
| `control/pause/state.json`, `control/decisions/<id>.json`, `control/approved/<id>.json` | fwd | the program reads, never writes |

`out/` and `control/` themselves belong to root, and only the folders inside them to one of the two accounts. That way neither side can swap a folder for a link while the other, or an installer, is at work.

## What fwd takes from `out/`

It is hostile input: the words began on the open internet. Files are opened without following links and are at most 1 MiB. Counts are whole numbers. Reasons and problems come from fixed lists. A page is shown only when its `checksum` is the SHA-256 of its `body` and the body hides no control, invisible or direction characters. The web page shows the body as plain text: headings, list items and bold, no links. The only links are the sources' own `https` addresses, listed separately.

`status.json`: `{ v: 1, at, state: working | waiting | paused, why, now, minutes_today, counts: { pages, written, approved, waiting, held } }`

`drafts/<id>.json`: `{ v: 1, id, title, section, safety, state: held | ready, problems, notes, score, round, made, body, checksum, sources, checks }`. `notes` holds fixed words for weak evidence and for a checked fact that changed after an approval. A page that does not say `"safety": false` is treated as a safety page.

## What fwd writes in `control/`

- `pause/state.json`: `{ v: 1, paused }`. True while the Owner paused it, while the kill switch is on, while the flows are paused, and when those cannot be read. Checked every 15 seconds.
- `decisions/<id>.json`: `{ v: 1, id, checksum, answer: yes | no, at }`. The program must act only when `checksum` is still that of its draft.

- `approved/<id>.json`: on a yes, the draft exactly as it was read plus `approved: { at: YYYY-MM-DD, checksum }`. The program cannot write here, so it cannot approve its own page. A newer draft leaves it alone. A no to that same text removes it. A reader should call a page approved only when the SHA-256 of `body`, `checksum` and `approved.checksum` are all the same.

Only a paired browser can pause, resume or answer. Each is recorded as an event with the browser session before the file is written. A held page can be turned down but not approved. Nothing is approved while FlowWeb is stopped.

**`control/approved/` is a proposal, not proof.** Pairing keeps web pages and the CLI token from answering, but FlowWeb's own agents run under fwd's account, so one that misbehaves could write these files itself. Whatever puts pages in a wiki should take its own copy, show the Owner what is in it, and add only what a signed-in person presses to add there. Putting pages in a wiki is that separate step and is not part of FlowWeb.
