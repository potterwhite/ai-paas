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
# Script Name: fetch.sh
# Description: Single-asset fetchers with byte-size and sha256 verification.
#              This file is sourced by the ai-paas container entrypoint and
#              scripts/prepare-runner.sh, never executed directly. common.sh
#              (log/fail) must be loaded first, and REPO_ROOT must point at
#              the prepare toolkit root.
################################################################################

# Map the first component of a manifest target_dir to its *_HOST_PATH value.
# models/vae -> $MODELS_HOST_PATH, user/default/workflows -> $USER_HOST_PATH ...
asset_host_root() {
    local target_dir="$1"
    local top
    top="${target_dir%%/*}"
    case "${top}" in
        models)
            printf '%s' "${MODELS_HOST_PATH:?MODELS_HOST_PATH is unset}"
            ;;
        user)
            printf '%s' "${USER_HOST_PATH:?USER_HOST_PATH is unset}"
            ;;
        input)
            printf '%s' "${INPUT_HOST_PATH:?INPUT_HOST_PATH is unset}"
            ;;
        custom_nodes)
            printf '%s' "${CUSTOM_NODES_HOST_PATH:?CUSTOM_NODES_HOST_PATH is unset}"
            ;;
        *)
            fail "unknown asset root '${top}' in target_dir '${target_dir}'"
            ;;
    esac
}

