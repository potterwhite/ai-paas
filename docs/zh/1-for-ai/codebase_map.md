# ai-paas — 代码库地图（AI Agent 快速参考）

> **⚠️ AI Agent 专用 — 请先读这份文件**
> 本文档是基础设施结构的唯一权威来源。
> **不要做全目录扫描** — 读这份文件代替扫描。
>
> **维护规则：** 任何 AI Agent 修改了本文档中列出的文件，必须在同一个 commit/会话中更新本文档对应章节。
>
> 最后更新：2026-12-25（`.env` 成为 ComfyUI 版本唯一来源：`COMFYUI_COMMIT` 与 `COMFYUI_IMAGE_TAG` 均从根 `.env` 读取，Compose 不再提供版本后备值；新增 `./paas-controller.sh image build|pull|push comfyui` 统一维护本地构建与 Harbor 推送/拉取；`prepare` 使用 1 预检、2 vLLM、3 idphoto、4 ComfyUI、5 汇总的分级输出，`pre-start` 仅执行 `--deps-only`）
>
> 上一次：2026-11-12（ComfyUI 核心 v0.42.1 → v0.45.2，新增 H3-Image 4K 生图支持：setup.sh Step 7 增补 3 文件（image DiT int8 19.5GiB + image VAE 1.1GiB + Qwen3.5 提示词增强 6.8GiB），清单 41 → 68 GiB；新增工作流 08（4-step）/09（8-step）/10（H3-Image t2i））
>
> 上一次：2026-11-12（setup.sh Step 7 增加 8-step turbo LoRA（lightx2v 源，sha256 硬编码），MiniMax-H3 清单五文件 39 GiB → 六文件 41 GiB）
>
> 更早：2026-10-20（ComfyUI 核心升到 v0.42.1：pre-start.sh 启动自愈 pip 依赖、Manager 改 pip 包 + `--enable-manager`；setup.sh 新增 Step 7 MiniMax-H3 FL2VA 五文件 39 GiB）
>
> 上上次：2026-08-19（`prepare` 新增 Stage 2 idphoto：目录 + clone + 权重全自动，`clean` 已把 idphoto 纳入删除清单；`1-download-weights.sh` 去掉 aria2c 硬依赖与绝对路径）
>

---

## 仓库根目录结构

```
/home/james/ai-paas/                          ← 五层布局（L1–L4 + platform，2026-12 重构）
├── CLAUDE.md                               ← 会话入口
├── README.md                               ← 项目 README（五层地图）
├── docker-compose.yml                      ← 主配置 — 所有容器定义
├── .env                                    ← 本地密钥（git-ignored）
├── .env.example                            ← .env 模板
├── .gitignore
├── paas-controller.sh                      ← 管理脚本（数据清理、服务控制）
├── models-link → ${MODELS_PATH}            ← 符号链接，`prepare` 建 / `clean all` 删（git-ignored）
├── L1-control-plane/                       ← 调度层
│   └── router/                             ←   ai_router / ai_router_worker 源码（FastAPI + Celery）
│       ├── Dockerfile
│       ├── requirements.txt
│       └── app/
├── L2-workloads/                           ← GPU 工作负载插件
│   ├── comfyui/                            ←   ComfyUI 自建镜像 + comfyui-docker v0.4.1 工具链
│   │   ├── Dockerfile                      ←     ubuntu:24.04 裸基 + prepare 工具链 + 客户端
│   │   ├── docker-entrypoint.sh            ←     播种 → BFF 同步 → workflow 自愈 → pre-start → main.py
│   │   ├── .dockerignore
│   │   ├── setup.sh                        ←     节点安装 + 120GB 模型下载（容器内跑）
│   │   ├── extra_model_paths.yaml
│   │   ├── user-scripts/pre-start.sh       ←     启动自愈钩子
│   │   ├── workflows/                      ←     git 跟踪的 10 个预置工作流
│   │   ├── manifests/                      ←     v0.4.1 资产清单（模型 + 6 个画布工作流）
│   │   ├── assets/workflows/               ←     v0.4.1 捆绑工作流（含 API 模板）
│   │   ├── lib/ + scripts/                 ←     manifest 下载引擎与 prepare runner
│   │   ├── backend/                        ←     同源 BFF（custom_nodes 运行时加载）
│   │   └── client/                         ←     AIGC 创作台（构建时装入 /client/）
│   └── idphoto/                            ←   HivisionIDPhotos 手动安装沙箱（挂 /opt/idphoto:ro）
│       ├── Dockerfile                      ←     空壳镜像（仅 apt 系统库，无 pip 包）
│       ├── requirements.txt                ←     我们修正过的依赖（**不是**上游那份）
│       ├── 1-download-weights.sh           ←     宿主机跑：下 2 个 onnx + 校验
│       ├── 2-install.sh                    ←     容器内跑：装依赖 + 断言 get_device()==GPU
│       ├── 3-run.sh                        ←     容器内跑：起 WebUI（app.py，内网 :7860）
│       └── README.md
├── L3-ingress/                             ← 入口层
│   ├── webapp/                             ←   ai_webapp 源码（FastAPI + HTML/CSS）
│   ├── cookie-manager/                     ←   yt-dlp cookie 自动续期
│   └── rag/                                ←   Vault RAG（Phase 6）
├── L4-state/                               ← 运行时数据（全部 git-ignored，容器以 root 写）
│   ├── router_redis/                       ←   Redis data
│   ├── router_db/                          ←   Router SQLite
│   ├── rag_chroma/                         ←   ChromaDB 向量索引
│   ├── cookies/                            ←   yt-dlp cookie
│   ├── chrome-profile/                     ←   cookie-manager 的浏览器 profile
│   └── comfyui_workdir/                    ←   ComfyUI 工作区（完整 git checkout，v0.45.2）
├── platform/                               ← 跨层平台设施
│   ├── gpu-registry.json                   ←   GPU 容器唯一配置源
│   ├── libs/                               ←   aria2c 下载封装（http/fileinfo/fetch）
│   └── scripts/                            ←   管理脚本（core/image_version/registry/data_models/service 等）
├── docs/zh/
│   ├── 00_INDEX.md
│   ├── 1-for-ai/guide.md                   ←   工作规则
│   ├── 1-for-ai/codebase_map.md            ←   本文件
│   ├── 2-progress/progress.md              ←   Phase 索引
│   ├── 2-progress/NEED_TO_DO.md            ←   活跃待办
│   └── 2-progress/phases/                  ←   各 Phase 详细计划
└── archive/                                ← 已归档的失败方案（Xinference 等，不要重试）
```

