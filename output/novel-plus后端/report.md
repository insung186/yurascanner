# YuraScanner × novel-plus 后端 扫描运行分析报告

> 目标：评估 YuraScanner（NDSS 2025）在 **novel-plus 管理后台** 上使用 **MiniMax-M2.7** 作为 LLM 后端时的端到端扫描效果。
> 运行时间：`2026-04-16 09:51:23 UTC` 起，总耗时 **02:13:01**。

---

## 0. 执行摘要（TL;DR）

### 0.1 关键数字

| 指标                                         | 实际结果                  | 评价                           |
| -------------------------------------------- | ------------------------- | ------------------------------ |
| 总运行时长                                   | 2 h 13 min 01 s           | 未触发 `-t 240` 超时           |
| Autotask 生成任务数                          | **54** 条                 | 🟡 广度覆盖 10 个业务域          |
| 生成任务的"增/改/提交/状态变更"深度动作       | **0** 条                  | 🔴 100% 导航类，全无 XSS 注入面 |
| 爬行阶段 API prompt 次数                     | **570** 次（均摊 10.5/任务） | 🔴 过多都在重试无效语法        |
| `Maximum invalid syntax reached` 事件         | **34** 次（63% 任务）      | 🔴 核心失败模式                 |
| 爬行阶段新增 URL                             | **0** 条                  | 🔴 36 条 URL 全部来自 autotask 静态扒取 |
| 发现的表单 `[forms]`                         | **2** 行（都是登录页）    | 🔴 后台 ≥30 个管理表单全部漏掉  |
| 报告的 XSS 漏洞                              | **0** 条                  | 🔴 攻击面从未被触达             |

### 0.2 三条独立根因（彼此不包含，必须分别解决）

1. **§4.1 Actuator 前缀检查 × MiniMax 推理型输出** ★★★★★  
   `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 的 `absAction.toLowerCase().startsWith('click' | 'fill')` 要求 LLM 回复首字符必须是 `C/F/S`；MiniMax-M2.7 在 `<think>` 之外还会写一段 "I notice that... CLICK 13" 的散文前缀，命令每次都被判为无效语法。**实测**：Open personal profile 11 次 prompt 中 Puppeteer `click()` 实际调用 **0 次**（§4.1.2 量化表）——LLM 自以为点了其实一次都没点。

2. **§3.1.2 Autotask depth=1 × novel-plus 多级菜单** ★★★★  
   浅爬只拿首屏可见元素文本反推任务，在"侧边栏全是 `基础管理`、`系统管理` 这种顶级导航词"的后台上只能生成"打开某菜单 / 查看某列表"这种浅任务，且偶尔把装饰性元素（如 `<li>超级管理员</li>`）臆造成功能入口（任务 17）。

3. **§4.3 Sensors 不跨 frame、不感知 hash** ★★★★  
   novel-plus 是 AdminLTE 风格的多 tab 后台：点侧边栏 `<a class="J_menuItem">` 由 jQuery handler `return false` 拦截默认导航，手工 `append` 一个 `<iframe>` 到主区域。**实测**：Open Swagger UI 有 6 次真实 `element.click()` 调用，但顶层 `page.url()` 永远不变、iframe 子树不在 Sensors 的 `document.querySelectorAll` 范围内——LLM 看不到正反馈，18 次 prompt 后倒在 `maxInvalidSyntaxReplies`。

### 0.3 优先修复建议（按 ROI 排序）

| 优先级 | 动作                                                                        | 预计工作量 | 解锁效果                       |
| ------ | --------------------------------------------------------------------------- | ---------- | ------------------------------ |
| ★★★★★  | **§5.1** 把 `parseAbstractAction` 的 `startsWith('click')` 改为正则抽取最后一条合法命令 | 1 h        | 直接救回 63% 被 kill 的任务    |
| ★★★★   | **§5.3** 提供 `--taskfile` 深路径任务文件，绕过 autotask 浅爬              | 1 h        | 立刻扫到 ≥10 个 CRUD 表单      |
| ★★★★   | **§5.4** Sensors 遍历 `page.frames()` + 监听 `hashchange`                  | 半天        | 解锁 Swagger UI / 所有 AdminLTE / ruoyi 系后台 |
| ★★★    | **§5.2** 在 prompt 最后加 "Respond with ONE LINE ONLY" 指令兜底             | 10 min     | 配合 §5.1 再降本轮 10% 无效回复 |

**端到端评价**：本轮扫描**未能对 novel-plus 后端形成任何有效的安全评估**。问题不在 novel-plus 本身（攻击面从未被真正触达），只要做完 §5.1 + §5.3，预期就能让本轮命令在 novel-plus 上恢复到论文中报告的水平（GPT-4 基准）。

---

## 1. 我做了什么

### 1.1 被测目标

- 项目：`novel-plus`（小说精品屋通用后台权限管理系统）源码位于 `@/home/coco/cve/novel-plus`
- 后端监听端口：**`http://localhost:8088/`**（即 `novel-admin` 默认端口）
- 登录账号：`admin / admin`
- 登录验证码：根据前期记录，已在 `application-dev.yml` 中通过 `java2nb.loginCaptchaEnabled: false` 关闭，以便自动化登录

### 1.2 扫描器与命令

使用本地 `@/home/coco/yurascanner` 源码版本，执行命令：

```bash
yurascanner http://localhost:8088/ -u 'admin' -p 'admin' \
  --autotask --headless --screenshot -t 240 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
  2>&1 | tee outputs.txt
```

参数含义（参考 `@/home/coco/yurascanner/src/main.js:12-36`）：

- **`--autotask`**：使用 LLM 基于页面可点击元素自动生成任务清单
- **`--headless`**：无 GUI 模式
- **`--screenshot`**：每一步截图
- **`-t 240`**：最长运行 240 分钟（实际 133 分钟自然结束，未触发超时）
- **`-m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1`**：将默认 OpenAI 客户端切换到 MiniMax 官方兼容端点

### 1.3 YuraScanner 工作流回顾

根据 `@/home/coco/yurascanner/README.md:20-24` 与 `@/home/coco/yurascanner/src/modules/main-module.js:113-215`，整个扫描分为三个阶段：

1. **任务抽取（Task Extraction）**——浅层爬一层，把每页可点击元素的文本交给 LLM 生成任务清单
2. **任务执行（Task Execution / Crawling）**——对每个任务反复询问 LLM "下一步点哪里 / 填哪个表单 / 还是 STOP"，最多 15 步（`@/home/coco/yurascanner/src/config.js:70`）
3. **漏洞检测（Attack）**——爬行期间收集到的每个 `<form>`，注入 7 种 XSS payload 模板并观察是否回显（`@/home/coco/yurascanner/src/modules/attack-module.js:257-268`）

### 1.4 为适配 MiniMax 做的源码补丁

YuraScanner 上游（NDSS 2025 版本）默认以 OpenAI GPT 为目标模型，硬编码了若干 OpenAI 风格的约定。为了让它能跑 MiniMax-M2.7，本轮实验前对本地 `@/home/coco/yurascanner` 做了以下几处兼容性修改（按模块列出，全部是最小侵入式补丁）：

#### 1.4.1 `@/home/coco/yurascanner/src/bridge/llm-bridge.js`

- **API Key 回退**（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:38`）：

  ```js
  this.apiKey = process.env.OPENAI_API_KEY || process.env.MINIMAX_API_KEY;
  ```

  允许通过 `MINIMAX_API_KEY` 环境变量注入密钥，不再强绑 `OPENAI_API_KEY`

- **`baseURL` 走命令行参数**（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:37`）：

  ```js
  this.baseURL = program.opts().modelEndpoint || process.env.OPENAI_BASE_URL;
  ```

  配合 `--model-endpoint https://api.minimaxi.com/v1` 把 OpenAI 客户端的 baseURL 指到 MiniMax

- **`<think>` 块剥离**（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196`）：

  ```js
  _sanitizeReply(reply) {
      if (typeof reply !== 'string') return '';
      return reply.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  }
  ```

  MiniMax-M2.7 会在 completion 里暴露 `<think>...</think>` 推理块，GPT-4 不会；不剥就会让 Actuator 连 `<think>` 都当动作解析

- **兼容数组形式的 `message.content`**（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:152-163`）：

  ```js
  if (Array.isArray(rawReply)) {
      rawReply = rawReply.map((part) => {
          if (typeof part === 'string') return part;
          if (part.text) return part.text;
          return JSON.stringify(part);
      }).join('\n');
  }
  ```

  MiniMax 有时返回多模态 parts 数组，原版只当字符串会抛异常

#### 1.4.2 `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js`

把生成任务清单的 prompt 改写成严格的"纯文本、禁用 markdown、禁止分类"：

```js
// @/home/coco/yurascanner/src/prompt-templates/tasks-template.js:10-21
Use the following list of button labels on the website to generate a list of simple user tasks that are directly supported by these labels.
Return plain text only, with exactly one task per line.
Do not use markdown, bullets, numbering, headings, categories, or explanations.
Do not output generic section titles like "Adding items", "Editing items", or "Deleting items".
Prefer concrete tasks that are clearly implied by the labels, and do not invent unsupported capabilities.
Example tasks: "Register a new account", "Log in", "Open the rankings page", "Submit feedback".
```

没有这条约束，MiniMax 会输出 "### Adding items\n1. Add a new user\n2. ..." 这种 markdown 段落，后续 `#parseReply` 会把 "Adding items" 本身也当成任务放进队列。

#### 1.4.3 `@/home/coco/yurascanner/src/modules/tasks-module.js`

加强 `#parseReply` 的容错（`@/home/coco/yurascanner/src/modules/tasks-module.js:122-150`），主动剥离 MiniMax 可能残留的格式：

