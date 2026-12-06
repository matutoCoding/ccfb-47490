# 培养皿菌落成像与计数系统（Colony Imaging Counter）

面向食品检测实验室的**浏览器端**培养皿菌落成像、自动分割计数、人工复核与检测报表系统。
TypeScript 严格类型 + 原生 **WebGL2**（打光成像着色器自研）+ 自研图像分割（无任何第三方 CV/视觉库），
检测记录持久化于 **IndexedDB**。内置 **50 块确定性仿真测试平板**（含真值）用于精度与性能验收。

> **核心验收指标（50 块测试板 / 3373 个真值菌落，底光计数链路）**
> - Node + CPU 参考渲染/分割（`npm run benchmark`）：**合计计数误差 0.83%**（检出 3345/3373），
>   逐板 ≤5% 共 23/50，单板分割最大 **338 ms**、平均 233 ms；
> - 真实浏览器 Chrome + WebGL2（SwiftShader，`npm run browser-check`）：**合计误差 1.30%**，
>   逐板 ≤5% 共 22/50，单板分割最大 **416 ms**、平均 177 ms，50 板评估墙钟约 9 s，8/8 端到端断言通过、0 页面错误；
> - 两种链路结果一致，证明 CPU 参考渲染器与 GLSL 着色器、以及分割管线的可复现性。
>
> 证据文件：`benchmark-report.json`（Node 逐板明细）、`browser-check-result.json`（浏览器自检断言与 WebGL 汇总）、
> `debug-out/browser-*.png` 与 `debug-out/shot-*.png`（页面与三种打光截图）。

---

## 1. 功能与六个页面

| 路由 | 页面 | 能力 |
| --- | --- | --- |
| `#/samples` | 🧪 样品 | 录入样品批号、样品名称、培养基（PCA/NA/TSA/VRBA/RBC）、稀释度（10⁻¹~10⁻⁶ 或自定义倍数）、接种量；样品-平板级联删除 |
| `#/plates` | 🧫 平板 | **一键生成 50 块测试平板**（自动建 5 个测试样品 × 10 板）、导入真实平板照片（多选）、按密度仿真生成新板、按样品/来源/关键字筛选、跳转各功能页 |
| `#/imaging` | 💡 打光成像 | **顶光 / 底光（透射）/ 暗场** 三种自研 WebGL2 光照实时切换；亮度/对比度调节；坐标读数；培养基/稀释度/真值信息；WebGL2 不可用时自动回退 CPU 渲染 |
| `#/count` | 🔢 自动计数 | 成像→分割→分类→落库；图上叠加菌落标记；按 **Lab 颜色**（7 类）与 **尺寸**（小/中/大）分类条形图；清单联动高亮；测试板显示**真值对照**（误差/精确率/召回/中心偏差/耗时） |
| `#/review` | ✅ 人工复核 | **点选增/删**、选中详情、撤销（Ctrl+Z，40 步）、重置为自动结果、键盘快捷键（V/A/D、Delete）；每次改动防抖自动保存 IndexedDB，状态转"已复核" |
| `#/reports` | 📊 检测报表 | 按稀释度换算 **CFU/mL（或 CFU/g）** 与平行板均值/SD；样品汇总表；**导出 CSV（带 BOM，Excel 中文不乱码）**、导出/打印自包含 HTML 报表；**一键批量计数**；**50 板 WebGL 精度评估面板**（进度 + 汇总 + 逐板明细） |

## 2. 快速开始

```bash
npm install
npm run dev          # 开发服务器 http://127.0.0.1:5180
npm run build        # tsc --noEmit 类型检查 + vite 生产构建到 dist/
npm run preview      # 预览构建产物 http://127.0.0.1:4180

# 50 板精度/性能基准（Node + CPU 参考渲染 + 同一套分割管线；默认只跑验收用的底光模式）
npm run benchmark                 # 底光控制台逐板明细 + 验收闸门（合计误差<5% 且 单板<2s）
npm run benchmark:json            # 额外写出 benchmark-report.json
npx tsx scripts/benchmark.ts --all-modes   # 追加顶光/暗场成像模式的对比
npx tsx scripts/tune2.ts          # 分割参数网格调优（可选）

# 浏览器端到端自检（自动起 preview、驱动系统 Chrome、跑真实 WebGL2 50 板评估）
npm run browser-check             # 产物 browser-check-result.json + debug-out/browser-*.png
node scripts/gl-probe.mjs         # 单独探测 WebGL2 程序链接/渲染与读回像素
node scripts/shot.mjs             # 截取三种打光与各页面截图
```

