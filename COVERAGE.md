# YuraScanner 覆盖率采集功能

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
 │    pagehide / beforeunload / visibilitychange → sendBeaconFlush      │
 │    setInterval → fetch 分批 flush                                     │
 │    window.__ys_flush_coverage__ 供 Puppeteer 主动调用                  │
 │                                                                      │
 │  加载 JS → 被 Fetch 域拦截 → 收到 YuraScanner 回填的插桩版 → 执行         │
 │                                                                      │
 │  插桩代码跑时往 window.__coverage__ 累加计数                            │
 │                                                                      │
 │  导航边界 / 定时 / 交互后 → 分批 POST 到 127.0.0.1:9753/__coverage__    │
 │                    fetch 用 cors 检查状态，beacon 只作卸载兜底          │
 └──────────────────────────┬──────────────────────────────────────────┘
                            │ HTTP POST
 ┌──────────────────────────▼──────────────────────────────────────────┐
 │                    CoverageCollector                                 │
 │   同一文件多次上报时，对 statement/function/branch 命中数取最大值       │
 │   避免周期 flush + 主动 flush 造成计数膨胀                              │
 │                                                                      │
 │   shutdown() 时 → fs.writeFileSync('<output>/coverage-final.json')   │
 └──────────────────────────────────────────────────────────────────────┘
                            │
                            │  用户执行
                            ▼
                       npx nyc report / coverage:full-source
                            │
                            ▼
                  HTML / LCOV / json-summary
                  全源码统计（未加载源码文件也计入 0 覆盖）
```

## 3. 关键技术决策（踩过的坑）

### 3.1 CDP Fetch 与 Puppeteer 请求拦截互斥

**问题**：Puppeteer 的 `page.setRequestInterception(true)` 内部也会开启 CDP
`Fetch` 域，和我们自己的 `Fetch.enable` **同时存在时会相互覆盖**，表现为 `Fetch.continueRequest` 调用没有对应事件的未知 `requestId`，脚本直接 hang 住。

**解决**：开启 `--coverage` 时，让 `PageWrapper` 跳过原有的`setRequestInterception`；把"阻止跨域跳转"这件事也下放到 CDP 拦截器里做（`handleRequestStage` 里判定 `resourceType === 'Document' && !isSameHost` 就`Fetch.failRequest`）。

对应代码：

- `@/yurascanner/src/common-utils/page-wrapper.js:53-71` —— `restrictNavigationToSameHost` 在`skipPuppeteerRequestInterception` 为真时直接 return
- `@/yurascanner/src/coverage/interceptor.js:119-141` —— 请求阶段的跨域终止逻辑

### 3.2 sendBeacon 的 `text/plain` 陷阱

**问题**：第一次跑烟雾测试时 `beacons=0`，覆盖率一直是空。排查后发现浏览器**静默丢弃了** beacon 请求。

**原因**：`navigator.sendBeacon` 如果带的 Blob `type` 不是 CORS safelisted 的三种之一（`application/x-www-form-urlencoded` / `multipart/form-data` / `text/plain`），浏览器会要求先做 preflight OPTIONS。而 sendBeacon **不支持preflight**，所以直接失败，还不报错。

**解决**：客户端 snippet 的 beacon 仍使用 `text/plain;charset=UTF-8`，服务端不看 Content-Type，body 本身是 JSON，仍能正确 parse。当前实现还会把 coverage map 拆成小批次：周期 flush 使用 `fetch` + `mode: 'cors'`，能检查 HTTP 状态；`sendBeacon` 只在页面隐藏/卸载时兜底，且不再把数据标记为已确认发送。

对应代码：

- `@/yurascanner/src/coverage/client-snippet.js` —— 分批序列化 changed coverage entries；fetch 成功后才更新发送签名；sendBeacon 使用 text/plain 规避 preflight

### 3.3 必须剥掉某些响应头

重写响应 body 时，下面这些头**必须删**，否则浏览器会拒绝执行或解压失败：

| 响应头                                | 不删会怎样                                                   |
| ------------------------------------- | ------------------------------------------------------------ |
| `Content-Length`                      | 原长度不等于插桩后长度，浏览器可能截断或阻塞                 |
| `Content-Encoding`                    | 原来是 `gzip`/`br`，我们 fulfill 回去的是明文 UTF-8，浏览器解压失败 |
| `Content-Security-Policy`             | 目标站如果用了 `script-src 'self' 'sha256-xxx'`，插桩后的哈希变了，浏览器直接 block |
| `Content-Security-Policy-Report-Only` | 同上，会产生大量假报告                                       |

对应代码：`@/yurascanner/src/coverage/interceptor.js:181-189`

### 3.4 Page 重建（goto recovery）后的重新挂接

**问题**：`PageWrapper.goto()` 在导航失败时会 **关掉当前 page，新开一个**。那时旧 CDPSession 就废了，客户端 snippet 也不在新 page 上；如果不处理，从此以后所有 JS 都不再被插桩。

**解决**：在 `PageWrapper` 加一个 `onPageReplaced` 回调，`main.js` 把 `coverage.attachToPage(newPage)` 绑进去；`goto()` 的 recovery 分支里先 await这个回调，再继续。

对应代码：

- `@/yurascanner/src/common-utils/page-wrapper.js:24-33` —— 字段定义
- `@/yurascanner/src/common-utils/page-wrapper.js:94-103` —— `goto()` 内部调用
- `@/yurascanner/src/main.js:127-129` —— `main.js` 把回调绑过去

### 3.5 主动 flush 页面 coverage

**问题**：只依赖 `pagehide` / `beforeunload` 会漏掉长时间停留页面、点击后无导航、异常恢复前的 coverage。

**解决**：`PageWrapper` 增加 `onCoverageFlush` hook，在 `goto`、`typeElement`、`clickElementNoNavigation`、`clickElement`、`submitForm` 以及错误恢复分支前后调用；`main.js` 将该 hook 绑定到 `coverage.flushFromPages()`。

### 3.6 统一的 shutdown 路径

**问题**：原来 `main.js` 里 timeout 的回调直接 `process.exit(0)`，**同步**退出，会丢掉还缓冲在内存里的覆盖数据。而且 Ctrl+C 也没处理。

**解决**：引入 `shutdown(exitCode, reason)` 幂等函数，处理：

- 正常 crawl 结束
- `setTimeout` 超时
- `SIGINT` / `SIGTERM`
- `uncaughtException`

每条路径都先 `await coverage.flushAndSave()`，再 `coverage.teardown()`，再 `process.exit()`。

对应代码：`@/yurascanner/src/main.js:44-70`

### 3.7 只插桩同源 + 看上去是 JS 的响应

**判定规则**（见 `@/yurascanner/src/coverage/interceptor.js:22-46`）：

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
    "coverage:full-source": "node src/coverage/full-source-summary.js",
    "coverage:clean": "rm -rf .nyc_output coverage"
}
```

