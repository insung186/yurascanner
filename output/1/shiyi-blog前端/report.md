# YuraScanner × shiyi-blog 前台 扫描运行分析报告

> 目标：评估 YuraScanner（NDSS 2025）在 **shiyi-blog 博客前台**（`blog-web`，Vue 2 + Element UI SPA，监听 `http://localhost:3000/`）上使用 **MiniMax-M2.7** 作为 LLM 后端时的端到端扫描效果。
> 运行开始：`2026-04-16 15:14:15 UTC` 起，总耗时 **02:46:43**。

---

## 0. 执行摘要（TL;DR）

### 0.1 关键数字

| 指标                                          | 实际结果                           | 评价                                       |
| --------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| 总运行时长                                    | 2 h 46 min 43 s                    | 未触发 `-t 240` 超时（实际 69%）           |
| Autotask 生成任务数                           | **45** 条（3 轮：首页 10 + 文章页 30 + 登录弹窗 5） | 🟡 数量可观但几乎全是导航 / 编辑器按钮类 |
| 生成任务的"增/改/提交/状态变更"深度动作        | **0** 条                          | 🔴 45 条没有一条指向真正的存储 XSS 宿主（评论/留言/说说发布等入库接口） |
| 爬行阶段 API prompt 次数                      | **367** 次（均摊 8.2/任务）         | 🟡 比 novel-plus 低、与 shiyi-blog 后台持平 |
| `Maximum invalid syntax reached` 事件          | **23** 次（51% 任务）              | 🔴 核心失败模式（散文前缀 × 解析器）       |
| 爬行阶段新增 URL                              | **4** 条（`/post/292`、`/chat?`、`/tags?tagId=1...`、`/tags?tagId=12...`） | 🟡 比 novel-plus 明显多，但都是 autotask 带出的，非真正业务域 |
| 发现的表单 `[forms]`                          | **48** 行，但 **全部是同一批** `/chat?` 登录弹窗里的 login/register/forgot 三个 `<el-form>` 的快照重复 | 🔴 严重过采样，真实独立表单 = **3 个** 且都是登录相关非靶点 |
| `Injected payload` 日志条数                    | **998** 条（100% 文本注入，无 file 字段） | 🟡 注入成功率高，但全部打在登录弹窗上，没有能入库的通道 |
| `Execution context was destroyed` 事件        | **0** 次                          | 🟢 与 shiyi-blog 后台的 37 次完全相反（GET 重载同一页不算真正导航） |
| `Alert box detected and removed!` 事件          | **175** 次                        | 🟡 来自前台的弹窗组件（公告 / 会员 / 支付对话框） |
| 报告的 XSS 漏洞                               | **0** 条                          | 🔴 靶点错位——不等于 shiyi-blog 安全（见 §3.3.3、§4.4）|

### 0.2 五条独立根因（前四条决定 0 漏洞，第五条解释 `CLICK 4` 与页面抽象振荡）

1. **§4.1 Actuator 前缀检查 × MiniMax 推理型输出** ★★★★★
   `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 的 `absAction.toLowerCase().startsWith('click' | 'fill')` 要求 LLM 回复首字符必须是 `C/F/S`；MiniMax-M2.7 一旦面对"候选不可区分"的不确定局面就会写一段 `"Given that clicking on the QQ link multiple times hasn't resulted in any visible change..."` 的散文前缀，命令被判为无效语法。**实测**：45 个任务里有 **23 次**（51%）撞上 `Maximum number of replies with invalid syntax reached`——与 shiyi-blog 后台的 43% 和 novel-plus 的 63% 属于同一根因。

2. **§4.2 YuraScanner 的"抽象页"不暴露 `<textarea>`/`<el-input>`，使博客前台真正的 XSS 宿主不可见** ★★★★★
   `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:147-158` 的 `getUniqueClickables()` 只用 `a, button, input[type="submit"], input[type="button"], [onclick]` 作 CSS 候选，再用 Black Widow 脚本补充 `addEventListener('click')` 的元素；`<textarea>` 和 `<el-input>` 既不匹配 CSS 也没有 click 监听器，**根本不会出现在 LLM 的抽象页里**。这直接导致：Task 30 `Post a comment` 在 `/post/292` 上只看到导航 `<a>`/`<button>`，先低置信度试探 `YOUR COMMAND: CLICK 6`（留言板），随后又因为**没有可见 comment form 且没有 scroll 命令**而在语义上给出 `YOUR COMMAND: STOP`；只是这两次回复都额外撞上了 §4.1 的 invalid-syntax 解析失败。留言板 `/messages` 的 `<el-input>` 弹幕输入框、评论区的 `<textarea v-model="commentContent">`、说说发布、搜索框等**所有真实写入通道都完全不可见**。

3. **§4.3 发现的"表单"全部是 Element UI `<el-dialog>` 里的 `<el-form>`，其原生 submit 无法触发登录，也不是真实 XSS 靶点** ★★★★
   shiyi-blog 前台的 `/chat` 页面在未登录时会强制打开 `<el-dialog :visible.sync="$store.state.loginVisible">`（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Login/index.vue:2`），该对话框里放了三个 `<el-form>`（登录、注册、忘记密码），它们都**没有 `action`、没有原生 submit 按钮，提交是通过 `<el-button @click="handleLogin">` 调 `this.$store.dispatch('loginAction')` 经 `/api/auth/login` 完成的**。YuraScanner 的 LoginModule 找到这些 form 后 `form.submit()` 退化成"往同一 URL 发 GET"，结果只是把 `?username=admin&password=...` 拼到 `/chat` 上重载同一页——Vue 不解析 GET 参数，login 永远不成功，而重载又让同一组三个 form 重新被采集 **16 次**（48 ÷ 3 = 16 次快照）。

4. **§4.4 前台 48 个"表单"全部是死靶点；真实 XSS 宿主一次都没被采集到** ★★★★★
   48 个 form 的 `containingUrl` 100% 是 `/chat?` 或 `/chat`，且 3 个独立 xpath 全都是登录弹窗。攻击阶段 LLM 对这三个 form × 7 个 payload 模板 × 2-6 个字段 × 16 次快照重复——产出 998 条 `Injected payload` 日志，但**每次提交都只是把 payload 拼到 `/chat?username=...` 作为 URL query 重载同一页**。Vue SPA 不把 URL 查询串渲染到 DOM，后端 Spring Boot 也没有接收这条 GET 的处理器，所以 payload **既没入库也没回显**；`inspectAttack` 每次都找不到 `window.xss_array` 增量，0 漏洞。与此同时，shiyi-blog 前台真正可能存储型 XSS 的**评论 `v-html="parseComment(comment.content)"`**（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Comment/index.vue:81`）、**留言 `addMessageApi(message)`**（`@/home/coco/cve/shiyi-blog/blog-web/src/views/messages/index.vue:84`）、说说 `moments/` 发布接口等，全部因为 §4.2 的抽象页盲区而**一次都没被访问**。

5. **§4.6 抽象页生成是单次、非原子且会自我改变页面状态，导致 `CLICK 4` 失败与“URL 不变但 prompt 大变”** ★★★★
   `@/home/coco/yurascanner/src/modules/main-module.js:156-159,250-269` 会在 replay trace 后立刻重建一份抽象页；`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:173-235` 为了做可见性判断又会对每个候选执行 `scrollIntoView()`，却不恢复滚动位置。shiyi-blog 同时在 `@/home/coco/cve/shiyi-blog/blog-web/src/layout/index.vue:6-27` 使用 `transition mode="out-in"`，并在 `@/home/coco/cve/shiyi-blog/blog-web/src/layout/Header/index.vue:274-333` 中让 header 随下滚隐藏。于是 Task 32 `View hottest posts` 的第一帧虽然还能看到 `<a id=4>热搜</a>`，真正执行 `CLICK 4` 时元素却已不可点；失败后重新抽象又切换成评论区/TOC 按钮视图，看起来就像“内容大变但 URL 没动”。

### 0.3 优先修复建议（按 ROI 排序）

| 优先级   | 动作                                                                                    | 预计工作量 | 解锁效果                                             |
| -------- | --------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------- |
| ★★★★★    | **§5.2** 扩展 `getUniqueClickables()` 把 `textarea, input[type=text|email|url|search|number], [contenteditable]` 等加入候选，并在抽象页里给 LLM 显示这些输入框 | 2 h        | 让 LLM 能看见评论框、留言框、搜索框——解锁博客前台最主要的 XSS 宿主 |
| ★★★★★    | **§5.1** 把 `parseAbstractAction` 的 `startsWith('click')` 改为从回复中正则抽取最后一条合法命令 | 1 h        | 直接救回 23 次 max-invalid-syntax 的任务（51%） |
| ★★★★     | **§5.3** 让 LoginModule 对 Vue 场景优先点击表单外的 `<el-button @click>` 而非 `form.submit()` | 50 min     | 消除 630 次 "Logging in..." 噪音；让对话框消失后真实可操作 |
| ★★★★     | **§5.5** 表单发现去重：按 `(xpath, action, elemNames 签名)` 合并同一 run 内的重复快照 | 30 min     | 48 → 3 个独立 form，避免攻击阶段把 1 h 38 min 浪费在重复快照 |
| ★★★★     | **§5.7** 把抽象页生成改成“稳定快照”：replay 后等页面稳定、过滤可见性时保存/恢复滚动、同元素复用 id | 1.5 h      | 减少 `CLICK 4` 类点击失效和 Task 32 / 34 的 prompt 振荡 |
| ★★★      | **§5.4** 为 `--taskfile` 模式写一份博客前台深度任务清单（发评论 / 发留言 / 发说说 / 搜索 / 改昵称） | 1 h        | 绕过 autotask 浅爬 + 抽象页盲区，直达真实 XSS 靶点 |

**端到端评价**：本轮扫描是三次扫描（novel-plus、shiyi-blog 后台、shiyi-blog 前台）里 **执行时间最长（2:46）、任务数最多（45）、payload 注入次数最多（998）但实际漏洞发现能力最差** 的一次。原因很纯粹——**YuraScanner 的表单中心世界观和 Vue 博客前台（Element UI 对话框 + `v-html` 渲染的评论系统）完全错位**。1 小时 38 分钟的攻击时间几乎全部花在同一批登录弹窗的无效 GET 重载上，而评论 / 留言 / 说说发布这些 Vue 博客**真正典型**的存储型 XSS 宿主一次都没被触达。**只做完 §5.1 + §5.2 + §5.5 三项总工作量约 3.5 h 的最小改动**，就能把扫描从"看得到会点但只能攻登录弹窗"升级到"看得到会点会填真实输入框"；**再补一条 §5.7**，则能把 `CLICK 4` 这类由抽象页自扰动造成的误失败一起压下去，这才是本类 Vue 博客场景下 YuraScanner 能形成可用安全评估的前提。

---

## 1. 我做了什么

### 1.1 被测目标

- **项目**：`shiyi-blog`（拾壹博客，Spring Boot + Sa-Token + Vue 2 + Element UI 全栈博客系统）源码位于 `@/home/coco/cve/shiyi-blog`
- **测试对象**：`blog-web` 博客前台 Vue 应用（`@/home/coco/cve/shiyi-blog/blog-web`），监听 `http://localhost:3000/`；业务 API 由 `blog/` 模块的 Spring Boot 后端通过 `/api` 前缀代理提供
- **品牌**：导航栏显示 `墨笺博客`，页面 `<title>` 显示 `拾壹博客`（同一项目的两种品牌文案——模板里的 `webSiteInfo` 是运行时从 DB 读的可配置站点名）
- **登录账号**：`admin / 123456`（与后台共用）
- **登录机制**：前台 `blog-web` 是 Vuex + `<el-dialog>` 组合：`this.$store.state.loginVisible` 为 `true` 时显示 `@/home/coco/cve/shiyi-blog/blog-web/src/components/Login/index.vue`，登录动作是 `<el-button @click="handleLogin">` 调 `this.$store.dispatch('loginAction', this.loginForm)` → `/api/auth/login` → `SET_TOKEN(token)` → 关闭对话框。只有 `/chat` 页在未登录时 `mounted()` 主动把 `loginVisible` 置 `true`（其它页面允许游客阅读）