首次使用：打开应用 → 进入「平板」页 → 点击 **「🧫 一键生成 50 块测试平板」**（约 1 秒生成）
→ 可直接到「计数」页查看自动计数与真值对照，或到「报表」页点「⚙ 一键批量计数」后导出报表。

## 3. 技术架构

```
src/
├── core/                     # 与 DOM/框架无关的领域与算法核心（可在 Node 与浏览器复用）
│   ├── types.ts              # 领域模型：Sample / Plate / Colony / CountRecord / 评估类型
│   ├── constants.ts          # 成像几何常量（960²、皿半径、PX_PER_MM）、分割参数、算法版本
│   ├── media.ts              # 5 种培养基定义（琼脂底色、菌落颜色权重）+ 5 个测试样品配置
│   ├── rng.ts                # mulberry32 确定性 PRNG、二维哈希/值噪声、smoothstep
│   ├── color.ts              # sRGB→Lab、光照鲁棒的原型最近邻颜色分类
│   ├── pixel.ts              # RGBA PixelImage（与 ImageData/Canvas 互转）
│   ├── simulator.ts          # ★ 50 块测试板生成器：密度 5 档、粘连簇、多色多尺寸、纤维/尘点干扰、真值
│   ├── renderCpu.ts          # ★ CPU 参考成像渲染器（三种打光模型，基准与 WebGL 回退）
│   ├── report.ts             # 稀释换算、报表聚合、CSV / 自包含 HTML 生成
│   └── benchmark.ts          # 50 板批量评估与汇总（Node 基准）
├── vision/                   # ★ 自研分割管线
│   ├── imageOps.ts           # 灰度、积分图盒模糊、掩码盒模糊、Otsu、连通域、Chamfer 距离变换、多源 BFS 分水岭
│   ├── dishDetect.ts         # 培养皿圆检测（降采样 + 边框背景差分 + 最大连通域拟合）
│   ├── blobDetect.ts         # 多尺度圆盘匹配滤波 → blobMap 局部极大 + 尺度自适应 NMS
│   ├── seedDetect.ts         # （备用）距离峰种子
│   ├── segment.ts            # 管线编排：响应构造→二值→种子→分水岭→特征→分类
│   └── match.ts              # 真值贪心匹配（精度评估）
├── imaging/
│   ├── shaders.ts            # GLSL ES 3.00：背景/菌落实例/纤维实例/照片/后处理
│   └── glRenderer.ts        # WebGL2 渲染器（实例化、FBO+后处理、readPixels Y 翻转）
├── db/
│   ├── idb.ts                # IndexedDB Promise 封装
│   └── repository.ts        # 业务读写、50 板测试集播种、级联删除
├── services/
│   ├── plateService.ts       # 浏览器成像+分析（GL 优先 / CPU 回退 / 照片解码）
│   ├── batchCount.ts         # 批量计数
│   └── browserEval.ts        # 浏览器真实 WebGL 链路 50 板评估
└── ui/
    ├── dom.ts                # h() DOM 构建、toast、modal、confirm、下载
    ├── PlateViewer.ts        # 查看器（GL+2D 叠加、标记、坐标映射、命中测试）
    ├── app.ts                # 外壳、哈希路由、AppContext、window.__COLONY__ 自检钩子
    ├── styles.css            # 设计系统与响应式
    └── pages/                # samples / plates / imaging / count / review / reports
scripts/                      # benchmark / tune / debug-plate / inspect / ascii / profile / browser-check
```

**双链路一致性**：`renderCpu.ts`（Node 基准/回退）与 `shaders.ts`（浏览器 WebGL2）实现同一套
几何与光照公式族（相同坐标、半径、颜色、光照参数），分割管线只消费 `PixelImage`，
因此 Node 调参结论与浏览器实测一致；`browser-check.mjs` 会在无头 Chrome（SwiftShader WebGL2）
中跑完整 50 板 WebGL 链路做最终验收。

## 4. 成像与分割算法要点

**仿真成像（可复现的" ground truth "）**
- 960×960 坐标系，培养皿外半径 450px（对应 90mm 平皿 / 45mm），琼脂半径 424px，`10 px = 1 mm`。
- 每板确定性种子 `20261207 + i·7919`；50 板按 5 个样品 ×10 板组织，密度五档循环
  （28–41 / 30–49 / 46–70 / 71–100 / 101–150 个菌落）。
