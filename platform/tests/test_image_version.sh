#!/bin/bash
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${TESTS_DIR}/../.." && pwd)"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TEMP_DIR}"' EXIT

# shellcheck source=../scripts/image_version.sh
source "${REPO_ROOT}/platform/scripts/image_version.sh"

assert_equal() {
    local expected="$1" actual="$2" message="$3"
    if [[ "${expected}" != "${actual}" ]]; then
        printf 'FAIL: %s (expected %s, got %s)\n' "${message}" "${expected}" "${actual}" >&2
        exit 1
    fi
}

assert_fails() {
    local message="$1"
    shift
    if "$@" >/dev/null 2>&1; then
        printf 'FAIL: %s was not rejected\n' "${message}" >&2
        exit 1
    fi
}

write_env() {
    local root="$1" tag="$2" commit="$3"
    mkdir -p "${root}"
    cat > "${root}/.env" <<EOF
COMFYUI_IMAGE_TAG=${tag}
COMFYUI_COMMIT=${commit}
HARBOR_REGISTRY=harbor.example.test:8443
HARBOR_PROJECT=ai-paas
HARBOR_USERNAME=robot
HARBOR_PASSWORD=secret-not-echoed
HARBOR_COMFYUI_REPO=comfyui
EOF
}

commit_sha='6e8488ef986067631e9c86e2a14360644b105663'

version_root="${TEMP_DIR}/version"
write_env "${version_root}" '2.6.0-dirty.0123456789' "${commit_sha}"
assert_equal '2.6.0-dirty.0123456789' \
    "$(resolve_comfyui_image_tag "${version_root}")" \
    'image tag comes from root .env'
assert_equal "${commit_sha}" \
    "$(resolve_comfyui_commit "${version_root}")" \
    'source commit comes from root .env'
assert_equal 'harbor.example.test:8443/ai-paas/comfyui:2.6.0-dirty.0123456789' \
    "$(resolve_comfyui_harbor_image_ref "${version_root}")" \
    'Harbor image reference comes from root .env'

# The image tag is independent of the release manifest and Git history.
write_env "${version_root}" '9.9.9' "${commit_sha}"
assert_equal '9.9.9' "$(resolve_comfyui_image_tag "${version_root}")" \
    'image tag is not derived from release manifest or Git'

write_env "${version_root}" '' "${commit_sha}"
assert_fails 'empty COMFYUI_IMAGE_TAG' resolve_comfyui_image_tag "${version_root}"

write_env "${version_root}" 'bad/tag' "${commit_sha}"
assert_fails 'path in COMFYUI_IMAGE_TAG' resolve_comfyui_image_tag "${version_root}"

write_env "${version_root}" '2.6.0' 'not-a-sha'
assert_fails 'invalid COMFYUI_COMMIT' resolve_comfyui_commit "${version_root}"

rm -f "${version_root}/.env"
assert_fails 'missing root .env' resolve_comfyui_image_tag "${version_root}"

# ComfyUI Compose entries must fail closed instead of falling back to a
# hardcoded version when .env is incomplete.
if grep -q 'dirty\.manual' "${REPO_ROOT}/docker-compose.yml"; then
    printf 'FAIL: docker-compose.yml still contains a manual image-tag fallback\n' >&2
    exit 1
fi
if ! grep -q 'COMFYUI_IMAGE_TAG:?set COMFYUI_IMAGE_TAG in .env' "${REPO_ROOT}/docker-compose.yml"; then
    printf 'FAIL: docker-compose.yml does not require COMFYUI_IMAGE_TAG from .env\n' >&2
    exit 1
fi
if ! grep -q 'COMFYUI_COMMIT:?set COMFYUI_COMMIT in .env' "${REPO_ROOT}/docker-compose.yml"; then
    printf 'FAIL: docker-compose.yml does not require COMFYUI_COMMIT from .env\n' >&2
    exit 1
fi

printf 'PASS: .env ComfyUI version resolution\n'
