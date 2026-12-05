# L4-state — 运行时状态

## 1. 本层职责

容器运行时产生的一切可变数据。**整个目录 100% git-ignored，没有任何 git 跟踪文件**——
`git status` 永远看不到这里，删容器不丢数据，但 `./paas-controller.sh clean data` 会清空这里。

git 跟踪的工作流和配置文件不在这里，在 `L2-workloads/comfyui/`（wipe 不受影响）。

## 2. 谁写、谁读、能不能删

| 目录 | 写入者 | 读取者 | 删了会怎样 |
|---|---|---|---|
| `router_db/` | ai_router（SQLite，容器内 `/app/db`） | ai_router、ai_router_worker | API key、任务记录丢失；容器自动重建空库 |
| `router_redis/` | ai_router_redis（AOF + dump，容器内 `/data`） | Celery broker/backend | 排队中的异步任务丢失；重启自动重建 |
| `rag_chroma/` | ai_rag（容器内 `/db/chroma`） | ai_rag | 向量索引丢失，需 `/v1/vault/index/rebuild` 重建 |
| `comfyui_workdir/` | ai_comfyui（容器内 `/root/ComfyUI`） | ai_comfyui | custom_nodes、ComfyUI 状态全丢；setup.sh 重跑恢复，模型权重在独立盘不受影响 |
| `cookies/` | ai_cookie_manager（容器内 `/cookies`） | ai_webapp 只读、cookie-manager 读写 | yt-dlp 登录态丢失，需重新 noVNC 登录 |
| `chrome-profile/` | ai_cookie_manager（容器内 `/data/chrome-profile`） | 同上 | Chromium 会话丢失 |
| `media/` | webapp 下载功能（`.env` 未配 MEDIA_ROOT 时的回退点） | webapp | 下载产物丢失 |

## 3. 运维注意

- **属主混合**：容器内 root 进程写出的目录是 root 属主（如 `router_redis/`、`comfyui_workdir/`），
  普通用户 `mv`/`rm` 会遇到 Permission denied。用 `./paas-controller.sh fix-permissions` 处理，
  或在自己的终端用 sudo。
- **搬迁前提**：移动本层任何目录前先 `docker compose stop`，SQLite/Redis 写入中搬迁会损坏。
- **清理命令**：`./paas-controller.sh clean data`（先停全部服务，再 `rm -rf L4-state/*`，
  然后重建 `comfyui_workdir/ router_db/ router_redis/` 三个必需目录）。
- 模型权重**不在**本层：在 `.env` 的 `MODELS_PATH`（当前指向 /Development 独立盘），
  仓库根的 `models-link` 是它的浏览符号链接。