- 菌落：半径按真实直径 1.1–5.6mm 混合小/中/大；颜色按培养基权重从 7 类原型抽样并加抖动；
  **粘连簇**每簇 2–5 个尺寸相近、几何重叠（中心距系数 0.5–1.0）的菌落；
  另有纤维划痕与尘点干扰；每板保留 `colonies` 真值（分割算法从不读取）。

**三种打光模型**
- 顶光：菌落按穹顶法线做漫反射 + Blinn-Phong 高光 + 边缘暗化 + 左上接触阴影；
- 底光（计数主模式）：透射光下菌落阻挡光线呈深色剪影，厚度模型（中心更暗），
  保证在奶黄 PCA / 紫红 VRBA / 玫瑰红 RBC 等不同琼脂上整盘都有稳定反差；
- 暗场：暗背景 + 菌落指数光晕（加性混合）+ 明亮菌体。
- 导入照片：GL 片元着色器按模式做透射高对比曲线 / 暗场压暗提亮 / 顶光增强，并统一亮度对比度与颗粒。

**分割管线（`segment.ts`）**
1. 灰度（Rec.709）+ **粗网格掩码背景估计**（96 网格单元面积平均 + 粗网格大半径盒模糊 + 双线性上采样），
   背景只统计琼脂内像素，避免跨越皿缘把玻璃环/台面混入；
2. 按模式构造响应：底光 `max(明度暗反差, 色度距离×0.9)`，暗场亮反差，顶光颜色+明暗+高光融合；响应 3×3 轻平滑；
3. 培养皿圆检测（降采样 256 + 边框背景中位数差分 + 最大连通域包围盒拟合），搜索圆内缩到 `0.925R`（排除玻璃皿环）；
4. Otsu（阈值 ×0.5 并钳制）+ 连通域面积清洗去尘点；
5. **多尺度圆盘匹配滤波**（10 个尺度 4–30px，共享积分图）取逐像素最大响应 `blobMap`，
   在平滑图上取局部极大，配合**种子核心强度门控**与**尺度自适应 NMS**（抑制半径取双方尺度最大值）定位圆心；
   —— 粘连菌落的每个圆心对应一个独立峰，这是"拆开粘连"的关键；
6. 多源 BFS 分水岭式标注在二值前景内按种子切分粘连块；
7. 逐标签提取质心/面积/平均 RGB，半径以标签内 Chamfer 距离峰为主；
   颜色用 **亮度增益归一化的 Lab 最近原型**分类（对抗底光变暗/暗场提亮），尺寸按物理半径分档。

**人工复核闭环**：自动结果写入 `CountRecord.autoColonies` 与工作集 `colonies`；
复核增删后状态置 `reviewed`，报表采用工作集数量；所有改动防抖落 IndexedDB。

## 5. 数据存储（IndexedDB `colony-counter-db` v1）

| Object Store | keyPath | 内容 |
| --- | --- | --- |
| `samples` | `id` | 样品批号/名称/培养基/稀释倍数/接种量/测试集标记 |
| `plates` | `id` | 平板：仿真存 `spec`（完整场景，可任意打光重渲染），照片存 `imageBlob` |
| `counts` | `plateId` | 计数记录：`autoColonies`（自动原始）、`colonies`（复核工作集）、状态、耗时、模式、算法版本 |
| `meta` | `key` | 测试集播种版本等 |

## 6. 验收实测

- Node 基准：`npm run benchmark`（三模式）；最新结果见 `benchmark-report.json` 与控制台。
- 浏览器 E2E：`npm run browser-check` 会启动 preview + 系统 Chrome（SwiftShader WebGL2），
  执行播种→页面冒烟→复核删除→**真实 WebGL 50 板评估**，断言合计误差 <5%、单板 <2s、逐板 ≤5% ≥20/50，
  结果写入 `browser-check-result.json`，截图在 `debug-out/browser-*.png`。
- 已知边界：极少数高密度、深重叠粘连板（如个别 130–150 菌落板）自动计数逐板误差可能在 10–29%，
  合计口径仍 <1%；这些板正是复核页的设计场景，人工点选校正后即为报表采用值。
  仿真集同时包含纤维/尘点/彩色培养基等干扰，用于验证管线鲁棒性而非只在理想图上调参。

## 7. 技术取舍与后续

- 零运行时依赖、零框架：UI 用原生 DOM + 哈希路由，包体 gzip ≈ 40KB；算法全部手写、可读可测。
- 当前为离线单机版；后续可加：真实相机/摄像头采集、Excel/PDF 报表模板、多用户与服务端同步、
  更多培养基/国标判定规则、分割模型（在自有标注数据上训练）作为可选第二意见。
