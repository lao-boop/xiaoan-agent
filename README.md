# 小安 · QQ 与企业微信助手

小安在 QQ 和企业微信里接待客户、协助员工办事。客户临时改了订单数量，它能沿用前文的自提时间重新起草确认消息；维修人员发来一张难以辨认的配件图，它会追问安装位置或用途，再给出判断。

## 对话示例

网页版可以发图后继续聊天，也可以接着问图中的细节。已用同一张题图连续验证读题、接话和读取参考码三轮。[打开网页版小安](https://3905.tools40116.top/bots/xiaoan) · [查看网页修复](https://github.com/ShiyaNgtAng-river/3905ChatBot/commit/a6ad7bc888db014d6f8b13162b4f739c4cbfdaa4)

**门店订单确认 · 本地控制台实机截图**

客户先订两箱滤芯，约定周五下午自提。第二轮只说“改成三箱，时间不变”，小安回复“三箱滤芯，周五下午自提，给您留好”。

![本地在线测试中的两轮对话：小安按新数量确认订单，并保留自提时间](docs/screenshots/order-confirmation.jpg)

**汽修配件识别 · 本次识图实跑回放**

小安看图后先问配件从车门哪个位置拆下。客户补充它通过导轨、连杆或拉索带动玻璃升降，小安识别为 **车门玻璃升降器总成**。下图将同一次模型调用流程中的原图与双方原话排在一起。

![汽配识图样本 0007：客户发图、小安追问、客户补充线索及最终识别结果](docs/screenshots/parts-identification.png)

## 当前功能

| 场景 | 小安能做什么 |
| --- | --- |
| 客户接待 | 在私聊和群聊中跟进询价、改量和自提安排，按会话检索历史消息，找回负责人、时间或地点。 |
| 语音沟通 | QQ 支持普通话转写、人名和地名纠错，遇到歧义可追问。企业微信使用平台随语音消息提供的转写文本。 |
| 汽配售后 | 结合配件照片、参考图库和客户补充的安装位置或用途识别部件，供门店询件时参考。 |
| 文档与配图 | 读取 Word、PPT、Excel，按问题提取原文、页面内容或单元格数值，也能生成文档、表格、演示稿和配图。 |
| 团队协作 | QQ 支持老板向员工或指定群传话、员工向老板汇报，收件消息标明原发话人。助手区分业务办理期限和发送时间，收到 QQ 的消息编号后向发起人确认已发。另支持转发附件。企业微信支持员工向老板汇报、定时投递和按来源查询记录。 |
| 本地控制台 | 在部署机器上查看连接状态、调整人格与配置、检查会话与日志，或进入「在线测试」直接发送文字。默认地址为 `http://127.0.0.1:3010/`。 |

本地多引擎语音识别使用 `data/models/` 中的模型，汽配参考图检索使用 `data/parts_gallery/` 中的索引与 ONNX 权重。部署时需另行配置大型模型、图库和服务凭据。

QQ 文字传话先从指令中提取收件对象和原话。需要模型判断时调用已配置的 DeepSeek。服务不可用时可复用本机的 Qwen2.5-3B-Instruct Q4_K_M 权重及 `llama_cpp` 运行环境。`QQ_LOCAL_INTENT_PYTHON` 可指定 Python 解释器，`QQ_LOCAL_INTENT=off` 可关闭本地后备。

## 测试结果

以下为截至 2026 年 12 月 3 日归档的功能测试。各项分别按问卷、句子、问题、图片、页面或投递任务计分。

| 测试项 | 样本与结果 |
| --- | --- |
| 私聊与群聊体验 | 15 份匿名问卷综合 **8.80/10**，其中私聊 6 份、群聊 9 份。 |
| 业务语音 | 200 条录音，自动转写整句正确 **180/200（90.0%）**；完成 5 次模拟文字追问后为 **183/200（91.5%）**。 |
| 银行客服口语 | 五模型本地识别 14 类请求，整句语义通过 **96/100**，1 条明确错误，3 条待核听，未触发追问。待核听保留在分母内。[完整报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/8bdc7a7de58fa76fbe156ea56b55cc47e6dfe34f/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Word/%E5%B0%8F%E5%AE%89%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%8A%A5%E5%91%8A.docx) · [逐句数据](https://huggingface.co/datasets/Lao0118/agent-test-data/tree/8bdc7a7de58fa76fbe156ea56b55cc47e6dfe34f/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/%E9%93%B6%E8%A1%8C%E5%AE%A2%E6%9C%8D%E8%AF%AD%E4%B9%89%E5%A4%8D%E6%B5%8B100%E6%9D%A1) |
| 长对话检索 | 5,000 条历史消息下答对 **968/1,000** 题；20,000 条下答对 **967/1,000** 题。 |
| 长期对话记忆 | LongMemEval-S 全量自动判对 **328/500（65.6%）**。改进偏好检索后，同一批 30 道用户偏好题从 **11/30（36.7%）** 提高到 **14/30（46.7%）**。[完整报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/c4bc98e8807b42b23ba439cb36fb6d091afe91dd/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%8A%A5%E5%91%8A.docx) · [偏好逐题对照](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/c4bc98e8807b42b23ba439cb36fb6d091afe91dd/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE/LongMemEval-S%E7%94%A8%E6%88%B7%E5%81%8F%E5%A5%BD30%E9%A2%98%E9%80%90%E9%A2%98%E5%AF%B9%E7%85%A7.jsonl) |
| 汽配识图 | 同一批 1,000 张目录图，Flash＋图库首图答对 **942 张（94.2%）**。对 139 张疑难图直接追问一次并给出预设线索后，累计答对 **977 张（97.7%）**。相同疑难图交给 Pro 看原图时，累计答对 **907 张（90.7%）**。 |
| Office 读取 | Word 原文提取 **167/168**，Excel 单元格取值 **166/166**。PPT 第二轮已评分的 561 页中通过 **549 页（97.86%）**，另有 1,725 页未评分。 |
| 文档与图片生成 | 各项最近完整批次中，Word、PPT、Excel 产物分别通过 **100/100**，图片通过 **99/100**。 |
| 传话与定时 | 本地模拟企微收件箱中，员工原话转达老板 **100/100**，分钟级定时投递 **50/50**。连续上传同名附件后，指定最后一份 **33/33**；选取较早版本仍有限制。 |
| QQ 署名传话 | 在本地 OneBot 模拟收件箱复测旧错例，**165/165** 通过。另测 300 条新业务指令，整条通过 **283/300（94.3%）**，其中老板发员工 **93/100**、老板发群 **92/100**、员工发老板 **98/100**。实际送达的 285 条都署名正确、业务正文无遗漏，其中 2 条群消息夹带给助手的交代。[465 条指令、收件记录与报告](https://huggingface.co/datasets/Lao0118/agent-test-data/tree/549c00daa2c140e7a6337aada87bc93d075c7e88/Agent%E4%BC%A0%E8%AF%9D%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/07%20QQ%E7%BD%B2%E5%90%8D%E4%BC%A0%E8%AF%9D) |

代码回归验证（`ab1f532`）：70 项 Node 测试、16 项 Python 测试和 4 个传话回归脚本全部通过。

### 测试数据

- [GitHub 测试数据索引](https://github.com/lao-boop/xiaoan-agent/tree/feature/tested-agent-20261124/test-data-digest)包含逐文件清单、各项测试的结果摘要，以及下载和校验脚本。
- [Hugging Face 原始测试数据](https://huggingface.co/datasets/Lao0118/agent-test-data)用于下载原始文件。复现上述测试时，请使用索引中记录的数据集版本。

## 快速开始

> 需要 Node.js 20+。首次运行请在项目根目录执行 `npm ci`。

1. **填密钥（推荐用 `.env`）**
   在项目根目录新建 `.env`：

   ```
   DEEPSEEK_API_KEY=sk-你的key
   REPLICATE_API_TOKEN=r8_你的token
   ONEBOT_ACCESS_TOKEN=OneBot那边的token
   CONSOLE_TOKEN=给控制台设的密码
   ```

   `config.json` 里对应的密钥字段留空即可，启动时会自动用环境变量覆盖。
   不建 `.env` 也可以，直接把 key 填进 `config.json → llm.apiKey`。
2. **接 QQ**（二选一，见下一节）
   装好 SnowLuma（本文验证过的方案）或 NapCat，用它登录一个 QQ 小号，并开启 OneBot 的 WebSocket 服务（默认 `127.0.0.1:3001`）。
3. **启动**
   双击 `start.bat`（或 `node src/index.js`）。控制台显示“已连接”就成功了，去 QQ 给小号发条消息。

`start.bat` 会自己找 Node（PATH、Program Files、本机 `.workbuddy` 里的 Node 都试一遍）。

## 接 QQ：选一种

> 两者都是 OneBot v11 实现，本程序代码不依赖具体用哪个。本仓库的示例与截图是在 **SnowLuma** 上验证的；NapCat 同样可用，只是步骤略有不同。

### 方式一：NapCat（社区最常用，可替换）

1. 电脑上先装好 QQ（QQNT），并**用一次你的 QQ 小号登录过**，让客户端准备好运行环境。
2. 到 [NapCat Releases](https://github.com/NapNeko/NapCatQQ/releases/latest) 下载 `NapCat.Shell.zip`（约 36MB），解压到比如 `C:\NapCat`。
3. 双击目录里的 `launcher.bat`。它会拉起 QQ 并注入 NapCat；浏览器打开 `http://127.0.0.1:6099`，用启动日志里的 token 登录。
4. 在 NapCat 的 WebUI 里扫码登录**小号**。
5. 进「网络配置」→ 新建「WebSocket 服务器」：
   - 地址 `127.0.0.1`，端口 `3001`
   - token 可以不设；设了就把同样的值填到 `.env` 的 `ONEBOT_ACCESS_TOKEN`（或 `config.json → onebot.accessToken`）
6. 回到本项目，确认 `onebot.wsUrl` 是 `ws://127.0.0.1:3001`，启动。

> ⚠️ NapCat 会接管它启动的那个 QQ 客户端。用小号时，主号建议在手机上或另一台设备上待着；同一台电脑上两个 QQ 号同时在线需要额外折腾（复制一份 QQ 目录、改端口），不建议新手尝试。

### 方式二：SnowLuma（视频里同款，本仓库验证过的方案）

> SnowLuma 的 EULA 规定安装、启动、扫码要由使用者自己完成，所以这一步得你本人操作；本程序只负责连它的 OneBot。

1. 到 [SnowLuma Releases](https://github.com/SnowLuma/SnowLuma/releases/latest) 下载 `SnowLuma-v*-win-x64.zip`，解压后双击 `launcher.bat`。
2. 打开日志里打印的 WebUI 地址（默认 `http://127.0.0.1:5099`），初始密码在启动日志里。按引导：同意条款 → 设密码 → 注入 QQ 进程 → 扫码登录小号。
3. 在 WebUI 里开启 **WebSocket 服务端**（默认端口 3001；HTTP API 默认 3000，本程序用不到）。
4. 把 `config.json → onebot.wsUrl` 填成 `ws://127.0.0.1:3001`，有 token 就一起填。

### 方式三：已经有一个 OneBot 实现

Lagrange.OneBot 之类的都行，只要是 OneBot v11 的**正向 WebSocket**（本程序作为客户端去连）：
把 `onebot.wsUrl` 指向它即可。

## 第一次用，建议这样配

1. 控制台 → **配置**：
   - `管理员 QQ`：填你自己的主号（能用 `/status`、`/draw` 等指令）
   - `允许私聊的 QQ`：先填你主号
   - `允许的群号`：先把要用的群填进来（不填就不理群消息）
2. 控制台 → **在线测试**：发一句“在吗”，看看人格和速度是否满意。
3. 控制台 → **人格**：不满意就直接改提示词，保存即生效。
4. 去 QQ 上私聊小号发消息；第一次回得慢一点是正常的（模型 + 打字延迟）。

## 控制台

启动后打开 <http://127.0.0.1:3010>（只监听本机；想加密码就在 `config.json` 里设 `console.token`）。

| 页面 | 能干什么 |
| --- | --- |
| 概览 | 连接状态、登录账号、模型、收发统计、运行时长、最近会话 |
| 人格 | 编辑 `data/persona.md`，保存即生效 |
| 配置 | 改 OneBot 地址、模型、白名单、群聊规则、出图后端 |
| 在线测试 | 不经过 QQ，直接和机器人对话（同一套人格和记忆） |
| 会话 | 翻每个人的聊天记录、看摘要和记忆、清空某个会话 |
| 日志 | 最近 500 行运行日志 |

## 配置说明

`config.json`（控制台保存时也会写这里）：

| 字段 | 说明 |
| --- | --- |
| `onebot.wsUrl` | OneBot 正向 WebSocket 地址，默认 `ws://127.0.0.1:3001` |
| `onebot.accessToken` | OneBot 的 access token，没设留空 |
| `llm.apiKey` / `llm.baseUrl` | DeepSeek（或任何 OpenAI 兼容）接口 |
| `llm.model` | 主对话模型，默认 `deepseek-v4-pro` |
| `llm.visionModel` / `llm.helperModel` | 看图、翻译提示词用的便宜模型，默认 `deepseek-flash` |
| `chat.maxBubbles` | 一次回复最多拆成几条消息 |
| `chat.splitDelayMs` / `firstDelayMs` | 分条停顿、第一句之前的“打字”延迟（毫秒区间） |
| `chat.historyTurns` | 上下文里带多少轮对话 |
| `chat.summaryTriggerChars` | 历史超过多少字开始压摘要 |
| `chat.group.replyOnAt` | 群里是否必须 @ 才回 |
| `chat.group.wakeWords` | 群里提到这些词也算叫它 |
| `chat.group.chanceReply` | 没被叫到时随机接话的概率（0 就是从不） |
| `chat.rateLimit.perChatPerMinute` | 每个会话每分钟最多回几条 |
| `access.adminQQ` | 管理员 QQ（能用管理指令） |
| `access.privateAllow` / `access.groupAllow` | 私聊 / 群白名单 |
| `access.allowAllWhenEmpty` | 白名单为空时是否放行所有人。**交付时这项是 `true`**（小号刚建、还没人知道它），你填上白名单后就自动只认白名单；想立刻收紧就把它改成 `false` |
| `image.enabled` / `image.provider` | 是否画图、用哪个后端 |
| `image.apiKey` / `image.baseUrl` | 出图后端的 key 和地址 |
| `tts.enabled` | 是否允许发语音 |
| `tts.voice` | 音色，默认 `zh-CN-XiaoyiNeural`（晓伊）；也可写别名 |
| `tts.rate` / `tts.pitch` | 语速 / 音调，如 `+10%`、`-5Hz` |
| `tts.pythonPath` | 指定装了 `edge-tts` 的 python，留空自动找 |
| `console.port` | 控制台端口，默认 3010 |
| `console.token` | 控制台访问令牌，留空则本机免密 |

## 出图：三种后端

| 后端 | 要不要 key | 限制 / 说明 |
| --- | --- | --- |
| `pollinations`（默认） | 不用 | 免费、免注册；**同一 IP 45 秒只能出一张**、最大 768×768、偶尔 503。程序会自动重试，失败会如实告诉对方“等会儿再画”。 |
| `siliconflow` | 要 | 硅基流动，FLUX.1-schnell 有免费额度，速度快、质量明显更好，**推荐长期用**。注册后在控制台填 key 即可。 |
| `openai` | 要 | 任何 OpenAI 兼容的 `/images/generations` 接口 |
| `mock` | 不用 | 本地固定图，给自测用，不消耗额度 |

提示词处理：中文会先用 `helperModel` 翻成英文 tag（主体保留原意），再发给出图接口；翻译失败就退回原文。主模型一般会直接用英文写 prompt，翻译只是兜底。

`pollinations` 出图本身要 10~60 秒（看它服务器心情），所以聊天里它会先回一句“等我一下，我画给你”，画完再把图发出来。想快就换 `siliconflow`。

## 常用指令（管理员私聊）

```
/help            看指令
/status          连接、模型、收发统计
/reset           清空当前会话记忆
/draw 画一只猫    直接出一张图
/say 你好呀       发一条语音（晓伊）
/sticker happy    发一张表情包（也可写 /sticker 生气）
/model deepseek-v4-pro   切换模型
```

## 自测

```bash
node scripts/e2e.js
```

会临时起 mock OneBot（端口 3199）和机器人，发三条消息（聊天、情绪、画图），确认收到回复和图片后退出。
不需要 QQ，不消耗出图额度，只消耗少量 DeepSeek token。想手动看过程：

```bash
node src/mock-onebot.js --port 3101 --qq 10001 --group 90001 --message "在吗||给我画一只猫"
# 另开一个窗口，把 config.json 的 wsUrl 指到 ws://127.0.0.1:3101，再 node src/index.js
```

## 目录结构

```
qq-bot/
  start.bat              启动脚本
  config.json            你的配置（含 key，别外传）
  config.example.json    配置模板
  assets/persona.default.md  默认人格（首次运行复制到 data/persona.md）
  src/
    index.js             入口：连接、白名单、群聊判定、指令、热更新
    brain.js             组装提示词、工具循环、分条
    memory.js            会话记忆与摘要
    llm.js               DeepSeek 调用（含重试）
    onebot.js            OneBot v11 WebSocket 客户端
    reply.js             拟人化发送（延迟、分条、语音、图片）
    tools.js             draw_image / send_voice / get_time / remember / send_sticker
    image.js             出图后端
    tts.js               语音合成（调用本机 Python 的 edge-tts）
    server.js            控制台 HTTP + API
    mock-onebot.js       模拟服务端（自测用）
  public/index.html      控制台页面
  data/
    persona.md           当前人格（可改）
    sessions/            每个会话的记忆
    images/              画出来的图
    audio/               合成出来的语音
    stickers/<分类>/      可选：放表情包，按分类建文件夹
    logs/bot.log         运行日志
  scripts/e2e.js         端到端自测
```

## 好友申请 / 入群邀请

- **好友申请**：默认自动通过（`access.autoAcceptFriend: true`），通过后发一条 `access.greeting` 欢迎语（留空就不发）。
- **入群邀请**：默认**不**自动通过（`access.autoAcceptGroupInvite: false`），免得被陌生人拉进乱七八糟的群；需要的话在控制台打开。
- 通过之后对方发消息会不会回，取决于白名单：白名单为空且 `allowAllWhenEmpty: true` 时谁都能聊；一旦填了 `adminQQ` / `privateAllow`，就只认名单里的人。
- 好友申请、入群邀请的日志都会打在控制台「日志」里（`已自动通过好友申请：xxx（附言：yyy）`）。

## 文件

QQ 里直接发文件（私聊/群都行）会被当成一条消息处理：

| 格式 | 能力 |
| --- | --- |
| `.docx` | 段落 + 表格文字 |
| `.pptx` | 每页文字 |
| `.xlsx` / `.xlsm` | 每个工作表的单元格 |
| `.pdf` | 逐页文字（扫描件没 OCR，读不出） |
| `.txt` / `.md` / `.csv` / `.json` / 代码文件 | 直读，自动试 utf-8 / gbk |

- 一条消息最多处理 2 个文件，单文件上限 20MB，抽出来的文字截前 6000 字进上下文
- **`.doc` / `.xls` / `.ppt` 老格式不支持**，会让对方另存为 docx/xlsx/pptx——不是装死，是会明确回一句
- 依赖本机 Python（和语音共用），库是 AstrBot 那个环境里的 python-docx / python-pptx / openpyxl / pypdf
- 抽取脚本：`scripts/extract_text.py`，下载的文件落在 `data/files/`

## 翻唱 / 变声（Replicate RVC）

把一段人声（或整首歌）换成目标声线，内部做人声分离再变声。

- 用法：发一段语音或 mp3 给机器人，然后说「**翻唱一下**」「变个声」；也可以发 `/cover`
- 模型：`zsxkib/realistic-voice-cloning`，内置声线：`Squidward / MrKrabs / Plankton / Drake / Vader / Trump / Biden / Obama / Guitar / Violin / CUSTOM`
- 想用自己的音色：把训练好的 `.pth` 打包成可下载直链，填 `voice.customModelUrl`，`rvcModel` 会自动用 CUSTOM
- 参数：`voice.rvcModel`、`voice.pitchChange`（`no-change` / `male-to-female` / `female-to-male`）
- 限制：`voice.dailyLimit`（默认每会话每天 10 次）；QQ 语音条是 SILK，可能转不了，**建议发 mp3 文件**
- 发送方式：`voice.sendAsVoice`（默认 `true`，≤55 秒直接发语音条；`false` 发文件）、`song.sendAsVoice`（默认 `auto`）
- 版权：翻唱现成歌曲涉及词曲/录音版权，商用场景不要开放给客户

## 识图

汽修配件由 Flash 结合知识库识别。遇到判断冲突或证据不足，直接向用户询问安装位置、连接对象或用途，也可以接收补图。最多追问两轮，仍无法确定时会明确说明。

对方发图（或引用一张图）时，会先用 `llm.visionModel`（默认 deepseek-flash）把图描述成中文，拼进上下文，主模型再自然地聊内容。

- 支持来源：`http(s)` 链接、`base64://`、`file://`、本地路径、`data:` URL
- QQ 和企业微信按会话和发图人临时保留最近 **10 张原图**，可一次上传，也可分次发送。从最后一次收图起约 30 分钟有效，服务重启后清空。收到第 11 张会淘汰最早的一张，序号按剩余图片的发送顺序计算。
- 可以直接问“第十张图上写了什么”，也可以发一道截图题，再用文字追问“那第二题呢”。普通多图描述每次最多逐张描述 3 张。
- 图里的文字会让它读出来（水印、截图、聊天记录都行）
- 识别失败会直说“没看清”，不会瞎编（人格里写死了）
- 引用图片的用法：回复那张图并说「看看这个」「这是啥」，`get_msg` 会把图取出来一起识别

> 一次识别大约多花 3~5 秒、几百 token；图片太大（>8MB）会跳过。

## 哼唱（唱歌）

不依赖任何模型/API，纯代码合成：五声音阶旋律 + 四和弦铺底 + 颤音，**每次旋律都不一样**。

- 触发：QQ 里说「唱首歌 / 哼一段 / 来一句」，或 `/sing`
- 时长：`music.minSeconds` ~ `music.maxSeconds`（默认 18~30 秒随机）
- 纯哼唱，**默认不加任何环境音**；客服场景想要海浪底噪，把 `music.noise` 调到 `0.02~0.04`
- 其他参数：`music.tempo`（默认 84，越小越慵懒）
- 输出 16kHz 单声道 WAV（24 秒约 0.7MB），SnowLuma 会自动转成 QQ 语音条；超过 60 秒建议改发文件

## 语音（Edge TTS）

用的是本机 Python 里的 `edge-tts` 包（免费、不用 key），默认音色 **晓伊**（`zh-CN-XiaoyiNeural`）。

- 依赖：任意装了 `edge-tts` 的 Python。默认会自动找 AstrBot 自带的那个（`%LOCALAPPDATA%\AstrBot\backend\python\python.exe`），找不到就用 PATH 里的 `python`。装包：`python -m pip install edge-tts`
- 触发：QQ 里说「说句话 / 发语音 / 念一下」，模型会调 `send_voice`；也可以直接发指令 `/say 你好呀`
- 换音色：控制台「配置 → 语音」里改，或改 `config.json → tts.voice`。可以写完整名，也可以写别名：`晓伊 / 晓晓 / 云希 / 云健 / 晓梦`
- 语速和音调支持 `+10%`、`-5Hz` 这种格式
- 发出去的是 QQ 语音条：SnowLuma 会把 mp3 自动转成 SILK。一条控制在 60 字以内，太长了像念课文

想让它发表情包：素材放在 `data/stickers/<分类>/` 里（jpg/png/gif 都行），重启后分类会自动出现在工具描述里，模型按情绪挑。可以按语义建分类，例如 happy / approval / angry / sad / confused / surprised / shy / tired / eating / affection / greeting / refusal / teasing / action / reply：

也可以手动发：`/sticker happy`、`/sticker 生气`（支持中文别名）。挑图时会避开这个会话最近发过的 8 张，不会连着甩同一张。

> 表情包素材请使用你有权使用的图片，版权归原作者。

## 密钥放在 `.env`（推荐）

项目启动时会读根目录的 `.env`，用环境变量覆盖 `config.json` 里的密钥字段，所以配置文件可以安全地发给别人。

```
DEEPSEEK_API_KEY=sk-...
REPLICATE_API_TOKEN=r8_...
ONEBOT_ACCESS_TOKEN=...
CONSOLE_TOKEN=...
```

- `.env` 已在 `.gitignore` 里，不会进仓库
- 控制台「配置」页显示的密钥是掩码；改密钥请改 `.env` 后重启
- 不建 `.env` 时，仍然可以直接把 key 写进 `config.json`

## 记忆与检索

| 层 | 存在哪 | 怎么用 |
| --- | --- | --- |
| 会话 | `data/sessions/*.json` | 全量保存；每轮带最近 60 条 |
| 召回 | 同上 | 关键词 + 字级 2/3-gram 向量，取前 10 条 |
| 笔记 | 同上 `notes` | 行程/考试/承诺/偏好会自动记，最多 40 条 |
| 文件 | `data/media-log.json` | 最近 10 条 + `find_media` 检索 |
| 行动 | `data/actions.json` | 空间动态 |
| 公开 | `data/memory-global.json` | 主人身份、喜好，所有会话可见 |

想让某件事被长期记住，直接说「记住，……」；她会调用 `remember` 写进笔记。

## 文件转发与汇总

白名单好友私聊发来的 Word / PPT / Excel / PDF，可以原样转发给其他人，也可以攒起来让老板一键汇总。

**转发（按指令）**

```
（发一份 25MB 的 PPT）
你：传给 小明
她：已把《xxx.pptx》转给 小明（123456789）。
```

- 支持 100MB 以内的文件
- 文件先下载到 `data/files`，再用 `upload_private_file` 原样发出
- 只有 `ownerQQ` 能下转发指令
- 自动广播默认关闭；`access.forwardFiles: true` 才会收到就转发

**汇总（老板）**

```
你：把大家发的文档汇总一下
她：汇总好了，发你了。（附一份 Word）
```

- 收件箱：`data/doc-inbox.json`
- 每份文档压成 3~5 条要点，再写一段总体概览
- 生成 Word 发回，已汇总的不会重复

```json
"access": {
  "privateAllow": ["123456789", "987654321"],
  "forwardFiles": false
}
```

## 常见问题

**控制台显示「未连接」**
NapCat/SnowLuma 没启动、WebSocket 服务器没开、端口不对、或者 token 不一致。先确认 `ws://127.0.0.1:3001` 能连上（NapCat 的 WebUI 里能看到连接状态）。

**连上了但发消息没反应**
九成是白名单：把发消息的 QQ 填进「允许私聊的 QQ」，群聊要把群号填进「允许的群号」。群聊里还要 @ 它或说唤醒词。

**画图失败**
`pollinations` 免费额度是 1 张 / 45 秒，还会偶尔 503。想稳定就换 `siliconflow` 填个 key。失败时机器人会自己说“等会儿再画”，不会装死。

**回复太慢**
主模型 `deepseek-v4-pro` 本身偏慢；想快就把 `llm.model` 改成 `deepseek-flash`，或者在控制台把 `firstDelayMs` 调小。

**人格没变化**
人格文件在 `data/persona.md`；控制台保存会立即重新读，直接改文件也行（下次回复生效）。

**会不会封号**
用小号、别群发、别刷屏。第三方协议端（NapCat/SnowLuma）本身就违反 QQ 用户协议，风险自担；出图/聊天频率也别太夸张。这个项目是自用工具，不是给你拿去运营机器人号的。

## 合规提醒

NapCat、SnowLuma 都是第三方项目，与腾讯无关；使用前请阅读它们的许可和 QQ 用户协议。把个人 QQ 号交给协议端登录存在被风控/封号的现实风险，请只用小号，并自行评估。
