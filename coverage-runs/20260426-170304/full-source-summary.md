# YuraScanner 四站点 Code Coverage 

- **统计来源**: Istanbul/nyc 运行时覆盖率 + YuraScanner `coverage:full-source` 全源码覆盖率

## 1. 指标说明

| 指标           | 含义                                                         | 推荐用途                                                  |
| -------------- | ------------------------------------------------------------ | --------------------------------------------------------- |
| 全源码行覆盖率 | `coveredSourceLines / sourceLines`，未加载源码文件按 0 覆盖计入 | 衡量 YuraScanner 对整个前端源码项目的真实覆盖程度         |
| 执行行覆盖率   | `coveredExecutableLines / executableLines`，只统计浏览器实际加载并进入 coverage 的文件 | 衡量已访问页面内部代码执行充分程度，接近 nyc Lines 覆盖率 |
| 文件加载率     | `loadedSourceFiles / sourceFiles`                            | 衡量 YuraScanner 是否把源码文件/页面模块加载到了浏览器    |
| 未加载文件     | 未出现在 coverage JSON 中的源码文件                          |                                                           |

## 2. 总览

| 范围       | 全源码行覆盖率 | 执行行覆盖率 | 文件加载率 | 源码文件 | 已加载/总文件 | 未加载文件 |
| ---------- | -------------: | -----------: | ---------: | -------: | ------------: | ---------: |
| 四站点合计 |      **7.24%** |   **45.44%** | **59.11%** |      269 |       159/269 |        110 |

```text
全源码行覆盖率  █░░░░░░░░░░░░░░░░░░░ 7.24%
执行行覆盖率    █████████░░░░░░░░░░░ 45.44%
文件加载率      ████████████░░░░░░░░ 59.11%
```

## 3. 四站点 Coverage 汇总

| 站点            | target        | 全源码行覆盖率 | 执行行覆盖率 | 文件加载率 | 源码行覆盖 | 执行行覆盖 | 文件加载 | 未加载文件 | unmapped |
| --------------- | ------------- | -------------: | -----------: | ---------: | ---------: | ---------: | -------: | ---------: | -------: |
| shiyi-blog 后台 | `shiyi-admin` |     **11.35%** |       60.67% |     59.60% | 1835/16162 |  1836/3026 |    59/99 |         40 |        0 |
| shiyi-blog 前台 | `shiyi-front` |      **5.04%** |       39.07% |     88.73% |  946/18754 |   946/2421 |    63/71 |          8 |        0 |
| novel-plus 后台 | `novel-admin` |      **4.78%** |       34.32% |     33.33% |   452/9454 |   452/1317 |    27/81 |         54 |        0 |
| novel-plus 前台 | `novel-front` |      **6.50%** |       22.93% |     55.56% |   163/2509 |    163/711 |    10/18 |          8 |        0 |

## 4. 四站点可视化条形图

### shiyi-blog 后台 (`shiyi-admin`)

```text
全源码行覆盖率  ██░░░░░░░░░░░░░░░░░░ 11.35%  [很低]
执行行覆盖率    ████████████░░░░░░░░ 60.67%  [中]
文件加载率      ████████████░░░░░░░░ 59.60%  [中]
```

### shiyi-blog 前台 (`shiyi-front`)

```text
全源码行覆盖率  █░░░░░░░░░░░░░░░░░░░ 5.04%  [很低]
执行行覆盖率    ████████░░░░░░░░░░░░ 39.07%  [低]
文件加载率      ██████████████████░░ 88.73%  [高]
```

### novel-plus 后台 (`novel-admin`)

```text
全源码行覆盖率  █░░░░░░░░░░░░░░░░░░░ 4.78%  [很低]
执行行覆盖率    ███████░░░░░░░░░░░░░ 34.32%  [低]
文件加载率      ███████░░░░░░░░░░░░░ 33.33%  [低]
```

### novel-plus 前台 (`novel-front`)

```text
全源码行覆盖率  █░░░░░░░░░░░░░░░░░░░ 6.50%  [很低]
执行行覆盖率    █████░░░░░░░░░░░░░░░ 22.93%  [低]
文件加载率      ███████████░░░░░░░░░ 55.56%  [中]
```

## 5. nyc 运行时覆盖率报告

这是来自对四个站点 `.nyc_output-*` 目录执行 `npx nyc report` 后得到的 `text-summary` 结果。这里的覆盖率只统计实际进入 nyc coverage 数据的文件，因此更接近“已加载代码的运行时覆盖率”。

### 5.1 nyc Coverage Summary 汇总

| 站点            | target        | Statements | Branches | Functions |  Lines |
| --------------- | ------------- | ---------: | -------: | --------: | -----: |
| shiyi-blog 后台 | `shiyi-admin` |     60.19% |   48.05% |    48.43% | 60.67% |
| shiyi-blog 前台 | `shiyi-front` |     39.69% |   24.24% |    41.20% | 39.07% |
| novel-plus 后台 | `novel-admin` |     34.38% |   18.78% |    31.68% | 34.32% |
| novel-plus 前台 | `novel-front` |     23.56% |   14.76% |    25.71% | 22.92% |

### 5.2 nyc Lines 覆盖率可视化

```text
shiyi-blog 后台   ████████████░░░░░░░░ 60.67%
shiyi-blog 前台   ████████░░░░░░░░░░░░ 39.07%
novel-plus 后台   ███████░░░░░░░░░░░░░ 34.32%
novel-plus 前台   █████░░░░░░░░░░░░░░░ 22.92%
```

### 5.3 nyc 原始结果

#### shiyi-blog 前台 (`shiyi-front`)

```text
Statements   : 39.69% ( 1137/2864 )
Branches     : 24.24% ( 290/1196 )
Functions    : 41.2% ( 349/847 )
Lines        : 39.07% ( 946/2421 )
```

