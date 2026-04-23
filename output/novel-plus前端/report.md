# YuraScanner × novel-plus 前端（novel-front） 扫描运行分析报告

> 目标：评估 YuraScanner（NDSS 2025）在 **novel-plus 读者前端 `novel-front`** 上使用 **MiniMax-M2.7** 作为 LLM 后端时的端到端扫描效果。
> 运行时间：`2026-04-19 10:08:39 UTC` 起，总耗时 **01:50:56**（未触发 `-t 120` 超时）。
> 本报告与 `@/home/coco/novel-plus后端/report.md`（针对 `novel-admin` 后台的扫描分析）对照阅读。

---

## 0. 执行摘要（TL;DR）

### 0.1 关键数字

| 指标                                                             |                             实际结果 | 评价                                     |
| ---------------------------------------------------------------- | -----------------------------------: | ---------------------------------------- |
| 总运行时长                                                       |                       1 h 50 min 56 s | 未触发 `-t 120` 超时                     |
| Autotask 生成任务数                                              |                          **86** 条  | 🟢 广度明显优于后端（+59%）              |
| 实际"进/填/提交"深度动作                                         |                           **少数**   | 🟡 登录 / 注册 form 被真实填过；评论只点到按钮 |
| 爬行阶段 API prompt 次数                                         | **739** 次（均摊 8.6/任务）          | 🟡 比后端的 570/54=10.5 略好             |
| `Maximum invalid syntax reached` 事件                            |                         **54** 次    | 🔴 63% 任务被 kill（与后端完全一致）    |
| `Maximum steps reached` 事件                                     |                          **2** 次    | 🟢 `Log in` / `开始阅读` 撞到 15 步上限  |
| 爬行阶段发现的 URL                                               | **108** 条（≈74 条来自真实点击）     | 🟢 比后端真正"走过"了多条小说 / 章节路径 |
| 发现的表单 `[forms]`                                             | **26** 行（登录 / 注册 form 的变体） | 🔴 几乎全是同一个 `form1`，非登录类 0 条 |
| Attack 阶段攻击 form 数                                          |                         **26** 个    | 🔴 实际只围绕 3 种认证页结构反复注入     |
| 注入 payload 总数                                                |           ≈ **26 × 13 = 338** 次     | 🔴 全命中登录页，服务端不回显            |
| 报告的 XSS 漏洞                                                  |                          **0** 条    | 🔴 没有成功                              |

### 0.2 三条独立根因（与后端报告交叉引用）

1. **§4.1 解析器入口：`parseAbstractAction.startsWith('click'/'fill')` × MiniMax-M2.7 散文前缀** ★★★★★
   与后端 `@/home/coco/novel-plus后端/report.md:26` 完全相同的根因。MiniMax-M2.7 在 `<think>` 之外还会写 "I notice that... CLICK 9" 的散文首段，`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 的 `absAction.toLowerCase().startsWith('click')` 一刀切判定无效。**实测**：54/86 ≈ 63% 的任务因此被强制终止，数字与后端完全一致——**这是 MiniMax+YuraScanner 组合的系统性问题，与站点无关**。

2. **§4.2.1 未提供凭据 + 注册其实是图形验证码，不是短信验证码** ★★★★
   **一句话**：这次运行一开始就没给 `-u` / `-p`，所以 YuraScanner 的登录模块根本没启用；后面 LLM 虽然自己尝试了几组账号密码，但既没真实账号，也没走对登录方式。
   - `outputs.txt:10-11` 开头连打两行 `[INFO] Login module is disabled`
   - LLM 在 `Log in` 任务里反复点 `登录`、填 `13800138000 / password123`、关掉告警，最后仍然停在登录页（详见 §4.2.1）
   - 所有需要登录态的后续任务（收藏、书架、发表评论、提交评论、`View reading history` 等）都会被重定向回 `/user/login.html?originUrl=...`
   - **更正旧结论**：注册页不是短信验证码流，而是**图形验证码 `velCode`**。服务端会把 `/file/getVerify` 生成的验证码按 `RANDOM_CODE_KEY + ":" + IP` 存 Redis，再在 `UserController.register()` 中校验
   - **另外**：基础 `novel_plus.sql` 其实已经内置了多个可直接复跑的测试账号，例如 `13560421324 / 123456`，并不需要临时捏造新账号

3. **§4.2.2 novel-front 的真实登录是“点按钮 -> JS 发 AJAX”，不是“提交 form”** ★★★★
   **一句话**：YuraScanner 把 novel-front 的登录页当成了一个可以直接 `submit` 的普通表单；但这个站点真正的登录流程是 **点 `登录` 按钮 -> 前端 JS 调 `POST /user/login` -> 写 `Authorization` cookie**。所以它看起来像“已经提交表单”，实际上只是把登录页重新打开了一次。
   - **URL 错位**：form 的 `action` 指向 `/user/login.html`（页面），真正处理登录的是 `POST /user/login`（API）
   - **字段名错位**：form 里叫 `txtUName` / `txtPassword`，接口真正接收的是 `username` / `password`
   - **交互方式错位**：登录按钮是 `<input type="button">`，必须点 `#btnLogin` 才会触发 jQuery `$.ajax`；直接 `form.submit()` 不会执行这段 JS
   - **模板切换的附带影响**：autotask 浅爬阶段还点到了 `/?to=mobile`，`NovelFilter` 会把这次会话的模板结果缓存为**手机站模板** 24 h。它不会改变根因，但会让失败表现更明显：日志里会大量出现 `/user/login.html?bookId=&txtUName=...&txtPassword=...` 这种“像提交成功、其实只是原地刷新”的 URL

4. **§4.2.3 autotask 把 LLM 的反问当任务入队** ★★★
   任务 67 / 69 / 70 的字面内容竟然是 `"Please provide the list of button labels."` 和 `"No button labels provided. Please provide the list of button labels."`——这是 MiniMax 的反问回复被 `@/home/coco/yurascanner/src/modules/tasks-module.js:#parseReply` 当成任务行吞下。
   **真实触发条件**不是"label 列表为空"，而是 **label 列表里只有 1 个元素、且该元素是装饰性文本**（如 `* 示例作者04 著` = "由示例作者04 著"这种书籍署名锚文本）。MiniMax-M2.7 在 `<think>` 里主观判定"这看起来不像真正的按钮标签"，反推出"用户一定是忘了把列表粘进来"，于是反问（见 `@/home/coco/novel-plus前端/chat-histories/[tasks] 2026-04-19T10:08:39.112Z.md:805`：*"We have not been given the list of button labels. The user says '* 示例作者04 著' at the end. Possibly they omitted the list accidentally?"*）。作为对照，单 label 但文本像按钮的情况（`* 新闻公告`，`@/home/coco/novel-plus前端/chat-histories/[tasks] 2026-04-19T10:08:39.112Z.md:872`）就正常生成了 `View news and announcements`（任务 68）。

### 0.3 优先修复建议（按 ROI 排序）