- `istanbul-lib-instrument` 做插桩（AST 改写）
- `istanbul-lib-coverage` 做 coverage map 的合并
- `nyc` 做报告产出（dev 依赖即可，运行时不需要）
- `coverage:full-source` 做全源码覆盖统计，把未加载源码文件也纳入分母

### 4.2 新增模块 `src/coverage/`

| 文件                                                | 作用                                                         |
| --------------------------------------------------- | ------------------------------------------------------------ |
| `@/yurascanner/src/coverage/instrumenter.js`        | 封装 `istanbul-lib-instrument`，加 sha1 内存缓存；同一份源码只插桩一次 |
| `@/yurascanner/src/coverage/client-snippet.js`      | 注入到每个新文档；分批上报 `window.__coverage__`；暴露 `window.__ys_flush_coverage__` 给 Puppeteer 主动 flush |
| `@/yurascanner/src/coverage/server.js`              | 纯 `http` 模块起的本地 sink，默认监听 `127.0.0.1:9753/__coverage__`；带 CORS 头、体积上限 |
| `@/yurascanner/src/coverage/collector.js`           | 聚合 coverage；同一文件多次上报时对命中数取最大值，避免重复 flush 放大计数 |
| `@/yurascanner/src/coverage/interceptor.js`         | 挂 CDP `Fetch`，请求阶段处理跨 host 策略，响应阶段对同源 JS 插桩后 fulfill |
| `@/yurascanner/src/coverage/index.js`               | 高层入口 `setupCoverage`；暴露 `attachToPage` / `flushFromPages` / `flushAndSave` / `teardown` |
| `@/yurascanner/src/coverage/full-source-summary.js` | 全源码统计命令；读取 coverage JSON + 源码目录，把未加载源码文件计为 0 覆盖 |

### 4.3 改动的现有文件

#### `src/main.js`

