# loon-cmcc · 中国移动 App 净化（Loon）

把 [ZenmoFeiShi/Qx](https://github.com/ZenmoFeiShi/Qx) 的中国移动 App 净化规则移植为 Loon 插件。脚本运行时未改写：原脚本是自包含纯 JavaScript（AES-CBC、MD5、UTF-8、Base64 全部内置），只依赖 Loon 原生提供的 `$request`、`$response`、`$done`。

上游：`cmcc-ad-clean.snippet` / `cmcc-ad-clean.js` v1.0.0（2026-12-19），commit `e9449f2c8e145942a420b6b4e4e29b7fc9aa9d12`，作者 TG@ZenMoFiShi。

## 安装

| 版本 | 适用 Loon | 插件地址（GitHub Raw） |
|---|---|---|
| 新版语法（推荐） | 3.5.1(983) 及以上 | `https://raw.githubusercontent.com/imthnio/loon-cmcc/main/Plugins/CMCC-Ad-Clean.lpx` |
| 旧版语法 | 3.5.1(982) 及更早 | `https://raw.githubusercontent.com/imthnio/loon-cmcc/main/Plugins/CMCC-Ad-Clean-Legacy.lpx` |

jsDelivr 镜像（GitHub Raw 不通时用）：

- 新版：`https://cdn.jsdelivr.net/gh/imthnio/loon-cmcc@main/Plugins/CMCC-Ad-Clean.lpx`
- 旧版：`https://cdn.jsdelivr.net/gh/imthnio/loon-cmcc@main/Plugins/CMCC-Ad-Clean-Legacy.lpx`

Loon 中添加插件 → 填入上面的 URL → 启用。

注意事项：

- 两个版本只装一个，不要同时启用（规则和脚本会重复叠加）。
- 插件通过 `#!source` 校验安装地址的 SHA-256，请原样使用上面的地址，不要追加查询参数或修改协议、域名。
- 镜像只用于下载插件文件；插件内的 `[Script]` 与 `#!icon` 仍指向 GitHub Raw，若 Raw 不通请让 Loon 走可用代理。
- 插件自带 `[Mitm]` 声明 `client.app.coc.10086.cn, res.app.coc.10086.cn`，无需手工添加 hostname，但需在 Loon 中开启 MitM 并信任证书。

## 净化项

| 目标 | 机制 |
|---|---|
| 开屏广告 | `DN/init/startInit` 请求直接 `reject` |
| 占位图 / 占位页 | `res.app.coc.10086.cn/zmfs/blank.png` → 1×1 图片；`blank.html` → 空 200 |
| 首页、我的页、导航栏、推荐区块 | 响应脚本解密 `rspBody`，过滤广告/推荐模块后重新加密 |
| 红点角标、推送、Toast、搜索热词 | 同一响应脚本按接口清空对应字段 |
| 兜底接口 | `DN/mypage/getMyPageWaterFall` 的 `rspBody` 置空数组 |

## 响应脚本覆盖的 12 个接口

```
DN/init/getNavigation
DN/bottomNavigationService/getNavigationInfo
DN/homePage/getTopAreaList
DN/multipleInterfaces/aggregationData
DN/myPageNew/getMyPageNew
DN/mypage/getMyPageWaterFall
SHS/codeTable/getHomeCodeTableList
SHS/codeTable/getPointConfiqUration
DH/toast/august/getToast
DH/message_query/index/getLatestPushMsg
DH/msg/ph/unReadTotal
DN/searchWord/getSearchWordInfo
```

脚本仅在响应头存在 `x-pen`（值 `14` 或 `2`）、不存在 `xd`、且解密后 `retCode == "000000"` 时改写；修改后同步修正 `r-token`（`md5(request['x-nonce'] + '+' + newBody)`）与 `Content-Length`。任一条件不满足即原样放行，不会让 App 白屏。

## 仓库结构

```
App-Icons/cmcc-official.png        插件图标（256×256）
App-Icons/cmcc.png                 同一图标的兼容别名（供已缓存的旧元数据使用）
Plugins/CMCC-Ad-Clean.lpx          新版语法插件（Loon 3.5.1(983)+）
Plugins/CMCC-Ad-Clean-Legacy.lpx   旧版语法插件（Loon ≤ 3.5.1(982)）
Scripts/cmcc-ad-clean.js           响应脚本（Loon 移植版，功能同上游）
tests/test-cmcc.js                 本地离线回归测试（纯 Node，无第三方依赖）
```

插件通过绝对 Raw URL 引用 `Scripts/cmcc-ad-clean.js`；修改脚本后 push 到 `main` 即生效（如 Loon 仍命中旧缓存，可在 App 内清理脚本缓存或稍候重试）。

## 验证

1. 安装后打开中国移动 App，开屏广告不再出现。
2. Loon 日志中应能看到 `client.app.coc.10086.cn/biz-orange/DN/init/getNavigation` 等请求的 Response Script 命中记录，且无 JS 报错。
3. 若首页白屏或接口报错，先关闭插件对比；再检查 Loon 版本与所选插件语法版本是否匹配（新版语法需要 3.5.1(983)+，982 及以下请改用 Legacy 版）。
4. 改完脚本后本地回归：`node tests/test-cmcc.js`（输出 `ALL TESTS PASSED` 即通过）。测试同时校验脚本的加解密/MD5/Base64 实现与 Node 内置实现一致、12 个接口规则行为与幂等性、两版插件规则覆盖、`#!source` 校验值与 README 安装地址一致。
