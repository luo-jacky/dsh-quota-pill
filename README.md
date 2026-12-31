# dsh-quota-pill

DSH（DeepSeek Harness）聊天输入栏的**额度信息 pill**：在 composer 下方与宿主 activity/usage pill 同排显示一颗额度胶囊，点击弹出明细面板，一眼看到当前模型计费链路的用量与余额。

## 额度源

| 源 | 数据来源 | 上游接口 | 显示条件 |
| --- | --- | --- | --- |
| ZCode 免费 plan | `~/.dsh/zcode-start-plan/accounts.db` 中的 `zcode_jwt` 凭据（由 dsh-zcode-startplan 写入，只读打开） | `GET {origin}/api/v1/zcode-plan/billing/balance` | 检测到凭据 |
| GLM / BigModel Coding Plan | 同库中的 API key 凭据，或配置 `bigmodelApiKey` 兜底 | `GET https://bigmodel.cn/api/monitor/usage/quota/limit`（5 小时 / 周 / 月三窗口；逆向自官网用量页，非官方文档接口） | 检测到 key |
| DeepSeek 开放平台余额 | 环境变量（默认 `DEEPSEEK_API_KEY`）或配置 `deepseekApiKey` | `GET https://api.deepseek.com/user/balance`（官方接口） | 检测到 key |
| DeepSeek 官方账号余额 | 宿主 `deepseekAccount` 服务（桌面端登录的付费账号，可选注入） | 宿主服务直读 | 服务存在且已登录 |
| Trae 额度 | 已安装并启用的 `dsh-connect-trae` 插件（客户端同源读其路由，GUI 会话鉴权） | `GET /plugins/dsh-connect-trae/account-credits?region=cn` | 插件存在且有已登录账号 |
| WorkBuddy 积分 | 已安装并启用的 `dsh-connect-workbuddy` 插件（同上） | `GET /plugins/dsh-connect-workbuddy/account-credits?region=cn` | 插件存在且有已登录账号 |
| Grok 额度 | 已安装并启用的 `dsh-grok-kit` 插件（SuperGrok / X Premium OAuth 账号，同上） | `GET /plugins/dsh-grok-kit/quota` | 插件存在且已登录 |
| Google Gemini（Antigravity）额度 | 已安装并启用的 `dsh-agy-link` 插件（Antigravity / agy CLI 账号池，同上；消费 Google AI Plus/Pro 等订阅的 Antigravity 周额度） | `GET /plugins/agy-link/status`（读取 `pool.accounts[].quotas.google` 的 `remainingFraction` / `weeklyFraction`） | 插件存在且有已登录账号及配额数据 |
| Gemini App 额度 | 已安装并启用的 `dsh-agy-link` 插件的 **Gemini App（Task Mode）实验通道**（设置 → 插件 → Antigravity → Experimental 开启，需本机 Gemini 桌面端并添加账号；消费 Gemini App 桶额度，与 Antigravity 桶独立） | `GET /plugins/agy-link/gemini-app/status`（读取 `accountCapabilities[].usageLimits` 的 `currentPercent` / `weeklyPercent`，换算为剩余比例；同时展示模型组目录 Helium / Neon / Carbon / Hydrogen (Task)） | 通道已开启且账号已探到用量数据 |
| Google Gemini 额度 | 本机 Gemini CLI 的 OAuth 凭据 `~/.gemini/oauth_creds.json`（Host 读取并自动刷新 access_token，不回写文件） | `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`（Code Assist 内部接口，非公开文档；项目 id 优先 `geminiProject`/环境变量，否则 `loadCodeAssist` 自动解析） | 存在凭据文件且账号有可用配额桶 |

展示规则：pill 只显示与**当前会话模型计费链路**相关的源（DeepSeek 模型只看 DeepSeek，GLM/ZCode 模型只看 GLM 体系，Trae / WorkBuddy / Grok / Gemini 各按 provider 名匹配）；模型路由未知时退回显示全部源。某个源拉取失败时该源显示 ⚠ 行，不会整颗消失。插件类源（Trae / WorkBuddy / Grok）客户端侧缓存 120s，点击「刷新」或切换模型时立即重取。

## 安装

尚未发布到 npm，以本地 `link:` 方式装入 DSH profile：

```powershell
# 1. 克隆到本地任意位置
git clone https://github.com/luo-jacky/dsh-quota-pill.git $env:USERPROFILE\Documents\plugs\quota-pill-plugin

# 2. 在 DSH profile 的 package.json dependencies 中加入：
#    "dsh-quota-pill": "link:C:/Users/<you>/Documents/plugs/quota-pill-plugin"
#    然后在该 profile 目录执行 pnpm install

# 3. 完全重启 DSH，在插件页启用「Quota Pill」
```

> 修改 `link:` 插件的 `package.json`（engines/inject）或 `index.js` 的 inject 声明后，运行中的宿主不会热重组，必须**完全重启 DSH** 才生效。

