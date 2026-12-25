# L2-workloads — GPU 工作负载（可装卸插件）

## 1. 本层职责

所有真正消耗显存的服务。每个目录是一个**自包含插件**：代码/脚本在这里，
容器定义在根 `docker-compose.yml`，调度登记在 `platform/gpu-registry.json`。
加一个新 GPU 服务 = 新建一个子目录 + 两处登记，Router 代码零改动。

## 2. GPU 独占表（回答"谁在用显卡"）

单卡 RTX 3090 24GB，无 MIG。除 whisper 外全部 `exclusive: true`：
**任一独占容器启动时，Router 自动停掉其他所有独占容器。**

| workload | 容器 | exclusive | profile | 显存占用 | 启停方式 | 本层有目录？ |
|---|---|---|---|---|---|---|
| vLLM Qwen 32B AWQ | `ai_vllm_qwen` | ✅ 独占 | `llm-qwen` | ~22 GB | Router / compose 默认启动 | ❌ 纯镜像，只活在 compose + registry |
| vLLM Gemma 4 26B | `ai_vllm_gemma` | ✅ 独占 | `llm-gemma` | ~13 GB | Router 切换（AWQ 权重待就绪） | ❌ 同上 |
| ComfyUI | `ai_comfyui` | ✅ 独占 | `comfyui` | 最高 24 GB | Router / GPU 面板 | ✅ `comfyui/` |
| HivisionIDPhotos | `ai_idphoto` | ✅ 独占 | `idphoto` | ~16 GB | Router / GPU 面板 | ✅ `idphoto/` |
| Whisper STT | `ai_whisper` | ❌ 可共存 | 无（常驻） | 3-4 GB，TTL 5 分钟自动卸载 | `restart: unless-stopped` | ❌ 第三方镜像 |
| matting（规划中） | `ai_matting`（待定） | ✅ 独占 | `matting` | 待测 | Router | 预留落点 `matting/`，照 idphoto 空壳模式 |

## 3. 数据从哪来、到哪去

### ComfyUI（`comfyui/`）
```
浏览器 → webapp:8888 反代/直连 :8188
   │
   ai_comfyui 读：
   ├─ /models            ← 宿主 MODELS_PATH/comfyui（/Development 独立盘）
   ├─ /root/ComfyUI      ← L4-state/comfyui_workdir（工作区、custom_nodes，git-ignored）
   ├─ /root/ComfyUI/workflows      ← 本目录 workflows/（git 跟踪的 10 个预置工作流）
   ├─ /root/ComfyUI/extra_model_paths.yaml ← 本目录同名文件
   ├─ /root/ComfyUI/setup.sh       ← 本目录 setup.sh（:ro，容器启动装节点/下权重）
   ├─ /root/user-scripts           ← 本目录 user-scripts/（pre-start.sh pip 自愈）
   ├─ /root/ComfyUI/libs           ← platform/libs（:ro，aria2c 下载封装）
   └─ /data/tracking               ← L4-state/comfyui_tracking（BFF SQLite 账本）
```
镜像内另带 comfyui-docker v0.4.1 的 prepare 工具链（`/opt/prepare`）与同源 BFF/客户端：
工作流资产在启动时自愈，BFF 同步进 `custom_nodes/comfyui_docker_bff`，浏览器入口为
`http://localhost:8188/client/`。

### HivisionIDPhotos（`idphoto/`）— 空壳容器模式，matting 的模板
```
浏览器 → webapp:8888/idphoto/ui（反代；7860 不发布到宿主）
   │
   ai_idphoto（镜像里只有 apt 系统库，零 pip 包）
   ├─ /opt/idphoto     ← 本目录整体挂载（:ro）：0-entrypoint + 1~3 脚本 + requirements
   ├─ /workspace       ← MODELS_PATH/idphoto/src（上游 clone + ONNX 权重，独立盘）
   └─ /root/.cache/pip ← MODELS_PATH/idphoto/pip-cache（重装秒级）
```
pip 包装在容器可写层，`docker restart` 不丢；`docker rm` 后按 README 重跑 2-install.sh。

## 4. 目录地图

```
comfyui/
├── setup.sh                 # 容器内安装脚本（节点 + 权重，8 步）
├── user-scripts/pre-start.sh# 启动前 pip 自愈 + Manager 启用
├── workflows/               # 预置工作流 01-10 + 素材（git 跟踪，webapp 只读挂载）
├── manifests/               # comfyui-docker v0.4.1 资产清单（模型 + 画布工作流）
├── assets/workflows/        # v0.4.1 捆绑工作流 + api/ 模板
├── lib/ + scripts/          # manifest 下载引擎 + prepare runner
├── backend/                 # 同源 BFF（/client-api/v1）
├── client/                  # AIGC 创作台（构建时装入 /client/）
└── extra_model_paths.yaml   # ComfyUI 模型路径映射
idphoto/
├── Dockerfile               # 故意的空壳：cuda 基础镜像 + 系统库
├── 0-entrypoint.sh          # 探测 pip 是否已装，没装则挂住不崩溃
├── 1-download-weights.sh    # 宿主机跑：clone + 下 ONNX（aria2c + 字节数校验）
├── 2-install.sh             # 容器内跑：装依赖，结尾断言 get_device()==GPU
├── 3-run.sh                 # 容器内跑：起 Gradio WebUI
├── requirements.txt         # 修正过的依赖（onnxruntime-gpu 版本坑见 README）
└── README.md                # 5 步安装 + 两个静默回退 CPU 的陷阱
```
