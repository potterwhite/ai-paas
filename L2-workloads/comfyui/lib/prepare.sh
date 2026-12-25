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
# Script Name: prepare.sh
# Description: Manifest-driven asset preparation. Reads a six-column TSV
#              (type, source, target_dir, filename, bytes, sha256), dispatches
#              each row to a fetcher in lib/fetch.sh, and records which host
#              roots were touched. Sourced, never executed directly.
#              fetch.sh must be loaded first.
################################################################################

# Counters are global on purpose: the entrypoint and runner scripts read them
# in their summary lines.
PREPARE_STATS_SKIP=0
PREPARE_STATS_FETCH=0

# Move old workflow filenames out of ComfyUI's workflow directory after their
# renamed replacements have been installed. ComfyUI lists every file in that
# directory, so backups must live under a sibling directory outside the scan
# path. Existing backups left by older prepare versions are relocated too.
retire_renamed_workflows() {
    local manifest="${1:-${PREPARE_HOME:-${REPO_ROOT}}/manifests/renamed-workflows.tsv}"
    local line_no=0 target_dir old_name new_name old_path new_path retired stale
    local archive_dir user_root nullglob_was_set=0
    local stamp

    [ -f "${manifest}" ] || return 0
    user_root="$(asset_host_root user)"
    archive_dir="${user_root}/superseded-workflows"
    stamp="$(date '+%Y%m%d-%H%M%S')"

    shopt -q nullglob && nullglob_was_set=1
    shopt -s nullglob
    while IFS=$'\t' read -r target_dir old_name new_name <&3 || [ -n "${target_dir:-}" ]; do
        line_no=$((line_no + 1))
        new_name="${new_name%$'\r'}"
        case "${target_dir}" in
            ''|'#'*)
                continue
                ;;
        esac
        if [ -z "${old_name:-}" ] || [ -z "${new_name:-}" ]; then
            fail "renamed-workflows line ${line_no}: expected three columns"
        fi
        old_path="$(asset_dest_path "${target_dir}" "${old_name}")"
        new_path="$(asset_dest_path "${target_dir}" "${new_name}")"

        if [ -f "${old_path}" ]; then
            if [ -f "${new_path}" ]; then
                mkdir -p "${archive_dir}"
                retired="${archive_dir}/${old_name}.superseded-${stamp}"
                if [ -e "${retired}" ]; then
                    retired="${archive_dir}/${old_name}.superseded-${stamp}-$$"
                fi
                mv -- "${old_path}" "${retired}"
                log "INFO" "retired superseded workflow ${old_path} (preserved at ${retired})"
            else
                log "WARN" "not retiring ${old_name}: replacement ${new_name} is missing"
            fi
        fi

        for stale in "${old_path}.superseded-"*; do
            mkdir -p "${archive_dir}"
            retired="${archive_dir}/$(basename "${stale}")"
            if [ -e "${retired}" ]; then
                retired="${retired}-${stamp}-$$"
            fi
            mv -- "${stale}" "${retired}"
            log "INFO" "relocated existing workflow backup ${stale} (preserved at ${retired})"
        done
    done 3< "${manifest}"
    if [ "${nullglob_was_set}" -eq 0 ]; then
        shopt -u nullglob
    fi
}

# prepare_assets <manifest.tsv> <cached|full|stat>
# Reads every row, verifies or installs each asset, and returns non-zero on
# the first failure so a broken manifest never ends in a green exit code.
prepare_assets() {
    local manifest="$1"
    local mode="$2"
    local line_no=0
    local type source target_dir filename bytes sha dest

    if [ ! -f "${manifest}" ]; then
        fail "asset manifest not found: ${manifest}"
    fi
    case "${mode}" in
        cached|full|stat)
            ;;
        *)
            fail "unknown verification mode '${mode}' (expected cached, full or stat)"
            ;;
    esac

    # Read the manifest from file descriptor 3 instead of stdin. Keeping stdin
    # untouched lets a fetcher (for example the missing-aria2c choice prompt)
    # read from the terminal while this loop is still iterating the manifest.
    while IFS=$'\t' read -r type source target_dir filename bytes sha <&3 || [ -n "${type:-}" ]; do
        line_no=$((line_no + 1))
        # Tolerate CRLF files: the last column may carry a carriage return.
        sha="${sha%$'\r'}"
        case "${type}" in
            ''|'#'*)
                continue
                ;;
        esac

        if [ -z "${source:-}" ] || [ -z "${target_dir:-}" ] || [ -z "${filename:-}" ] \
           || [ -z "${bytes:-}" ] || [ -z "${sha:-}" ]; then
            fail "manifest line ${line_no}: one of the six columns is empty"
        fi

        # Optional asset-type filter. The ai-paas entrypoint sets
        # PREPARE_ONLY_TYPES=workflow so a container start never begins an
        # implicit multi-GB model download; model rows stay with the
        # platform's explicit prepare command.
        if [ -n "${PREPARE_ONLY_TYPES:-}" ]; then
            case ",${PREPARE_ONLY_TYPES}," in
                *",${type},"*)
                    ;;
                *)
                    continue
                    ;;
            esac
        fi

        dest="$(asset_dest_path "${target_dir}" "${filename}")"
        mkdir -p "$(dirname "${dest}")"

        case "${type}" in
            model)
                fetch_model "${source}" "${dest}" "${bytes}" "${sha}" "${mode}"
                ;;
            workflow)
                fetch_bundled "${source}" "${dest}" "${bytes}" "${sha}" "${mode}"
                ;;
            node)
                fetch_node "${source}" "${dest}" "${bytes}" "${sha}" "${mode}"
                ;;
            *)
                fail "manifest line ${line_no}: unknown asset type '${type}'"
                ;;
        esac
    done 3< "${manifest}"

    retire_renamed_workflows
    log "INFO" "prepare finished (${mode} mode): ${PREPARE_STATS_SKIP} verified, ${PREPARE_STATS_FETCH} fetched or installed"
}
