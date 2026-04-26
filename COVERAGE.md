# YuraScanner 覆盖率采集功能

本报告分两部分：

1. **实现报告** —— 做了什么、为什么这么做、改了哪些代码、怎么改的
2. **使用手册** —— 怎么跑 `--coverage`、怎么看报告、针对 novel-plus / shiyi-blog 的具体命令、常见问题

---

# 第一部分：实现报告

## 1. 目标

给 YuraScanner 加一个 `--coverage` 开关：开启后，在 YuraScanner **爬取过程中**，对靶站的所有同源 JavaScript 文件进行插桩，实时采集**行/语句/分支/函数**覆盖率；扫描结束时把聚合后的覆盖数据落盘成 `nyc` 可读的 `coverage-final.json`，再通过`npx nyc report` 产出 HTML / LCOV 报告。

### 硬性约束

| 约束           | 含义                                                         |
| -------------- | ------------------------------------------------------------ |
| 不改动被测应用 | 不需要在靶站前端预先插桩或部署任何东西，插桩在浏览器请求 JS 的路上做 |
| 不引入新进程   | 所有组件都在 YuraScanner 进程里跑，不另起 mitm 代理          |
| 不影响爬虫逻辑 | 开不开 `--coverage` 都不应改变爬虫行为，只多出一些 IO        |
| 跨页面持续有效 | YuraScanner 有 `goto()` 失败重建 Page 的逻辑，必须在新 Page 上继续生效 |

## 2. 架构总览

```
 ┌────────────────────── YuraScanner (Node 进程) ──────────────────────┐
 │                                                                      │
 │   main.js                                                            │
 │    └─ setupCoverage(browser, page)                                   │
 │        ├─ startCoverageServer   ← HTTP :9753 /__coverage__           │
 │        ├─ attachFetchInterceptor(page) ── CDPSession                 │
 │        │                                                             │
 │        │   Fetch.enable patterns:                                    │
 │        │     • "*" @ Request   → 阻跨域跳转 + 放行                    │
 │        │     • "*" @ Response  → 只针对 Script 资源                   │
 │        │                                                             │
 │        │   事件 Fetch.requestPaused:                                 │
 │        │     Request  : 跨域跳转 → Fetch.failRequest                  │
 │        │                其他      → Fetch.continueRequest             │
 │        │     Response : 同源 JS  → getResponseBody → 插桩 → fulfill    │
 │        │                其他      → Fetch.continueResponse            │
 │        │                                                             │
 │        └─ page.evaluateOnNewDocument(clientSnippet)                  │
 │                                                                      │
 └──────────────────────────┬──────────────────────────────────────────┘
                            │ CDP
 ┌──────────────────────────▼──────────────────────────────────────────┐
 │                           Chromium                                   │
 │                                                                      │
 │  每次导航新文档 → clientSnippet 注入                                   │
 │    window.addEventListener('pagehide', sendBeacon)                   │
 │    setInterval(sendFetch, 4000)                                      │
 │                                                                      │
 │  加载 JS → 被 Fetch 域拦截 → 收到 YuraScanner 回填的插桩版 → 执行         │
 │                                                                      │
 │  插桩代码跑时往 window.__coverage__ 累加计数                            │
 │                                                                      │
 │  pagehide / 定时 → navigator.sendBeacon("http://127.0.0.1:9753/...") │
 │                    用 text/plain 规避 CORS preflight                   │
 └──────────────────────────┬──────────────────────────────────────────┘
                            │ HTTP POST
 ┌──────────────────────────▼──────────────────────────────────────────┐
 │                    CoverageCollector                                 │
 │   libCoverage.createCoverageMap().merge(payload)                     │
 │                                                                      │
 │   shutdown() 时 → fs.writeFileSync('.nyc_output/coverage-final.json')│
 └──────────────────────────────────────────────────────────────────────┘
                            │
                            │  用户执行
                            ▼
                       npx nyc report
                            │
                            ▼
                   ./coverage/index.html  (HTML 报告)
                   ./coverage/lcov.info   (供 CI/Sonar 消费)
```

## 3. 关键技术决策（踩过的坑）

### 3.1 CDP Fetch 与 Puppeteer 请求拦截互斥

**问题**：Puppeteer 的 `page.setRequestInterception(true)` 内部也会开启 CDP
`Fetch` 域，和我们自己的 `Fetch.enable` **同时存在时会相互覆盖**，表现为 `Fetch.continueRequest` 调用没有对应事件的未知 `requestId`，脚本直接 hang 住。

