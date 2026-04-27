# YuraScanner × shiyi-blog 后台 扫描运行分析报告

> 目标：评估 YuraScanner（NDSS 2025）在 **shiyi-blog 管理后台前端**（Vue 3 + Element Plus SPA，端口 `3001`，后端由 Spring Boot + Sa-Token 提供 API）上使用 **MiniMax-M2.7** 作为 LLM 后端时的端到端扫描效果。
> 运行时间：`2026-04-16 13:19:16 UTC` 起，总耗时 **00:31:40**。

---

## 0. 执行摘要（TL;DR）

### 0.1 关键数字

| 指标                                          | 实际结果                           | 评价                                       |
| --------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| 总运行时长                                    | 31 min 40 s                        | 未触发 `-t 240` 超时（实际 13%）           |
| Autotask 生成任务数                           | **14** 条（两轮：登录页 5 + 仪表盘 9） | 🟡 任务数偏少（受登录页起步 + 仪表盘顶级菜单浅爬限制） |
| 生成任务的"增/改/提交/状态变更"深度动作        | **0** 条                          | 🔴 14 条任务全是"打开 / 登录"类导航动词   |
| 爬行阶段 API prompt 次数                      | **114** 次（均摊 8.1/任务）         | 🟡 比 novel-plus 低（任务少）但密度高      |
| `Maximum invalid syntax reached` 事件          | **6** 次（43% 任务）              | 🔴 核心失败模式（散文前缀 × 解析器）       |
| 爬行阶段新增 URL                              | **1** 条（`/comment`）             | 🟡 其余 23 条全部来自 autotask 浅爬一次扒取 |
| 发现的表单 `[forms]`                          | **5** 行（**全部**在 `/site/config`） | 🟡 有真表单（进步），但全部是同一页面      |
| `Injected payload` 日志条数                        | **91** 条 = 81 文本字段 + 10 文件上传 | 🟡 注入动作本身成功，但所有写入都是同一个 `<script>xss(N)</script>` 模板（第 2–7 个模板从未执行）|
| `Failed to set the 'value' property` 失败        | **34** 次                         | 🔴 file 字段被 `default: el.value='placeholder'` 触发，独立于 `Injected payload` 计数 |
| `Execution context was destroyed` 事件        | **37** 次                         | 🔴 原生 `form.submit()` + `action=""` 触发全页重载，`inspectAttack` 读 `xss_array` 时已无 context |
| 报告的 XSS 漏洞                               | **0** 条                          | 🔴 验证链路被中断——不等于 shiyi-blog 安全（见 §3.3.3）|

### 0.2 四条独立根因（彼此不包含，必须分别解决）

1. **§4.1 Actuator 前缀检查 × MiniMax 推理型输出** ★★★★★  
   `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:42` 的 `absAction.toLowerCase().startsWith('click' | 'fill')` 要求 LLM 回复首字符必须是 `C/F/S`；MiniMax-M2.7 在 `<think>` 之外还会写一段 "Looking at... Let me try... CLICK 5" 的散文前缀，命令被判为无效语法。**实测**：Tasks 0–5（前 6 条"登录 / 打开仪表盘"类任务）共花费 10 min+，其中 **0 次真实 Puppeteer click** 发生——LLM 的每次回复都因散文前缀被拒。与 novel-plus 扫描同一根因。

2. **§4.2 Element Plus `<div class="el-sub-menu__title">` 切换式菜单 × LLM 无状态推理** ★★★★  
   shiyi-blog 管理前端使用 Element Plus `<el-menu>`，顶级菜单项被渲染为 `<div>` 而非 `<a>`，且绑定 Vue 的"点击切换展开/折叠"监听器（一次 click 展开、再一次 click 折叠）。LLM 第一次点中 `<div id=3>站点管理</div>` 后子菜单出现，但再一次相同 div 的 id 位置出现时（id 也会重新分配），LLM 不知道"这是同一个还是新的"，陷入 `CLICK 3 → CLICK 7 → CLICK 3 → CLICK 7` 的振荡循环（§4.2.3 `Open site management` 9 步逐帧分析，并叠加 §4.2.4 同一菜单被 sensor 重复暴露为 `a`/`li`/`div` 的空间维度歧义）。**这条路径最终能走通**（Task 7 在第 9 步进入 `/site/config`），但极大拉长了每任务的 prompt 次数和 token 消耗。

3. **§4.3 LoginModule 的原生表单假设与 shiyi-blog 的 SPA 登录流不兼容** ★★★★  
   `@/home/coco/yurascanner/src/common-utils/login-module.js:114-145` 只会填表后点击原生 submit 控件，找不到就 `form.submit()`；但 shiyi-blog 的登录页是 `<el-button @click="handleLogin">`，真实登录依赖 `userStore.login()` → `setToken('Neat-Admin-Token')` → `router.push('/')`。因此 `[INFO] Logging in...` 只代表"找到了登录 form 并尝试提交"，**不代表已经登录成功**。本次 run 的证据链是：第一轮 autotask 仍从登录页 5 个标签生成任务，`autotask_1_a` / `autotask_2_a` 截图都还在 `/login`，直到后续某次 autotask click 才在 `autotask_2_b` 进入 dashboard。登录完成后，后续对 `/site/config` 等非登录表单再调用 `loginIfPossible()` 才退化成 30 次 `No login form found!` 噪音。

4. **§4.4 `<input type="file">` DOMException + `form.submit()` 回落 + 空 action 触发全页重载 → 验证阶段被打断** ★★★★  
   `@/home/coco/yurascanner/src/modules/attack-module.js:100-148` 的 `injectFormPayloads` 对每个字段调用 `injectPayload()`（`attack-module.js:151-190`），在 else 分支的 `default: el.value = 'placeholder'` 一行对 file 字段抛 `DOMException`。shiyi-blog 的 `/site/config` 5 个表单里 **4 个包含 file 字段**，共触发 34 次 DOMException（被 `injectPayload` 的 try-catch 吞下，不会计入 `Injected payload` 的 91 条里）。真正击穿整个攻击链路的是提交后的全页重载：`submitForm` 找不到 form 内的 `input[type="submit"]`（shiyi-blog 的「保存配置」是 form 外的 `<el-button @click="submitForm">`），回落 `HTMLFormElement.prototype.submit.call(form)`；表单 `action=""` + `method="get"` 让浏览器全页重载到 `/site/config?...`，Puppeteer 的 execution context 被销毁，`inspectAttack` 读 `window.xss_array` 时抛 37 次 `Execution context was destroyed`。因此本轮的 **0 漏洞 ≠ shiyi-blog 安全**：验证步骤被打断，而且原生 form submit 走的路径与真实的 `PUT /api/web/config` API 并不同。

### 0.3 优先修复建议（按 ROI 排序）

| 优先级   | 动作                                                                                    | 预计工作量 | 解锁效果                                             |
| -------- | --------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------- |
| ★★★★★    | **§5.1** 把 `parseAbstractAction` 的 `startsWith('click')` 改为从回复中正则抽取最后一条合法命令 | 1 h        | 直接救回 Tasks 0–5（消除 6 次 max-invalid-syntax）|
| ★★★★     | **§5.4** `injectFormPayloads` 检测到 `el.type === 'file'` 时直接 `continue`           | 10 min     | 消除 34 次 file-field 异常，让攻击流程能走到回显检查 |
| ★★★★     | **§5.3** 让 LoginModule 优先点击表单内真实登录按钮，并用 URL/cookie/form 消失判定成功 | 50 min     | 让 autotask 稳定从后台起步，并消除“给了凭据仍停在 `/login`” |
| ★★★☆     | **§5.2** prompt 末尾加 "Respond with ONE LINE ONLY" 指令 + 加入 `<div>` 切换式菜单行为说明 | 20 min    | 配合 §5.1 降低剩余 10%+ 的无效回复，减少 `<div>` 菜单振荡 |
| ★★★      | **§5.5** 提供 `--taskfile` 手写深度任务清单，绕过 autotask depth=1 浅爬               | 1 h        | 直达 `/article`、`/system/user`、`/system/role` 等 CRUD 页 |

**端到端评价**：本轮扫描**比 novel-plus 的效果略好但仍不足以形成可用的安全评估**。进步点在于 shiyi-blog 是真正的 Vue Router SPA，顶层 `page.url()` 会随导航变化、Sensors 抽象也能反映 `/site/config` 等子页，所以真表单**被发现到了**（5 个）；但前半段先被 SPA 登录兼容性拉回登录页，后半段又被 file 字段 + SPA 导航摧毁 context 的组合拳打断。**只要做完 §5.1 + §5.4 + §5.3 三项总工作量约 2 小时的最小改动**，就能同时修复执行轮解析、攻击阶段 file 字段、以及“提供了凭据却仍从登录页起步”的问题。

---

## 1. 我做了什么

### 1.1 被测目标

- **项目**：`shiyi-blog`（拾壹博客，Spring Boot + Sa-Token + Vue 3 + Element Plus 全栈博客系统）源码位于 `@/home/coco/cve/shiyi-blog`
- **测试对象**：`blog-admin` 管理后台 Vue 前端（`@/home/coco/cve/shiyi-blog/blog-admin`），监听 `http://localhost:3001/`；业务 API 由 `blog/` 模块的 Spring Boot 后端通过 `/api` 前缀代理提供
- **登录账号**：`admin / 123456`（见 `@/home/coco/cve/shiyi-blog/README.md` 与登录页默认值）
- **登录机制**：后端使用 Sa-Token，但 `blog-admin` 前端并不是把 `satoken` 放进 `localStorage`；它通过 `js-cookie` 把 token 写成 `Neat-Admin-Token` cookie，权限守卫位于 `@/home/coco/cve/shiyi-blog/blog-admin/src/plugins/permission.ts`，通过 `getToken()` 读取该 cookie；若已登录，访问 `/login` 会被重定向到 `/`，再由静态路由跳到 `/dashboard`

> **注**：用户目录命名为"shiyi-blog 后端"稍有歧义——实际上扫描的是前端管理后台（admin UI，端口 3001），而不是 Spring Boot API 后端（`blog/` 模块，通常监听 8080）。本报告中提到的"后台"均指 `blog-admin` 这个 Vue 管理前端。

### 1.2 扫描器与命令

使用本地 `@/home/coco/yurascanner` 源码版本，实际执行命令（可从 `@/home/coco/shiyi-blog后端/outputs.txt:1` 的 `Setting timeout to 240 minutes.` 反推）：

```bash
yurascanner http://localhost:3001/ -u 'admin' -p '123456' \
  --autotask --headless --screenshot -t 240 \
  -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
  2>&1 | tee outputs.txt
```

> 用户描述中记录为 `-t 120 -c 60`，但 `outputs.txt:1` 明确显示 `Setting timeout to 240 minutes`。以 outputs.txt 为准。`-c/--crawl-timeout` 是存在的选项（见 `@/home/coco/yurascanner/src/main.js:31`），只是本次没启用。

参数含义（参考 `@/home/coco/yurascanner/src/main.js:12-36`）：

- **`--autotask`**：使用 LLM 基于页面可点击元素自动生成任务清单（不用手写 taskfile）
- **`--headless`**：无 GUI 模式
- **`--screenshot`**：每一步截图（产生 44 张截图）
- **`-t 240`**：最长 240 分钟，实际 31:40（13.2%）即自然结束
- **`-m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1`**：将默认 OpenAI 客户端切换到 MiniMax 官方兼容端点

### 1.3 YuraScanner 工作流回顾

根据 `@/home/coco/yurascanner/README.md:20-24` 与 `@/home/coco/yurascanner/src/modules/main-module.js:113-215`，整个扫描分为三个阶段：

1. **任务抽取（Task Extraction）**——浅层爬一层，把每页可点击元素的文本交给 LLM 生成任务清单
2. **任务执行（Task Execution / Crawling）**——对每个任务反复询问 LLM"下一步点哪里 / 填哪个表单 / 还是 STOP"，最多 15 步（`@/home/coco/yurascanner/src/config.js:70`）
3. **漏洞检测（Attack）**——爬行期间收集到的每个 `<form>`，注入 7 种 XSS payload 模板并观察是否回显（`@/home/coco/yurascanner/src/modules/attack-module.js:257-268`）

### 1.4 为适配 MiniMax 做的源码补丁

**补丁集与 novel-plus 扫描共用同一份 `@/home/coco/yurascanner` 源码**，已经包含：

- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:37-38` 从命令行读 `--model-endpoint`，从环境变量读 `MINIMAX_API_KEY`
- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:152-163` 兼容数组形式的 `message.content`
- `@/home/coco/yurascanner/src/bridge/llm-bridge.js:190-196` `_sanitizeReply` 剥离 `<think>...</think>` 推理块
- `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js:10-21` 严格要求"纯文本、每行一个任务、禁 markdown"
- `@/home/coco/yurascanner/src/modules/tasks-module.js:122-150` `#parseReply` 加容错剥离 bullets / 序号 / 代码围栏 / `Adding items` 分类标题
- `@/home/coco/yurascanner/src/config.js:49-63` 放宽 `apiTimeout=90000` 和 `maxApiRetries=6` 以容纳 MiniMax 529 限流

这些补丁在 **任务抽取阶段**（§3.1）工作良好——本轮 autotask 返回的 14 条任务都是干净的一句话指令（见 `@/home/coco/shiyi-blog后端/chat-histories/[tasks] 2026-04-16T13:19:16.873Z.md` 两次调用的最终输出），格式无需再二次清理。

