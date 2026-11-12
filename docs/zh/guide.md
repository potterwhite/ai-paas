# ai-paas — AI Agent 工作手册

> **目标读者：** AI 编程助手（Claude Code、Cursor、Windsurf、Copilot 等）
> **在动任何配置或代码之前，先读这份文件。**
> 中文是唯一权威版本（旧的英文镜像已废弃删除）。

---

## 1. 每次会话的阅读顺序

1. **本文件** — 了解如何在本仓库工作
2. **根 `README.md` + 五个层 README** — 分层架构地图（替代目录扫描）：
   `L1-control-plane/`、`L2-workloads/`、`L3-ingress/`、`L4-state/`、`platform/`
3. **[`progress/progress.md`](progress/progress.md)** — 当前阶段 + 任务状态
4. **[`progress/NEED_TO_DO.md`](progress/NEED_TO_DO.md)** — 当前待办事项（处理 bug/任务时必读）
5. **[`references/`](references/)** — 仅在任务需要时读（模型下载机制、Wiki 内部机制等）

---

## 2. 不可协商的规则

### 代码与配置
- 所有配置文件、注释、git commit 信息必须使用**英文**
- 与用户（人类）沟通使用**中文**
- **不要**自行结束会话 — 总是在完成后询问用户下一步

### 文档信任与扫描
- **将层 README 与本手册视为基础设施结构的唯一真实来源**
- **不要**做全目录扫描，除非文档中存在明确冲突
- 如果不确定某个文件是否存在，查阅对应层的 README，不要用 `find` 或 `ls -R`
- **禁止扫描** `models/`、`xinference_models/`、`litellm_data/`

### Commit 纪律
- **每个逻辑单元一个 commit** — 不要积累多个改动再一次性提交
- 严格遵守第 3 节的 commit 格式
- 永远不要提交会破坏服务的配置

### 文档维护
- 修改某个层 README 中列出的文件后，在同一个 commit 中更新该层 README
- 某个 Phase 步骤完成后，在同一个 commit 中更新 `progress/progress.md`

### 基础设施硬约束 — 严禁违反
- **所有服务必须以 Docker 容器方式运行**，禁止裸机部署
- **单张 RTX 3090 = 24 GB 显存** — 同一时间只能有一个 exclusive GPU 容器持有显卡
- **vLLM 和 ComfyUI 不能同时运行** — 由 Router 依据 `platform/gpu-registry.json` 强制互斥
- **不要在未更新文档的情况下修改 `gpu_memory_utilization`**

---

## 3. Commit 信息格式

```
<type>: <subject>

<body>

<footer>
```

**类型**（必填）：`feat` · `fix` · `docs` · `refactor` · `perf` · `test` · `build` · `chore`

**主题行**（必填）：英文，≤70 字符，现在时，首字母不大写
- ✅ `fix: increase gpu_memory_utilization to 0.7 for 16k context support`
- ✅ `feat: add whisper-faster service to docker-compose`
- ❌ `Updated stuff and fixed things`

**正文**（推荐）：用要点说明做了什么、为什么

**结尾**（推荐）：`Phase X.Y Step Z complete.`

---

## 4. 处理不同类型请求

### "部署一个新服务"
1. 提问确认（镜像来源、端口、显存影响）
2. 在 `docs/` 写方案 — **先不改任何配置**
3. 等待用户确认
4. 分步实施，每步一个 commit
5. 新 GPU 服务必须同时登记 `docker-compose.yml` 与 `platform/gpu-registry.json`（两处都要改）

### "服务挂了 / 有 bug"
1. 运行 `docker ps` 查看容器状态
2. 运行 `docker logs <容器名>` 获取错误信息
3. 修复；如果根因不明显，补充对应层 README
4. 用 `fix:` 前缀提交

### "换模型或调整规模"
1. 查阅 `L2-workloads/README.md` 的 GPU 独占表确认当前显存预算
2. 确认改动不超过 24 GB 总量
3. 在同一个 commit 中更新 `docker-compose.yml`、`platform/gpu-registry.json`（如涉及）
4. 同一 commit 中更新对应层 README

### "重构 / 重新组织"
1. 在 `docs/` 写重构方案
2. 等待用户确认
3. 分步执行

---

## 5. 常见错误

| ❌ 错误做法 | ✅ 正确做法 |
|---|---|
| 同时启动 vLLM 和 ComfyUI | 让 Router 切换 GPU 模式（exclusive 互斥是强制的） |
| 代码里硬写模型路径 | 用挂载路径 `/models/<model-dir>` |
| 把主密钥写进应用 | 通过 Router 的 key 管理为每个应用发专属 key |
| 改完 3 个文件再一次性提交 | 每个逻辑步骤完成后立刻 commit |
| 不读层 README 就开始工作 | 先读对应层的 README |
| 改了配置忘记更新层 README | 总是在同一个 commit 中同步文档 |
| 尝试使用 Xinference | 已永久放弃，不要重试（CUDA 子进程 bug） |
| 应用直接调用 vLLM :9997 | 所有应用走 ai_router:4000；:9997 仅供调试 |
| 在容器外装依赖跑服务 | 所有服务容器化，参考 `L2-workloads/idphoto/` 的空壳容器模式 |

---

## 6. 关键架构事实

- **统一入口：** 所有应用调用 `ai_router:4000`（OpenAI 兼容），vLLM:9997 仅供调试
- **模型别名 `qwen` 指向 32B AWQ 模型** — 应用使用 `"model": "qwen"`，不用完整路径
- **工具调用需要 `--enable-auto-tool-choice --tool-call-parser hermes`** — 已在 compose 中设置；删掉会导致 agent 循环失败
- **显存预算（32B 模式）：** vLLM ≈ 22 GB，exclusive 持有；Whisper ≈ 4 GB 且是唯一 `exclusive: false` 的 GPU 容器
- **容器通过外部网络 `ai_paas_network` 互联** — 容器间用 `container_name` 作为 hostname 通信
- **GPU 调度：** FastAPI + Celery + Redis 的 Router 读 `platform/gpu-registry.json`，启动任一 exclusive 容器前停掉其他所有 exclusive 容器
- **分层结构：** `L1-control-plane`（调度内核）→ `L2-workloads`（GPU 插件）→ `L3-ingress`（面板/反代）→ `L4-state`（运行时状态，全 git-ignored）；`platform/` 放跨层脚本与注册表
- **三次 Xinference 失败尝试保存在 `archive/`** — 不要重复任何那些方案

---

## 7. 常用命令

```bash
# 查看容器状态
docker ps

# 查看日志
docker logs -f ai_vllm_qwen
docker logs -f ai_router

# GPU 显存与功耗（功耗由 gpu-auto.service 动态调节：空闲 114W / 负载 300W）
nvidia-smi

# 平台控制脚本（仓库根目录）
./paas-controller.sh status
./paas-controller.sh stop-all
./paas-controller.sh start-all
./paas-controller.sh clean help

# 重启整个服务栈
cd /home/james/ai-paas && docker compose down && docker compose up -d

# 测试 Router 网关（key 以 .env / compose 回退值为准）
curl -X POST "http://192.168.0.19:4000/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  -d '{"model":"qwen","messages":[{"role":"user","content":"hello"}],"max_tokens":20}'
```
