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

# Self-built image operations. All ComfyUI image lifecycle actions go through
# paas-controller.sh so versions, Compose interpolation, and Harbor credentials
# come from the root .env.

HARBOR_DOCKER_CONFIG=""

_harbor_cleanup_docker_config() {
    if [[ -n "${HARBOR_DOCKER_CONFIG:-}" && -d "${HARBOR_DOCKER_CONFIG}" ]]; then
        rm -rf "${HARBOR_DOCKER_CONFIG}"
    fi
}

_harbor_init_docker_config() {
    HARBOR_DOCKER_CONFIG="$(mktemp -d)" || return 1
    chmod 700 "${HARBOR_DOCKER_CONFIG}"
    trap _harbor_cleanup_docker_config EXIT
}

_harbor_docker() {
    DOCKER_CONFIG="${HARBOR_DOCKER_CONFIG}" docker "$@"
}

_harbor_require_credentials() {
    if [[ -z "${HARBOR_USERNAME:-}" || -z "${HARBOR_PASSWORD:-}" ]]; then
        log_error "HARBOR_USERNAME and HARBOR_PASSWORD must be set in .env"
        return 1
    fi
}

_harbor_login() {
    if ! printf '%s' "${HARBOR_PASSWORD}" | \
        DOCKER_CONFIG="${HARBOR_DOCKER_CONFIG}" docker login \
            "${HARBOR_REGISTRY}" --username "${HARBOR_USERNAME}" \
            --password-stdin >/dev/null; then
        log_error "Harbor login failed for ${HARBOR_REGISTRY}"
        return 1
    fi
}

push_comfyui_image() {
    check_dir
    configure_comfyui_image_tag || return 1
    load_comfyui_harbor_config "${REPO_ROOT}" || return 1

    local remote_image="${HARBOR_REGISTRY}/${HARBOR_PROJECT}/${HARBOR_COMFYUI_REPO}:${COMFYUI_IMAGE_TAG}"
    _harbor_require_credentials || return 1

    if ! docker image inspect "${COMFYUI_LOCAL_IMAGE}" >/dev/null 2>&1; then
        log_error "Local image not found: ${COMFYUI_LOCAL_IMAGE}"
        log_info "Build it first with: ./paas-controller.sh image build comfyui"
        return 1
    fi

    _harbor_init_docker_config || return 1
    _harbor_login || return 1

    log_info "Tagging ${COMFYUI_LOCAL_IMAGE} -> ${remote_image}"
    if ! _harbor_docker tag "${COMFYUI_LOCAL_IMAGE}" "${remote_image}"; then
        log_error "Failed to tag ${COMFYUI_LOCAL_IMAGE} as ${remote_image}"
        return 1
    fi

    log_info "Pushing ${remote_image} ..."
    if ! _harbor_docker push "${remote_image}"; then
        log_error "Failed to push ${remote_image}"
        return 1
    fi
    _harbor_docker image rm "${remote_image}" >/dev/null 2>&1 || true

    log_info "Pushed: ${remote_image}"
}

pull_comfyui_image() {
    check_dir
    configure_comfyui_image_tag || return 1
    load_comfyui_harbor_config "${REPO_ROOT}" || return 1

    local remote_image="${HARBOR_REGISTRY}/${HARBOR_PROJECT}/${HARBOR_COMFYUI_REPO}:${COMFYUI_IMAGE_TAG}" state
    _harbor_require_credentials || return 1

    _harbor_init_docker_config || return 1
    _harbor_login || return 1

    log_info "Pulling ${remote_image} ..."
    if ! _harbor_docker pull "${remote_image}"; then
        log_error "Failed to pull ${remote_image}"
        return 1
    fi
    _harbor_docker tag "${remote_image}" "${COMFYUI_LOCAL_IMAGE}" || {
        log_error "Failed to tag ${remote_image} as ${COMFYUI_LOCAL_IMAGE}"
        return 1
    }
    _harbor_docker image rm "${remote_image}" >/dev/null 2>&1 || true
    log_info "Pulled and tagged: ${COMFYUI_LOCAL_IMAGE}"
    log_info "Remote reference: ${remote_image}"

    # Keep the normal Router-managed lifecycle: only refresh a stopped container
    # record. Never stop a running workload as a side effect of an image pull.
    state="$(docker inspect -f '{{.State.Status}}' ai_comfyui 2>/dev/null || echo absent)"
    case "${state}" in
        running)
            log_warn "ai_comfyui is running; stop it and run ./paas-controller.sh start-all to use the pulled image."
            ;;
        absent)
            log_info "No ai_comfyui container yet; create it with ./paas-controller.sh start-all."
            ;;
        *)
            log_info "Recreating stopped ai_comfyui with the pulled image..."
            if ! docker rm ai_comfyui >/dev/null; then
                log_error "Could not remove stopped ai_comfyui; recreate it with ./paas-controller.sh start-all"
                return 1
            fi
            create_gpu_containers || return 1
            ;;
    esac
}

show_image_help() {
    cat <<'EOF'
Image Management:
  image build comfyui    Build comfyui-local:<COMFYUI_IMAGE_TAG> from .env
  image pull comfyui     Pull <HARBOR_REGISTRY>/<HARBOR_PROJECT>/<HARBOR_COMFYUI_REPO>:<TAG>
                         and tag it as comfyui-local:<TAG>
  image push comfyui     Push the local ComfyUI image to Harbor

All versions and Harbor values come from the root .env:
  COMFYUI_COMMIT, COMFYUI_IMAGE_TAG,
  HARBOR_REGISTRY, HARBOR_PROJECT, HARBOR_USERNAME, HARBOR_PASSWORD,
  HARBOR_COMFYUI_REPO
EOF
}

image_command() {
    local action="${1:-help}" target="${2:-}"

    case "${action}" in
        help|--help|-h)
            show_image_help
            ;;
        build|pull|push)
            if [[ "${target}" != "comfyui" ]]; then
                log_error "Usage: ./paas-controller.sh image ${action} comfyui"
                return 1
            fi
            case "${action}" in
                build) build_comfyui_image ;;
                pull) pull_comfyui_image ;;
                push) push_comfyui_image ;;
            esac
            ;;
        *)
            log_error "Unknown image action: ${action}"
            show_image_help
            return 1
            ;;
    esac
}