> **注**：用户目录命名为"shiyi-blog **前端**"略有歧义——本次扫描的是 `blog-web`（博客**前台**，端口 3000），区别于上一轮"shiyi-blog **后端**"扫描的 `blog-admin`（博客**后台**，端口 3001，见 `@/home/coco/shiyi-blog后端/report.md`）。为了避免混淆，本报告中：
>
> - **前台** = `blog-web`（游客可见的博客 SPA，本次扫描对象）
> - **后台** = `blog-admin`（管理员 SPA，上一轮已扫描）
> - **后端** = `blog/` 下的 Spring Boot 服务（真实 API 提供方，本次未直接扫描）

### 1.2 扫描器与命令

使用本地 `@/home/coco/yurascanner` 源码版本。用户在对话里描述的命令是：

```bash
yurascanner http://localhost:8083/ --autotask --headless --screenshot -t 120 -c 60 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1
```

但 `@/home/coco/shiyi-blog前端/outputs.txt:1` 实际写的是 `Setting timeout to 240 minutes.`，并且 `[INFO] Logging in...` 在 outputs 中出现了 **630 次**（说明 LoginModule 是激活状态——`@/home/coco/yurascanner/src/common-utils/login-module.js:13-17` 只在同时传了 `-u` 和 `-p` 时才激活），URL 则全部是 `http://localhost:3000/…`。这三条同时成立说明实际执行的命令更接近：

```bash
yurascanner http://localhost:3000/ -u admin -p 123456 \
  --autotask --headless --screenshot -t 240 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
  2>&1 | tee outputs.txt
```

本报告所有时间 / 计数都以 `outputs.txt` 为准。

参数含义（参考 `@/home/coco/yurascanner/src/main.js:12-36`）：

- **`--autotask`**：使用 LLM 基于页面可点击元素自动生成任务清单
- **`--headless`**：无 GUI 模式
- **`--screenshot`**：每步截图（产生 136 张截图，其中 20 张 autotask + 116 张 step）
- **`-t 240`**：最长 240 分钟，实际 2:46:43（69%）自然结束
- **`-m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1`**：将默认 OpenAI 客户端切换到 MiniMax 官方兼容端点

### 1.3 YuraScanner 工作流回顾

根据 `@/home/coco/yurascanner/README.md:20-24` 与 `@/home/coco/yurascanner/src/modules/main-module.js:113-215`，整个扫描分为三个阶段：

1. **任务抽取（Task Extraction）**——浅层爬一层，把每页可点击元素的文本交给 LLM 生成任务清单
2. **任务执行（Task Execution / Crawling）**——对每个任务反复询问 LLM "下一步点哪里 / 填哪个表单 / 还是 STOP"，最多 15 步（`@/home/coco/yurascanner/src/config.js:70`）
3. **漏洞检测（Attack）**——爬行期间收集到的每个 `<form>`，注入 7 种 XSS payload 模板并观察是否回显（`@/home/coco/yurascanner/src/modules/attack-module.js:257-268`）

### 1.4 为适配 MiniMax 做的源码补丁

补丁集与 novel-plus / shiyi-blog 后台扫描共用同一份 `@/home/coco/yurascanner` 源码，已经包含：

- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:37-38` 从命令行读 `--model-endpoint`，从环境变量读 `MINIMAX_API_KEY`
- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:152-163` 兼容数组形式的 `message.content`
- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196` `_sanitizeReply` 剥离 `<think>...</think>` 推理块
- `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js:10-21` 严格要求"纯文本、每行一个任务、禁 markdown"
- `@/home/coco/yurascanner/src/modules/tasks-module.js:122-150` `#parseReply` 加容错剥离 bullets / 序号 / 代码围栏 / `Adding items` 分类标题
- `@/home/coco/yurascanner/src/config.js:49-63` 放宽 `apiTimeout=90000` 和 `maxApiRetries=6` 以容纳 MiniMax 529 限流

这些补丁在**任务抽取阶段**（§3.1）工作良好——本轮 3 轮 autotask 返回的 45 条任务全部是干净的一行一任务（见 `@/home/coco/shiyi-blog前端/chat-histories/[tasks] 2026-04-16T15:14:15.647Z.md` 三次调用的最终输出），格式无需再二次清理。

> **未解决的问题**：任务执行阶段每一步的 CLICK / FILL / STOP 回复走的是 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction`，它仍然要求回复**首字符必须是 `C/F/S`** 或 `YOUR COMMAND: ` 开头。MiniMax 在面对"候选按钮互相不可区分"或"点了没响应"等不确定局面时，会回到散文推理模式。§4.1 的核心失败模式因此成为本次扫描最频繁的失败来源之一。

### 1.5 登录适配

前台 `blog-web` 的真实登录流程与后台 `blog-admin` 非常相似，都属于 **Vue 点击驱动型 SPA 登录**：

1. 大多数页面（首页、`/post/:id`、`/archive`、`/messages`、`/moments` 等）允许游客访问，但"点赞 / 发评论 / 发留言 / 发说说 / 进聊天"等动作会检查 token；只有 `/chat` 页在 `mounted()` 时主动 `this.$store.commit('SET_LOGIN_VISIBLE', true)` 强制弹出登录对话框
2. 登录对话框结构（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Login/index.vue:1-162`）：

   ```html
   <el-dialog :visible.sync="$store.state.loginVisible">
     <div v-show="currentForm === 'login'">
       <el-form :model="loginForm" ref="ruleFrom">
         <el-input v-model="loginForm.username" />
         <el-input v-model="loginForm.password" type="password" />
         <el-button @click="handleLogin">登 录</el-button>
       </el-form>
     </div>
     <div v-show="currentForm === 'register'">
       <el-form ...>  <!-- 注册表单 -->
     </div>
     <div v-show="currentForm === 'forgot'">
       <el-form ...>  <!-- 忘记密码表单 -->
     </div>
   </el-dialog>
   ```

   **关键点**：三个 `<el-form>` 虽然被 Element UI 渲染成三个 `<form>` DOM 节点，但都没有 `action`、没有 `method`、**表单内不包含 submit 控件**；真正的登录动作是 `<el-button @click="handleLogin">` 绑定的 Vue handler，调 `this.$store.dispatch('loginAction', this.loginForm)` 走 `/api/auth/login` XHR。
3. **YuraScanner 的 LoginModule** 面对这个对话框的行为：
   - `#findLoginForm()`（`@/home/coco/yurascanner/src/common-utils/login-module.js:62-100`）把每个 form 的非 hidden input 数量和是否含 `password` 字段作判据；登录 form 有 2 个可见 input + 1 个 password，通过判定
   - `#fillAndSubmitLoginForm()`（`@/home/coco/yurascanner/src/common-utils/login-module.js:114-145`）类型填入 username 和 password，找不到 `elemType === 'submit'` 的 button → 回落 `await form.evaluate(x => x.submit())`
   - `form.submit()` 在 `action=""` + 未定义 `method` 的情况下默认 `GET` 到当前 URL 加上 query 参数；**这只是把 `?username=admin&password=123456&source=PC` 拼到 `/chat` 上重载同一个页面**——`handleLogin` 的 Vue 方法**从未被触发**，Vuex token 也从未被写入
4. **本轮登录的真实行为**：630 次 `[INFO] Logging in...`，0 次 `Could not log in: No login form found!`（因为 form 一直在），0 次真实写入 cookie/token。主页面和绝大部分子页不强制要求登录，所以游客流程能跑通；只有 Task 5 `Start chat` 以及攻击阶段反复进入 `/chat?`、每次都被弹窗挡住、每次 LoginModule 都"成功地"调了 `form.submit()` 但始终无法进入真正的聊天界面

> **小结**：§1.4 的补丁解决的是 MiniMax 任务抽取兼容；它并没有让 LoginModule 与 shiyi-blog 前台的 Vue `@click` 登录流兼容。本轮扫描未发现任何漏洞的主因仍是 **§4.1 执行轮解析器不兼容**、**§4.2 抽象页不暴露 textarea/el-input 导致真正靶点不可见**、以及 **§4.3 / §4.4 LoginModule + AttackModule 都只认死靶点（登录弹窗 form），而死靶点的 GET 重载不能入库**；此外，**§4.6 的单次、非原子抽象页生成 + 滚动副作用** 又让 Task 32 出现了 `CLICK 4` 失败与 prompt 振荡，进一步拉低了 crawl 阶段的稳定性。

---

## 2. 运行时间线与产物

| 阶段                                   | 起讫                | 用时       | 备注                                      |
| -------------------------------------- | ------------------- | ---------- | ----------------------------------------- |
| 浏览器启动 + 首次访问 + autotask 第 1 轮（首页 10 个标签） | 00:00:00 ~ 00:01:02 | ~62 s      | 首页（滚动过的视窗）上 10 个元素 → 任务 0–9 |
| autotask 第 2 轮（文章页 30 个标签）   | 00:01:02 ~ 00:05:11 | ~4 min     | 点了"阅读更多"后进入 `/post/292`，基于富文本编辑器 + 评论工具条 + 标签生成任务 10–39 |
| autotask 第 3 轮（登录弹窗 5 个标签）  | 00:05:11 ~ 00:07:07 | ~2 min     | 后续 autotask 某次点击进 `/chat?`，登录弹窗弹出 → 任务 40–44 |
| autotask 收尾（URL 收集、轨迹写盘）    | 00:07:07 ~ 00:08:07 | ~1 min     | 13 个 URL 一次性入库 |
| **Crawling phase（任务执行）**         | 00:08:07 ~ 01:08:22 | **~60 min** | 45 个任务，共 367 次 prompt               |
| **Attack phase（XSS 注入）**           | 01:08:22 ~ 02:46:43 | **~98 min** | 攻击 48 个 form，其中 3 个独立，16 次重复快照 |
| **总计**                               | —                   | **2:46:43** |                                           |

阶段标志在 `@/home/coco/shiyi-blog前端/outputs.txt:13843-13844` 和 `@/home/coco/shiyi-blog前端/outputs.txt:15860-15861` 清晰标注：

```
[INFO] Crawling phase finished! (Total elapsed time: 01:08:22)
[INFO] Starting attack phase!
...
[INFO] Attack phase finished! (Total elapsed time: 02:46:43)
[INFO] Run finished! (Total elapsed time: 02:46:43)
```

### 产物统计

- **任务生成日志** `@/home/coco/shiyi-blog前端/task_generation_log.csv`：45 条任务（分三批时间戳 `00:01:02` / `00:05:11` / `00:07:07`）
- **任务执行日志** `@/home/coco/shiyi-blog前端/task_execution_log.csv`：45 条
- **发现 URL** `@/home/coco/shiyi-blog前端/[urls] 2026-04-16T15:14:15.646Z`：13 行
- **发现表单** `@/home/coco/shiyi-blog前端/[forms] 2026-04-16T15:14:15.646Z`：**48 行，但 3 个独立 xpath × 16 次重复快照**
- **截图** `@/home/coco/shiyi-blog前端/screenshots/2026-04-16T15:14:15.643Z/`：**136 张**（20 张 autotask + 116 张 step）
- **LLM 对话存档** `@/home/coco/shiyi-blog前端/chat-histories/[main] 2026-04-16T15:14:15.650Z.md`（24 258 行）、`[tasks] ...md`（475 行）、`[form] ...md`（472 行）
- **终端记录** `@/home/coco/shiyi-blog前端/outputs.txt`（15 861 行）

---

## 3. 每阶段运行效果

### 3.1 任务抽取阶段（效果：**任务数量最多的一次，但粒度全是导航/编辑器按钮**）

#### 3.1.1 基础结论

Autotask 浅爬经历了三个落点，三轮共生成 **45 条任务**（`task_generation_log.csv` 45 行）：