> **未解决的问题**：上面的补丁只处理了**任务抽取这一轮**（即 `tasks-template.js` + `tasks-module.js`）的 MiniMax 输出兼容。**任务执行阶段每一步的 CLICK / FILL / STOP 回复**走的是 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction`，它仍然要求回复**首字符必须是 `C/F/S`**（严格 `startsWith` 检查）。MiniMax 在这个循环里保持着"Looking at... Let me try... CLICK N"的散文前缀习惯，导致 §4.1 的核心失败模式。这也是与 novel-plus 相同的问题。

### 1.5 登录适配

shiyi-blog 管理后台的真实登录流程如下：

1. 权限守卫 `@/home/coco/cve/shiyi-blog/blog-admin/src/plugins/permission.ts` 通过 `getToken()` 检查 cookie `Neat-Admin-Token`；无 token 时跳转 `/login`
2. `/login` 页面使用 `<el-form>` + `<el-button @click="handleLogin">`，登录动作不是原生 HTML `form action=...` 提交
3. `handleLogin()` 调 `userStore.login(loginForm)` → `loginApi('/auth/login')` → `setToken(data.token)` → `router.push('/')`，随后由静态路由重定向到 `/dashboard`
4. 页面上有滑块验证码组件，但 `handleLogin` 本身并不检查 `sliderVerified`；它不是本次未能进入后台首页的主因

**YuraScanner 的内置 LoginModule**（`@/home/coco/yurascanner/src/common-utils/login-module.js:114-145`）采用的是更传统的假设：填完账号密码后，优先点原生 `input[type="submit"]`；找不到就直接 `HTMLFormElement.prototype.submit.call(form)`。这对传统 MPA 登录页通常可行，但对 shiyi-blog 这种必须触发 Vue `@click` 才会写 cookie + 跳路由的 SPA 登录页并不可靠。

**LoginModule 第一次登录行为**（`@/home/coco/shiyi-blog后端/outputs.txt:10-20`）：
```
[INFO] Logging in...
[INFO] Logging in...
getting ready to click through [
  '/html/body/div/div/div/div[3]/div[2]/div/form/div[4]/a',
  '//*[@id="f1b9eed5713b0ae722e6543025794f3e"]',
  ...
]
[INFO] Logging in...
autotask 1 trace click,/html/body/div/div/div/div[3]/div[2]/div/form/div[4]/a
```

- 连续 3 次 `[INFO] Logging in...` 只能说明 `#findLoginForm()` **找到了**登录表单并尝试提交
- 但 autotask 第一轮生成的仍是 `忘记密码？ / 登录 / 账号登录 / 扫码登录 / 记住我` 5 条登录页任务，说明 `performAutotaskCrawl()` 开始时浏览器还停在 `/login`
- `autotask_1_a.jpg` 和 `autotask_2_a.jpg` 也都还是登录页；直到 `autotask_2_b.jpg` 才首次出现 dashboard
- 因此，本次并不是“给了正确凭据后 Yura 在 autotask 前就成功登录”，而是“Yura 先停在登录页开始浅爬，后来某次 autotask click 才真正点中了可触发 `handleLogin()` 的登录按钮”

> **小结**：§1.4 的补丁只解决了任务抽取轮的 MiniMax 输出兼容；它没有让 `LoginModule` 真正兼容 shiyi-blog 的 SPA 登录实现。本轮扫描的三个核心症结是：**§4.1 执行轮解析器不兼容**、**§4.3 登录模块与 SPA 登录流不兼容**、以及**§4.4 攻击阶段的 file / context 问题**。

---

## 2. 运行时间线与产物

| 阶段                                   | 起讫                | 用时       | 备注                                      |
| -------------------------------------- | ------------------- | ---------- | ----------------------------------------- |
| 初始登录尝试 + autotask 第 1 轮（登录页标签） | 00:00:00 ~ 00:01:13 | ~73 s      | `loginIfPossible()` 未可靠完成 SPA 登录，因此第一轮仍基于 `忘记密码？/登录/账号登录/扫码登录/记住我` 5 个标签生成任务 |
| autotask 第 2 轮（仪表盘菜单标签）      | 00:01:13 ~ 00:01:52 | ~39 s      | 基于 `仪表盘/文章管理/站点管理/...` 9 个菜单文本生成 9 个任务 |
| autotask URL 收集                      | 00:01:52 ~ 00:02:22 | ~30 s      | 从 dashboard 的扩展侧边栏一次性扒出 23 个 `<a href>` |
| **Crawling phase（任务执行）**           | 00:02:22 ~ 00:23:36 | **~21:14** | 14 个任务逐个执行，共 114 次 prompt       |
| Crawling 收尾                          | 00:23:36 ~ 00:23:40 | ~4 s       | `collectDiscoveredForms` 等统计写入       |
| **Attack phase（XSS 注入）**             | 00:23:40 ~ 00:31:40 | **~8 min** | 攻击 5 个 `/site/config` 表单             |
| **总计**                               | —                   | **31:40**  |                                           |

阶段标志在 `@/home/coco/shiyi-blog后端/outputs.txt:3699-3701` 和 `@/home/coco/shiyi-blog后端/outputs.txt:4149-4150` 清晰标注：
```
[INFO] Crawling phase finished! (Total elapsed time: 00:23:40)
[INFO] Starting attack phase!
...
[INFO] Attack phase finished! (Total elapsed time: 00:31:40)
[INFO] Run finished! (Total elapsed time: 00:31:40)
```

### 产物统计

- **任务生成日志** `@/home/coco/shiyi-blog后端/task_generation_log.csv`：14 条任务
- **任务执行日志** `@/home/coco/shiyi-blog后端/task_execution_log.csv`：14 条
- **发现 URL** `@/home/coco/shiyi-blog后端/[urls] 2026-04-16T13:19:16.869Z`：24 行
- **发现表单** `@/home/coco/shiyi-blog后端/[forms] 2026-04-16T13:19:16.869Z`：**5 行，全部位于 `/site/config`**
- **截图** `@/home/coco/shiyi-blog后端/screenshots/2026-04-16T13:19:16.862Z/`：**44 张**（7 张 autotask + 37 张 step）
- **LLM 对话存档** `@/home/coco/shiyi-blog后端/chat-histories/[main] 2026-04-16T13:19:16.877Z.md`（301 KB）、`[tasks] ...md`（15 KB）
- **终端记录** `@/home/coco/shiyi-blog后端/outputs.txt`（183 KB，4151 行）

---

## 3. 每阶段运行效果

### 3.1 任务抽取阶段（效果：**部分成功，任务数偏少且粒度过浅**）

#### 3.1.1 基础结论

- Autotask 两轮浅爬分别发生在 `/login`（登录页）和 `/dashboard`（仪表盘）两个落点（见 `@/home/coco/shiyi-blog后端/outputs.txt:20,42` 的 `autotask 1 trace click` / `autotask 2 trace click` 标记）
- 共生成 **14 条任务**（`task_generation_log.csv` 14 行），分别来自：

  **第 1 轮：基于登录页 5 个按钮标签**（chat-histories `[tasks]...md:8-12`）
  
  | ID | 任务                           | 来源标签     |
  | --- | ------------------------------ | ------------ |
  | 0   | Reset a forgotten password     | 忘记密码？   |
  | 1   | Log in                         | 登录         |
  | 2   | Log in with an account         | 账号登录     |
  | 3   | Log in by scanning a QR code   | 扫码登录     |
  | 4   | Stay logged in                 | 记住我       |

  **第 2 轮：基于仪表盘 9 个菜单标签**（chat-histories `[tasks]...md:161-169`）

  | ID | 任务                            | 来源标签     |
  | --- | ------------------------------- | ------------ |
  | 5   | Open the dashboard              | 仪表盘       |
  | 6   | Open article management         | 文章管理     |
  | 7   | Open site management            | 站点管理     |
  | 8   | Open message management         | 消息管理     |
  | 9   | Open system management          | 系统管理     |
  | 10  | Open monitoring center          | 监控中心     |
  | 11  | Open system tools               | 系统工具     |
  | 12  | Open ShiYi blog                 | 拾壹博客     |
  | 13  | Open command palette (Ctrl+K)   | CTRL K       |

- MiniMax-M2.7 的两次回复都是**干净的一行一任务文本**——得益于 §1.4 对 `@/home/coco/yurascanner/src/prompt-templates/tasks-template.js:10-21` 的改写；`[tasks]...md` 里能看到 `<think>` 块非常长、但实际输出部分只有纯文本任务清单，后续无需额外清洗
- 本阶段**没有 API 重试**（grep `529` / `timed out` 在 autotask 阶段 0 匹配），MiniMax 服务侧状态良好

#### 3.1.2 关键缺陷：任务数偏少 + 粒度浅

**任务数 14 vs novel-plus 54** 的巨大差距有两个直接原因：

1. **登录页起步**（ID 0–4 的来源）：与 novel-plus 不同，shiyi-blog 这次 autotask 开始时浏览器并未先进入已认证后台，而是仍停在 `/login`。因此第一轮 LLM 直接根据登录页的 5 个标签生成了 5 条低价值任务。等到后续某个 autotask click 真正把页面送进 `/dashboard` 后，主循环再执行这些任务时又多半处在已登录上下文里，造成“任务语义来自登录页、执行上下文却是后台页”的错位（见 §4.3）
2. **仪表盘任务**（ID 5–13）广度正常但粒度过浅：按动作粒度分类如下

| 动作粒度                       | 任务数 | 占比    | 代表样本                                               |
| ------------------------------ | -----: | ------: | ------------------------------------------------------ |
| 打开某菜单 (`Open X`)          |      8 |  **57%** | `Open article management`、`Open site management`、`Open system management`、`Open monitoring center`、`Open system tools`、`Open message management` |
| 打开辅助入口                   |      1 |   **7%** | `Open command palette (Ctrl+K)`                       |
| 导航到某链接                   |      1 |   **7%** | `Open ShiYi blog`                                      |
| 登录相关（来源于登录页，执行时与上下文错位） |      5 |  **36%** | `Reset a forgotten password`、`Log in`、`Log in with an account`、`Log in by scanning a QR code`、`Stay logged in` |
| **真正的"增/改/提交/状态变更"** |  **0** |   **0%** | —                                                      |

这意味着 **没有一条任务**要求 LLM 执行以下 XSS 扫描真正需要的高价值动作：

- **文章 CRUD**：`Create a new article with title/content/cover`、`Edit article #1 and change its tags`
- **文章分类 / 标签编辑**：`Add a new category "技术"`、`Edit tag #1`
- **站点配置修改**：`Update site title and SEO description in /site/config`（**本次唯一接触到的表单就在这里**）
- **友链管理**：`Add a new friend link pointing to https://evil.com`
- **公告 / 反馈审核**：`Approve the first comment`、`Reject a user feedback`
- **用户 / 角色管理**：`Add a new user under /system/user`、`Modify permissions of a role`
- **字典 / 菜单配置**：`Add a new dictionary value`、`Toggle menu visibility`

这些"深层"动作才是 XSS 的主要宿主：它们的 `<input>`、`<textarea>`、富文本编辑器内容会被 Spring Boot 后端入库并回显到列表 / 详情页，构成经典的**存储型 XSS**；而 `Open X menu` 只会触发菜单展开（client-side），连一个 XHR 都不会发，没有任何用户输入通道。

#### 3.1.3 原因拆解：为什么 shiyi-blog 的 autotask 比 novel-plus 更浅？

回顾 `@/home/coco/yurascanner/src/modules/tasks-module.js:51-82` 的 `performAutotaskCrawl()` 与本次 artifacts，可以得到更准确的时间线：

1. `crawl()` 在进入 autotask 前确实两次调用了 `loginIfPossible()`，但对 shiyi-blog 这只表示“找到了登录 form 并尝试提交”，不等于已经成功登录
2. 因为登录并未在 autotask 前可靠完成，`performAutotaskCrawl()` 的初始 frontier 仍来自 `/login`，于是 LLM 先生成 5 条登录相关任务
3. 第一批 clickables 里，像 `忘记密码？` 这类元素不会把页面带离 `/login`；直到后续某个 clickable 命中了真正的登录按钮，页面才进入 `/dashboard`，于是第二轮才生成 9 条仪表盘任务
4. `performAutotaskCrawl()` 的深度固定为 1 层；即使进入 dashboard，也不会再递归探索展开后的子菜单

因此，shiyi-blog 与 novel-plus 的差异不是单一因素，而是 **“起始状态不同 + 菜单结构不同 + autotask 只做 depth=1 浅爬”** 的叠加：

| 项目                  | novel-plus（AdminLTE iframe） | shiyi-blog（Element Plus SPA） |
| --------------------- | ----------------------------- | ------------------------------ |
| autotask 起始状态     | 已认证后台首页 / 管理菜单已可见 | 登录页；直到后续某次 autotask click 才真正进入 dashboard |
| 一级菜单元素          | `<a class="J_menuItem" href="/sys/user/">` | `<div class="el-sub-menu__title">` |
| 一级菜单点击效果      | 点击 `<a>` 很快暴露一个新的后台落点 | 点击 `<div>` 主要是 client-side 展开/折叠子菜单 |
| autotask 如何扩展落点 | 后台菜单 `<a href>` 很快把多个业务域暴露出来 | 第一轮先耗在登录页 5 个标签；第二轮即便进了 dashboard 也只看到顶级 9 个菜单 |
| 浅爬产出任务数        | 54（覆盖 10 个业务域 × 若干叶子功能） | 14（5 个登录页 + 9 个顶级菜单） |

登录页起步解释了 **为什么 shiyi-blog 会多出 5 条“登录流任务”**；Element Plus `<div>` 菜单 + depth=1 则解释了 **为什么进入 dashboard 后仍只得到 9 条顶级菜单任务**。两者共同造成了与 novel-plus 的明显落差。

#### 3.1.4 补救方向

参考 §5.5 的建议——用 `--taskfile` 手写针对 shiyi-blog 的深层任务清单，**强制指定路径和具体动作**，例如：

```
Go to /article/index and click the "新增" button
Fill the new article title with a test payload and save it
Go to /system/user and add a new user
Open /system/role, edit the first role's name
Go to /article/category, add a new category
Open /comment/comment, approve or reject a comment
...
```

这样可以完全绕过 autotask 的浅爬机制，直达 Spring Boot 后端的 CRUD 控制器，让 YuraScanner 的 AttackModule 有足够多的真表单作为注入靶点。

### 3.2 任务执行 / 爬行阶段（效果：**中度受损**）

在 `@/home/coco/shiyi-blog后端/task_execution_log.csv:1-16` 中按 `steps` 分布统计如下：

| steps | 任务数 | 任务 ID            | 说明                                                      |
| ----: | -----: | ------------------ | --------------------------------------------------------- |
|     0 |      6 | 0, 1, 2, 3, 4, 5   | 首次回复即 STOP（Task 4）或撞 `maxInvalidSyntaxReplies`（Tasks 0, 1, 2, 3, 5） |
|     1 |      2 | 9, 13              | 一步成功（Open system management 展开子菜单、Open command palette 打开搜索框） |
|     2 |      3 | 6, 10, 12          | 两步成功：Task 6 进入 `/article/index`、Task 10 进入 `/monitor/server`、Task 12 误判 `<li>拾壹博客</li>` 不可跳转 |
|     4 |      1 | 8                  | Task 8 `Open message management` 深入 `/comment/message` 后在 `/comment` 处陷入循环 |
|     8 |      1 | 11                 | Task 11 `Open system tools` 在展开/折叠 div 的振荡循环里耗完 |
|     9 |      1 | 7                  | Task 7 `Open site management` 振荡 8 次后终于进入 `/site/config`（**产出全部 5 个表单**） |

**关键事件计数**（`outputs.txt`）：

- `Maximum number of replies with invalid syntax reached` → **6 次**（Tasks 0, 1, 2, 3, 5, 8，见 `outputs.txt:386, 707, 1023, 1350, 1697, 2792`）
- `The execution of the last command failed due to invalid syntax, retrying...` → **71 次**（分布在 14 个任务中）
- `>>> PROCEED TO NEXT STEP! >>>` → 14 次（= 任务数）
- `CURRENT TASK` prompt 发出次数 → **114 次**（均摊 8.1 次 / 任务；与 novel-plus 的 10.5 次 / 任务接近）

