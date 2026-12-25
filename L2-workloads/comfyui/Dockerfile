# Self-built ComfyUI image for ai-paas.
#
# The build follows the standalone comfyui-docker v0.4.1 project: a plain
# ubuntu base, one commented layer per concern, a SHA-pinned ComfyUI source,
# and the same baked prepare toolkit / browser client. Only the runtime
# contract differs, because ai-paas owns it:
#   - runs as root and uses /root/ComfyUI (host bind mounts are root-owned)
#   - seeds an empty workdir from an image-baked ComfyUI bundle
#   - sources /root/user-scripts/pre-start.sh before launching
#   - launches main.py with CLI_ARGS, exactly like the previous image
# Driver libraries are injected by nvidia-container-toolkit at runtime; the
# CUDA runtime libraries ship inside the official PyTorch wheels.

FROM ubuntu:24.04

# Layer 1: minimum runtime packages needed by ComfyUI and the entrypoint.
# APT_MIRROR is empty by default (official archive/security sources). On a
# restricted network, point it at an Ubuntu mirror without a trailing slash;
# the deb822 source file is rewritten once here and later apt layers inherit it.
ARG APT_MIRROR=
RUN set -e; \
    if [ -n "${APT_MIRROR}" ]; then \
        apt_mirror="${APT_MIRROR%/}"; \
        sed -i \
            -e "s|http://archive.ubuntu.com/ubuntu/|${apt_mirror}/|g" \
            -e "s|http://security.ubuntu.com/ubuntu/|${apt_mirror}/|g" \
            /etc/apt/sources.list.d/ubuntu.sources; \
    fi; \
    apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        python3 python3-venv python3-pip git ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*

# Layer 2: isolated venv on the distro default Python (3.12 on 24.04).
# ComfyUI requires >=3.10, so no third-party PPA is needed.
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PIP_ROOT_USER_ACTION=ignore \
    PYTHONUNBUFFERED=1

# Layer 3: PyTorch CUDA 13.0 wheels, pinned to the exact versions validated
# with the previous yanwk image so the image migration does not also upgrade
# torch. pip's HTTP/1.1 client is throttled by some mirrors, so curl (HTTP/2)
# fetches the two large wheels directly; pip resolves their Python/CUDA
# dependencies from PIP_INDEX_URL. PIP_FIND_LINKS is an optional wheel
# directory base such as Aliyun's cu130 mirror; when empty, the official
# PyTorch download base is used. Wheel names are pinned for cp312/x86_64.
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG PIP_FIND_LINKS=
RUN set -e; \
    if [ -n "${PIP_FIND_LINKS}" ]; then \
        wheel_base="${PIP_FIND_LINKS%/}"; \
    else \
        wheel_base="https://download.pytorch.org/whl/cu130"; \
    fi; \
    torch_wheel="torch-2.11.0+cu130-cp312-cp312-manylinux_2_28_x86_64.whl"; \
    tv_wheel="torchvision-0.26.0+cu130-cp312-cp312-manylinux_2_28_x86_64.whl"; \
    mkdir -p /tmp/wheels; \
    curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
        -o "/tmp/wheels/${torch_wheel}" \
        "${wheel_base}/torch-2.11.0%2Bcu130-cp312-cp312-manylinux_2_28_x86_64.whl"; \
    curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
        -o "/tmp/wheels/${tv_wheel}" \
        "${wheel_base}/torchvision-0.26.0%2Bcu130-cp312-cp312-manylinux_2_28_x86_64.whl"; \
    PIP_FIND_LINKS= pip install --no-cache-dir --timeout 60 --retries 3 \
        --index-url "${PIP_INDEX_URL}" \
        "/tmp/wheels/${torch_wheel}" "/tmp/wheels/${tv_wheel}"; \
    rm -rf /tmp/wheels