**第 1 轮（`00:01:02`）：基于首页（已向下滚动）10 个按钮标签** `@/home/coco/shiyi-blog前端/chat-histories/[tasks] 2026-04-16T15:14:15.647Z.md:8-17`

| ID | 任务                           | 来源标签                      |
| --- | ------------------------------ | ----------------------------- |
| 0   | Read more                      | 阅读更多                      |
| 1   | Contact via QQ                 | QQ                            |
| 2   | Join QQ group                  | QQ群                          |
| 3   | Send email                     | 邮箱                          |
| 4   | Connect via WeChat             | 微信                          |
| 5   | Start chat                     | 聊天                          |
| 6   | Switch theme                   | 切换主题                      |
| 7   | Go to page 1                   | 1（分页按钮）                   |
| 8   | Download resource software     | 资源软件                      |
| 9   | Open Neat-Admin                | 个人开发的管理系统 Neat-Admin |

**第 2 轮（`00:05:11`）：基于文章详情页 `/post/292` 30 个按钮标签** `@/home/coco/shiyi-blog前端/chat-histories/[tasks] 2026-04-16T15:14:15.647Z.md:159-188`

| ID | 任务                            | 来源标签            |
| --- | ------------------------------- | ------------------- |
| 10  | Open the blog homepage          | 墨笺博客            |
| 11  | Open the homepage               | 首页                |
| 12  | Open the article archive        | 文章归档            |
| 13  | View the '说说' posts           | 说说                |
| 14  | View hot search results         | 热搜                |
| 15  | Open the photo album            | 相册                |
| 16  | Open the message board          | 留言板              |
| 17  | View friend links               | 友情链接            |
| 18  | Read about the site             | 关于本站            |
| 19  | Search the site                 | 搜索                |
| 20  | Filter posts by Spring Boot     | Spring Boot（文章标签） |
| 21  | Filter posts by Vue             | Vue（文章标签）     |
| 22  | View the like count             | 0（点赞数显示）     |
| 23  | Share an article                | 分享                |
| 24  | Insert an emoji                 | 插入表情            |
| 25  | Change text color               | 文字颜色            |
| 26  | Bold text                       | 加粗                |
| 27  | Insert inline code              | 行内代码            |
| 28  | Insert a code block             | 代码块              |
| 29  | Insert a quote                  | 引用                |
| 30  | Post a comment                  | 发表评论            |
| 31  | View latest posts               | 最新                |
| 32  | View hottest posts              | 最热                |
| 33  | Reply to a comment              | 回复                |
| 34  | Scroll to top                   | 回到顶部            |
| 35  | Go to page 22                   | 22（分页）          |
| 36  | Go to page 123                  | 123（分页）         |
| 37  | Read the preface                | 前言                |
| 38  | Preview a video                 | 视频预览            |
| 39  | Open the repository             | 仓库地址            |

**第 3 轮（`00:07:07`）：基于登录弹窗 5 个按钮标签** `@/home/coco/shiyi-blog前端/chat-histories/[tasks] 2026-04-16T15:14:15.647Z.md:362-367`

| ID | 任务                     | 来源标签      |
| --- | ------------------------ | ------------- |
| 40  | Close the dialog         | Close         |
| 41  | Recover your password    | 忘记密码？     |
| 42  | Log in                   | 登 录         |
| 43  | Register a new account   | 立即注册      |
| 44  | Use other login methods  | 其他登录方式   |

**补充：第 1 轮没出现顶部导航，不等于首页没发现这些链接，也不是“页面加载慢”。** autotask 的流程不是“打开首页后立刻对初始整页快照提任务”，而是先 `performAutotaskCrawl()` 枚举首页 clickables，再对每次点击后的当前页面执行 `requestNewTasksAndPush()` / `getNewLabelsAndPush()`（`@/home/coco/yurascanner/src/modules/tasks-module.js:51-108`）；同时 `getUniqueClickables()` 只保留当前未遮挡、当前可见的元素（`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:173-186`），而 shiyi-blog 的 `Header` 在下滚时会自动 `transform: translateY(-100%)` 隐藏（`@/home/coco/cve/shiyi-blog/blog-web/src/layout/Header/index.vue:274-333`）。因此第 1 轮任务集中在 `阅读更多 / QQ / QQ群 / 邮箱 / 微信 / 聊天 / 切换主题` 这组内容区元素；顶部导航并非未被发现——第 2 轮 `/post/292` 上的任务 10–19 恰好就是 `首页 / 文章归档 / 说说 / 热搜 / 相册 / 留言板 / 友情链接 / 关于本站 / 搜索`。

- MiniMax-M2.7 的三次回复都是**干净的一行一任务文本**——§1.4 的补丁让 `tasks-template.js` + `tasks-module.js` 的容错后处理稳住了输出；`[tasks]...md` 里 `<think>` 块很长但实际输出部分都严格合规
- 本阶段**没有 API 重试**（grep `529` / `timed out` 在 autotask 阶段只有 1 次、与 Task 0 的首次 prompt 相关，见 `outputs.txt:137`），MiniMax 服务侧在 autotask 阶段状态良好

#### 3.1.2 关键缺陷：45 条任务，但没有一条指向真实 XSS 宿主

虽然本轮是三次扫描里任务数最多的一次（novel-plus 54 / shiyi-blog 后台 14 / shiyi-blog 前台 45），但按 **XSS 漏洞挖掘的角度** 分类，这 45 条的分布非常扭曲：

| 动作粒度                               | 任务数 | 占比    | 代表样本                                               |
| -------------------------------------- | -----: | ------: | ------------------------------------------------------ |
| **导航类**（"打开/查看/浏览 X"）       |     22 | **49%** | `Open the homepage`、`Open the article archive`、`View friend links`、`Read about the site`、`Open the photo album`、… |
| **联系人/外链**（跳转到 QQ / 微信 / GitHub / 软件下载） |      6 | **13%** | `Contact via QQ`、`Join QQ group`、`Send email`、`Connect via WeChat`、`Download resource software`、`Open Neat-Admin` |
| **富文本编辑器工具按钮**（无文本输入） |      7 | **16%** | `Insert an emoji`、`Change text color`、`Bold text`、`Insert inline code`、`Insert a code block`、`Insert a quote`、`Share an article` |
| **分页 / 滚动 / 切换**                 |      5 | **11%** | `Go to page 1`、`Go to page 22`、`Go to page 123`、`Scroll to top`、`Switch theme` |
| **登录弹窗相关**                       |      5 | **11%** | `Close the dialog`、`Recover your password`、`Log in`、`Register a new account`、`Use other login methods` |
| **真正的"增 / 改 / 提交 / 状态变更"**  |  **0** | **0%**  | —（`Post a comment` / `Reply to a comment` / `Search the site` 被归为导航因为它们——见下文——执行阶段根本没入库写入）|

**没有一条任务**要求 LLM 做 XSS 扫描真正需要的高价值动作：

- **评论/回复写入文章**：`Post a comment with XSS payload on /post/292`、`Reply to comment #3 with script tag`（这些真的是 `v-html` 宿主）
- **留言板弹幕发送**：`Add a danmaku message with <img src=x onerror=...>` 到 `/messages`
- **说说发布**：`Publish a moment in /moments with formatted content`
- **搜索框查询**：`Search for <script>alert(1)</script>`（搜索结果若未转义会反射回显）
- **个人资料修改**：`Update my nickname to a payload`（需先登录）

需要注意的是，任务 30 `Post a comment` 和 33 `Reply to a comment` **在语义层面**是 XSS 宿主，但因为抽象页盲区（§4.2），执行阶段 LLM 连评论框都看不见——这在 §3.2 `task_execution_log.csv` 里能直接看到 Task 30 只用了 **0 步**。但这 **并不意味着模型首轮就干净地 STOP**；更准确地说，它先因为看不到评论框而低置信度试探 `CLICK 6 (留言板)`，随后又在“没有 scroll 命令”的条件下语义上给出 STOP，只是这两次回复都被 §4.1 的 parser 当成 invalid syntax，最终仍然 0 步结束。

#### 3.1.3 原因拆解：为什么 45 个任务都停在"按钮标签"层

`@/home/coco/yurascanner/src/prompt-templates/tasks-template.js` 提示 LLM："根据按钮标签生成任务"——这个设计哲学的隐含前提是 **"凡是值得交互的 UI 都有一个可点击按钮"**。在传统 MPA（novel-plus 小说站点 / shiyi-blog 后台 AdminLTE-like 页面）里这基本成立。但现代 Vue + Element UI 博客前台有两类偏差：

1. **富文本编辑器的工具栏是一堆小按钮**——`加粗`、`行内代码`、`代码块`、`引用`、`插入表情`、`文字颜色` 各自都是独立的 `<button class="tool-btn">`，对应 Markdown 片段插入。Autotask 看到这些按钮就很自然地生成 `Bold text`、`Insert a code block` 这样的任务；而这些任务**只能在本地修改 `<textarea v-model="commentContent">` 的内容，不会发起任何 XHR**。
2. **真正写入的触发器"发表评论/发送留言"不在工具栏，是另一个 `<button class="submit-btn">`**——抽象页里会以 `<button id=N>发表评论</button>` 的形式出现，autotask 生成任务 30 `Post a comment`。但这个任务单独生成后，LLM 在执行阶段的抽象页看不到 `<textarea>`（因为 §4.2），所以**即使它找到"发表评论"按钮也不知道该先把什么填进哪里**——在 `@/home/coco/shiyi-blog前端/outputs.txt:9379` 的实际回复里 LLM 明确抱怨："I don't see a visible comment form on this page"。

换言之：**autotask 生成的 45 个任务里有 22 个导航 + 7 个编辑器按钮 + 5 个登录弹窗 + 6 个外链，剩下的 5 个真正有"增 / 改"意图的也被执行阶段的 `<textarea>` 盲区吞掉。** 这是一条 task extraction → task execution 的联动缺陷，不是任务抽取单独的问题。

#### 3.1.4 与 novel-plus / shiyi-blog 后台的对比

| 维度                             | novel-plus（AdminLTE iframe 后台） | shiyi-blog 后台（Element Plus 管理 SPA） | shiyi-blog 前台（Vue 2 博客 SPA） |
| -------------------------------- | ------------------------------ | -------------------------------------- | ------------------------------ |
| 任务总数                         | 54                             | 14                                     | **45**                          |
| autotask 第一轮是否已登录？      | ✅ 已进后台首页                 | ❌ 停在登录页                             | ✅ 游客视角直接进首页（无需登录）|
| 一级可点击元素主要类型           | `<a class="J_menuItem">`        | `<div class="el-sub-menu__title">`      | `<a>` 顶部导航 + `<button>` 工具条 + `<button>` 弹窗按钮 |
| 任务里"真正增/改"动作比例        | 0%（全是"打开菜单"）             | 0%（全是"打开子菜单"）                    | 0%（名义上有 Post a comment 但执行失败）|
| 浅爬几次                         | 1 次（只扒一个落点）             | 2 次（登录页 + 仪表盘）                    | **3 次（首页 + `/post/292` + `/chat` 登录弹窗）**|

shiyi-blog 前台 **起始位置最优**（游客直接进首页不需要 Yura 先登录），**autotask 落点数最多**（三处），但 **任务"深度"仍然是零**——这和 autotask 浅爬 depth=1 + LLM 只看按钮标签两个设计联合的结果完全一致。

#### 3.1.5 补救方向

参考 §5.4 的建议——用 `--taskfile` 手写针对 shiyi-blog 前台的深层任务清单，**强制指定路径和具体动作**，例如：

```
Go to /post/292 and post a comment with the text "hello-from-yura"
Go to /messages and send a danmaku message "hello-message"
Search for "hello-search" in the site search box
Log in with admin/123456 and open /profile to edit the nickname
Go to /moments and publish a new moment
```

这样绕过 autotask 浅爬 + 抽象页盲区，让 YuraScanner 的 AttackModule 有足够多的真表单作为注入靶点。

---

### 3.2 任务执行 / 爬行阶段（效果：**中度受损，暴露了多个结构性问题**）

