#!/usr/bin/env bash
# A separate login keeps the runner's own user manager alive during the restart.
set -euo pipefail
dir=$(mktemp -d)
user="sowuu-test-$$"
chmod 755 "$dir"
sudo useradd -m -s /bin/bash -d "$dir/home" "$user"
uid=$(id -u "$user")
cleanup() {
  sudo loginctl disable-linger "$user" || true
  sudo systemctl stop "user@$uid.service" || true
  sudo userdel "$user"
  sudo rm -r -- "$dir"
}
trap cleanup EXIT

cp "$(command -v node)" "$dir/node"
cp packages/cli/dist/*.mjs "$dir/"
mkdir "$dir/node_modules"
cp -RL packages/cli/node_modules/esbuild "$dir/node_modules/"
cd "$dir"
home="$dir/home/data % \$"
as_user() {
  sudo -H -u "$user" env -u XDG_CONFIG_HOME XDG_RUNTIME_DIR="/run/user/$uid" SOWUU_HOME="$home" "$@"
}
unit() { as_user systemctl --user "$@" sowuu.service; }
service() { as_user "$dir/node" "$dir/main.mjs" service "$@"; }
ready() {
  for _ in {1..80}; do
    pid=$(unit show --property=MainPID --value)
    if [[ "$pid" != 0 && "$pid" != "${1:-}" ]] &&
      as_user curl -fs --unix-socket "$home/daemon.sock" -d '{}' http://127.0.0.1/status | grep "\"pid\":$pid," >/dev/null; then
      return
    fi
    sleep 0.25
  done
  sudo journalctl "_UID=$uid" --no-pager
  exit 1
}

printf '%s\n' 'echo started >> "$HOME/shell-starts"' | as_user tee "$dir/home/.bash_profile" >/dev/null
sudo systemctl start "user@$uid.service"
service install --root "$dir/home/context" | grep 'loginctl enable-linger'
unit is-enabled
ready
as_user grep -q started "$dir/home/shell-starts"
sudo loginctl enable-linger "$user"
printf '%s\n' 'echo restarted >> "$HOME/shell-starts"' | as_user tee "$dir/home/.bash_profile" >/dev/null
as_user kill -KILL "$pid"
ready "$pid"
as_user grep -q restarted "$dir/home/shell-starts"
sudo systemctl restart "user@$uid.service"
ready "$pid"
service uninstall --json
unit is-active --quiet && exit 1
unit is-enabled --quiet && exit 1
as_user test ! -e "$dir/home/.config/systemd/user/sowuu.service"
as_user test ! -L "$dir/home/.config/systemd/user/default.target.wants/sowuu.service"