> 模型权重不进仓库：由 `.env` 的 `MODELS_PATH` 指向仓库外卷（当前 `/Development/docker/docker-volumes/ai_paas`），
> 含 qwen2.5-32b AWQ、gemma 原始权重、`comfyui/` 模型目录与 idphoto 的 src/pip-cache。


---

## 逐文件参考

### `platform/gpu-registry.json` — GPU 容器唯一配置源

所有「碰 GPU 的容器」只在这里登记一次。改容器、加容器、删容器,先看这个文件。

消费方（4 个,全部从这里派生,不再各自硬编码）:
- `L1-control-plane/router/app/config.py` → `GPU_CONTAINERS` / `VLLM_MODELS` / `GPU_SERVICES` / `DEFAULT_LLM_MODEL`
- `L1-control-plane/router/app/api/routes/gpu.py` → 白名单 `MANAGED_CONTAINERS`、可选模式 `GPU_MODES`
- `L3-ingress/webapp/main.py` → `/gpu` 面板的互斥提示、启动耗时估算、显示名、日志容器列表
- `platform/scripts/core.sh` → `gpu_profile_flags()` / `gpu_exclusive_services()`（用 `jq` 读）

关键字段:
- `exclusive: true` — 独占整张卡,Router 启动它前会停掉所有其他 exclusive 容器
- `compose_service` — docker-compose.yml 里的 service key,**和注册表 key 不同**
  （如 key `qwen-32b` ↔ service `vllm-qwen`）
- `profile` — compose profile 名;`null` 表示不门控（如 whisper 随平台常驻）

**真正的 GPU 互斥在 `L1-control-plane/router/app/core/router_engine.py`,不在 profile。**
profile 只是启动过滤器,作用是让 `docker compose up -d` 只*创建*容器不启动,
把调度权交给 Router。

### `docker-compose.yml`

**多模型 vLLM 架构（Docker Compose Profiles）**

单 GPU（RTX 3090 24GB）同一时间只能运行一个 vLLM 实例。每个模型有独立的 Compose service + profile，由 Router 管理切换（停 A 启 B）。

YAML 配置使用 anchor `x-vllm-base: &vllm-base` 共享通用设置（image, volumes, deploy, shm_size, ipc 等），每个模型 service 只需覆盖 container_name, profiles, command。

