# ai-paas — 进度索引

> 最后更新：2026-11-13（分层重构后路径刷新）
> 中文是唯一权威版本。Phase 1-3 的计划文件已删除，完整历史可用 `git log` 追溯。

本文件是导航索引。仍保留的 Phase 计划在同目录下（`phase4-plan.md`、`phase5-plan.md`）。

---

## 总体状态

| Phase | 描述 | 状态 | 计划文件 |
|---|---|---|---|
| **Phase 1** | 计算中枢 — vLLM + 基础设施 | ✅ 完成 | 已删除（git 历史可溯） |
| **Phase 2** | 音视频翻译 — Whisper + Web UI（字幕/翻译/GPU 面板）| ✅ 完成 | 已删除（git 历史可溯） |
| **Phase 3** | 视觉生成 & 数字人 — ComfyUI + 显存切换 | ✅ 完成 | 已删除（git 历史可溯） |
| **Phase 4** | GPU Router / Orchestrator — 统一入口、GPU 独占调度、替代 LiteLLM、多模型切换 | ✅ 完成 | [phase4-plan.md](phase4-plan.md) |
| **Phase 5** | SynapseERP 集成 — Agent-First ERP，ai-paas 作为基础设施层 | ⏳ 规划中 | [phase5-plan.md](phase5-plan.md) |
| **Phase 6** | Vault RAG — Obsidian 知识库 AI 查询系统 | ✅ 完成 | 见下方提交记录；Wiki 机制见 [../references/wiki-internals.md](../references/wiki-internals.md) |

**当前状态：** Phase 6 完成（Vault RAG，现以 Wiki Pure 方案为主）。Phase 5 为远期规划。

关键里程碑：
- 2026-04-05：Phase 4 架构设计完成，Phase 3 手动时分调度方案归档
- 2026-04-09：多模型 vLLM 支持 — Docker Compose profiles + Router 多模型切换 + Webapp UI
- 2026-11-13：目录分层重构（L1-L4 + platform），文档体系做减法

---

## Phase 1 提交记录（已完成）

| 步骤 | 描述 | Commit |
|---|---|---|
| 1.1 | 初始栈：vLLM + 1.5B 测试模型 | `2203b16` |
| 1.2 | 交接文档 | `ef4935a` |
| 1.3 | 切换 14B 模型 + PostgreSQL + VRAM 0.7 + OpenClaw Key | `3f39fbf` |
| 1.4 | 工具调用支持（`--enable-auto-tool-choice --tool-call-parser hermes`） | `bb99ea5` |
| 1.5 | 文档重建：AI-First 结构 | `b8be598` |
| 1.6 | 目录清理：删废弃文件、.env、README | `89360cc` `523fda3` |

---

## Phase 2 提交记录（已完成）

| 步骤 | 描述 | Commit |
|---|---|---|
| 2.1 | 编写 Phase 2 计划 | `b8be598` |
| 2.2 | 添加 `ai_whisper`（speaches:latest-cuda）；CUDA 测试；显存共存验证（TTL 驱逐确认） | `ebc4daf` |
| 2.3–2.7 | Whisper 直连；webapp Dockerfile + FastAPI；字幕/翻译/GPU 页面；响应式 CSS | `ebc4daf` |
| 2.8 | 端到端测试 + 修复 Whisper URL bug（改为直连 ai_whisper） | `34155de` |
| 2.9 | 文档同步，标记 Phase 2 完成 | `34155de` |

---

## Phase 3 提交记录（已完成）

| 步骤 | 描述 | Commit |
|---|---|---|
| 3.2 | 添加 ai_comfyui 到 docker-compose；验证 GPU 直通 | `b649156` |
| 3.3 | CogVideoX-5B 工作流；修正模型格式；install-nodes + download-models + gpu-switch | `fcd8039` |
| 磁盘清理 | 删除 3 个冗余模型目录，释放 20GB | `8b5cf46` |
| 32B 升级 | vLLM 升级 Qwen2.5-32B-AWQ；gpu_memory_utilization 0.7→0.95 | `ab79c12` `202e06f` |
| /models UI | WebUI /models 页面 — HuggingFace 模型管理器 | `122e2df` |

---

## Phase 4 提交记录（已完成）

| 步骤 | 描述 | Commit |
|---|---|---|
| 4.1 | Router 骨架：FastAPI + Celery + Redis + SQLite | `d0f8862` |
| 4.2 | GPU 监控：pynvml + Docker SDK | `98bbf70` |
| 4.3 | LLM 代理：`/v1/chat/completions` + 鉴权中间件 | `453b28d` |
| 4.4 | GPU 调度：Celery switch + queue logic | `8265dd3` |
| 4.5-4.6 | 模型管理 + 多模型 vLLM：Compose profiles、Router 切换引擎、Webapp UI | `542e66d` |

---

## Phase 6 提交记录（已完成）

| 步骤 | 描述 | Commit |
|---|---|---|
| 6.1 | 设计文档 + 架构设计 | `0adec10` |
| 6.2 | 添加 rag 服务到 docker-compose | `4dd1fb7` |
| 6.3 | rag Dockerfile | `a101381` |
| 6.4 | main.py — FastAPI 入口 + /v1/vault/* 路由 | `fa73d67` |
| 6.5 | vault_writer.py — 写 AI 内容回 Vault | `68f7140` |
| 6.6 | config.py + embedding.py + requirements.txt | `fe875bc` |
| 6.7 | ChromaDB 索引（1754 文档）、vLLM 集成、端到端测试 | `fe875bc` |
| 6.8 | .gitignore 更新：忽略 rag_chroma 数据 | `0c5dcea` |

---

## 附录 — 已记录的失败方案

| 方案 | 失败原因 | 备注 |
|---|---|---|
| Xinference（xprobe/xinference:latest） | CUDA spawn bug：3 层进程嵌套破坏 `torch._C._cuda_init()` | 完整日志在 `archive/` |
| LiteLLM + SQLite | Prisma ORM 拒绝非 PostgreSQL URL | Phase 1.3 修复；Phase 4.5 整体被 Router 替代 |
| `VLLM_USE_V1=0` 环境变量 | vLLM 0.13.0+ 中不存在 | — |
| `VLLM_ENABLE_V1_MULTIPROCESSING=false` | 类型错误，必须是整数 `0` | compose 中现写 `=0` |
| `litellm/qwen` 模型字符串 | LiteLLM 1.82.1+ 返回 400，只有 `qwen` 有效 | 2026-03-28 验证 |
| Qwen2.5-72B AWQ + cpu-offload | RTX 3090 PCIe 带宽限制导致仅 0.5-2 tok/s | 2026-04-02 调研，已否决 |