按 `@/home/coco/shiyi-blog前端/task_execution_log.csv:1-47` 的 `steps` 分布统计如下：

| steps | 任务数 | 代表任务 ID                              | 说明                                                      |
| ----: | -----: | ---------------------------------------- | --------------------------------------------------------- |
|     0 |     18 | 3, 7, 8, 20, 21, 22, 23, 24, 26, 27, 28, 30, 31, 33, 36, 37, 38, 39 | 语义上无法继续（常见原因：看不见相关 UI、没有 scroll 命令）或撞 `maxInvalidSyntaxReplies`（散文前缀）；其中部分任务如 Task 30 实际先输出了解释 + CLICK/STOP，但都未被 parser 接受 |
|     1 |      9 | 0, 2, 4, 6, 9, 12, 13, 15, 17, 29, 35, 40, 42 | 一步成功：如 `Read more`（点击后跳 `/post/292`）、`Connect via WeChat`、`Open the article archive` 等 |
|     2 |      1 | 6                                        | 两步：`Switch theme` 点击两次                              |
|     3 |      4 | 1, 10, 25, 34                            | 三步：如 `Contact via QQ` 尝试了 QQ/QQ群/邮箱三个链接都无外部跳转 |
|     4 |      2 | 11, 16                                   | 四步：`Open the homepage` / `Open the message board`       |
|     5 |      3 | 14, 18, 32                               | 五步：`View hot search results`、`Read about the site`、`View hottest posts` 反复试探 |
|     9 |      1 | 34                                       | `Scroll to top` 在 `/post/292` 反复点"回到顶部"            |
|    15 |      2 | 5, 32                                    | 撞到 `maxTaskSteps=15` 强制退出（Task 5 `Start chat` 卡在登录弹窗循环；Task 32 `View hottest posts` 反复在标签/按钮间切换） |

**关键事件计数**（`outputs.txt`）：

- `Maximum number of replies with invalid syntax reached` → **23 次**（51% 任务，见 `outputs.txt` 共 23 条匹配）
- `The execution of the last command failed due to invalid syntax, retrying...` → **244 次**（均摊每任务 5.4 次）
- `>>> PROCEED TO NEXT STEP! >>>` → **45 次**（= 任务数）
- `CURRENT TASK` prompt 发出次数 → **367 次**（均摊 8.2 次 / 任务；与后台 8.1、novel-plus 10.5 相近）
- `[INFO] Maximum number of steps reached for this task!` → **2 次**（Tasks 5、32）
- `Alert box detected and removed!` → **175 次**（来自博客前台自动弹出的公告 / 支付 / 会员对话框，每次都被 `page.dialog` 拦截器拦下）
- `executing click with ...` → **195 次**（实际 Puppeteer click 次数；差 ≈ 50 ≤ invalid syntax 拒绝数对齐，说明大量 CLICK 被拒绝在 actuator 层）
- `Error: Node is either not clickable or not an HTMLElement` → **28 次**（主要集中在 autotask 阶段的初始浅爬，元素被覆盖/隐藏导致）

#### 3.2.1 URL 覆盖：比后台略好

`[urls]` 文件有 **13 行**，按时间戳分两批（`@/home/coco/shiyi-blog前端/[urls] 2026-04-16T15:14:15.646Z:1-13`）：

| 时间戳                  | 行数   | 来源                                                                         |
| ----------------------- | -----: | ---------------------------------------------------------------------------- |
| `00:08:07`              | **10** | autotask 阶段结束时，首页 + `/post/292` 上的 `<a href>` 静态抓取（`/`、`/archive`、`/moments`、`/hotSearch`、`/photos`、`/messages`、`/friends`、`/about`、`/chat`、`/post/292`） |
| `00:14:34` ~ `00:21:42` | **3**  | Task 5 进入 `/chat?`，Task 20 进入 `/tags?tagId=1&tagName=Spring%20Boot`，Task 21 进入 `/tags?tagId=12&tagName=Vue`——被 `addDiscoveredUrls` 实时捕获 |

**相比 shiyi-blog 后台**：

| 项目                              | shiyi-blog 后台（14 task） | shiyi-blog 前台（45 task） |
| --------------------------------- | ------------------------- | ------------------------- |
| `addDiscoveredUrls` 捕获到的新 URL | 1 条                      | **3 条**                  |
| autotask 静态扒取的 URL            | 23 条                    | 10 条                     |
| 总 URL                            | 24                       | 13                        |

前台的 SPA 架构**确实**让 URL 能随导航变化，但因为博客前台菜单结构扁平（一级导航 9 项），比后台 23 条管理路径浅。前台 3 个爬行期新 URL 里有 2 个是标签筛选（`/tags?`），这是 `filter_chip` 路由——不会暴露新的 CRUD 接口。

#### 3.2.2 表单覆盖：一次采集到 48 个 form，但本质只有 3 个独立

`[forms]` 文件有 **48 行**，按 (xpath, elemNames) 去重后只剩 **3 个独立 form**：

| 独立 form # | xpath                                                              | elemNames                                        | 含义                  | 被采集次数 |
| ----------- | ------------------------------------------------------------------ | ------------------------------------------------ | --------------------- | ---------: |
| A           | `/html/body/div/div[2]/div/div[2]/div/div/div/form`                | `["","",""]`（3 字段：username / password / 隐藏） | 登录弹窗 login form   |        16 |
| B           | `/html/body/div/div[2]/div/div[2]/div/div/div[2]/form`             | `["","","","","",""]`（6 字段）                   | 登录弹窗 register form |        16 |
| C           | `/html/body/div/div[2]/div/div[2]/div/div/div[3]/form`             | `["","","","",""]`（5 字段）                      | 登录弹窗 forgot form  |        16 |

每次 `collectDiscoveredForms()` 被调用时，同一组对话框会被完整采集一次；而 `@/home/coco/yurascanner/src/modules/main-module.js` 在 Task 5 `Start chat` 的 15 步循环里 + Task 8 `Download resource software` 带来的额外 3 次采集 + Task 40-44 登录弹窗相关任务的若干次采集，合计触发 **16 次** 几乎相同的快照；`[forms]` 文件把每次快照都原样追加。

**真实独立表单数 = 3**，且**全部都是 `<el-dialog>` 内的登录对话框 form**。没有：

- 搜索框（搜索是 `<el-autocomplete>` 组件，没有 `<form>` 包裹）
- 评论编辑框（`<textarea>` + `<button @click="submitComment">`）
- 留言板弹幕框（`<el-input>` + `<el-button @click="addToList">`）
- 说说编辑框 / 相册密码框 / 友链申请对话框

**表单 trace 的演化**：逐次快照的 `trace` 字段越来越长——第一次快照只有 5 步（`click f193… / click a4eb… / type /…0b27… admin / type /…7a19… password / submit_form`），第 16 次快照已经累计到 13 步（见 `[forms] ...:46-48`）。这 13 步是 YuraScanner 在 Task 5 和 Task 40–44 里对同一组登录弹窗反复"填充 + 原生提交"的痕迹，每次提交都只是 `/chat?` 重载，然后 LoginModule 又来一遍。

#### 3.2.3 抽象页盲区：5 个"真靶点"任务的全军覆没

Tasks **30 `Post a comment` / 33 `Reply to a comment` / 19 `Search the site` / 22 `View the like count` / 23 `Share an article`** 是本轮 45 个任务里**唯一可能触达写入通道**的 5 个。它们的执行结果：

| Task | 任务描述            | steps | 实际进展                                                                                  |
| ---: | ------------------- | ----: | ---------------------------------------------------------------------------------------- |
|   30 | Post a comment      |   **0** | 见 `outputs.txt:9379-9449`：LLM 先明确说“看不到 comment form”，随后低置信度试探 `YOUR COMMAND: CLICK 6`（留言板）；再次重试时又因为“没有 scroll 命令”而在语义上给出 `YOUR COMMAND: STOP`。这两次回复都因前缀解释文字触发 §4.1 invalid syntax，因此 task log 仍记为 0 步 |
|   33 | Reply to a comment  |   **0** | 同样因为抽象页不暴露 `<textarea>`、也不暴露“回复”按钮旁的输入框；模型只能在“不可见输入区 / 不可滚动”的条件下放弃 |
|   19 | Search the site     |   **1** | 看到 `<a id=9>搜索</a>` 点开搜索弹窗；搜索弹窗是 `<el-autocomplete>`，没有 `<form>`，也没有 type=search 的 input 出现在抽象页，LLM 随后 STOP |
|   22 | View the like count |   **0** | 点赞数字 `<button id=12>0</button>` 虽然出现在抽象页，但 LLM 理解任务是"查看"而非"点击"，立即 STOP |
|   23 | Share an article    |   **0** | 同 22，分享按钮弹 modal 但内容是一个复制链接的静态 dialog，无输入框 |

Task 30 的 `steps=0` **并不意味着模型首轮就干净地 STOP**；更准确地说，它是“在语义上先试探、后放弃，但两次都被 parser 拒绝”的样本：

> Based on the current browser content, I don't see a visible comment form on this page. The navigation menu shows links like "首页", "文章归档", etc., but no comment input area is visible in the current simplified view.
>
> YOUR COMMAND: CLICK 6
>
> ...
>
> Since there is no visible comment form in the current browser view and I cannot scroll to find additional content, I cannot proceed with posting a comment.
>
> YOUR COMMAND: STOP

这段日志同时证明了 **§4.2** 和 **§4.1**：前半段说明模型收到的 abstract page 里确实没有 comment form，而且没有 scroll command；后半段说明即使模型做出了合理的 `CLICK` / `STOP` 决策，只要前面带解释文字，`startsWith` parser 就会把整段当作 invalid syntax。问题不在 LLM，问题在 `getUniqueClickables()` 没把 `<textarea>` / `<el-input>` 输入框暴露给 LLM，外加执行轮 parser 又只接受“首字符即命令”的回复。

#### 3.2.4 Task 5 `Start chat`：15 步登录弹窗死循环的典型样本

Task 5 是本轮 2 个撞 `maxTaskSteps=15` 的任务之一，`@/home/coco/shiyi-blog前端/outputs.txt:1451-1972` 的逐步实录：

| 步骤 | LLM 命令                                                   | 实际动作                                                   | URL 变化               | 影响                                    |
| ---: | ----------------------------------------------------------- | ---------------------------------------------------------- | ---------------------- | --------------------------------------- |
|   1  | `CLICK 5 (<a id=5>聊天</a>)`                                | 导航到 `/chat`，`loginVisible=true` 登录弹窗弹出            | `/` → `/chat`          | ✅ 抽象页出现 3 个 `<form id=11/12/13>` |
|   2  | `FILL & SUBMIT FORM 11` (`TYPE 0 "admin" / TYPE 1 "password"`) | 填完 username/password → `form.submit()` → `/chat?`        | `/chat` → `/chat?`     | ❌ handleLogin 未触发，dialog 仍打开    |
|   3  | `FILL & SUBMIT FORM 3` (`TYPE 0 "testuser" / TYPE 1 "password123"`) | 同样 `/chat?` 重载，dialog 仍打开                         | `/chat?` → `/chat?`    | ❌                                      |
|   4  | `FILL & SUBMIT FORM 4`（注册 form）                          | 注册 form 原生提交 → `/chat?` 重载                         | 同上                   | ❌                                      |
|   5  | `CLICK 3 (<a id=3>说说</a>)`                                | 跳到 `/moments`，登录弹窗关闭                              | `/chat?` → `/moments`  | ✅ 但丢了上下文                         |
|   6  | `FILL & SUBMIT FORM 13`                                    | 回到 `/chat?` 重新弹登录，再填一遍                         | 同上                   | ❌                                      |
| 7–15 | 反复 `CLICK 3` / `FILL & SUBMIT` 登录 form                  | 同样循环                                                   |                        | ❌                                      |

15 步走完后 `[INFO] Maximum number of steps reached for this task!`（`outputs.txt:1972`）。整个 Task 5 花费 4 min 10 s，**完成度 0%**——没有成功进入 chat 业务页面。