**服务：`vllm-qwen`（容器：`ai_vllm_qwen`）— profile: `llm-qwen`**
- 镜像：`vllm/vllm-openai:latest`
- 端口映射：宿主机 `9997` → 容器 `8000`
- restart: `"no"` — profile-gated, Router 管理
- 模型：`/models/qwen2.5-32b-instruct-awq`（AWQ 4-bit, ~19 GB）
- 关键参数：
  - `--gpu-memory-utilization 0.95` — 32B AWQ 需 ~22 GB
  - `--max-model-len 10800` — 32B AWQ KV cache 硬上限
  - `--enable-auto-tool-choice --tool-call-parser hermes` — 工具调用
  - `--trust-remote-code` — Qwen2.5 tokenizer 需要
  - `VLLM_ENABLE_V1_MULTIPROCESSING=0` — CUDA 兼容修复
- `shm_size: 8gb`、`ipc: host`

**服务：`vllm-gemma`（容器：`ai_vllm_gemma`）— profile: `llm-gemma`**
- 同上通用配置
- 模型：`/models/gemma-4-26B-A4B-awq`（AWQ 待量化）
- `--gpu-memory-utilization 0.90`, `--max-model-len 8192`
- 状态：容器定义就绪，等待 AWQ 量化权重

**默认 profile：** `.env` 中 `COMPOSE_PROFILES=llm-qwen`，`docker compose up -d` 自动启动 Qwen。

**新模型添加步骤：**
1. 在 `docker-compose.yml` 添加新 service（使用 `<<: *vllm-base`）
2. 在 `platform/gpu-registry.json` 的 `containers` 添加条目（`type: "vllm"`, `exclusive: true`）
3. 首次创建：`docker compose --profile llm-xxx up -d --no-start vllm-xxx`
4. 之后 Router 可通过 Docker SDK start/stop 管理

⚠️ 这两个文件必须同改：compose 读不了 JSON（`profiles:` 必须是字面 YAML），
所以容器名 / profile / 模型路径在两边各存一份。**不要**再去改 `config.py`。

**~~服务：`litellm-db` + `litellm`~~ — 已移除**
- 已被 Router（Phase 4）完全替代
- 从 docker-compose.yml 移除

**服务：`whisper`（容器：`ai_whisper`）**
- 镜像：`ghcr.io/speaches-ai/speaches:latest-cuda`
- 端口：`9998:8000`
- 模型：`Systran/faster-whisper-large-v3`（~3-4 GB 显存）
- 有 TTL 自动卸载（idle 5 min）

**服务：`comfyui`（容器：`ai_comfyui`）**
- 镜像：**本地自建** `comfyui-local:<COMFYUI_IMAGE_TAG>`，构建上下文 `L2-workloads/comfyui/`。**根 `.env` 是版本唯一来源**：`COMFYUI_COMMIT`（上游 ComfyUI 源码 SHA，40 位小写）和 `COMFYUI_IMAGE_TAG`（ai-paas 镜像/应用版本，例如 `2.6.0` 或 `2.6.0-dirty.<sha>`）都必须写入 `.env`；`platform/scripts/image_version.sh` 只读取 `.env`，不再从 release manifest / Git 推导，`docker-compose.yml` 也以 `${VAR:?}` 强制要求两项存在，不提供 `manual` 后备值。`prepare` / `rebuild-comfyui` / `image build|pull|push comfyui` 都通过 controller 导出同一组值；不再使用任何第三方应用镜像
- 镜像操作统一入口：`./paas-controller.sh image build comfyui`、`./paas-controller.sh image push comfyui`、`./paas-controller.sh image pull comfyui`。Harbor 地址、项目、凭据和 ComfyUI repo 全部来自根 `.env` 的 `HARBOR_*`；`image push` 用临时 `DOCKER_CONFIG` + `docker login --password-stdin`，不把密码写入命令行或日志。`image pull` 拉取后重新打本地 `comfyui-local:<TAG>` 标签，并只刷新已停止的 `ai_comfyui` 容器记录；运行中的容器不会因 pull 被中途停止
- 镜像结构：`ubuntu:24.04` 裸基 + Python 3.12 venv（`/opt/venv`）+ cu130 PyTorch wheel（CUDA runtime 随 wheel）+ SHA pin 的 ComfyUI 母本（`/opt/comfyui-bundle`）+ build-essential（Triton JIT）+ aria2/curl/wget
- 来源融合：构建分层、资产清单（`manifests/`）、下载工具箱（`lib/`、`scripts/prepare-runner.sh`）、同源浏览器 BFF（`backend/`）与 AIGC 客户端（`client/`）均来自独立项目 **comfyui-docker v0.4.1**；ai-paas 保留自己的运行时契约（root、`/root/ComfyUI`、pre-start hook、`CLI_ARGS`、容器名与 Router 互斥）
- 启动契约（`docker-entrypoint.sh`，五段式）：① workdir 为空时从母本 `cp --archive --update=none` 播种 → ② 把 BFF 同步进 `custom_nodes/comfyui_docker_bff` → ③ 按清单自愈 **workflow 资产**（`PREPARE_ONLY_TYPES=workflow`，不在启动时下载数十 GB 模型）→ ④ source `/root/user-scripts/pre-start.sh` → ⑤ `python3 main.py` 展开 `CLI_ARGS`
- 浏览器客户端：同源 `/client/`（AIGC 创作台），同源 API `/client-api/v1/`，SQLite 账本落在 `./L4-state/comfyui_tracking/ledger.sqlite3`；不另开进程或端口
- 端口：`8188:8188`
- restart: `"no"` — 必须手动启动（Router/profile 调度）
- ⚠️ 绝不能在任何 `ai_vllm_*` 运行时启动
- 核心版本：workdir 是完整 git clone（`L4-state/comfyui_workdir`），当前 **v0.45.2**（v0.45.0 起内置 `MiniMaxH3ImageConditioning`，H3-Image 4K 生图的最低版本要求）；
  镜像构建参数 `COMFYUI_COMMIT` 由根 `.env` 提供（当前 `6e8488e`，对应 v0.45.2），它不是镜像 tag；升级 = 修改 `.env` 的 `COMFYUI_COMMIT` 和 `COMFYUI_IMAGE_TAG`，执行 `./paas-controller.sh image build comfyui`，并在 workdir 内 `git fetch --tags && git checkout <tag>`；回滚 = 修改 `.env` 的 `COMFYUI_IMAGE_TAG` 后重新 `image build` 或 `image pull comfyui`
