// 模块导入链冒烟测试:确认所有页面/核心模块可被无错误加载(不执行 DOM 渲染)
// 运行:npm run test:imports

async function main(): Promise<void> {
  const mods = [
    '../sim/rng.ts',
    '../sim/scene.ts',
    '../sim/rasterizer.ts',
    '../segment/morphology.ts',
    '../segment/segment.ts',
    '../segment/cfu.ts',
    '../bench/test-plates.ts',
    '../bench/matcher.ts',
  ];
  let ok = 0;
  for (const m of mods) {
    await import(m);
    ok++;
    console.log(`  ✓ 加载 ${m}`);
  }
  console.log(`\n✅ ${ok} 个核心模块全部可正常导入(无循环依赖/语法错误)`);
}

main().catch((e) => {
  console.error('❌ 模块加载失败', e);
  process.exit(1);
});
