# platform — 跨层平台设施

## 1. 本层职责

不属于任何单一业务层的共享件：GPU"设备表"、控制脚本、下载函数库。

## 2. 组件与数据流

### `gpu-registry.json` — GPU 容器唯一配置源
所有碰 GPU 的容器只在这里登记一次。消费方全部从它派生，无硬编码：

| 消费方 | 派生内容 |
|---|---|
| `L1-control-plane/router/app/config.py` | VLLM_MODELS / GPU_SERVICES |
| `router/app/core/router_engine.py` | exclusive 互斥切换 |
| `router/app/api/routes/gpu.py` | 容器白名单、GPU mode |
| `L3-ingress/webapp/main.py` | /gpu 面板、互斥提示、日志入口 |
| `platform/scripts/service.sh` | compose `--profile` 参数（jq 读取） |

加 GPU 容器的两处必改（compose 读不了 JSON，profile 必须是 YAML 字面量，所以必然双写一次）：
1. 本文件 `containers` 加一条（container / compose_service / profile / exclusive / startup_sec）
2. 根 `docker-compose.yml` 加对应 service

### `scripts/` — 控制脚本（被根目录 `paas-controller.sh` source）
| 文件 | 职责 |
|---|---|
| `core.sh` | 公共变量（`PLATFORM_DIR` / `REPO_ROOT` / `DATA_DIR`）、日志函数、registry jq 封装、加载 `.env` 版本辅助 |
| `image_version.sh` | 从根 `.env` 解析 `COMFYUI_COMMIT` / `COMFYUI_IMAGE_TAG` 与 Harbor image ref |
| `registry.sh` | `image build\|pull\|push comfyui` 统一入口与 Harbor 登录/推送/拉取 |
| `service.sh` | start/stop/status/logs，compose profile 拼装，导出 `.env` 版本后创建容器 |
| `data_models.sh` | `prepare` 模型下载注册表、aria2c 校验、idphoto 安装、comfyui 重建 |
| `maintenance.sh` | `clean`、`fix-permissions`、`reset-router`、ComfyUI 镜像构建 |
| `monitoring.sh` | 磁盘用量、依赖检查、日志跟随 |
| `wiki.sh` / `wiki_vault.sh` / `wiki_batch.py` | Vault Wiki 批处理 |
| `pull_image_fast.sh` | 镜像加速拉取（产物 oci-* 已 gitignore） |
| `quantization/` | AWQ 量化工具 |

### `libs/` — 无状态下载函数库
`http.sh`（aria2c 调用/断点续传）、`fileinfo.sh`（体积与 sha256）、`fetch.sh`（是否需下载的判定）。
被 `data_models.sh` 和容器内 `L2-workloads/comfyui/setup.sh` 共同 source；
setup.sh 在容器内挂到 `/root/ComfyUI/libs`，宿主机 checkout 时按 `../../platform/libs` 回退探测。

## 3. 路径变量约定（脚本内）

- `PLATFORM_DIR` = 本目录（`platform/`），scripts 与 libs 互引用时用
- `REPO_ROOT` = 仓库根，compose、.env、L4-state、models-link 都在那里
- 控制器 `paas-controller.sh` 自己的 `SCRIPT_DIR` 是仓库根；平台脚本**不要**复用 SCRIPT_DIR 这个名字（会在 source 时互相覆盖）
