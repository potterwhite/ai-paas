# ai-paas 文档索引

系统总览、五层架构图和常用命令在**仓库根 [`README.md`](../../README.md)**，本目录只放过程文档。

## 目录

| 路径 | 内容 | 什么时候读 |
|---|---|---|
| [`guide.md`](guide.md) | AI Agent 工作手册：硬规则、commit 格式、常见错误 | 每次会话开始、动任何代码前 |
| [`progress/progress.md`](progress/progress.md) | Phase 1-6 状态与提交记录 | 了解项目演进 |
| [`progress/NEED_TO_DO.md`](progress/NEED_TO_DO.md) | 未完成任务（开工前必读） | 领任务时 |
| [`progress/phase4-plan.md`](progress/phase4-plan.md) | Router GPU 调度架构设计 | 改调度逻辑时 |
| [`progress/phase5-plan.md`](progress/phase5-plan.md) | SynapseERP 集成规划（远期） | Phase 5 启动时 |
| [`references/model_downloads.md`](references/model_downloads.md) | aria2c 下载机制、校验和来源、加模型步骤 | 改 `data_models.sh` / `setup.sh` 前 |
| [`references/wiki-internals.md`](references/wiki-internals.md) | Wiki 目录结构、两次 LLM 调用流程、token 预算 | 改 Wiki/RAG 链路时 |

## 文档约定

- 中文是唯一权威版本（旧英文镜像已删除）
- 基础设施事实以各层 `README.md` 为准，过程文档记录"为什么这么做"
- 过时文档直接删除，git 历史可溯；不为已删除的文件保留死链