| 优先级 | 动作                                                                                                 | 预计工作量 | 解锁效果                                 |
| ------ | ---------------------------------------------------------------------------------------------------- | ---------: | ---------------------------------------- |
| ★★★★★  | **§5.1** 把 `parseAbstractAction` 的 `startsWith` 改为 **正则从回复末尾抽取最后一条合法命令**         |        1 h | 直接救回 54 条被强制终止的任务（63% ↑）  |
| ★★★★   | **§5.2** 直接用基础 `novel_plus.sql` 里已有的测试账号（如 `13560421324/123456`）通过 `-u`/`-p` 传入 |     1 min | 解锁书架 / 阅读历史 / 反馈等登录态路径，并为评论任务去掉前置登录墙 |
| ★★★★   | **§5.3** `LoginModule.loginIfPossible()` 在 `submit` 前优先 **click `#btnLogin` 类按钮**，或改走直接 HTTP POST `/user/login` 预置 JWT cookie |        1 h | 同时惠及 shiyi-blog 等 SPA 目标          |
| ★★★    | **§5.4** `tasks-module.js` 过滤装饰性 1-label 场景（含中文署名文本 `XX 著` 等）+ 兜底识别 LLM 反问回复 |     15 min | 消除任务 67 / 69 / 70 这类垃圾任务       |
| ★★★    | **§5.5** 在 prompt 末尾追加 `"Respond with ONE LINE ONLY"` 兜底，减少 MiniMax 的散文前缀            |     10 min | 与 §5.1 叠加后可再降 10%+ 无效回复       |

**端到端评价**：本轮扫描**依然没有在 novel-plus 前端上产出任何 XSS 漏洞报告**。与后端那次的"攻击面从未被触达"相比，**前端这次真正被填过的标准 form 主要只有登录 / 注册两类**；评论任务虽然多次走到 `发表评论` / `发表` 按钮附近，但始终没把文本写进 `textarea#txtComment`。真正的漏洞写入链条仍未闭合：
- 登录 / 注册缺少有效账号 / 绕过验证码 → 服务端不会把 payload 写进数据库；
- 评论任务先撞未登录重定向；并且即使登录成功，当前 YuraScanner 也只会给 LLM 暴露 clickables 和 `<form>`，不会对 form 外的 `textarea` 发出可输入动作；
- 核心瓶颈还是 §4.1 的解析器入口——哪怕解决了登录，63% 任务仍会在"Based on... CLICK N"前缀下被 kill。

做完 §5.1 + §5.2 后，前端扫描至少能稳定命中反馈页 `form#Form1`、书架 / 阅读历史等登录态页面；若要真正闭环评论提交，还要额外让 Sensors / Actuators 支持 `textarea#txtComment` 这类非 `<form>` 输入控件。

---

## 1. 我做了什么

### 1.1 被测目标

- 项目：`novel-plus` 的读者前端 `novel-front`（小说精品屋），源码位于 `@/home/coco/cve/novel-plus/novel-plus/novel-front`
- 前端监听端口：**`http://localhost:8083/`**
- 页面特点：
  - **多页面 SSR**（非 SPA）：首页、排行榜、分类、小说详情、章节内容、作者页、评论、登录、注册、充值、反馈、作家专区、新闻详情 等
  - **登录机制（简化理解）**：`/user/login.html` 只负责把登录页显示出来；真正登录是在点下 `#btnLogin` 后，由前端 JS 去调 `POST /user/login`，拿到 JWT 再写入 `Authorization` cookie。因此“页面上有 form”不等于“直接 submit form 就能登录”
  - **登录字段 / 密码存储**：页面字段是 `txtUName` / `txtPassword`，接口真正接收的是 `username` / `password`；数据库里密码用 MD5（非 bcrypt）
  - **电脑站 / 手机站切换**：`NovelFilter` 会根据 `?to=pc|mobile` 或 User-Agent 决定模板，并把结果按 `userMark` 缓存 24 h。autotask 一旦点到 footer 的 `/?to=mobile`，同一会话后续页面几乎都会变成移动模板（见 §4.2.2）
  - **注册验证码**：图形验证码 `velCode`，从 `/file/getVerify` 拉取，服务端在 Redis `RANDOM_CODE_KEY + ":" + IP` 对比（**无短信流程**）
  - **数据库内容**：当前环境已通过 `doc/sql/20260419.sql` 导入 4 本示例小说（`900000000001~004`）、4 位示例作者、3 章每本、5 条示例评论，足以让首页和排行榜不再是空的；基础 `novel_plus.sql` 的 `user` 表里有 9 个测试账号（见 `@/home/coco/cve/novel-plus/novel-plus/doc/sql/novel_plus.sql:2375-2395`）
- 未提供登录凭据：运行时没传 `-u`/`-p`；后文 §6.2 给出复跑时可直接用的已有账号 `username=13560421324, password=123456`

### 1.2 扫描器与命令

使用本地 `@/home/coco/yurascanner` 源码版本（已按后端报告 §1.4 的方式对 MiniMax 做过一轮补丁），执行：

```bash
yurascanner http://localhost:8083/ \
  --autotask --headless --screenshot -t 120 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
  2>&1 | tee outputs.txt
```

参数含义（参考 `@/home/coco/yurascanner/src/main.js:12-36`）：

- **`--autotask`**：让 LLM 根据每页可点击元素文本动态生成任务清单（不是从 `--taskfile` 读固定列表）
- **`--headless`**：Puppeteer 无窗口模式
- **`--screenshot`**：每一步截图
- **`-t 120`**：最长运行 120 分钟（实际 1 h 50 min 56 s 自然结束）
- **`-m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1`**：接入 MiniMax 官方 OpenAI 兼容端点

与后端命令的关键差异（见 `@/home/coco/novel-plus后端/report.md:61-64`）：

| 维度                 | 后端运行                                  | 本轮前端运行                             |
| -------------------- | ----------------------------------------- | ---------------------------------------- |
| 目标 URL             | `http://localhost:8088/`（novel-admin）   | `http://localhost:8083/`（novel-front）  |
| 凭据 `-u` / `-p`     | `-u 'admin' -p 'admin'`（有效）           | **未提供**                               |
| 超时 `-t`            | `240` 分钟                                | `120` 分钟                               |
| 其它参数             | 完全一致                                  | 完全一致                                 |

### 1.3 YuraScanner 工作流回顾

（与后端报告 §1.3 一致，这里简述）

1. **Task Extraction**——浅爬 1 层，把每页可点击元素文本交给 LLM 生成任务清单
2. **Task Execution / Crawling**——对每个任务反复问 LLM "CLICK id / FILL & SUBMIT FORM id / STOP"，最多 15 步（`@/home/coco/yurascanner/src/config.js:70`）
3. **Attack**——对爬行期间收集到的每个 `<form>` 注入 7 种 XSS payload 模板并检测回显（`@/home/coco/yurascanner/src/modules/attack-module.js:257-268`）

### 1.4 本轮扫描与后端扫描相比**未做**的源码补丁

