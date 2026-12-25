- **归档规则在 guide.md Section 2，不在此处** — 请读 `docs/en/1-for-ai/guide.md` ← 始终保留这行
- **归档操作**：将已完成的 items 按日期归档到 `docs/zh/2-progress/task-logs/NEED_TO_DO_ARCHIVED_YYYY-MM-DD.md`。每次 append 到最后，当日完成当日归档。
- **在此文档中的 items 都是未完成的**。
- **每次开始工作前先读取此文件**，了解当前待办状态。

> PKB目录如下：
> /Development/docker/docker-volumes/syncthing-docker/ObsidianVault/PARA-Vault/2_AREA/10-Area-Artificial_Intelligence/Project_AI_Marketing_Personal
> 1. 一切工作进度以PKB为准
> 2. 每次完成单元工作，就需要同步git/pkb
---

### 长期目标

- **MCP/Skills 集成**：将 MCP server 对接到 vLLM 的 tool calling 能力（`--enable-auto-tool-choice --tool-call-parser hermes`），使 OpenClaw 能使用外部工具

---

### 进行中工作

- [ ] **ComfyUI 自建镜像替换 yanwk**（分支 `feat/comfyui-self-built-image`）：已并入 comfyui-docker v0.4.1 的资产清单/下载工具链/同源 BFF/客户端；backend 34 项、client 36 项测试通过。镜像已成功构建并改用 .env 唯一版本源（`COMFYUI_COMMIT` + `COMFYUI_IMAGE_TAG`），Compose 不再有 `manual` 后备值；统一入口为 `./paas-controller.sh image build|pull|push comfyui`，Harbor 地址/项目/凭据/repo 全部来自 `.env` 的 `HARBOR_*`。用户侧完整 `prepare` 已报告 vLLM/idphoto/ComfyUI 全部 OK（legacy setup + manifest 资产完成）。`prepare` 分级输出、pre-start `--deps-only` 已验证。**仍待镜像拉取/推送实测、浏览器操作、持久化、Router 互斥和工作流回归**。完整计划见 PKB `progress-DEPLOY-comfyui自建镜像替换yanwk.md`

---

### 待解决问题

- [ ] **MuseTalk 运行时依赖**（`mmcv._ext` 卡点原由用户自行处理）：除 mmcv CUDA extension 外，2026-12-25 另确认 `chumpy` 使用 Python 3.12 已删除的 `inspect.getargspec`，且 `cv2` 缺 `libxcb.so.1`；三者都会影响 MuseTalk 节点 import。`xtcocotools` 的 Cython 3 / NumPy 2 构建问题已修复并验证可导入。详见 PKB: `plan-DEPLOY-musetalk-installation.md`

- [ ] **目录选择器懒加载**：`http://192.168.0.19:8888/download` 目录选择器一次性全扫 300 条 cap 导致 tv 等目录被截断消失。需改为先显示 lv1 顶层目录，点击展开再加载子目录。

- [ ] **Whisper 替代模型**：将 [此文章](https://mp.weixin.qq.com/s/yqR1bC72Cvh1tjPD0eP6rw) 的模型集成为 Whisper 替代，前端页面支持选择使用 Whisper 或新模型。

---

### 多模型支持后续

- [ ] **Gemma 4 26B AWQ 量化**：对 `/models/gemma-4-26B-A4B/`（BF16 ~50GB）做 AWQ 4-bit 量化，输出到 `/models/gemma-4-26B-A4B-awq/`，然后创建 vllm-gemma 容器并测试切换