# Join the host root, the path below the top-level directory and the file name.
asset_dest_path() {
    local target_dir="$1"
    local filename="$2"
    local root sub
    root="$(asset_host_root "${target_dir}")"
    if [[ "${target_dir}" == */* ]]; then
        sub="${target_dir#*/}"
        printf '%s/%s/%s' "${root}" "${sub}" "${filename}"
    else
        printf '%s/%s' "${root}" "${filename}"
    fi
}

# Return 0 when a previously verified checksum sidecar is still fresh. The
# sidecar stores only the expected manifest hash. Its mtime must not be older
# than the model's mtime, so replacing or touching the model invalidates it.
asset_checksum_cached() {
    local path="$1"
    local expected_sha="$2"
    local sidecar stored dest_mtime sidecar_mtime

    if [ -z "${expected_sha}" ] || [ "${expected_sha}" = "-" ]; then
        return 1
    fi
    sidecar="${path}.sha256"
    if [ ! -f "${sidecar}" ]; then
        return 1
    fi
    stored="$(cat "${sidecar}" 2>/dev/null || true)"
    if [ "${stored}" != "${expected_sha}" ]; then
        return 1
    fi
    dest_mtime="$(stat -c %Y "${path}" 2>/dev/null || true)"
    sidecar_mtime="$(stat -c %Y "${sidecar}" 2>/dev/null || true)"
    if [ -z "${dest_mtime}" ] || [ -z "${sidecar_mtime}" ]; then
        return 1
    fi
    [ "${sidecar_mtime}" -ge "${dest_mtime}" ]
}

# Atomically persist a hash after a successful full verification. A cache
# write failure must not turn an otherwise valid model into a prepare failure.
write_asset_checksum_cache() {
    local path="$1"
    local expected_sha="$2"
    local tmp

    if [ -z "${expected_sha}" ] || [ "${expected_sha}" = "-" ]; then
        return 0
    fi
    tmp="${path}.sha256.tmp.$$"
    if ! printf '%s\n' "${expected_sha}" > "${tmp}" \
       || ! mv -f "${tmp}" "${path}.sha256"; then
        rm -f "${tmp}"
        log "WARN" "could not save checksum cache for ${path}; next prepare will hash it again"
    fi
}

# Verify one asset file.
# Modes:
#   full   - byte size and sha256 must both match
#   cached - same checks as full; model sidecar caching is in verify_model
#   stat   - only the byte size must match (container startup fast path)
# Return 0 when the asset is valid, 1 when it is missing or wrong.
verify_asset() {
    local path="$1"
    local expected_bytes="$2"
    local expected_sha="$3"
    local mode="$4"
    local actual_bytes actual_sha

    if [ ! -f "${path}" ]; then
        return 1
    fi
    actual_bytes="$(stat -c '%s' "${path}")"
    if [ "${actual_bytes}" != "${expected_bytes}" ]; then
        return 1
    fi
    if { [ "${mode}" = "full" ] || [ "${mode}" = "cached" ]; } \
       && [ -n "${expected_sha}" ] && [ "${expected_sha}" != "-" ]; then
        actual_sha="$(sha256sum "${path}" | cut -d' ' -f1)"
        if [ "${actual_sha}" != "${expected_sha}" ]; then
            return 1
        fi
    fi
    return 0
}

# Verify a model, using a fresh checksum sidecar in cached mode. A cache miss
# still performs the full byte-size and sha256 check and then saves the cache.
# Modes:
#   cached - byte size, then sidecar hit or full sha256 (interactive default)
#   full   - always compute sha256, even when a sidecar exists
#   stat   - only the byte size (container startup fast path)
verify_model() {
    local path="$1"
    local expected_bytes="$2"
    local expected_sha="$3"
    local mode="$4"
    local verify_mode="${mode}"

    if [ "${mode}" = "cached" ] \
       && verify_asset "${path}" "${expected_bytes}" "${expected_sha}" stat \
       && asset_checksum_cached "${path}" "${expected_sha}"; then
        return 0
    fi
    if [ "${mode}" = "cached" ]; then
        verify_mode="full"
    fi
    if verify_asset "${path}" "${expected_bytes}" "${expected_sha}" "${verify_mode}"; then
        if [ "${mode}" = "cached" ] || [ "${mode}" = "full" ]; then
            write_asset_checksum_cache "${path}" "${expected_sha}"
        fi
        return 0
    fi
    return 1
}

# Move an existing but invalid asset aside so a failed verification never
# leaves a bad file silently in place. Works for directories too.
quarantine_asset() {
    local path="$1"
    local stamped
    stamped="${path}.bad-$(date '+%Y%m%d-%H%M%S')"
    mv "${path}" "${stamped}"
    if [ -f "${path}.sha256" ]; then
        mv "${path}.sha256" "${stamped}.sha256"
    fi
    log "WARN" "verification failed; moved existing asset to ${stamped}"
}

# Rewrite official Hugging Face URLs through HF_ENDPOINT when it is configured.
apply_hf_endpoint() {
    local url="$1"
    if [ -n "${HF_ENDPOINT:-}" ] && [[ "${url}" == https://huggingface.co/* ]]; then
        printf '%s/%s' "${HF_ENDPOINT%/}" "${url#https://huggingface.co/}"
    else
        printf '%s' "${url}"
    fi
}

# Report how many bytes are actually stored on disk for a file. aria2c runs
# with --file-allocation=none and writes 16 segments concurrently, so a partial
# file reports a nearly-final apparent size while most of it is sparse holes.
# Allocated blocks are the honest measure of download progress between retries.
file_allocated_bytes() {
    local path="$1"
    local info blocks unit
    info="$(stat -c '%b %B' "${path}" 2>/dev/null || true)"
    if [ -z "${info}" ]; then
        printf '0'
        return 0
    fi
    blocks="${info%% *}"
    unit="${info##* }"
    printf '%s' "$((blocks * unit))"
}

# Run one aria2c multi-connection transfer from $1 into the partial file $2.
# $3 is the expected sha256; "-" or empty skips aria2c's built-in check, while
# the caller's verification after the transfer stays authoritative either way.
aria2c_download() {
    local url="$1"
    local part="$2"
    local expected_sha="$3"
    local dir base args

    dir="$(dirname "${part}")"
    base="$(basename "${part}")"
    args=(
        --split=16
        --max-connection-per-server=16
        --min-split-size=1M
        --continue=true
        --allow-overwrite=true
        --auto-file-renaming=false
        --max-tries=5
        --retry-wait=2
        --timeout=30
        --lowest-speed-limit=32K
        --file-allocation=none
        --summary-interval=10
        --console-log-level=warn
        --log="${part}.aria2.log"
        --log-level=warn
        --dir="${dir}"
        --out="${base}"
    )
    if [ -n "${expected_sha}" ] && [ "${expected_sha}" != "-" ]; then
        args+=(--checksum="sha-256=${expected_sha}")
    fi
    aria2c "${args[@]}" "${url}"
}

# Download $1 into the partial file $2 with up to five resuming attempts.
# Progress is measured in allocated bytes. HTTP 429 rate limiting is waited out
# with a growing delay while keeping the partial file and its segment state.
# Two consecutive attempts that store no new bytes for another reason mean the
# partial file or its .aria2 control file is unusable (for example after
# kill -9); both are discarded so the next attempt starts cleanly. A single
# stalled attempt is treated as a transient network failure: the partial data
# is kept and the next attempt resumes from it.
download_model_with_retries() {
    local url="$1"
    local part="$2"
    local expected_sha="$3"
    local attempt before after stalled rate_limited delay
    local rate_limit_delays=(10 30 60 120)
    local max_attempts=5

    stalled=0
    for ((attempt = 1; attempt <= max_attempts; attempt++)); do
        before="$(file_allocated_bytes "${part}")"
        rm -f "${part}.aria2.log"
        if aria2c_download "${url}" "${part}" "${expected_sha}"; then
            rm -f "${part}.aria2.log"
            return 0
        fi
        after="$(file_allocated_bytes "${part}")"
        rate_limited=0
        if [ -f "${part}.aria2.log" ] && grep -q "status=429" "${part}.aria2.log"; then
            rate_limited=1
        fi
        rm -f "${part}.aria2.log"

        if [ "${rate_limited}" -eq 1 ]; then
            stalled=0
            if [ "${attempt}" -lt "${max_attempts}" ]; then
                delay="${rate_limit_delays[$((attempt - 1))]}"
                log "WARN" "download was rate limited (HTTP 429); waiting ${delay}s before retrying"
                sleep "${delay}"
                continue
            fi
            return 1
        fi

        if [ "${after}" -gt "${before}" ]; then
            stalled=0
        else
            stalled=$((stalled + 1))
        fi
        if [ "${attempt}" -eq "${max_attempts}" ]; then
            return 1
        fi
        if [ "${stalled}" -ge 2 ]; then
            log "WARN" "download made no progress for ${stalled} attempts; discarding partial file and restarting"
            rm -f "${part}" "${part}.aria2"
            stalled=0
        else
            log "WARN" "download attempt ${attempt} failed; resuming partial file"
        fi
    done
    return 1
}

# Print what a missing aria2c means for this container image. The project
# image installs aria2 in its Dockerfile, so absence points to an older or
# custom image that should be rebuilt. The package links stay for custom
# Dockerfiles only; installing aria2c on the host does not affect the container.
aria2c_image_hint() {
    printf '\nThe image normally installs aria2 in its Dockerfile. Rebuild an older image with:\n'
    printf '  ./paas-controller.sh image build comfyui\n'
    printf 'Then rerun:\n'
    printf '  ./paas-controller.sh prepare\n'
    printf '\nInstalling aria2c on the host does not affect ./paas-controller.sh prepare, which runs\n'
    printf 'inside this container image.\n'
    printf '\nCustom image / Dockerfile reference:\n'
    printf '  Official website:    https://aria2.github.io/\n'
    printf '  Source repository:   https://github.com/aria2/aria2\n'
    printf '  Ubuntu / Debian:\n'
    printf '    apt-get update\n'
    printf '    apt-get install -y aria2\n'
    printf '  Verify inside image: aria2c --version\n\n'
}

# Single-stream fallback used only when the user chooses it or when no
# terminal is available. wget reads the lowercase proxy variables mirrored by
# export_lowercase_proxy_env, and -c resumes into the same .part file used by
# the aria2c path.
wget_download() {
    local url="$1"
    local part="$2"
    wget -c --progress=dot:giga -O "${part}" "${url}"
}

# Chosen on the first model download and reused for the rest of this run:
# either "aria2c" or "wget". Empty means the choice has not been made yet.
MODEL_DOWNLOADER=""

# Decide how model files will be downloaded. aria2c is baked into the project
# image, so a missing aria2c means this container runs an old or custom image.
# An interactive terminal asks the user whether to stop and rebuild the image
# or to fall back to single-stream wget. Without a terminal (container
# entrypoint, CI, redirected input) the script falls back to wget automatically
# so a non-interactive run never hangs waiting for an answer.
select_model_downloader() {
    local reply

    if [ -n "${MODEL_DOWNLOADER}" ]; then
        return 0
    fi

    if command -v aria2c >/dev/null 2>&1; then
        MODEL_DOWNLOADER="aria2c"
        return 0
    fi

    log "WARN" "aria2c is missing from this container image; multi-connection downloads are unavailable"
    aria2c_image_hint
    if ! command -v wget >/dev/null 2>&1; then
        fail "neither aria2c nor wget is present in this container image; rebuild it with './paas-controller.sh image build comfyui'"
    fi

    if [ -t 0 ]; then
        while true; do
            printf 'Choose how to download model files:\n'
            printf "  1) stop now and rebuild the image with aria2c ('./paas-controller.sh image build comfyui')\n"
            printf '  2) fall back to single-stream wget (much slower)\n'
            printf 'Enter 1 or 2: '
            if ! read -r reply; then
                fail "aborted: no downloader choice received"
            fi
            case "${reply}" in
                1)
                    # A deliberate user choice is not an error; stop with a
                    # neutral notice and a non-zero exit so callers still know
                    # the preparation did not finish.
                    printf '\n'
                    log "INFO" "stopped at your request; nothing was downloaded"
                    printf "  Rebuild the image with './paas-controller.sh image build comfyui' so the container includes aria2c,\n"
                    printf "  then rerun './paas-controller.sh prepare'.\n"
                    exit 1
                    ;;
                2)
                    MODEL_DOWNLOADER="wget"
                    log "WARN" "falling back to single-stream wget; downloads will be much slower"
                    return 0
                    ;;
                *)
                    log "WARN" "invalid choice '${reply}'; enter 1 or 2"
                    ;;
            esac
        done
    fi

    MODEL_DOWNLOADER="wget"
    log "WARN" "falling back to single-stream wget; downloads will be much slower"
    return 0
}