```js
task = task.replace(/^```+/, '').trim();          // 剥 code fence
task = task.replace(/^[-*•]\s+/, '').trim();      // 剥 bullet
task = task.replace(/^\d+[.)]\s+/, '').trim();    // 剥 "1. " / "2) " 序号
task = task.replace(/^\*\*(.*?)\*\*:?$/, '$1').trim();  // 剥 **加粗** 标题
```

再加一个 `ignoredHeadings = { 'adding items', 'editing items', 'deleting items', 'the list of tasks:' }` 黑名单，把 MiniMax 偶尔输出的分类标题过滤掉。

#### 1.4.4 `@/home/coco/yurascanner/src/config.js`

- **`apiTimeout = 90000`**（`@/home/coco/yurascanner/src/config.js:63`）：放宽到 90 秒以容纳 MiniMax 推理型号的较长 TTFT
- **`maxApiRetries = 6`**、**`initialRetryDelay = 3000`**（`@/home/coco/yurascanner/src/config.js:49-56`）：指数退避到最后一次重试会等约 96 秒，足以吃下 MiniMax 的 529 限流尖峰

#### 1.4.5 登录适配

novel-plus 默认开启登录验证码，已在 `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/application-dev.yml` 中设 `java2nb.loginCaptchaEnabled: false` 关闭，让 `@/home/coco/yurascanner/src/common-utils/login-module.js` 的 `loginIfPossible()` 能用账号密码直通。

> **小结**：上述补丁解决了 YuraScanner **"能连上 MiniMax 并解析其返回结构"** 的问题。但仍未解决 **"MiniMax 的主要对话回复里夹带自然语言前缀"** 这一 Actuator 解析层的问题——那是本轮效果不佳的核心，详见 §4.1。

---

## 2. 运行时间线与产物

| 阶段                       | 起讫                | 用时         |
| -------------------------- | ------------------- | ------------ |
| Autotask 浅爬 + 任务生成   | 00:00 ~ 约 00:16    | ~16 min      |
| Crawling phase（任务执行） | 约 00:16 ~ 02:01:57 | ~1 h 46 min  |
| Attack phase（XSS 注入）   | 02:01:57 ~ 02:13:01 | **~11 min**  |
| **总计**                   | —                   | **02:13:01** |

阶段标志出现在 `@/home/coco/novel-plus后端/outputs.txt:26783-27256`。

产物统计：

- **任务生成日志** `@/home/coco/novel-plus后端/task_generation_log.csv`：54 条任务
- **任务执行日志** `@/home/coco/novel-plus后端/task_execution_log.csv`：54 条
- **发现 URL** `@/home/coco/novel-plus后端/[urls] 2026-04-16T09:51:23.573Z`：36 行
- **发现表单** `@/home/coco/novel-plus后端/[forms] 2026-04-16T09:51:23.573Z`：**仅 2 行，且均为登录页 `signupForm`**
- **截图** `@/home/coco/novel-plus后端/screenshots/2026-04-16T09:51:23.567Z/`：229 张（52 张 autotask + 177 张 step）
- **LLM 对话存档** `@/home/coco/novel-plus后端/chat-histories/[main] 2026-04-16T09:51:23.581Z.md`（1.6 MB）、`[tasks] ...md`（74 KB）

---

## 3. 每阶段运行效果

### 3.1 任务抽取阶段（效果：**部分成功，深度不足**）

#### 3.1.1 基础结论

- 浅爬在 11 个落点上触发 26 次可点击元素枚举（见 `@/home/coco/novel-plus后端/outputs.txt:62,122,151,176,199,224,247,270,293,316,352` 等 `autotask N trace click,...` 标记）
- 共生成 **54 条任务**（`task_generation_log.csv` 54 行），覆盖了后台基本管理、系统管理、系统监控、研发工具、网站管理、新闻、会员、作家、小说、订单等**全部 10 个顶级业务域**
- 得益于 §1.4 的 MiniMax 兼容补丁（`@/home/coco/yurascanner/src/modules/tasks-module.js:122-150` 和 `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js:10-21`），返回结果的 markdown 序号、bullet、code fence、`Adding items` 分类标题都被正确剥离，最终任务大都是干净的一句话指令
- 本阶段有 **10 次 API 重试**（全部是 `Error: 529 当前服务集群负载较高` 或 `API call timed out`），见 `@/home/coco/novel-plus后端/outputs.txt:91-95,328,363-365`；靠内置指数退避（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:117-149`）最终都拿到了回复，未影响任务列表完整性

#### 3.1.2 关键缺陷：生成的任务过于表层

虽然广度覆盖到位，但任务的**动作粒度**几乎都是"打开 / 查看 / 进入"这种导航类动词，**几乎没有触达真正需要填表、提交、保存、改状态的深层操作**。这直接决定了即使后续爬行阶段工作顺利，XSS 扫描也拿不到多少表单。

**生成的 54 条任务按动作粒度分类**（源数据：`@/home/coco/novel-plus后端/task_execution_log.csv`）：

| 动作粒度                           | 任务数      |    占比 | 代表样本                                                                                                  |
| ------------------------------ | ---------: | ------: | ----------------------------------------------------------------------------------------------------- |
| 打开某菜单 (`Open X`)             |         20 |  **37%** | `Open basic management`、`Open data dictionary`、`Open Swagger UI`、`Open news management`、`Open personal profile` |
| 查看某列表 (`View X` / `查看 X`)    |         12 |  **22%** | `View news list`、`View order list`、`View author list`、`查看在线用户`、`查看小说列表`、`View website information`      |
| 进入某板块 (`Access` / `进入`)    |          3 |   **6%** | `Access system management`、`进入小说管理`、`Go to home page`                                                |
| 管理类伪动词 (`Manage X`)         |          9 |  **17%** | `Manage users`、`Manage roles`、`Manage writers`、`Manage categories`（实际就是跳转到列表页）                  |
| 其他导航 / 辅助                 |         10 |  **19%** | `Log in`、`Log out`、`Close all tabs`、`Close other tabs`、`Locate the current tab`、`Collapse menu`、`Generate code`、`提交会员反馈` |
| **真正的"增/改/提交/状态变更"**    |      **0** |   **0%** | —                                                                                                     |

这意味着 **没有一条任务**要求 LLM 去执行下列这些 XSS 扫描真正需要的高价值动作：

- **增/改用户**：`Add a new user under /sys/user/add`、`Edit the first user in the user list`
- **分配角色权限**：`Assign data permission to role "超级管理员"`、`Modify role's menu tree`
- **编辑站点配置**：`Update the site title in /novel/websiteInfo`、`Change the SEO description of the website`
- **提交新闻新增/修改表单**：`Create a new news post with title and body`、`Edit news #1 and change its category`
- **编辑小说详情**：`Edit book metadata of the first novel (title, author, summary, cover)`
- **查看订单详情并切换状态**：`View order #N details`、`Change order status to "已发货"`
- **打开在线用户详情**：`Click online user row to see session details / kick a session`
- **Swagger 中执行具体 API**：`In Swagger UI, invoke GET /api/user/list with default params`
- **代码生成中真正输入表名并提交**：`In /common/generator, input table name 'novel_user' and click Generate`
- **评论审核 / 举报处理**：`Approve the first book comment`、`Disable/delete a comment`

这些"深层"动作才是 XSS 的主要宿主：它们的 `<input>`、`<textarea>`、富文本编辑器的内容会被服务端入库并回显到列表 / 详情页，构成经典的**存储型 XSS**；而 `打开某菜单` / `查看某列表` 只会触发 `GET` 请求，没有任何用户输入通道。

**副作用：autotask 偶尔把装饰性元素臆造成功能入口**。`Open super admin panel`（任务 #17）就是典型——LLM 在浅爬阶段看见侧边栏顶部的身份标签 `<li>超级管理员</li>`，误判它是一个可点击的"超级管理员面板"入口，于是生成了这条任务。**但 novel-plus 根本没有独立的 `super admin panel` 页面**：`超级管理员` 只是 AdminLTE 左侧边栏顶部显示当前登录用户角色的纯文本 `<li>` 标签（见首屏 `@/home/coco/novel-plus后端/outputs.txt:8086-8116` 中的 `<li id=17>超级管理员</li>`），不响应点击、没有 href、也没有对应路由。后续爬行阶段 LLM 花了 11 次 prompt（`@/home/coco/novel-plus后端/outputs.txt:8106-8577`）在这条臆造任务上无功而返——这完全是浅爬 + label 反推机制的副作用，不是 §4.x 的执行问题。

#### 3.1.3 原因拆解

**为什么 autotask 生成不出深层任务？** 看 `@/home/coco/yurascanner/src/modules/tasks-module.js:51-82` 的 `performAutotaskCrawl()` 实现，它的工作原理是：

1. 对起始页 URL 做 `getUniqueClickables()`，只拿**起始页直接可见的**可点击元素
2. 依次点击每个可点击元素，落到新页面后再抽取**该新页面的**可点击元素
3. 深度固定为 **1 层**（点一次就回来）
4. 把收集到的可点击元素文本 label 丢给 LLM，让它基于这些 label 生成任务

**novel-plus 后台的首屏只有左侧导航栏的 10 个一级菜单 + 几个顶栏按钮。一级菜单的文本就是 `基础管理` / `系统管理` 这种纯导航词**，LLM 只能照着这些 label "推断"出"打开基础管理"这种任务，**根本看不见 CRUD 页内部的"新增用户"、"编辑角色"按钮**。