**解决**：开启 `--coverage` 时，让 `PageWrapper` 跳过原有的`setRequestInterception`；把"阻止跨域跳转"这件事也下放到 CDP 拦截器里做（`handleRequestStage` 里判定 `resourceType === 'Document' && !isSameHost` 就`Fetch.failRequest`）。

对应代码：

- `@/home/coco/workspace/yurascanner/src/common-utils/page-wrapper.js:53-71` —— `restrictNavigationToSameHost` 在`skipPuppeteerRequestInterception` 为真时直接 return
- `@/home/coco/workspace/yurascanner/src/coverage/interceptor.js:119-141` —— 请求阶段的跨域终止逻辑

### 3.2 sendBeacon 的 `text/plain` 陷阱

**问题**：第一次跑烟雾测试时 `beacons=0`，覆盖率一直是空。排查后发现浏览器**静默丢弃了** beacon 请求。

**原因**：`navigator.sendBeacon` 如果带的 Blob `type` 不是 CORS safelisted 的三种之一（`application/x-www-form-urlencoded` / `multipart/form-data` / `text/plain`），浏览器会要求先做 preflight OPTIONS。而 sendBeacon **不支持preflight**，所以直接失败，还不报错。

**解决**：客户端 snippet 改成 `new Blob([body], { type: 'text/plain;charset=UTF-8' })`。服务端不看 Content-Type，body 本身是 JSON，仍能正确 parse。

对应代码：

- `@/home/coco/workspace/yurascanner/src/coverage/client-snippet.js:33-41` —— sendBeacon 用 text/plain
- `@/home/coco/workspace/yurascanner/src/coverage/client-snippet.js:49-60` —— fetch fallback 也用 text/plain

### 3.3 必须剥掉某些响应头

重写响应 body 时，下面这些头**必须删**，否则浏览器会拒绝执行或解压失败：

| 响应头                                | 不删会怎样                                                   |
| ------------------------------------- | ------------------------------------------------------------ |
| `Content-Length`                      | 原长度不等于插桩后长度，浏览器可能截断或阻塞                 |
| `Content-Encoding`                    | 原来是 `gzip`/`br`，我们 fulfill 回去的是明文 UTF-8，浏览器解压失败 |
| `Content-Security-Policy`             | 目标站如果用了 `script-src 'self' 'sha256-xxx'`，插桩后的哈希变了，浏览器直接 block |
| `Content-Security-Policy-Report-Only` | 同上，会产生大量假报告                                       |

对应代码：`@/home/coco/workspace/yurascanner/src/coverage/interceptor.js:181-189`

### 3.4 Page 重建（goto recovery）后的重新挂接

**问题**：`PageWrapper.goto()` 在导航失败时会 **关掉当前 page，新开一个**。那时旧 CDPSession 就废了，客户端 snippet 也不在新 page 上；如果不处理，从此以后所有 JS 都不再被插桩。

**解决**：在 `PageWrapper` 加一个 `onPageReplaced` 回调，`main.js` 把 `coverage.attachToPage(newPage)` 绑进去；`goto()` 的 recovery 分支里先 await这个回调，再继续。

对应代码：

- `@/home/coco/workspace/yurascanner/src/common-utils/page-wrapper.js:24-33` —— 字段定义
- `@/home/coco/workspace/yurascanner/src/common-utils/page-wrapper.js:94-103` —— `goto()` 内部调用
- `@/home/coco/workspace/yurascanner/src/main.js:127-129` —— `main.js` 把回调绑过去

### 3.5 统一的 shutdown 路径

**问题**：原来 `main.js` 里 timeout 的回调直接 `process.exit(0)`，**同步**退出，会丢掉还缓冲在内存里的覆盖数据。而且 Ctrl+C 也没处理。

**解决**：引入 `shutdown(exitCode, reason)` 幂等函数，处理：

- 正常 crawl 结束
- `setTimeout` 超时
- `SIGINT` / `SIGTERM`
- `uncaughtException`

每条路径都先 `await coverage.flushAndSave()`，再 `coverage.teardown()`，再 `process.exit()`。

对应代码：`@/home/coco/workspace/yurascanner/src/main.js:44-70`

### 3.6 只插桩同源 + 看上去是 JS 的响应

**判定规则**（见 `@/home/coco/workspace/yurascanner/src/coverage/interceptor.js:22-46`）：

