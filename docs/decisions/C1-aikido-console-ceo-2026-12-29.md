# FW-C-274: the CEO's name is filtered like the rest of the office

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-274).

Aikido 1579651719, second retest. FW-C-271 put the office context through `hideSecrets` and `hideContacts`, but `officePrompt` also writes the CEO's name into the system prompt by itself, and that name came straight from the mirror. It now goes through the same two filters and is clipped to 80 characters. An empty result falls back to "the CEO".