## 配置

配置写在 profile 的 `cordis.patch.yml`（`- id: quota-pill` 条目）或插件设置页：

```yaml
- id: quota-pill
  name: 'dsh-quota-pill'
  config:
    zcode: true            # 显示 ZCode 免费 plan 源
    account: true          # 显示 DeepSeek 官方账号（桌面登录）余额源
    deepseek: true         # 显示 DeepSeek 开放平台余额源
    deepseekApiKeyEnv: 'DEEPSEEK_API_KEY'  # DeepSeek key 的环境变量名（空 = 关闭 env 通道）
    deepseekApiKey: ''     # DeepSeek key 字面量（优先于 env；留空 = 不用）
    bigmodelApiKey: ''     # BigModel Coding Plan key 字面量（自动发现失败时的兜底）
    trae: true             # 显示 Trae 额度源（读 dsh-connect-trae 路由）
    traeRegion: 'cn'       # Trae 区域面板：cn / ai / enterprise
    workbuddy: true        # 显示 WorkBuddy 积分源（读 dsh-connect-workbuddy 路由）
    workbuddyRegion: 'cn'  # WorkBuddy 区域：cn / global
    grok: true             # 显示 Grok 额度源（读 dsh-grok-kit 路由）
    agyLink: true          # 显示 Gemini（Antigravity）额度源（读 dsh-agy-link 的 /plugins/agy-link/status）
    geminiApp: true        # 显示 Gemini App（Task Mode）额度源（读 dsh-agy-link 的 /plugins/agy-link/gemini-app/status）
    gemini: true           # 显示 Google Gemini 额度源（读 Gemini CLI OAuth 凭据）
    geminiOauthFile: ''    # Gemini CLI OAuth 凭据路径（留空 = ~/.gemini/oauth_creds.json）
    geminiProject: ''      # Gemini Cloud Code 项目 id（留空 = 环境变量 / loadCodeAssist 自动解析）
    geminiClientId: ''     # Gemini OAuth 客户端 id（自动 refresh 所需；留空读 GEMINI_OAUTH_CLIENT_ID）
    geminiClientSecret: '' # Gemini OAuth 客户端 secret（留空读 GEMINI_OAUTH_CLIENT_SECRET）
    cacheMs: 55000         # summary 缓存毫秒数（≥ 5000）
```

所有字段可省略，省略时用默认值（全部源开启、缓存 55s）。

## 工作原理

- **Host 侧**（`index.js`）：注册 `GET /api/quota-pill/summary` 路由（仅接受 loopback 请求），并行拉取各源并缓存；`?refresh=1` 绕过缓存回源。客户端每 60s 轮询、缓存 55s，因此每次轮询最多回源一次。
- **插件额度源**（Trae / WorkBuddy / Grok）：由 **Client 侧**直接用 GUI 会话同源访问这些插件已经注册的 `/plugins/<插件>/account-credits|quota` 路由（这些插件自带账号凭证与上游逻辑，quota-pill 不重复实现）；对应插件未安装/未启用/未登录时路由返回 404/403 或空账号，该源静默隐藏。Host 只在 summary 的 `pluginSources` 里下发开关与区域（`trae`/`traeRegion`/`workbuddy`/`workbuddyRegion`/`grok`）。
- **Gemini**：走 Gemini CLI 的 Code Assist 额度接口（免费层 / Google One AI 订阅）；凭据文件不存在时静默隐藏。access_token 过期时可用 `geminiClientId` / `geminiClientSecret`（或环境变量）自动 refresh_token 换新；仓库不内置 OAuth 客户端凭据，未配置时仅使用尚未过期的 access_token（过期则需先用 Gemini CLI 跑一次刷新，或配置凭据）。该接口非公开文档，协议可能随 Google 更新而变化。
- **Client 侧**（`client.js`）：经 `conversation.composer.dock` slot 注入 pill；面板为 pill 的内联绝对定位子元素（正上方弹出），样式使用宿主主题 token，卸载即移除。切换模型（路由变化）立即绕缓存刷新。
- 不依赖 cordis timer 服务（定时用全局 `setTimeout` / `setInterval`），`webServer` 与 `deepseekAccount` 均为可选注入——headless 或无账号服务的组合下插件照常加载，只是对应源隐藏。
- 账号库以只读方式打开；SQLite WAL 库只读打开失败（`-shm/-wal` 缺失）时，自动复制 db 及 wal/shm 到可写临时目录打开副本读取，用完即删，**不写原库**。

## 兼容性

- DSH 0.3.x – 0.4.x（在 0.4.0-rc.1 desktop profile 上实测）。
- 凭据只在本机读取、只发给对应上游（zcode.z.ai / bigmodel.cn / api.deepseek.com / oauth2.googleapis.com / cloudcode-pa.googleapis.com，以及各插件自己的上游），无任何第三方上报。

## License

MIT
