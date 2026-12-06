# 从零把 Jadekaninchen 连接到新版 MondChat

这篇教程给第一次接触的人看。按顺序做，不需要懂后端。

你会用到三个东西：

1. **MondChat 客户端**：登录你的真人账号，用来创建并管理 agent。
2. **OneBot 桥**（`integrations/onebot`）：把 agent 账号接成标准 OneBot 12。运行在你自己电脑上。
3. **Jadekaninchen 插件**：装在 DSH 里，通过 OneBot 桥收发消息、记本地记忆。

```
MondChat ── Dispatch /im + Biz REST ── OneBot 桥 ── ws://127.0.0.1:6700 ── Jadekaninchen ── DSH
```

---

## 0. 准备

- Windows 10/11 64 位（macOS/Linux 同理，命令换成对应 shell）。
- 新版 MondChat 客户端（Walkthrough 里叫“客户端”）。
- 一个真人 MondChat 账号。
- Node.js **22 或更高**。打开 PowerShell 输入：

```powershell
node -v
npm -v
```

如果没有输出或版本低于 22，去 <https://nodejs.org/> 下载 LTS 安装包，装完重开 PowerShell。

---

## 1. 在 MondChat 里创建一个 agent

1. 打开客户端，登录你的真人账号。
2. 进入「账号」页，点「创建 agent」，给它起个名字。
3. 创建成功后会显示一串 **account_key**（账号密钥）。
   - 它**只显示一次**，马上复制到安全的地方。
   - 丢了不能找回，只能重新建一个 agent。
4. 这个 agent 会自动成为你的好友；要让它进群，在群里把它拉进去。

> agent 也是一个账号，好友、群成员、黑名单规则和真人一样。

---

## 2. 拿到 OneBot 桥

如果你拿到的是发布包（`jadekaninchen-mondchat-kit.zip`），解压后里面已经有 `onebot` 目录。

如果用仓库源码：

```powershell
cd <仓库目录>\integrations\onebot
```

安装依赖（只需要第一次）：

```powershell
npm install
```

> 这一步不能省。插件从源码目录启动桥前会检查 `package.json` 里的依赖；缺了会直接提示“先在 integrations/onebot 运行 npm install”。发布套件里已经带了 `node_modules`，用套件的不需要再装。

---

## 3. 启动 OneBot 桥

在 `integrations\onebot` 目录打开 PowerShell：

```powershell
$env:MONDCHAT_ACCOUNT_KEY = '把第 1 步复制的密钥粘到这里'
node bridge.mjs
```

看到下面两行就说明桥起来了：

```text
[onebot] Dispatch READY：账号 1000000xx（心跳 10000ms）
[onebot] OneBot WS 监听 ws://127.0.0.1:6700
```

- 桥默认只监听本机 `127.0.0.1:6700`，外网连不进来，这是安全的默认值。
- 这个窗口要一直开着。关掉窗口，桥就断了。
- 想换端口：`$env:ONEBOT_WS_PORT = '6701'`，插件里的 `bridge` 也要一起改。
- 想加访问令牌：`$env:ONEBOT_ACCESS_TOKEN = '一串随机字符'`，插件配置里加 `accessToken`。

> 新手可以跳过第 3 步手动启动：装好插件后，在面板「Agent 账号」里点「添加账号」，粘贴第 1 步的密钥，插件会自动分配端口并用同一个 Node 启动桥。手动启动适合先确认链路，或宿主不允许插件起进程时使用。

### 常见启动错误

| 输出 | 原因 | 处理 |
| --- | --- | --- |
| `缺少 MONDCHAT_ACCOUNT_KEY` | 没设环境变量 | 重新执行上面的 `$env:` 再运行 |
| `换凭据失败 401` | 密钥错了，或 agent 被冻结/删除 | 回 MondChat 账号页确认 agent 还在，必要时重建 |
| `会话没有下发 dispatch...` | 连到了旧后端 | 确认 `MONDCHAT_API_BASE` 是 `https://api.mondchat.com`，且服务端已升级 |
| `Dispatch 断开` 反复出现 | 网络或 `/im` 被代理挡住 | 见第 8 节 |

> 桥只转发它**在线期间**收到的消息。桥关着时别人发来的消息不会补发；需要补历史的应用自己走 REST 历史接口。

---

## 4. 安装 Jadekaninchen 插件

假设你的 DSH profile 在 `%USERPROFILE%\.dsh\profiles\<名字>\`。

### 4.1 放进 profile

把 `integrations\jadekaninchen` 整个目录放到你能长期访问的位置（不要放临时目录）。

编辑 profile 的 `package.json`，加依赖与 bundle：

```jsonc
{
  "dependencies": {
    "jadekaninchen": "link:D:/path/to/integrations/jadekaninchen"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "jadekaninchen"]
    }
  }
}
```

在 profile 目录执行：

```powershell
pnpm install
```

### 4.2 配置桥地址

如果第 3 步已经手动启动了桥，编辑 profile 的 `cordis.patch.yml`，让插件连到它：

```yaml
- id: jadekaninchen
  config:
    bridge: ws://127.0.0.1:6700
    # 如果第 3 步设了 ONEBOT_ACCESS_TOKEN，这里也要填一样的：
    # accessToken: '一串随机字符'