# Download one model-sized file with aria2c when available, or wget when the
# user chose the fallback. The transfer writes into a .part sibling (with its
# .part.aria2 segment state) and the final name only appears after a
# successful full verification, so a crash, a bad URL or a checksum mismatch
# can never leave a half-file pretending to be a good asset.
fetch_model() {
    local source_url="$1"
    local dest="$2"
    local expected_bytes="$3"
    local expected_sha="$4"
    local mode="$5"
    local part url bad

    if verify_model "${dest}" "${expected_bytes}" "${expected_sha}" "${mode}"; then
        log "SKIP" "${dest} already present and verified"
        PREPARE_STATS_SKIP=$((PREPARE_STATS_SKIP + 1))
        return 0
    fi
    if [ -f "${dest}" ]; then
        quarantine_asset "${dest}"
    fi

    url="$(apply_hf_endpoint "${source_url}")"
    mkdir -p "$(dirname "${dest}")"
    part="${dest}.part"

    # A partial file left by an earlier run may already be complete (for
    # example, interrupted between download and install): adopt it as is.
    if [ -f "${part}" ] && verify_asset "${part}" "${expected_bytes}" "${expected_sha}" full; then
        rm -f "${part}.aria2" "${part}.aria2.log"
        mv "${part}" "${dest}"
        write_asset_checksum_cache "${dest}" "${expected_sha}"
        PREPARE_STATS_FETCH=$((PREPARE_STATS_FETCH + 1))
        log "INFO" "verified and installed existing partial download ${dest}"
        return 0
    fi

    if [ -f "${part}.aria2" ] && ! command -v aria2c >/dev/null 2>&1; then
        log "WARN" "aria2c is missing from this container image; a partial aria2c download cannot be resumed with wget"
        aria2c_image_hint
        fail "a partial aria2c download exists at ${part}; rebuild the image with aria2c to resume it instead of risking corruption with wget"
    fi
    select_model_downloader
    if [ "${MODEL_DOWNLOADER}" = "aria2c" ]; then
        log "INFO" "downloading ${url} with aria2c (16 parallel connections)"
        # aria2c reads http_proxy/https_proxy/no_proxy from the environment;
        # export_lowercase_proxy_env mirrors the .env values into those names.
        if ! download_model_with_retries "${url}" "${part}" "${expected_sha}"; then
            fail "download failed for ${url}; partial file kept at ${part} for resume"
        fi
    else
        log "INFO" "downloading ${url} with wget (single stream)"
        if ! wget_download "${url}" "${part}"; then
            fail "download failed for ${url}; partial file kept at ${part} for resume"
        fi
    fi
    if ! verify_asset "${part}" "${expected_bytes}" "${expected_sha}" full; then
        bad="${part}.bad-$(date '+%Y%m%d-%H%M%S')"
        mv "${part}" "${bad}"
        rm -f "${part}.aria2"
        fail "downloaded file failed byte/sha256 verification; moved aside to ${bad}"
    fi
    rm -f "${part}.aria2"
    mv "${part}" "${dest}"
    write_asset_checksum_cache "${dest}" "${expected_sha}"
    PREPARE_STATS_FETCH=$((PREPARE_STATS_FETCH + 1))
    log "INFO" "verified and installed ${dest}"
}

