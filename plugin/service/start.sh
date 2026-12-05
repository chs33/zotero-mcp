#!/bin/sh
# flock releases ownership even after SIGKILL; a second service cannot recover a live owner's database.
set -eu
umask 077
service_data=${ZOTERO_AGENT_DATA:-./remote-data}
mkdir -p "$service_data"
service_script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec flock --exclusive --nonblock --no-fork "$service_data/service.lock" node "$service_script_dir/main.ts"