- `CLI_ARGS` 含 `--enable-manager`：**v0.42 起 ComfyUI-Manager 是 pip 包**
  （workdir `manager_requirements.txt` → `comfyui_manager` 4.2.2），custom_nodes 里的
  旧目录版被核心策略禁用是设计行为，不是故障
- `L2-workloads/comfyui/user-scripts/pre-start.sh` 先安装核心与 Manager pip 依赖，再执行 `setup.sh --deps-only`：
  只修复 custom nodes / MuseTalk Python 依赖和兼容补丁，**不执行模型下载步骤**。pip 装进 venv 的容器层、recreate 即丢，因此启动自愈仍会重跑；完整模型安装只由显式 `prepare` 的 `3.4` 阶段执行，避免两个 `setup.sh` 并发
- ⚠️ `setup.sh` 与 `pre-start.sh` 都是**单文件 bind mount**（绑 inode）：
  宿主机改完必须 `docker restart ai_comfyui` 容器才看到新内容
  （`platform/libs/` 是目录 mount，不受此限）
- 回滚兜底：切换前保留旧第三方镜像，compose 改回 `image:` 即可还原

**服务：`webapp`（容器：`ai_webapp`）**
- 镜像：本地构建（`L3-ingress/webapp/`）
- 端口：`8888:8080`
- 路由：`/`、`/subtitle`、`/translate`、`/gpu`、`/models`

**服务：`router`（容器：`ai_router`）— Phase 4**
- 镜像：本地构建（`L1-control-plane/router/`）
- 端口：`4000:4000`
- 技术：FastAPI + Celery + Redis + SQLite
- 依赖：Docker socket（控制其他容器）、Redis
- 核心功能：
  - 多模型 vLLM 编排（检测活跃模型、切换模型、停启容器）
  - OpenAI 兼容 Chat API（动态路由到活跃 vLLM）
  - GPU 模式管理（LLM/ComfyUI/Idle）
  - 模型注册表（`VLLM_MODELS` in `config.py`）
- 环境：见 `docker-compose.yml` router service

**服务：`router-redis`（容器：`ai_router_redis`）— Phase 4**
- 镜像：`redis:7-alpine`
- 端口：不暴露到宿主机
- 用途：Celery broker + result backend

**服务：`rag`（容器：`ai_rag`）— Phase 6**
- 镜像：本地构建（`L3-ingress/rag/`）
- 端口：`8081:8081`
- 技术：FastAPI + ChromaDB + BGE embedding
- 核心功能：
  - `/v1/vault/query` — 查询 Vault + LLM 生成回答
  - `/v1/vault/write` — 写回 Vault（新建/追加）
  - `/v1/vault/index/rebuild` — 重建索引
- 依赖：Router（调用 LLM）、Vault volume、ChromaDB volume
- 环境：见 `docker-compose.yml` rag service