# Copy a workflow shipped inside the repository's assets/workflows directory.
fetch_bundled() {
    local source_kind="$1"
    local dest="$2"
    local expected_bytes="$3"
    local expected_sha="$4"
    local mode="$5"
    local src

    if [ "${source_kind}" != "bundled" ]; then
        fail "workflow assets must use source 'bundled', got '${source_kind}'"
    fi
    if verify_asset "${dest}" "${expected_bytes}" "${expected_sha}" "${mode}"; then
        log "SKIP" "${dest} already present and verified"
        PREPARE_STATS_SKIP=$((PREPARE_STATS_SKIP + 1))
        return 0
    fi
    if [ -f "${dest}" ]; then
        quarantine_asset "${dest}"
    fi

    src="${REPO_ROOT}/assets/workflows/$(basename "${dest}")"
    if [ ! -f "${src}" ]; then
        fail "bundled asset missing from repository: ${src}"
    fi
    mkdir -p "$(dirname "${dest}")"
    cp "${src}" "${dest}.tmp"
    if ! verify_asset "${dest}.tmp" "${expected_bytes}" "${expected_sha}" full; then
        rm -f "${dest}.tmp"
        fail "bundled copy failed verification: ${src}"
    fi
    mv "${dest}.tmp" "${dest}"
    PREPARE_STATS_FETCH=$((PREPARE_STATS_FETCH + 1))
    log "INFO" "installed bundled workflow ${dest}"
}

