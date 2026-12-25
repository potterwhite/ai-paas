#!/usr/bin/env bash
# Verify that prepare keeps parent stages, child operations and final statuses
# in one stable hierarchy. All downloads and container operations are mocked.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/data_models.sh
source "${repo_root}/platform/scripts/data_models.sh"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

assert_contains() {
    local haystack="$1" needle="$2"
    [[ "${haystack}" == *"${needle}"* ]] || fail "missing output: ${needle}"
}

tmp_models="$(mktemp -d)"
trap 'rm -rf "${tmp_models}"' EXIT
MODELS_DIR="${tmp_models}"

# Exercise the real vLLM stage numbering without hashing or downloading models.
libfetch_require() { :; }
_download_vllm_model() { log_info "mocked model verification: $1"; }
vllm_output="$(_download_all_vllm_models '2' 2>&1)"
for expected in \
    '[2.2]' \
    'Model 1/2: qwen' \
    '[2.3]' \
    'Model 2/2: gemma' \
    '[2.4]' \
    'vLLM result and start commands' \
    '[2.5]'; do
    assert_contains "${vllm_output}" "${expected}"
done

# Exercise the parent flow and summary without touching Docker or model trees.
check_dir() { :; }
ensure_models_link() { log_info 'Models symlink OK (mocked)'; }
prepare_vllm_info() { :; }
_download_all_vllm_models() { :; }
prepare_idphoto() { IDPHOTO_PREPARE_RESULT='ok'; }
prepare_comfyui() { COMFY_PREPARE_RESULT='skipped'; }

prepare_output="$(prepare 2>&1)"
for expected in \
    '[1/5] Preflight' \
    '[1.1]' \
    '[1.2]' \
    'Models symlink OK (mocked)' \
    '[2/5] vLLM models' \
    '[3/5] idphoto' \
    '[4/5] ComfyUI' \
    '[5/5] Preparation summary' \
    '1. Preflight      : OK' \
    '2. vLLM models    : OK' \
    '3. idphoto        : OK' \
    '4. ComfyUI        : SKIPPED (download declined)'; do
    assert_contains "${prepare_output}" "${expected}"
done

if [[ "${prepare_output}" == *'[1/4]'* ]]; then
    fail "obsolete four-stage numbering is still present"
fi

printf 'PASS: prepare output hierarchy\n'
