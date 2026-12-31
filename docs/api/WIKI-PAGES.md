# Wiki pages (FW-C-293, FW-C-294)

A program on this machine writes the pages of an offline wiki with a local AI. FlowWeb shows its progress, pauses it, and takes the Owner's yes or no to each page. The program is not FlowWeb, holds no FlowWeb token and never talks to fwd's port. The two meet in one folder.

## Switching it on

Write `$FW_HOME/wiki-pages/config.json`: `{ "folder": "/absolute/path" }`. Without that file fwd reads nothing and writes nothing, and the web pages show nothing.

| In the folder | Written by | Rights |
|---|---|---|
| `out/status/status.json`, `out/drafts/<id>.json`, `out/ideas/ideas.json` | the program | fwd's account reads, never writes |
| `control/pause/state.json`, `control/decisions/<id>.json`, `control/approved/<id>.json`, `control/titles/<id>.json` | fwd | the program reads, never writes |

`out/` and `control/` themselves belong to root, and only the folders inside them to one of the two accounts. That way neither side can swap a folder for a link while the other, or an installer, is at work.

## What fwd takes from `out/`

It is hostile input: the words began on the open internet. Files are opened without following links and are at most 512 KiB, half of what fwd keeps, so an approved page can always be taken back. Each file is read again only when it changes. Counts are whole numbers. Reasons and problems come from fixed lists. A page is shown only when its `checksum` is the SHA-256 of its `body` and neither the body, the title, the section nor a source's title, publisher or licence holds a character nobody can see (control, format and private characters, fillers, variation marks). The web page shows the body as plain text: headings, list items and bold, no links. It stands in its own frame, labelled as the draft's own words. The only links are the sources' own addresses, listed separately: `https` websites by name, no sign-ins, ports, numbers or names inside a house. A problem or note this version does not know is shown as "Something else to check".

`status.json`: `{ v: 1, at, state: working | waiting | paused, why, now, minutes_today, counts: { pages, written, approved, waiting, held } }`

`drafts/<id>.json`: `{ v: 1, id, title, section, safety, state: held | ready, problems, notes, score, round, made, body, checksum, sources, checks }`. `notes` holds fixed words for weak evidence and for a checked fact that changed after an approval. Each source is `{ n, kind, url, title, publisher, licence, official, fetched }`; fwd reads `kind` off the address and never believes the file: `web` (a public address), `shelf` (`shelf:...`, a document on this machine) or `refused` (any other address), and `url` is empty unless it is `web`; at most 60 are shown, and `sources_cut` says how many more there were. A page that does not say `"safety": false` is treated as a safety page.

**A correction** is a draft made from a page that is already in the wiki. It also has `base`, the SHA-256 of the text it was made from, and `changes`: `[{ old, new, url }]`, where an empty `old` is a new part. The two come together or not at all, at most 200 changes, and every `new` must be in the `body`; otherwise the draft is not shown. The Owner sees old beside new, and the whole page below it. FlowWeb does not have the wiki's text, so it cannot tell whether the list is complete or `old` is right: **whatever puts the page in the wiki must refuse it unless `base` is the checksum of the text that is there, and should show its own comparison.** Both fields are under the seal and in `approved/<id>.json`.

`ideas.json`: `{ v: 1, ideas: [{ id, title, from, pages }] }`, titles the program suggests. A title is letters and plain marks, 4 to 80 long, and its `id` is `new-<title in small letters, 40 at most>-<first 6 of its SHA-256>`, so an answer cannot be moved to another title. At most 20 are shown.

## What fwd writes in `control/`

- `pause/state.json`: `{ v: 1, paused }`. True while the Owner paused it, while the kill switch is on, while the flows are paused, and when those cannot be read. Checked every 15 seconds.
- `decisions/<id>.json`: `{ v: 1, id, checksum, seal, answer: yes | no, at }`. The program must act only when `checksum` is still that of its draft.

- `titles/<id>.json`: `{ v: 1, id, title, answer: yes | no, safety, at }`. Before a yes the program must not look the subject up. `safety` is what the Owner ticked: true unless changed.
- `approved/<id>.json`: on a yes, what the page showed and nothing else the file held, in the draft's own form, plus `approved: { at: YYYY-MM-DD, checksum, seal }`. The program cannot write here, so it cannot approve its own page. A newer draft leaves it alone. A no to that same text removes it. A reader should call a page approved only when the SHA-256 of `body`, `checksum` and `approved.checksum` are all the same.

**The seal.** fwd makes one SHA-256 over everything a page shows (`JSON.stringify` of the fields) as it reads the file, and an answer has to name it. If the title, a source, a note or the safety mark changes after the page was opened, the answer is refused. `checksum`, over the body alone, stays for the program and for later readers.

Only a paired browser can pause, resume or answer. Each is recorded as an event with the browser session before the file is written. A held page can be turned down but not approved. Nothing is approved while FlowWeb is stopped.

**`control/approved/` is a proposal, not proof.** Pairing keeps web pages and the CLI token from answering, but FlowWeb's own agents run under fwd's account, so one that misbehaves could write these files itself. Whatever puts pages in a wiki should take its own copy, show the Owner what is in it, and add only what a signed-in person presses to add there. Putting pages in a wiki is that separate step and is not part of FlowWeb.

The hosted app cannot reach these pages: the Owner reads and answers them in FlowWeb on the machine itself.