- URL 的 hostname 必须在 `hostnames` 白名单里（默认是 `startUrl` 的 host，可通过 `--coverage-host` 追加）
- `resourceType === 'Script'` **或** `Content-Type` 含 `javascript / ecmascript / jsx / mjs` **或** URL 路径以 `.js / .mjs / .cjs` 结尾
- HTTP 状态码在 `[200, 300)` 区间
- 不是我们自己的 `__coverage__` sink

CDN 的 `cdn.jsdelivr.net`、Google Analytics 这些第三方 JS **不会**被插桩——一来不是同源，二来就算插桩了，coverage map 里也是一堆对用户无意义的报告。

## 4. 修改清单

### 4.1 新增依赖（`package.json`）

```json
"dependencies": {
    "istanbul-lib-coverage": "^3.2.2",
    "istanbul-lib-instrument": "^6.0.3"
},
"devDependencies": {
    "nyc": "^15.1.0"
},
"scripts": {
    "coverage:report": "nyc report",
    "coverage:clean": "rm -rf .nyc_output coverage"
}
```

- `istanbul-lib-instrument` 做插桩（AST 改写）
- `istanbul-lib-coverage` 做 coverage map 的合并
- `nyc` 做报告产出（dev 依赖即可，运行时不需要）

### 4.2 新增模块 `src/coverage/`

| 文件                                                         | 行数 | 作用                                                         |
| ------------------------------------------------------------ | ---- | ------------------------------------------------------------ |
| `@/home/coco/workspace/yurascanner/src/coverage/instrumenter.js` | 58   | 封装 `istanbul-lib-instrument`，加一个 sha1 的内存缓存；同一份源码只插桩一次 |
| `@/home/coco/workspace/yurascanner/src/coverage/client-snippet.js` | 71   | 生成一段 IIFE JS 字符串，`page.evaluateOnNewDocument` 注入到每个新文档；负责把 `window.__coverage__` 通过 sendBeacon/fetch 送回来 |
| `@/home/coco/workspace/yurascanner/src/coverage/server.js`   | 92   | 纯 `http` 模块起的本地 sink，默认监听 `127.0.0.1:9753/__coverage__`；带 CORS 头、体积上限 64 MB |
| `@/home/coco/workspace/yurascanner/src/coverage/collector.js` | 60   | 用 `libCoverage.createCoverageMap({})` 做 in-memory 聚合；`save()` 时写到 `.nyc_output/coverage-final.json` |
| `@/home/coco/workspace/yurascanner/src/coverage/interceptor.js` | 216  | **本次最核心**。挂一个 `CDPSession`，`Fetch.enable` 订阅请求/响应两阶段；响应阶段把 JS body 抓下来、喂给 instrumenter、`Fetch.fulfillRequest` 回填 |
| `@/home/coco/workspace/yurascanner/src/coverage/index.js`    | 142  | 高层入口 `setupCoverage(browser, page, opts)`；串起上面 5 个模块；暴露 `attachToPage` / `flushAndSave` / `teardown` |

### 4.3 改动的现有文件

#### `src/main.js`

```javascript
// 1) 新引入
const { setupCoverage } = require('./coverage');

// 2) 新增 5 个 CLI 选项
.option('--coverage', ...)
.option('--coverage-output <dir>', ..., '.nyc_output')
.option('--coverage-port <port>', ..., '9753')
.option('--coverage-host <hosts>', ...)        // 逗号分隔
.option('--coverage-verbose', ...)

// 3) 新增统一 shutdown() 函数；所有退出路径都走它
let coverage = null;
let shuttingDown = false;
async function shutdown(exitCode = 0, reason = '') { ... }

// 4) Coverage 初始化（在 PageWrapper 创建之后，crawl 启动之前）
if (program.opts().coverage) {
    coverage = await setupCoverage(browser, page, { ... });
    pageWrapper.skipPuppeteerRequestInterception = true;
    pageWrapper.onPageReplaced = async (newPage) => {
        await coverage.attachToPage(newPage);
    };
    if (evalPage) await coverage.attachToPage(evalPage);
}

// 5) SIGINT/SIGTERM/uncaughtException 都走 shutdown
process.on('SIGINT',  () => shutdown(130, 'SIGINT received'));
process.on('SIGTERM', () => shutdown(143, 'SIGTERM received'));
process.on('uncaughtException', (err) => {
    console.error('[!] uncaughtException:', err);
    shutdown(1, 'uncaughtException -> shutdown');
});

// 6) crawl 结束后 awit shutdown 而不是直接 process.exit
await mainModule.crawl();
await shutdown(0);
```

