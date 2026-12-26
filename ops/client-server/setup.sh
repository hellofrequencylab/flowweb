#!/usr/bin/env bash
# FW-C-246: prepares a small Ubuntu 24.04 server to run FlowWeb (fwd and the relay) for one client
# business. Run it as root; it is safe to run again and only changes what is not yet in place.
#
#   sudo bash setup.sh --label <name>      e.g. --label chargetech (shown on flowweb.app)
#   bash setup.sh --render <dir> --label <name>   only writes the two filled-in unit files to <dir>
#
# It never asks for, reads or prints a secret. Where one is needed (GitHub login, the store password,
# the relay token) it stops short and prints the command for you to run yourself. Run it again after.
set -euo pipefail

FW_USER=flowweb
FW_HOME_DIR=/home/$FW_USER
REPO_DIR=$FW_HOME_DIR/flowweb
DATA_DIR=$FW_HOME_DIR/.flowweb
REPO_URL=https://github.com/hellofrequencylab/flowweb
# The repository does not pin a Shopify CLI version. 4.9.4 is the one the plan named; it needs Node
# 22.12 or newer. To use another: SHOPIFY_CLI_VERSION=<version> sudo -E bash setup.sh --label <name>
SHOPIFY_CLI_VERSION=${SHOPIFY_CLI_VERSION:-4.9.4}
SHOPIFY_BIN=$FW_HOME_DIR/.local/bin/shopify
NODE_BIN=${NODE_BIN:-/usr/bin/node}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
LABEL=''
RENDER=''

say() { printf '\n== %s\n' "$*"; }
die() { printf 'setup.sh: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --label) LABEL=${2:-}; shift 2 ;;
    --render) RENDER=${2:-}; shift 2 ;;
    *) die "unknown option $1 (use --label <name>, and --render <dir> to only write the unit files)" ;;
  esac
done
[[ $LABEL =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$ ]] || die "--label <name> is required: letters, digits, dot, dash, underscore"

render() { # render <dir>: the unit files with every placeholder filled in
  local unit
  for unit in flowweb.service flowweb-relay.service; do
    sed -e "s|__NODE_BIN__|$NODE_BIN|g" -e "s|__SHOPIFY_BIN__|$SHOPIFY_BIN|g" -e "s|__LABEL__|$LABEL|g" \
      "$HERE/$unit" > "$1/$unit"
    ! grep -q '__[A-Z_]*__' "$1/$unit" || die "$unit still has an unfilled placeholder"
  done
}
if [ -n "$RENDER" ]; then
  mkdir -p "$RENDER" && render "$RENDER"
  exit 0
fi

[ "$(id -u)" -eq 0 ] || die 'run this as root (sudo bash setup.sh --label <name>)'
grep -q 'VERSION_ID="24.04"' /etc/os-release || printf 'warning: written for Ubuntu 24.04; this is something else\n' >&2
as_fw() { sudo -u "$FW_USER" -H env PATH="$FW_HOME_DIR/.local/bin:/usr/bin:/bin" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "$@"; }

say 'Packages: git, gh, firewall, automatic security updates'
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q git gh ufw unattended-upgrades ca-certificates curl gnupg

say 'Node 22 and pnpm (through corepack)'
if ! "$NODE_BIN" --version 2>/dev/null | grep -q '^v22\.'; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  printf 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main\n' \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -q && apt-get install -y -q nodejs
fi
"$NODE_BIN" --version | grep -q '^v22\.' || die "Node 22 is needed at $NODE_BIN"
corepack enable

say "User $FW_USER and its private folders"
id "$FW_USER" >/dev/null 2>&1 || adduser --disabled-password --gecos 'FlowWeb' "$FW_USER"
install -d -m 700 -o "$FW_USER" -g "$FW_USER" "$DATA_DIR" "$DATA_DIR/creds"

say "Shopify CLI $SHOPIFY_CLI_VERSION (pinned, installed for $FW_USER only)"
if ! as_fw "$SHOPIFY_BIN" version 2>/dev/null | grep -qF "$SHOPIFY_CLI_VERSION"; then
  as_fw npm install --global --prefix "$FW_HOME_DIR/.local" "@shopify/cli@$SHOPIFY_CLI_VERSION"
fi

say 'FlowWeb itself'
[ -d "$REPO_DIR/.git" ] || as_fw git clone "$REPO_URL" "$REPO_DIR"
(cd "$REPO_DIR" && as_fw pnpm install --frozen-lockfile)

say 'Firewall: SSH in, nothing else (fwd opens no port and only reaches out)'
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

say 'SSH: keys only'
KEYS=$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)/.ssh/authorized_keys
SSH_OK=no
if [ -s "$KEYS" ]; then
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' \
    > /etc/ssh/sshd_config.d/00-flowweb-keys-only.conf
  sshd -t && systemctl try-reload-or-restart ssh && SSH_OK=yes
else
  printf 'SKIPPED: %s has no SSH key yet. Password login stays on so you are not locked out.\n' "$KEYS"
fi

say 'Automatic security updates'
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
systemctl enable --now unattended-upgrades

say 'Services'
render /etc/systemd/system
systemctl daemon-reload
systemctl enable flowweb.service
systemctl restart flowweb.service
RELAY=waiting
if [ -s "$DATA_DIR/relay.token" ]; then # -s only asks whether the file has content; it is never read here
  systemctl enable flowweb-relay.service
  systemctl restart flowweb-relay.service
  RELAY=running
fi

say 'Done. What is left is yours to do, because each step holds a secret (README.md has the detail):'
[ "$SSH_OK" = yes ] || printf '  0. Add your SSH key for %s, then run this script again to turn password login off.\n' "${SUDO_USER:-root}"
cat <<EOF
  1. GitHub, as $FW_USER, with a fine-grained token for the client's theme repository only:
       sudo -iu $FW_USER gh auth login --hostname github.com --git-protocol https
       sudo -iu $FW_USER gh auth setup-git
  2. The store's Theme Access password, into a file only $FW_USER can read (pick a handle crd_...):
       sudo -iu $FW_USER install -m 600 /dev/null $DATA_DIR/creds/crd_<handle>
       sudo -iu $FW_USER nano $DATA_DIR/creds/crd_<handle>
  3. The relay token from flowweb.app (Settings, Add a machine), the same way:
       sudo -iu $FW_USER install -m 600 /dev/null $DATA_DIR/relay.token
       sudo -iu $FW_USER nano $DATA_DIR/relay.token
     then run this script again to start the relay (it is $RELAY now).
EOF