- 后端扫描时对 `yurascanner` 做的 MiniMax 兼容补丁（见 `@/home/coco/novel-plus后端/report.md:83-168`）**已经沉淀在源码中**，本轮前端扫描**继承**全部补丁：
  - `llm-bridge.js` 的 `<think>` 剥离、`baseURL` 切换、`MINIMAX_API_KEY` 回退、数组型 content 兼容
  - `tasks-template.js` 的"禁止 markdown / 分类标题"提示词
  - `tasks-module.js` 的 bullet / 序号 / 代码围栏清洗
  - `config.js` 的 `apiTimeout = 90000`、`maxApiRetries = 6`
- 但**解析器入口**（`actuators.js:42` 的 `startsWith`）**没有改**——这一点直接复制了后端的失败模式，本轮前端再次命中

---

## 2. 运行时间线与产物

| 阶段                            | 起讫（相对）         | 用时          |
| ------------------------------- | -------------------- | ------------- |
| Autotask 浅爬 + 初始任务生成    | 00:00:00 ~ 00:11:39  | ~11 min 39 s  |
| Crawling phase（86 条任务执行） | 00:11:39 ~ 01:44:52  | ~1 h 33 min   |
| Attack phase（XSS 注入）        | 01:44:52 ~ 01:50:56  | ~6 min 4 s    |
| **总计**                        | —                    | **01:50:56**  |

阶段标志：
- Crawling 起：`@/home/coco/novel-plus前端/outputs.txt:456` 第一条 `CURRENT TASK: Log in`
- Crawling 结束：`@/home/coco/novel-plus前端/outputs.txt:28031` `[INFO] Crawling phase finished!`
- Attack 起：`@/home/coco/novel-plus前端/outputs.txt:28032` `[INFO] Starting attack phase!`
- Attack 结束：`@/home/coco/novel-plus前端/outputs.txt:29595` `[INFO] Attack phase finished!`

产物统计：

| 产物                           | 路径                                                                              | 内容                   |
| ------------------------------ | --------------------------------------------------------------------------------- | ---------------------- |
| 终端日志                       | `@/home/coco/novel-plus前端/outputs.txt`                                          | 29 596 行 / 约 982 KB  |
| 任务生成日志                   | `@/home/coco/novel-plus前端/task_generation_log.csv`                              | 86 条任务              |
| 任务执行日志                   | `@/home/coco/novel-plus前端/task_execution_log.csv`                               | 86 条，含 steps 字段   |
| 发现 URL                       | `@/home/coco/novel-plus前端/[urls] 2026-04-19T10:08:39.110Z`                      | 108 行                 |
| 发现表单                       | `@/home/coco/novel-plus前端/[forms] 2026-04-19T10:08:39.110Z`                     | **26** 行（都是 form1）|
| 截图                           | `@/home/coco/novel-plus前端/screenshots/2026-04-19T10:08:39.105Z/`                | 197 张                 |
| LLM 主对话存档                 | `@/home/coco/novel-plus前端/chat-histories/[main] 2026-04-19T10:08:39.115Z.md`    | ~1 MB                  |
| Tasks 子对话                   | `@/home/coco/novel-plus前端/chat-histories/[tasks] 2026-04-19T10:08:39.112Z.md`   | 1 116 行               |
| Forms 子对话                   | `@/home/coco/novel-plus前端/chat-histories/[form] 2026-04-19T10:08:39.114Z.md`    | 552 行                 |

---

## 3. 每阶段运行效果

### 3.1 任务抽取阶段（效果：**广度很好，深度被登录墙阻断**）

#### 3.1.1 基础结论

- YuraScanner 初始浅爬了 **32 + 条起始可点击元素**（`outputs.txt:12-52` 的 `getting ready to click through [...]`）
- 初始 + 扩展共生成 **86 条任务**（`task_generation_log.csv` 86 行），明显多于后端的 54 条，原因是前端 SSR 多页面在浅爬 1 层内就能扒出更多独立页面
- 任务生成分 5 个批次（时间戳单调递增）：

| 时间（elapsedTime）| 批次任务数 | 典型任务                                                                 |
| ------------------ | ---------: | ------------------------------------------------------------------------ |
| `00:01:08`         |         13 | `Log in`, `Register`, `Go to homepage`, `View ranking list`, ...         |
| `00:01:27`         |          1 | `Log in`（进入登录页后浅爬再次命中）                                     |
| `00:05:47`         |         16 | `Read novel 长夜航路`, `Read Chapter 3 长街晚风`, `View author 示例作者03`, ... |
| `00:06:27`         |         24 | `选择男频`, `按字数筛选 30-50万字`, `按更新时间排序`, `翻到下一页`, ... |
| `00:06:46`         |          4 | `Open the click ranking page`, `Open the new books ranking page`, ...    |
| `00:07:28`         |          9 | `进入小说精品屋`, `开始阅读`, `加入书架`, `发表评论`, `提交评论`, ... |
| `00:07:54`         |          1 | `Please provide the list of button labels.`（垃圾任务，见 §4.2.3）       |
| `00:08:10`         |          1 | `View news and announcements`                                            |
| `00:08:26`         |          1 | `Please provide the list of button labels.`（垃圾任务）                  |
| `00:08:42`         |          1 | `No button labels provided. Please provide the list of button labels.`   |
| `00:11:19`         |         15 | `Browse fantasy novels`, `Switch to mobile site`, `View reading history`, ... |

- 整个浅爬阶段只因 `401/529/timeout` 触发了 **6 次** API 错误（`outputs.txt` `grep 'API error|API call timed out|529'` 共 6 条），指数退避都恢复了

#### 3.1.2 和后端相比：深度动作**涌现了一些**

后端扫描在任务生成阶段最明显的缺陷是 **0 条"增/改/提交"类任务**（见 `@/home/coco/novel-plus后端/report.md:207-233` 的表格）。本轮前端好了不少——因为小说详情页、章节页和个人中心入口里，确实出现了"发表评论 / 加入书架 / 提交评论 / 反馈"这类更接近真实用户动作的标签：

| 深度动作类型           | 代表任务                                     | 任务号（`task_execution_log.csv`） |
| ---------------------- | -------------------------------------------- | ---------------------------------- |
| 登录 / 注册（身份写入）| `Log in`, `Register a new account`, `Register now` | 0, 1, 2, 13                        |
| 阅读 / 书架 / 阅读记录 | `开始阅读`, `加入书架`, `View my bookshelf`, `View reading history` | 5, 61, 62, 83                      |
| 评论类（JS 文本框入口）| `发表评论`, `提交评论`, `查看全部评论`     | 64, 65, 66                         |
| 反馈 / 充值            | `Submit feedback`, `Recharge account`        | 8, 11                              |
| 搜索                   | `Search for novels`                          | 80                                 |

这些任务本应把扫描推进到更深的读者功能页；其中真正具备文本写入潜力的主要是反馈和评论。但爬行阶段大部分都因 §4.1 / §4.2.1 的原因没走到可稳定输入的那一步。具体分析见 §3.2 和 §4。

#### 3.1.3 副作用：**单-装饰性-label → LLM 反问 → 反问被当任务**