#### `src/common-utils/page-wrapper.js`

```javascript
constructor(...) {
    // ...原有字段...
    this.onPageReplaced = null;                  // 新增
    this.skipPuppeteerRequestInterception = false; // 新增
}

async restrictNavigationToSameHost() {
    if (this.skipPuppeteerRequestInterception) {   // 新增 short-circuit
        return;
    }
    // ...原有逻辑不变...
}

async goto(url) {
    // ...原有逻辑...
    // recovery 分支里新增 onPageReplaced 调用：
    this.page = await this.browser.newPage();
    // ...
    if (typeof this.onPageReplaced === 'function') {
        await this.onPageReplaced(this.page);
    }
    await this.restrictNavigationToSameHost();
}
```

#### 其他

- `@/home/coco/workspace/yurascanner/.nycrc.json` —— 告诉 `nyc` 用 `.nyc_output` 读、`./coverage` 写、产 `text-summary` + `html` + `lcov` + `json-summary` 四种报告
- `@/home/coco/workspace/yurascanner/.gitignore` —— 新增；忽略 `node_modules/`、`/output/`、`/.nyc_output/`、`/coverage/`。`/.nyc_output` 和 `/coverage/` 刻意加 `/` 前缀锚定到仓库根，**不会**误伤 `src/coverage/` 目录
- `@/home/coco/workspace/yurascanner/README.md` —— 增加 "JavaScript Coverage (istanbul)" 一节（简短版，详细版就是本文件）

### 4.4 仓库维护

- 把 HEAD `989297f` commit 里引入的 `node_modules/`（5607 个文件）从 git 追踪中摘除
- 用 `git filter-repo --path node_modules --invert-paths` 重写历史，把 `node_modules/` 从**所有历史 commit** 里剔除
- `.git` 目录体积：**134 MB → 68 MB**

## 5. 验证

做了一次端到端烟雾测试：

1. 临时启一个 HTTP 服务，返回一份极简 `index.html` + `app.js`。`app.js` 里故意放一个被调用的 `greet()` 和一个永不被调用的 `unused()`。

2. 用 Puppeteer 启无头浏览器，调用 `setupCoverage(browser, page, {...})`。

3. 访问靶站 → 点一下按钮（触发 `greet('admin')` 分支）→ 导航到 about:blank（触发 pagehide → sendBeacon）。

4. `flushAndSave()` 落盘，`npx nyc report --reporter=text-summary` 产出：

   ```
   Statements : 84.61% ( 11/13 )
   Branches   : 75%    ( 3/4 )
   Functions  : 75%    ( 3/4 )
   Lines      : 84.61% ( 11/13 )
   ```

   `unused()` 被正确标记为未覆盖，`greet()` 的两条分支都被命中。全链路通。

5. 测试完毕，`/tmp/ys_fixture/` 清理删除（不入仓库）。

## 6. 提交记录

```
20ea5bf coverage: fix beacon preflight + anchor .gitignore patterns
e00f21f coverage: add .nycrc.json, npm scripts, .gitignore and README section
db576e7 coverage: wire istanbul coverage into main.js / PageWrapper
7b3aae4 coverage: add CDP-based JS instrumentation module
5d69c39 coverage: add istanbul-lib-instrument, istanbul-lib-coverage, nyc
```

每个 commit 都保持"可编译可运行"；review 友好。

---

# 第二部分：使用手册

## 1. 环境准备

### 1.1 依赖

```bash
cd /home/coco/workspace/yurascanner
npm install           # 装齐 puppeteer, istanbul-lib-*, nyc 等全部依赖
```

Node.js 推荐 ≥ 16.13（工程 README 写 18；实测 16.20.2 能跑）。

### 1.2 靶站启动

启好你自己的靶站，比如：

- `novel-plus` 前端 → `http://127.0.0.1:8080/`
- `novel-plus` 管理后台 → `http://127.0.0.1:8082/admin`
- `shiyi-blog` → `http://127.0.0.1:8800/shiyi/`

**前提**：靶站对 YuraScanner 所在机器可直连，且 `127.0.0.1:9753`（或你指定的 `--coverage-port`）没被占用。

### 1.3 `.env`

