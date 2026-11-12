# Wiki 内部机制参考

> 来源：原 `architecture.md` 的 Wiki 深度章节（2026-11 分层重构时抢救）。
> Wiki Pure 方案替代传统 RAG 的决策背景见项目记忆；本文只讲机制。

## 1. Vault 内的文件结构

```
/vault/
├── _schema/                    ← 指令模板（告诉 LLM 如何工作）
│   ├── query.md                ← 查询时的 system prompt
│   ├── ingest.md               ← 入库时的 system prompt
│   ├── lint.md                 ← 校验时的 system prompt
│   └── templates/              ← Wiki 页面模板
│       ├── entity.md
│       └── concept.md
│
├── _wiki/                      ← Wiki 页面（LLM 生成的结构化知识）
│   ├── index.md                ← 目录索引（所有页面的链接列表）
│   ├── hot.md                  ← 热缓存（最近使用的页面）
│   ├── log.md                  ← 操作日志
│   ├── entity/                 ← 实体页面
│   └── concept/                ← 概念页面
│
└── **/*.md                     ← 源文档（用户写的原始笔记）
```

## 2. 查询流程（两次 LLM 调用）

```
用户问题: "什么是 RAG？"

Step 1  读取 _schema/query.md（指令模板）
Step 2  读取 _wiki/index.md + _wiki/hot.md（索引与热缓存）
Step 3  第一次 LLM 调用 —— 选页
        输入: schema + 问题 + 索引，max_tokens=500
        输出: ["_wiki/concept/rag.md", "_wiki/concept/vector-search.md"]
Step 4  读取被选中的页面
Step 5  第二次 LLM 调用 —— 生成答案
        输入: schema + 问题 + 页面内容，max_tokens=1600
Step 6  扫描答案中的 [[页面名]]，提取引用列表返回前端
```

## 3. Token 预算（Qwen 32B 上下文 8192）

```
总预算: 8192 tokens
├── Schema 指令模板      1500
├── Index 目录索引       ~1500
├── Hot 热缓存           ~1500
├── Question 问题        ~100
├── Prompt overhead      ~200
└── Output               500（选页）或 1600（生成答案）

选页时合计 ~5300 tokens，安全；生成答案时页面内容是变量，长页面可能超限。
```

已知约束：index.md 与 hot.md 偏大（各约 1300-1600 tokens），输入基线接近 5000，
长页面生成时存在超 8192 的风险。缓解手段是压缩两个索引文件。

## 4. 故障排查

### Wiki 查询返回 "LLM 后端不可用"

1. `docker ps | grep ai_vllm` 确认 vLLM 在跑
2. `docker logs ai_vllm_qwen --tail 50` 看加载状态
3. 直接打 Router 验证（key 以 `.env` / compose 回退值为准，不是文档里的旧示例）：

   ```bash
   curl -X POST http://192.168.0.19:4000/v1/chat/completions \
     -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
     -H "Content-Type: application/json" \
     -d '{"model":"qwen","messages":[{"role":"user","content":"hi"}],"max_tokens":10}'
   ```

4. 报 `maximum context length is 8192 tokens` → 输入太长，压缩 `_wiki/index.md`、`_wiki/hot.md`
5. vLLM 没起：`docker compose --profile llm-qwen up -d`

### Wiki 链接 404

Router（:4000）只处理 `/v1/*` API，没有前端页面。Wiki 页面入口在 webapp：
`http://192.168.0.19:8888/wiki`。