**更正**：我最初以为是 "空 labels 列表" 触发，但核对 `@/home/coco/novel-plus前端/chat-histories/[tasks] 2026-04-19T10:08:39.112Z.md:786-948` 后发现 labels 列表**不是空**，每次都含**恰好 1 个** label。关键差别在于这个 label 是否"像按钮"——

| 任务 # | 传给 LLM 的 label（唯一一行） | MiniMax 的判断                             | LLM 输出                                               | 是否被当任务入队 |
| -----: | ------------------------------ | ------------------------------------------- | ------------------------------------------------------ | ---------------- |
|     67 | `* 示例作者04 著`              | "署名文本，不像按钮标签" → 认定列表缺失   | `Please provide the list of button labels.`            | ❌ 被入队         |
|     68 | `* 新闻公告`                   | "这明显是一个按钮"                         | `View news and announcements`                          | ✅ 正常入队       |
|     69 | `* 示例作者01 著`              | 同 67                                       | `Please provide the list of button labels.`            | ❌ 被入队         |
|     70 | `* 示例作者02 著`              | 同 67                                       | `No button labels provided. Please provide the list...`| ❌ 被入队         |

三次失败的 think 块都包含相似推理，例如任务 67（`@/home/coco/novel-plus前端/chat-histories/[tasks] 2026-04-19T10:08:39.112Z.md:805-807`）：

> *"We have not been given the list of button labels. The user says '* 示例作者04 著' at the end. Possibly they omitted the list accidentally? ... Or perhaps they meant that the button labels are omitted and we need to respond that we need the list."*

MiniMax-M2.7 在看到**单个、且语义更像"xxx 著"这类书籍元数据**的 label 时，倾向于认定 prompt 不完整并反问。`@/home/coco/yurascanner/src/modules/tasks-module.js` 的 `#parseReply` 随后把这行反问当作任务行入队。任务 67 / 69 / 70 因此诞生：

```
67;Please provide the list of button labels.;01:27:32;01:27:45;00:00:13;0
69;Please provide the list of button labels.;01:28:49;01:30:07;00:01:17;0
70;No button labels provided. Please provide the list of button labels.;01:30:08;01:31:04;00:00:55;0
```

每条依然消耗了 13~77 s 的 API + 浏览器时间，但 `steps=0` 因为一上来就 STOP 或 invalid-syntax。属于**浪费**。

**上游原因**：novel-front 小说详情页 / 首页卡片中，作者署名锚文本的 HTML 形如 `<a href="/book/book_ranking.html?keyword=示例作者04">示例作者04 著</a>`——它是合法的 `<a>` 元素。`performAutotaskCrawl()` 点完这个锚点跳到作者检索结果页，再做一次浅爬时该页上几乎没有新的可点击文本（只有那本书的条目链接），就只把当前页这条"署名"文本当作 label 发给了 LLM。详见 §4.2.3。

### 3.2 任务执行 / 爬行阶段（效果：**比后端略好，但仍被同一解析器 bug 拖垮**）

#### 3.2.1 steps 分布（对比后端）

按 `@/home/coco/novel-plus前端/task_execution_log.csv` 最后一列（steps）统计，对比后端同字段（见 `@/home/coco/novel-plus后端/report.md:259-265`）：

| steps         | 前端任务数 | 后端任务数 | 含义                                                     |
| ------------: | ---------: | ---------: | -------------------------------------------------------- |
| **0**         |     **45** |          8 | 首次回复即 STOP / 立即判定为无法完成                     |
| **1**         |         25 |         24 | 只走了 1 步（第 2 步就被 invalid-syntax 截断）           |
| **2**         |          9 |          9 | 走了 2 步                                                |
| 3             |          2 |          2 |                                                          |
| 4             |          1 |          0 |                                                          |
| 5             |          2 |          1 |                                                          |
| **15（上限）**|      **2** |      **4** | 撞到 `maxStepsPerTask=15` 上限                           |
| **合计**      |     **86** |     **48** |                                                          |

关键结论：
- **45 条任务 steps=0**（52%）：绝大多数是任务 30-55 的"选择男频 / 选择玄幻奇幻 / 按字数筛选 / 按更新时间排序"这类**过滤器 toggle**。LLM 第一步看到目标 URL（`book_ranking.html?catId=X&sort=Y`）其实已经就位（autotask 在 `[urls]` 扒到了带参 URL 并把浏览器直接 navigate 过去），于是合理地回复 `STOP`——steps=0 这里是**正确行为**，不是失败。
- **撞 15 步上限的 2 条**：
  - `Task 0: Log in` → 反复 `登录` → `确定` → `FILL` → `登录` → ... 15 步后放弃（见 §4.2.1 / §4.2.2）
  - `Task 61: 开始阅读` → 从首页导航进小说详情再进章节正文，点 `下一章` / `目录` / `章节列表` 反复跳转共 15 步，最后被 `maxStepsPerTask` 截断——这一条其实是**爬行路径最深**的一次
- **invalid-syntax 事件 54 次**（`outputs.txt` `grep 'Maximum number of replies with invalid syntax reached'` 共 54 行）：这是**本轮 CPU 和 API 配额的最大黑洞**

#### 3.2.2 URL 覆盖：比后端真正"走出去"过

`[urls]` 文件有 **108 行**，大致分三段（见 `@/home/coco/novel-plus前端/[urls] 2026-04-19T10:08:39.110Z`）：

| 时间戳        | 行数   | 来源                                                                                           |
| ------------- | -----: | ---------------------------------------------------------------------------------------------- |
| `00:11:39`    | **34** | autotask 浅爬结束时从首页 DOM 扒出的 `<a href>`（含排行榜 × 分类 × 7、状态 × 7、排序 × 7）      |
| `00:11:43 ~ 01:10:05` | **33** | 爬行阶段**真实**点击导航到的 URL：`/book/900000000001.html`、`/book/900000000003/900000100031.html`（章节）、`/book/book_ranking.html?catId=1&sort=last_index_update_time#top` 等 |
| `01:18:10 ~ 01:44:19` | **41** | 新小说详情页 `book_ranking.html?catId=X` 一级爬出的子页面，再加上 `/user/login.html?originUrl=...` 被迫重定向回登录页 |

和后端 `@/home/coco/novel-plus后端/report.md:280-286` 的 **"36 条 URL 里只有 1 条来自真实点击"** 相比，本轮前端 **108 条里 ≈ 74 条是浏览器实际打开过的真实 URL**——这是**明显的改善**。原因：

1. **novel-front 没有 iframe 包壳**：首页点 `<a href="/book/900000000001.html">` 直接变成顶层 `page.url()` 的跳转，`@/home/coco/yurascanner/src/modules/main-module.js:338-381` 的 `addDiscoveredUrls()` 可以持续捕获
2. **排行榜筛选是纯 GET 查询**：`book_ranking.html?catId=X&sort=Y&bookStatus=Z` 这种 URL，autotask 浅爬就能扒出所有组合；爬行阶段不管 LLM 点哪个 filter 按钮都能靠直接 navigate 命中
3. **章节页是二级路径**：`/book/900000000003/900000100031.html` 这种形如 `{bookId}/{chapterId}` 的路径被 LLM 通过点击"第 3 章 ..."命名的 `<a>` 真实访问，`[urls]:57-59` 记录了跳转过程

