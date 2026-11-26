# 本地插件列表图标未显示的排查记录

记录日期：2026-11-26。状态：原因已确认，暂缓修复。

## 环境与现象

- Paseo Desktop 管理的本地 daemon，版本 0.17.4。
- 插件 ID：`paseo-turn-limit-recovery`，显示名称：Paseo Hook Actions。
- 安装来源为当前仓库的本地目录。
- 插件列表显示名称首字母 `P`，没有显示配置的图标；插件本身处于 running 状态。

## 已验证的证据

1. `paseo-plugin.json` 已声明 `icon: assets/icon.png`。
2. 文件存在，是有效的 512 × 512 RGBA PNG；`package.json` 的 files 包含 assets 目录。
3. 本地 `paseo plugin ls paseo-turn-limit-recovery --json` 正确返回 icon 字段。
4. 重载插件成功，插件正常运行，但重载不能改变宿主列表取图标的逻辑。
5. 检查已安装 Paseo 应用的客户端 bundle：InstalledTab 的已安装行和更新行都仅从关联的商店 listing 读取 icon，未使用本地插件 manifest 的 icon。
6. PluginTile 在没有 icon 时直接渲染名称首字母；截图中的 P 与该分支一致，并非已证明的 PNG 网络加载失败。
7. 提取本机 bundle 中实际的已安装行渲染函数并用桩依赖执行：本地插件传入 icon 后，渲染参数仍为 undefined；传入商店 listing.icon 时则正确传递。

当次临时复现脚本与结果：`/tmp/opencode/paseo-review/icon-repro.mjs`、`/tmp/opencode/paseo-review/icon-repro.json`。临时文件可能被系统清理，以上文字保留关键结论。复现使用桩依赖，验证的是实际行函数的图标选择逻辑，不代表完成了真实图片加载的端到端测试。

## 结论与修复方向

这是本机 Paseo 0.17.4 客户端对本地目录安装插件的列表图标支持缺口。插件配置有效，无需更换 PNG 或反复重载。此前仅验证 running 状态不足以证明图标显示正常。

保留本地目录开发方式时，应修复 Paseo 主程序：将包内图标安全地转换为客户端可访问的资源，再让已安装列表与更新列表使用该资源作为图标来源。不能仅将 listing.icon 回退为 plugin.icon：assets/icon.png 是相对于插件目录的路径，不能直接作为桌面或远程手机客户端的资源 URL。需要进一步核查宿主已有资源接口再决定具体实现；本次尚未实现或验证该传输路径。

另一条路径是发布带图标的商店条目并通过该条目安装，使用宿主现有的 listing.icon 分支。这与直接从 Git 或本地目录安装不同。此路径尚未在该插件上实际验证。

本次未修改 Paseo 应用安装文件，也未为了图标问题变更插件代码。

## 参考

- https://github.com/getpaseo/paseo/blob/v0.17.4/public-docs/plugins/publishing.md
- https://github.com/getpaseo/paseo/blob/v0.17.4/public-docs/cli.md