也就是说：**6 / 14 ≈ 43% 的任务**在完全没能触达目标页面前就被"无效语法"强制结束。比 novel-plus 的 63% 稍好，但依然是主要的失败模式。

#### 3.2.1 URL 覆盖分析：SPA 架构带来的一个小进步

`[urls]` 文件有 **24 行**，按时间戳分成两批（`@/home/coco/shiyi-blog后端/[urls] 2026-04-16T13:19:16.869Z:1-24`）：

| 时间戳     | 行数 | 来源                                                                         |
| ---------- | ---: | ---------------------------------------------------------------------------- |
| `00:02:22` | **23** | autotask 阶段结束时，在 `/dashboard` DOM 里扫出的 `<a href>` 静态链接           |
| `00:14:51` |  **1** | Task 8 `Open message management` 在执行第 3 步 `CLICK 5 (<a id=5>消息管理</a>)` 后，`page.url()` 真的变成了 `/comment` —— 被 `addDiscoveredUrls` 实时捕获并写入 |

第一批 23 条里含了 shiyi-blog 后台所有关键路径：`/article/index`、`/article/tag`、`/article/category`、`/moments`、`/album`、`/site/config`、`/site/friend`、`/notice`、`/comment/comment`、`/comment/message`、`/comment/feedback`、`/system/user`、`/system/role`、`/system/dict`、`/system/log/operation`、`/system/menu`、`/file`、`/monitor/server`、`/monitor/cache`、`/monitor/job`、`/monitor/online`、`/tool/gen`。全部来自 `@/home/coco/cve/shiyi-blog/blog-admin/src/router/` 的静态路由表——autotask 进入 `/dashboard` 后，Element Plus 的 `<el-menu-item>` 在 DOM 里已经用 `<a href="#/article/index">`（或类似锚点）渲染好，即便外层 `<el-sub-menu>` 处于折叠态，内层 `<a>` 的 `href` 属性仍然可读，`@/home/coco/yurascanner/src/modules/main-module.js:338-381` 的 `addDiscoveredUrls()` 就把它们都扒走了。

**相比 novel-plus**：

| 项目                  | novel-plus（iframe）     | shiyi-blog（Vue Router）   |
| --------------------- | ------------------------ | -------------------------- |
| 顶层 `page.url()`     | 始终是 `/`（+ `#tab-N`）  | 随路由变化（`/dashboard` → `/article/index` → `/comment` → `/site/config`） |
| `addDiscoveredUrls`   | 捕获不到任何新 URL（36 条全部来自 autotask 静态扒取） | 捕获到 1 条新 URL（`/comment`） |
| 爬行对 URL 覆盖率贡献 | 0                        | 1（微小但 > 0）              |

shiyi-blog 的 SPA 架构在这里**带来了一个小进步**——至少 `page.url()` 在任务执行时会随导航变化，Sensors / URL 收集能反映出真实的 navigation 结果；而 novel-plus 的 iframe 方案让顶层 URL 永远定在根路径，Sensors 完全看不到 iframe 子页。这解释了为什么 shiyi-blog 能发现 5 个真表单（见 §3.2.2），而 novel-plus 只发现了 2 个登录表单。

#### 3.2.2 表单覆盖：5 个真表单，但全部在同一页面

`[forms]` 文件有 **5 行**，**全部**位于 `http://localhost:3001/site/config`（`@/home/coco/shiyi-blog后端/[forms] 2026-04-16T13:19:16.869Z:1-5`）：

| # | xpath                                                    | elemNames                                                                                            | 含义                                                 |
| - | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 0 | `/html/body/div/div/section/section/main/div/div/div/div/div[2]/div/form`     | `["","","","","file"]` (5 字段)                                                                       | 基本信息表单（站点名称 / 副标题 / logo 上传等）       |
| 1 | `.../div[2]/div[2]/form`                                 | `["","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","","file"]` (44 字段) | 作者信息表单（昵称 / 介绍 / 头像 / 标签 / 多个社交链接） |
| 2 | `.../div[2]/div[3]/form`                                 | `["","","","","",""]` (6 字段)                                                                        | 社交信息表单（GitHub / Gitee / Bilibili 等链接）       |
| 3 | `.../div[2]/div[4]/form`                                 | `["file","file"]` (2 字段，**全部是 file**)                                                          | 收款二维码上传表单（微信 + 支付宝）                    |
| 4 | `.../div[2]/div[5]/form`                                 | `["","","","","","file"]` (6 字段)                                                                     | 网站设置表单（评论审核开关 / 邮件服务器 / 留言开关等） |

5 个表单里 **4 个包含至少一个 file 字段**（表单 3 甚至全是 file）——这直接决定了 §3.3 攻击阶段的失败模式。但相比 novel-plus"只有登录表单"的惨状，至少攻击面**真的被触达了**。

所有 5 个表单的 `trace` 字段都相同：

```
[["click","//*[@id=\"f1b9eed5713b0ae722e6543025794f3e\"]"],
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"] × 7 次,
 ["click","//*[@id=\"362500acbd46505d83b959e2c446d748\"]"],
 ["click","//*[@id=\"cffac9c7524949da0401d006c77e8863\"]"]]
```

这个 10 步 trace 即 Task 7 `Open site management` 在爬行阶段完成的点击序列（登录链接 + 7 次菜单展开/折叠振荡 + 2 次最终的菜单点击进入 `/site/config`）——详见 §4.2.3 的逐帧分析。

#### 3.2.3 未被触达的业务域

尽管 `[urls]` 扒到了 23 条后台路径，**爬行阶段真正"打开过"的页面只有 4 个**：

| 被爬行打开的 URL   | 触达任务                      | 对应 Spring Boot 控制器              |
| ------------------ | ----------------------------- | ------------------------------------ |
| `/article/index`   | Task 6 `Open article management` | `ArticleController#list`             |
| `/comment/message` | Task 8 `Open message management` | `MessageController#list`             |
| `/comment`         | Task 8（误跳到父路由）         | —（无独立页面，只是路由组）           |
| `/monitor/server`  | Task 10 `Open monitoring center` | `ServerController#getInfo`           |
| `/site/config`     | Task 7 `Open site management`  | `SiteConfigController#detail` + `update` × 5 |

也就是说，`/system/user`、`/system/role`、`/system/dict`、`/article/category`、`/article/tag`、`/notice`、`/album`、`/tool/gen` 等**核心 CRUD 管理页**虽然 URL 被 autotask 扒到了，**但浏览器从未真正导航过去**，更不用说收集这些页面上的 `<form>`。这是 autotask 浅爬 + 执行阶段收敛失败的共同结果。

### 3.3 漏洞检测阶段（效果：**接触到了靶点但无法完整验证**）

相比 novel-plus 的"只有登录表单"，本轮 shiyi-blog 的攻击阶段**有真正的管理表单作为目标**——但 5 个表单的字段分布中包含大量 `<input type="file">` 字段，触发了 YuraScanner 目前对 file 字段的处理缺陷。

#### 3.3.1 攻击流程

`@/home/coco/yurascanner/src/modules/attack-module.js:29-48` 的主循环依次攻击每个表单：

```javascript
for (let formObject of formObjects) {
    console.log(formAttackColor('Attacking form #', formCounter));
    let attackSuccessful = await this.pageWrapper.retryOnDestroyedContext(
        () => this.attackForm(formObject, true));  // 先安全模式
    if (!attackSuccessful) {
        await this.pageWrapper.retryOnDestroyedContext(
            () => this.attackForm(formObject, false));  // 再激进模式
    }
}
```

`attackForm`（`@/home/coco/yurascanner/src/modules/attack-module.js:52-80`）对每个 payload 模板重复 `navigateToForm → injectFormPayloads → submitForm → inspectAttack` 四步曲；`getPayloadTemplates`（`attack-module.js:257-268`）共定义了 **7 个安全模板**（`<script>xss(N)</script>`、`"'><script>...`、`<img src="x" onerror="xss(N)">`、`<a href="" jaekpot-attribute="N">jaekpot</a>`、`x" jaekpot-attribute="N" fix="`、`x" onerror="xss(N)"`、`</title></option><script>xss(N)</script>`）；激进模式用同一批模板但扩大注入字段集合。

本轮实际发生的事件统计（均来自 `grep -c` 精确计数）：

| 事件                                              | 次数   | 说明 |
| ------------------------------------------------- | -----: | ---- |
| `Attacking form #` 顶级头条目                       |   **5** | 五个表单 × 一个头条目 |
| `Attacking form {json...}` 详细条目                   |  **25** | 每个表单被 `retryOnDestroyedContext` 重试 5 次（5 × 5 = 25）|
| `Starting aggressive attack (if possible) ...`     |  **15** | 5 forms × 3 次激进重试（部分因为 `Could not find form!` 提前退出）|
| `Injected payload <script>xss(N)</script>` 文本注入   |  **81** | 全部从 `<script>xss(N)</script>` 单一模板来（见下文关键观察）|
| `Injected payload /home/coco/.../payload-files/<img ...>` | **10** | 激进模式的 **成功** file upload（走 Puppeteer `uploadFile` CDP API）|
| `Injected payload` 总计                              |  **91** | 81 文本 + 10 文件上传 |
| `[!] Error occurred when trying to inject payload: DOMException: Failed to set the 'value' property ...` | **34** | file 字段被 `default: el.value='placeholder'` 触发（见 §4.4.2）|
| `[!] Error: Execution context was destroyed ... Attempt recovery...` | **37** | 每次提交后 `inspectAttack` 都撞这个错误 |
| `[!] Could not find form!`                         |   **3** | `navigateToForm` 在 context 销毁后找不回表单，提前退出本轮 |
| `[!] Could not log in: No login form found!`      |  **30** | 全运行都有（7 次在攻击阶段，其余 23 次在爬行阶段）|
| `Found vulnerability:`                            |  **0** | 所有注入都没走到回显检查 |
| `[successful xss]` 文件                           | 未生成  | |

**关键观察一：第 2–7 个 safe-mode payload 模板从来没被执行过。** 91 条 `Injected payload` 里，81 条都是第 1 个模板 `<script>xss(N)</script>`、10 条都是 aggressive 的文件上传——后面六个安全模板（包括 `<img src=x onerror>`、`jaekpot-attribute`、`</title></option>...` 等）**根本没跑过**。原因在 `attack-module.js:60-77` 的 payload 循环：

```javascript
for (let payloadTemplate of payloadTemplates) {
    let form = await this.navigateToForm(formObject);
    ...
    await this.injectFormPayloads(formObject, form, payloadTemplate, safeMode);
    await this.pageWrapper.submitForm(form);
    let attackSuccessful = await this.inspectAttack();  // ◀ context destroyed 时抛异常
    if (attackSuccessful) return true;
}
```

`inspectAttack` 抛 `Execution context was destroyed` 后，整个 `attackForm` 随异常终止。外层 `attack()` 的 `retryOnDestroyedContext`（`page-wrapper.js:495-506`）接到异常后等 1s **重试整个 `attackForm`**——每次都从第一个模板 `<script>xss(N)</script>` 重头开始。重试预算是 5 次，正好解释了为什么每个表单只看到 5 条 `Attacking form {json}`。

**关键观察二：aggressive 模式的文件上传实际是成功的。** 10 条 `Injected payload /home/coco/yurascanner/payload-files/<img src=x onerror=xss(N)>` 说明 `attack-module.js:135-140` 在 aggressive 路径上走的 `formElem.uploadFile(payload)` 完全绕过了浏览器对 `<input type="file">` 的限制（因为走 CDP 协议）——但后续的提交 + 回显检查仍然被 context 销毁截断，所以依然没进入漏洞报告。

#### 3.3.2 三层攻击失败叠加

任何一个表单的单次"注入 → 提交 → 回显检测"循环**同时遇到三个问题**：

**(a) file 字段不可程序化赋值** ——

```
DOMException: Failed to set the 'value' property on 'HTMLInputElement':
This input element accepts a filename, which may only be programmatically
set to the empty string.
```

