#!/usr/bin/zsh -f
set -eu
root=${0:A:h}
export PATH="$root/node/bin:$PATH"
export DSH_HOME="${XDG_CONFIG_HOME:?}/dsh-trial-0.3.0-rc.2-ohos.1"
export DSH_TELEMETRY_DISABLED=1
if (( $# == 0 )); then
  set -- web --host 127.0.0.1 --port 0 --no-open
fi
exec "$root/node/bin/node" "$root/cli/bin/dsh" "$@"
