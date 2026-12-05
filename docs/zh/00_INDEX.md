# ai-paas — 文档索引

> 最后更新：2026-03-28 · 状态：Phase 1 完成，Phase 2 待启动
> **Related:** [English version →](../en/00_INDEX.md)

---

## 1 · AI Agent 与开发者参考（`1-for-ai/`）

每次会话从这里开始，在动任何配置之前按顺序阅读。

| 文档 | 用途 |
|---|---|
| [`en/1-for-ai/guide.md`](../en/1-for-ai/guide.md) | ⭐ 工作规则、commit 格式、常见陷阱、关键架构事实（英文权威版） |
| [`zh/1-for-ai/guide.md`](1-for-ai/guide.md) | ⭐ 工作手册（中文翻译版） |
| [`zh/1-for-ai/wiki-internals.md`](1-for-ai/wiki-internals.md) | Wiki 内部机制：Vault 结构、两次 LLM 调用流程、token 预算 |
| [`en/1-for-ai/codebase_map.md`](../en/1-for-ai/codebase_map.md) | ⭐ 完整基础设施地图 — 容器、API、显存、文件。读这个代替扫描目录。 |
| [`zh/1-for-ai/model_downloads.md`](1-for-ai/model_downloads.md) | ⭐ 模型下载：为什么弃用 git-lfs 改 aria2c、校验和从哪来、怎么加新模型。改 `data_models.sh` / `setup.sh` 前必读。 |
| [`en/1-for-ai/ai_docs_system_template.md`](../en/1-for-ai/ai_docs_system_template.md) | 构建本文档体系所用的模板参考（非项目文档） |

---

## 2 · 项目进度（`2-progress/`）

| 文档 | 用途 |
|---|---|
| [`en/2-progress/progress.md`](../en/2-progress/progress.md) | 阶段状态、步骤日志（含 commit hash）、Phase 2-3 检查清单、失败方案记录 |
| [`zh/2-progress/NEED_TO_DO.md`](2-progress/NEED_TO_DO.md) | ⭐ 当前待办事项 — 处理 bug 或下一个任务时必读 |

---

## 3 · 架构设计与亮点（`3-highlights/`）

| 文档 | 用途 |
|---|---|
| [`en/3-highlights/architecture_vision.md`](../en/3-highlights/architecture_vision.md) | 每个重大架构决策的背景与理由 |
| [`en/3-highlights/archived/`](../en/3-highlights/archived/) | 已废弃的方案和完整调试日志 — 保留作历史参考，永不删除 |

---

## 4 · 新成员入门（`4-for-beginner/`）

| 文档 | 用途 |
|---|---|
| [`en/4-for-beginner/quick_start.md`](../en/4-for-beginner/quick_start.md) | 前置条件、启动服务栈、API 密钥发放、常见首次错误 |
| [`zh/4-for-beginner/comfyui_workflows_guide.md`](4-for-beginner/comfyui_workflows_guide.md) | ⭐ ComfyUI 6 个内置工作流完整说明 — 是什么、为什么、怎么用、互补关系 |
