# L3-ingress — 接入层（面板、反代、应用服务）

## 1. 本层职责

人或外部系统接触平台的入口。不直接持有 GPU 计算逻辑，只做界面、反向代理和应用型服务。

| 目录 | 容器 | 端口 | 职责 |
|---|---|---|---|
| `webapp/` | `ai_webapp` | 宿主 :8888 → 容器 :8080 | 控制面板：字幕、翻译、GPU 面板、模型管理、Wiki、idphoto 反代 |
| `cookie-manager/` | `ai_cookie_manager` | :6901 noVNC / :6902 健康检查（profile 门控，默认不启动） | yt-dlp cookie 自动续期 |
| `rag/` | `ai_rag` | :8081 | Vault RAG/Wiki 查询服务（ChromaDB + BGE + 调 Router） |

## 2. 数据从哪来、到哪去

```
浏览器
  │ http://192.168.0.19:8888
  ▼
ai_webapp（FastAPI + 内联 HTML，main.py 单文件 5000+ 行）
  ├─ /gpu /models        → 调 ai_router:4000（GPU 控制走控制面，不直连 Docker）
  ├─ /subtitle /translate→ 调 ai_whisper:8000（直连，OpenAI 兼容 STT）
  ├─ /idphoto/ui         → 反代 ai_idphoto:7860（GRADIO_ROOT_PATH 子路径；SSE 超时 None）
  ├─ /wiki              → 调 ai_rag:8081
  ├─ 模型管理            → 读写挂载的 /models（宿主 MODELS_PATH）
  └─ 下载目录浏览        → 挂载的 /media（.env 的 MEDIA_ROOT，未配置则落 L4-state/media）

ai_rag:8081
  ├─ 读 /vault           ← 宿主 VAULT_PATH（Obsidian Vault）
  ├─ 读写 /db/chroma     ← L4-state/rag_chroma
  └─ LLM 调用            → ai_router:4000（带 ROUTER_API_KEY）

ai_cookie_manager（profile=cookies，按需启动）
  ├─ 写 /cookies/cookies.txt      ← L4-state/cookies（webapp 只读挂同一份）
  └─ Chromium 登录态 /data/chrome-profile ← L4-state/chrome-profile
```

反代硬约束（idphoto 踩过的坑）：必须转发 `x-forwarded-host`，否则 Gradio 把内网地址写进前端配置导致白屏；
SSE 长连接读超时必须为 `None`，否则长推理被掐断。

## 3. 目录地图

```
webapp/
├── Dockerfile
├── entrypoint.sh
├── requirements.txt
├── main.py          # 全部页面路由 + 反代逻辑 + 内联 HTML/CSS/JS
└── static/          # 静态资源
cookie-manager/
├── Dockerfile
├── entrypoint.sh / supervisord.conf / start-chromium.sh
├── main.py          # cookie 续期 + 健康 API
└── requirements.txt
rag/
├── Dockerfile
├── requirements.txt
└── app/             # FastAPI：/v1/vault/query | /write | /index/rebuild
```