生成命令：

```bash
npx nyc report --temp-dir "${COV_BASE}/.nyc_output-shiyi-front" \
    --report-dir "${COV_BASE}/coverage-shiyi-front" \
    --include '**/src/**' \
    --exclude '**/*.d.ts' \
    --exclude '**/auto-imports*' \
    --exclude '**/node_modules/**' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

#### novel-plus 后台 (`novel-admin`)

```text
Statements   : 34.38% ( 457/1329 )
Branches     : 18.78% ( 74/394 )
Functions    : 31.68% ( 154/486 )
Lines        : 34.32% ( 452/1317 )
```

生成命令：

```bash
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
    --exclude '**/druid/**' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

#### novel-plus 前台 (`novel-front`)

```text
Statements   : 23.56% ( 172/730 )
Branches     : 14.76% ( 57/386 )
Functions    : 25.71% ( 27/105 )
Lines        : 22.92% ( 163/711 )
```

生成命令：

```bash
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

#### shiyi-blog 后台 (`shiyi-admin`)

```text
Statements   : 60.19% ( 1875/3115 )
Branches     : 48.05% ( 605/1259 )
Functions    : 48.43% ( 572/1181 )
Lines        : 60.67% ( 1836/3026 )
```

生成命令：

```bash
npx nyc report --temp-dir "${COV_BASE}/.nyc_output-shiyi-admin" \
    --report-dir "${COV_BASE}/coverage-shiyi-admin" \
    --include '**/src/**' \
    --exclude '**/*.d.ts' \
    --exclude '**/auto-imports*' \
    --exclude '**/node_modules/**' \
    --reporter=html --reporter=lcov --reporter=text-summary
```

## 6. 各站点未加载源码文件 Top 10

### shiyi-blog 后台 (`shiyi-admin`)

| 序号 | 文件                                       | 源码行数 |
| ---: | ------------------------------------------ | -------: |
|    1 | `views/monitor/job/components/CronTab.vue` |      564 |
|    2 | `views/site/album/Photos.vue`              |      424 |
|    3 | `views/monitor/job/index.vue`              |      419 |
|    4 | `views/system/user/profile/index.vue`      |      361 |
|    5 | `views/site/friend/index.vue`              |      341 |
|    6 | `views/system/role/index.vue`              |      338 |
|    7 | `views/system/menu/index.vue`              |      331 |
|    8 | `views/system/dict/index.vue`              |      330 |
|    9 | `views/site/album/index.vue`               |      306 |
|   10 | `views/system/file/index.vue`              |      288 |

### shiyi-blog 前台 (`shiyi-front`)

| 序号 | 文件                                 | 源码行数 |
| ---: | ------------------------------------ | -------: |
|    1 | `views/profile/index.vue`            |     1267 |
|    2 | `views/editor/index.vue`             |      529 |
|    3 | `views/photos/detail.vue`            |      498 |
|    4 | `views/hotSearch/index.vue`          |      359 |
|    5 | `components/AlbumPassword/index.vue` |      113 |
|    6 | `components/Fireworks/index.vue`     |       98 |
|    7 | `api/user.js`                        |       80 |
|    8 | `api/dict.js`                        |        7 |

### novel-plus 后台 (`novel-admin`)

| 序号 | 文件                                           | 源码行数 |
| ---: | ---------------------------------------------- | -------: |
|    1 | `js/appjs/test/order/order.js`                 |      295 |
|    2 | `js/appjs/common/genColumns/genColumns.js`     |      279 |
|    3 | `js/appjs/novel/bookIndex/bookIndex.js`        |      190 |
|    4 | `js/appjs/novel/bookContent/bookContent.js`    |      162 |
|    5 | `js/appjs/system/roleDataPerm/roleDataPerm.js` |      162 |
|    6 | `js/appjs/common/log/log.js`                   |      153 |
|    7 | `js/appjs/system/menu/menu.js`                 |      147 |
|    8 | `js/appjs/system/dataPerm/edit.js`             |      123 |
|    9 | `js/appjs/system/user/edit.js`                 |      118 |
|   10 | `js/appjs/system/user/add.js`                  |      116 |

### novel-plus 前台 (`novel-front`)

| 序号 | 文件                           | 源码行数 |
| ---: | ------------------------------ | -------: |
|    1 | `javascript/YT.js`             |      580 |
|    2 | `javascript/ajaxfileupload.js` |      171 |
|    3 | `mobile/js/read.js`            |      141 |
|    4 | `mobile/js/lazyload.js`        |      131 |
|    5 | `javascript/user.js`           |       77 |
|    6 | `javascript/ycUtils.js`        |       30 |
|    7 | `javascript/date.js`           |       15 |
|    8 | `javascript/layer.m.js`        |        1 |

## 7. 原始产物

- **shiyi-blog 后台 coverage JSON**: `/home/coco/workspace/yurascanner/coverage-runs/20260426-170304/.nyc_output-shiyi-admin/coverage-final.json`
- **shiyi-blog 前台 coverage JSON**: `/home/coco/workspace/yurascanner/coverage-runs/20260426-170304/.nyc_output-shiyi-front/coverage-final.json`
- **novel-plus 后台 coverage JSON**: `/home/coco/workspace/yurascanner/coverage-runs/20260426-170304/.nyc_output-novel-admin/coverage-final.json`
- **novel-plus 前台 coverage JSON**: `/home/coco/workspace/yurascanner/coverage-runs/20260426-170304/.nyc_output-novel-front/coverage-final.json`

- **原始 full-source JSON**: `/home/coco/workspace/yurascanner/coverage-runs/20260426-170304/full-source-summary.json`