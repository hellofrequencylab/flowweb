# A client's own FlowWeb server (FW-C-246)

A client business can run its own FlowWeb engine on a small always-on Linux server. Then it does not
depend on anyone's laptop being awake, and its data sits on its own machine, apart from every other
business. This folder is everything needed: a setup script, two service files and this runbook.

What ends up running, both as the ordinary user `flowweb` and both restarted if they stop:

| Service | What it is | Talks to |
|---|---|---|
| `flowweb.service` | fwd, the FlowWeb engine | only `127.0.0.1`; reaches out to the store and GitHub |
| `flowweb-relay.service` | the relay | reaches out to flowweb.app so you can see and steer it there |

Nothing listens for the internet, so the firewall allows SSH in and nothing else.

## What you need before you start

- A server with 2 GB of memory running Ubuntu 24.04, and your SSH key on it. Any provider will do.
- The store address (`<store>.myshopify.com`) and a Theme Access password for it.
- The client's theme repository on GitHub, and a fine-grained token that can reach **only that
  repository** (Contents and Pull requests: read and write).
- A login on flowweb.app for the business.

Secrets are never typed into a command, pasted into a file in this repository, or passed to
`setup.sh`. Each one goes into a file that only the `flowweb` user can read, through an editor.

## Steps

1. **Run the setup script.** SSH in, then:

   ```
   sudo apt-get update && sudo apt-get install -y git
   git clone https://github.com/hellofrequencylab/flowweb ~/flowweb-kit
   sudo bash ~/flowweb-kit/ops/client-server/setup.sh --label chargetech
   ```

   `--label` is the name this server shows on flowweb.app. The script installs git, `gh`, Node 22,
   pnpm (through corepack) and a pinned Shopify CLI; makes the user `flowweb`; puts FlowWeb in
   `/home/flowweb/flowweb` and installs its packages; turns on the firewall, key-only SSH and
   automatic security updates; and installs and starts fwd. It is safe to run again at any time. If
   your SSH key is not on the server yet it leaves password login on and says so.

2. **Sign in to GitHub as `flowweb`.** Choose "Paste an authentication token" and paste the
   fine-grained token; it is not shown as you paste.

   ```
   sudo -iu flowweb gh auth login --hostname github.com --git-protocol https
   sudo -iu flowweb gh auth setup-git
   ```

3. **Save the Theme Access password.** Pick a handle: `crd_` followed by 4 to 40 letters or digits,
   for example `crd_chargetechtheme`. Make the empty file first, then paste the password in an
   editor, save and close. Never use `echo` for this: it would leave the password in your shell
   history.

   ```
   sudo -iu flowweb install -m 600 /dev/null /home/flowweb/.flowweb/creds/crd_chargetechtheme
   sudo -iu flowweb nano /home/flowweb/.flowweb/creds/crd_chargetechtheme
   ```

4. **Save the relay token.** On flowweb.app open Settings, "Add a machine", and copy the token it
   shows (it starts `fwr_`). Save it the same way, then run the setup script again to start the relay.

   ```
   sudo -iu flowweb install -m 600 /dev/null /home/flowweb/.flowweb/relay.token
   sudo -iu flowweb nano /home/flowweb/.flowweb/relay.token
   sudo bash ~/flowweb-kit/ops/client-server/setup.sh --label chargetech
   ```

5. **Tell FlowWeb about the store.** Become `flowweb` (`sudo -iu flowweb`), then:

   ```
   cd ~/flowweb
   pnpm fw project add chargetech --name "Chargetech"
   pnpm fw site connect chargetech --platform shopify --site <store>.myshopify.com \
     --credential crd_chargetechtheme --repo-url https://github.com/<owner>/<theme-repo> \
     --owned 'templates/*.json,config/settings_data.json'
   ```

   `--owned` names the files the client edits in the Shopify theme editor. FlowWeb copies those from
   the live theme and never writes them. Only the handle is saved, never the password.

## Check it works

Run these as `flowweb` in `~/flowweb` unless the line starts with `sudo`.

- [ ] `sudo systemctl is-active flowweb flowweb-relay` prints `active` twice.
- [ ] `sudo ufw status` shows `OpenSSH` allowed and nothing else.
- [ ] `sudo ss -ltnp | grep 7317` shows fwd on `127.0.0.1:7317` only.
- [ ] `sudo sshd -T | grep -i passwordauthentication` prints `passwordauthentication no`.
- [ ] `stat -c '%a %U' ~/.flowweb/relay.token ~/.flowweb/creds/*` prints `600 flowweb` on each line.
- [ ] `pnpm fw doctor` runs; read any line marked FAIL and fix what it names.
- [ ] `FW_SITE_CLI_BIN=$HOME/.local/bin/shopify pnpm fw site doctor chargetech` says `ready`: it
      reads the credential, reaches the store, finds exactly one live theme and the client-owned
      files. It changes nothing.
- [ ] `gh auth status` says it is logged in to github.com with a token.
- [ ] On flowweb.app, Settings shows this server under its label with a recent "last seen".
- [ ] `sudo reboot`, wait a minute, and the first line still prints `active` twice.

## Day to day

- Logs: `sudo journalctl -u flowweb -f` and `sudo journalctl -u flowweb-relay -f`.
- Update FlowWeb: as `flowweb`, `cd ~/flowweb && git pull && pnpm install --frozen-lockfile`, then
  `sudo systemctl restart flowweb flowweb-relay`.
- Back up: `pnpm fw backup --out <file>` writes the database, config, policy and flows to one file
  (never the secrets). `pnpm fw restore <file>` puts it back on a fresh server.
- Asking an agent to change the site needs an AI account on this server: `pnpm fw accounts connect`,
  then `pnpm fw accounts check`, then uncomment the matching `FW_CLAUDE_AUTH` or `FW_CODEX_AUTH`
  line in `/etc/systemd/system/flowweb.service` and restart. Reading, the doctor and the relay work
  without one.
- Change a secret: edit its file the same way as above and restart the service that reads it.

## What the kit will not do

It does not create the server, the store password, the GitHub token or the flowweb.app login, and it
never publishes to the live theme. The service files hold no secret, and must stay that way.
