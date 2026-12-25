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

# Resolve the ai-paas version used as the local ComfyUI image tag.
#
# This is deliberately independent from COMFYUI_COMMIT: that variable pins the
# upstream ComfyUI source baked into the image, while this tag identifies the
# ai-paas build/configuration generation. An exact v<version> tag on this
# repository yields the bare manifest version. Every other checkout yields
# <manifest-version>-dirty.<10-char-head-sha>. A release source tree without its
# own Git metadata yields the bare manifest version even when a parent directory
# is an unrelated Git repository.
resolve_comfyui_image_tag() {
    local repo_root="${1:-${REPO_ROOT:-}}"
    local manifest version exact sha git_root repo_real

    if [[ -z "${repo_root}" ]]; then
        echo "ERROR: repository root is required to resolve the ComfyUI image tag" >&2
        return 1
    fi

    manifest="${repo_root}/.release-please-manifest.json"
    if [[ ! -f "${manifest}" ]]; then
        echo "ERROR: release manifest not found: ${manifest}" >&2
        return 1
    fi

    version="$(sed -n 's/.*"\.":[[:space:]]*"\([0-9][^"]*\)".*/\1/p' "${manifest}" | head -n 1)"
    if [[ -z "${version}" ]]; then
        echo "ERROR: cannot read the version from ${manifest}" >&2
        return 1
    fi

    git_root="$(git -C "${repo_root}" rev-parse --show-toplevel 2>/dev/null || true)"
    repo_real="$(realpath -m "${repo_root}")"
    if [[ -z "${git_root}" || "$(realpath -m "${git_root}")" != "${repo_real}" ]]; then
        printf '%s\n' "${version}"
        return 0
    fi

    exact="$(git -C "${repo_root}" describe --exact-match --match 'v[0-9]*' --tags 2>/dev/null || true)"
    if [[ -n "${exact}" ]]; then
        if [[ "${exact#v}" != "${version}" ]]; then
            echo "ERROR: git tag ${exact} does not match manifest version ${version}; refusing to tag" >&2
            return 1
        fi
        printf '%s\n' "${version}"
        return 0
    fi

    sha="$(git -C "${repo_root}" rev-parse --short=10 HEAD 2>/dev/null || true)"
    if [[ -z "${sha}" ]]; then
        echo "ERROR: cannot read the current commit in ${repo_root}; refusing to derive an image tag" >&2
        return 1
    fi

    printf '%s-dirty.%s\n' "${version}" "${sha}"
}
