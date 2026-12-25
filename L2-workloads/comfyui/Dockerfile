# Self-built ComfyUI image for ai-paas, replacing the third-party
# yanwk/comfyui-boot image. The build philosophy (plain ubuntu base,
# commented layers, SHA-pinned source) is derived from the standalone
# comfyui-docker project; the runtime contract is kept compatible with
# the platform's existing bind mounts and pre-start hook:
#   - runs as root, workdir /root/ComfyUI (host dirs are root-owned)
#   - seeds an empty workdir from an image-baked ComfyUI bundle
#   - sources /root/user-scripts/pre-start.sh before launching
#   - launches main.py with CLI_ARGS, exactly like the old entrypoint
# Driver libraries are injected by nvidia-container-toolkit at runtime;
# the CUDA runtime libraries ship inside the official PyTorch wheels.

FROM ubuntu:24.04

# Layer 1: minimum runtime packages. aria2c and curl are hard dependencies
# of setup.sh (model downloads); git fetches the ComfyUI source.
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        python3 python3-venv python3-pip git ca-certificates aria2 curl && \
    rm -rf /var/lib/apt/lists/*

# Layer 2: isolated venv on the distro default Python (3.12 on 24.04).
# ComfyUI requires >=3.10, so no third-party PPA is needed. pip runs as
# root inside the venv; PIP_USER must stay unset because pip rejects
# --user installs inside a venv.
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PIP_ROOT_USER_ACTION=ignore \
    PYTHONUNBUFFERED=1

# Layer 3: PyTorch CUDA 13.0 wheels, pinned to the exact versions in the
# former yanwk image so the image migration does not also upgrade torch.
# PIP_INDEX_URL defaults to official PyPI. PIP_FIND_LINKS supports flat wheel
# mirrors such as Aliyun's cu130 directory (which is not a PEP 503 index):
# when set, that directory supplies torch/torchvision and PIP_INDEX_URL
# supplies the CUDA/Python dependencies. Without it, the official PyTorch
# cu130 index is primary and PyPI is consulted as an extra index.
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG PIP_FIND_LINKS=
RUN set -e; \
    if [ -n "${PIP_FIND_LINKS}" ]; then \
        set -- --index-url "${PIP_INDEX_URL}" --find-links "${PIP_FIND_LINKS}"; \
    else \
        set -- --index-url https://download.pytorch.org/whl/cu130 \
               --extra-index-url "${PIP_INDEX_URL}"; \
    fi; \
    pip install --no-cache-dir --timeout 60 --retries 3 \
        torch==2.11.0+cu130 torchvision==0.26.0+cu130 "$@"

# Layer 4: fetch the ComfyUI source as the seeding bundle. The full SHA is
# pinned to match the current production workdir (v0.45.2); override via
# --build-arg when bumping versions.
ARG COMFYUI_COMMIT=6e8488ef986067631e9c86e2a14360644b105663
RUN git clone https://github.com/Comfy-Org/ComfyUI.git /opt/comfyui-bundle

# Layer 5: pin the exact commit and drop git metadata. The bundle is only
# used to seed an empty bind-mounted workdir; runtime upgrades happen by
# checking out a newer tag inside the workdir, not by rebuilding alone.
WORKDIR /opt/comfyui-bundle
RUN git checkout "${COMFYUI_COMMIT}" && rm -rf .git

# Layer 6: application dependencies. Torch is already satisfied, pip skips
# it. ComfyUI-Manager has shipped as a pip package since v0.42 and is
# enabled with the --enable-manager startup flag. PIP_INDEX_URL was declared
# at layer 3 and is reused here as the package index.
RUN pip install --no-cache-dir --timeout 60 --retries 3 \
        --index-url "${PIP_INDEX_URL}" -r requirements.txt && \
    pip install --no-cache-dir --timeout 60 --retries 3 \
        --index-url "${PIP_INDEX_URL}" -r manager_requirements.txt

# Layer 7: C/C++ toolchain. Triton (bundled with PyTorch) JIT-compiles GPU
# kernels on first run, e.g. inside the quantized Qwen text encoders used
# by MiniMax H3; without a system compiler those runs fail with
# "Failed to find C compiler".
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        build-essential python3-dev && \
    rm -rf /var/lib/apt/lists/*

# Layer 8: platform entrypoint — seed, pre-start hook, then launch.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# The bind mount covers /root/ComfyUI at runtime; WORKDIR only needs to
# exist in the image so a bare container also has a valid default.
WORKDIR /root/ComfyUI
EXPOSE 8188
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
