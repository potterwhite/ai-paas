#!/bin/bash
# Copyright (c) 2026 PotterWhite
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in
# all copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
#
################################################################################
# Script Name: prepare-runner.sh
# Description: In-container entrypoint for the platform prepare path. Runs the
#              manifest engine against the bind-mounted data directories as
#              the container user, so every fetched file already has the
#              correct ownership and no host-side chown pass is required.
# Args:        [cached|full|stat] [manifest path inside the container]
################################################################################

set -euo pipefail

PREPARE_HOME="${PREPARE_HOME:-/opt/prepare}"
export REPO_ROOT="${PREPARE_HOME}"

# The ai-paas runtime lays the data directories out below /root/ComfyUI;
# only models has a separate host bind mount, the rest live in the workdir.
export MODELS_HOST_PATH=/root/ComfyUI/models
export CUSTOM_NODES_HOST_PATH=/root/ComfyUI/custom_nodes
export OUTPUT_HOST_PATH=/root/ComfyUI/output
export INPUT_HOST_PATH=/root/ComfyUI/input
export USER_HOST_PATH=/root/ComfyUI/user
export TRACKING_HOST_PATH=/data/tracking

# Directive paths follow the repository root so CI shellcheck can resolve them.
# shellcheck source=lib/common.sh
source "${PREPARE_HOME}/lib/common.sh"
# shellcheck source=lib/fetch.sh
source "${PREPARE_HOME}/lib/fetch.sh"
# shellcheck source=lib/prepare.sh
source "${PREPARE_HOME}/lib/prepare.sh"

export_lowercase_proxy_env

mode="${1:-cached}"
manifest="${2:-${PREPARE_HOME}/manifests/assets.tsv}"

case "${mode}" in
    cached|full|stat)
        ;;
    *)
        fail "unknown verification mode '${mode}' (expected cached, full or stat)"
        ;;
esac

prepare_assets "${manifest}" "${mode}"