# Layer 4: fetch the ComfyUI source as the seeding bundle. Only the pinned
# commit is fetched (depth 1) instead of the full history; GitHub occasionally
# drops a full clone mid-pack, so the fetch is retried and the shallow pack
# keeps each attempt small. The full SHA is pinned for reproducible builds;
# override via --build-arg when bumping versions.
ARG COMFYUI_COMMIT=6e8488ef986067631e9c86e2a14360644b105663
RUN set -e; \
    git init /opt/comfyui-bundle && \
    git -C /opt/comfyui-bundle remote add origin https://github.com/Comfy-Org/ComfyUI.git && \
    ok=0; \
    for attempt in 1 2 3 4 5; do \
        if git -C /opt/comfyui-bundle fetch --depth 1 origin "${COMFYUI_COMMIT}"; then \
            ok=1; \
            break; \
        fi; \
        echo "git fetch attempt ${attempt} failed; retrying in $((attempt * 5))s" >&2; \
        sleep $((attempt * 5)); \
    done; \
    test "${ok}" = "1"; \
    git -C /opt/comfyui-bundle checkout --detach FETCH_HEAD

# Layer 5: verify the exact commit and drop git metadata. The bundle is only
# used to seed an empty bind-mounted workdir; runtime upgrades happen by
# checking out a newer tag inside the workdir, not by rebuilding alone.
WORKDIR /opt/comfyui-bundle
RUN test "$(git rev-parse HEAD)" = "${COMFYUI_COMMIT}" && rm -rf .git

# Layer 6: application dependencies. Torch is already satisfied, pip skips
# it. ComfyUI-Manager ships as a pip package and is enabled with the
# --enable-manager startup flag. PIP_EXTRA_INDEX_URL is an optional fallback
# for packages a mirror has not synced yet (for example, the ComfyUI workflow
# media assets on USTC). PIP_FIND_LINKS is cleared so the local wheel directory
# does not leak into dependency resolution.
ARG PIP_EXTRA_INDEX_URL=
RUN set -e; \
    if [ -n "${PIP_EXTRA_INDEX_URL}" ]; then \
        set -- --extra-index-url "${PIP_EXTRA_INDEX_URL}"; \
    else \
        set --; \
    fi; \
    PIP_FIND_LINKS= pip install --no-cache-dir --timeout 60 --retries 3 \
        --index-url "${PIP_INDEX_URL}" "$@" -r requirements.txt && \
    PIP_FIND_LINKS= pip install --no-cache-dir --timeout 60 --retries 3 \
        --index-url "${PIP_INDEX_URL}" "$@" -r manager_requirements.txt

# Layer 7: C/C++ toolchain. Triton (bundled with PyTorch) JIT-compiles GPU
# kernels on first run, e.g. inside the quantized Qwen text encoders used by
# MiniMax H3; without a system compiler those runs fail with
# "Failed to find C compiler".
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        build-essential python3-dev && \
    rm -rf /var/lib/apt/lists/*

# Layer 8: aria2 for the prepare toolkit and entrypoint self-heal, plus wget
# as a single-stream fallback when aria2c is unavailable. aria2c splits each
# multi-GB model file over 16 parallel connections and keeps resumable segment
# state, which is dramatically faster than one stream.
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        aria2 wget && \
    rm -rf /var/lib/apt/lists/*

# Layer 9: asset preparation toolkit, baked in so the entrypoint can self-heal
# missing workflow assets without the repository being mounted. The backend
# package is copied into custom_nodes at startup because that directory is a
# bind mount and would hide a build-time copy.
COPY manifests /opt/prepare/manifests
COPY assets /opt/prepare/assets
COPY lib /opt/prepare/lib
COPY scripts /opt/prepare/scripts
COPY backend /opt/prepare/backend

# Layer 10: standalone browser client. It shares ComfyUI's origin and port;
# the installer verifies the upstream frontend root before copying files.
COPY client /opt/prepare/client
RUN python3 /opt/prepare/scripts/install-client.py --source /opt/prepare/client

# Layer 11: platform entrypoint — seed, self-heal, pre-start hook, then launch.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# COMFY_PREPARE_HOME tells the BFF where the baked backend package lives.
ENV COMFY_PREPARE_HOME=/opt/prepare

# The bind mount covers /root/ComfyUI at runtime; WORKDIR only needs to
# exist in the image so a bare container also has a valid default.
WORKDIR /root/ComfyUI
EXPOSE 8188
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
