#!/bin/bash
##
## Copyright (c) 2026 PotterWhite
##
## Permission is hereby granted, free of charge, to any person obtaining a copy
## of this software and associated documentation files (the "Software"), to deal
## in the Software without restriction, including without limitation the rights
## to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
## copies of the Software, and to permit persons to whom the Software is
## furnished to do so, subject to the following conditions:
##
## The above copyright notice and this permission notice shall be included in all
## copies or substantial portions of the Software.
##
## THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
## IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
## FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
## AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
## LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
## OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
## SOFTWARE.
##
## Self-built ComfyUI entrypoint for ai-paas.
##
## Fuses the runtime contract of the former yanwk/comfyui-boot image with the
## asset toolkit from the standalone comfyui-docker v0.4.1 project:
##   1. seed an empty workdir from the image-baked ComfyUI bundle
##   2. install the bundled browser BFF into custom_nodes (the bind mount hides
##      the build-time copy)
##   3. self-heal bundled workflow assets from manifests/assets.tsv
##   4. source /root/user-scripts/pre-start.sh when present (core and custom
##      node dependency self-heal; full model setup is explicit via prepare)
##   5. launch ComfyUI, appending CLI_ARGS from the compose environment
##
## Workflow assets only are self-healed here. The manifest also declares
## multi-GB model rows, but those belong to the platform's explicit
## `./paas-controller.sh prepare` path; boot must never start a silent
## tens-of-gigabytes download.
##
## The venv is already on PATH via the image ENV, so `python3` and `pip`
## resolve to /opt/venv inside this script and inside the sourced hook.

set -e

BUNDLE_DIR="/opt/comfyui-bundle"
WORKDIR="/root/ComfyUI"
HOOK="/root/user-scripts/pre-start.sh"
PREPARE_HOME="/opt/prepare"

echo "########################################"

# Stage 1: seed the workdir on first boot. The whole workdir is a bind
# mount (L4-state/comfyui_workdir) and is empty on a fresh clone. cp
# --archive preserves timestamps/permissions; --update=none never
# overwrites a user's existing workdir contents.
cd /root
if [ ! -f "${WORKDIR}/main.py" ]; then
    mkdir -p "${WORKDIR}"
    if cp --archive --update=none "${BUNDLE_DIR}/." "${WORKDIR}/"; then
        echo "[entrypoint] Setting up ComfyUI..."
        echo "[entrypoint] Seeding workdir from image-baked bundle."
    else
        echo "[entrypoint] ERROR: failed to seed ${WORKDIR} from bundle" >&2
        exit 1
    fi
else
    echo "[entrypoint] Using existing ComfyUI in user storage..."
fi

# Stage 2: browser BFF. custom_nodes is a bind mount and hides the build-time
# copy, so synchronize the package into place on every start. Never wipe the
# directory itself: installed custom nodes live there.
mkdir -p "${WORKDIR}/custom_nodes/comfyui_docker_bff"
cp -f "${PREPARE_HOME}/backend/"*.py \
    "${WORKDIR}/custom_nodes/comfyui_docker_bff/"
echo "[entrypoint] Browser BFF synchronized into custom_nodes."

# Stage 3: bundled workflow self-heal. The toolkit resolves destinations
# through the same six *_HOST_PATH variables the standalone project uses;
# ai-paas keeps all of them inside the bind-mounted workdir except models,
# which has its own host mount. Failures are logged but never block startup.
export REPO_ROOT="${PREPARE_HOME}"
export MODELS_HOST_PATH="${WORKDIR}/models"
export CUSTOM_NODES_HOST_PATH="${WORKDIR}/custom_nodes"
export OUTPUT_HOST_PATH="${WORKDIR}/output"
export INPUT_HOST_PATH="${WORKDIR}/input"
export USER_HOST_PATH="${WORKDIR}/user"
export TRACKING_HOST_PATH="/data/tracking"
export PREPARE_ONLY_TYPES="workflow"

# shellcheck source=lib/common.sh
source "${PREPARE_HOME}/lib/common.sh"
# shellcheck source=lib/fetch.sh
source "${PREPARE_HOME}/lib/fetch.sh"
# shellcheck source=lib/prepare.sh
source "${PREPARE_HOME}/lib/prepare.sh"

export_lowercase_proxy_env

echo "[entrypoint] Workflow self-heal: checking bundled canvas workflows (stat-only)"
# The subshell is mandatory: fetchers fail through fail(), which calls exit,
# and exit would kill this entrypoint even inside an if condition. In a
# subshell only the child terminates, so the else branch can keep startup alive.
if ( prepare_assets "${PREPARE_HOME}/manifests/assets.tsv" stat ); then
    echo "[entrypoint] Workflow self-heal finished successfully."
else
    echo "[entrypoint] WARN: workflow self-heal incomplete; re-run the platform prepare command." >&2
fi

# Stage 4: user pre-start hook. Sourced (not executed) to match the old
# image semantics exactly, including its set -e failure propagation.
if [ -f "${HOOK}" ]; then
    echo "[entrypoint] Running pre-start script..."
    chmod +x "${HOOK}" || true
    # shellcheck disable=SC1090
    source "${HOOK}"
else
    echo "[entrypoint] No pre-start hook at ${HOOK}, skipping."
fi

# Keep bytecode caches in one place instead of scattering .pyc across the
# bind-mounted workdir.
export PYTHONPYCACHEPREFIX="/root/.cache/pycache"

# Stage 5: launch. Base flags mirror the old image; CLI_ARGS (compose) is
# intentionally word-split. Repeated flags are tolerated by argparse with
# last-one-wins semantics, as they already were under the old entrypoint.
echo "[entrypoint] Starting ComfyUI..."
echo "########################################"
cd "${WORKDIR}"
# shellcheck disable=SC2086
exec python3 main.py \
    --listen 0.0.0.0 \
    --port 8188 \
    --enable-manager \
    --enable-manager-legacy-ui \
    ${CLI_ARGS}