# Clone one custom node repository at a pinned commit.
# Source syntax: git+<clone-url>@<40-char-commit-sha>
# The sha256 column carries the commit SHA and the bytes column must be "-".
# The .git metadata is kept on purpose: it is how an already-installed node is
# verified on the next run, and it matches the layout ComfyUI-Manager creates.
# A file:// URL works for offline fixture tests.
fetch_node() {
    local source_ref="$1"
    local dest="$2"
    local expected_bytes="$3"
    local expected_commit="$4"
    local mode="$5"
    local url ref staging head

    if [ "${expected_bytes}" != "-" ]; then
        fail "node rows use bytes '-', got '${expected_bytes}'"
    fi
    if [ -d "${dest}/.git" ]; then
        # safe.directory is scoped to this one invocation: after the ownership
        # pass the node dir is owned by the container uid, not the host user.
        head="$(git -c "safe.directory=${dest}" -C "${dest}" rev-parse HEAD 2>/dev/null || true)"
        if [ "${head}" = "${expected_commit}" ]; then
            log "SKIP" "${dest} already at ${expected_commit}"
            PREPARE_STATS_SKIP=$((PREPARE_STATS_SKIP + 1))
            return 0
        fi
        quarantine_asset "${dest}"
    fi

    if [[ "${source_ref}" != git+*@* ]]; then
        fail "node source must be git+<url>@<commit-sha>, got '${source_ref}'"
    fi
    url="${source_ref#git+}"
    ref="${url##*@}"
    url="${url%@*}"
    staging="${dest}.part"
    rm -rf "${staging}"
    mkdir -p "$(dirname "${dest}")"
    log "INFO" "cloning node ${url} at ${ref}"
    # safe.directory='*' is scoped to this invocation: in the prepare container
    # a file:// source can be owned by the host uid rather than the container uid.
    if ! git -c safe.directory='*' clone --quiet -- "${url}" "${staging}"; then
        rm -rf "${staging}"
        fail "git clone failed for ${url}"
    fi
    git -C "${staging}" checkout --quiet --detach "${ref}"
    head="$(git -C "${staging}" rev-parse HEAD)"
    if [ "${head}" != "${expected_commit}" ]; then
        rm -rf "${staging}"
        fail "node checkout ${head} does not match pinned commit ${expected_commit}"
    fi
    mv "${staging}" "${dest}"
    PREPARE_STATS_FETCH=$((PREPARE_STATS_FETCH + 1))
    log "INFO" "installed node ${dest}"
}