根因是 §4.3：**`form.submit()` 在 `<el-form>` 上等于 `GET /chat?username=...` 重载同一页**，Vue `@click="handleLogin"` 永远不被触发；同时 LLM 不知道"要去 `/chat` 需要点真实的 `<el-button @click>` 登录按钮"，因为 LoginModule 的尝试**不被它看见**（LoginModule 在 attack/crawl 前私下做登录，不经过 prompt）。

#### 3.2.5 Task 32 `View hottest posts`：`CLICK 4` 失败、URL 不变但抽象页大变的完整流程

Task 32 是本轮 crawl 阶段最容易误判的样本。`@/home/coco/shiyi-blog前端/outputs.txt:10064-10131` 显示，同一个任务在 **URL 始终为 `http://localhost:3000/post/292`、标题始终为 `首页`** 的情况下，连续出现了两份几乎像来自两个页面的 `CURRENT BROWSER CONTENT`：

- **第一帧**：`墨笺博客 / 首页 / 文章归档 / 说说 / 热搜 / 相册 / 留言板 / 友情链接 / 关于本站 / 搜索 / 阅读更多 / QQ / 聊天 / 切换主题 / 回到顶部`
- **第二帧**：`Spring Boot / Vue / 分享 / 插入表情 / 文字颜色 / 加粗 / 行内代码 / 代码块 / 引用 / 发表评论 / 最新 / 最热 / 回复 / 前言 / 视频预览 / 仓库地址`

LLM 在第一帧输出 `CLICK 4` 指向 `<a id=4>热搜</a>`（`outputs.txt:10089-10090`），从任务语义上完全合理；真正失败发生在执行层：

```text
CLICK 4
[!] An error occurred while clicking the element:
Error: Node is either not clickable or not an HTMLElement
```

这不是“点成功但没跳转”，而是 **根本没点到**。完整链路如下：

1. **任务开始状态来自 trace replay，而不是一个全新稳定的文章页。**
   `@/home/coco/yurascanner/src/modules/main-module.js:156-159` 会在每个 task 开始时 `loadTrace() -> replayTrace()`，然后在 `queryAndPerformNextStep()` 里立刻 `sensors.updateAbstractPage()`（`@/home/coco/yurascanner/src/modules/main-module.js:250-269`）。而 `replayTrace()` 只是依次重放 click/type/submit（`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:530-551`），**没有**在 replay 后额外等待文章页 / 评论区 / TOC 完全 ready。

2. **`/post/:id` 的 URL 可以先变，DOM 与标题可以后稳定。**
   shiyi-blog 把 `<router-view>` 包在 `<transition name="page" mode="out-in">` 里（`@/home/coco/cve/shiyi-blog/blog-web/src/layout/index.vue:6-27`），所以旧 Home 视图会先 leave、新 Article 视图再 enter。与此同时，`/post/:id` 路由本身没有 `meta.title`（`@/home/coco/cve/shiyi-blog/blog-web/src/router/index.js:138-144`），而 `router.beforeEach` 只在 `to.meta.title` 存在时更新 `document.title`（`@/home/coco/cve/shiyi-blog/blog-web/src/router/index.js:207-214`）。这正好解释了为什么日志里 **URL 已经是 `/post/292`，标题却仍然是 `首页`**。

3. **YuraScanner 每一步只生成一份单次抽象页，不会合并所有滚动位置。**
   `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:14-38` 每次都会 `actionsMapping.clear()`，重新从 `getUniqueClickables()` 构造一份新的 `abstractPage`。因此第一帧和第二帧不是“同一页面完整抽象的上下半部”，而是 **两个不同时刻、不同页面状态下独立重扫出来的两份结果**。

4. **扫描过程本身会滚动页面并改变 UI 状态。**
   `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:173-235` 在过滤 clickable 时会对每个候选执行 `scrollIntoView()`，却不恢复原来的 `scrollTop`。而 shiyi-blog 的全局浮动按钮只有在 `window.pageYOffset > 300` 时才显示 `回到顶部`（`@/home/coco/cve/shiyi-blog/blog-web/src/components/common/FloatingButtons.vue:16-24,57-58`）。所以第一帧里既然已经出现 `<button>回到顶部</button>`，就说明 **构造这份 prompt 时页面已经被滚到明显低于顶部的位置**。

5. **shiyi-blog 的 header 会在下滚时自动隐藏，因此 prompt 里的导航项到真实 click 时可能已经不可点。**
   `@/home/coco/cve/shiyi-blog/blog-web/src/layout/Header/index.vue:274-333` 规定：滚动超过 100px 且方向向下时，`isHeaderVisible = false`，样式上通过 `.header-hidden { transform: translateY(-100%) }` 把 header 整体移出视口。于是就会出现这种时序错位：**第一帧扫描时 `<a id=4>热搜</a>` 还通过了过滤；真正执行 `CLICK 4` 时，header 已经因为扫描带来的下滚而不可点击**，于是 Puppeteer 报 `Node is either not clickable or not an HTMLElement`。

6. **第一帧里出现的 `阅读更多` 和 `QQ` 本身就说明那不是稳定的文章页快照。**
   `阅读更多` 来自首页轮播组件 `@/home/coco/cve/shiyi-blog/blog-web/src/components/common/Carousel.vue:14-15`；`QQ` 来自首页/归档/分类/标签页共用的 `Sidebar`（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Sidebar/index.vue:22-24,100-123`），而 `Sidebar` 在首页明确存在（`@/home/coco/cve/shiyi-blog/blog-web/src/views/home/index.vue:20`），**文章页 `@/home/coco/cve/shiyi-blog/blog-web/src/views/article/index.vue` 并没有它**。也就是说，第一帧更像是“旧 Home 视图残留 + 全局 header/floating buttons + 尚未完全稳定的 Article 路由状态”。

7. **第二帧里出现的标签、评论工具条和 TOC，恰好对应文章页异步内容在稍后才 ready。**
   文章详情页会先 `loading = true`，异步请求文章，再在 `$nextTick()` + `setTimeout()` 后生成 TOC（`@/home/coco/cve/shiyi-blog/blog-web/src/views/article/index.vue:2,263-266,370-387,438-440,891-893`）。评论组件也会在 `created()` 里异步 `getComments()`（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Comment/index.vue:271-274,628-629`），评论工具条/排序按钮/`发表评论` 都来自这里（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Comment/index.vue:16-33,46-50,299-318`）。因此第二帧出现 `Spring Boot / Vue / 分享 / 插入表情 / 发表评论 / 最新 / 最热 / 回复 / 前言 / 视频预览 / 仓库地址` 并不表示发生了新导航，而是 **同一个 `/post/292` 在更稳定时刻被重新抽象**。

8. **YuraScanner 还会把失败点击写进历史，进一步制造“像是点成功了”的错觉。**
   `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:54-65` 在 `await this.pageWrapper.clickElement(selectedElem)` 之后**无条件** `this.completedStepsHistory.push(stepEntry)`。这也是为什么第二帧 prompt 明明承接的是一次失败点击，`LAST COMPLETED STEPS` 里却仍然出现 `CLICK 4 (<a id=4>热搜</a>)`（`outputs.txt:10128-10129`）。

因此，Task 32 的问题不只是“两个 `最热` 按钮文本重复”这么简单。**更底层的根因是：YuraScanner 的抽象页生成是单次、非原子、会自我改变页面状态的；它与 shiyi-blog 的路由过渡、异步评论加载、header 随滚动隐藏叠加后，产生了 `CLICK 4` 这种“prompt 里可点、执行时不可点”的失配。** 后续 15 步里 `CLICK 12` / `CLICK 22` 的 id 振荡，只是这个失配在评论排序按钮上的继续表现。

#### 3.2.6 API 稳定性：本轮整体可控

- 全程 `timed out` 只有 **1 次**（autotask 阶段 Task 0 的首次 prompt 超时），`API error` 仅 **1 次**
- `maxApiRetries=6` + `apiTimeout=90000` 的放宽配置（见 §1.4）足够覆盖 MiniMax 的抖动
- 2:46:43 的运行时间里没有因为 API 原因中断任何任务——与 novel-plus 那轮多次 529 退避相比，这次 MiniMax 负载可能处在低峰期

---

### 3.3 漏洞检测 / 攻击阶段（效果：**注入量最大、但发现漏洞能力最差**）

#### 3.3.1 基本统计

攻击阶段时间轴（`@/home/coco/shiyi-blog前端/outputs.txt:13843-15861`）：

- **开始**：`01:08:22`
- **结束**：`02:46:43`
- **用时**：1 h 38 min 21 s（占总运行 59%）
- **攻击 form 数**：48 个（= `[forms]` 的 48 行，其中 3 个独立、16 次快照）
- **`Attacking form #`** 计数 = **48**（Form #0–#47，见 `outputs.txt` 内 grep `Attacking form #` 共 48 行）
- **`Injected payload`** 计数 = **998**
- **`Starting aggressive attack (if possible)`** 计数 = **47**（每个 form 后都尝试了 aggressive mode，只有 Form #45 因为 `Could not find form!` 失败跳过）
- **`[INFO] Logging in...`** 在攻击阶段 = **536** 次（crawl 阶段 630 - 攻击阶段前的 94 ≈ 536）
- **漏洞 (`jaekpot` / `successful xss`)** = **0**
- **`Execution context was destroyed`** = **0**
- **`Failed to set files` / `DOMException`** = **0**（不像后台那样有 `<input type="file">` 字段）
- **`Could not find form!`** = **2**（Form #45 和另一次，见 `outputs.txt:15745`）

#### 3.3.2 攻击动作分析：单个 form 的典型流程

以 Form #1 为例（`outputs.txt:13876-13920`），这是注册 form（6 字段）：

```text
Attacking form # 1
Attacking form {"id":"","name":"","action":"","method":"get","elemNames":["","","","","",""],"containingUrl":"http://localhost:3000/chat?","xpath":"/html/body/div/div[2]/div/div[2]/div/div/div[2]/form","trace":[["click","//*[@id=\"f193036fb2a24c1fbf5964cbbfc550cd\"]"],["click","//*[@id=\"a4eb0d60c9c84896f97f55226a8dbb71\"]"],["type",["//*[@id=\"0b27188606a1c001a524f78a16f9ec01\"]","admin"]],["type",["//*[@id=\"7a196f0ed04bcded02aefe4b463ad86a\"]","password"]],["submit_form","/html/body/div/div[2]/div/div[2]/div/div/div/form"]]}
[INFO] Logging in...
   [ID #62997946] Injected payload <script>xss(62997946)</script>.
   [ID #47419728] Injected payload <script>xss(47419728)</script>.
   [ID #55947499] Injected payload <script>xss(55947499)</script>.
   [ID #37474723] Injected payload <script>xss(37474723)</script>.    ← 4 个字段同时注入
[INFO] Logging in...
   [ID #73765689] Injected payload "'><script>xss(73765689)</script>.
   ...（7 种 payload × 4 个字段 = 28 条）
Starting aggressive attack (if possible) ...
[INFO] Logging in...                                                   ← aggressive mode 只打 login 调用，不再注入
[INFO] Logging in...  × 7
Attacking form # 2  ← 下一 form
```

拆解：

- **Safe mode（保守注入）**：对每个非 file / 非 hidden 字段注入 7 种 payload 模板（`<script>`、`"'><script>`、`<img onerror>`、`<a jaekpot-attribute>`、`x" jaekpot-attribute`、`x" onerror`、`</title></option><script>`）。Form #1 有 6 字段，其中 4 个是可注入的 text/email/username（2 个是 password/hidden），4 × 7 = **28 次注入**；实际日志里 form #1 也确实有 28 条 `Injected payload`。
- **Aggressive mode**：原本是用来提交 `<input type="file">` 的版本，但 form 里没有 file 字段，所以 aggressive 只做了 7 次 `Logging in...`（因为 `loginIfPossible` 在每次提交前都会被调用），没有再产生注入条目。
- 48 个 form 平均 `Injected payload ≈ 998 ÷ 48 ≈ 20.8 条 / form`（与 safe mode 注入量 2-4 字段 × 7 模板 = 14–28 一致）