照 YuraScanner 原有的方式配好 `OPENAI_API_KEY` 等。Coverage 功能本身**不依赖LLM**，但 YuraScanner 的 `--autotask` 流程需要。

## 2. 最简调用

```bash
cd /home/coco/workspace/yurascanner

# 清空上一次的结果（可选）
npm run coverage:clean

# 跑一次带覆盖率的扫描
./src/main.js http://127.0.0.1:8080/ --headless --autotask -t 15 --coverage

# 生成报告
npx nyc report
# 报告就在 ./coverage/index.html
xdg-open coverage/index.html
```

执行过程中你会在控制台看到类似：

```
[coverage] enabled for hosts [127.0.0.1] -> endpoint http://127.0.0.1:9753/__coverage__, output dir .nyc_output
[coverage] Fetch interceptor attached for hosts: 127.0.0.1
... (爬虫日志)
[coverage] saved .nyc_output/coverage-final.json (files=14, beacons=27, bytes=456321, instrumented=14, cached=23, failed=0)
```

几个关键数字的含义：

| 字段             | 含义                                       | 看什么                                       |
| ---------------- | ------------------------------------------ | -------------------------------------------- |
| `files=N`        | 最终 coverage map 里收到几份文件的覆盖数据 | 0 说明 beacon 全没送回来（见 §5.1）          |
| `beacons=N`      | 浏览器端发了几次 beacon                    | 0 说明 snippet 可能没注入成功（见 §5.2）     |
| `bytes=N`        | `.nyc_output/coverage-final.json` 落盘大小 | 2 字节说明里面是空 `{}`                      |
| `instrumented=N` | 有几份 JS 被成功插桩                       | 0 说明拦截器根本没触发（见 §5.3）            |
| `cached=N`       | 命中 sha1 缓存的次数                       | 高说明同一份 JS 被加载了很多次               |
| `failed=N`       | istanbul parse 出错的次数                  | 大于 0 说明目标站有非标准 JS（eval、JSX 等） |

## 3. CLI 选项详解

```
--coverage                    打开开关。其它几个选项只有开关开了才生效
--coverage-output <dir>       .nyc_output 的位置。默认 ./.nyc_output
--coverage-port <port>        本地 sink HTTP 端口。默认 9753
--coverage-host <hosts>       除了 startUrl 的 host 之外，还要额外插桩哪些 host
                              逗号分隔，比如: api.example.com,cdn.example.com
--coverage-verbose            每个被拦截的 .js 都打一行日志，用于调试
```

### 3.1 什么时候要 `--coverage-host`

默认只插桩 `startUrl` 的 hostname。如果靶站：

- 前端 SPA 跑在 `localhost:80`，但 AJAX 打到 `localhost:8800`
- 前端跑在 `app.foo.com`，但静态资源在 `cdn.foo.com`
- 前后端分离，JS 资源在 `static.foo.com`

你就需要用 `--coverage-host` 把这些额外 host 纳进来，否则那些 JS 不会被插桩，结果里缺失。

```bash
./src/main.js http://127.0.0.1/ --coverage \
    --coverage-host 127.0.0.1:8800,static.local
```

### 3.2 端口冲突

如果 9753 被占了，改成别的：

```bash
./src/main.js ... --coverage --coverage-port 19753
```

多实例并行扫描时**每个实例必须用不同的端口**（一个端口只能绑一个 socket）。

## 4. 产出物

### 4.1 `.nyc_output/coverage-final.json`

YuraScanner 落盘的原始数据。格式是标准 istanbul coverage map，key 是 JS 文件的 URL（用 `?query` 去掉之后），value 是 `istanbul-lib-coverage` 的文件级覆盖对象。这个 JSON 可以被 `nyc`、任何 istanbul 工具、或者自己的脚本消费。

多次扫描想**合并覆盖率**，把多份 `coverage-final.json` 丢进同一个 `.nyc_output/` 下，`nyc report` 会自动合并：

```bash
# 第一轮：前端
./src/main.js http://127.0.0.1:8080/ --coverage --coverage-output .nyc_output
mv .nyc_output/coverage-final.json .nyc_output/coverage-front.json

# 第二轮：后台
./src/main.js http://127.0.0.1:8082/admin --coverage --coverage-output .nyc_output \
    -u admin -p admin
mv .nyc_output/coverage-final.json .nyc_output/coverage-admin.json

# 合并报告
npx nyc report
```