### 3.3 漏洞检测阶段（效果：**几乎为零，被登录墙卡死**）

- **攻击 form 数：26 条**——但 `[forms]` 文件里 26 行去重后只剩 **3 种真实表单结构**：
  - 21 条：`form1 / action="" / method=get / elemNames=["","","","bookId","txtPassword","txtUName"]` ← **登录页 form**，被点击 trace 的差异（`click /html/body/div/div[2]/div/div[2]/a` vs `click /html/body/div[4]/div/div/ul/li/a` 等）区分成 21 个不同 key
  - 2 条：`form1 / action="" / method=get / elemNames=["","","bookId","txtPassword","txtUName","txtUName"]` ← **注册页 form**（多了一个 `txtUName` 顶替的验证码字段）
  - 1 条：`form1 / action="./login.html" / method=post / elemNames=["","btnLogin","txtPassword","txtUName"]` ← 这一条是**真正的登录 form**（POST + 有 `btnLogin` 元素名），出现在任务 61 `开始阅读` 被跳到 `/user/login.html?originUrl=/book/900000000003.html` 时 YuraScanner 才抓到
  - 其余 2 条只是带 `originUrl=...` 的登录页变体，本质仍属于上述登录结构
- **payload 注入：26 个 form × (7 安全 + 6 aggressive) ≈ 338 次** `Injected payload ...`（`outputs.txt` grep `'Injected payload'` 几乎占尾段 1 500 行）
- **`Found vulnerability:` / `successful xss` 关键字：0 条**
- 攻击实际是**自己打自己**：
  - attack phase 只打到了登录 / 注册；反馈页 `form#Form1` 因登录墙没有被收集到，评论区 `textarea#txtComment` 又不在 `<form>` 里，天然不会进入 `discoveredForms`
  - 充值页 `#payform` 即便到达，也主要是金额选择 + hidden `payAmount`，更像支付状态流，不是文本型 XSS 主宿主
  - 服务端收到 `<script>xss(...)</script>` 这类 payload 时，只会把它当成登录 / 注册字段校验失败，直接 400 / 重定向，不会把 payload 渲染回 DOM
  - `@/home/coco/yurascanner/src/modules/attack-module.js:193-239` 的 `inspectAttack()` 要求 payload 在 response HTML 里出现 → 本轮全部命中率为 0

`@/home/coco/novel-plus前端/outputs.txt:28031-29595` 大段都是这种"打在登录表单、没回显、继续下一 payload"的循环，直到 `[INFO] Attack phase finished! (Total elapsed time: 01:50:56)` 结束。

---

## 4. 效果不理想的根因分析

### 4.1 头号问题：与后端完全一致——MiniMax-M2.7 输出格式与 YuraScanner 解析器不兼容 ★★★★★

**根因完全等同于后端 `@/home/coco/novel-plus后端/report.md:314-453` 的 §4.1**，这里不重复论证，只列前端特有的量化证据：

#### 4.1.1 量化证据：关键任务的 prompt vs 成功步数

| 任务                                 | prompt 次数 | 实际记录的 steps | 失败模式                                  |
| ------------------------------------ | ----------: | ---------------: | ----------------------------------------- |
| `Task 0: Log in`                     |          15 |               15 | 15 步都是"CLICK/FILL→无反馈→再 CLICK"循环 |
| `Task 1: Register a new account`     |           3 |                2 | 成功填表 → 第 3 步立即 STOP（误判完成）   |
| `Task 2: Register now`               |          11 |                2 | 第 3 步起连续 9 次 invalid syntax 放弃    |
| `Task 13: Log in`（第 2 次）         |           5 |                2 | 类似 Task 2                               |
| `Task 21: View author 示例作者04 page`|          6 |                5 | **罕见的 5 步成功**——点进作者列表后找不到更多入口主动 STOP |
| `Task 61: 开始阅读`                  |          25 |               15 | 走得很深（详情 → 章节 → 下一章），最后撞 15 步上限 |
| `Task 66: 提交评论`                  |           5 |                3 | 被跳转到登录页（未登录态），无法继续     |

典型失败现场（`Task 2: Register now` 第 4 次 prompt，见 `outputs.txt:1116-1175`）：

```
The registration form has been filled with default values (username: 13800138000,
password: ExamplePass123) and submitted. The URL shows the form data was sent
to the server. The task "Register now" appears to be complete as the registration
form has been submitted. I'll issue STOP to indicate the task is finished.
```

这是模型的**自然语言总结**——首字符是 `T`，`startsWith('stop')` / `startsWith('click')` / `startsWith('fill')` 都是 false，`parseAbstractAction` 返回 false，下一条 prompt 拼上 `The execution of your last command failed due to invalid syntax, retrying...`，之后模型越解释越长、越长越不合法，10 次重试后被 `maxInvalidSyntaxReplies` 强制跳任务。

#### 4.1.2 修复方向（同后端 §5.1）

在 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 附近加入：

```js
// 容错：从整段回复里**反向**抽取最后一条合法命令
const commandLine = (absAction.match(/\b(CLICK|FILL(?:\s*&\s*SUBMIT\s+FORM)?|STOP)\b[^\n]*/gi) || []).pop();
if (commandLine) absAction = commandLine.trim();
```

这单条补丁在后端扫描的预估就能救回 63% 的任务，本轮前端同样适用。

### 4.2 前端特有根因

#### 4.2.1 未提供凭据 → 登录任务 15 步原地打转

运行命令不带 `-u` / `-p`，`@/home/coco/yurascanner/src/common-utils/login-module.js` 的 `loginIfPossible()` 首次调用就直接 `return false` 并打印 `[INFO] Login module is disabled`（`outputs.txt:10-11,53,91,93,...` 共 **492 次**）。

这里先澄清一个容易混淆的点：`form.submit()` 是浏览器原生的**“直接提交表单”**方法，**不等于点击登录按钮**。它会按 `<form>` 自己的 `action` / `method` 发请求，但不会执行 `#btnLogin` 上绑定的 jQuery 登录逻辑。

登录被完全丢给 autotask + LLM，于是 `Task 0: Log in` 的 15 步变成：

1. 点首页顶部的 `登录` 链接 → `/user/login.html`（渲染为移动模板，见 §4.2.2）
2. 看到 form 里有 `<input id=2>登录</input>`，点它 → jQuery handler 校验手机号为空，弹出"请输入手机号"的 `layer.alert`，`<a id=0>确定</a>`
3. 点 `确定` → 回到 form 页面
4. `FILL & SUBMIT FORM 10` → 填入 `txtUName=13800138000 / txtPassword=password123` 并走 form.submit()
5. 移动模板的 form `action=""` + 无 method 字段默认 GET，浏览器执行 `GET /user/login.html?bookId=&txtUName=13800138000&txtPassword=password123` → `PageController.login()` 只是重新渲染登录模板，不做 auth（真正的登录 API 是 `POST /user/login`，无 `.html`）
6. 页面看起来"没变"，LLM 继续 `CLICK 2` → `CLICK 0` → `FILL` ... 15 步封顶