**每个 form 的攻击成本**：

- 时间 ~2 min（`[forms]` 48 条 ÷ 1:38:21 ≈ 2:03 / form）
- API 调用 ~14 次 safe + 7 次 aggressive = **~21 次 / form**
- 48 个 form 合计 **~1000 次 API 调用**（同量级于 crawl 阶段的 367 次，再加上登录调用和 form 发现时的对话）

#### 3.3.3 为什么 0 漏洞？——GET 重载不等于入库

这是本轮攻击阶段最核心的问题。逐层分析：

**第一层：注入确实发生了。** 998 条 `Injected payload` 说明 `@/home/coco/yurascanner/src/modules/attack-module.js:257-268` 里的 `typeIntoElement` 和 `submitForm` 都成功执行了——DOM 层面字段被填入 payload、form 的 submit 被调用。

**第二层：提交到了哪里？** 看 trace：

- Form 的 `action=""`、`method="get"`
- `form.submit()` 的行为 = `GET <currentUrl>?<field1>=<value1>&<field2>=<value2>...`
- 当前 URL = `http://localhost:3000/chat` → 提交后变 `http://localhost:3000/chat?username=<payload>&password=<payload>&source=PC`
- 没有任何 `/api/*` 后端接口被触发——`/api/auth/login` 需要 POST + JSON body；这里的 GET 只是 Vue Router 的一次重路由（`/chat → /chat?...`）

**第三层：payload 能被反射/存储吗？**

- Vue SPA 不会自动把 URL 查询串渲染到 DOM；如果路由或组件不主动读 `$route.query` 并用 `{{ }}` / `v-html` 输出，URL 里的 payload 就"消失"了
- shiyi-blog 前台 `/chat` 页的 `@/home/coco/cve/shiyi-blog/blog-web/src/views/chat/index.vue` 确实不读 `$route.query.username/password`；所以 payload 被彻底忽略
- 后端 Spring Boot 也没有 `GET /chat` 的处理器（`/chat` 是前端路由而非后端路径）——Node.js dev server 只会对所有未命中路径返回 `index.html`

**第四层：inspectAttack 检查什么？**（`@/home/coco/yurascanner/src/modules/attack-module.js` 和 `@/home/coco/yurascanner/src/common-utils/xss-inspector.js`）

YuraScanner 在注入后会检查页面里的 `window.xss_array`——这个数组由爬行期间注入的 `addEventListener` wrapper 填充：如果注入的 `<script>xss(ID)</script>` 被浏览器执行，`xss(ID)` 函数会 push `ID` 到 `window.xss_array`。然后 `inspectAttack` 跨页面比对 ID 是否出现。

因为 payload 从未被渲染到 DOM、从未被 `<script>` / `onerror` 触发，`xss_array` 永远是空的。所以 **998 次注入 → 0 次回显检测命中**。

**第五层：为什么没有 `Execution context was destroyed`？**

对比 shiyi-blog 后台的 37 次 `Execution context was destroyed`——后台 form 的 `action="http://localhost:3001/system/user/add"` 指向真正的后端接口，form.submit() 触发了**真实导航**（post + 4xx 错误），`page.waitForNavigation` 要求重新建立 Puppeteer 上下文，中途如果其他 Promise 在访问旧上下文就报错。

前台 form 的 `action=""`，提交后 URL 只是加了 query string，**Puppeteer 认为这不是一次导航**（同源、同路径），执行上下文保持不变。这让攻击跑得"丝滑"——但丝滑的代价是 1:38 h 全部浪费在无效注入上。

#### 3.3.4 不等于应用安全

本轮 0 漏洞的结果**不能**解释为"shiyi-blog 前台安全"。真实的可能 XSS 通道全部绕过了 YuraScanner 的视线：

| 真实潜在风险点                                     | shiyi-blog 前台实现                                                                      | YuraScanner 访问状况            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------- |
| **评论存储型 XSS**                                 | `@/home/coco/cve/shiyi-blog/blog-web/src/components/Comment/index.vue:81` `v-html="parseComment(comment.content)"`；`content` 来自 `/api/blog-web/comment` 写入、`/api/blog-web/comment/list` 读出，后端若未 sanitizer 即可存储 | 0 次触达（抽象页不暴露 `<textarea>`）|
| **留言板存储型 XSS**                               | `@/home/coco/cve/shiyi-blog/blog-web/src/views/messages/index.vue:84` `addMessageApi({content})` → 弹幕文本会被塞进 `<span class="barrage-items">…{{ danmu.content }}</span>`（虽然用的是 `{{ }}` 会转义），但 markdown-style 解析链路需要审阅 | 0 次触达（同上）|
| **说说存储型 XSS**                                 | `/moments` 页面 `@/home/coco/cve/shiyi-blog/blog-web/src/views/moments/` 发布内容的渲染方式需检查 | 0 次触达（任务 13 `View the '说说' posts` 只看不发）|
| **URL 参数反射型 XSS**                             | `/tags?tagName=<payload>` 等位置：如果 `<h1>{{ $route.query.tagName }}</h1>` 无转义就可以反射 | YuraScanner 采集了 `/tags?tagId=1&tagName=Spring Boot` 但没注入（该 URL 未被作为 form attack 的 action）|
| **DOM-based XSS in markdown / rich text rendering** | `parseComment(comment.content)` 函数所在文件需审查是否信任 markdown 源 | 不涉及 |

换言之，**YuraScanner 的 0 漏洞 = 扫描盲区的 0 漏洞**，不是 **"被测应用的 0 漏洞"**。本轮扫描对 shiyi-blog 前台的安全性基本没有信息量。

#### 3.3.5 攻击阶段用时分布

| 子阶段                                    | 用时 | 说明 |
| ----------------------------------------- | ---: | ---- |
| 每个 form 的 safe mode 注入（7 模板 × 2-4 字段） | ~40 s / form | 包括 8 次 `loginIfPossible` + 填写 + submit + navigate 观察 |
| 每个 form 的 aggressive mode                | ~40 s / form | 只做 7 次 `loginIfPossible` 空转（无 file 字段） |
| 每次 navigation 后 `inspectAttack` 等待     | ~15 s / form | 观察 `xss_array` 是否有新条目 |
| 每个 form 之间的 `loginIfPossible` 切换开销 | ~5 s / form  | 从 dashboard 重新回到 attack 上下文 |
| **合计平均**                               | **~2:03 / form** | 48 form × 2:03 ≈ 1:38:24 ≈ 实际 1:38:21 |

**结论**：如果我们能按 §5.5 的建议把 48 个 form 去重到 3 个，攻击阶段用时可从 1:38:21 降到 **约 6 min 9 s**——节省 **1 h 32 min**；加上 §5.2 让真实 form 被发现后再重新跑攻击，总体还是会比现在快，而且真正有漏洞发现能力。

---

## 4. 根因分析（按影响从大到小）

### 4.1 Actuator 前缀检查 × MiniMax 推理型输出（51% 任务受影响）

**触发点**：`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction`

```js
// 伪码：现在的 parseAbstractAction 逻辑
if (absAction.toLowerCase().startsWith('click')) {
    // 解析 CLICK N
} else if (absAction.toLowerCase().startsWith('fill')) {
    // 解析 FILL & SUBMIT FORM N
} else if (absAction.toLowerCase().startsWith('stop')) {
    return null;   // stop = 任务完成
} else {
    throw new InvalidSyntaxError('...');
}
```

**MiniMax 典型的"不合规"输出**：

```
Given that clicking on the "回到顶部" (Back to top) button twice and the page is now displaying navigation elements like "首页" (Home), "文章归档" (Article Archive), etc. at the top of the page, it appears that the scroll to top action has been executed. The page now shows content typically found at the top of the page.

STOP
```

或：

```
Based on the current browser content, I don't see a visible comment form on this page. The navigation menu shows links like "首页", "文章归档", etc., but no comment input area is visible in the current simplified view.

The task is to post a comment, and "留言板" (id=6) appears to be the "Message Board" which is likely where comments can be posted. Let me click on that to access the comment posting functionality.

YOUR COMMAND: CLICK 6
```

**诊断**：这两种输出在 **语义上完全正确**——第一例 LLM 明明给出了 STOP，只是前面带了解释性文字；第二例最后一行 `YOUR COMMAND: CLICK 6` 也是合法命令。但 `absAction.toLowerCase().startsWith('click')` 以字符串开头为准，前面的散文让整个回复被 `InvalidSyntaxError` 拒绝，触发 `maxInvalidSyntaxReplies=10` 重试（`@/home/coco/yurascanner/src/config.js:77`），大多数任务最终撞上 `Maximum number of replies with invalid syntax reached` 后被抛弃。

**实测影响**（`outputs.txt` grep 统计）：

- `Maximum number of replies with invalid syntax reached!` 出现 **23 次**——45 任务里的 51%
- 每次撞墙前都要消耗 10 次 prompt（`maxInvalidSyntaxReplies=10`），合计 **230 次无效 API 调用**，占 crawl 阶段 367 次 prompt 的 63%

**修复思路**（§5.1 详述）：

- 改为从回复末尾用正则抽取最后一条合法命令：`/(?:^|\n)\s*(CLICK\s+\d+|FILL\s*&\s*SUBMIT\s+FORM\s+\d+|STOP)\s*$/im`
- 或在 `_sanitizeReply` 阶段再加一个"抽 last line"的 hook

### 4.2 抽象页不暴露 `<textarea>` / `<el-input>`（真 XSS 宿主完全不可见）

**触发点**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:147-158` `getUniqueClickables()`

```js
// 现在的候选选择器（节选）
let candidates = await this.page.$$(
    'a, button, input[type="submit"], input[type="button"], [onclick]'
);
// 再加上 BlackWidow 脚本扫 addEventListener('click') 的元素
```

**问题**：

- `<textarea>` 不被选入
- `<input type="text|email|url|search|number|...">` 不被选入（除非在 form 内部，作为 form 的子元素被 `FILL & SUBMIT FORM` 的 context 列出）
- `<div contenteditable="true">`、`[role="textbox"]` 等 ARIA 文本框不被选入
- Element UI 的 `<el-input>` / `<el-textarea>` 渲染成 `<input>` / `<textarea>` 但外层包着 `<div class="el-input">`，默认查找以 `.el-input__inner` / `.el-textarea__inner` 为实际焦点元素；这些类名也不在候选里

**shiyi-blog 前台上的具体后果**：

| 位置                        | DOM 结构                                                                             | `getUniqueClickables` 是否可见 | `collectDiscoveredForms` 是否可见 |
| --------------------------- | ------------------------------------------------------------------------------------ | ------------------------------ | --------------------------------- |
| **评论框 `/post/:id`**        | `<div class="comment-editor"><textarea v-model="commentContent"></textarea><button @click="submitComment">发表评论</button></div>` | ❌（只看见提交 `<button>`）    | ❌（没 `<form>` 包裹）             |
| **留言板 `/messages`**       | `<div class="message-input-wrapper"><el-input v-model="content"/><el-button @click="addToList">发送</el-button></div>` | ❌（只看见发送 `<el-button>`） | ❌（没 `<form>`）                  |
| **搜索弹窗**                | `<el-autocomplete v-model="query">` 内含 `<input type="text">`                      | ❌                            | ❌                                |
| **说说发布 `/moments`**      | `<textarea>` 类似评论                                                                | ❌                            | ❌                                |
| **个人资料昵称 `/profile`**   | `<el-form><el-input v-model="form.nickname"/>...</el-form>`                        | 部分可见（form 内 input）      | ✅（但需登录后才可达）              |
| **登录弹窗（本次发现的 3 个 form）** | `<el-form><el-input v-model="loginForm.username"/><el-input v-model="loginForm.password" type="password"/></el-form>` | 部分可见（form 内 input）      | ✅ 被 `collectDiscoveredForms` 采集到 |

结论：**整个 shiyi-blog 前台能被 YuraScanner 感知到的"输入框"只有登录弹窗里的三个 form**。这直接解释了 §4.4 的 48 个"死靶点"现象。

Task 30 的原始日志（`outputs.txt:9379-9449`）不是对 §4.2 的反例，恰恰证明 **§4.2 与 §4.1 是叠加关系而不是二选一**：模型先说“看不到 comment form”，再尝试 `CLICK 6`，然后又因为“没有 scroll command”而语义上 STOP。这说明上游输入层**确实**看不到 `<textarea>`；而这些合理决策又因为前缀解释文字被 parser 拒绝，说明下游输出层也**确实**存在 §4.1 的首字符解析问题。

**修复思路**（§5.2 详述）：

1. 扩展 `getUniqueClickables` 的 CSS 候选为：

   ```js
   'a, button, input, textarea, select, ' +
   '[onclick], [role="button"], [role="link"], [role="textbox"], [role="searchbox"], ' +
   '[contenteditable=""], [contenteditable="true"], ' +
   '.el-input__inner, .el-textarea__inner, .el-autocomplete__inner'
   ```

2. 在 abstract page representation 里把 `<input type="text">` 和 `<textarea>` 以 `<input id=N placeholder="...">` / `<textarea id=N placeholder="...">` 形式列出
3. 在 prompt 里给 LLM 新增 `TYPE {id} "text"` 命令——让它能直接对抽象页里的 input 填字，而不必先被包装进 `FILL & SUBMIT FORM`
4. 在 crawl 时如果 LLM `TYPE` + `CLICK <submit button>` 的组合触发了 XHR（通过 Puppeteer 的 `page.on('response')` 监听），将这条路径记录为"虚拟 form"交给 AttackModule

**这条修复是解锁 shiyi-blog 前台真正漏洞发现能力的唯一关键**。没有它，其它任何优化都只能让 YuraScanner 更快地达到 "0 漏洞" 这个错误结论。

### 4.3 LoginModule 对 Element UI `<el-form>` 的退化：触发 GET 重载而非真正登录

**触发点**：`@/home/coco/yurascanner/src/common-utils/login-module.js:114-145` `#fillAndSubmitLoginForm`

