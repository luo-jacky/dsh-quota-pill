# dsh-quota-pill

DSH（DeepSeek Harness）聊天输入栏的**额度信息 pill**：在 composer 下方与宿主 activity/usage pill 同排显示一颗额度胶囊，点击弹出明细面板，一眼看到当前模型计费链路的用量与余额。

## 额度源

| 源 | 数据来源 | 上游接口 | 显示条件 |
| --- | --- | --- | --- |
| ZCode 免费 plan | `~/.dsh/zcode-start-plan/accounts.db` 中的 `zcode_jwt` 凭据（由 dsh-zcode-startplan 写入，只读打开） | `GET {origin}/api/v1/zcode-plan/billing/balance` | 检测到凭据 |
| GLM / BigModel Coding Plan | 同库中的 API key 凭据，或配置 `bigmodelApiKey` 兜底 | `GET https://bigmodel.cn/api/monitor/usage/quota/limit`（5 小时 / 周 / 月三窗口；逆向自官网用量页，非官方文档接口） | 检测到 key |
| DeepSeek 开放平台余额 | 环境变量（默认 `DEEPSEEK_API_KEY`）或配置 `deepseekApiKey` | `GET https://api.deepseek.com/user/balance`（官方接口） | 检测到 key |
| DeepSeek 官方账号余额 | 宿主 `deepseekAccount` 服务（桌面端登录的付费账号，可选注入） | 宿主服务直读 | 服务存在且已登录 |

展示规则：pill 只显示与**当前会话模型计费链路**相关的源（DeepSeek 模型只看 DeepSeek，GLM/ZCode 模型只看 GLM 体系）；模型路由未知时退回显示全部源。某个源拉取失败时该源显示 ⚠ 行，不会整颗消失。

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
    cacheMs: 55000         # summary 缓存毫秒数（≥ 5000）
```

所有字段可省略，省略时用默认值（全部源开启、缓存 55s）。

## 工作原理

- **Host 侧**（`index.js`）：注册 `GET /api/quota-pill/summary` 路由（仅接受 loopback 请求），并行拉取各源并缓存；`?refresh=1` 绕过缓存回源。客户端每 60s 轮询、缓存 55s，因此每次轮询最多回源一次。
- **Client 侧**（`client.js`）：经 `conversation.composer.dock` slot 注入 pill；面板为 pill 的内联绝对定位子元素（正上方弹出），样式使用宿主主题 token，卸载即移除。切换模型（路由变化）立即绕缓存刷新。
- 不依赖 cordis timer 服务（定时用全局 `setTimeout` / `setInterval`），`webServer` 与 `deepseekAccount` 均为可选注入——headless 或无账号服务的组合下插件照常加载，只是对应源隐藏。
- 账号库以只读方式打开；SQLite WAL 库只读打开失败（`-shm/-wal` 缺失）时，自动复制 db 及 wal/shm 到可写临时目录打开副本读取，用完即删，**不写原库**。

## 兼容性

- DSH 0.3.x – 0.4.x（在 0.4.0-rc.1 desktop profile 上实测）。
- 凭据只在本机读取、只发给对应上游（zcode.z.ai / bigmodel.cn / api.deepseek.com），无任何第三方上报。

## License

MIT