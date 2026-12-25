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

# Read the root .env file as the single source of truth for ComfyUI versions and
# Harbor registry settings. No manifest, Git suffix, or Compose fallback is used.
_ai_paas_env_value() {
    local env_file="$1" key="$2" line value
    [[ -f "${env_file}" ]] || return 1
    line="$(grep -E "^[[:space:]]*${key}=" "${env_file}" | tail -n 1 || true)"
    [[ -n "${line}" ]] || return 1
    value="${line#*=}"
    value="${value%$'\r'}"
    if [[ ${#value} -ge 2 ]]; then
        local first="${value:0:1}" last="${value: -1}"
        if [[ "${first}" == "${last}" && ( "${first}" == '"' || "${first}" == "'" ) ]]; then
            value="${value:1:${#value}-2}"
        fi
    fi
    printf '%s\n' "${value}"
}

_comfyui_env_file() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    if [[ -z "${repo_root}" ]]; then
        echo 'ERROR: repository root is required to read .env' >&2
        return 1
    fi
    if [[ ! -f "${repo_root}/.env" ]]; then
        echo "ERROR: ${repo_root}/.env not found; it is the single source of truth" >&2
        return 1
    fi
    printf '%s\n' "${repo_root}/.env"
}

validate_comfyui_image_tag() {
    local tag="$1"
    if [[ -z "${tag}" ]]; then
        echo 'ERROR: COMFYUI_IMAGE_TAG must be set in .env' >&2
        return 1
    fi
    if [[ ! "${tag}" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
        echo "ERROR: invalid COMFYUI_IMAGE_TAG in .env: ${tag}" >&2
        return 1
    fi
}

validate_comfyui_commit() {
    local commit="$1"
    if [[ -z "${commit}" ]]; then
        echo 'ERROR: COMFYUI_COMMIT must be set in .env' >&2
        return 1
    fi
    if [[ ! "${commit}" =~ ^[0-9a-f]{40}$ ]]; then
        echo "ERROR: COMFYUI_COMMIT in .env must be a full 40-character lowercase SHA: ${commit}" >&2
        return 1
    fi
}

resolve_comfyui_image_tag() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    local env_file tag

    env_file="$(_comfyui_env_file "${repo_root}")" || return 1
    tag="$(_ai_paas_env_value "${env_file}" COMFYUI_IMAGE_TAG)" || {
        echo 'ERROR: COMFYUI_IMAGE_TAG must be set in .env' >&2
        return 1
    }
    validate_comfyui_image_tag "${tag}" || return 1
    printf '%s\n' "${tag}"
}

resolve_comfyui_commit() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    local env_file commit

    env_file="$(_comfyui_env_file "${repo_root}")" || return 1
    commit="$(_ai_paas_env_value "${env_file}" COMFYUI_COMMIT)" || {
        echo 'ERROR: COMFYUI_COMMIT must be set in .env' >&2
        return 1
    }
    validate_comfyui_commit "${commit}" || return 1
    printf '%s\n' "${commit}"
}

# Export the exact values from root .env for every controller build/start path.
configure_comfyui_image_tag() {
    local repo_root="${REPO_ROOT:-}"

    COMFYUI_IMAGE_TAG="$(resolve_comfyui_image_tag "${repo_root}")" || return 1
    COMFYUI_COMMIT="$(resolve_comfyui_commit "${repo_root}")" || return 1
    COMFYUI_LOCAL_IMAGE="comfyui-local:${COMFYUI_IMAGE_TAG}"
    export COMFYUI_IMAGE_TAG COMFYUI_COMMIT COMFYUI_LOCAL_IMAGE
    log_info "ComfyUI image version: ${COMFYUI_IMAGE_TAG} (from .env)"
    log_info "ComfyUI source commit: ${COMFYUI_COMMIT} (from .env)"
}

# Load Harbor settings from root .env into HARBOR_* variables. Credentials are
# validated by the registry commands that need them; version/build commands only
# need COMFYUI_* and must continue to work while Harbor is unconfigured.
load_comfyui_harbor_config() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    local env_file registry project repository

    env_file="$(_comfyui_env_file "${repo_root}")" || return 1
    registry="$(_ai_paas_env_value "${env_file}" HARBOR_REGISTRY)" || {
        echo 'ERROR: HARBOR_REGISTRY must be set in .env' >&2
        return 1
    }
    project="$(_ai_paas_env_value "${env_file}" HARBOR_PROJECT)" || {
        echo 'ERROR: HARBOR_PROJECT must be set in .env' >&2
        return 1
    }
    HARBOR_USERNAME="$(_ai_paas_env_value "${env_file}" HARBOR_USERNAME || true)"
    HARBOR_PASSWORD="$(_ai_paas_env_value "${env_file}" HARBOR_PASSWORD || true)"
    repository="$(_ai_paas_env_value "${env_file}" HARBOR_COMFYUI_REPO || true)"

    [[ -n "${registry}" ]] || {
        echo 'ERROR: HARBOR_REGISTRY is empty in .env' >&2
        return 1
    }
    [[ -n "${project}" ]] || {
        echo 'ERROR: HARBOR_PROJECT is empty in .env' >&2
        return 1
    }
    [[ -n "${repository}" ]] || repository='comfyui'

    if [[ "${registry}" == *'://'* || ! "${registry}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*(:[0-9]+)?$ ]]; then
        echo "ERROR: HARBOR_REGISTRY in .env must be host[:port] without scheme or path: ${registry}" >&2
        return 1
    fi
    if [[ ! "${project}" =~ ^[a-z0-9][a-z0-9._-]*$ ]]; then
        echo "ERROR: HARBOR_PROJECT in .env must be a lowercase Harbor project name: ${project}" >&2
        return 1
    fi
    if [[ ! "${repository}" =~ ^[a-z0-9][a-z0-9._/-]*$ ]]; then
        echo "ERROR: HARBOR_COMFYUI_REPO in .env is invalid: ${repository}" >&2
        return 1
    fi

    HARBOR_REGISTRY="${registry}"
    HARBOR_PROJECT="${project}"
    HARBOR_COMFYUI_REPO="${repository}"
    export HARBOR_REGISTRY HARBOR_PROJECT HARBOR_COMFYUI_REPO
}

resolve_comfyui_harbor_image_ref() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    local tag

    load_comfyui_harbor_config "${repo_root}" || return 1
    tag="$(resolve_comfyui_image_tag "${repo_root}")" || return 1
    printf '%s/%s/%s:%s\n' \
        "${HARBOR_REGISTRY}" "${HARBOR_PROJECT}" "${HARBOR_COMFYUI_REPO}" "${tag}"
}