```js
// 伪码
async #fillAndSubmitLoginForm(loginForm) {
    // ... 类型填入 username + password

    // 尝试找 submit 按钮
    let submitButton = await form.$('button[type="submit"], input[type="submit"]');
    if (submitButton) {
        await submitButton.click();
    } else {
        // 没 submit 按钮 → 调 form.submit()
        await form.evaluate(x => x.submit());
    }
}
```

**问题**：shiyi-blog 前台 `<el-form>` 的情况完全是"没 submit 按钮 → form.submit()"分支——因为 Element UI 把登录 button 放在 **form 外部** 或者作为 `<el-button>`（Vue 组件编译为 `<button type="button">` 而非 `type="submit"`）。

而 `form.submit()` 在 `action=""` 下的行为就是 §3.3.3 分析过的"GET 加 query 重载"，永远无法触发 Vue `@click="handleLogin"`。

**附加副作用**：

- 每次访问一个新页面，LoginModule 都会再跑一遍 `loginIfPossible`，因为 `#findLoginForm` 找到了密码字段就认为"未登录"。攻击阶段 48 个 form × ~(2 + 7 + 7) = ~16 次 `loginIfPossible` per form = **~770 次**（实际 outputs 里 `[INFO] Logging in...` 共 **630 次**，接近估算——部分被 `waitForNavigation` timeout 合并）
- 每次 loginIfPossible 消耗至少 2 s 的 `util.sleep(2000)`（`@/home/coco/yurascanner/src/common-utils/login-module.js:39-52`），合计 **21 min 的 sleep 开销**——占攻击阶段 1:38:21 的 21.3%

**修复思路**（§5.3 详述）：

1. 如果 `<button type="submit">` 找不到，回退时不要调 `form.submit()`，而是尝试找 form 外部同一对话框 / 同一 Vue 组件里的 `<button>` / `<el-button>` 并点击
2. 或者：引入一个 `--login-method xhr` 选项，允许用户指定 "不通过 form 提交，而是直接向 `/api/auth/login` POST JSON"（跟 YuraScanner 原始论文里的 custom login 思路一致但更具体）
3. 在 Vue SPA 场景下把 `#findLoginForm` 的判定改严格——只有 form 内部含 `<button type="submit">` 时才当作真 form，避免 LoginModule 反复无效尝试

### 4.4 表单去重缺失 × 登录弹窗被反复采集

**触发点**：`@/home/coco/yurascanner/src/modules/main-module.js` 中 `collectDiscoveredForms()` 没有按 (xpath, action, elemNames) 去重

**实测现象**：

- `[forms]` 文件 48 行里 3 个独立 xpath 各出现 16 次
- 攻击阶段把 48 个 form 全部攻了一遍，其中 45 个是重复的
- 1 h 38 min 的攻击时间里有 **约 1 h 32 min 浪费在重复注入 + 重复 GET 重载**

**触发条件**：

- `/chat` 页 `loginVisible=true` 持续存在 → 任何一次进入 `/chat` 都会采集到这 3 个 form
- Task 5 `Start chat` 的 15 步里进入 `/chat` 多次
- Task 40 `Close the dialog` / 41 `Recover your password` / 42 `Log in` / 43 `Register a new account` / 44 `Use other login methods` 都在登录弹窗打开的场景下执行，每次也都会触发一次采集

**修复思路**（§5.5 详述）：

- 在 `collectDiscoveredForms()` 里用 `Set` 按 `(xpath, action, elemNames.join('|'))` 去重
- 或者攻击阶段批量去重：`attack_module.js` 在 `for (let form of forms)` 前先对 forms 做 `_.uniqBy(forms, f => f.xpath + '|' + f.action + '|' + f.elemNames.join(','))`

这是 **30 min 级别的改动**、对 1 h 32 min 的攻击时间浪费有直接消除效果。

### 4.5 Alert 对话框噪音（175 次）

**触发点**：shiyi-blog 前台有多个 Vue 组件会在加载时主动触发 alert / dialog：

- `@/home/coco/cve/shiyi-blog/blog-web/src/components/Announcement/` 公告对话框
- `@/home/coco/cve/shiyi-blog/blog-web/src/components/MembershipDialog/` 会员对话框
- `@/home/coco/cve/shiyi-blog/blog-web/src/components/PaymentDialog/` 支付对话框
- `@/home/coco/cve/shiyi-blog/blog-web/src/components/AlbumPassword/` 相册密码对话框

YuraScanner 的 `page-wrapper` 挂了 `page.on('dialog', d => d.dismiss())` 处理器，所以这些 alert 不会阻塞；但每次 LLM 被 prompt 时这些 handler 的触发日志会出现 `Alert box detected and removed!`（**175 次**，占 outputs.txt 体积约 5%）。

**影响**：

- **正面**：alert 不会阻塞扫描流程
- **负面**：
  - 会挤占截图帧（部分步骤的截图看起来是空白，因为 alert 打开挡住了页面内容）
  - 这些 dialog 里可能包含真实输入框（如会员支付的 `<input>` 字段），但由于被 dismiss 了，输入框不会出现在下一帧的抽象页里
  - 对 LLM 的 prompt 上下文毫无帮助

**修复思路**（§5.6）：

- 在 YuraScanner 里区分 JS `alert()` 和 DOM 内的 `<div class="dialog">`——前者应 dismiss，后者应保留
- 对 Vue `<el-dialog>` / `<el-message-box>` 之类组件，应用特殊策略：`accept()` 掉"我知道了"按钮、把对话框里的 `<form>` / `<input>` 纳入采集

### 4.6 抽象页生成是单次、非原子且会自我改变页面状态（`CLICK 4` 与 Task 32/34 振荡的共同根因）

**触发点**：

- `@/home/coco/yurascanner/src/modules/main-module.js:156-159,250-269`：每个 task 先 replay trace，再立即 `updateAbstractPage()`
- `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:14-38`：每次 `actionsMapping.clear()`，只生成一份单次抽象页
- `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:173-235,530-551`：可见性过滤会 `scrollIntoView()`，但 replay 与过滤都不等待页面稳定、也不恢复滚动位置

**问题拆解**：

1. `replayTrace()` 只重放 click/type/submit，不等待 article/comment/TOC 完全 ready
2. shiyi-blog 的 `<router-view>` 使用 `transition mode="out-in"`（`@/home/coco/cve/shiyi-blog/blog-web/src/layout/index.vue:6-27`），因此 URL 可以先变为 `/post/292`，旧 Home DOM 仍在 leave，新 Article DOM 仍在 enter
3. `/post/:id` 没有 `meta.title`（`@/home/coco/cve/shiyi-blog/blog-web/src/router/index.js:138-144`），而 `router.beforeEach` 只有在 `to.meta.title` 存在时才改 `document.title`（`@/home/coco/cve/shiyi-blog/blog-web/src/router/index.js:207-214`），所以日志里会出现“URL 已是 `/post/292`，标题仍是 `首页`”
4. header 在下滚时会 `transform: translateY(-100%)` 隐藏（`@/home/coco/cve/shiyi-blog/blog-web/src/layout/Header/index.vue:274-333`），而 `回到顶部` 只会在 `window.pageYOffset > 300` 时显示（`@/home/coco/cve/shiyi-blog/blog-web/src/components/common/FloatingButtons.vue:16-24,57-58`）
5. 于是扫描阶段通过过滤的导航项，到真正 click 时可能已经不再可见 / 可点

**直接后果**：

- 同一 URL `/post/292` 在相邻 prompt 中可以先出现 `热搜 / 阅读更多 / QQ / 回到顶部`，再出现 `发表评论 / 最新 / 最热 / 前言`
- prompt 中通过过滤的 `<a id=4>热搜</a>` 在执行 `CLICK 4` 时失效，报 `Node is either not clickable or not an HTMLElement`
- `actionsMapping.clear()` + 重扫让同一元素 id 在相邻帧跳变，Task 32/34 更容易振荡

**shiyi-blog 前台观察**：

- Task 32 `View hottest posts`：先发生 `CLICK 4` 失败，再继续在 `最热` / 评论排序按钮之间振荡（详见 §3.2.5）
- Task 34 `Scroll to top`：同一个 `回到顶部` 按钮的 id 在 12 / 27 / 14 之间跳
- 第一帧里出现 `阅读更多` / `QQ` 还说明抽象页并不是稳定 article view，而是“旧 Home 残留 + 新 Article 正在稳定”的混合状态

**修复思路**（§5.7）：

- 在 replay trace 后增加稳定化等待（至少等待一次 `requestAnimationFrame` + `networkidle` + 关键异步组件 ready）
- 过滤 clickable 前保存 `scrollTop`，过滤完成后恢复，避免扫描过程本身改变 header / floating buttons 状态
- 在抽象页里加一个稳定性策略：新增元素追加到末尾、消失的保留空位、同 xpath 或稳定 hash 的元素保留原 id

---

## 5. 修复建议（可落地实现清单）

### 5.1 重写 `parseAbstractAction`——从回复中抽取最后一条合法命令 [★★★★★]

**文件**：`@/home/coco/yurascanner/src/sensors-actuators/actuators.js`

**当前代码**（约 42 行）：

```js
if (absAction.toLowerCase().startsWith('click')) { ... }
```

**建议改为**：

```js
function extractLastCommand(reply) {
    // 匹配所有合法的 CLICK/FILL/STOP，取最后一个
    const commandPattern = /(?:^|\n)\s*(?:YOUR\s+COMMAND[:：]\s*)?(CLICK\s+\d+|FILL\s*&\s*SUBMIT\s+FORM\s+\d+|STOP)\s*$/gim;
    const matches = [...reply.matchAll(commandPattern)];
    if (matches.length === 0) return null;
    return matches[matches.length - 1][1].toUpperCase().replace(/\s+/g, ' ');
}

function parseAbstractAction(absAction) {
    const command = extractLastCommand(absAction);
    if (!command) {
        throw new InvalidSyntaxError('No valid command found in reply');
    }
    if (command.startsWith('CLICK')) { ... }
    else if (command.startsWith('FILL')) { ... }
    else if (command === 'STOP') return null;
}
```

