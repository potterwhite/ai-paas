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

write_manifest() {
    local root="$1" version="$2"
    printf '{\n  ".": "%s"\n}\n' "${version}" > "${root}/.release-please-manifest.json"
}

release_dir="${TEMP_DIR}/release"
mkdir -p "${release_dir}"
write_manifest "${release_dir}" 2.6.0
actual="$(resolve_comfyui_image_tag "${release_dir}")"
assert_equal '2.6.0' "${actual}" 'release source tree uses bare manifest version'

parent_repo="${TEMP_DIR}/parent"
mkdir -p "${parent_repo}/nested-release"
write_manifest "${parent_repo}/nested-release" 2.6.0
git -C "${parent_repo}" init -q
git -C "${parent_repo}" config user.email 'test@example.com'
git -C "${parent_repo}" config user.name 'Test User'
git -C "${parent_repo}" add .
git -C "${parent_repo}" commit -qm 'parent repository'
actual="$(resolve_comfyui_image_tag "${parent_repo}/nested-release")"
assert_equal '2.6.0' "${actual}" 'nested release tree ignores an enclosing Git repository'

git_repo="${TEMP_DIR}/checkout"
mkdir -p "${git_repo}"
write_manifest "${git_repo}" 2.6.0
git -C "${git_repo}" init -q
git -C "${git_repo}" config user.email 'test@example.com'
git -C "${git_repo}" config user.name 'Test User'
git -C "${git_repo}" add .
git -C "${git_repo}" commit -qm 'prepare release'
short_sha="$(git -C "${git_repo}" rev-parse --short=10 HEAD)"
actual="$(resolve_comfyui_image_tag "${git_repo}")"
assert_equal "2.6.0-dirty.${short_sha}" "${actual}" 'untagged checkout gets a dirty tag'

git -C "${git_repo}" tag v2.6.0
actual="$(resolve_comfyui_image_tag "${git_repo}")"
assert_equal '2.6.0' "${actual}" 'exact release tag gets the bare version'

write_manifest "${git_repo}" 2.6.1
set +e
mismatch_output="$(resolve_comfyui_image_tag "${git_repo}" 2>&1)"
mismatch_status=$?
set -e
if [[ ${mismatch_status} -eq 0 || "${mismatch_output}" != *'does not match manifest version'* ]]; then
    printf 'FAIL: mismatched tag/manifest was not rejected clearly: %s\n' "${mismatch_output}" >&2
    exit 1
fi

manifest_version="$(sed -n 's/.*"\.":[[:space:]]*"\([0-9][^"]*\)".*/\1/p' \
    "${REPO_ROOT}/.release-please-manifest.json" | head -n 1)"
compose_fallback="$(sed -n 's/.*COMFYUI_IMAGE_TAG:-\([^}]*\)}.*/\1/p' \
    "${REPO_ROOT}/docker-compose.yml" | head -n 1)"
assert_equal "${manifest_version}-dirty.manual" "${compose_fallback}" \
    'direct-compose fallback tracks the manifest version'

printf 'PASS: ComfyUI image tag resolution\n'