```javascript
// 1) 新引入
const { setupCoverage } = require('./coverage');

// 2) Coverage CLI 选项
.option('--coverage', ...)
.option('--coverage-output <dir>', ..., '.nyc_output')
.option('--coverage-port <port>', ..., '9753')
.option('--coverage-host <hosts>', ...)        // 逗号分隔 hostname
.option('--coverage-exclude <patterns>', ...)  // 逗号分隔 RegExp
.option('--coverage-no-default-excludes', ...)
.option('--allow-cross-host-scripts', ...)
.option('--block-cross-host-images', ...)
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
    pageWrapper.onCoverageFlush = async () => {
        await coverage.flushFromPages();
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
    this.onPageReplaced = null;                    // 页面重建后重新挂 coverage
    this.onCoverageFlush = null;                   // 关键交互点主动 flush
    this.skipPuppeteerRequestInterception = false; // coverage 开启后避免和 CDP Fetch 冲突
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

- `@/yurascanner/.nycrc.json` —— 告诉 `nyc` 用 `.nyc_output` 读、`./coverage` 写，启用 `text-summary` + `html` + `lcov` + `json-summary`，并识别 `.vue` / `.ts` 等扩展
- `@/yurascanner/package.json` —— 增加 `coverage:full-source` 脚本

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

---

# 第二部分：使用手册

## 1. 本次测试目标和产物约束

这次 coverage 测试的目标不是测试被测应用本身，而是用 Istanbul 覆盖率衡量 **YuraScanner 实际走到了哪些前端源码**。因此需要同时看两类数据：

| 数据                   | 说明                                                         | 适用场景                               |
| ---------------------- | ------------------------------------------------------------ | -------------------------------------- |
| `nyc report`           | 只统计浏览器实际加载并上报过的文件                           | 看已加载文件内部哪些行/分支/函数被命中 |
| `coverage:full-source` | 读取 coverage JSON + 源码目录，把未加载源码文件也按 0 覆盖计入 | 衡量整个项目源码的真实覆盖率           |

推荐本次测试目录：

```bash
cd /yurascanner
RUN_ID="$(date +%Y%m%d-%H%M%S)"
COV_BASE="coverage-runs/${RUN_ID}"
mkdir -p "${COV_BASE}"
```

后续每个扫描写入：

```text
coverage-runs/<RUN_ID>/.nyc_output-<target>/coverage-final.json
coverage-runs/<RUN_ID>/coverage-<target>/...
coverage-runs/<RUN_ID>/logs/<target>.log
```

## 2. 从源码确认的四个目标

| target        | 访问地址                      | 源码根目录                                              | 技术栈                            | 说明                                                         |
| ------------- | ----------------------------- | ------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------ |
| `shiyi-admin` | `http://127.0.0.1:3000/login` | `/cve/shiyi-blog/blog-admin/src`                        | Vite + Vue3 + TS                  | `.env.development` 配置端口 3000，API 代理到 `http://localhost:8800/` |
| `shiyi-front` | `http://127.0.0.1:3001/`      | `/cve/shiyi-blog/blog-web/src`                          | Vite + Vue2 + JS                  | `vite.config.js` 读取 `VITE_APP_PORT`                        |
| `novel-admin` | `http://127.0.0.1:8088/login` | `/cve/novel-plus/novel-admin/src/main/resources/static` | Spring Boot + Thymeleaf + Layui   | `application.yml` 端口 8088，开发配置中默认登录展示账号 `admin` / `admin` |
| `novel-front` | `http://127.0.0.1:8083/`      | `/cve/novel-plus/novel-front/src/main/resources/static` | Spring Boot + Thymeleaf + 静态 JS | `application.yml` 端口 8083，重点统计 `/javascript/` 和 `/mobile/js/` 下的一方 JS |

## 3. YuraScanner coverage CLI 选项

当前 `src/main.js` 支持的 coverage 相关选项如下：

```bash
--coverage                         打开 Istanbul 插桩和 coverage 收集
--coverage-output <dir>            coverage-final.json 输出目录，默认 .nyc_output
--coverage-port <port>             本地 coverage sink 端口，默认 9753
--coverage-host <hosts>            额外允许插桩的 hostname，逗号分隔；注意这里匹配 hostname，不匹配端口
--coverage-exclude <patterns>      额外排除正则，逗号分隔；会追加到默认排除规则后
--coverage-no-default-excludes     禁用默认排除规则；一般不要使用
--allow-cross-host-scripts         coverage 扫描中允许跨 host script 请求；默认会阻断跨 host script
--block-cross-host-images          coverage 扫描中阻断跨 host image 请求；默认允许图片
--coverage-verbose                 输出每个拦截/跳过的脚本；只建议排障时开启
```