**服务：`idphoto`（容器：`ai_idphoto`）— profile: `idphoto`**
- 镜像：本地构建（`L2-workloads/idphoto/`）— **故意做成空壳**
- 端口：**都不发布**。Gradio 的 `7860` 和 `deploy_api.py` 的 `8080` 仅内网可达；
  浏览器入口是 ai_webapp 的 **`:8888/idphoto`**（反代到 `/idphoto/ui`）
- restart: `"no"`，profile 门控 — 默认不启动，不写进 `COMPOSE_PROFILES`
- **GPU 模式：已注册进 `platform/gpu-registry.json`（`exclusive: true`）。**
  Router 把它当一等 GPU 服务调度：`POST /v1/gpu/mode {"mode":"idphoto"}` 会先停掉
  vLLM/ComfyUI 再启动它；切回 `{"mode":"llm"}` 则停掉它。也可用 webapp `/gpu` 面板点
- **依赖装一次即可。** `0-entrypoint.sh` 在容器启动时探测 pip 包：
  装了 → 直接起 `3-run.sh`（WebUI）；没装 → 打印安装命令并 idle 挂住（不崩溃重启）
- 用途：HivisionIDPhotos AI 证件照（抠图 → 换底色 → 标准尺寸裁切）
- **安装方式：手动。** 镜像里只有 apt 系统库（opencv 的 `libGL` 依赖），
  零 pip 包、零应用代码。用户 `docker exec` 进去自己装。
  完整步骤见 `L2-workloads/idphoto/README.md`
- 底座：`nvidia/cuda:12.6.3-cudnn-runtime-ubuntu22.04`（Ubuntu 22.04 → python 3.10，
  满足项目 `numpy<=1.26.4` 约束；带 **cuDNN 9.5.1**）
- 持久化（bind mount，删容器不丢）：
  - `${MODELS_PATH}/idphoto/src` → `/workspace` — git clone + 模型权重
  - `${MODELS_PATH}/idphoto/pip-cache` → `/root/.cache/pip` — 重装走缓存
  - `./L2-workloads/idphoto` → `/opt/idphoto:ro` — 我们的脚本 + `requirements.txt`
  - ⚠️ 放在 `MODELS_PATH`（`/Development`，独立 1 TB 盘）而非仓库内 —
    权重 + pip 缓存近 1 GB，不占 196 GB 系统盘。
  - ⚠️ **挂目录而非单文件** — 单文件 bind mount 绑源文件 inode，宿主机改文件换了
    inode 后容器仍读到旧内容。挂目录按路径解析，改完立即生效。
- 安装/重置（GPU only，无设备切换）：
  ```
  ./paas-controller.sh prepare                                   # Stage 2 一条命令做完
                                                                 # 建目录 + clone + 下权重
                                                                 # 并询问是否 build + 2-install
  ```
  手工等价步骤：
  ```
  bash L2-workloads/idphoto/1-download-weights.sh                    # 宿主机（路径取 MODELS_PATH）
  docker compose --profile idphoto up -d --build idphoto
  docker exec -it ai_idphoto bash /opt/idphoto/2-install.sh      # 容器内
  docker exec -it ai_idphoto bash /opt/idphoto/3-run.sh          # 容器内 → 经 webapp 反代访问
  ```
  重来：`docker rm -f ai_idphoto` 后回到第 2 条。
  ⚠️ `clean model` / `clean all` 会连 `${MODELS_PATH}/idphoto`（clone + 权重 + pip 缓存）一起删 —
  重跑 `prepare` 恢复；若容器当时在跑，`/workspace` 挂载已失效，`prepare_idphoto()` 会自动重建容器。
- ⚠️ **上游 clone 永不修改** — `${MODELS_PATH}/idphoto/src` 保持 upstream 干净状态。
  所有修正在 `L2-workloads/idphoto/requirements.txt`，不动上游那份。
- ⚠️ **两个静默陷阱**（都不报错，只是结果错，故 `2-install.sh` 结尾必须断言）：
  1. 上游 `requirements.txt` 写 CPU 专用的 `onnxruntime`，装它 `get_device()` 永远返回
     `"CPU"`（`hivision/creator/human_matting.py:40`），**静默走 CPU、慢十倍**。
  2. `onnxruntime-gpu` ≤1.18 链 `libcudnn.so.8`，≥1.19 链 `libcudnn.so.9`。底座镜像只有
     `.so.9`，装 1.18 加载不到 CUDA provider，**又是静默回退 CPU**。上游 README 写 1.18.0
     是因为它假设 cuDNN 8。故须 `onnxruntime-gpu>=1.19,<1.20`。
  - 上游提到的 `pip install torch` **不需要** — 那只是给 cuDNN 配不好的人借 torch 自带的
    cuDNN，我们镜像里 cuDNN 是好的，省 ~2.5 GB。
  - 上游 `requirements.txt` 还漏了 `Pillow`（`hivision/utils.py:3` 用到）。
  - `gradio` 即使只跑 API 也必须装 —— `hivision/plugin/beauty/__init__.py` 无条件
    import `beauty_tools` → `grind_skin`，后者在模块级构建 `gr.Blocks`。
