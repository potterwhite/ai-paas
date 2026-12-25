# ai-paas

单卡 RTX 3090 自托管 AI 平台：LLM 推理、语音转写、视觉生成、证件照与 Wiki 知识查询，
统一在 OpenAI 兼容 API 与一个 Web 面板之后。零云依赖，数据不出本机。

## 怎么看这个仓库（五层结构）

目录即架构。数字前缀就是数据/控制流经的层次：

```
第 0 层  宿主机（仓库之外）
  Docker · NVIDIA 驱动 · gpu-auto.service（空闲 114W / 显存超 2GB 自动 300W）
  Harbor · GitLab · Nginx · Syncthing（纯 CPU 的合租服务，与本平台无架构关系）
        │
第 1 层  L1-control-plane/   控制面 = 操作系统内核
  ai_router + ai_router_worker + Redis
  读 platform/gpu-registry.json，经 Docker socket 执行 GPU 独占调度
        │
第 2 层  L2-workloads/        GPU 工作负载 = 可装卸插件（分时独占一张卡）
  vLLM(qwen/gemma，纯镜像无目录) · ComfyUI · idphoto · whisper(唯一可共存)
  〔预留〕matting —— 空壳容器模式照 idphoto
        │
第 3 层  L3-ingress/          接入层 = 控制面板与反代
  ai_webapp:8888（面板）· ai_rag:8081（Wiki/RAG）· cookie-manager
        │
第 4 层  L4-state/            运行时状态（100% git-ignored，容器生灭不丢）
  router_db · router_redis · rag_chroma · comfyui_workdir · cookies · chrome-profile · media

跨层    platform/            GPU 注册表、控制脚本、下载函数库
仓库根  docker-compose.yml    唯一组装点（容器名/网络/容器内挂载点的契约）
        paas-controller.sh    日常运维入口
        models-link           → MODELS_PATH（/Development 独立盘，全部模型权重）
```

**一句话心智模型：Router 是内核调度器，registry 是设备表，每个 AI 服务是可装卸插件，webapp 是控制面板。**

### 数据怎么走

- 聊天/Agent：客户端 → `:4000/v1/chat/completions` → Router → 当前活跃 vLLM（:9997 仅调试）
- 语音：webapp → 直连 `ai_whisper:8000`
- 视觉生成/证件照：webapp 面板 → Router 切 GPU 模式（停独占者→启目标容器）→ ComfyUI :8188 / idphoto（经 webapp 反代，不直接发布端口）
- 知识查询：webapp `/wiki` → `ai_rag:8081` → 读 Vault → 调 Router 用 LLM 生成答案
- 权重与状态：模型只读 `/models`（独立盘）；可变状态只写 `L4-state/`

### 谁独占显卡

见 [`L2-workloads/README.md`](L2-workloads/README.md) 的 GPU 独占表。
规则只有一条：`exclusive: true` 的容器同一时刻只能活一个，由 Router 强制；whisper 是唯一例外（~4GB，TTL 自动卸载）。

## 常用命令

```bash
./paas-controller.sh status          # 容器与依赖状态
./paas-controller.sh start-all|stop-all|restart-all
./paas-controller.sh prepare         # 下载/校验全部模型权重（aria2c + sha256）
./paas-controller.sh image build comfyui  # 按 .env 构建 ComfyUI 镜像
./paas-controller.sh image push comfyui   # 推送 ComfyUI 镜像到 Harbor
./paas-controller.sh image pull comfyui   # 从 Harbor 拉取 ComfyUI 镜像
./paas-controller.sh clean help      # 清理操作（L4-state / 模型）
docker compose --profile idphoto up -d --no-start idphoto   # 只创建不启动，调度权交给 Router
curl http://192.168.0.19:4000/v1/health
```

## 文档

| 文档 | 用途 |
|---|---|
| [`docs/zh/1-for-ai/guide.md`](docs/zh/1-for-ai/guide.md) | AI Agent 工作手册：硬规则、commit 格式、常见错误（动代码前先读） |
| [`docs/zh/1-for-ai/codebase_map.md`](docs/zh/1-for-ai/codebase_map.md) | 基础设施唯一权威地图（替代目录扫描） |
| 每层的 `README.md` | 该层职责、数据流、目录地图 |
| [`docs/zh/2-progress/`](docs/zh/2-progress/) | 进度索引、NEED_TO_DO、各 Phase 计划 |
| [`docs/zh/1-for-ai/model_downloads.md`](docs/zh/1-for-ai/model_downloads.md) | 模型下载机制（aria2c + checksum） |
| [`docs/zh/1-for-ai/wiki-internals.md`](docs/zh/1-for-ai/wiki-internals.md) | Wiki 内部机制（Vault 结构、LLM 调用流程） |
| `CHANGELOG.md` | release-please 自动维护 |

## 硬约束

- 单卡 24GB，vLLM 与 ComfyUI/idphoto/matting 物理上不可共存，调度必须走 Router
- 所有服务容器化，禁止裸机部署；新 GPU 服务必须同时登记 compose 与 `platform/gpu-registry.json`
- 模型权重与大体积数据放 `/Development` 独立盘，不进系统盘、不进 git
