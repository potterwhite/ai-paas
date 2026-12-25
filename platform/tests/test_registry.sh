#!/bin/bash
# Exercise the ai-paas image command path with a fake docker binary; no real
# registry or container operation is performed.
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd "${TESTS_DIR}/../.." && pwd)"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TEMP_DIR}"' EXIT

repo_root="${TEMP_DIR}/repo"
mkdir -p "${repo_root}"
cat > "${repo_root}/.env" <<'EOF'
COMFYUI_IMAGE_TAG=2.6.0-dirty.test
COMFYUI_COMMIT=6e8488ef986067631e9c86e2a14360644b105663
HARBOR_REGISTRY=harbor.example.test:8443
HARBOR_PROJECT=ai-paas
HARBOR_USERNAME=robot
HARBOR_PASSWORD=super-secret-password
HARBOR_COMFYUI_REPO=comfyui
EOF

fake_bin="${TEMP_DIR}/bin"
mkdir -p "${fake_bin}"
cat > "${fake_bin}/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${DOCKER_CALL_LOG}"
case "${1:-}" in
    login) cat >/dev/null ;;
    inspect) printf 'absent\n' ;;
esac
exit 0
EOF
chmod +x "${fake_bin}/docker"
export DOCKER_CALL_LOG="${TEMP_DIR}/docker.log"
export PATH="${fake_bin}:${PATH}"

# shellcheck source=../scripts/image_version.sh
source "${SOURCE_ROOT}/platform/scripts/image_version.sh"
# shellcheck source=../scripts/registry.sh
source "${SOURCE_ROOT}/platform/scripts/registry.sh"

log_info() { :; }
log_warn() { :; }
log_error() { printf 'ERROR: %s\n' "$1" >&2; }
check_dir() { :; }
REPO_ROOT="${repo_root}"

assert_log_contains() {
    local needle="$1"
    grep -qF -- "${needle}" "${DOCKER_CALL_LOG}" || {
        printf 'FAIL: docker call log missing: %s\n' "${needle}" >&2
        cat "${DOCKER_CALL_LOG}" >&2
        exit 1
    }
}

push_comfyui_image
assert_log_contains 'login harbor.example.test:8443 --username robot --password-stdin'
assert_log_contains 'tag comfyui-local:2.6.0-dirty.test harbor.example.test:8443/ai-paas/comfyui:2.6.0-dirty.test'
assert_log_contains 'push harbor.example.test:8443/ai-paas/comfyui:2.6.0-dirty.test'
if grep -qF 'super-secret-password' "${DOCKER_CALL_LOG}"; then
    printf 'FAIL: Harbor password appeared in docker arguments\n' >&2
    exit 1
fi

_harbor_cleanup_docker_config
HARBOR_DOCKER_CONFIG=""
: > "${DOCKER_CALL_LOG}"

pull_comfyui_image
assert_log_contains 'pull harbor.example.test:8443/ai-paas/comfyui:2.6.0-dirty.test'
assert_log_contains 'tag harbor.example.test:8443/ai-paas/comfyui:2.6.0-dirty.test comfyui-local:2.6.0-dirty.test'

# Missing push credentials must fail before login/push.
sed -i 's/^HARBOR_USERNAME=.*/HARBOR_USERNAME=/' "${repo_root}/.env"
: > "${DOCKER_CALL_LOG}"
if push_comfyui_image >/dev/null 2>&1; then
    printf 'FAIL: push succeeded with empty Harbor username\n' >&2
    exit 1
fi
if grep -qE '(^| )(login|push) ' "${DOCKER_CALL_LOG}"; then
    printf 'FAIL: docker login/push ran before Harbor credentials were validated\n' >&2
    exit 1
fi

printf 'PASS: Harbor image commands\n'
