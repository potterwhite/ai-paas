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
# Trimmed from HarborPilot scripts/libs/common/utils.sh
# MIT License, Copyright (c) PotterWhite

# Print a timestamped log line: log "INFO" "message"
log() {
    local level="$1"
    local message="$2"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [${level}] ${message}"
}

# Print an error line and exit: fail "reason" [exit-code]
fail() {
    local message="$1"
    local exit_code="${2:-1}"
    log "ERROR" "${message}"
    exit "${exit_code}"
}

# Refuse to run when docker is missing or the daemon is down.
require_docker() {
    command -v docker >/dev/null 2>&1 || fail "docker is not installed or not in PATH"
    docker info >/dev/null 2>&1 || fail "docker daemon is not running"
}

# Refuse empty, root-level or non-whitelisted paths before any delete.
# Returns the normalized absolute path on success. The six whitelist values
# are the configured *_HOST_PATH variables themselves.
guard_path() {
    local name="$1"
    local path="$2"
    local resolved allowed

    if [ -z "${path}" ]; then
        fail "${name} is empty; refusing to delete"
    fi
    if [ "${path}" = "/" ]; then
        fail "${name} resolves to /; refusing to delete"
    fi
    resolved="$(realpath -m "${path}")"
    if [ "${resolved}" = "/" ]; then
        fail "${name} normalizes to /; refusing to delete"
    fi

    for allowed in "${MODELS_HOST_PATH}" "${CUSTOM_NODES_HOST_PATH}" \
                   "${OUTPUT_HOST_PATH}" "${INPUT_HOST_PATH}" \
                   "${USER_HOST_PATH}" "${TRACKING_HOST_PATH:-}"; do
        if [ "${path}" = "${allowed}" ]; then
            printf '%s' "${resolved}"
            return 0
        fi
    done
    fail "${name}=${path} is not one of the six configured *_HOST_PATH paths; refusing to delete"
}

# Warn when a release checkout keeps its ledger inside the checkout while
# pointing the other persistent data directories at shared host paths. That
# combination silently splits job history whenever a new release directory is
# extracted. The check only reports; it never changes configured paths.
warn_if_tracking_is_checkout_local() {
    local repo_real tracking_real path path_real external=0
    repo_real="$(realpath -m "${REPO_ROOT:?REPO_ROOT is unset}")"
    tracking_real="$(realpath -m "${TRACKING_HOST_PATH:-./data/tracking}")"

    case "${tracking_real}" in
        "${repo_real}"|"${repo_real}"/*)
            ;;
        *)
            return 0
            ;;
    esac

    for path in "${MODELS_HOST_PATH:-}" "${CUSTOM_NODES_HOST_PATH:-}" \
                "${OUTPUT_HOST_PATH:-}" "${INPUT_HOST_PATH:-}" \
                "${USER_HOST_PATH:-}"; do
        [ -n "${path}" ] || continue
        path_real="$(realpath -m "${path}")"
        case "${path_real}" in
            "${repo_real}"|"${repo_real}"/*)
                ;;
            *)
                external=1
                break
                ;;
        esac
    done

    if [ "${external}" -eq 1 ]; then
        log "WARN" "TRACKING_HOST_PATH=${TRACKING_HOST_PATH:-./data/tracking} is inside this checkout while other data directories are external; set TRACKING_HOST_PATH to a stable shared directory or history will disappear when switching release directories"
    fi
}

# Exact uppercase YES gate. ASSUME_YES=1 is a test hook only, never documented
# for normal use.
confirm_yes() {
    local prompt="$1"
    local reply
    if [ "${ASSUME_YES:-0}" = "1" ]; then
        log "WARN" "ASSUME_YES=1 set; skipping interactive confirmation"
        return 0
    fi
    printf '%s' "${prompt}"
    read -r reply
    if [ "${reply}" != "YES" ]; then
        fail "aborted: exact uppercase YES was not typed"
    fi
}

# aria2c reads the lowercase proxy environment variables, while compose and
# 'docker run' forward only the uppercase names. Mirror the uppercase values
# into the lowercase names before any download starts.
export_lowercase_proxy_env() {
    if [ -n "${HTTP_PROXY:-}" ]; then
        export http_proxy="${HTTP_PROXY}"
    fi
    if [ -n "${HTTPS_PROXY:-}" ]; then
        export https_proxy="${HTTPS_PROXY}"
    fi
    if [ -n "${NO_PROXY:-}" ]; then
        export no_proxy="${NO_PROXY}"
    fi
}

# A delete must never race a live container: the caller runs compose down
# first and then proves the container is really gone.
assert_container_stopped() {
    local running
    running="$(docker ps -q --filter "name=^comfyui$")"
    if [ -n "${running}" ]; then
        fail "container comfyui is still running after down; refusing to delete"
    fi
}