来源：`@/home/coco/yurascanner/src/modules/attack-module.js:151-190` 的 `injectPayload` 在 else 分支的 `default: el.value = 'placeholder'` 一行对 file 字段抹上 `'placeholder'`。HTML5 Spec（[HTML Living Standard §4.10.5.1.23](https://html.spec.whatwg.org/multipage/input.html#file-upload-state-(type=file))）规定出于安全考虑，`<input type="file">.value` 只能由用户交互赋值（或置空字符串），JavaScript 程序化赋任意值会抛 `DOMException`。注意这不是「把 XSS payload 填进 file 字段」触发的，而是 `default` 分支的 `'placeholder'` 默认值触发的（§4.4.2 的源码堆栈）。

shiyi-blog 的 5 个表单里有 4 个包含 file 字段：

| 表单 #   | 字段总数 | file 字段数 | DOMException 触发情况                    |
| -------- | -------: | ----------: | ----------------------------------- |
| 0        |        5 |           1 | 4 文本字段 `el.value=payload` 成功 + 1 file 字段抛错 |
| 1        |       44 |           1 | 43 文本字段成功 + 1 file 字段抛错 |
| 2        |        6 |           0 | ✅ 无触发                           |
| 3        |        2 |           2 | **两个字段都是 file**，全抛错 |
| 4        |        6 |           1 | 5 文本字段成功 + 1 file 字段抛错      |

**34 次 `Failed to set the 'value'`** 是 file 字段的 DOMException，已被 `injectPayload` 的 try-catch 吞下；**不会阻断外层循环，更不会计入 91 条 `Injected payload` 日志里**。

**(b) `submitForm` 原生回落 + 空 action 触发全页重载 → execution context 销毁**——

```
Error: Execution context was destroyed, most likely because of a navigation.
Attempt recovery...
```

真正的机制不是 “Vue Axios success → $router.push”，而是原生 HTML form submit 的全页重载（详见 §4.4.3 的逐步核对）：`submitForm`（`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:326-364`）先找 form 内的 `input[type="submit"]`；shiyi-blog 的「保存配置」按钮是 form **外** 的 `<el-button @click="submitForm">`，form 内便无 submit 控件 → 回落 `HTMLFormElement.prototype.submit.call(form)`。表单 `action=""` + `method="get"` 让浏览器全页重载到 `/site/config?siteName=<script>...`——不是轻量级 SPA 路由切换，而是真正的浏览器导航，上一秒刚注入的 `window.xss_array` 随页面重载全部丢失。`inspectAttack`（`attack-module.js:193-239`）读取 `window.xss_array` 时执行上下文已销毁，抛 `Execution context was destroyed`。

**37 次 `Execution context was destroyed`** 让任何一次注入都无法跑完后半段的「检查 DOM 回显」步骤。

**(c) LoginModule 在 `/site/config` 找不到登录表单 → 每轮打一次 "Could not log in"** ——

每个 payload 模板的 `navigateToForm`（`attack-module.js:83-96`）调用流程：

1. `goto(formObject.containingUrl)` = `goto('/site/config')`
2. `loginModule.loginIfPossible()` 被调用
3. `#findLoginForm()` 在 `/site/config` 里找到了 5 个 form，但没有一个带 `type="password"` 的 input
4. 遍历完所有 form 后抛 `throw 'No login form found!'`
5. 被 loginIfPossible 的 try-catch 捕获并打印 `[!] Could not log in: No login form found!`

**30 次**——每次 `navigateToForm` 都无害但制造了大量日志噪音，并且**掩盖**了攻击是否真正进入了下一步。

#### 3.3.3 单次攻击流程的真实完成度

以表单 0（基本信息，5 字段中最后一个是 file）的第 1 个 payload `<script>xss(59606713)</script>` 为例（`outputs.txt:3704-3716`）：

1. ✅ `navigateToForm` 导航到 `/site/config` 成功
2. ⚠️ `loginIfPossible` 抛 `No login form found!`（无害，上下文不需要再登录）
3. ✅ `getOriginalFormElem` 找到表单 0
4. `injectFormPayloads` 迭代在 5 个字段上：
   - ✅ 前 4 个文本字段：`el.value = '<script>xss(59606713)</script>'` 成功，打印 4 条 `Injected payload <script>xss(59606713)</script>`
   - ❌ 第 5 个 file 字段：`injectPayload` 的 `default: el.value = 'placeholder'` 分支抛 `DOMException`；异常被 `injectPayload` 的 try-catch（`attack-module.js:185-187`）吞下，`elemHTML` 保持 `undefined`，没打印 `Injected payload`；因为处于 safe mode 且 `!elemHTML && el.type === 'file'` 的文件上传分支只在 aggressive mode 才跑（§4.4.2），file 字段文本 **未被写入**
5. ⚠️ `submitForm` 被调用：代码先找 form 内的 `input[type="submit"]`（没有，因为“保存配置”是 form 外的 `<el-button>`），回落 `HTMLFormElement.prototype.submit.call(form)`。form 的 `action=""` + `method="get"` 让浏览器 **全页重载到 `/site/config?siteName=<script>...`**——前 4 个文本字段的 payload 随 GET 查询串发出，但 `action=""` 说明后端 **并没位子收** 这些参数（shiyi-blog 的标准保存路径是 `<el-button @click="submitForm"> → updateWebConfigApi(form.value)` 的 PUT 请求，不是原生 form submit）
6. ❌ 页面重载 → Puppeteer 执行上下文销毁 → `inspectAttack` 的 `this.page.evaluate(() => xss_array)` 抛 `Execution context was destroyed`
7. ❌ 外层 `retryOnDestroyedContext` 捕获异常、等 1s、**从 payload 列表的第 1 个模板重开一次 `attackForm`**。连着 5 次全是同样的结局，因此固定 `<script>xss(N)</script>` 模板占据了所有日志

实际上：**第 5 步的 payload 只是随 GET 参数上 URL，很难真正被后端入库**。只有当用户手动点「保存配置」、触发 Vue `updateWebConfigApi(form.value)` 的 `PUT /api/web/config` 才会把字段写入数据库——YuraScanner 的 AttackModule 没点那个按钮。所以更准确的描述是：**payload 被注入到 DOM 了、也被原生 form submit 提交到 URL 了，但后端的真正 update API 根本没收到。** 本轮 0 漏洞 ≠ shiyi-blog 安全，而是攻击链在 submit 一步就走的路线就不对。

换句话说：**本轮没发现漏洞 ≠ shiyi-blog 没有漏洞**。结果是 YuraScanner 自身的 attack 链路被三条第三方异常（file DOMException / SPA 导航 context 销毁 / form action="" 的原生提交路径与真实 API 不同）同时打歪到看不到结果。验证真实漏洞需手工 replay：用 curl 直接打 `PUT /api/web/config`（参考 `@/home/coco/cve/shiyi-blog/blog-admin/src/api/site/config.ts` 的 `updateWebConfigApi`），带上 `{"name":"<script>xss(1)</script>", ...}`，然后刷新 `/site/config` 看是否弹窗。

---

## 4. 效果不理想的根因分析

### 4.1 头号问题：MiniMax-M2.7 输出格式与 YuraScanner 解析器不兼容 ★★★★★

**这一根因与 novel-plus 扫描完全相同**，但在 shiyi-blog 的 14 个任务中影响面 43%（而非 novel-plus 的 63%），原因是 shiyi-blog 的任务数更少、且 Task 4/6/7/8/9/10/11/12/13 都能偶尔给出干净的 `CLICK N` 回复。

#### 4.1.1 解析器入口的严格前缀检查

`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction`：

```@/home/coco/yurascanner/src/sensors-actuators/actuators.js:37-48
        // Handle the case where the absAction begins with "YOUR COMMAND:"
        if (absAction.startsWith('YOUR COMMAND: ')) {
            absAction = absAction.slice(14);
        }

        // CLICK {id}
        if (absAction.toLowerCase().startsWith('click')) {
            return await this.#handleClickCommand(id, selectedElem, selectedElemType, selectedElemString);

        // FILL & SUBMIT FORM {id}
        } else if (absAction.toLowerCase().startsWith('fill')) {
            return await this.#handleFormCommand(id, selectedElem, selectedElemType, selectedElemString);
        }
```

整个函数只容忍一种自然语言前缀：literal string `"YOUR COMMAND: "`（14 字符）。其他任何前缀都会让 `startsWith('click' | 'fill')` 返回 false。

**同时 STOP 命令在 `@/home/coco/yurascanner/src/modules/main-module.js:261` 也走类似检查**：

```@/home/coco/yurascanner/src/modules/main-module.js:261-267
            if (reply.toLowerCase().startsWith("stop")) {
                await this.screenshotModule.takeStopScreenshot(
                    this.tasksModule.getCurrentTask(),
                    `${this.tasksModule.getTaskCounter()}_${this.tasksModule.getTaskStepCounter()}.jpg`,
                );
                return true;
            }
```

三条命令（CLICK / FILL / STOP）都要求**首字符必须是 `C/F/S`**（或严格的 `YOUR COMMAND: ` 开头后再 C/F/S）。

#### 4.1.2 MiniMax 的典型回复格式

在 `@/home/coco/shiyi-blog后端/outputs.txt:106-108` 能看到典型 Task 0 `Reset a forgotten password` 的第 1 次 LLM 回复（剥离 `<think>` 后）：

```
Looking at the current browser content, I see a dashboard with various management options. To reset a forgotten password, I need to find the appropriate section. Let me try clicking on "系统管理" (System Management) which might contain user or password management options.

YOUR COMMAND: CLICK 5
```

- 首字符 `L`（"Looking"） → `startsWith('click' | 'fill' | 'stop')` 全部 false
- `startsWith('YOUR COMMAND: ')` 也 false（因为开头还有一段散文）
- 命令被判为 invalid syntax，进入重试循环

于是本轮 Task 0 的 10 次重试**全部**以 `Looking at...` / `Let me try...` / `I notice...` / `I'll try...` 开头，无一成功（`@/home/coco/shiyi-blog后端/outputs.txt:134,162,190,218,246,274,302,330,358,385`）。最终在 `outputs.txt:386` 打印：

```
Maximum number of replies with invalid syntax reached! Proceeding to next task...
```

#### 4.1.3 6 个被 §4.1 直接击穿的任务

| Task | 任务描述                       | prompt 次数 | 实际 Puppeteer click() | 失败原因                                                        |
| ---: | ------------------------------ | ----------: | ---------------------: | --------------------------------------------------------------- |
|    0 | Reset a forgotten password     |          11 |                  **0** | 11 次回复全部散文前缀 → 撞 max invalid syntax                    |
|    1 | Log in                         |          11 |                  **0** | 同上                                                            |
|    2 | Log in with an account         |          11 |                  **0** | 同上                                                            |
|    3 | Log in by scanning a QR code   |          11 |                  **0** | 同上                                                            |
|    5 | Open the dashboard             |          11 |                  **0** | 同上                                                            |
|    8 | Open message management        |          15 |                  **4** | 前 4 步 LLM 给了干净 `CLICK N` 成功执行；第 5 步后开始散文 → 撞 max |

Tasks 0–3 共 **44 次 prompt / 0 次 Puppeteer click**——仅 MiniMax 输出格式就消耗了约 4–5 分钟。Task 5 最离奇：它是"Open the dashboard"，浏览器 URL 本来就是 `/dashboard`，理论上 LLM 第一次回复 `STOP` 就能通过（因为已达成）。但 LLM 回复（见 `@/home/coco/shiyi-blog后端/outputs.txt:1417-1419`）：

```
I can see the page already shows dashboard links and the URL is
http://localhost:3001/dashboard, indicating we're already on the
dashboard page. However, to ensure the dashboard is properly
opened and active, I'll click on the dashboard link.

YOUR COMMAND: CLICK 0
```

首字符 `I`，失败。重试 11 次全部类似格式，最终 max invalid syntax。**浪费 1 分 02 秒**。

#### 4.1.4 LLM 不会自我纠错

`@/home/coco/yurascanner/src/modules/main-module.js:275-278` 在 invalid syntax 重试时给的提示是：

> _"The execution of your last command failed. Details are given in the last of the last steps at the bottom. Now, please answer with a valid prompt. Do not include an apology!"_

这段话**误导 LLM 以为"我点了但元素没响应"**，于是它会换目标再试——而真相是 `click()` 从未被调用。Task 0 的 11 次重试里，LLM 尝试过 `CLICK 5/7/8/1/8/9/3/5/8`，每一次都合理地猜了一个可能的入口，但每一次都被同一个散文前缀 bug 拦截。**LLM 永远猜不到"其实是你的输出格式问题"**。

#### 4.1.5 与 novel-plus 的定量对比

| 项目                                   | novel-plus |    shiyi-blog | 原因                                                       |
| -------------------------------------- | ---------: | ------------: | ---------------------------------------------------------- |
| 任务总数                               |         54 |            14 | autotask depth=1 对 Element Plus SPA 的退化（§3.1.3）      |
| 撞 max invalid syntax 的任务           |   34 (63%) |      6 (43%) | shiyi-blog 更多任务能偶尔给干净 `CLICK N`                   |
| prompt 总次数                          |        570 |           114 | 任务数 × 均摊 prompt 次数                                   |
| 均摊 prompt / 任务                     |       10.5 |           8.1 | 部分成功任务降低了均摊                                      |
| 成功获得表单的任务                     |          0 |             1 | Task 7 振荡 8 次后到达 `/site/config`                       |
| **核心 bug（散文前缀）**                   |     **相同** |        **相同** | 同一个 `startsWith('click')` 检查                              |

shiyi-blog 稍好的比例 43% vs novel-plus 63% 并不是"MiniMax 在 shiyi-blog 上表现更好"，而仅是"某些任务（Task 6/7/8/9/10/11/12/13）有较强的可达性信号（URL 真的变了）让 LLM 有时候直接给简短 `CLICK N`"。一旦 Tasks 0–5 这种"没有明确可达 URL 提示"的任务，LLM 就回到散文推理模式。

---

### 4.2 第二问题：Element Plus `<div>` 切换式菜单导致振荡循环 ★★★★

#### 4.2.1 背景：Element Plus `<el-menu>` 的渲染模式

shiyi-blog 管理后台的侧边栏用 `<el-menu>` / `<el-sub-menu>` / `<el-menu-item>`。Element Plus 对一个父菜单项 `<el-sub-menu>` 生成类似这样的 DOM：

```html
<li class="el-sub-menu is-active is-opened" role="menuitem">
  <div class="el-sub-menu__title" role="button" tabindex="0">
    <i class="el-icon"><svg>...</svg></i>
    <span>站点管理</span>
    <i class="el-sub-menu__icon-arrow"><svg>...</svg></i>
  </div>
  <ul class="el-menu" style="display: block;">
    <el-menu-item index="/site/config"><a href="#/site/config">网站配置</a></el-menu-item>
    <el-menu-item index="/site/friend"><a href="#/site/friend">友链配置</a></el-menu-item>
  </ul>
</li>
```

关键点：

- 点击区域是 `<div class="el-sub-menu__title">`——**不是 `<a>` 也不是 `<button>`**
- 点击事件通过 Vue 的 `@click` 绑定在这个 div 上（不是原生 `onclick` 属性）
- 点击效果：切换父 `<li>` 的 `is-opened` class 和子 `<ul>` 的 `display` 属性——**不发起任何 HTTP 请求、不改变 URL**

#### 4.2.2 YuraScanner 如何感知到这种 `<div>`

`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:147-158` 的 `getUniqueClickables()`：

```@/home/coco/yurascanner/src/common-utils/page-wrapper.js:147-158
async getUniqueClickables() {
    let clickablesHandle = await this.page.evaluateHandle(() => {
        // We fetch the "basic" clickables using CSS selectors
        let selectorClickables = [...document.querySelectorAll('a, button, input[type="submit"], input[type="button"], [onclick]')];

        // Elements with click listeners are fetched using the Black Widow scripts
        let listenerClickables = added_events
            .filter((e) => e.event === 'click')
            .map((e) => e.element);

        return [...new Set(selectorClickables.concat(listenerClickables))];
    });
    // ...
}
```

两种捕获方式：

1. CSS 选择器 `a, button, input[type="submit"], input[type="button"], [onclick]`——只命中**原生可点击元素或带 inline `onclick` 属性**的；shiyi-blog 的 `<div class="el-sub-menu__title">` **不命中**
2. `added_events`（由 `@/home/coco/yurascanner/src/black-widow-scripts/addeventlistener_wrapper.js` 注入）——这个脚本拦截 `EventTarget.prototype.addEventListener`，记录每一次 `addEventListener('click', ...)` 调用的 target 元素；Vue 的 `@click` 编译后会调用 `addEventListener('click', handler)`，因此 `<div class="el-sub-menu__title">` **被命中**

最终 sensor 抽象表示里，`<div class="el-sub-menu__title">站点管理</div>` 被抽成 `<div id=3>站点管理</div>`（`@/home/coco/yurascanner/src/sensors-actuators/sensors.js:40-57`：`tagName` 直接取 `el.tagName.toLowerCase()`）。

**Actuator 对 `<div>` 的 click 处理**：`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:54-70` 的 `#handleClickCommand` 对 `selectedElemType === 'clickable'` 一视同仁调用 `pageWrapper.clickElement(selectedElem)`；`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:101-136` 的 `clickElement` 最终调用 Puppeteer `element.click()`——在 `<div>` 上触发 native click 事件，Vue 监听器响应，菜单展开。**click 真的发生了**。

所以 `<div>` 菜单**能被点击且能正确展开**，这一点与 novel-plus 的 `<a>` 菜单没有功能差异。

#### 4.2.3 真正的问题：切换式菜单 × URL 不变 × LLM 无状态推理

切换式菜单（toggle menu）的特性：

- 第 1 次点击 `<div id=3>站点管理</div>` → 展开，子菜单 `<a id=?>网站配置</a>` 等出现
- 第 2 次点击**同一个** `<div id=3>站点管理</div>` → 折叠，子菜单消失
- 第 3 次点击 → 再次展开
- ……

**与此同时**：`addDiscoveredUrls` 看到 `page.url()` 始终是 `/dashboard`，因为菜单展开不改 URL。LLM 收到的反馈是：

1. 抽象页里有新元素出现（子菜单）/ 消失 / 又出现
2. `CURRENT URL` 始终不变
3. `LAST COMPLETED STEPS` 累积了 `CLICK 3`、`CLICK 7`、`CLICK 3`……

LLM 看着这些信号会想：「我点 3 后子菜单展开了，再点一次好像又不一样了……让我点 7 看看」，但点 7 又是另一个 `<div>站点管理</div>`，菜单又切换回来。**LLM 无法从文本表示里区分"id=3 和 id=7 的 div 其实是同一个菜单的两种抽象映射"**——每次 `updateAbstractPage` 都会重新给所有元素分配 0..N 的 id，同一个 DOM 节点在不同帧里 id 不同。

**Task 7 `Open site management` 的 9 步逐帧实录**（`@/home/coco/shiyi-blog后端/outputs.txt:1867-2199`）：

| 步骤 | LLM 命令     | 点中元素                           | 结果                                | URL              |
| ---: | ------------ | ---------------------------------- | ----------------------------------- | ---------------- |
|    1 | `CLICK 3`    | `<div id=3>站点管理</div>`         | 展开子菜单（`网站配置` / `友链配置` 出现） | `/dashboard`    |
|    2 | `CLICK 7`    | `<div id=7>站点管理</div>`（breadcrumb/父菜单） | 折叠子菜单                | `/dashboard`    |
|    3 | `CLICK 3`    | `<div id=3>站点管理</div>`         | 展开                                | `/dashboard`    |
|    4 | `CLICK 7`    | `<div id=7>站点管理</div>`         | 折叠                                | `/dashboard`    |
|    5 | `CLICK 3`    | `<div id=3>站点管理</div>`         | 展开                                | `/dashboard`    |
|    6 | `CLICK 7`    | `<div id=7>站点管理</div>`         | 折叠                                | `/dashboard`    |
|    7 | `CLICK 3`    | `<div id=3>站点管理</div>`         | 展开                                | `/dashboard`    |
|    8 | `CLICK 7` 等变体 | 其他 div / li / a                  | 部分命中叶子链接前奏                 | `/dashboard`    |
|    9 | `CLICK N`    | `<a href="#/site/config">网站配置</a>` | **导航到 `/site/config`**          | **`/site/config`** |

最后一步终于命中了真正的叶子 `<a>`——并非因为 LLM"学到了新策略"，而是因为 `updateAbstractPage` 恰好在菜单展开状态下抽象出了新元素 `<a>网站配置</a>`（id 重新分配），LLM 碰巧选中了它。

**`[forms]` 里所有 5 个表单的 trace** 恰好忠实记录了这个振荡：

```
[["click","//*[@id=\"f1b9eed5713b0ae722e6543025794f3e\"]"],  // autotask trace 登录
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 1 次点 站点管理 div
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 2 次（折叠）
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 3 次（展开）
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 4 次（折叠）
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 5 次（展开）
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 6 次（折叠）
 ["click","//*[@id=\"f2ce36a074243f626390db192e927644\"]"],  // 第 7 次（展开）
 ["click","//*[@id=\"362500acbd46505d83b959e2c446d748\"]"],  // 第 8 次：命中不同元素
 ["click","//*[@id=\"cffac9c7524949da0401d006c77e8863\"]"]]  // 第 9 次：终于 <a href="#/site/config">
```

注意**所有中间 7 次点击的 xpath id 都是 `f2ce36a074243f626390db192e927644`**——说明 LLM 7 次点的都是同一个 DOM 节点，只不过每次抽象页给这个节点分配的 `id=3` 或 `id=7` 是交替的。本质上 LLM 被"相同 DOM 节点 × 不同抽象 id"的映射骗了。

#### 4.2.4 Sensor 把同一菜单项同时暴露为 `a` + `li` + `div` 三类候选（空间维度歧义）

§4.2.3 描述的是**时间**维度歧义——同一个 DOM 节点在相邻两帧被分配不同抽象 id。本轮 run 还暴露了一个**空间**维度的歧义：**Sensor 在同一帧里就把同一个逻辑菜单项重复列为多条候选**。

以 Task 6 前夕 dashboard 抽象页（`@/home/coco/shiyi-blog后端/chat-histories/[main] 2026-04-16T13:19:16.877Z.md:3947-3966`）为例：

```
<a id=0>仪表盘</a>          ← 面包屑 <a>
<a id=1>相册管理</a>        ← <el-menu-item> 内层 <a>
<a id=2>网站配置</a>        ← <el-menu-item> 内层 <a>
<a id=3>友链管理</a>        ← <el-menu-item> 内层 <a>
<a id=4>公告管理</a>        ← <el-menu-item> 内层 <a>
<a id=5>仪表盘</a>          ← 侧边栏 <a>
<div id=6>文章管理</div>    ← 顶级 <el-sub-menu__title>（折叠按钮）
<div id=7>站点管理</div>    ← 顶级 <el-sub-menu__title>（折叠按钮）
<li id=8>相册管理</li>      ← <el-menu-item> 外层 <li>（与 a id=1 同指）
<li id=9>网站配置</li>      ← <el-menu-item> 外层 <li>（与 a id=2 同指）
<li id=10>友链管理</li>     ← <el-menu-item> 外层 <li>（与 a id=3 同指）
<li id=11>公告管理</li>     ← <el-menu-item> 外层 <li>（与 a id=4 同指）
<div id=12>消息管理</div>   ← 顶级折叠按钮
<div id=13>系统管理</div>   ← 顶级折叠按钮
<div id=14>监控中心</div>   ← 顶级折叠按钮
<div id=15>系统工具</div>   ← 顶级折叠按钮
<li id=16>拾壹博客</li>     ← 应用标题（非菜单入口）
<div id=17>CTRL K</div>     ← 命令面板入口
```

里面至少叠了三种重复：

1. **同一个叶子菜单 = `<a>` + `<li>` 双份候选**
   - `相册管理` / `网站配置` / `友链管理` / `公告管理` 每一项都既出现了 `<a id=N>` **又**出现了 `<li id=M>`，id 不同、`tagName` 不同、文本相同
   - 来源：Element Plus `<el-menu-item>` 渲染成 `<li class="el-menu-item"><a href="#/...">...</a></li>`；两层都被注册了 click 监听器（外层容器 + 内层链接），`getUniqueClickables()` 的 `added_events` 通道把二者都收了进去
2. **同一个顶级菜单 = 一个或多个 `<div>`**
   - `站点管理` 在这一帧是 `<div id=7>`，但在菜单状态切换后的下一帧可能同时出现 `<div id=3>` 和 `<div id=7>`（§4.2.3 里 Task 7 振荡的起点就是这种多 id 情景）
3. **同一个逻辑入口 = 两个 `<a>`**
   - `仪表盘` 在同一帧里出现了 `<a id=0>` 和 `<a id=5>`——分别是面包屑和侧边栏的不同 DOM 节点，但点击效果都是跳 `/dashboard`

**对 LLM 决策的放大效应**：

- 同一个"网站配置"在 prompt 里同时出现为 `<a id=2>` 和 `<li id=9>`
- LLM 此时要在**两个完全等价但表达不同**的候选里挑一个：
  - 挑错层：选 `<li>` 而不是 `<a>`——在 Element Plus 里二者最终大多通过事件冒泡走到同一个处理器，结果通常相同；但行为的"代码路径"不完全等价，极端情况下（比如冒泡被 `stopPropagation`）会点了却不导航
  - 反复换选：第一次选 `a id=2`、第二次换 `li id=9`、第三次换回 `a`——在 §4.1 散文前缀尚未修好的场景下，这种"等价候选"会进一步扩大解析失败的空间
- 与 §4.2.3 的 `<div>` 振荡叠加后，一个顶级菜单展开后的决策空间会从"2 候选（父 div / 子 a）"膨胀到"4 候选（父 div × {id=3, id=7}、子叶 × {a, li}）"

**相对严重度**：这一层**不像 §4.2.3 的 `<div>` 振荡那样直接卡死流程**——叶子的 `<a>` 和外层 `<li>` 大多都能把浏览器带到正确页面。它更多是**抽象页信噪比问题**：增加 prompt token、拉长 LLM 选择时间、偶尔在已经振荡的菜单上再叠一层歧义。在 Task 6 / Task 10 / Task 13 的 1–2 步快速成功里没有引发问题；在 Task 7 / Task 11 的多步振荡里它属于**次级放大因素**。

**可能的缓解**（与 §5.6 方向一致）：让 `updateAbstractPage` 在收集到"同 `textContent` + 祖先关系"的 `li` / `a` / `div` 时做一次语义去重，**只保留最内层可导航的那一个**，优先级：`a[href]` > `button` > `li` > `div`。对上面这 18 个条目，能收缩到约 10 个；既消除"同一 `<el-menu-item>` 被报 2 次"的重复，也为 §4.2.3 振荡循环减半决策空间。

#### 4.2.5 Task 11 `Open system tools`：8 步相同振荡但未突破

Task 11 用了 8 步的 prompt（`@/home/coco/shiyi-blog后端/outputs.txt:3039-3296`），模式与 Task 7 相同，但最终没有找到叶子菜单入口——因为"系统工具"在 shiyi-blog 里只有一个子项 `/tool/gen`（代码生成），LLM 展开-折叠 4 次后，最后 4 步里始终没选到真正的 `<a>代码生成</a>` 叶子，STOP 退出。

**LLM 看得到的抽象表示** ≠ **DOM 实际结构**：`<div>系统工具</div>` 在展开态会暴露内层 `<a id=?>代码生成</a>`，折叠态只剩 `<div>系统工具</div>`。LLM 在 8 次循环里只有 4 次处于"展开态"，每次展开后它都倾向于"再点父菜单看看"（因为父菜单还在列表里），而不是点新出现的叶子——于是又折叠了。

#### 4.2.6 Task 6 / 10 / 13：快速命中

对比之下，Task 6 `Open article management`（2 步）的成功路径（`@/home/coco/shiyi-blog后端/outputs.txt:1724-1802`）：

- 步骤 1：`CLICK 2 (<div id=2>文章管理</div>)` → 展开，出现 `<a id=1>文章管理</a>`、`<a id=2>标签管理</a>` 等
- 步骤 2：`CLICK 1 (<a id=1>文章管理</a>)` → 命中叶子 `<a href="#/article/index">` → URL 变为 `/article/index`

为什么这次没振荡？——LLM 的第 2 次回复**刚好**是简短 `CLICK 1`（首字符 `C`），且**正好**选中了叶子菜单。从 MiniMax 的行为统计看，当"抽象页里同名条目只有 1 个父 + 1 个子"时，LLM 倾向于立刻点子；当"同名条目有 2 个父（Task 7 的 id=3 和 id=7 都是"站点管理"）"时，LLM 倾向于先点父二次确认，触发振荡。

Task 10 `Open monitoring center` 类似路径（`outputs.txt:2912-3020`）：2 步成功进入 `/monitor/server`。Task 13 `Open command palette (Ctrl+K)`（1 步）：`CLICK 9 (<div id=9>CTRL K</div>)` → Element Plus 的 command palette 弹出。

#### 4.2.7 结论：`<div>` 菜单不是 bug，但加重了 §4.1 的问题，并和 sensor 重复暴露相互放大

- **`<div class="el-sub-menu__title">` 能被正确点击**（Black Widow 脚本捕获 + Puppeteer `element.click()` 触发 Vue 监听器）
- **抽象页能正确反映 `<div>` 元素**（`tagName` 直接取实际标签名）
- **问题一**（时间维度）：切换式菜单 × URL 不变 × id 每帧重分配，让 LLM 推理时看不出"我正在振荡"（§4.2.3）
- **问题二**（空间维度）：同一篇抽象页里同一菜单已经被重复暴露为 `a` + `li` + `div` 等多个候选，LLM 在 2–4 种等价候选间抖摆（§4.2.4）
- 本轮 **Task 7 用 9 步 / Task 11 用 8 步** 就说明了两维歧义的叠加效果：即使 LLM 能给出干净的 `CLICK N` 绕过 §4.1，背后菜单的振荡 + 候选重复也会极大拉长收敛时间

这个问题与 §4.1 是**独立**的——修好 §4.1 不会让 Task 7 从 9 步减到 2 步；要减到 2 步，需要**同时**让 LLM（1）意识到"刚才点的 id=3 和现在的 id=7 实际是同一个 DOM 节点"（§4.2.3），和（2）不再看到 `<a id=2>网站配置</a>` / `<li id=9>网站配置</li>` 这种表达不同但指向相同目标的重复候选（§4.2.4）。可能的改进见 §5.2（prompt 提示"toggle menus"）和 §5.6（抽象表示里加入稳定的 DOM hash + 同语义去重）。

---

### 4.3 第三问题：LoginModule 的原生表单假设与 shiyi-blog 的 SPA 登录流不兼容 ★★★★

#### 4.3.1 LoginModule 的假设

`@/home/coco/yurascanner/src/common-utils/login-module.js:114-145` 的 `#fillAndSubmitLoginForm()`：

```@/home/coco/yurascanner/src/common-utils/login-module.js:114-145
        let formElems = await this.pageWrapper.getFormElements(form);
        let submitBtn;
        for (let formElem of formElems) {
            let elemType = await formElem.evaluate(x => x.type);

            if (usernameFieldTypes.includes(elemType)) {
                await this.pageWrapper.clearInput(formElem);
                await formElem.type(this.username);
            } else if (elemType === 'password') {
                await formElem.type(this.password);
            } else if (elemType === 'submit') {
                submitBtn = formElem;
            }
        }

        if (submitBtn !== undefined) {
            try {
                await submitBtn.click();
                return;
            } catch {
            }
        }
        await form.evaluate(x => x.submit());
```

这个流程的隐含前提有两个：

1. 登录页是一个“填完即可原生提交”的 form
2. 只要触发 native submit 或 `form.submit()`，目标应用就会自己完成登录、写 session/token，并跳到登录后页面

对传统服务端渲染应用，这个假设通常成立；对现代 SPA 则未必。

#### 4.3.2 shiyi-blog 的真实登录流

shiyi-blog 后台前端并不是这样实现的：

- 权限守卫在 `@/home/coco/cve/shiyi-blog/blog-admin/src/plugins/permission.ts`，通过 `getToken()` 读取 cookie `Neat-Admin-Token`
- 登录页在 `@/home/coco/cve/shiyi-blog/blog-admin/src/views/login/index.vue`，核心入口是 `<el-button @click="handleLogin">`
- `handleLogin()` 调 `userStore.login(loginForm)`，再由 `@/home/coco/cve/shiyi-blog/blog-admin/src/store/modules/user.ts` 调 `loginApi('/auth/login')`
- 登录成功后 `@/home/coco/cve/shiyi-blog/blog-admin/src/utils/auth.ts` 的 `setToken()` 用 `js-cookie` 写入 `Neat-Admin-Token`，然后 `router.push('/')`，再由静态路由重定向到 `/dashboard`

也就是说，**真正的登录成功链路依赖前端 click 事件、XHR、cookie 写入和前端路由跳转**，不是一个靠原生 `form.submit()` 就能完成的流程。

#### 4.3.3 为什么“给了正确用户名和密码”仍然没有在 autotask 前进入后台首页

本次 run 的关键证据链如下：

- `outputs.txt` 连续出现 3 次 `[INFO] Logging in...`
- 但 `chat-histories/[tasks]...md` 第 1 轮输入仍然是 `忘记密码？ / 登录 / 账号登录 / 扫码登录 / 记住我`
- `autotask_1_a.jpg` 与 `autotask_2_a.jpg` 都还是登录页
- 直到 `autotask_2_b.jpg` 才第一次出现 dashboard
- `chat-histories/[main]...md` 后续任务一开始已在 `/dashboard`，说明真正登录发生在 autotask 过程中，而不是 autotask 之前

这条证据链指向一个很具体的机制：

1. `LoginModule` 确实找到了 `<form>`，所以打印了 `[INFO] Logging in...`
2. 但它未必点击到了能触发 `handleLogin()` 的真实登录按钮；若走到 fallback `form.submit()`，就会绕过 Vue 的 `@click` 逻辑
3. 于是没有 `loginApi('/auth/login')`、没有 `setToken('Neat-Admin-Token')`、也没有 `router.push('/')`
4. `performAutotaskCrawl()` 开始时浏览器仍停在 `/login`，于是第一轮任务只能从登录页标签生成
5. 后续某个 autotask clickable 恰好点中了真实登录按钮，cookie 才被写入，页面才第一次进入 `/dashboard`

所以，本次现象的核心不是“凭据错误”或“登录模块根本没跑”，而是 **登录模块跑了，但它采用的原生表单提交方式与 shiyi-blog 的 SPA 登录实现不匹配**。

#### 4.3.4 为什么后面又出现 30 次 `No login form found!`

一旦上一步的真实登录已经发生，后续问题才变成旧版报告里提到的“噪音模式”：

- 在 `proceedToNextTask()` 里，如果当前是 `/dashboard` 这种**没有 form**的页面，`waitForSelector('form')` 会超时并被静默吞掉
- 在攻击阶段的 `/site/config`，页面**有 5 个 form**，但都不是登录表单，`#findLoginForm()` 找不到 `type="password"`，于是抛 `'No login form found!'`
- 这就是 `outputs.txt` 里 30 次 `[!] Could not log in: No login form found!` 的来源

因此，`No login form found!` 是 **后续已登录状态下的次级副作用**，不是解释“为什么 autotask 第一轮仍从登录页起步”的主因。

#### 4.3.5 为什么 novel-plus 看起来没这个问题

结合 novel-plus 的输出，至少可以确定一件事：

- novel-plus 的 autotask 初始 frontier 已经是后台管理菜单
- 这意味着对那一次 run 来说，`YuraScanner` 在进入 autotask 前已经处于**已认证后台状态**

差异不在于“YuraScanner 有没有登录模块”，而在于**目标站点的登录页是否符合它的假设**：

- novel-plus 对 Yura 的登录假设是兼容的，或至少在那次 run 里 session 已经先建立
- shiyi-blog 的登录必须触发 Vue `click` → XHR → 写 cookie → 路由跳转，Yura 默认实现没有稳妥覆盖到这条链

#### 4.3.6 这条根因的影响

- **对 autotask**：第一轮浪费在登录页 5 个标签上，直接拉低任务质量与总数
- **对任务执行**：登录相关任务在后续已登录上下文里与页面状态错位，成功率很低
- **对攻击阶段**：额外制造 30 次 `No login form found!` 噪音，掩盖真正的 file / context 问题

旧版报告把 §4.3 主要归结为“持久化 session 导致 LoginModule 失能”，这只解释了后半段噪音；**更根本的前半段问题是：LoginModule 一开始就没有可靠完成 shiyi-blog 的 SPA 登录。**

---

### 4.4 第四问题：`<input type="file">` 不可程序化赋值 × AttackModule 不跳过 file ★★★★

#### 4.4.1 HTML5 Spec 的强制限制

`<input type="file">.value` 的 setter 行为由 [HTML Living Standard §4.10.5.1.23](https://html.spec.whatwg.org/multipage/input.html#file-upload-state-(type=file)) 定义：出于安全考虑，防止网页脚本偷偷上传用户本地文件，任何 `element.value = '...'` 或 `element.type('...')`（Puppeteer 的 `.type()` 最终走 `HTMLInputElement.value` 赋值）都会抛 `DOMException`。

Puppeteer 官方正确的文件上传 API 是 `<ElementHandle>.uploadFile(path1, path2, ...)`，它走 CDP 协议而不是 JS API，绕过限制。但 YuraScanner 的 AttackModule 没用这个接口。

#### 4.4.2 AttackModule 的赋值流程

`@/home/coco/yurascanner/src/modules/attack-module.js:100-148` 的 `injectFormPayloads` 对每个字段调用 `injectPayload()`（`attack-module.js:151-190`）。`injectPayload` 的核心分支：

```@/home/coco/yurascanner/src/modules/attack-module.js:154-188
    try {
        elemHTML = await formElem.evaluate((el, payload, inputTypes) => {
            if (inputTypes.includes(el.type)) {
                el.value = payload;            // 正确路径：文本/邮箱/密码/textarea
                return el.outerHTML;
            } else {
                switch (el.type) {
                    case 'radio':    el.click(); break;
                    case 'checkbox': el.checked = true; break;
                    case 'select':   if (el.selectedIndex === 0 && el.length > 1) el.selectedIndex = 1; break;
                    case 'number':   el.value = '1'; break;
                    case 'button': case 'submit': case 'image': break;
                    default: el.value = 'placeholder';   // ◀ file 字段落在这里，抛 DOMException
                }
            }
        }, payload, inputTypes);
    } catch (e) {
        console.log(errorColor('[!] Error occurred when trying to inject payload:', e));
    }
    return elemHTML;
```

**DOMException 真正的来源不是「把 XSS payload 填进 file 字段」，而是 `default: el.value = 'placeholder'` 这一行**：所有不在 `inputTypes`、也不在 switch case 列表里的输入（包括 `<input type="file">`）都会落到 default 分支执行 `el.value = 'placeholder'`，而 `HTMLInputElement.value` 的 setter 在 file 类型时抛 `DOMException`。

shiyi-blog 的 5 个表单里有 **4 个** 包含 file 字段：

| 表单 #   | 字段总数 | file 字段数 | 单次 safe mode 触发的行为                             |
| -------- | -------: | ----------: | -------------------------------------------------- |
| 0 (基本) |        5 |           1 | 4 个文本字段赋值 payload 成功 + 1 个 file 字段 DOMException |
| 1 (作者) |       44 |           1 | 43 文本 + 1 file DOMException                        |
| 2 (社交) |        6 |           0 | ✅ 无触发（唯一从头到尾能跑完的表单）                |
| 3 (二维码) |        2 |           2 | 两个字段都抛 DOMException，根本没文本字段被注入       |
| 4 (站点) |        6 |           1 | 5 文本 + 1 file DOMException                         |

**对 34 / 91 / 10 这三个计数的准确解读**（之前旧版报告的 “91 是尝试次数、减去 34 次失败 = 57 成功” 的推导是错的）：

- **34** = `Failed to set the 'value' property ...` 的 file 字段 DOMException 失败。`injectPayload` 的 try-catch 把它吃掉，`elemHTML` 保持 `undefined`。因为外层 `injectFormPayloads` 的 `if (elemHTML) { log('Injected payload ...') }` 条件执行不到，这 34 次失败 **根本不会计进 `Injected payload` 的 91 次里**。
- **81** = `Injected payload <script>xss(N)</script>` 的文本字段写入成功（safe + aggressive 对 text / password / email / textarea 字段的赋值）。
- **10** = `Injected payload /home/coco/.../payload-files/<img src=x onerror=xss(N)>` 的 aggressive 文件上传成功。`attack-module.js:135-140` 用 `formElem.uploadFile(payload)` 走 CDP 协议，绕过了浏览器对 file setter 的限制——这一条攻击路径在 YuraScanner 里实际写正确了。

- `91 = 81 + 10`，`34` 是独立的并行错误流。两者之间没有“尝试 - 失败”的减法关系。

#### 4.4.3 原生 `form.submit()` + 空 action 触发全页重载 → context 销毁

> **重要区分**：`Execution context was destroyed` 并**不是**在说“payload 没被写进页面”——注入动作在提交之前已经成功（见 §4.4.2：81 + 10 条 `Injected payload`）。它只说明**攻击链的最后一步——读取 `window.xss_array` 做回显检查——被打断了**。换句话说：这 37 次错误拦掉的是**验证**，不是**注入**。

**实际的提交 → 销毁链路**（从源码开始一步步核对）：

1. `injectFormPayloads` 完成后，`attackForm` 调用 `this.pageWrapper.submitForm(form)`（`attack-module.js:70`）
2. `submitForm` 在 `@/home/coco/yurascanner/src/common-utils/page-wrapper.js:326-364` 先查找 form 内部的 `input[type="submit"]`。shiyi-blog 的「保存配置」按钮是 `<el-button @click="submitForm">`，**且位于 `<el-form>` 外**（见 `@/home/coco/cve/shiyi-blog/blog-admin/src/views/site/config/index.vue:249`）——form 里找不到 submit 控件
3. `submitForm` 走 fallback 分支：`form.evaluate(form => HTMLFormElement.prototype.submit.call(form))`（`page-wrapper.js:354`）——原生表单提交，完全绕开 Vue 的 `@click="submitForm"` 处理器
4. `[forms]` 里每个表单的字段都是 `action=""` + `method="get"`（见 `@/home/coco/shiyi-blog后端/[forms] 2026-04-16T13:19:16.869Z`）。浏览器的原生提交路径会把所有表单字段拼成 query string、全页重载到 `/site/config?name=<script>xss(N)</script>&summary=...` ——是真正的**全页导航**，不是轻量级 SPA 重渲染
5. 全页重载 → Puppeteer 旧 execution context 直接销毁 → `page.evaluate` 抛 `Execution context was destroyed`
6. 外层的 `retryOnDestroyedContext`（`page-wrapper.js:495-506`）捕获异常、等 1s、**重试整个 `attackForm`**。但重试时 Black Widow 注入的 `window.xss_array` 已随页面重载重置为空数组，**即使上一轮的 payload 在 DOM 里瞬时弹过窗，`xss_array` 也抓不到 callback 证据**

**37 次 `Execution context was destroyed` = 5 forms × ≈ 7 次尝试（safe 上限 5 + aggressive ≤3），中间有少量成功跳过。** 这说明不是偶然现象，而是原生表单提交的确定性结果。

**两个次生观察**：

- **原生提交的 GET 路径与真实 API 不同**。shiyi-blog 的保存配置是 `submitForm()` 函数 → `updateWebConfigApi(form.value)` 发起 `PUT /api/web/config` 的 JSON body（见 `@/home/coco/cve/shiyi-blog/blog-admin/src/views/site/config/index.vue:339`）。原生 `form.submit()` 发的 `GET /site/config?...` 根本 **打不到 update 控制器**。所以即使 payload 被拼上 URL，后端也不会把它写入数据库。
- **`retryOnDestroyedContext` 重试中 payload 切换**的假设不成立。重试是从 `attackForm` 头部开始的独立循环，`payloadTemplates` 从第 1 项 `<script>xss(N)</script>` 重新开始——这也是 §3.3.1 “后面 6 个模板没被执行过” 现象的原因。

#### 4.4.4 为什么 novel-plus 没这个问题

novel-plus 的 AttackModule 只打到 2 个登录 form：

- form 的 `containingUrl` 是 `/login`，字段全是 text / password / hidden，**没有任何 file**
- 提交后触发登录失败重定向到 `/login`——但这是**服务端渲染的同步 HTML 响应**（不是 SPA），Puppeteer 的 `waitForNavigation` 能正常等到 load 事件，context 不销毁
- 所以 novel-plus 的 `Execution context was destroyed` 只有少量零星出现（攻击阶段末期的累计副作用）

shiyi-blog **同时触发了两个 novel-plus 没有的条件：file 字段 + SPA 软导航**。

---

### 4.5 第五问题：Autotask depth=1 × Element Plus 折叠菜单 → 任务数偏少 ★★★

这条问题已经在 §3.1.3 详细讨论。核心事实：

- `@/home/coco/yurascanner/src/modules/tasks-module.js:51-82` 的 `performAutotaskCrawl()` 以 `page.url()` 为 key 判断"是否新落点"
- shiyi-blog 的 `<div>` 顶级菜单点击后 URL 不变 → autotask 不认为是新落点 → 不会递归采集子菜单
- 最终只拿到了 9 个顶级菜单文本 + 5 个登录页标签 = 14 个任务
- novel-plus 的 `<a href>` 侧边栏能被 autotask 识别为 11 个不同"新落点"，产出 54 个任务

**这条问题与 §4.2 的根因不同**：§4.2 是"执行阶段 LLM 被 `<div>` 菜单振荡骗了"，§4.5 是"autotask 阶段根本没识别 `<div>` 菜单是值得深入的落点"。二者都由 Element Plus 的客户端菜单设计引发，但发生在不同阶段、影响不同指标（§4.2 影响 steps 数，§4.5 影响 task 总数）。

---

### 4.6 第六问题：MiniMax 未触发限流（本轮不存在）★☆☆☆☆

novel-plus 报告记录 10 次 `Error: 529 当前服务集群负载较高` / `API call timed out`；**本次 shiyi-blog 扫描完全没有 MiniMax 服务端限流**。在 `@/home/coco/shiyi-blog后端/outputs.txt` 里：

- `grep '529'` → 0 匹配
- `grep 'timed out'` → 0 匹配
- `grep 'API call'` → 0 匹配
- `grep '当前服务'` → 0 匹配

原因可能是：

- 本次扫描时间段 MiniMax 后端空闲
- 总 API 调用次数（114 prompt vs novel-plus 的 570 prompt）显著更少，更难触发限流

这不是一个"根因"，只是**对比 novel-plus 的一个有利因素**——MiniMax 服务状态不是本轮性能瓶颈。

---

## 5. 改进建议（按 ROI 优先级）

### 5.1 ★★★★★ 修复解析器兼容 MiniMax（与 novel-plus 同一条改动）

把 `@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52` 的 `parseAbstractAction` 改成**从回复中正则抽取最后一条合法命令**：

```javascript
async parseAbstractAction(absAction) {
    // NEW: 用正则抽取所有合法命令，取最后一条
    const cmdRegex = /\b(STOP|CLICK\s+\d+|FILL\s*&\s*SUBMIT\s+FORM\s+\d+)\b/ig;
    const matches = [...absAction.matchAll(cmdRegex)];
    if (matches.length === 0) return false;
    const cmd = matches[matches.length - 1][0].toUpperCase();

    let id;
    try {
        id = Number(cmd.match(/\d+/)[0]);
    } catch {
        // STOP 命令没有 id —— 交给 main-module 的 startsWith("stop") 分支处理
        return false;
    }
    if (!actionsMapping.isValidId(id)) return false;

    let selectedElem = actionsMapping.getActionElem(id);
    let selectedElemType = actionsMapping.getActionType(id);
    let selectedElemString = await selectedElem.evaluate(e => e.outerHTML.toString());

    if (cmd.toLowerCase().startsWith('click')) {
        return await this.#handleClickCommand(id, selectedElem, selectedElemType, selectedElemString);
    } else if (cmd.toLowerCase().startsWith('fill')) {
        return await this.#handleFormCommand(id, selectedElem, selectedElemType, selectedElemString);
    }
    return false;
}
```

同时在 `@/home/coco/yurascanner/src/modules/main-module.js:261-266` 也做类似处理：让 STOP 的识别改为"回复里出现 `STOP` 且没有更晚的 CLICK/FILL 命令"。

**预期效果**：本轮 Tasks 0、1、2、3、5 的每一次散文前缀回复都能正确被解析（LLM 在散文后确实给出了 `CLICK N`），这 5 个任务从 0 步跃升到 1–2 步——Task 0 会点到 `<li>拾壹博客</li>` 或某个菜单（不会成功但不会无谓重试），Task 5 会点到 `<a>仪表盘</a>`（立即 STOP），Tasks 1–3 会被 LLM 多次尝试后 STOP（因为确实没 login form 可打）。

**工作量**：1 小时（含回归测试）。

### 5.2 ★★★★ 增强 prompt：单行约束 + toggle 菜单提示

在 `@/home/coco/yurascanner/src/prompt-templates/main-template.js` 的 explanatory message 里加：

```
OUTPUT FORMAT: Respond with ONE LINE ONLY containing exactly one command.
No reasoning, no explanation, no <think> tag, no markdown, no apology.
Only `CLICK N`, `FILL & SUBMIT FORM N`, or `STOP`.

INTERACTION HINT: Some <div> elements (e.g., Element Plus `el-sub-menu`) are
toggle menus. Clicking the same <div> twice collapses and re-expands the
submenu, not a progression. If you already clicked a <div> and see its
children appear, do NOT click the same <div> again — click a child <a> or
STOP.

SPA HINT: If CURRENT URL matches your task goal AND relevant elements are
visible, respond with STOP immediately even on the first step. Do not try
to "confirm" by clicking more.
```

这三条提示针对本轮最常见的三个误差模式：

1. 散文前缀（配合 §5.1 双重兜底）
2. `<div>` 菜单振荡（§4.2）
3. Task 5 `Open the dashboard` 式"已达成仍继续点"浪费（§4.1.3）

**工作量**：10 分钟改 prompt + 20 分钟 A/B 测试。

### 5.3 ★★★★ 让 LoginModule 兼容 SPA 登录（优先点击真实按钮 + 多信号判定成功）

当前 §4.3 的根因不是“profile 脏”，而是 `login-module.js` 的提交策略过于传统：找原生 submit，找不到就 `form.submit()`。对 shiyi-blog 这类 Vue / Element Plus 登录页，应改成下面三步。

**第 1 步：在登录 form 内优先寻找真实可点击按钮**

```javascript
async #fillAndSubmitLoginForm(form) {
    // ... 原有填 username/password 逻辑

    let submitBtn = await form.$(
        'input[type="submit"], button[type="submit"], button, .el-button'
    );
    if (submitBtn) {
        await submitBtn.click();
        return;
    }

    await form.evaluate(form => HTMLFormElement.prototype.submit.call(form));
}
```

`button` / `.el-button` 这一层对 Vue / Element Plus 登录页尤其关键；它能真正触发 `@click="handleLogin"`，而不只是做一个绕过框架逻辑的原生 submit。

**第 2 步：不要只靠 navigation 判断“登录成功”**

```javascript
await Promise.race([
    this.page.waitForFunction(
        () => document.cookie.includes('Neat-Admin-Token'),
        { timeout: 5000 }
    ),
    this.page.waitForFunction(() => location.pathname !== '/login', { timeout: 5000 }),
    this.page.waitForFunction(
        () => !document.querySelector('input[type="password"]'),
        { timeout: 5000 }
    ),
]);
```

对 shiyi-blog 来说，`cookie 出现`、`login form 消失`、`URL 离开 /login` 任一成立，都比单纯 `waitForNavigation()` 更可靠。

**第 3 步：把干净 profile 当成 hygiene，不要把它当主修复**

`userDataDir` 临时目录仍值得加，用来避免跨 run 污染；但它解决的是“残留 session 影响复现性”，**不能解决** “给了正确凭据却仍停在 `/login`” 这个本轮主因。

**预期效果**：

- autotask 稳定从已登录后台起步，不再先生成 5 条登录页任务
- 减少或消除 `autotask_1_a / autotask_2_a` 仍停在登录页的现象
- 攻击阶段只在真正需要时才尝试登录，避免 30 次 `No login form found!` 噪音

**工作量**：40 分钟（提交按钮兼容 + 成功判定） + 10 分钟（临时 profile 清理）。

### 5.4 ★★★★ AttackModule 跳过 file 字段

最小侵入式改动，在 `@/home/coco/yurascanner/src/modules/attack-module.js:100-148` 的 `injectFormPayloads` 循环头部加早退判断：

```javascript
for (let formElem of formElems) {
    let elemType = await formElem.evaluate(el => el.type);

    // NEW: 跳过 file 字段，它不可程序化赋值
    if (elemType === 'file') {
        continue;
    }

    try {
        // ... 原有赋值逻辑
    } catch (e) {
        console.log(errorColor('[!] Error occurred when trying to inject payload: ' + e));
    }
    console.log('\t [ID #' + payloadId + '] Injected payload ' + injectedPayload + '.');
}
```

同时，如果 `submitForm` 的目标 form **所有字段都是 file**（shiyi-blog 的 form 3 即是），直接跳过整个 form：

```javascript
// injectFormPayloads 开头
const allTypes = await Promise.all(formElems.map(el => el.evaluate(e => e.type)));
if (allTypes.every(t => t === 'file')) {
    console.log(formAttackColor('Form has only file fields, skipping'));
    return;
}
```

**预期效果**：消除 34 次 DOMException，同时减少 context 销毁的触发（因为不会再对 file 字段瞎调 `.type`）。**工作量**：10 分钟。

### 5.5 ★★★ 提供手写任务文件绕过 autotask

用 `--taskfile <path>` 针对 shiyi-blog 写深路径任务，例如 `@/home/coco/shiyi-blog后端/taskfile.txt`：

```
Go to /article/index and add a new article
Edit the first article in the list
Go to /article/category and add a new category named "test"
Go to /article/tag and add a new tag named "test"
Go to /site/config and update the site title
Go to /site/friend and add a new friend link
Go to /notice and create a new notice
Go to /comment/comment and approve the first comment
Go to /comment/message and delete the first message
Go to /system/user and add a new user
Go to /system/role and add a new role
Go to /system/dict and add a new dictionary entry
Go to /album and upload a new album
Go to /moments and post a new moment
```

每一条都明确指向 Spring Boot 的一个 controller endpoint。配合 §5.1 修复后，预期能在单次扫描里发现 **≥10 个表单**（而不是本轮的 5 个都在同一页面）。

**工作量**：30 分钟（写 taskfile）+ 30 分钟（验证 yurascanner 对 `--taskfile` 的处理确实绕过 autotask）。

### 5.6 ★★★ 抽象表示加入 DOM stable hash

让 `@/home/coco/yurascanner/src/sensors-actuators/sensors.js:updateAbstractPage()` 在为元素分配 id 时，**额外**附上一个稳定的 DOM hash（例如该元素的 xpath 或 `outerHTML` 的 SHA1 前 8 位），帮助 LLM 判断"这两帧里的 id=3 和 id=7 是不是同一个 DOM 节点"：

```
<div id=3 hash=a7f3b2>站点管理</div>
...
(下一帧)
<div id=7 hash=a7f3b2>站点管理</div>  ← 同样 hash，LLM 能识别出是同一元素
```

虽然 LLM 不被期望能真正"计算"hash 差异，但它能学到"hash 相同 = 相同 DOM 节点"的语义，避免 §4.2 那种振荡循环。

**工作量**：半天（sensors.js 加 hash 属性、prompt 加说明、回归测试）。

### 5.7 ★★ 修复 `inspectAttack` 对 SPA 软导航的兼容

`@/home/coco/yurascanner/src/modules/attack-module.js:72-77` 的 `inspectAttack` 应该在调用 `page.evaluate` 之前等待一小段时间让 SPA 完成路由切换 + 重新渲染：

```javascript
async inspectAttack() {
    // NEW: 等待 SPA 导航完成
    await util.sleep(1500);
    try {
        await this.page.waitForFunction('document.readyState === "complete"', { timeout: 3000 });
    } catch {}

    let xss_array;
    try {
        xss_array = await this.page.evaluate(() => window.xss_array || []);
    } catch (e) {
        // execution context destroyed — 试着重连一次
        await util.sleep(1000);
        try {
            xss_array = await this.page.evaluate(() => window.xss_array || []);
        } catch {
            return false;
        }
    }
    // ...
}
```

**预期效果**：减少 37 次 context destroyed 错误；让那些真正触发 XSS 回显的 payload 至少能被检测到一部分。**工作量**：1 小时（含对 Black Widow script 注入时机的研究）。

### 5.8 ★★ 针对 shiyi-blog 禁用登录流相关任务

shiyi-blog Task 0–4 并不是“天生无意义”，而是来源于 autotask 第一轮还停在 `/login` 的标签；一旦后续 click 已把浏览器带进 `/dashboard`，这些任务在主循环里就容易与当前上下文脱节。可以在 `@/home/coco/yurascanner/src/modules/tasks-module.js` 的 `#parseReply` 里加一个过滤规则：

```javascript
const filteredTasks = parsedTasks.filter(t => {
    // 过滤登录流程类任务（如果用户提供了 --username 且登录已成功）
    if (!this.username) return true;
    const lower = t.toLowerCase();
    return !(
        lower.includes('log in') || lower.includes('login') ||
        lower.includes('reset') && lower.includes('password') ||
        lower.includes('qr code') || lower.includes('stay logged')
    );
});
```

**预期效果**：直接省掉本轮 5 条低价值登录页任务的大部分时间浪费。**工作量**：15 分钟（加逻辑 + 测试不会误伤其他任务）。

### 5.9 ★☆☆☆☆ 配合 shiyi-blog 侧的小优化（非必须）

如果能同时改 shiyi-blog，把 Element Plus `<el-sub-menu>` 的顶级项用 `<a href="#/...">` 包一层，`performAutotaskCrawl` 就能把每个顶级菜单识别为新落点，产出任务数会从 14 跃升到 20+。但这需要改前端组件或外挂 shim，且与 Element Plus 的默认行为冲突。**通常不推荐**。

### 5.10 改进建议总优先表

| 优先级 | 改动           | 工作量 | 预期解锁         | 针对的问题                           |
| ------ | -------------- | ------ | ---------------- | ------------------------------------ |
| ★★★★★  | §5.1 解析器    | 1 h    | Tasks 0–5 复活   | §4.1 散文前缀                         |
| ★★★★   | §5.4 跳过 file | 10 min | 34 次异常消除    | §4.4 file DOMException                |
| ★★★★   | §5.3 LoginModule SPA 化 | 50 min | 稳定进入后台 + 减少登录噪音 | §4.3 登录流不兼容                      |
| ★★★★   | §5.2 prompt    | 30 min | 振荡减轻         | §4.1 + §4.2                           |
| ★★★    | §5.5 taskfile  | 1 h    | 深路径表单 +10   | §4.5 depth=1                          |
| ★★★    | §5.6 DOM hash  | 4 h    | 振荡消除         | §4.2                                  |
| ★★     | §5.7 inspect   | 1 h    | context 保持     | §4.4 SPA 导航                         |
| ★★     | §5.8 filter    | 15 min | 10 min 节省      | §4.3（任务层面）                       |

做完 §5.1 + §5.4 + §5.3 + §5.2（总计约 **2.5 小时**），即可同时修复执行轮解析、SPA 登录兼容、file 字段和菜单振荡提示四条主链；之后再加 §5.5 的 taskfile，单次扫描才有望对 shiyi-blog 形成更完整的 XSS 扫描覆盖。

---

## 6. 结论

### 6.1 端到端评价

- **Autotask 任务生成**：🟡 广度一般（14 条覆盖 9 个顶级业务域 + 5 个登录页标签），**动作粒度全是"打开 / 登录"类导航动词**；其中 5 条登录任务不是因为“已登录后被无效化”才产生，而是因为 autotask 第一轮确实从 `/login` 起步，随后浏览器又在 autotask 过程中进入 dashboard，导致这些任务在主循环里与执行上下文错位（§3.1 / §4.3 / §4.5）。
- **Task Execution 爬行**：❌ 三道独立的墙叠加：
  - §4.1 MiniMax 散文前缀触发 `startsWith('click')` 前缀检查失败 → 43% 任务撞 `Maximum invalid syntax`。本轮实测：Tasks 0–5 共 55+ 次 prompt 中 Puppeteer `click()` 实际调用 **0 次**（与 novel-plus 同源问题）
  - §4.2 Element Plus `<div>` 切换式菜单 × LLM 无状态推理 → Task 7 用 9 步、Task 11 用 8 步才（或未能）突破菜单振荡；歧义分两层——**时间维度**（id 每帧重分配让 LLM 认不出"我在点同一个节点"，§4.2.3）和**空间维度**（同一菜单被 sensor 同时暴露为 `<a>` + `<li>` + `<div>` 多份等价候选，§4.2.4）
  - §4.3 LoginModule 的原生表单假设与 shiyi-blog SPA 登录流不兼容 → autotask 前未能稳定完成登录，后续已登录后又在攻击阶段额外制造 30 次 `No login form found!` 噪音
- **URL / 表单覆盖率**：🟡 `[urls]` 24 条中 23 条来自 autotask 静态扒取、1 条由爬行阶段贡献（这是 shiyi-blog SPA 架构相比 novel-plus iframe 的一个小进步）；`[forms]` 5 条**全部**来自 Task 7 振荡 9 步后最终进入的 `/site/config`，覆盖单页而非全局
- **XSS 漏洞检测**：❌ 接触到了真实表单（比 novel-plus 好），但 5 个表单里 4 个含 `<input type="file">` 字段触发 `DOMException`、所有提交都触发 SPA 导航销毁 execution context，**没有一次注入能完整跑完"填 → 提交 → 检查回显"的三步曲**。报告 0 漏洞 **≠** shiyi-blog 安全，而是 YuraScanner 攻击链路自身的失效
- **端到端评价**：本轮扫描**未能对 shiyi-blog 后台形成充分的安全评估**，但相比 novel-plus 已经有实质性的改进（发现了 5 个真表单）。**问题主要在 YuraScanner 侧**，不是 shiyi-blog 本身——攻击面被接触到了，只是注入检查链断了。

### 6.2 根因与影响面速览

| #      | 根因 (from §4)                              | 影响面                                                                  | 修复 ROI    |
| ------ | ------------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| §4.1   | `parseAbstractAction` 严格前缀检查 × MiniMax 散文前缀 | 6 任务完全失效 (43%)；55+ 次 prompt 0 click；~10 min 浪费               | ★★★★★      |
| §4.2   | Element Plus `<div>` 切换菜单 × 无状态推理 × sensor 重复暴露 `a`/`li`/`div`      | Task 7 / Task 11 各用 8–9 步（本应 2 步）；抽象页同一菜单同时暴露为 2–4 种等价候选，放大振荡      | ★★★★       |
| §4.3   | LoginModule 与 SPA 登录流不兼容             | autotask 先从 `/login` 生成 5 条低价值任务；后续再制造 30 次登录噪音       | ★★★★       |
| §4.4   | `<input type="file">` + SPA 软导航           | 34 次 DOMException + 37 次 context destroyed；0 漏洞报告                 | ★★★★       |
| §4.5   | autotask depth=1 × `<div>` 菜单              | 任务数 14 (vs novel-plus 54)；全部是浅层 "Open X" 任务                    | ★★★        |
| §4.6   | MiniMax 限流                                 | 本轮 0 次触发，无影响                                                    | —           |

### 6.3 本轮比 novel-plus 好的地方

1. **发现了 5 个真表单**（novel-plus 只有 2 个登录表单）——shiyi-blog 的 Vue Router SPA 让 `page.url()` 能真实反映导航结果
2. **爬行阶段贡献了 1 条新 URL** `/comment`（novel-plus 0 条）
3. **Task 4 `Stay logged in` 用 0 步完成**——MiniMax 偶尔能给干净 `STOP`
4. **总运行时长 31 min** vs novel-plus 2 h 13 min（任务数少了 4×）
5. **MiniMax 无限流**（novel-plus 有 10 次 529 错误）

### 6.4 本轮比 novel-plus 差的地方

1. **任务总数 14 vs 54**——autotask depth=1 对 Element Plus `<div>` 菜单完全无效（§4.5）
2. **autotask 第一轮多出了 5 条登录页任务**——因为 shiyi-blog 这次并没有像 novel-plus 那样在 autotask 前就进入已认证后台；这 5 条任务既稀释了真正后台任务的配额，后续执行时又与页面上下文错位（§4.3 + §3.1.2）
3. **攻击阶段出现了全新的失败模式**——file 字段 DOMException (34) + SPA context destroyed (37)，两者均在 novel-plus 扫描中几乎不存在（§4.4）
4. **爬行阶段没有任何一个任务真正执行"点按钮-填表单-提交"的流程**——Task 7 虽然到了 `/site/config`，但是靠菜单振荡 9 步"意外"到达的，对于 XSS 扫描这是"发现了靶点但没往里射箭"的状态

### 6.5 小结（一句话）

**shiyi-blog 后台的 XSS 扫描本轮没得到可用结果，主因是 YuraScanner 在“SPA 点击式登录”“Element Plus 切换菜单”“文件上传字段”三类现代前端特性上叠加不适配，而不是 shiyi-blog 自身安全。** 按 §5 的 §5.1 + §5.4 + §5.3 + §5.2 四项共 2.5 小时的改动实施后，预期单次扫描能对 `/site/config`（和手写 taskfile 解锁的其他 CRUD 页）形成**有效**的 XSS 扫描覆盖。

---

## 7. 附录：关键证据速查

### 7.1 核心命令 & 关键行号

- 扫描日志：`@/home/coco/shiyi-blog后端/outputs.txt`
  - 启动 + 初始登录尝试：第 1–20 行
  - autotask 第 1 轮（登录页）：第 20–55 行
  - autotask 第 2 轮（仪表盘）：第 55–90 行
  - 任务清单输出：第 58–69 行
  - Tasks 0–3（登录流失败）：第 94–1350 行
  - Task 4（`STOP` 快速完成）：第 1357–1384 行
  - Task 5 `Open dashboard`（撞 max invalid syntax）：第 1416–1697 行
  - Task 6 `Open article management`（2 步成功）：第 1724–1840 行
  - Task 7 `Open site management`（9 步振荡 + 最终命中 `/site/config`）：第 1867–2199 行
  - Task 8 `Open message management`（4 步后撞 max）：第 2230–2792 行
  - Task 9–13：第 2799–3700 行
  - Crawling 结束 / Attack 开始：第 3699–3701 行
  - Attack 5 个 form × 若干 payload：第 3703–4149 行

- 任务生成日志：`@/home/coco/shiyi-blog后端/task_generation_log.csv`（14 行）
- 任务执行日志：`@/home/coco/shiyi-blog后端/task_execution_log.csv`（14 行）
- 发现的 URL：`@/home/coco/shiyi-blog后端/[urls] 2026-04-16T13:19:16.869Z`（24 行）
- 发现的表单：`@/home/coco/shiyi-blog后端/[forms] 2026-04-16T13:19:16.869Z`（5 行）
- LLM 对话 (任务抽取)：`@/home/coco/shiyi-blog后端/chat-histories/[tasks] 2026-04-16T13:19:16.873Z.md`（15 KB）
- LLM 对话 (主循环)：`@/home/coco/shiyi-blog后端/chat-histories/[main] 2026-04-16T13:19:16.877Z.md`（301 KB）
- 截图：`@/home/coco/shiyi-blog后端/screenshots/2026-04-16T13:19:16.862Z/`（44 张）

### 7.2 `outputs.txt` 关键事件 grep 结果

```
$ grep -c "Maximum number of replies with invalid syntax reached" outputs.txt
6
$ grep -c "The execution of the last command failed" outputs.txt
71
$ grep -c "Injected payload" outputs.txt
91                # 81 文本注入 + 10 文件上传的拆分：
$ grep -c "Injected payload <script>xss" outputs.txt
81                # 全部是第 1 个 safe-mode payload 模板
$ grep -c "Injected payload /home/coco/.*/payload-files" outputs.txt
10                # aggressive 模式的文件上传成功
$ grep -c "Failed to set the 'value' property" outputs.txt
34                # file 字段 DOMException（独立于上面的 91 条计数）
$ grep -c "Execution context was destroyed" outputs.txt
37                # 每次 submitForm 后的验证步骤均被全页重载截断
$ grep -c "Could not log in: No login form found" outputs.txt
30                # 爬行阶段 23 次 + 攻击阶段 7 次
$ grep -c "Attacking form" outputs.txt
30                # 5 条 "Attacking form #" 头条目 + 25 条 "Attacking form {json}" 详细条目
$ grep -c "Starting aggressive" outputs.txt
15                # 5 forms × 3 次激进重试
$ grep -c "Could not find form!" outputs.txt
3                 # context 销毁后 navigateToForm 找不回表单的早退
$ grep -c "CURRENT TASK:" outputs.txt
114               # prompt 总次数 = API 请求总数
```

### 7.3 关键源码位置（YuraScanner）

- **解析器（§4.1）**：`@/home/coco/yurascanner/src/sensors-actuators/actuators.js:17-52`
- **STOP 检查（§4.1）**：`@/home/coco/yurascanner/src/modules/main-module.js:261-267`
- **Invalid syntax 重试提示（§4.1.4）**：`@/home/coco/yurascanner/src/modules/main-module.js:271-280`
- **Invalid syntax max（§4.1）**：`@/home/coco/yurascanner/src/config.js:68`
- **Max steps per task（=15）**：`@/home/coco/yurascanner/src/config.js:70`
- **Clickable 元素识别（§4.2.2）**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:147-170`
- **Black Widow 事件拦截**：`@/home/coco/yurascanner/src/black-widow-scripts/addeventlistener_wrapper.js`
- **Sensor 抽象（§4.2）**：`@/home/coco/yurascanner/src/sensors-actuators/sensors.js:40-80`
- **LoginModule（§4.3，表单发现 + 提交策略）**：`@/home/coco/yurascanner/src/common-utils/login-module.js:62-145`
- **AttackModule 主循环（§4.4）**：`@/home/coco/yurascanner/src/modules/attack-module.js:29-80`
- **injectFormPayloads（§4.4.2）**：`@/home/coco/yurascanner/src/modules/attack-module.js:100-148`
- **injectPayload + default:el.value='placeholder' 抛 DOMException（§4.4.2）**：`@/home/coco/yurascanner/src/modules/attack-module.js:151-190`
- **submitForm fallback 原生 `form.submit()`（§4.4.3）**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:326-364`
- **retryOnDestroyedContext（§4.4.3）**：`@/home/coco/yurascanner/src/common-utils/page-wrapper.js:495-506`
- **autotask 浅爬（§4.5）**：`@/home/coco/yurascanner/src/modules/tasks-module.js:51-82`
- **MiniMax 端点适配**：`@/home/coco/yurascanner/src/bridge/llm-bridge.js:37-38, 190-196`

### 7.4 关键源码位置（shiyi-blog）

- 登录页组件：`@/home/coco/cve/shiyi-blog/blog-admin/src/views/login/index.vue`
- 权限守卫：`@/home/coco/cve/shiyi-blog/blog-admin/src/plugins/permission.ts`
- 用户 store：`@/home/coco/cve/shiyi-blog/blog-admin/src/store/modules/user.ts`
- token / cookie 封装：`@/home/coco/cve/shiyi-blog/blog-admin/src/utils/auth.ts`
- 请求封装（`/auth/login` / `/auth/info`）：`@/home/coco/cve/shiyi-blog/blog-admin/src/utils/request.ts`、`@/home/coco/cve/shiyi-blog/blog-admin/src/api/system/auth.ts`
- 站点配置页（5 表单）：`@/home/coco/cve/shiyi-blog/blog-admin/src/views/site/config/index.vue`
- 数据库 schema（含种子用户）：`@/home/coco/cve/shiyi-blog/mj-blog.sql`

### 7.5 14 个任务最终执行状态一览

| ID | 任务                               | steps | 时长     | 结束方式                           | 覆盖的 URL           |
| -: | ---------------------------------- | ----: | -------- | ---------------------------------- | -------------------- |
|  0 | Reset a forgotten password         |     0 | 01:28    | max invalid syntax (11 prompt)     | —                    |
|  1 | Log in                             |     0 | 01:38    | max invalid syntax (11 prompt)     | —                    |
|  2 | Log in with an account             |     0 | 01:37    | max invalid syntax (11 prompt)     | —                    |
|  3 | Log in by scanning a QR code       |     0 | 02:07    | max invalid syntax (11 prompt)     | —                    |
|  4 | Stay logged in                     |     0 | 00:17    | 干净 STOP                          | —                    |
|  5 | Open the dashboard                 |     0 | 01:02    | max invalid syntax (11 prompt)     | `/dashboard`         |
|  6 | Open article management            |     2 | 00:44    | STOP                               | `/article/index`     |
|  7 | Open site management               |     9 | 02:18    | STOP（振荡后命中）                  | `/site/config` ⭐     |
|  8 | Open message management            |     4 | 02:41    | max invalid syntax (15 prompt)     | `/comment/message` + `/comment` |
|  9 | Open system management             |     1 | 00:28    | STOP                               | `/dashboard` （仅菜单展开）|
| 10 | Open monitoring center             |     2 | 00:57    | STOP                               | `/monitor/server`    |
| 11 | Open system tools                  |     8 | 02:17    | STOP（振荡未突破）                  | `/dashboard` （仅菜单展开）|
| 12 | Open ShiYi blog                    |     2 | 02:21    | STOP                               | `/dashboard`（<li> 误判）|
| 13 | Open command palette (Ctrl+K)      |     1 | 00:41    | STOP                               | `/dashboard` + command palette 弹出 |
| —  | **合计**                            | **29** | **~21 min** | 6/14 撞 max, 8/14 STOP            | 6 unique URLs        |

### 7.6 5 个表单的字段细节

来自 `@/home/coco/shiyi-blog后端/[forms] 2026-04-16T13:19:16.869Z`：

| # | containingUrl          | xpath 末段                 | 字段数 | file 字段 | 业务含义       |
| - | ---------------------- | -------------------------- | -----: | --------: | -------------- |
| 0 | `/site/config`         | `/div/div/div/div[2]/div/form` |      5 |         1 | 基本信息       |
| 1 | `/site/config`         | `.../div[2]/div[2]/form`   |     44 |         1 | 作者信息       |
| 2 | `/site/config`         | `.../div[2]/div[3]/form`   |      6 |         0 | 社交链接       |
| 3 | `/site/config`         | `.../div[2]/div[4]/form`   |      2 |         2 | 收款二维码     |
| 4 | `/site/config`         | `.../div[2]/div[5]/form`   |      6 |         1 | 网站设置       |

### 7.7 报告内约定

- **★** 数越多表示严重度 / 改进价值越高，范围 ★☆☆☆☆（无影响）~ ★★★★★（阻塞性问题）
- **🟡 / ❌ / ✅** 分别代表部分成功 / 失败 / 成功
- 所有"N 次"、"N 行"均可由本文的 grep 命令在 `outputs.txt` 中复现
- 对同一 LLM 调用，本报告中**prompt 次数 ≡ API 请求次数 ≡ `[main]...md` 条目数 ÷ 2**（每条由 user→ assistant 两段组成）

---

**报告结束**。如需进一步深入某一具体任务的 prompt / 回复细节，请直接查阅 `@/home/coco/shiyi-blog后端/chat-histories/[main] 2026-04-16T13:19:16.877Z.md`；如需运行修复后的 YuraScanner 验证 §5.1–§5.4 的效果，建议先在 `@/home/coco/yurascanner/` 本地打 patch，再用本报告 §1.2 的命令重跑。
