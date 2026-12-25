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

# Maintenance functions for ai-paas controller

# Source core functions
PLATFORM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "${PLATFORM_DIR}/.." && pwd)"
source "${PLATFORM_DIR}/scripts/core.sh"

# Repair directory permissions - can fix specific directories or default to L4-state/
fix_permissions() {
    check_dir

    # If a directory is specified as first argument, use it; otherwise use DATA_DIR
    local target_dir="${1:-${DATA_DIR}}"
    
    if [[ -n "$target_dir" ]]; then
        log_info "Fixing permissions for directory: $target_dir"
        
        if [[ -d "$target_dir" ]]; then
            # Use 2>/dev/null || true to suppress permission errors and continue
            sudo chown -R "$(id -u):$(id -g)" "$target_dir" 2>/dev/null || true
            sudo find "$target_dir" -type d -exec chmod 755 {} \; 2>/dev/null || true
            sudo find "$target_dir" -type f -exec chmod 644 {} \; 2>/dev/null || true
            log_info "Permissions fixed for: $target_dir"
        else
            log_warn "Directory not found: $target_dir"
            return 1
        fi
    else
        log_warn "No directory specified for permission fixing"
        return 1
    fi
}

# Reset router database only
reset_router() {
    check_dir

    log_warn "This will delete the router SQLite database and Redis data."
    log_warn "All routing history and task queues will be lost."

    if confirm "Reset router database?"; then
        # Stop services first
        stop_services

        # Remove router data
        rm -rf "${DATA_DIR}/router_db/"*
        rm -rf "${DATA_DIR}/router_redis/"*

        log_info "Router database reset complete."
        log_info "Use 'start' to restart services with fresh router state."
    else
        log_info "Reset cancelled."
    fi
}

# Show help for the `clean` command family
show_clean_help() {
    cat << EOF
ai-paas cleanup - destructive operations, each guarded by its own confirmation

Usage: $0 clean <target>

Targets:
    data             Stop services, then wipe all runtime data in L4-state/
                       NOTE  : L4-state/ is 100% git-ignored — no tracked file
                               lives there, so a wipe never touches git assets.
                               Bundled ComfyUI workflows are safe in
                               L2-workloads/comfyui/workflows/ (never wiped).
    model            Interactive model cleanup: list models, delete by index
                       NOTE  : the idphoto entry is not just weights — it is the
                               upstream clone + ONNX weights + pip cache
    model all        Delete ALL models, then drop the repo-root models symlink
                       ('prepare' recreates the symlink, and the idphoto tree)
    all              data + model all, in that order — nothing more
                       Each stage confirms separately; answer 'n' to skip one
    help             Show this message

Examples:
    $0 clean data              # Reset runtime state, keep every model
    $0 clean model             # Pick which models to delete
    $0 clean all               # Full factory reset (re-download models afterwards)

Note: all targets stop the affected services first — models and data are
      bind-mounted into running containers, and deleting a live mount source
      breaks every write inside it until the container is recreated.
EOF
}

# Show help for the `clean` command family
show_clean_help() {
    cat << EOF
ai-paas cleanup - destructive operations, each guarded by its own confirmation

Usage: $0 clean <target>

Targets:
    data             Stop services, then wipe all runtime data in L4-state/
                       NOTE  : L4-state/ is 100% git-ignored — no tracked file
                               lives there, so a wipe never touches git assets.
                               Bundled ComfyUI workflows are safe in
                               L2-workloads/comfyui/workflows/ (never wiped).
    model            Interactive model cleanup: list models, delete by index
                       NOTE  : the idphoto entry is not just weights — it is the
                               upstream clone + ONNX weights + pip cache
    model all        Delete ALL models, then drop the repo-root models symlink
                       ('prepare' recreates the symlink, and the idphoto tree)
    all              data + model all, in that order — nothing more
                       Each stage confirms separately; answer 'n' to skip one
    help             Show this message

Examples:
    $0 clean data              # Reset runtime state, keep every model
    $0 clean model             # Pick which models to delete
    $0 clean all               # Full factory reset (re-download models afterwards)

Note: all targets stop the affected services first — models and data are
      bind-mounted into running containers, and deleting a live mount source
      breaks every write inside it until the container is recreated.
EOF
}

# Probe the first 4 MiB of a URL and return the measured bytes/second.
# Falls back to 0 when the request fails or times out; callers treat 0 as slow.
_mirror_probe_speed() {
    local raw speed
    raw="$(curl -fsSL --max-time 12 --range 0-4194303 -o /dev/null \
        -w '%{speed_download}' "$1" 2>/dev/null || true)"
    speed="$(awk -v s="${raw:-0}" 'BEGIN { printf "%d", s+0 }')"
    printf '%s\n' "$speed"
}

