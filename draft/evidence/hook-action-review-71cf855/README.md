# Hook + Action review 证据包

本目录属于 `main` / `71cf855b196011bf07ac923fc0816cc684c77649` 的两轮审查证据，主文档见 [详细结论](../../hook-action-implementation-review.md)。

`design-baseline.md` 从 `f67d6dcf940f8afa7d1cfdf50781483d5d41b2ac:draft/hook-action-rule-engine-design.md` 按字节归档。已有 JSON、JUnit 和日志来自原 review，没有因本次归档重新生成或覆盖。

两份 `.mts` 只作为 review 复现材料，使用 mock SDK 与临时 Store，不连接 daemon，不属于已实施的插件功能，也尚未集成进 `tests/`。相对原探针仅调整导入、输出目录变量并补充短测试超时说明。

## 运行

在受审查代码提交 `71cf855b196011bf07ac923fc0816cc684c77649` 的工作区根目录运行，并先安装与该提交 lockfile 相符的依赖。`draft` 文档分支不等于受审查代码；应在独立工作区检出该提交，并将本证据目录复制到相同相对路径：

```sh
review_output="$(mktemp -d)"
HOOK_ACTION_REVIEW_OUTPUT="$review_output" node --import tsx draft/evidence/hook-action-review-71cf855/reproduce-first-pass.mts
HOOK_ACTION_REVIEW_OUTPUT="$review_output" node --import tsx --test --test-reporter=junit --test-reporter-destination="$review_output/acceptance-tests.xml" draft/evidence/hook-action-review-71cf855/reproduce-second-pass.test.mts
```

第一份输出观察值；第二份断言正确行为，在当前基线预期 4 项失败并退出 1。退出 1 表示缺陷复现，不应报告为通过验收。输出位于 `review_output`，临时模拟执行数据结束时清理。

第一份探针将解析后的观察期缩短为测试值 10ms，不属于生产 schema 接受的设置；用代码检查共同判断成功提示路径是否存在观察截止。compact 的 elapsedMs 是单次观察值，不是性能基准。权限批准是 mock 方法的调用证据，不是实际授予权限或工具完成证明。

## 完整性与范围

`evidence-manifest.json` 记录其余文件的 SHA-256 与字节数。`portable-replay-verification.json` 单独记录本次归档的可移植复跑核验，不覆盖旧报告。未运行真实 provider/daemon/browser 验收。

仓库既有 `.gitignore` 忽略 `draft/` 和日志。本次将审查文档与本证据包显式纳入 `draft` 分支；没有修改 `.gitignore` 或生产代码。