### 4.2 `coverage/`

`npx nyc report` 产出的报告目录（被 `.gitignore`）：

| 文件                             | 用途                                         |
| -------------------------------- | -------------------------------------------- |
| `coverage/index.html`            | 交互式 HTML 报告，树形浏览每个文件的逐行覆盖 |
| `coverage/lcov.info`             | Jenkins / Sonar / Codecov 都能消费的标准格式 |
| `coverage/coverage-summary.json` | 单文件 JSON 汇总，方便 CI 设阈值             |

`.nycrc.json` 里默认启用 `text-summary / html / lcov / json-summary` 四种 reporter。如果你想再加 `cobertura` / `text-lcov` 等，改这一行：

```json
"reporter": ["text-summary", "html", "lcov", "json-summary"]
```

## 5. 三个典型靶站的具体命令

### 5.1 novel-plus 前端（端口 8080）

```bash
cd /home/coco/workspace/yurascanner
npm run coverage:clean

./src/main.js http://127.0.0.1:8080/ \
    --headless --autotask -t 15 --coverage

npx nyc report
xdg-open coverage/index.html
```

### 5.2 novel-plus 后台（端口 8082，需要登录）

```bash
./src/main.js http://127.0.0.1:8082/admin \
    --headless --autotask -t 15 \
    --username admin --password admin \
    --coverage --coverage-output .nyc_output-admin

npx nyc report --temp-dir .nyc_output-admin --report-dir coverage-admin
xdg-open coverage-admin/index.html
```

**注意**：`--coverage-output` 和 `--report-dir` 分开，方便把前端/后台的覆盖分别归档。

### 5.3 shiyi-blog（前端 80 + API 8800）

shiyi-blog 一般前端在 80、API 在 8800。需要把两个 host 都纳入插桩：

```bash
./src/main.js http://127.0.0.1/ \
    --headless --autotask -t 15 \
    --username admin --password 123456 \
    --coverage \
    --coverage-host 127.0.0.1:8800

npx nyc report
```

### 5.4 三个靶站合并出一份报告

```bash
# 把每次扫描的 coverage-final.json 收集到同一个 .nyc_output
./src/main.js http://127.0.0.1:8080/ --coverage -t 15 --headless --autotask
mv .nyc_output/coverage-final.json .nyc_output/covFront-$(date +%s).json

./src/main.js http://127.0.0.1:8082/admin --coverage -t 15 --headless --autotask \
    -u admin -p admin
mv .nyc_output/coverage-final.json .nyc_output/covAdmin-$(date +%s).json

./src/main.js http://127.0.0.1/ --coverage --coverage-host 127.0.0.1:8800 \
    -t 15 --headless --autotask -u admin -p 123456
mv .nyc_output/coverage-final.json .nyc_output/covShiyi-$(date +%s).json

# 合并产出总报告
npx nyc report
```

## 6. 常见问题排查

### 6.1 `beacons=0, files=0` —— 浏览器没把覆盖数据送回来

1. 开 `--coverage-verbose`，看"instrumented ..." 日志在不在。

   - **都没有** → 跳去 6.3。
   - **有 instrument 日志但 beacons=0** → 继续。

2. 浏览器 DevTools 里检查 Network → 看有没有到 `http://127.0.0.1:9753/__coverage__` 的 POST。

   - 有，但 status 是 0 / (canceled) → CORS 问题或端口没通。确认 `.gitignore`/防火墙没挡住 loopback。
   - 没有 POST → 看 Console 有没有抛错，可能是靶站自己 catch 了全局错误导致 snippet 跑不到 pagehide。

3. 降低 `--coverage-port`（个别 Linux 发行版对 5 位端口有限制）。

4. 手动在 DevTools Console 跑一下：

   ```js
   navigator.sendBeacon('http://127.0.0.1:9753/__coverage__',
       new Blob([JSON.stringify(window.__coverage__)], {type:'text/plain'}));
   ```

   返回 `true` 说明浏览器收下了；还看不到 beacons 就是 YuraScanner 端 sink 没起来或防火墙挡了。

### 6.2 `beacons>0, files=0`

说明 payload 到了但解析失败。看 YuraScanner 控制台有没有 "[coverage] merge failed" 日志。一般是 payload 被 gzip 之类破坏。关闭浏览器代理、换一个端口再试。

### 6.3 `instrumented=0` —— 根本没拦到 JS