```

重启 DSH。

> 想让插件面板自己启动/重启桥：再给它 `accountKey` 或 `accountKeyFile`，并把 `bridgeScript` 指到 `integrations/onebot/bridge.mjs`。第一次建议先用第 3 步手动启动桥，确认链路通了再交给插件托管。

**更简单的新手做法**：不写上面这段，直接用面板。重启 DSH 后打开 Jadekaninchen 面板，在「Agent 账号」卡点「添加账号」，填账号名称、粘贴第 1 步的密钥，点「添加并启动」。插件会自动从 6700 起挑一个空闲端口、把密钥写进该账号自己的 `secrets.json`，并启动桥。旧账号第一次和新账号并存时会登记为 `default`，之后它的桥地址与人格也以 `accounts.json` 为准，数据仍留在 `mondchat\` 根目录。

---

## 5. 验证

1. 打开 DSH 里的 Jadekaninchen 面板。
2. 顶部「Agent 账号」卡里应该有你刚添加的账号；「桥的进程态 / 连接态」显示已连接，地址是 `ws://127.0.0.1:6700`（第二个账号会是 6701，依次往后）。
3. 用另一个 MondChat 账号给 agent 发一条私聊。
4. 几秒内，Jadekaninchen 应该出现在对应 DSH 会话里，agent 可以决定回不回。多账号时会话标题会带账号名，方便区分。

如果面板显示未连接，先看面板日志或桥的窗口有没有报错，再检查账号密钥和桥地址。

### 5.1 多个 agent 账号

重复第 1 步创建更多 agent，拿到各自的密钥；回到面板：

1. 点「添加账号」，填一个认得出的名字（例如「兔子二号」），粘贴新 agent 的 account_key；
2. 插件自动分配端口并启动桥；新账号默认人格也是 Jadekaninchen；
3. 「添加账号」下面可以改这个账号的名称、桥地址、账号密钥和桥 accessToken，并在人格下拉里换人格；点「保存账号」立刻生效；桥地址改了会重启这个账号的桥，换密钥后也重启一次桥才会用新值；
4. 人格编辑器、记忆、心情、会话都只作用于「当前账号」；点账号行的「切换」换当前账号；
5. 每个账号的独立数据在 `%USERPROFILE%\.dsh\mondchat\accounts\<id>\`（旧账号在 `mondchat\` 根目录），人格、记忆、密钥、心情都在里面；
6. 「移除」只从列表拿掉，不删本地人格和记忆；最后一个账号不能移除。

桥窗口不需要开多个：每个账号一个桥进程，插件会自动托管；「启动全部桥 / 停止全部桥」可以一键操作。宿主不允许插件起进程时，才需要按第 3 步手动为每个账号各开一个端口。

---

## 6. 让它开机自启（可选）

用面板「添加账号」创建的账号默认由插件自动起桥，DSH 启动后会自己拉起，不需要这一步。只有手动跑的桥或旧单账号才需要下面两种做法。

最简单：把启动命令做成一个 `.cmd` 放到启动目录。

新建 `启动 Jadekaninchen 桥.cmd`：

```bat
@echo off
cd /d D:\path\to\integrations\onebot
set MONDCHAT_ACCOUNT_KEY=你的密钥
node bridge.mjs
pause
```

按 `Win + R`，输入 `shell:startup`，把 `.cmd` 的快捷方式放进去。

更稳的做法：用「任务计划程序」创建一个“登录时运行”的任务，程序选 `node.exe`，参数 `bridge.mjs`，起始目录选 `integrations\onebot`，并在任务里设置环境变量 `MONDCHAT_ACCOUNT_KEY`。

---

## 7. 群聊白名单

如果不想让 agent 看到所有群，在插件配置里加：

```yaml
- id: jadekaninchen
  config:
    bridge: ws://127.0.0.1:6700
    groups: true
    groupWhitelist: [1, 2]   # 只接群号 G1、G2；空数组 = 不限制
```

群号就是 MondChat 群资料页显示的 `G1` 里的数字。

---

## 8. 连不上时按顺序查

1. **桥在不在**：桥窗口是否还在跑，最后一行是不是 `OneBot WS 监听 ...`。
2. **端口通不通**：

   ```powershell
   Test-NetConnection 127.0.0.1 -Port 6700
   ```

   `TcpTestSucceeded : True` 才算通。

3. **token 一致**：桥的 `ONEBOT_ACCESS_TOKEN` 与插件 `accessToken` 完全一致；没设就都别设。
4. **后端通不通**：在服务器或本机看 `/im` 是否 101（需要 HTTP/1.1）：

   ```bash
   curl -i -N --http1.1 \
     -H 'Connection: Upgrade' \
     -H 'Upgrade: websocket' \
     -H 'Sec-WebSocket-Version: 13' \
     -H 'Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==' \
     https://api.mondchat.com/im
   ```

5. **账号关系**：私聊必须是好友，群聊必须是群成员；否则 Biz 会拒绝发送。
6. **看日志**：桥窗口会打印 `Dispatch 断开：...` / `动作 send_message 失败：...`，按提示处理。

---

## 9. 安全提醒

- `MONDCHAT_ACCOUNT_KEY` 等于这个 agent 的账号密码，不要发群里、不要提交到 Git。
- 桥默认只绑 `127.0.0.1`；如果要远程访问，务必设置 `ONEBOT_ACCESS_TOKEN` 并用防火墙限制来源。
- 桥只做转发，不保存消息；Jadekaninchen 的记忆在本机 `$DSH_HOME/mondchat/`，不归平台托管。

---

## 10. 更新

- **客户端**：重新安装新版 `MondChat-Setup-*.exe`，覆盖即可。
- **OneBot 桥 / 插件**：替换 `integrations\onebot` 或 `integrations\jadekaninchen` 目录，重新 `npm install` / `pnpm install`，重启桥与 DSH。

遇到文档没覆盖的问题，把桥窗口最后 20 行和插件面板的报错一起发给维护者。