# Build the self-built ComfyUI image with location- and throughput-aware
# package mirror hints. Explicit .env/environment settings always win. The
# geo lookup is advisory and fail-open: when the egress country is not CN, a
# short download probe compares official versus Aliyun speed. Values are
# exported for this command only; .env (which contains secrets) is never
# rewritten.
build_comfyui_image() {
    check_dir
    configure_comfyui_image_tag || return 1

    local apt_mirror="${APT_MIRROR:-}"
    local pip_index="${PIP_INDEX_URL:-}"
    local pip_extra="${PIP_EXTRA_INDEX_URL:-}"
    local pip_find_links="${PIP_FIND_LINKS:-}"
    local country=""
    local aliyun_apt="http://mirrors.aliyun.com/ubuntu"
    local cn_index="https://mirrors.ustc.edu.cn/pypi/simple/"
    local aliyun_index="https://mirrors.aliyun.com/pypi/simple/"
    local aliyun_find_links="https://mirrors.aliyun.com/pytorch-wheels/cu130/"
    local official_wheel="https://download-r2.pytorch.org/whl/cu130/torch-2.11.0%2Bcu130-cp312-cp312-manylinux_2_28_x86_64.whl"
    local aliyun_wheel="https://mirrors.aliyun.com/pytorch-wheels/cu130/torch-2.11.0%2Bcu130-cp312-cp312-manylinux_2_28_x86_64.whl"
    local min_official_speed=3000000
    local use_aliyun=false
    local mirror_reason=""

    local need_geo=false
    [[ -z "$apt_mirror" ]] && need_geo=true
    [[ -z "$pip_index" || -z "$pip_extra" || -z "$pip_find_links" ]] && need_geo=true

    if [[ "$need_geo" == false ]]; then
        log_info "Using explicit APT_MIRROR/PIP_* from .env or environment."
    elif [[ -n "${CI:-}" ]]; then
        log_info "CI build: using official package sources for unset mirrors."
    else
        country="$(curl -fsS --max-time 4 https://ipinfo.io/country 2>/dev/null \
            | tr -d '[:space:]' | tr '[:lower:]' '[:upper:]' || true)"

        if [[ "$country" == "CN" ]]; then
            use_aliyun=true
            mirror_reason="mainland China egress (CN)"
        else
            local official_speed aliyun_speed
            official_speed="$(_mirror_probe_speed "$official_wheel")"
            if [[ "$official_speed" -lt "$min_official_speed" ]]; then
                aliyun_speed="$(_mirror_probe_speed "$aliyun_wheel")"
                if [[ "$aliyun_speed" -gt "$official_speed" ]]; then
                    use_aliyun=true
                    mirror_reason="slow official downloads (${official_speed} B/s vs Aliyun ${aliyun_speed} B/s)"
                fi
            fi
        fi

        if [[ "$use_aliyun" == true ]]; then
            [[ -z "$apt_mirror" ]] && apt_mirror="$aliyun_apt"
            [[ -z "$pip_index" ]] && pip_index="$cn_index"
            [[ -z "$pip_extra" ]] && pip_extra="$aliyun_index"
            [[ -z "$pip_find_links" ]] && pip_find_links="$aliyun_find_links"
            log_warn "Using Aliyun mirrors for this build only: ${mirror_reason}."
            cat <<EOF

The image build invoked by this command will use these mirrors. To make the
choice permanent:

  1. Open ${REPO_ROOT}/.env with an editor (for example: nano .env)
  2. Add these lines, or replace the existing keys' values if present:

APT_MIRROR=${aliyun_apt}
PIP_INDEX_URL=${cn_index}
PIP_EXTRA_INDEX_URL=${aliyun_index}
PIP_FIND_LINKS=${aliyun_find_links}

  3. Save the file and re-run this command when needed.

Nothing was written to .env; it is git-ignored and may contain secrets.

EOF
        else
            log_info "Using official package sources for unset mirrors (egress country: ${country:-unknown})."
            log_info "No .env changes are required. If downloads stall, see the mirror example in .env.example."
        fi
    fi

    # Shell-exported values take precedence over .env during compose
    # interpolation, so the temporary mirror choice stays limited to this run.
    if [[ -n "$apt_mirror" ]]; then
        export APT_MIRROR="$apt_mirror"
    fi
    if [[ -n "$pip_index" ]]; then
        export PIP_INDEX_URL="$pip_index"
    fi
    if [[ -n "$pip_extra" ]]; then
        export PIP_EXTRA_INDEX_URL="$pip_extra"
    fi
    if [[ -n "$pip_find_links" ]]; then
        export PIP_FIND_LINKS="$pip_find_links"
    fi

    log_info "Building ComfyUI image ${COMFYUI_LOCAL_IMAGE} ..."
    docker compose -f "${DOCKER_COMPOSE_FILE}" build comfyui
}