- ⚠️ **必须先停所有 `ai_vllm_*`** — birefnet-v1-lite 需 ~16 GB 显存，
  vLLM 占 24 GB 中的 ~22 GB，单卡装不下。
- WebUI 与 API 是两个入口：`app.py`（Gradio，容器内 :7860，有页面）vs `deploy_api.py`
  （FastAPI，:8080，7 个 POST 接口、**无页面**，留给 ai_webapp 集成）。
- ⚠️ **WebUI 走 ai_webapp 反代，不发布 7860**。三处咬合，改一个要一起改：
  `GRADIO_ROOT_PATH=/idphoto/ui`（compose）≡ `IDPHOTO_PREFIX`（`L3-ingress/webapp/main.py`），
  且代理必须转发 `x-forwarded-host`（否则 Gradio 把内网地址写进前端 config，页面空白），
  SSE 读超时必须为 `None`（否则长推理被掐断）。细节见 `L2-workloads/idphoto/README.md`。
- 抠图模型画质排序：`birefnet-v1-lite`（214MB，最好，唯一支持 GPU）> `rmbg-1.4`（176MB）> `modnet`（24.7MB）
  当前只下载了 `birefnet-v1-lite` + `retinaface-resnet50`。

---

### API 接口

### API 网关（ai_router :4000）

**生产接口：**
```
POST http://192.168.0.19:4000/v1/chat/completions  ← Router 动态路由到活跃 vLLM
Body: {"model": "qwen", "messages": [...]}
```

**Router 统一接口（Phase 4）：**
```
POST /v1/chat/completions             → OpenAI 兼容（动态路由到活跃 vLLM）
POST /v1/audio/transcriptions         → Whisper 直连
GET  /v1/gpu                          → GPU 状态 + 活跃模型 + 容器状态
POST /v1/gpu/mode                     → GPU 模式切换（llm/comfyui + 指定模型）
POST /v1/gpu/containers               → 容器管理（start/stop/restart）
GET  /v1/models                       → 本地模型列表
GET  /v1/models/available             → 已注册可切换模型列表
POST /v1/models/switch                → 切换活跃 LLM 模型
POST /v1/models/download              → 从 HuggingFace 下载模型
GET  /v1/health                       → Router 健康检查
```

### Web UI（ai_webapp :8888）
```
http://192.168.0.19:8888/           → 首页 + 显存面板
http://192.168.0.19:8888/gpu        → GPU 面板 + 启停容器
http://192.168.0.19:8888/models     → 模型管理
http://192.168.0.19:8888/status     → JSON API
```

### Whisper STT（:9998）
```
POST http://192.168.0.19:9998/v1/audio/transcriptions  → 转录音频
```

### ComfyUI（:8188）
```
POST http://192.168.0.19:8188/prompt   → 提交工作流
GET  http://192.168.0.19:8188/queue    → 查看队列
```
> ⚠️ 必须手动启动。绝不能在任何 ai_vllm_* 运行时启动。

### 调试专用（直连 vLLM :9997）
```
POST http://192.168.0.19:9997/v1/chat/completions
Body: {"model": "/models/qwen2.5-32b-instruct-awq", "messages": [...]}
```
> 注意：端口 9997 映射到当前活跃的 vLLM 容器（ai_vllm_qwen 或 ai_vllm_gemma）。

### Vault RAG（ai_rag :8081）
```
POST http://192.168.0.19:8081/v1/vault/query     → 查询 Vault + LLM 回答
POST http://192.168.0.19:8081/v1/vault/write     → 写回 Vault
POST http://192.168.0.19:8081/v1/vault/index/rebuild → 重建索引
GET  http://192.168.0.19:8081/v1/health          → 健康检查
```

### AI 证件照（ai_idphoto）

**WebUI（当前入口）**
```
http://192.168.0.19:8888/idphoto        → 落地页（状态 + 一键切 GPU + iframe 内嵌 Gradio）
http://192.168.0.19:8888/idphoto/ui/    → 反代到 ai_idphoto:7860（上游原版 Gradio）
```
7860 不对外发布。