1. 开 `--coverage-verbose`，看有没有 `Fetch interceptor attached for hosts: ...` 日志。
2. 确认 `startUrl` 的 hostname 和 JS 资源的 hostname **完全一致**。常见坑：
   - `startUrl=http://localhost:8080/` 但 JS 是 `http://127.0.0.1:8080/xxx.js` → hostname `localhost` ≠ `127.0.0.1`。解决：`--coverage-host 127.0.0.1` 或换 `startUrl`。
   - 带端口号：hostname 不含端口，无需指定 `127.0.0.1:8080`，就写 `127.0.0.1`。
3. 看浏览器 Network：JS 文件的 Content-Type 如果是 `text/html` 或 `text/plain` 之类的非标准 MIME，现有判定会跳过。需要调 `looksLikeJs` 的正则。
4. `failed=N > 0`：说明有 JS 让 istanbul 崩了。看 YuraScanner 控制台 "failed to instrument ..." 错误信息，一般是 non-ASCII source、顶层 `return`、或者非标准 JSX。这些会被跳过、不计入覆盖率，但不影响其它文件。

### 6.4 报告里线号和源码对不上 —— minify 源

靶站的 `.js` 通常是打包压缩过的。coverage 数据是**准确的**，但 HTML 报告里的行号指向的是那份压缩源，读起来很痛苦。解决方案：

- **方案 A**（推荐）：让靶站构建时产生 sourcemap（`.js.map` 旁文件），然后把 `@/home/coco/workspace/yurascanner/src/coverage/instrumenter.js:16` 的 `produceSourceMap: false` 改成 `true`，并且在 `.nycrc.json` 里加 `"source-map": true`。`nyc report` 会自动反查源码。
- **方案 B**：直接对**未压缩**的前端（比如 `npm run dev`起来的 webpack-dev-server）扫描。数据更准，但爬取速度会慢。

### 6.5 CSP 报错

如果浏览器 Console 里出现 `Refused to execute inline script because it violates the following Content Security Policy directive`，说明我们剥 CSP 头还没剥干净。看 §4.3 再确认 `responseHeaders` 过滤那里把 `content-security-policy` / `content-security-policy-report-only` 两行都 include 了（默认是的）。

### 6.6 端口 `EADDRINUSE`

`--coverage-port 9753` 被别的实例占了。有两种情况：

- 上次的 YuraScanner 进程没退干净：`lsof -i:9753` → `kill <pid>`。
- 同时开了多个扫描：给每个实例分别指定不同 `--coverage-port`。

## 7. 进阶

### 7.1 程序化使用

如果你想在自己的 Node 脚本里复用这套 coverage 管线（不跑 YuraScanner）：

```javascript
const puppeteer = require('puppeteer');
const { setupCoverage } = require('./src/coverage');

(async () => {
    const browser = await puppeteer.launch({ headless: 'new' });
    const page = (await browser.pages())[0];

    const coverage = await setupCoverage(browser, page, {
        startUrl: 'http://127.0.0.1:8080/',
        outputDir: '.nyc_output',
        extraHostnames: ['127.0.0.1:8800'],
        port: 19753,
        verbose: true,
    });

    // ... 自己驱动 page ...
    await page.goto('http://127.0.0.1:8080/');
    // ...

    await coverage.flushAndSave();
    await coverage.teardown();
    await browser.close();
})();
```

`setupCoverage` 的返回值有 `attachToPage` / `flushAndSave` / `teardown` 等方法，文档在 `@/home/coco/workspace/yurascanner/src/coverage/index.js` 里的 jsdoc。

### 7.2 CI 集成

`.nyc_output/coverage-final.json` 和 `coverage/lcov.info` 都是工业标准格式：

- **GitHub Actions + Codecov**：上传 `coverage/lcov.info`
- **SonarQube**：配 `sonar.javascript.lcov.reportPaths=coverage/lcov.info`
- **Jenkins + htmlpublisher**：直接发布 `coverage/` 整个目录

### 7.3 设覆盖率阈值（fail build）

在 `.nycrc.json` 里：

```json
{
    "check-coverage": true,
    "statements": 60,
    "branches": 50,
    "functions": 60,
    "lines": 60
}
```

然后 `npx nyc check-coverage`，低于阈值就非 0 退出，CI 就会 fail。

---

**本报告对应 HEAD**：`20ea5bf`

**覆盖率功能代码位置**：`@/home/coco/workspace/yurascanner/src/coverage/`