换句话说：**shallow crawl depth=1 + LLM 只凭 button label 反推任务**，这套机制在扁平 SPA（如博客前台）上能工作，但在**多级菜单的 CMS / 后台管理系统上必然退化成"导航清单生成器"**。论文原作者在 NDSS 2025 的评测语料里（OpenEMR、OrangeHRM 这些）大都有扁平的直达路径，所以没有暴露这个问题；novel-plus 这类多级菜单后台正好踩中。

#### 3.1.4 补救方向

参考 §5.3 的建议，用 `--taskfile` 手写一份针对 novel-plus 的深层任务清单，**强制指定 URL 路径和具体动作**。这是本轮结果不佳的另一条独立修复线——即便 §5.1 的解析器补丁不做，只要把任务清单换成深层的，YuraScanner 也能沿着预设路径爬到 CRUD 表单。

### 3.2 任务执行 / 爬行阶段（效果：**严重受损**）

在 `@/home/coco/novel-plus后端/task_execution_log.csv:1-56` 中按 `steps` 分布统计如下：

|          steps | 任务数 | 说明                                                                                 |
| -------------: | -----: | ------------------------------------------------------------------------------------ |
|              0 |      8 | 首次回复即 STOP 或立即判定为无法完成                                                   |
|              1 |     24 | 只走了 1 步（多数是第 2 步就被 "invalid syntax" 强制中断）                               |
|              2 |      9 | 2 步                                                                                 |
|              3 |      2 |                                                                                      |
|           5–11 |      7 | 具体：steps=5(×1)、=6(×2)、=7(×1, Open Swagger UI)、=8(×1)、=10(×1, View author list)、=11(×1) |
| **15（上限）** |  **4** | 撞到 `maxStepsPerTask=15` 上限（`@/home/coco/yurascanner/src/config.js:70`）；即 Open news / writer / novel management 和 View news list |

**关键事件计数**（`outputs.txt`）：

- `Maximum number of replies with invalid syntax reached! Proceeding to next task...` → **34 次**
- `[INFO] Maximum number of steps reached for this task!` → **4 次**
- `>>> PROCEED TO NEXT STEP! >>>` → 54 次（=任务数）
- `CURRENT TASK` prompt 发出次数 → 570 次（≈平均每任务 10.5 次询问）

也就是说：**34 / 54 ≈ 63% 的任务在完全没能触达目标页面前就被"无效语法"强制结束**。

#### 3.2.1 URL 覆盖分析：几乎没有真正的页面跳转

`[urls]` 文件只有 **36 行**，并且这 36 个 URL 按时间戳分成三批（见 `@/home/coco/novel-plus后端/[urls] 2026-04-16T09:51:23.573Z:1-36`）：

| 时间戳     | 行数   | 来源                                                                   |
| ---------- | -----: | ---------------------------------------------------------------------- |
| `00:16:51` | **30** | autotask 浅爬阶段结束时，在首页 DOM 里一次性扒出的 `<a href>` 静态链接 |
| `00:51:13` |      1 | 某次重登录后捕获的 `/login`                                            |
| `00:51:34` |      5 | 登录成功重定向到 `/index`，以及 `/index#tab-1/2/3`、`/index#` 锚点     |

第一批 30 条里含了 `/sys/user/`、`/sys/role`、`/sys/menu/`、`/novel/book`、`/novel/bookComment`、`/novel/websiteInfo`、`/swagger-ui.html`、`/druid/index.html` 等 **所有 novel-plus 后台的关键深路径 URL**——但它们不是 LLM 智能体"爬"出来的，而是 `@/home/coco/yurascanner/src/modules/main-module.js:338-381` 的 `addDiscoveredUrls()` 在侧边栏 `<a href>` 里一次性扫描出来的字符串。**浏览器从未真正打开过它们**。

从 `00:51:34` 之后直到运行结束（`02:13:01`），**整整 1 小时 22 分钟的爬行阶段 `[urls]` 文件没有再新增任何一条**。这说明：

- 浏览器的 `page.url()` 从头到尾基本卡在 `http://localhost:8088/`（偶尔抖到 `/login` 和 `/index`）
- LLM 发出的 `CLICK N` 即使有少数通过了语法解析、真的点到了 `<a href="/sys/user/">`，novel-plus 的 AdminLTE 主题是通过**内嵌 iframe 加载子页**（或通过 hash 路由切换顶部 tab），**顶层 document 的 URL 不变**，于是 `addDiscoveredUrls()` 永远发现不了新东西

这就把"URL 覆盖率"等价于"autotask 阶段一次性扒到的首页链接数"——也就是说，**LLM 爬行阶段对 URL 覆盖率的贡献 = 0**。详细原因见 §4.3 "点击后页面抽象不反映真实交互"。

#### 3.2.2 表单覆盖更惨

`[forms]` 文件只有 **2 行**，均为登录页的 `signupForm`，`action=""`、`method=get`、元素名 `["","","password","username"]`。novel-plus 后台实际拥有 ≥30 个管理表单（见 §4.2 的表格），**本轮全部未被发现**。

### 3.3 漏洞检测阶段（效果：**几乎为零**）

- 因为 `discoveredForms` 只有 2 个 login form，且它们的 `trace` 不同，循环遍历时被当作 2 个目标攻击（`@/home/coco/yurascanner/src/modules/attack-module.js:34-48`）
- 每个目标尝试 7 个 payload 模板（`getPayloadTemplates` 返回 `<script>xss(N)</script>`、`"'><script>...`、`<img src="x" onerror=...>`、`<a ... jaekpot-attribute=...>`、attr 断开、title/option 断开等，共 7 种，见 `@/home/coco/yurascanner/src/modules/attack-module.js:257-268`），安全模式失败后再走 aggressive 模式
- 日志里能看到 62 条 `Injected payload <script>xss(...)</script>` 等记录（`outputs.txt` grep 结果），但：
  - **登录表单攻击的根本悖论**：payload 被写进 `username` / `password` 字段后 `submitForm` 就触发了一次登录请求，登录失败 → 重定向回 `/login` → 登录表单重新渲染 → YuraScanner 下一次 `navigateToForm` 又去找 `signupForm` 并成功 → 但此时 payload 并没有"被服务端回显到 DOM"，因此 `inspectAttack`（`@/home/coco/yurascanner/src/modules/attack-module.js:193-239`）里 `xss_array` 始终为空
  - 大量 `TimeoutError: Waiting for selector './/*[@id="signupForm"]' failed: Waiting failed: 2000ms exceeded`（`outputs.txt:26821,26847,26866,26891,26910,26932,26956,26979,27000,27021,27043,27065,27086,27107,27126,27148,27169,27178,27190,27208`），表明登录成功后页面已无 `signupForm`，继续向空的 DOM 注入
  - 最后阶段因为反复恢复页面、navigationtimeout，浏览器 context 被销毁，出现 `TargetCloseError: Protocol error (Runtime.evaluate): Session closed`（`outputs.txt:27205-27254`）
- **0 条 `Found vulnerability:`** 输出（`outputs.txt` grep 为 0）
- **没有生成 `[successful xss] ...` 文件**（`AttackModule` 构造函数 `@/home/coco/yurascanner/src/modules/attack-module.js:21` 仅在有成功注入时才 `createWriteStream`）

---

## 4. 效果不理想的根因分析

### 4.1 头号问题：MiniMax-M2.7 输出格式与 YuraScanner 解析器不兼容 ★★★★★

YuraScanner 的动作解析在 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52`：

```@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42-48
        // CLICK {id}
        if (absAction.toLowerCase().startsWith('click')) {
            return await this.#handleClickCommand(id, selectedElem, selectedElemType, selectedElemString);

        // FILL & SUBMIT FORM {id}
        } else if (absAction.toLowerCase().startsWith('fill')) {
            return await this.#handleFormCommand(id, selectedElem, selectedElemType, selectedElemString);
        }
```

——它要求**回复必须以 `click` / `fill` / `stop` 开头**。`@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196` 的 `_sanitizeReply` 只剥掉 `<think>...</think>`，不剥裸露的自然语言。

但 MiniMax-M2.7 的典型回复长这样（见 `@/home/coco/novel-plus后端/chat-histories/[main] 2026-04-16T09:51:23.581Z.md:185-227`）：

```
<think>
The user wants to open basic management (基础管理). ...
</think>

I notice that after clicking on "基础管理", the page shows the menu item selected ...

Let me try clicking on "基础管理" again to see if it expands the submenu ...