默认排除规则会跳过：

- CSS / SCSS / LESS 等样式资源。
- Vue SFC 的 `?vue&type=style` 样式模块。
- `/node_modules/`。
- Vite 内部模块：`/@vite/`、`/@id/`、`/@fs/`。

## 4. 结果生成命令

### 4.1 单项目 HTML / LCOV 报告

```bash
npx nyc report \
  --temp-dir "${COV_BASE}/.nyc_output-shiyi-admin" \
  --report-dir "${COV_BASE}/coverage-shiyi-admin"
```

报告入口：

```bash
xdg-open "${COV_BASE}/coverage-shiyi-admin/index.html"
```

### 4.2 全源码覆盖统计

`nyc report` 只能报告 coverage JSON 中出现过的文件；`coverage:full-source` 会把源码目录中未出现的文件也纳入统计。

读取默认既有产物：

```bash
npm run coverage:full-source
```

读取本次 `coverage-runs/<RUN_ID>` 产物：

```bash
npm run coverage:full-source -- --coverage-base "${COV_BASE}"
```

只看一个项目：

```bash
npm run coverage:full-source -- --coverage-base "${COV_BASE}" --target shiyi-admin
```

输出 JSON 到新文件：

```bash
npm run coverage:full-source -- \
  --coverage-base "${COV_BASE}" \
  --format json \
  --output "${COV_BASE}/full-source-summary.json"
```

## 5. 测试流程

### 5.1 准备本轮测试目录

```bash
cd /yurascanner
RUN_ID="$(date +%Y%m%d-%H%M%S)"
COV_BASE="coverage-runs/${RUN_ID}"
mkdir -p "${COV_BASE}/logs"
printf 'RUN_ID=%s\nCOV_BASE=%s\n' "${RUN_ID}" "${COV_BASE}" | tee "${COV_BASE}/run.env"
```

### 5.2 shiyi-admin 扫描 + 报告

后台前端是 Vite dev server，同源脚本路径通常是 `/src/...`，Istanbul key 会包含 `.vue` / `.ts` 源文件。登录表单默认值是 `admin` / `123456`，但有滑块验证码，自动登录是否成功取决于 YuraScanner 是否能处理当前 DOM。

```bash
cd /yurascanner
source "${COV_BASE}/run.env"

yurascanner http://localhost:3000/ \
    -u admin -p 123456 \
    --autotask --headless --screenshot \
    -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
    --coverage --coverage-output "${COV_BASE}/.nyc_output-shiyi-admin" \
    --coverage-port 9753 \
    --coverage-verbose \
    2>&1 | tee "${COV_BASE}/logs/outputs-shiyi-admin.txt"

npx nyc report --temp-dir "${COV_BASE}/.nyc_output-shiyi-admin" \
    --report-dir "${COV_BASE}/coverage-shiyi-admin" \
    --include '**/src/**' \
    --exclude '**/*.d.ts' \
    --exclude '**/auto-imports*' \
    --exclude '**/node_modules/**' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

### 5.3 shiyi-front 扫描 + 报告

```bash
cd /yurascanner
source "${COV_BASE}/run.env"

yurascanner http://localhost:3001/ \
    --autotask --headless \
    -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
    --coverage --coverage-output "${COV_BASE}/.nyc_output-shiyi-front" \
    --coverage-port 9754 \
    --coverage-verbose \
    2>&1 | tee "${COV_BASE}/logs/outputs-shiyi-front.txt"

npx nyc report --temp-dir "${COV_BASE}/.nyc_output-shiyi-front" \
    --report-dir "${COV_BASE}/coverage-shiyi-front" \
    --include '**/src/**' \
    --exclude '**/*.d.ts' \
    --exclude '**/auto-imports*' \
    --exclude '**/node_modules/**' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

### 5.4 novel-admin 扫描 + 报告

后台静态资源里第三方库很多，尤其 Layui、wangEditor、echarts、jquery、bootstrap、vue 等；不排除这些库会导致插桩体积暴涨甚至 OOM。建议只统计一方业务 JS。