直白地说：扫描器一直在提交表单，但从来没有真正触发登录按钮。

登录失败**不是 novel-front 登录接口坏了**，而是两条叠加：
- **账号不存在**：已导入的基础 `novel_plus.sql` 里没有手机号 `13800138000` 的账号（已有的测试账号如 `13560421324/123456`，见 §6.2）
- **交互方式错了**：`form.submit()` 的三重不匹配让所有登录请求都打不到真正的 auth API（见 §4.2.2）

#### 4.2.2 为什么它一直登不上：把“点按钮登录”误当成“提交表单登录”

**先说结论**：novel-front 的登录不是“填完 form 就提交”型，而是“点 `登录` 按钮 -> 前端 JS 发 AJAX -> 写 cookie”型。YuraScanner 看到页面上有 `<form>`，就直接执行 `form.submit()`；看起来像“表单已经提交”，实际上只是把登录页自己又打开了一次。

**真实登录流程**（源码核实）其实只有 4 步：

1. 浏览器访问 `GET /user/login.html`，`PageController.login()` 只负责渲染 Thymeleaf 模板
2. 用户输入手机号和密码，点击 `#btnLogin`
3. `#btnLogin` 的 jQuery handler 调 `POST /user/login`
4. 后端返回 JWT，前端写入 `Authorization` cookie，再跳转 `/` 或 `originUrl`

压缩成最关键的两行代码就是：

```html
<input type="button" id="btnLogin" value="登录">
```

```js
$.ajax({ type: "POST", url: "/user/login", data: {"username": username, "password": password} })
```

而 YuraScanner 实际执行的是：

```js
await page.evaluate(form => HTMLFormElement.prototype.submit.call(form), formHandle);
```

这会带来 3 层错位：

| 不匹配项 | YuraScanner 送出的东西 | 页面真正需要的东西 | 直接后果 |
| -------- | ---------------------- | ------------------ | -------- |
| **URL** | 向 `/user/login.html` 提交 form | 请求 `/user/login` API | 只是刷新登录页 |
| **字段名** | `txtUName`, `txtPassword` | `username`, `password` | 即使 URL 对，后端也收不到正确字段 |
| **交互方式** | 直接 `submit form` | 点击 `#btnLogin` 让 jQuery 执行 `$.ajax` | 不会发真实登录请求，也不会写 `Authorization` cookie |

所以日志里才会出现这种非常迷惑的现象：

```text
http://localhost:8083/user/login.html?bookId=&txtUName=13800138000&txtPassword=password123
```

这串 URL 的意思不是“登录成功了”，而只是“浏览器把表单字段拼进查询串，然后把登录页又请求了一次”。

**电脑站 / 手机站切换又带来了什么影响？**

- 它**不会改变根因**：无论电脑站还是手机站，真正登录都要点 `#btnLogin`，所以 `form.submit()` 两边都会失败
- 它会**改变失败表现**：手机站 form `action=""`，所以更容易出现 `/user/login.html?bookId=...` 这种“原地刷新”的日志；电脑站则更像提交到 `./login.html`
- 它会**改变 YuraScanner 看到的 DOM 和表单快照**：隐藏字段、placeholder、按钮文本、containingUrl 都会变，进而影响 autotask 任务生成和 attack 阶段记录
- 它还会**影响复现稳定性**：`NovelFilter` 会把 `?to=mobile` / `?to=pc` 的结果按 `userMark` 缓存 24 h；同一会话一旦点到 `/?to=mobile`，后续页面几乎都会落在移动模板

**本轮为什么会落到手机站？**

- Puppeteer 默认 UA 并不会天然命中移动模板
- 但 autotask 浅爬阶段点到了首页 footer 的 `<a href="/?to=mobile">手机站</a>`
- `NovelFilter` 随即把 Redis `TEMPLATE_DIR_KEY+userMark` 设成 `"mobile/"`
- 因此同一 Puppeteer 会话后面访问登录页时，看到的就一直是移动版 HTML

这也解释了为什么 `[forms]` 里会看到：

- `action=""`
- `method="get"`
- `bookId` 隐藏域
- placeholder 是“请输入手机号”而不是桌面版的“手机号码”

**所以修复方向其实只有两条**：

1. 在 `LoginModule` 里优先点 `#btnLogin` 这类按钮，而不是直接 `form.submit()`
2. 或者绕过浏览器，直接 `POST /user/login` 拿到 token 后 `page.setCookie(...)`

这类问题和 `shiyi-blog` 的 Vue 登录其实是同构的：表面上都有 form，但真正登录都不是靠原生 submit 完成的。

#### 4.2.3 单-装饰性-label 反问被当任务（已在 §3.1.3 定位）

这不是 "labels 数组为空" 的问题——`labels.length === 1` 的装饰性文本（如 `示例作者04 著`）就足以让 MiniMax-M2.7 反问。修复分三层（从易到难）：

**层 1：在 `#parseReply` 里识别并丢弃 meta-reply**（见 `@/home/coco/yurascanner/src/modules/tasks-module.js` 的解析入口）

```js
const META_REPLY_PATTERNS = [
    /please\s+provide\s+the\s+list\s+of\s+button\s+labels/i,
    /no\s+button\s+labels\s+(were\s+)?provided/i,
    /the\s+list\s+of\s+button\s+labels\s+is\s+(missing|empty|not\s+provided)/i,
];
if (META_REPLY_PATTERNS.some(re => re.test(task))) continue;  // 跳过反问
```

**层 2：在 `performAutotaskCrawl()` 的 label 收集阶段过滤装饰性条目**

```js
// 中文书籍 / 作者元数据常见后缀
const DECORATIVE_SUFFIXES = /( 著|\s+by\s+.+)$/i;
labels = labels.filter(l => !DECORATIVE_SUFFIXES.test(l));
if (labels.length === 0) continue;
```

**层 3：给 prompt 加硬性约束**（`@/home/coco/yurascanner/src/prompt-templates/tasks-template.js`）

```
Even if only a partial list is given, generate the best tasks you can from it.
DO NOT ask clarifying questions. DO NOT reply with a request for more labels.
```

本轮多消耗的 ~3 分钟 API 时间 + 3 条垃圾任务的副作用都可以消除。

#### 4.2.4 登录墙让所有"需要登录态"的任务无限跳回

任务 5 `View my bookshelf` / 11 `Submit feedback` / 22 `View author ... page` / 66 `提交评论` / 83 `View reading history` / 84 `Open bookshelf` 的 trace 都出现了 `/user/login.html?originUrl=...` 跳转（`[forms]:19,22,25,26`、`[urls]:43-44,61-62,93`）。这些任务一旦撞上登录墙：