CLICK 0
```

`<think>` 块被正确剥离，**但后面跟着的散文段落"I notice that..."/"Let me try..."留了下来**，于是 `startsWith('click')` 为 `false`，解析器判定"invalid syntax"，进入重试循环。最多 10 次（`@/home/coco/yurascanner/src/config.js:77`）失败后整个任务被抛弃 → 对应日志里 34 次 `Maximum number of replies with invalid syntax reached`。

这是导致 63% 任务失败、爬行覆盖率崩盘的**单点根因**。

#### 4.1.1 论文承诺的执行链 vs 实际情况

论文 §IV-A (Actuator) 明确写了 CLICK x 的执行机制：

> _"CLICK x — ... the actuator checks if the identifier x is associated with a concrete clickable in the action mapping ... Then, it fires a click event on that HTML element by invoking the click() function of the Puppeteer API. Anchors may have set the target attribute ... therefore we override the target attribute and replace it with `_self` ..."_

这在源码 `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:101-136` 里完全对应：

```@/home/coco/yurascanner/src/common-utils/page-wrapper.js:101-123
async clickElement(element) {
    await this.recordClick(element);
    // Rewrite anchor tags that are supposed to be opened in a new tab
    try {
        let rewroteTarget = await element.evaluate((el) => {
            if (el.tagName === 'A' && el.target === '_blank') {
                el.target = '_self';
                return true;
            }
        });
        ...
    } catch (error) { ... }

    // Now actually click the element
    try {
        await Promise.all([
            element.click(),
            this.page.waitForNavigation({ timeout: 5000 })
        ]);
        ...
```

**问题在于这条链的入口是 `parseAbstractAction` 的 `startsWith('click')` 判断**：

```@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42-44
if (absAction.toLowerCase().startsWith('click')) {
    return await this.#handleClickCommand(id, selectedElem, selectedElemType, selectedElemString);
```

如果散文前缀让这个 `startsWith` 为 false，`#handleClickCommand` 根本不会被调用，**论文承诺的 `_blank → _self` 重写和 Puppeteer `element.click()` 都不会发生**。而 `@/home/coco/yurascanner/src/modules/main-module.js:269-278` 处理 `parseAbstractAction` 返回 false 的方式，就是把下一轮 prompt 包成：

> _"The execution of your last command failed. Details are given in the last of the last steps at the bottom. Now, please answer with a valid prompt. Do not include an apology!"_

这条提示语**误导 LLM 以为"我点了但页面没响应"**，于是 LLM 会换目标再试——而实际上"从头到尾一次都没点"。

#### 4.1.2 量化证据：4 个典型任务 CLICK 意图 vs 实际 click() 调用次数

统计规则：对每个任务的所有 prompt，提取其 `LAST COMPLETED STEPS: [...]` 字段（它由 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:64` 的 `completedStepsHistory.push(stepEntry)` 累加，**仅当 `parseAbstractAction` 返回 true 且 clickElement 执行后才 push**）。空 `[]` 意味着 0 次真实点击。

| 任务                     | prompt 次数 | 其中 LAST STEPS 非空 | 实际 click() 调用（去重） | 真正被点击的元素                              |
| ------------------------ | ----------: | -------------------: | ------------------------: | --------------------------------------------- |
| Open personal profile    |          11 |                **0** |                     **0** | — （从未点到过任何元素）                      |
| Open super admin panel   |          11 |                **0** |                     **0** | — （从未点到过任何元素）                      |
| Open Swagger UI          |          18 |                   17 |                     **6** | `<a id=4>swagger</a>` ×3、`<a id=3>研发工具</a>` ×3 |
| View website information |          18 |                   17 |                     **2** | `<a id=5>网站信息</a>` ×2                      |

源数据生成命令（供复核）：

```bash
python3 -c "
import re
text = open('/home/coco/novel-plus后端/outputs.txt').read()
for task in ['Open personal profile', 'Open super admin panel', 'Open Swagger UI', 'View website information']:
    blocks = re.findall(r'CURRENT TASK: ' + re.escape(task) + r'\n-+\nLAST COMPLETED STEPS: \[(.*?)\]', text, re.DOTALL)
    empty = sum(1 for b in blocks if b.strip() == '')
    print(f'{task}: total={len(blocks)} empty={empty} nonempty={len(blocks)-empty}')
"
```

#### 4.1.3 实证案例：Open personal profile 的 11 次 prompt 零点击

`@/home/coco/novel-plus后端/chat-histories/[main] 2026-04-16T09:51:23.581Z.md:10843-11192` 完整记录了这个任务。关键证据：

- **第 1 次 prompt**（`chat-histories:10843-10974`）：页面正常呈现，任务 `Open personal profile`，`LAST COMPLETED STEPS: []`
- **LLM 第 1 次回复**（`chat-histories:10977-11014`）：以 `<think>...</think>` 做推理，剥完 think 块后剩下的是：

  ```
  Based on the browser content, I can see there's a "个人" (Personal) option at id=13 in the navigation menu, which likely leads to the personal profile page. Let me click on it.

  YOUR COMMAND: (CLICK {id} / FILL & SUBMIT FORM {id} / STOP)
  CLICK 13
  ```

  首字符是 `B`（"Based"），不是 `C`；`startsWith('click')` 返回 false → `parseAbstractAction` 返回 false → `clickElement()` **从未被调用**。

- **第 2 次 prompt**（`chat-histories:11017-11058`）：`LAST COMPLETED STEPS: []` 仍是空的；但 YuraScanner 在 prompt 头上贴了那句"The execution of your last command failed..."
- **LLM 第 2 次回复**（`chat-histories:11061-11070`）被这句误导：

  ```
  <think>
  The previous click on id=13 (个人) failed. Let me look at the current state - the page is still the same ... 
  The "个人" link at id=13 might not be clickable or the click failed for some reason.
  Let me try clicking it again, or perhaps I need to look for an alternative. ...
  </think>
  YOUR COMMAND: (CLICK {id} / FILL & SUBMIT FORM {id} / STOP)
  CLICK 13
  ```

  **LLM 完全相信上一次点击真的发生过**（"The previous click on id=13 failed"）——实际上一次都没点。它现在怀疑的方向全是下游问题（元素不可点？模态框遮挡？状态不对？），它永远猜不到"其实是你的散文前缀被解析器拒了"。

- **第 3 次～第 11 次**（`chat-histories:11072` 起）：模型开始换目标（改点 id=15 "首页"），但散文前缀**每次都在**，`parseAbstractAction` **每次都返回 false**，`completedStepsHistory` **从未被 push 一次**，`LAST COMPLETED STEPS` **全程保持 `[]`**
- **最终**：`@/home/coco/novel-plus后端/outputs.txt:7749` 记录 `Maximum number of replies with invalid syntax reached!`，任务被放弃

**这个案例的关键意义**：它否决了一切下游解释（"hover 菜单不响应 click"、"页面抽象没更新"、"novel-plus 前端实现问题" ……）——**真正的问题 100% 在 §4.1 的解析器入口**。即便把 novel-plus 的顶栏"个人"下拉改成最规范的标准跳转，只要 MiniMax 还在用"Based on... CLICK 13"这种两段格式，结果仍然是 0 次点击。

同一解释适用于 **Open super admin panel**（`@/home/coco/novel-plus后端/outputs.txt:8086-8577`）——11 次 prompt 全部零点击，LLM 不仅困于散文前缀，还被臆造任务目标本身拖累（见 §3.1.2）。

### 4.2 衍生后果：表单覆盖率只剩登录页 ★★★★☆（§4.1 + §4.3 的共同副产品）

**本节描述的不是一条独立的根因，而是 §4.1 与 §4.3 共同作用在 XSS 攻击面上的最终表现**。把它单列一节只是为了集中展示"最终影响"给上层读者看：

- **如果 §4.1 的解析器问题修掉**，§4.2.3 里 LLM 那些正确的 `CLICK 0` 决策就能被执行，基础管理、系统管理、用户管理这些 CRUD 页就能被实际打开，`discoveredForms` 就会立刻长到 ≥10 个
- **如果 §4.3 的 iframe 盲区补掉**，即便任务 29 `Open Swagger UI` / 32 `View website information` 已经真的点到了入口，iframe 内的 `<form id=websiteInfoForm>` 等表单也能被 `collectDiscoveredForms()` 看见

本次运行两个条件都不满足，所以 `discoveredForms` 最终只有 **2 行**（均为登录页的 `signupForm`），攻击阶段只剩"自打登录页"这一条路。

下面的几个子节一是用来精确定义受影响的攻击面（§4.2.1 CRUD 页），二是把 §4.1 的解析器问题用一个最详尽的单任务逐帧案例展示清楚（§4.2.3 / §4.2.4 Open basic management），三是补充 `<a>` / `<li>` 的 HTML 基础（§4.2.5）方便非前端背景的读者。

#### 4.2.1 "CRUD 页"到底指什么

CRUD = **C**reate / **R**ead / **U**pdate / **D**elete，是后台管理系统里最标准的"增查改删"页面。特征是：顶部一个搜索表单、中间一个表格列表、每行跟着「编辑 / 删除」按钮、外加一个「+ 新增」按钮弹出的模态框。每个 CRUD 页通常贡献 2–4 个 `<form>`（搜索表单、新增表单、编辑表单），而这些表单里几乎所有输入框都会把 `value` 原样回显到列表 / 详情页——这正是反射 / 存储 XSS 最常见的温床，也是 YuraScanner 真正想要扫描的对象。

novel-plus 后端（按 `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/java/com/java2nb/**/*Controller.java` 的 `@RequestMapping` 整理）至少有这些 CRUD 页：

| 菜单入口            | 路由                  | 预计包含的 form                      |
| ------------------- | --------------------- | ------------------------------------ |
| 基础管理 → 数据字典 | `/common/dict/`       | 搜索 + 新增 + 编辑                   |
| 基础管理 → 文件管理 | `/common/sysFile/`    | 搜索 + 上传                          |
| 系统管理 → 用户管理 | `/sys/user/`          | 搜索 + 新增 + 编辑 + 改密            |
| 系统管理 → 角色管理 | `/sys/role/`          | 搜索 + 新增 + 编辑 + 数据权限        |
| 系统管理 → 部门管理 | `/sys/dept/`          | 新增 + 编辑                          |
| 系统管理 → 菜单管理 | `/sys/menu/`          | 新增 + 编辑                          |
| 新闻管理            | `/news/`              | 搜索 + 新增 + 编辑（含富文本编辑器） |
| 会员管理            | `/user/`              | 搜索 + 编辑                          |
| 作家管理            | `/author/`            | 搜索 + 新增 + 编辑                   |
| 小说管理            | `/novel/book/`        | 搜索 + 新增 + 编辑 + 审核            |
| 小说评论            | `/novel/bookComment/` | 搜索 + 编辑                          |
| 订单管理            | `/order/`             | 搜索 + 查看                          |

预估合计 **≥30 个表单**。只要 YuraScanner 能把这些页面爬下来，`AttackModule` 的 7 个 payload 模板就能在每个字段上跑一圈，CRUD 页上的反射 XSS、富文本编辑器的存储 XSS 一般都会被挖出来。可本轮扫到的却只有那一个 login form，离预期差了一个数量级。

#### 4.2.2 "LLM 对话格式兼容"到底指什么

YuraScanner 的智能体循环（`Sensors → Bridge → Actuator`）是"HTML 摘要 ↔ LLM 文字命令"这么一对严格契约：

1. **Sensors**（`@/home/coco/yurascanner/src/sensors-actuators/sensors.js`）把真实 DOM 压成一种 HTML-like 伪代码，每个可点击元素替换为自增 id，例如：

   ```
   <a id=0>基础管理</a>
   <a id=1>数据字典</a>
   <form id=30 name="sysUser" action="/sys/user/save" method="post">
   ```

2. **Bridge**（`@/home/coco/yurascanner/src/bridge/llm-bridge.js`）把这段伪代码 + 当前任务 + "YOUR COMMAND: (CLICK {id} / FILL & SUBMIT FORM {id} / STOP)" 发给 LLM，期望 LLM **只回复一条命令**，如：

   ```
   CLICK 1
   ```

3. **Actuator**（`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52`）把 LLM 的回复用 `absAction.toLowerCase().startsWith('click' | 'fill')` 前缀匹配出命令类型，查动作映射表，在浏览器里重放真实点击。

所谓"**对话格式兼容**"= **LLM 在每一步都能严格按 `CLICK N` / `FILL & SUBMIT FORM N` / `STOP` 的独占一行格式作答**。OpenAI GPT-4 和 Claude 在 prompt 给出的 few-shot 例子（见 `@/home/coco/yurascanner/src/prompt-templates/main-template.js:75-128`，例子里就是干净的 `CLICK 1` 和 `STOP`）引导下能做到；但 MiniMax-M2.7 的推理链倾向把"思考过程"显式输出来——即便 `<think>...</think>` 被 `_sanitizeReply` 剥掉（`@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196`），`</think>` 之后它还会再写一段"I notice that ... Let me try ..."才给出命令。这一段自然语言前缀让 `startsWith('click')` 直接返回 false，命令被判为无效语法。

简言之：「**格式兼容**」不是语义兼容（意思对不对），而是字面兼容（**第一个非空白字符是不是 `C`/`F`/`S`**）。本轮之所以卡死，就是输这一个字符的问题。

#### 4.2.3 §4.1 扩展实证：任务 0 `Open basic management` 的完整逐帧走例

> 本节**不是 §4.2 的独立问题**，而是 §4.1 解析器不兼容问题的**第二个、最详尽的实证**——相比 §4.1.3 Open personal profile 只强调"0 次真实点击"这一个事实，这里复盘的是：LLM 的**推理是完全正确的**、它甚至看懂了 novel-plus "点两次切换折叠态"的交互语义，但每次都因为首字符不是 `C/F/S` 而被解析器拒。把这种案例放在 §4.2 下展示，就是为了把 §4.1 的抽象根因和 §4.2 的最终后果（表单覆盖率为零）之间的因果链补全。

下面按真实时间顺序一帧帧复原，每一步都标注 `outputs.txt` 行号。

---

**帧 1 / 首屏**：YuraScanner 登录完 novel-plus、跳到首页 `http://localhost:8088/`，Sensors 抽象 DOM。见 `@/home/coco/novel-plus后端/outputs.txt:495-529`：

```
CURRENT BROWSER CONTENT:
------------------
<a id=0>基础管理</a>
<a id=1>数据字典</a>      ← 子菜单项，现在"展开着"
<a id=2>文件管理</a>      ← 子菜单项，现在"展开着"
<a id=3>系统管理</a>
<a id=4>系统监控</a>
<a id=5>研发工具</a>
<a id=6>网站管理</a>
<a id=7>新闻管理</a>
<a id=8>会员管理</a>
<a id=9>作家管理</a>
<a id=10>小说管理</a>
<a id=11>订单管理</a>
<a id=12>收起菜单</a>
<a id=13>个人</a>
...
------------------
CURRENT TASK: Open basic management
```

这里侧边栏还正常，`<a id=1>数据字典</a>` 和 `<a id=2>文件管理</a>` 作为"基础管理"的子菜单是出现在表示里的。

---

**帧 2 / 第 1 次 LLM 回复**：见 `@/home/coco/novel-plus后端/outputs.txt:530`：

```
CLICK 0
```

回复干净、独占一行——解析器 `startsWith('click')` 通过 ✅，Actuator 找到 id=0 对应的 `<a>基础管理</a>`，在浏览器里真点了一次。

---

**帧 3 / 第 2 屏**：novel-plus 的侧边栏脚本把"基础管理"标记为"已激活"（加到 `<li id=14>`），**同时把它的子菜单折叠**——`数据字典` 和 `文件管理` 这两个 `<a>` 被切到 `display:none`，于是 Sensors 的下一次 `updateAbstractPage()` 不再输出它们。见 `@/home/coco/novel-plus后端/outputs.txt:534-567`：

```
CURRENT BROWSER CONTENT:
------------------
<a id=0>基础管理</a>        ← 仍然在，但"数据字典/文件管理"不见了
<a id=1>系统管理</a>        ← 原来的 id=1 数据字典没了，系统管理顶上来
<a id=2>系统监控</a>
<a id=3>研发工具</a>
...
<li id=13>超级管理员</li>
<li id=14>基础管理</li>     ← 新出现的选中态标记
<li id=15>系统管理</li>
...
------------------
LAST COMPLETED STEPS: [
CLICK 0 (<a id=0>基础管理</a>)]
```

换句话说：真想打开 "基础管理" 下面那两个 CRUD 页，**必须再点一次 `<a id=0>基础管理</a>`** 把子菜单重新展开（novel-plus 用的是典型的"点两次切换折叠态"），或者把视线移到新生成的 `<li id=14>基础管理</li>` 上。

---

**帧 4 / 第 2 次 LLM 回复**：见 `@/home/coco/novel-plus后端/outputs.txt:570-574`（这是 `<think>` 被 `_sanitizeReply` 剥除后剩下的内容）：

```
I notice that after clicking on "基础管理", the page shows the menu item selected (li id=14 shows "基础管理"), but I don't see the submenu items like "数据字典" (Data Dictionary) or "文件管理" (File Management) that were originally shown under basic management.

Let me try clicking on "基础管理" again to see if it expands the submenu, or check if there are other options. Since the menu might have collapsed or the submenu items are not visible, let me try clicking on the "基础管理" link again.

CLICK 0
```

**LLM 的推理完全正确**——它看懂了菜单被折叠、也做出了"再点一次展开"的正确决策。但：

- 回复的第一个非空白字符是 `I`（"I notice..."），不是 `C`
- `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 的 `startsWith('click')` 判定为 false
- 整个回复被标记为 "invalid syntax"，命令根本没被执行；`<a id=0>` 没有被第二次点击

`@/home/coco/yurascanner/src/modules/main-module.js:275-284` 立刻组一个新的 prompt，在最前面加上：

```
The execution of your last command failed. Details are given in the last of the last steps at the bottom. Now, please answer with a valid prompt. Do not include an apology!
```

然后把相同的页面表示再丢回去。

---

**帧 5 / 第 3 次 LLM 回复**：见 `@/home/coco/novel-plus后端/outputs.txt:614-619`：

```
I see that clicking on "基础管理" (Basic Management) selected it (shown in li id=14), but the submenu items like "数据字典" (Data Dictionary) and "文件管理" (File Management) are no longer visible.

Let me try clicking on "基础管理" again to see if it expands the menu:

CLICK 0
```

一样的散文前缀 → 一样的 invalid syntax。LLM **并不知道**是自己的输出格式问题——它以为是"上一条 `CLICK 0` 点击行为失败了"，于是换思路。

---

**帧 6 / 第 4 次 LLM 回复**：见 `@/home/coco/novel-plus后端/outputs.txt:659-664`：

```
Looking at the current state, I can see that "基础管理" (Basic Management) appears to already be selected (shown in li id=14). However, the submenu items (数据字典, 文件管理) are not visible in the current representation.

Since the previous click failed and the task is to "Open basic management", let me try clicking on the list item "基础管理" to ensure it's properly expanded:

CLICK 14
```

LLM 自主切换策略，改点 `<li id=14>基础管理</li>`（这是个合理的尝试）。但同样以 `Looking at...` 开头，前缀检查依旧 fail。

---

**帧 7 / 第 5 次 LLM 回复**：见 `@/home/coco/novel-plus后端/outputs.txt:704-709`：

```
Looking at the current state, "基础管理" (Basic Management) is already selected (shown as li id=14). The task appears to be completed - clicking on "基础管理" has opened/selected it. ...

Since the basic management option has been successfully selected/opened, the task is complete.

STOP
```

LLM 最终放弃，选择 STOP——但首字符还是 `L`，依然被判为 invalid syntax。

---

**帧 8 / 任务 0 终结**：第 6～第 10 次重试同样以散文开头，`@/home/coco/yurascanner/src/modules/main-module.js:287-293` 的计数器 `maxInvalidSyntaxReplies=10` 终于耗尽，`@/home/coco/novel-plus后端/outputs.txt:1010` 打印：

```
Maximum number of replies with invalid syntax reached! Proceeding to next task...
```

`queryAndPerformNextStep` 返回 `stopCommandIssued=true`（`@/home/coco/yurascanner/src/modules/main-module.js:293`），`MainModule.crawl` 的内层 for 循环 `break`，`proceedToNextTask` 把浏览器跳回 `http://localhost:8088/` 并重新登录，准备处理任务 1 `Open data dictionary`——后者又会撞上**一模一样**的墙（因为"数据字典"现在被折叠了）。

#### 4.2.4 这个例子说明了什么

1. **模型推理能力没问题**：MiniMax-M2.7 看懂了侧边栏被折叠、推断出了正确的下一步动作（`CLICK 0` 再点一次，或 `CLICK 14` 换目标）
2. **模型格式遵循有问题**：它控制不住自己"先解释再给命令"的习惯
3. **解析器过严**：一个 `.startsWith('click')` 就把模型 90% 的回复全毙掉
4. **两个问题叠加的放大效应**：
   - 如果 novel-plus 的菜单是**一次点击就永久展开**的静态侧边栏，任务 0 一帧就能成功（LLM 第 1 次回复 `CLICK 0` 是通过的）
   - 如果 LLM 能**保证首字符是 C/F/S**，任务 0 第 2 帧就能把菜单点开，`数据字典` 子页就能被爬到，`discoveredForms` 就会新增`/common/dict/add` 这类 CRUD 表单

本次运行中，54 个任务里 **34 个走的都是这个剧本**（帧 2 之后全军覆没），最终 `[forms]` 只剩下登录页那一个 `signupForm`。因此第 5.1 节提出的 "**把 `startsWith` 换成最后一条命令的正则抽取**" 是**所有改动中投入产出比最高**的一步——它直接把上面第 3 点解掉，并通过放大效应同时缓解第 4 点。

#### 4.2.5 补充：为什么 LLM 在 §4.2.3 里尝试了 `CLICK 14`（一个 `<li>`）

§4.2.3 帧 6 中 LLM 切换策略去点 `<li id=14>基础管理</li>`，从根因分析的角度这是个**无效动作**：在 YuraScanner 抽象表示里，`<li>` 只是结构占位，不可点击。

- **`<a>`**（anchor）：可点击的链接，`<a href="/sys/user/">用户管理</a>`，novel-plus 侧边栏每个菜单项的可点击文字就是它
- **`<li>`**（list item）：列表一行，本身没有点击事件（除非父 `<ul>` 绑了 JS 委托），只承载视觉结构

novel-plus 日志里同一个"基础管理"同时出现两次（`@/home/coco/novel-plus后端/outputs.txt:549-559`）的原因如下表：

|                | `<a id=0>基础管理</a>` | `<li id=14>基础管理</li>`             |
| -------------- | ---------------------- | ------------------------------------- |
| **位置**       | 左侧菜单栏             | 顶部"已打开 Tab"列表                  |
| **能否点击**   | 能                     | 通常不能                              |
| **语义**       | "请打开基础管理页"     | "基础管理页处于激活状态"              |
| **点了会怎样** | 展开/折叠子菜单        | 什么都不会                            |

**为什么 `CLICK 14` 本来也会失败**——即便解析器能放行它，`@/home/coco/yurascanner/src/prompt-templates/main-template.js:50-52` 明确约定 `CLICK X` 只对 `<button>` 和 `<a>` 有效；`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:71-76` 对 `<li>` 的处理是走 else 分支返回 false。也就是说，**LLM 在两条规则上都会犯错**：主要错误是输出格式（§4.1），次要错误是选了不可点的元素类型。但二者中只要解决主要错误，LLM 下一次重试自然就会回到 `CLICK 0` 这个对的选择。

novel-plus 侧边栏的标准 HTML 结构是 `<ul class="sidebar-menu"><li><a href=".."></a></li></ul>`——**`<a>` 才是可点击载体，`<li>` 只是列表行的容器**。

### 4.3 第三问题：点击真的发生了但 Sensors 抽象不反映 ★★★★☆

#### 4.3.1 前置辨析：这条根因只在 click 真正发生时才成立

§4.1 揭示了一个反直觉事实：一部分看起来"点击后没反应"的任务，其实 Puppeteer 的 `element.click()` **从未被调用**（比如 Open personal profile：11 次 prompt / 0 次真实点击，见 §4.1.3）。**这类任务不属于本节**——再怎么修 Sensors，只要 §4.1 的解析器不修，那些任务的 `clickElement()` 根本不会执行。

本节讨论的是**另一种独立的失效**：

- LLM 偶尔回复了一条纯净的 `CLICK N`（无散文前缀）或 LLM 在前几步恰好输出了符合 `startsWith('click')` 的命令
- `parseAbstractAction` 返回 true，`#handleClickCommand` 被调用，`pageWrapper.clickElement()` 一路跑到 Puppeteer 的 `element.click()`
- **元素确实被 Puppeteer 点击过**
- **但 `page.waitForNavigation({ timeout: 5000 })` 超时（5 s 等不到 navigation 事件），Sensors 下一轮 `updateAbstractPage()` 抓到的仍是几乎相同的 DOM，模型因此误以为"点了没反应"**

**辨别依据**：prompt 的 `LAST COMPLETED STEPS: [...]` 是否非空。它由 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:64` 在 `clickElement` 之后 push，因此**只要出现过 `CLICK N (<a id=N>...</a>)`，就意味着 Puppeteer 真的点过了**。本节的两个案例都属于这一类。

#### 4.3.2 `Open Swagger UI`（18 次 prompt / 6 次真实点击 / URL 从未改变）

- 入口：`@/home/coco/novel-plus后端/outputs.txt:12934` 首屏看到 `<a id=4>swagger</a>` 和其父 `<a id=3>研发工具</a>`
- LLM 回复形态：在 `@/home/coco/novel-plus后端/outputs.txt:12938-12939` 可以直接看到，LLM 的第一次回复**就是干净的单行**：

  ```
  YOUR COMMAND: (CLICK {id} / FILL & SUBMIT FORM {id} / STOP)
  CLICK 4
  ```

  没有散文前缀、没有 `<think>` 以外的其他内容。`parseAbstractAction` 放行 → `clickElement(<a id=4>swagger</a>)` 真的跑了

- 6 次真实点击累积到 `LAST COMPLETED STEPS` 里（见 `@/home/coco/novel-plus后端/outputs.txt:13719-13725`）：

  ```
  CLICK 4 (<a id=4>swagger</a>), CLICK 4, CLICK 3 (<a id=3>研发工具</a>), CLICK 3,
  CLICK 4, CLICK 3
  ```

- 但每次点击后：
  - `CURRENT URL: http://localhost:8088/` **从未改变**
  - `CURRENT PAGE TITLE: 小说精品屋通用后台权限管理系统` **也不变**
  - 侧边栏抽象只在"折叠 vs 展开"之间跳来跳去（`li id=21` 文本在 `研发工具` 和 `研发工具 swagger 代码生成` 之间切换）
- 模型据此判断"再点 swagger 好像没用，换回研发工具"，于是开始 3 / 4 交替循环；18 次 prompt 用完时仍未找到"已跳转"的证据，最终在 `outputs.txt:13729` 撞 `Maximum number of replies with invalid syntax reached`

**真实界面行为**：novel-plus 后台采用 H+ / AdminLTE 风格的多 tab 布局。侧边栏所有叶子菜单的 `<a>` 都带 `class="J_menuItem"`（见模板 `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/templates/index.html:44-46`）；`@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/static/js/contabs.js:108-158` 给这些元素注册了一个 jQuery click handler，点击时读 `href` 作为 iframe 的 `src`，手工 `append` 一个 `<iframe class="J_iframe" src="/swagger-ui.html">` 到 `.J_mainContent`，最后 `return false` 阻止浏览器的默认导航。顶层 `window.location` 始终保持 `http://localhost:8088/`，只偶尔附加 `#tab-1 / #tab-2 / #tab-3` 这类锚点（见 `@/home/coco/novel-plus后端/[urls] 2026-04-16T09:51:23.573Z:27-35`）。

**YuraScanner 的盲区**：

- `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:14-38` 的 `updateAbstractPage()` 只调用 `pageWrapper.getUniqueClickables()`，内部 `document.querySelectorAll('a, button, ...')` **只在顶层 document 上执行**，不遍历 `page.frames()` → iframe 里的 Swagger UI 元素不会出现在抽象页
- `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:101-136` 的 `clickElement` 虽然做了 `waitForNavigation({ timeout: 5000 })`，但 tab 切换不会触发顶层导航事件 → 这 5 秒等到超时才返回，顶层 URL 没变
- `addDiscoveredUrls()`（`@/home/coco/yurascanner/src/modules/main-module.js:338-381`）只把 `page.url()` 的结果记进 `[urls]` 文件 → Swagger 的 `/swagger-ui.html` 虽然在 iframe 里已经加载，但永远不会被记到 `[urls]` 里

于是从**模型视角看**，"研发工具 → swagger" 的点击链是完全正确的、每次点击也真的落地了，但页面表示永远不给正反馈，**任务无法收敛**。

##### 4.3.2.1 回应论文 CLICK x 机制的疑问

YuraScanner 论文 §III-C 对 `CLICK x` 执行过程的描述看起来已经处理了"新 tab"相关的复杂情况：

> ... fires a click event on that HTML element by invoking the click() function of the Puppeteer API. Anchors may have set the target attribute ... we override the target attribute and replace it with _self, which instructs the browser to reuse the current context.

一个自然的疑问是：既然论文承诺了 `_blank → _self` 重写，为什么 Swagger UI 任务里点击还是"没效果"？要回答这个问题，先把论文那段机制拆成两个彼此独立的步骤：

| 步骤 | 源码实现 | 触发条件 |
|---|---|---|
| **A. 触发 click 事件** | `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:118-127` `await element.click()` | 每次 `clickElement()` 必跑 |
| **B. `_blank → _self` 改写** | `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:105-113` 的 `if (el.tagName === 'A' && el.target === '_blank')` | **只在 `<a>` 明确带 `target="_blank"` 时触发** |

在本任务里，**A 步骤 6 次都成功执行（这正是 `LAST COMPLETED STEPS` 能累积 6 条记录的原因），B 步骤则整段被跳过**——因为 novel-plus 的菜单 `<a>` 根本没有 `target="_blank"`。模板证据 `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/templates/index.html:44-46`：

```html
<a class="J_menuItem" href="graph_echarts.html"
   th:href="${cmenu.attributes.url}">系统管理</a>
```

`target` 属性压根没写，浏览器默认值就是 `_self`，所以 B 步骤不触发也不需要触发——**论文那段机制该做的、能做的都已经做了**。

真正卡住任务的是 novel-plus 侧一个论文无法预见的实现模式。`@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/static/js/contabs.js:108-158` 给所有 `.J_menuItem` 注册了一个 jQuery click handler：

```js
function menuItem() {
    var dataUrl = $(this).attr('href'), ...;
    // 手工构造 iframe，append 到 .J_mainContent
    var str1 = '<iframe class="J_iframe" ... src="' + dataUrl + '" ...></iframe>';
    $('.J_mainContent').find('iframe.J_iframe').hide()
                       .parents('.J_mainContent').append(str1);
    // ...
    return false;      // ← 关键一行
}
$('.J_menuItem').on('click', menuItem);
```

jQuery 里 handler `return false` 等价于 `event.preventDefault() + event.stopPropagation()`。所以一次 `CLICK 4` 的完整时间线是：

1. **Puppeteer `element.click()` 成功触发** `<a id=4>swagger</a>` 上的点击事件（步骤 A 完成）
2. **jQuery handler 抢先执行**：读 `href="/swagger-ui.html"` 作为数据，`append` 一个 `<iframe src="/swagger-ui.html">` 到 `.J_mainContent`
3. **handler `return false` → `preventDefault`**：浏览器**放弃**对 `<a href>` 的默认导航——`window.location` 不会被赋值，`framenavigated` / `load` 事件都不会在顶层 frame 上发
4. **YuraScanner `waitForNavigation({ timeout: 5000 })` 等不到任何事件，空转到 5 秒超时才 resolve**
5. 下一轮 `sensors.updateAbstractPage()` 只扫顶层 DOM，**看不见 iframe 里刚加载的 Swagger UI 元素**
6. `page.url()` 返回同一个 `http://localhost:8088/`，`addDiscoveredUrls()` 不记录任何新 URL

**一句话结论**：论文的 `_blank → _self` 机制是针对"`<a target="_blank" href="...">` 让浏览器新开 tab"这个场景的防御性修补；novel-plus 的 swagger 链接既不带 `target="_blank"`、点击后也根本不走浏览器导航（jQuery handler + `return false` + 手工 `append` iframe 完全绕过了浏览器的跳转流程）。论文机制**在这里既没触发也不需要触发**，Puppeteer `element.click()` 确实调用了，但其所有 DOM 副作用都发生在 iframe 子树里——而 YuraScanner 的 Sensors 只认顶层 frame。这个辨析**同样适用于 §4.3.3 `View website information`**（也是一个 `J_menuItem`）。

#### 4.3.3 `View website information`（18 次 prompt / 2 次真实点击 / URL 从未改变）

- 入口：`@/home/coco/novel-plus后端/outputs.txt:14824` 首屏看到 `<a id=4>网站管理</a>` 展开后暴露 `<a id=5>网站信息</a>`、`<a id=6>小说推荐</a>`、`<a id=7>友情链接</a>`
- 模型两次成功点到 `<a id=5>网站信息</a>`，`LAST COMPLETED STEPS` 记录为（见 `@/home/coco/novel-plus后端/outputs.txt:15610-15612`）：

  ```
  CLICK 5 (<a id=5>网站信息</a>),
  CLICK 5 (<a id=5>网站信息</a>)
  ```

- 两次点击后 `CURRENT URL` 仍是 `http://localhost:8088/`，侧边栏形状几乎不变（只是 `<li>` 列表里多了一项折叠状态标记 `网站管理 网站信息 小说推荐 友情链接`）
- 模型把剩下 16 次 prompt 用来尝试不同的"证明跳转"路径：再点一次 `网站信息`、改点 `小说推荐`、`首页`、`STOP` …… 没有任何可被 Sensors 捕捉的变化，最终在 `@/home/coco/novel-plus后端/outputs.txt:15616` 放弃

**真实界面行为**：点击 `网站信息` 走 §4.3.2.1 辨析里的同一个 `J_menuItem` click handler：jQuery 读 `href="/novel/websiteInfo"` 作为 iframe 的 `src`，手工 `append` 到 `.J_mainContent`，`return false` 阻止顶层导航。iframe 里加载的确是 `/novel/websiteInfo` 页面（里面有 `<form id=websiteInfoForm action="/novel/websiteInfo/update">` 等真正的 XSS 攻击目标）——但和 §4.3.2 同理，顶层 URL 不变、iframe 子树不被 Sensors 抓取。

**模型的"错"在哪**：**没错**——它比 §4.3.2 还精准，两次击中正确入口；纯粹是 Sensors 的抽象表示没法证明"打开"已发生。这也是本轮**唯一一个 LLM 实际"做对了"，但被 Sensors 架构拖累的任务**。

#### 4.3.4 共同模式：iframe + tab 路由的视野盲区

上述两例揭示的**共同失效模式**只有一条：

**novel-plus（以及 ruoyi / vue-element-admin / AdminLTE 家族的多 tab 后台）把所有业务页面放进 iframe 子树，并通过 `#tab-N` 锚点切换可见 tab；顶层 URL 永远不变。YuraScanner 的 Sensors 只抓顶层 DOM，`addDiscoveredUrls()` 只看 `page.url()`，导致：**

1. **真正的 CRUD 页（在 iframe 里）永远不会出现在 abstract page** → LLM 看不到可以点的"新增"/"编辑"按钮
2. **`[urls]` 文件永远收不到新 URL** → 表面上 URL 覆盖率停留在浅爬阶段扒的 30 条静态 href
3. **LLM 失去"任务是否已完成"的判断依据** → 即便它正确点中了菜单入口，也会反复重点 / 换目标，最终撞 `maxInvalidSyntaxReplies`

这条问题**独立于** §4.1——哪怕 `parseAbstractAction` 的散文前缀容忍问题全修好，Swagger UI 和网站信息这两类任务仍然会卡在"点了但抽象不更新"。修复方向见 §5.4。

### 4.4 第四问题：Attack 阶段单表单反复打、浏览器会话耗尽 ★★★☆☆

- `attackForm` 会对同一个 form 依次跑 7 个 payload 模板；每个模板都 `navigateToForm` → `goto(containingUrl)` → `loginIfPossible()` → 注入 → 提交。登录成功后 `signupForm` 消失，2 s 等不到 selector 就抛 `TimeoutError`
- 反复 `goto(http://localhost:8088/)` + 登录中间过程 `abort cross-host navigation request to https://ghbtns.com/...`（GitHub 星标按钮被阻断），累积太多 promise race 后，Puppeteer 的 page context 被销毁
- 日志最后 60 行 `TargetCloseError: Protocol error (Runtime.evaluate): Session closed` 不断堆叠，说明这已经是"带着坏掉的浏览器继续硬打"

### 4.5 第五问题：MiniMax API 529 限流 ★★☆☆☆

10 次 `Error: 529 当前服务集群负载较高` / `API call timed out`。虽然 `maxApiRetries=6` 与 `initialRetryDelay=3000`（`@/home/coco/yurascanner/src/config.js:49-56`）的指数退避保证了最终拿到回复，但：

- 每次失败 + 退避会额外消耗 3 + 6 + 12 + ... 秒
- 在任务执行阶段每步一次 API，限流会显著拖慢整体节奏
- 不影响"正确性"，但影响"吞吐"

### 4.6 其他次要问题

- **跨域资源被阻断但反复触发**：`Abort cross-host navigation request to https://ghbtns.com/github-btn.html?...` 在日志里出现 **约 7000+ 次**，是 `@/home/coco/yurascanner/src/common-utils/page-wrapper.js` 的 `restrictNavigationToSameHost` 在正常工作；不是 bug，只是 novel-plus 登录页嵌入了大量 GitHub 星标按钮，会产生噪音

---

## 5. 改进建议（按优先级）

### 5.1 ★★★★★ 修复解析器兼容 MiniMax

最小侵入式改动，把 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction` 改成**从回复中抽取最后一条合法命令**（而不是要求整个字符串以 `click` 开头）。示意思路：

```js
// 用正则匹配 CLICK <id> / FILL & SUBMIT FORM <id> / STOP，取最后一条
const cmdRegex = /\b(STOP|CLICK\s+\d+|FILL\s*&\s*SUBMIT\s+FORM\s+\d+)\b/ig;
const matches = [...absAction.matchAll(cmdRegex)];
if (matches.length === 0) return false;
const cmd = matches[matches.length - 1][0].toUpperCase();
// 然后按原流程走 startsWith('CLICK' | 'FILL' | 'STOP')
```

或者在 `@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196` 的 `_sanitizeReply` 里直接把回复截断到最后一个 `CLICK N` / `STOP` / `FILL ...` 行。任一方案即可解锁 63% 被卡死的任务。

### 5.2 ★★★★ 强化 prompt 指令

在 `@/home/coco/yurascanner/src/prompt-templates/main-template.js`（未贴出）的 explanatory message 末尾加一条：

> **OUTPUT FORMAT**: Respond with ONE LINE ONLY. No reasoning, no explanation, no `<think>` tag, no markdown. Only `CLICK N`, `FILL & SUBMIT FORM N`, or `STOP`.

结合 5.1 的宽松解析器，双重兜底。

### 5.3 ★★★★ 提供手写任务文件绕过 autotask

用 `--taskfile <path>` 直接写针对 novel-plus 的深路径任务，例如：

```
Go to user list at /sys/user/
Add a new user
Edit the first user
Go to role list at /sys/role/
Add a new role
Go to novel list at /novel/book
Edit the first book
Submit the book comment form
...
```

跳过浅爬 + LLM 生成，直奔 CRUD 页面。这样发现的 form 至少应该有几十个（novel-plus 后台每个管理页都有新增/编辑模态框）。

### 5.4 ★★★★ 让 Sensors 感知 iframe 和 hash 路由（对应 §4.3）

novel-plus 这类 AdminLTE 后台的页面切换**不会让顶层 `window.location` 变化**，因此现有的 `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:updateAbstractPage()` 和 `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:collectDiscoveredUrls()` 抓不到子页。修复方向：

1. **跨 frame 抽象**：`updateAbstractPage()` 除了遍历 `page.$$('a,button,form,input,...')`，还要遍历 `page.frames()`，把每个 frame 的可点击元素汇总进同一个 actions-mapping（frame 归属信息作为元素属性，执行时先 `frame.click()`）
2. **hash 变更监听**：在 `page.evaluateOnNewDocument` 注入 `window.addEventListener('hashchange', ...)`，把 `#tab-N` 等 fragment 纳入 `discoveredUrls`，并把 "hash 改变 = 发生了一次有意义的导航" 作为 `completedStepsHistory` 的正面信号
3. **DOM mutation 信号**：对比点击前后 `document.body.innerText` 的 hash（或更粗粒度的 `mainContent.childElementCount`），若无变化则在 prompt 的 `LAST COMPLETED STEPS` 里显式标注 "(no visible DOM change)"，帮助 LLM 判断"再点一次也没意义"

成本：Sensors 改动中等量，但对 multi-tab SPA 类后台（novel-plus、ruoyi、vue-element-admin 家族）的覆盖率提升非常直接。

### 5.5 ★★★ 选用对格式更听话的模型

- 如果 MiniMax 可选 "M1"/"abab6.5-chat" 这类非推理型号，换掉 M2.7 的 `<think>` 推理倾向
- 或临时改用 Qwen2.5-Coder / GPT-4o / Claude 这类严格指令遵循的模型验证 YuraScanner 本身是否正常

### 5.6 ★★ 攻击阶段稳定性

- 在 `attack-module.js` 的 `navigateToForm` 前先判断登录表单是否属于"登录目标"（`containingUrl === '/login'` 且元素名含 `username/password`），若是则**跳过**，避免无意义的自打自脸
- `apiTimeout=90000` + `maxApiRetries=6`（`@/home/coco/yurascanner/src/config.js:49-63`）已经足够应对 MiniMax 529；无需改动

### 5.7 ★ 运维类小项

- novel-plus 前端登录页 GitHub 星标按钮建议在 dev 环境临时注释，减少日志噪音（非必须）

---

## 6. 结论

- **Autotask 任务生成**：🟡 广度 OK（覆盖 10 个业务域、54 条任务），但**动作粒度全是"打开 / 查看 / 进入"导航类**，没有一条真正的"增/改/提交/改状态"深层任务，从根上限制了 XSS 扫描能触达的表单数量（§3.1.2）
- **Task Execution 爬行**：❌ 两道独立的墙（彼此不包含，必须分别解决）：
  - §4.1 MiniMax 散文前缀触发 `startsWith('click')` 前缀检查失败 → 63% 任务撞 `Maximum invalid syntax`。本轮实测数据（§4.1.2）：Open personal profile / Open super admin panel 共 22 次 prompt 中 Puppeteer `click()` 实际调用 **0 次**——LLM 自以为点了其实一次都没点
  - §4.3 另一种独立失效：LLM 偶尔回复单行 `CLICK N` 通过了解析器，`element.click()` 真的调用了（Swagger UI 18 次 prompt / 6 次真点击，网站信息 18 / 2），但 novel-plus 的 iframe + `#tab-N` 路由让顶层 `CURRENT URL` / 抽象页几乎不变，模型判不出"是否已达成" → 反复重点 / 最终倒在 `maxInvalidSyntaxReplies`
- **URL / 表单覆盖率**：❌ `[urls]` 36 条全部来自 autotask 阶段 DOM 扒取，**爬行阶段贡献 = 0**；`[forms]` 只有登录页一个 `signupForm`，novel-plus 后台实际 ≥30 个管理表单本轮**全部未被发现**
- **XSS 漏洞检测**：❌ 唯一攻击目标是登录表单，注入无回显、浏览器 session 最终崩溃，未发现任何漏洞
- **端到端评价**：本轮扫描**未能对 novel-plus 后端形成任何有效的安全评估**。问题不在 novel-plus 本身（攻击面从未被真正触达），而是三个独立瓶颈叠加：
  1. **Actuator 前缀检查 × MiniMax 推理型输出**（§4.1 → 修法 §5.1）——**最容易修，收益最大**
  2. **Autotask depth=1 × novel-plus 多级菜单**（§3.1.3 → 修法 §5.3，手写 taskfile）
  3. **Sensors 不跨 frame、不感知 hash**（§4.3 → 修法 §5.4，对 AdminLTE / ruoyi 家族通用）

  只要先做 §5.1 + §5.3 这两步低成本改动（各一小时工作量），预期就能让本轮命令在 novel-plus 上恢复到论文中报告的水平（GPT-4 基准）；§5.4 的 Sensors 跨 frame 改造是中期投入，做完之后 YuraScanner 对中国后台管理系统的覆盖率会有质变。

---

## 附录 A：关键证据索引

| 说明                         | 路径:行号                                                    |
| ---------------------------- | ------------------------------------------------------------ |
| Autotask 浅爬起点            | `@/home/coco/novel-plus后端/outputs.txt:28-55`               |
| 首批 LLM 生成任务            | `@/home/coco/novel-plus后端/outputs.txt:96-114`              |
| MiniMax 529 限流             | `@/home/coco/novel-plus后端/outputs.txt:91-95`               |
| Invalid syntax 强制跳过示例  | `@/home/coco/novel-plus后端/outputs.txt:1010`                |
| Max steps 示例               | `@/home/coco/novel-plus后端/outputs.txt:5215,6040,7010,18937` |
| Crawling 结束 / Attack 开始  | `@/home/coco/novel-plus后端/outputs.txt:26783-26785`         |
| Login form 重复攻击模式      | `@/home/coco/novel-plus后端/outputs.txt:27099-27220`         |
| Session closed 级联错误      | `@/home/coco/novel-plus后端/outputs.txt:27205-27254`         |
| 运行结束时间戳               | `@/home/coco/novel-plus后端/outputs.txt:27255-27256`         |
| MiniMax 典型散文+CLICK 回复  | `@/home/coco/novel-plus后端/chat-histories/[main] 2026-04-16T09:51:23.581Z.md:185-227` |
| 解析器严格前缀检查           | `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42-48` |
| 只剥 `<think>` 的 sanitize   | `@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196`   |
| `maxInvalidSyntaxReplies=10` | `@/home/coco/yurascanner/src/config.js:77`                   |
| `maxStepsPerTask=15`         | `@/home/coco/yurascanner/src/config.js:70`                   |
| Attack payload 模板          | `@/home/coco/yurascanner/src/modules/attack-module.js:257-268` |
| 发现的 URL 全部              | `@/home/coco/novel-plus后端/[urls] 2026-04-16T09:51:23.573Z:1-36` |
| 发现的 Form 全部             | `@/home/coco/novel-plus后端/[forms] 2026-04-16T09:51:23.573Z:1-2` |
| §4.1.3 Open personal profile 零点击 | `@/home/coco/novel-plus后端/chat-histories/[main] 2026-04-16T09:51:23.581Z.md:10843-11192`；`@/home/coco/novel-plus后端/outputs.txt:7290-7749` |
| §3.1.2 Open super admin panel 臆造 | `@/home/coco/novel-plus后端/outputs.txt:8086-8577` |
| §4.3.2 Swagger UI 6 次真点击  | `@/home/coco/novel-plus后端/outputs.txt:12934-13729`；干净 `CLICK 4` 样本 `@/home/coco/novel-plus后端/outputs.txt:12938-12939` |
| §4.3.3 网站信息 2 次真点击    | `@/home/coco/novel-plus后端/outputs.txt:14824-15615`         |
| Sensors 顶层抓取只管 document   | `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:14-38` |
| `clickElement` 的 \_blank→\_self 重写 | `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:101-136` |
| main-module “execution failed” 提示  | `@/home/coco/yurascanner/src/modules/main-module.js:269-278` |
| novel-plus 侧边栏 `J_menuItem` 模板 | `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/templates/index.html:44-46` |
| novel-plus `menuItem()` handler / `return false` | `@/home/coco/cve/novel-plus/novel-plus/novel-admin/src/main/resources/static/js/contabs.js:108-158` |
| hash 锚点 URL 证据           | `@/home/coco/novel-plus后端/[urls] 2026-04-16T09:51:23.573Z:27-35` |

## 附录 B：任务执行步数分布

源数据：`@/home/coco/novel-plus后端/task_execution_log.csv`。

```
steps  count
    0      8
    1     24
    2      9
    3      2
    5      1
    6      2
    7      1
    8      1
   10      1
   11      1
   15      4
总计      54
```

`steps=15` 的 4 条：任务 7 (`Open news management`)、9 (`Open writer management`)、10 (`Open novel management`)、37 (`View news list`)——这些是**侧边栏菜单下钻方向正确、但因为每一步都夹带散文前缀，多次重试才偶然跑出一次合法 `CLICK`**，最终耗尽 15 步的半成功案例，也是整轮唯一接近"可用覆盖"的任务。