```bash
cd /yurascanner
source "${COV_BASE}/run.env"

yurascanner http://localhost:8088/login \
    -u admin -p admin \
    --autotask --headless \
    -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
    --coverage --coverage-output "${COV_BASE}/.nyc_output-novel-admin" \
    --coverage-port 9755 \
    --coverage-exclude '\.min\.js,/layuimini/lib/,/layui/,/wangEditor/,/js/plugins/,/layuimini/js/lay-module/echarts/,/layuimini/js/lay-module/layuimini/,/js/jquery,/js/bootstrap,/js/vue,/js/layui\.js,/js/lay/' \
    --coverage-verbose \
    2>&1 | tee "${COV_BASE}/logs/outputs-novel-admin.txt"

npx nyc report --temp-dir "${COV_BASE}/.nyc_output-novel-admin" \
    --report-dir "${COV_BASE}/coverage-novel-admin" \
    --include '**/js/**' \
    --include '**/layuimini/js/lay-config.js' \
    --exclude '**/*.min.js' \
    --exclude '**/layui/**' \
    --exclude '**/layuimini/lib/**' \
    --exclude '**/layuimini/js/lay-module/**' \
    --exclude '**/wangEditor/**' \
    --exclude '**/js/plugins/**' \
    --exclude '**/js/jquery*' \
    --exclude '**/js/bootstrap*' \
    --exclude '**/js/vue*' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

### 5.5 novel-front 扫描 + 报告

前台的一方 JS 主要在运行时 URL `/javascript/` 和 `/mobile/js/` 下。

```bash
cd /yurascanner
source "${COV_BASE}/run.env"

yurascanner http://localhost:8083/ \
    --autotask --headless \
    -m MiniMax-M2.7 --model-endpoint https://api.minimaxi.com/v1 \
    --coverage --coverage-output "${COV_BASE}/.nyc_output-novel-front" \
    --coverage-port 9756 \
    --coverage-exclude '\.min\.js,/layui/,/wangEditor/,jquery,easyui' \
    --coverage-verbose \
    2>&1 | tee "${COV_BASE}/logs/outputs-novel-front.txt"

npx nyc report --temp-dir "${COV_BASE}/.nyc_output-novel-front" \
    --report-dir "${COV_BASE}/coverage-novel-front" \
    --include '**/javascript/**' \
    --include '**/mobile/js/**' \
    --exclude '**/*.min.js' \
    --exclude '**/layui/**' \
    --exclude '**/wangEditor/**' \
    --exclude '**/*jquery*' \
    --exclude '**/*easyui*' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

### 5.6 汇总全源码覆盖率

```bash
cd /yurascanner
source "${COV_BASE}/run.env"

npm run coverage:full-source -- \
    --coverage-base "${COV_BASE}"

npm run coverage:full-source -- \
    --coverage-base "${COV_BASE}" \
    --format json \
    --output "${COV_BASE}/full-source-summary.json"
```

打开四个 HTML 报告：

```bash
xdg-open "${COV_BASE}/coverage-shiyi-admin/index.html"
xdg-open "${COV_BASE}/coverage-shiyi-front/index.html"
xdg-open "${COV_BASE}/coverage-novel-admin/index.html"
xdg-open "${COV_BASE}/coverage-novel-front/index.html"
```

## 6. 如何判断测试是否有效

扫描结束时关注这一行：

```text
[coverage] saved ... (files=N, beacons=N, bytes=N, instrumented=N, cached=N, failed=N)
```

| 字段           | 判断标准                                                     |
| -------------- | ------------------------------------------------------------ |
| `instrumented` | 必须大于 0；否则没有脚本被插桩，通常是 host/端口或 Content-Type 判断问题 |
| `beacons`      | 应明显大于 1；如果长期是 1，说明周期 flush / 交互 flush 没起作用或页面一直未执行 snippet |
| `files`        | 应接近本轮实际加载的一方 JS 文件数；为 0 说明没有有效 coverage payload |
| `bytes`        | 不能只有 2 字节；`{}` 通常表示没有 coverage 数据             |
| `failed`       | 可以少量存在；过大说明某些 JS 语法无法被 Istanbul 解析，需根据日志增加 exclude |

再看全源码统计：

```bash
npm run coverage:full-source -- --coverage-base "${COV_BASE}"
```

重点关注：

- `files`：源码目录内纳入统计的文件数。
- `loaded`：本次扫描实际加载并上报 coverage 的源码文件数。
- `missing`：源码目录中完全未加载的文件数。
- `source %`：把未加载文件也计为 0 后的整体行覆盖率。

---

**当前覆盖率功能代码位置**：`@/yurascanner/src/coverage/`