**API（`deploy_api.py`，容器内 :8080，不对外发布，留给 ai_webapp 集成）**
```
POST http://ai_idphoto:8080/idphoto                 → 证件照（抠图+裁切+底色）
POST http://ai_idphoto:8080/human_matting           → 仅抠图
POST http://ai_idphoto:8080/add_background          → 仅换底色
POST http://ai_idphoto:8080/generate_layout_photos  → 六寸排版照
POST http://ai_idphoto:8080/watermark               → 加水印
POST http://ai_idphoto:8080/set_kb                  → 指定文件大小(KB)
POST http://ai_idphoto:8080/idphoto_crop            → 仅裁切（不抠图）
```
> ⚠️ `deploy_api.py` **没有任何页面**，浏览器打开是空的。WebUI 是 `app.py`。
> ⚠️ API 仅容器内部网络可达，宿主机无端口映射。ai_webapp 通过容器名访问。
> profile 门控，默认不启动：`docker compose --profile idphoto up -d idphoto`
> 应用需手动安装，见 `L2-workloads/idphoto/README.md`。
> ⚠️ `/idphoto` 默认 `human_matting_model=modnet_photographic_portrait_matting`，
> 但该权重**未下载**。画质优先且必须显式传：
> `human_matting_model=birefnet-v1-lite` + `face_detect_model=retinaface-resnet50`

### OpenClaw 专用配置
```
API Base URL:  http://192.168.0.19:4000/v1
API Key:       sk-CsNbakApBdKkWut0qf2jVA
Model Name:    qwen
```

---

## 活跃容器

| 容器 | 镜像 | 状态 | 用途 |
|---|---|---|---|
| `ai_vllm_qwen` | `vllm/vllm-openai:latest` | ✅ 运行中（默认） | LLM 推理 — Qwen 2.5 32B AWQ |
| `ai_vllm_gemma` | `vllm/vllm-openai:latest` | ⏸ 待创建（AWQ 权重未就绪） | LLM 推理 — Gemma 4 26B A4B |
| `ai_whisper` | `ghcr.io/speaches-ai/speaches:latest-cuda` | ✅ 运行中 | STT |
| `ai_webapp` | 本地构建 | ✅ 运行中 | Web UI |
| `ai_comfyui` | 自建 `comfyui-local:<COMFYUI_IMAGE_TAG>`（L2-workloads/comfyui） | ⏸ 停止（仅手动） | 视频/图像生成 |
| `ai_router` | 本地构建 | ✅ 运行中 | GPU Router / 多模型编排 |
| `ai_router_redis` | `redis:7-alpine` | ✅ 运行中 | Celery broker + cache |
| `ai_router_worker` | 本地构建 | ✅ 运行中 | Celery 异步任务 |
| `ai_rag` | 本地构建 | ⏸ 停止（Phase 6 新建） | Vault RAG / 知识库查询 |
| `ai_idphoto` | 本地构建（空壳） | ⏸ 停止（profile 门控，手动装） | AI 证件照 — HivisionIDPhotos |

---

## GPU / 显存分配

| 场景 | 活跃容器 | 显存占用 |
|---|---|---|
| LLM 模式 — Qwen 32B（默认） | ai_vllm_qwen | ~22 GB（gpu-util 0.95） |
| LLM 模式 — Gemma 4 26B（待量化） | ai_vllm_gemma | ~13 GB（估算，AWQ 4-bit） |
| 视频生成 | ai_comfyui 独占 | 最高 24 GB |

⚠️ **同一时间只能运行一个 vLLM 实例。vLLM 和 ComfyUI 不能同时运行。** Router 自动管理互斥（切换时先停再启）。

---

## 磁盘上的模型

| 模型 | 路径 | 大小 | 状态 |
|---|---|---|---|
| Qwen 2.5 32B Instruct AWQ | `models/qwen2.5-32b-instruct-awq/` | ~19 GB | ✅ 生产中 |
| Gemma 4 26B A4B（BF16 原始） | `models/gemma-4-26B-A4B/` | ~50 GB | ⏸ 需 AWQ 量化 |
| ComfyUI 模型 | `models/comfyui/` | ~31 GB | ⏸ ComfyUI 专用 |
| MiniMax-H3 FL2VA + H3-Image（ComfyUI） | `models/comfyui/{diffusion_models,text_encoders,vae,loras}/` | ~68 GiB | ✅ 已下载（视频六文件 41GiB：DiT int8 + nvfp4 编码器 + 双 VAE + 4/8-step LoRA，工作流 08/09；图像三文件 27GiB：image DiT int8 + image VAE fp16 + Qwen3.5 增强器，nvfp4 编码器同 sha 复用，工作流 10） |
| comfyui-docker v0.4.1 清单资产 | `models/comfyui/{text_encoders,checkpoints}/` | ~29 GiB | ⏸ `prepare` 下载（H3 int8 编码器 27 GiB + SAM3.1 掩码模型 1.7 GiB；驱动 `/client/` 的 H3 生图与局部修复工作流） |

