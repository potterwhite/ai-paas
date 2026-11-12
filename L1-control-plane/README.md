# L1-control-plane — 控制面（平台内核）

## 1. 本层职责

这张 3090 的"操作系统内核"：决定**哪个 GPU 工作负载在什么时候持有显卡**，并对外提供统一 API。

| 组件 | 容器 | 技术栈 | 职责 |
|---|---|---|---|
| `router/` | `ai_router` | FastAPI | OpenAI 兼容 API、API key 鉴权、GPU 模式切换、容器白名单管理 |
| `router/`（同镜像第二实例） | `ai_router_worker` | Celery worker | 异步执行容器停启、模型切换长任务 |
| （Redis 不在本层目录） | `ai_router_redis` | redis:7-alpine | Celery broker/backend，状态在 `L4-state/router_redis/` |

## 2. 数据从哪来、到哪去

```
浏览器 / 应用客户端
   │ HTTP :4000（OpenAI 兼容 /v1/*）
   ▼
ai_router ──读 platform/gpu-registry.json（只读挂载 /config/gpu-registry.json）
   │        ──挂载 /var/run/docker.sock（只读）→ Docker API：start/stop 容器
   │
   ├─ /v1/chat/completions ──HTTP──► ai_vllm_qwen:8000（按 registry 的 base_url 路由）
   ├─ /v1/audio/transcriptions ──HTTP──► ai_whisper:8000
   ├─ GPU 切换任务 ──broker──► ai_router_worker ──Docker SDK──► 停旧 exclusive 容器 → 启新容器
   └─ 任务持久化 ──SQLite──► /app/db/router.db（宿主 L4-state/router_db/）
```

关键规则（`app/core/router_engine.py`）：启动任一 `exclusive: true` 容器前，先停掉其他所有 exclusive 容器。
profile 只是 compose 的启动过滤器，**真正的互斥锁在 Router 引擎里**。

## 3. 目录地图

```
router/
├── Dockerfile              # 本地构建，router 与 router-worker 共用
├── requirements.txt
└── app/
    ├── main.py             # FastAPI 入口
    ├── config.py           # 从 /config/gpu-registry.json 派生配置，自身不定义拓扑
    ├── api/routes/         # gateway / gpu / keys / models / tasks
    ├── core/               # router_engine（互斥调度）、gpu_monitor、container_mgr
    ├── workers/            # Celery 任务
    ├── models/             # SQLAlchemy 模型（Python 代码，非权重；.gitignore 例外保留）
    └── providers/          # 后端 Provider 抽象（vllm / whisper / comfyui）
```

容器内路径与宿主路径不同，改名不影响代码：Python 只读 `/config/gpu-registry.json` 这类容器内绝对路径。
