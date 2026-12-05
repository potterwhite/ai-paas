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
## Replicates the three-stage contract of the former yanwk/comfyui-boot
## image so that the platform's pre-start hook and bind mounts work
## unchanged:
##   1. seed an empty workdir from the image-baked ComfyUI bundle
##   2. source /root/user-scripts/pre-start.sh when present (self-healing
##      pip requirements, setup.sh node/model install, workflow sync)
##   3. launch ComfyUI, appending CLI_ARGS from the compose environment
##
## The venv is already on PATH via the image ENV, so `python3` and `pip`
## resolve to /opt/venv inside this script and inside the sourced hook.

set -e

BUNDLE_DIR="/opt/comfyui-bundle"
WORKDIR="/root/ComfyUI"
HOOK="/root/user-scripts/pre-start.sh"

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

# Stage 2: user pre-start hook. Sourced (not executed) to match the old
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

# Stage 3: launch. Base flags mirror the old image; CLI_ARGS (compose) is
# intentionally word-split. Repeated flags are tolerated by argparse with
# last-one-wins semantics, as they already were under the old entrypoint.
echo "[entrypoint] Starting ComfyUI..."
echo "########################################"
cd "${WORKDIR}"
exec python3 main.py \
    --listen 0.0.0.0 \
    --port 8188 \
    --enable-manager \
    --enable-manager-legacy-ui \
    ${CLI_ARGS}