# Show help
show_help() {
    cat << EOF
ai-paas Controller - Management script for the ai-paas platform

Usage: $0 <command> [options]

Commands:

  Service Management:
    status           Show running containers and their health
    start            Start default services (no-profile: webapp/router/whisper etc)
    start-all        Start ALL services including comfyui, cookies profiles
    stop             Stop default services
    stop-all         Stop ALL services including comfyui, cookies profiles
    restart          Stop and start default services (no-profile services only)
    restart-all      Stop and start ALL services including comfyui, cookies profiles

  Logs & Monitoring:
    logs [container] Show logs for a container or all containers
                      Options: container name (ai_vllm, ai_webapp, etc.) or 'all'
    disk-usage       Show disk usage for project, data, and models
    check-deps       Check all dependencies (models, config, Docker, GPU)

  Data & Models:
    clean <target>   Cleanup operations (see '$0 clean help')
                       clean data           Stop services, wipe L4-state (git assets in L1-L3 untouched)
                       clean model          Interactive model cleanup (selective delete)
                       clean model all      Delete ALL models
                       clean all            clean data + clean model all

  Wiki Management:
    wiki-vault       Unified wiki vault management (init + ingest + status)
                     Usage: wiki-vault status
                            wiki-vault run [--vault-path <path>] [--window HH:MM-HH:MM] [--bg|--fg]
                            wiki-vault reset [--vault-path <path>]
                       status           Show all vaults and ingest progress
                       run              Initialize (if needed) and start batch ingest
                       reset            Reset batch progress for a vault
                       --vault-path     Path to the Obsidian vault (interactive if omitted)
                       --window         Time window for processing (can specify multiple)
                       --bg / --fg      Force background or foreground mode

  System Maintenance:
    fix-permissions  Fix ownership/permissions on directories (default: L4-state/)
    reset-router     Reset router database and Redis only
    prepare          Prepare ALL models (no arguments)
                       Stage 1/5: preflight — compose layout + models symlink
                       Stage 2/5: all vLLM models — qwen + gemma (~40 GB), resume-safe
                       Stage 3/5: idphoto — upstream clone + ONNX weights (~320 MB),
                                then optionally builds the container and installs its deps
                       Stage 4/5: ComfyUI preset models (~120 GB) via container setup.sh,
                                then verifies the comfyui-docker v0.4.1 manifest
                                assets (~29 GB: H3 int8 encoder + SAM3 + workflows)
                       Stage 5/5: final status summary
                     New vLLM models are added to the registry in platform/scripts/data_models.sh
                     and picked up here automatically.
    rebuild-comfyui  Full ComfyUI rebuild from scratch:
                     builds the current image, wipes comfyui_workdir, re-clones
                     all custom nodes (incl. MuseTalk), re-runs setup.sh.
                     Preserves model weights and git-tracked workflows.
                     Use this after updating the image, setup.sh or when nodes break.
    image <action> comfyui
                     Unified self-build image operations using root .env:
                       image build comfyui   Build comfyui-local:<COMFYUI_IMAGE_TAG>
                       image pull comfyui    Pull from Harbor and tag locally
                       image push comfyui    Push the local image to Harbor
    help             Show this help message

Examples:
    $0 status                  # Check which containers are running
    $0 logs ai_vllm            # Follow logs for vLLM container
    $0 logs all                # Show logs from all containers sequentially
    $0 check-deps              # Verify all dependencies are ready
    $0 clean all               # Full cleanup (data + all models)
    $0 prepare                 # Prepare everything: all vLLM models + ComfyUI presets
    $0 clean data              # Clean runtime data only
    $0 rebuild-comfyui         # Build image + wipe workdir + re-run setup.sh
    $0 image build comfyui     # Build ComfyUI using versions from .env
    $0 image push comfyui      # Push ComfyUI image to Harbor
    $0 image pull comfyui      # Pull ComfyUI image from Harbor
    $0 wiki-vault status                          # Show all vaults and progress
    $0 wiki-vault run                             # Interactive: select vault, window, bg mode
    $0 wiki-vault run --vault-path /path/to/vault # Direct: init + ingest (foreground)
    $0 wiki-vault run --vault-path /path --window 02:00-06:00 --bg  # Background with window

Auto-Completion:
    To enable bash auto-completion, source the completion script:
        source paas-controller-completion.bash
    Or add to your ~/.bashrc:
        source /path/to/ai-paas/paas-controller-completion.bash

Note: Always run from the ai-paas project root directory.
EOF
}