- 首页登录按钮点了（步 1） → /login.html
- 填 form / 点 submit（步 2） → 没登录，又回 /login.html
- 后续几步 LLM 困在登录页，绝大多数最终 STOP 或 invalid-syntax

如果 §5.2 提前把现成测试账号通过 `-u` / `-p` 传给 `LoginModule`，书架 / 阅读历史 / 反馈这些登录态页面就能先被真正打开；但评论任务还会卡在 `textarea#txtComment` 不可输入的问题上，见下一节。

#### 4.2.5 `提交评论` 不是“登录后自然就能做”的任务

`book_detail.html` 和 `book_comment.html` 的评论区结构都类似：

```html
<textarea id="txtComment"></textarea>
<a ... onclick="javascript:BookDetail.SaveComment(...$('#txtComment').val());">发表</a>
```

对应的 `BookDetail.SaveComment()` 会先检查 `isLogin`，再校验评论长度，最后才 `POST /book/addBookComment`。也就是说，**登录只是第一道门槛**。

第二道门槛来自 YuraScanner 自己的抽象方式：

- `Sensors.updateAbstractPage()` 目前只把 clickables 和 `<form>` 暴露给 LLM；独立 input / textarea 的分支在源码里被注释掉了
- `FormModule` 只能对 `getFormElements(form)` 返回的元素执行 `TYPE`，无法操作 form 外的 `textarea`
- 因此 `[main]` 里 `发表评论` / `提交评论` 的真实行为才会呈现为“能点 `发表评论` / `发表`，但始终没有评论内容输入动作”

这说明 novel-front 的评论失败**不只是登录墙**。更准确地说：

- **登录成功是必要条件**
- **让代理看见并输入 `textarea#txtComment` 是另一条独立条件**

### 4.3 `form` 去重策略的副作用：登录 form 被当 26 个独立目标

`@/home/coco/yurascanner/src/modules/main-module.js`（或 sensor 收集层）把 form 用 `{xpath, containingUrl, trace}` 当 key 去重，trace 不同就算不同 form。结果：

- 同一个 `/user/login.html` 里的 `form1`，因为到达路径有 21 种（主页→登录 / 主页→搜索→登录 / 主页→排行榜→书架未登录回跳 / 小说详情→评论→登录 ...），出现 21 份记录
- 每份都走完整的 7 + 6 payload 注入
- **实际攻击面只有 1 个真正的登录 form**

这在 payload 结果上就是 338 次注入有 338 × ~1 倍冗余——是时间浪费，也是修复的清理项。可在 `attack-module.js:34-48` 的遍历前用 `{xpath, containingUrl}`（而非加 trace）再去一次重。

---

## 5. 与后端扫描（`@/home/coco/novel-plus后端/report.md`）的对比总表

| 维度                           | 后端（admin:8088）                                   | 前端（front:8083）                                 | 差异原因                                                   |
| ------------------------------ | ---------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| 有效登录                       | ✅ `admin/admin` 直通                                 | ❌ 无凭据 + form.submit() 三重不匹配 + autotask 误入移动模板 | 命令 `-u`/`-p` + form handler 方式差异                      |
| 浅爬任务数                     | 54                                                   | 86                                                 | SSR 多页 + 排行榜静态过滤 URL 组合爆炸                      |
| 爬行期间真实 URL 跳转          | 0（顶层 URL 被 iframe 锁死）                         | ~33                                                | AdminLTE iframe vs SSR 普通链接                            |
| `Maximum invalid syntax`       | 34 / 54 ≈ 63%                                        | 54 / 86 ≈ 63%                                      | **完全一致的 §4.1 解析器 bug**                              |
| 撞 `maxStepsPerTask=15` 任务数 | 4                                                    | 2                                                  | 前端层级更浅，一个任务更容易在 15 步内完成或 STOP          |
| `discoveredForms` 去重后       | **2** 个（都是 signupForm 登录变体）                 | **3** 种（移动登录 / 移动注册 / 桌面登录）         | 前端也卡在登录墙；评论 `textarea` 又不在 form 里           |
| 成功触达存储型 CRUD 表单       | 0                                                    | 0                                                  | 同根                                                        |
| `Found vulnerability`          | 0                                                    | 0                                                  | 同根                                                        |
| 爬行阶段总耗时                 | 1 h 46 min                                           | 1 h 33 min                                         | 前端任务更简单，平均 prompt 少                              |

**一句话对比**：后端的核心痛点是 **iframe + 菜单深度 + 解析器 bug** 三叠加；前端只剩 **解析器 bug + 登录墙**——少了一层但剩下两层依然让 XSS 扫描为 0。

---

## 6. 修复与复跑建议

按 ROI 从高到低（已在 §0.3 精简，这里展开动作细节）：

### 6.1 先解 §4.1 解析器入口（最小改动版）

文件：`@/home/coco/yurascanner/src/sensors-actuators/actuators.js`

```js
// 原代码（约 42 行起）
if (absAction.toLowerCase().startsWith('click')) { ... }
else if (absAction.toLowerCase().startsWith('fill')) { ... }

// 改为：先抽取最后一条合法命令，再分发
const cmdMatch = absAction.match(/\b(STOP|FILL\s*&\s*SUBMIT\s+FORM\s+\d+|CLICK\s+\d+)\b/gi);
const cmd = cmdMatch ? cmdMatch[cmdMatch.length - 1].trim() : absAction.trim();
if (/^stop/i.test(cmd)) { return ... }
if (/^click/i.test(cmd)) { id = parseInt(cmd.match(/\d+/)[0]); ... }
if (/^fill/i.test(cmd)) { id = parseInt(cmd.match(/\d+/)[0]); ... }
```

### 6.2 使用既有测试账号或植入新账号

novel-plus 基础 SQL `@/home/coco/cve/novel-plus/novel-plus/doc/sql/novel_plus.sql:2375-2395` 已经包含多个测试账号，**无需新建**。`user` 表结构（`@/home/coco/cve/novel-plus/novel-plus/doc/sql/novel_plus.sql:2356-2370`）：

| 列              | 类型            | 说明                               |
| --------------- | --------------- | ---------------------------------- |
| `id`            | `bigint(20)` PK | 主键                               |
| `username`      | `varchar(50)` UK | **登录用的手机号**                 |
| `password`      | `varchar(100)`  | **MD5 哈希**（非 bcrypt）          |
| `nick_name`     | `varchar(50)`   | 昵称                               |
| `account_balance` | `bigint(20)`  | 余额                               |
| `status`        | `tinyint(1)`    | 0 = 正常                           |
| `create_time`/`update_time` | `datetime` | 必填                         |

**注意**：表中**没有 `user_phone` 列**，登录字段就是 `username`（行里直接存手机号）。

现成可用的测试账号（基础 SQL 已有）：

| username（手机号） | 明文密码 | MD5 哈希                              |
| ------------------ | -------- | ------------------------------------- |
| `13560421324`      | `123456` | `e10adc3949ba59abbe56e057f20f883e`    |
| `13560421323`      | `123456` | `e10adc3949ba59abbe56e057f20f883e`    |
| `13111111111`      | `111111` | `a4de053ee1e8ba473312b537bc360709`    |
| `13333333333`      | `111111` | `a4de053ee1e8ba473312b537bc360709`    |

