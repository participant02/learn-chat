# AGENTS.md

## Dependencies
- 无平台默认之外的新增 npm 依赖；存储用 expo-sqlite 的 localStorage polyfill（`src/utils/storage.ts`，禁止 AsyncStorage——已被沙箱拉黑）

## Architecture
- 纯前端 BYOK 架构：App 直接 fetch 用户自配 OpenAI 兼容端点（`/v1/chat/completions`），无后端
- `src/llm/client.ts`：LLM 配置存储（localStorage key `llm`）、连通性探测（`/v1/models`）、统一 llmChat（失败返回 null，绝不抛给 UI）
- `src/llm/prompt.ts`：人设 system prompt 组装（固定行为规则 + 创建时输入的 background + 按需检索的相关回忆）、主动消息场景提示、开场白、记忆提炼 prompt
- `src/soul/engine.ts`：主动引擎三层管线——触发器（定时/事件到期/情绪/沉默）→ 决策门（安静模式/每日频控/2小时间隔）→ 大模型生成（返回 SILENT 则不发；无 Key/失败则不发，无模板回退——用户明确要求所有消息必须模型真实生成）。定时回复逻辑未定、待重写：当前聊天页不展示主动消息（`kind==='proactive'` 被过滤）、不调用 `runProactiveEngine`，主动关心相关开关集中在设置页
- 状态持久化全部走 `storage`（localStorage keys：`companion`/`settings`/`memories`/`moods`/`conversations`/`activeId`/`lastCheckin`/`fired:YYYY-MM-DD`/`lastActive`/`llm`/`onboarded`/`drawerOpen`）
- 多对话模型：首页 `src/app/index.tsx` 展示对话列表 + 「新建对话」入口；创建伙伴在 `src/app/companion.tsx` 完成——只输入名字 + 一段「想让 AI 知道的记忆」（非必填，存 Companion.background），不再选性格/关系；创建后写入 `conversations` 并设 `activeId`，再 `replace('/chat')`；聊天页按 `activeId` 读写当前会话，消息存于各 `Conversation.messages`（不再用全局 `messages` key）
- 聊天页 `companionSpeak` 是唯一让伙伴开口的入口（回复/开场白统一走它）
- 侧边栏：`src/components/AppDrawer.tsx` 用 Modal 自制（沙箱禁用 @react-navigation/drawer），开关走 storage key `drawerOpen`；入口含 设置/API Key 管理/心情/回忆/重新开始；设置页在 `src/app/settings.tsx`（push 路由，可正常返回）
- Onboarding 完成必须 `router.dismissAll()` + `replace('/')`（进入首页），否则返回键会退回 care 页；流程为 privacy → intro → apikey → care → 首页

## Lessons
- 用户硬性要求：禁止任何模板/预写文案冒充伙伴发言，连兜底都不要；没配 Key 就用 UI 横幅引导配置
- 用户硬性要求：API Key 必须测试连接成功才能进入下一步，不允许跳过
- 用户硬性要求：Base URL 与模型名均由用户手填（Base URL 在所有服务商下都显示可编辑），禁止调用 /v1/models 自动拉取模型列表
- `useSyncExternalStore` 的 getSnapshot 必须返回稳定引用：storage.get 内部按 raw 字符串缓存解析结果，useStorage 用 useRef 固定默认值，否则 `[]` 字面量会导致 Maximum update depth exceeded
- useStorage 的 setter 同步写 localStorage，但 useSyncExternalStore 返回的值要等 React 重新渲染才更新；流式/高频回调里若用 render 快照 ref（`ref.current = state`）做增量更新会 stale、把新写入的消息覆盖丢失——改为同步提交函数（先更新 ref 再 setState），增量累加用闭包局部变量
- `@/` 路径别名可用（tsconfig paths，Metro 默认支持）
- RN 的 fetch 是 whatwg-fetch polyfill，不支持 `response.body` 流式读取（`blob()`/`bytes()` 也缺失）；SSE 流式必须用 XMLHttpRequest（`onprogress` 增量解析 `responseText`）
- 思考模式参数按服务商不同：DeepSeek 用 `thinking:{type:'enabled'}`+`reasoning_effort`，通义千问用 `enable_thinking:true`，OpenAI o 系列用 `reasoning_effort:'high'`；思考模式下不传 temperature，`max_tokens` 须留足思考链空间
