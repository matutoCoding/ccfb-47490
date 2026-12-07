# ColonyScope · 培养皿菌落成像与计数系统

浏览器内运行的食品检测实验室菌落成像/计数原型：**TypeScript + WebGL2 自研打光成像与分割**，
检测记录存 **IndexedDB**，包含 **样品 / 平板 / 打光 / 计数 / 复核 / 报表** 六个页面，
内置 **50 张带真值的仿真测试平板**。

## 运行

```bash
npm install
npm run dev        # 开发服务器（默认 http://127.0.0.1:5173）
npm run build      # tsc 类型检查 + vite 产物到 dist/
npm run preview   # 预览构建产物（默认 http://127.0.0.1:4173）
```

Node 离线基准（CPU 光栅 + 同一套分割/评分，无需浏览器）：

```bash
npm run bench:cpu -- all        # 三种打光模式 × 50 板
npx tsx scripts/tune.ts         # 底光参数扫描
npx tsx scripts/debug-image.ts P-009 top   # 输出 debug/*.png 调试图
node scripts/browser-check.mjs back        # 无头 Edge + CDP 验证 WebGL2 并截图
```

## 验收指标（50 张仿真板）

同一套分割代码分别在 Node CPU 光栅与浏览器真实 WebGL2（无头 Edge + ANGLE/SwiftShader）上实测：

| 指标 | CPU 参考实现（`bench:cpu`，底光） | 浏览器 WebGL2（`?selftest=1&modes=back`） |
| --- | --- | --- |
| 计数误差 ≤ 5% 的板数 | **50 / 50** | **50 / 50** |
| 最大单板计数误差 | **2.17%**（P-030，46→45） | **2.50%**（P-006） |
| 平均计数误差 | **0.18%** | **0.17%** |
| 单板耗时（成像+分割，含顶光颜色参考） | 平均 ~205 ms / 最大 ~365 ms | 平均 **~71 ms** / 最大 **176 ms**（软件渲染；真实 GPU 更快） |
| 最密板 P-050（275 个菌落，含粘连簇） | 275 / 275，误差 0 | 同分布场景下误差 ≤ 5% |

- 粘连拆分：每板含 2–4 菌落的可控粘连簇（中心距 0.62–0.94×半径和），距离变换峰 + 标记流域拆分；基准输出 TP/FP/FN 与精确率/召回率。
- 暗场模式经参数标定同样 50/50（最大 ≈ 4.9%，CPU）；顶光用于形貌/颜色观察并作为颜色分类的参考成像。
- 首次正常启动时应用会在后台自动跑一遍 50 板底光基准并把结果写入 IndexedDB（标记 `meta/bench-warmed-v1`），报表与复核页开箱即有完整数据；计数页的「运行 50 板自检」可随时手动复现。
浏览器内点击「计数」页的 **运行 50 板自检** 可复现真实 WebGL2 结果，或在控制台调用：

```js
await ColonyLab.benchmark('back')      // 50 板报告（误差/TP/FP/FN/耗时）
await ColonyLab.benchmarkAll()         // 三种模式
await ColonyLab.countPlate('P-001')    // 对单块板计数并写入 IndexedDB
ColonyLab.rendererInfo()               // WebGL2 渲染器字符串
```

无头自检：`http://localhost:4173/?selftest=1&modes=back` 会把 JSON 结果写入
`window.__COLONY_LAB_SELFTEST__` 与 `<pre id="selftest-json">`。

## 功能与页面

1. **样品** `#/samples`：样品名称、批号、稀释度（10⁻⁰~10⁻⁴）、培养基（PCA/NA/RBA/PDA…）、接种量；增删改查与统计。预置 10 个食品样品。
2. **平板** `#/plates`：50 张仿真测试板卡片墙（WebGL 缩略图）、按样品/来源筛选、**导入平板照片**（图片存 IndexedDB Blob）、一键重置测试集。
3. **打光** `#/lighting`：**顶光 / 底光 / 暗场** 三种照明实时切换（程序化着色器：琼脂/皿缘/菌落穹顶光照、透射吸收、暗场散射亮边、顶光接触阴影），上一张/下一张切换，显示 GL 渲染器信息。
4. **计数** `#/count`：自动分割 + 叠加圈选、总数/耗时 SLA 徽章、按颜色（乳白/淡黄/金黄/橙黄/粉红）与大小（小/中/大）分类条形图、菌落清单；**50 板基准面板**（汇总卡 + 逐板误差表，点行加载该板）；基准结果同时写入 IndexedDB。
5. **复核** `#/review`：左侧平板队列；画布上 **点选删除 / 切到添加模式点击补录**（自动估计半径与颜色）、右侧改判颜色、Delete 删除、Ctrl+Z 撤销、重置为自动结果、保存复核；全部操作写复核事件日志。
6. **报表** `#/reports`：按样品分组的报表（每板自动/最终计数、五类颜色构成、`CFU/g(mL)=N×稀释倍数÷接种量` 换算、结论），**导出 CSV**（UTF-8 BOM，Excel 直接打开）、**打印/另存 PDF**（专用打印样式）、报表快照存档 IndexedDB。

## 算法管线（`src/core/segment.ts`，纯 TS）

局部积分图背景估计 → 模式自适应显著性（底光=变暗、暗场=变亮、顶光=色差+亮度）→
直方图 Otsu 与稳健 MAD 阈值取大 → 二值化 → 开运算去噪 / 闭运算补环 / 填孔 →
两遍倒角距离变换（可选 3×3 平滑）→ 局部极大峰 + 强度排序 NMS →
标记控制的优先队列流域生长（粘连拆分）→ 区域特征（距离加权核心色、面积/等效半径）→
HSV 规则 + 原型最近邻颜色分类、按 mm 直径大小分类 → 近重合检出合并（仅顶光等场景，
合并阈值小于仿真粘连簇最小中心距系数，不误并真粘连）。

仿真器（`src/core/simulator.ts`）用确定性种子生成 50 板：计数 12–275 的密度梯度、
5 种培养基/颜色剖面、半径随密度变化、约 5–9% 板数的粘连簇；真值仅用于评分，不进入分割。
CPU 光栅化（`src/core/raster.ts`）与 WebGL 着色器（`src/gl/DishRenderer.ts`）共用同一成像模型，
Node 调参与浏览器验证走同一套分割代码。

## 数据存储

IndexedDB 库 `colony-scope-db`：`samples / plates（含图片 Blob）/ results（按 plateId）/
events（复核日志，按 plateId 索引）/ reports（报表快照）/ meta`。首次启动自动播种
10 样品 + 50 平板记录；仿真场景由 `(index, seed)` 确定性重建，不存图像。

## 目录

```
src/core/   类型、RNG、仿真器、CPU 光栅、分割、匹配评分、基准、分析、报表、导出
src/gl/     WebGL2 DishRenderer（背景/实例化菌落/阴影着色器）与成像器适配
src/data/   IndexedDB Repo 与种子
src/ui/     路由页面（samples/plates/lighting/count/review/reports）、PlateViewer、组件
src/app.ts  外壳、hash 路由、AppCtx、ColonyLab API、?selftest 自检
scripts/    CPU 基准、参数扫描、调试图、探针、CDP 浏览器验证
```