**模型存储路径：** 由 `.env` 中 `MODELS_PATH` 控制（默认 `./models`，当前指向 `/Development/docker/docker-volumes/ai_paas`）。

设置了 `MODELS_PATH` 时，`./paas-controller.sh prepare` 会在仓库根目录建立 `models-link` 符号链接
指向该路径（`platform/scripts/core.sh` → `ensure_models_link()`），`clean all`（经 `purge_all_models()`）用 `remove_models_link()` 删除它。
链接已加入 `.gitignore`，仅为本机浏览方便 — 容器挂载仍直接使用 `MODELS_PATH` 绝对路径。

**模型下载注册表：** `./paas-controller.sh prepare` **不接受任何参数**，一次准备全部模型：

| 阶段 | 内容 | 大小 |
|---|---|---|
| `1` / `1.1…1.2` | 预检：compose 布局、`models-link` 创建或校验 | — |
| `2` / `2.1…2.5` | vLLM：注册表、下载器/容量检查、qwen、gemma、结果 | ~34 GiB |
| `3` / `3.1…3.5` | idphoto：宿主目录、clone、pip-cache、ONNX 权重、容器依赖 | ~320 MB |
| `4.1…4.4` | ComfyUI：模型链接/版本/GPU 预检、计划确认、镜像/容器/挂载、setup 文件 | — |
| `4.5.1…4.5.8` | 容器内 legacy `setup.sh`：节点、CogVideoX、LivePortrait、SD/SDXL、workflow、H3、MuseTalk | ~120 GB |
| `4.6` | comfyui-docker v0.4.1 清单资产（`prepare-runner.sh cached`：H3 int8 编码器 + SAM3.1 + 6 个画布工作流） | ~29 GB |
| `4.7` | ComfyUI 结果与重试/入口提示 | — |
| `5` | 汇总 preflight / vLLM / idphoto / ComfyUI 的 OK、FAILED、SKIPPED 状态 | — |

注册表在 `platform/scripts/data_models.sh`，每个条目为 `name → HF repo_id｜本地目录名｜大小`。
新增模型需要四处改动：`VLLM_MODEL_REGISTRY` 一行、`VLLM_MODEL_ORDER` 一行、一个
`_download_<name>()` 清单函数、以及 `_vllm_expected_shards` / `_vllm_present_shards`
里的分片尺寸（本地目录名必须与 `docker-compose.yml` 中对应 `vllm-<name>` 服务的
`--model` 路径一致）。

**下载方式与 ComfyUI 一致 —— aria2c，不用 git-lfs。** 走 `platform/libs/{http,fileinfo,fetch}.sh`：
每文件 16 连接、逐文件 SHA-256 校验、断点续传、单个分片失败不放弃其余分片。
校验和硬编码在清单里（来自 HF tree API 的 `lfs.oid`，即内容的 sha256），**不在运行时拉 API**。
非 LFS 的小 JSON 走 `libfetch_config` 不校验（API 对这类文件给的 `oid` 是 git blob sha1）。
`prepare_vllm_info` 只查分片尺寸不查校验和（输出中已注明），避免为一行状态 hash 34 GiB。

> 完整背景、判断依据、新增模型的操作步骤和两个易踩的坑：
> **[`model_downloads.md`](model_downloads.md)** —— 改这段代码前先读它。

## 运行时数据目录

| 目录 | 位置 | 用途 |
|------|------|------|
| `router_db` | `./L4-state/router_db` | Router SQLite 数据库 |
| `router_redis` | `./L4-state/router_redis` | Redis 持久化数据 |
| `rag_chroma` | `./L4-state/rag_chroma` | ChromaDB 向量索引 |
| `idphoto` | `${MODELS_PATH}/idphoto` | HivisionIDPhotos 代码 (`src/`) + 模型权重 + pip 缓存 — 在 `/Development` 独立盘，不在仓库内 |
| `comfyui_workdir` | `./L4-state/comfyui_workdir` | ComfyUI 状态 |