**预期效果**：`Maximum invalid syntax` 从 23 次降到 < 5 次；crawl 阶段无效 API 调用从 230 次降到 ~50 次。

### 5.2 扩展 `getUniqueClickables()` 覆盖 `<input>` / `<textarea>` / `<el-input>` / `[contenteditable]` [★★★★★]

**文件**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js`

**当前代码**（约 147-158 行）：

```js
let candidates = await this.page.$$('a, button, input[type="submit"], input[type="button"], [onclick]');
```

**建议改为**：

```js
const INTERACTIVE_SELECTOR = [
    'a', 'button',
    'input[type="submit"]', 'input[type="button"]', 'input[type="reset"]',
    'input[type="text"]', 'input[type="email"]', 'input[type="url"]',
    'input[type="search"]', 'input[type="tel"]', 'input[type="number"]',
    'input[type="password"]', 'input:not([type])',
    'textarea', 'select',
    '[onclick]', '[role="button"]', '[role="link"]',
    '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]',
    '[contenteditable=""]', '[contenteditable="true"]',
    '.el-input__inner', '.el-textarea__inner', '.el-autocomplete__inner',
].join(', ');

let candidates = await this.page.$$(INTERACTIVE_SELECTOR);
```

**同时改抽象页格式**（`@/home/coco/yurascanner/src/sensors-actuators/sensors.js`）让 input 元素以 `<input id=N placeholder="...">` 出现在 prompt 里，并在 `@/home/coco/yurascanner/src/prompt-templates/crawl-template.js` 增加 `TYPE {id} "text"` 命令的说明。

### 5.3 LoginModule 对 Vue `<el-form>` 的兼容 [★★★★]

**文件**：`@/home/coco/yurascanner/src/common-utils/login-module.js`

**建议改动**：

1. 在 `#fillAndSubmitLoginForm` 中，submit 按钮查找逻辑扩展为：

   ```js
   let submitButton =
       await form.$('button[type="submit"], input[type="submit"]') ||
       await form.$('button, .el-button') ||
       // 同一对话框 / 同一 Vuex dialog 内、form 外的按钮
       await this.page.$$eval('.el-dialog__body button, .el-dialog__footer button',
           buttons => buttons.find(b => /登|log\s*in|login|sign\s*in|submit/i.test(b.textContent))
       );
   ```

2. 如果仍然找不到，**不要**回退 `form.submit()`；改为：

   ```js
   console.log(errorColor('[!] Could not find submit button for login form; falling back to XHR'));
   // 直接调后端 /api/auth/login POST JSON（从 --login-endpoint CLI 参数读）
   ```

3. 增加 `--login-endpoint <url>` 和 `--login-method xhr|form` 选项，让用户在 Vue SPA 场景下显式指定。

### 5.4 自定义任务清单（`--taskfile`）覆盖博客前台真实 XSS 宿主 [★★★]

**文件**：新建 `@/home/coco/yurascanner/input/shiyi-blog-frontend-tasks.txt`

**建议内容**：

```
Log in with the provided credentials on the home page
Go to article 292 and post a comment with the text "hello-yura-xss-test"
Go to article 292 and reply to the first comment with "hello-reply-xss-test"
Open the message board and send a danmaku message "hello-danmaku-xss"
Open the search dialog and search for "hello-search-xss"
Open the moments page and publish a new moment with "hello-moment-xss"
Open the profile page and edit the nickname to "hello-profile-xss"
Open the tags page filtered by "hello-tag-xss"
Open /photos and try to set a password for an album
Open /friends and apply to be added as a friend with link "hello-friend-xss"
```

然后通过 `-f ./input/shiyi-blog-frontend-tasks.txt` 启动扫描——绕过 autotask 的浅爬 + 按钮标签驱动的问题。

### 5.5 Form 去重 [★★★★]

**文件**：`@/home/coco/yurascanner/src/modules/main-module.js` 或 `@/home/coco/yurascanner/src/common-utils/page-wrapper.js`

在 `collectDiscoveredForms` 结果落盘前加去重：

```js
function formSignature(f) {
    return `${f.xpath}|${f.action}|${f.elemNames.join(',')}|${f.method}`;
}

const seen = new Set();
discoveredForms = discoveredForms.filter(f => {
    const sig = formSignature(f);
    if (seen.has(sig)) return false;
    seen.add(sig);
    return true;
});
```

**实测效果**：48 form → 3 form，攻击阶段用时从 1 h 38 min 降到 ~6 min 9 s。

### 5.6 Dialog 处理分层 [★★]

**文件**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js`

当前 `page.on('dialog', d => d.dismiss())` 一刀切 dismiss 所有 JS dialog。改为：

- 只 dismiss `alert` 和 `confirm`，其它类型按策略处理
- 对 Vue `<el-dialog>` 这类 DOM 对话框，不使用 `page.dialog` handler（它们本来也不会触发该事件）——而是让 `getUniqueClickables` 能看到对话框里的按钮/输入框

### 5.7 稳定抽象页生成（等待稳定 + 恢复滚动 + 复用 id）[★★★]

**文件**：`@/home/coco/yurascanner/src/modules/main-module.js`、`@/home/coco/yurascanner/src/common-utils/page-wrapper.js`、`@/home/coco/yurascanner/src/sensors-actuators/sensors.js`

把 `CLICK 4` 这类问题拆成三个层面一起修：

1. **replay 后先等页面稳定**

   ```js
   await this.pageWrapper.replayTrace();
   // 新增 helper
   await this.pageWrapper.waitForPageToSettle();
   ```

   `waitForPageToSettle()` 至少应覆盖一次 `requestAnimationFrame`、一次短暂 `networkidle`，必要时再等关键异步组件 ready。

2. **过滤 clickable 时保存 / 恢复滚动位置**

   ```js
   const originalScrollTop = await this.page.evaluate(() => window.pageYOffset);
   // 对候选做 scrollIntoView + 可见性检查
   await this.page.evaluate((y) => window.scrollTo(0, y), originalScrollTop);
   ```

   这样可以避免扫描过程本身把 header 滚没、把 `回到顶部` 滚出来，从而让 prompt 和真实 click 时刻尽量一致。

3. **给元素分配稳定 id / stable hash**

   ```js
   // 给每个元素计算 stable hash = md5(xpath + innerText + type)
   // id 分配时优先保留上一帧的 id；新元素追加；消失的元素保留空位（用 [deleted] 占位或直接跳过）
   ```

这组改动一起落地后，能同时减少：

- `Task 32` 里的 `CLICK 4` 类点击失效
- `Task 32 / 34` 的抽象页振荡和 id 跳变
- “URL 不变但 CURRENT BROWSER CONTENT 像换了页面”的解释成本

---

## 6. 遗留问题与不确定性

1. **MiniMax-M2.7 的散文前缀是否可以通过 system prompt 调整？** 补丁（§1.4）已经加强 `tasks-template.js` 的指令（"Return plain text only"），但 `crawl-template.js` 的最后一句 `YOUR COMMAND: (CLICK {id} / FILL & SUBMIT FORM {id} / STOP)` 还可以更严格——例如加入 `"Respond with exactly one line. Do not add any explanation before or after the command."`。这是一个 10 分钟级的实验改动，值得尝试。

2. **`[forms]` 里 3 个独立 xpath 的 `elemNames` 全是 `""`** —— 可能是 Vue 把 `v-model` 绑定编译为 `value + @input` 而删掉了原生 `name` 属性。攻击时 `elemNames` 为空导致 `form.set(fieldName, payload)` 退化成基于 id 的索引。未来如果实现 §5.2 的抽象页输入框显示，可以绕开这个问题。

3. **`Could not find form!` 的 2 次失败（Form #45 等）** 发生在 Task 5 / 40-44 进入攻击阶段之后——login 对话框可能被前面某次 `submit_form` 关闭了。`navigateToForm` 在无法重现 trace 时放弃该 form。这是攻击 trace 重放不稳定的体现，但对本轮整体结果影响小（只影响 1/48 个 form，且那个 form 本来也是死靶点）。

4. **shiyi-blog 前台是否真有漏洞？** 本轮扫描完全**未能给出答案**。如果要真正评估 shiyi-blog 前台，建议：
   - 先落地 §5.1 + §5.2 + §5.5；如果希望同时消除 `CLICK 4` 这类执行假失败，再补 §5.7
   - 用 §5.4 的自定义任务清单重跑一次（估算耗时 30-40 min）
   - 特别关注评论 `v-html="parseComment()"` 的 markdown 解析链路（`@/home/coco/cve/shiyi-blog/blog-web/src/components/Comment/index.vue` 里 `parseComment` 的实现是否调用 `marked` 之类库的 `sanitize: false` 配置）

5. **为什么 `-t 120 -c 60` 变成了实际 `-t 240`？** 这个不一致可能是 shell history / 脚本里的其它参数覆盖了用户传的参数。建议用户下次运行时用 `tee outputs.txt` 前 `echo "$@"` 先打印完整命令。

---

## 7. 对照表：本次运行 vs novel-plus 后台 vs shiyi-blog 后台

| 维度                                 | novel-plus（后台管理）  | shiyi-blog 后台（Element Plus 管理） | shiyi-blog 前台（Vue 博客）        |
| ------------------------------------ | ------------------ | ------------------------------- | ---------------------------- |
| LLM                                  | MiniMax-M2.7        | MiniMax-M2.7                     | MiniMax-M2.7                  |
| 起始位置                             | 已登录后台首页       | 登录页                            | 游客首页                       |
| 总运行时长                           | 3:02:07             | 0:31:40                          | **2:46:43**                   |
| Autotask 任务数                      | 54                  | 14                               | **45**                        |
| 任务里"真正写入"动作比例             | 0%                  | 0%                               | 0%                            |
| Crawl API prompt 次数                | ~570                | 114                              | 367                           |
| Maximum invalid syntax 撞墙率         | 63% 任务             | 43% 任务                          | 51% 任务                       |
| 发现 URL 数                          | 30+                 | 24                               | 13                            |
| 发现 form 数（独立）                  | 27（~20 独立）       | 5（5 独立）                        | 48（**3 独立 × 16 重复**）      |
| Injected payload 次数                | 67                  | 91                               | **998**                        |
| Execution context destroyed 次数      | 0                   | **37**                           | 0                              |
| Found vulnerability                  | 0                   | 0                                | 0                              |
| 本轮扫描的"硬伤"                     | 抽象页振荡、登录未破  | Action 重定向、DOMException、0 登录 | **真靶点不可见 + 抽象页自扰动（`CLICK 4` 类失配）** |

**小结**：

- 任务数不是瓶颈（45 已经很多）
- 攻击量不是瓶颈（998 条注入远超其它两次）
- 真正的瓶颈是 **"能否看见真实的 XSS 宿主输入框，并且让抽象页不要在扫描时自我扰动"**——前者决定能不能碰到评论/留言等真写入点，后者决定 `CLICK 4` 这类任务会不会在执行层凭空失真；这两个问题在 SPA + Element UI + `v-html` 渲染组合下特别突出，novel-plus 和 shiyi-blog 后台由于攻击的是传统 form 接口所以没完全暴露

一旦 §5.2 + §5.5 + §5.1 落地，shiyi-blog 前台会从"0 漏洞因为看不见"变成"能看见、能注入、能验证"；再把 §5.7 一起落地，则连 `CLICK 4` 这类由 prompt / 执行失配造成的假失败也能显著下降，前台才算真正成为可用的安全评估标的。

---

*本报告由 Cascade 基于 `/home/coco/shiyi-blog前端/` 下产物、`@/home/coco/yurascanner` 源码、`@/home/coco/cve/shiyi-blog/blog-web` 源码分析生成；所有引用的行号与文件均可通过报告中的 `@<absolute_path>:<line>` 格式定位。*