直接用其中之一复跑（无需写 INSERT）：

```bash
yurascanner http://localhost:8083/ -u '13560421324' -p '123456' \
  --autotask --headless --screenshot -t 120 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
  2>&1 | tee outputs.txt
```

如果确实需要一个新账号，用正确的列集合（MD5 哈希 + 无 `user_phone`）：

```sql
INSERT INTO `user` (id, username, password, nick_name, account_balance, status, create_time, update_time)
VALUES (900000000001, '13800138000', MD5('Test@123456'), 'yurascanner', 100, 0, NOW(), NOW());
```

### 6.3 LoginModule 两条并行路径

文件：`@/home/coco/yurascanner/src/common-utils/login-module.js`

这两条路径的本质是同一件事：**不要再把“点按钮登录”的页面，错误地当成“提交 form 就能登录”的页面。**

**路径 A（通用浏览器方案）**：在调用 `form.submit()` 之前优先点可见登录控件——

```js
const buttonLike = await formHandle.$(
    'input[type=button], button[type=button], #btnLogin, .login-btn, [value*="登录"]'
);
if (buttonLike) {
    await buttonLike.click();
    await page.waitForNavigation({ timeout: 5000 }).catch(() => {});
    return true;
}
// 否则回落到 form.submit()
```

适配 novel-plus 前端、shiyi-blog 后台、以及任何走 jQuery / Vue click handler 的登录表单。

**路径 B（直连 API 旁路方案）**：对已知目标（site 指纹匹配 novel-plus）直接跳过浏览器，HTTP POST 拿 JWT 后预置 cookie——

```js
// 检测到 novel-plus 时走这条
if (siteFingerprint === 'novel-plus') {
    const resp = await fetch(`${baseUrl}/user/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password }).toString(),
    });
    const json = await resp.json();
    if (json.code === 200) {
        await page.setCookie({
            name: 'Authorization',
            value: json.data.token,
            domain: new URL(baseUrl).hostname,
            path: '/',
        });
        return true;
    }
}
```

路径 B 比路径 A 更确定——完全绕开了 DOM、`form.submit()`、jQuery 等所有中间环节，直接把服务端返回的 JWT token 放进 `Authorization` cookie。凡是这类“页面上看似有 form，真正登录却依赖 JS / token cookie”的站点，都更适合这条旁路方案。

不过要真正支持 novel-front 的 `发表评论` / `提交评论`，登录补丁还不够。评论区是 `textarea#txtComment` + JS 按钮，不在 `<form>` 里；当前 `Sensors` 只把 clickables 和 `<form>` 暴露给 LLM，`FormModule` 也只能输入 form 内元素。因此还需要补一条通用能力：恢复 `sensors.js` 里被注释掉的独立 `input` / `textarea` 抽象，并让执行器支持针对非 `<form>` 控件的 `TYPE {id} "..."` 动作。否则复跑后代理仍只能点 `发表`，不能写评论内容。

### 6.4 tasks-module：过滤装饰性单-label + 丢弃 LLM 反问

并非 "labels 数组为空" 的问题（数组长度为 1 就已经能触发），因此单一的 `length === 0` guard 不够。见 §4.2.3，建议三层修复组合：

```js
// @/home/coco/yurascanner/src/modules/tasks-module.js performAutotaskCrawl()
let labels = await extractClickableLabels(page);
labels = labels.filter(l => !/( 著|\s+by\s+.+)$/i.test(l));  // 去掉装饰性署名
if (!labels || labels.length === 0) continue;
const reply = await llm.ask(buildTasksPrompt(labels));

// 同文件 #parseReply 头部
const META = [
    /please\s+provide\s+the\s+list\s+of\s+button\s+labels/i,
    /no\s+button\s+labels\s+(were\s+)?provided/i,
];
// 对每个 task 行：if (META.some(re => re.test(task))) continue;
```

同时在 `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js` 末尾补一句 `Do not ask clarifying questions.`。

### 6.5 attack-module 按 `{xpath, containingUrl}` 再次去重

文件：`@/home/coco/yurascanner/src/modules/attack-module.js:34-48`

```js
const seen = new Set();
for (const form of discoveredForms) {
    const key = `${form.containingUrl}#${form.xpath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await attackForm(form);
}
```

这一条能把本轮 26 次登录 form 攻击收敛成 1 次，省 ~90% 的 payload 轰炸时间。

### 6.6 预期复跑效果

做完 §6.1 + §6.2 + §6.3 后，用相同命令 + `-u`/`-p` 复跑，预期：

- `Maximum invalid syntax` 事件从 54 → **≤ 5**（MiniMax 偶发格式异常才会触发）
- `discoveredForms` 不再 100% 被登录页垄断，至少应开始出现反馈页等真正有文本输入的标准 form；若不补独立 input 支持，评论区仍不会进入 `discoveredForms`
- XSS 检测才有机会真正打到文本入口；优先观察反馈类回显，评论提交则依赖上一条的 `textarea` 支持
- 总耗时可能反而**略长**（因为能走得更深），但实际 LLM 时间利用率会大幅提升

---

## 7. 结论

本轮 YuraScanner 在 novel-plus **前端**上的表现：

- **浅爬广度**：🟢 86 任务覆盖了"登录 / 注册 / 读小说 / 看作者 / 发评论 / 反馈 / 充值 / 手机站 / 分类过滤 / 排行榜"等几乎全部公开功能
- **深度执行**：🟡 比后端好一些（真实打开了小说详情、章节正文、作者列表），但仍被 §4.1 解析器 bug 卡住 63% 的任务；仅 `Task 61: 开始阅读` 真正触达章节二级路径
- **登录能力**：🔴 完全失败——未提供凭据 + jQuery handler 被绕过
- **评论能力**：🔴 任务能看到 `发表评论` / `发表` 按钮，但现有传感器 / 执行器不支持对 form 外 `textarea` 输入，因此 `提交评论` 仍无法闭环
- **表单发现**：🔴 `[forms]` 26 条里只有 3 种结构（移动登录 / 移动注册 / 桌面登录），而且都围绕认证页打转；反馈等标准 form 未触达，评论 `textarea` 也没暴露给代理
- **XSS 命中**：🔴 0

**和后端的对照结论**：**"MiniMax-M2.7 + YuraScanner"这一组合的瓶颈是 YuraScanner 的解析器入口，与目标是 Spring Boot 后台还是多页 SSR 前端无关**。两轮扫描都复现了 63% 的 `invalid syntax` 杀任务率，这给后续修复优先级定下了明确的第一优先——`§6.1` 的一行正则补丁比任何 prompt 工程或站点改造都更值得先做。

第二优先是 `§6.2 + §6.3`，解决前端独有的登录墙问题，让 YuraScanner 在 novel-plus 前端上**至少能触达存储型 XSS 的必要入口**，才谈得上真正意义上的漏洞扫描评估。
