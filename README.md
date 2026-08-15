# dsh-wechat-maid · DSH 桌宠与主动功能插件合集

> **关于仓库名**：`maid` 来自其中桌宠插件（deepseek 娘桌宠，pet-maid）的历史命名。
> 本仓库是一个 monorepo，包含**两个相互独立**的插件，可按需单独安装使用：
>
> | 包 | 功能 | 独立可用 |
> | --- | --- | --- |
> | `packages/dsh-weixin` | 个人微信接入 + 主动消息 / 定时任务 / 会话 1:1 同步 | ✅ 是（多数用户只用这个） |
> | `packages/dsh-pet-maid` | deepseek 娘桌宠（可选，娱乐向） | ✅ 是 |

---

## 功能插件

### 微信机器人（`dsh-weixin`）—— 主力插件

个人微信通过官方 ClawBot 接口接入。在微信里给机器人发消息即可与 DSH 智能体对话；微信与 Web 共享同一个 agent 会话与记忆（默认会话 id 为 `dsh-weixin`，也会出现在 Web 会话列表里）。侧边栏「微信」面板可查看状态、扫码登录、断开。

支持**会话 1:1 同步**：

- 面板「绑定会话」下拉框可把微信绑定到任意 Web 会话（持久化于 `~/.dsh/dsh-weixin-binding.json`）；
- 客户端**自动跟随** Web 当前打开的会话，绑定后微信消息路由进该会话（若会话正被 Web 打开则直接复用同一 agent）；
- 该会话的对话双向镜像到微信：你在电脑端发的消息会推送到微信（前缀 `📤 你（电脑端）：`），agent 每轮完成的最终回复自动推送（前缀 `🤖 Agent：`）；微信发起的对话不重复回推你的消息，但回复也会镜像；
- 微信消息以**插话（steer）**方式进入 agent，agent 忙碌时也能在下一步边界即时处理，无需等整轮结束。

> **系统注入内容不会被镜像**：AGENTS.md 指令、system-prompt 快照、技能目录、上下文压缩（compaction）摘要等都不会当作你的消息推送到微信。

### 主动消息与定时任务

- agent 工具 `weixin_send` 让智能体随时把消息推到你的微信；
- 内置 cron 定时任务（存于 `~/.dsh/dsh-weixin-tasks.json`），到点自动唤醒智能体干活，完成后把结果推到微信——DSH 由此获得主动能力。

> **注意**：主动推送需最近约 24 小时内收到过至少一条微信消息（微信平台 context_token 限制）；长时间静默后，先在微信里给机器人发条消息即可恢复推送。

### 微信审批（`dsh-approval-wechat`，独立仓库）

配套的审批通道插件（见 [dsh-approval-wechat](https://github.com/Bonny0430/dsh-approval-wechat)）：agent 请求危险操作审批时，把「🔐 DSH 需要你的批准」推送到微信，你在微信回复「允许 / 拒绝」即可——**agent 忙碌时也能即时生效，无需点暂停**。

### 桌宠（deepseek 娘）—— 可选插件

一只常驻界面的 deepseek 娘桌宠，默认名「牢梁」（可在面板里改名）。它会跟随智能体的状态切换动画，点击可摸头互动、投喂糖果可提升亲密度，陪伴度从「初见」一路成长至「心灵之约」。

- **状态动画**：模型状态 → 桌宠动画——`thinking/tool` 时工作、`waiting` 时等待、`done` 时跳跃庆祝、空闲 `idle` 时呼吸待机；
- **摸头互动**：点击 → 气泡反馈 + 亲密度 +1（10s 冷却）；
- **点击变体**：单击=被摸、双击=戳（惊讶）、三下=生气、四下以上=慌张，各有独立逐帧反应动画与气泡；
- **睡眠 / 惊醒**：空闲 60 秒打盹，鼠标或键盘一动即惊醒；
- **喂糖**：悬浮面板「喂糖」→ 消耗 1 颗糖果 + 亲密度 +5（30s 冷却）；
- **糖果经济**：糖果库存上限 20，工作每 3 回合 +1 颗、每 30 分钟 +1 颗；
- **亲密度**：每完成一个回合 +1，四级：初见 → 熟识 → 亲密 → 心灵之约（100 点封顶）；
- **自定义命名 / 拖动 / 隐藏召唤**：改名、拖到任意位置、隐藏后输入框出现「召唤{名字}」按钮，全部持久化；
- **状态气泡 / 主动搭话**：工作时显示当前状态短语，空闲时随机冒一句关怀（约 1.5–4 分钟一次）；
- **工作面板**：今日 / 累计任务、模型、tokens、缓存命中率、今日总结（直接读取微信插件的定时任务文件，展示「即将执行 / 今日已执行」）。

---

## 安装

DSH 插件通过 `dsh plugin` 命令安装进 **profile**（`dsh web` 对应 `web` profile）。

```sh
# 1. 克隆仓库
git clone https://github.com/Bonny0430/dsh-wechat-maid.git
cd dsh-wechat-maid

# 2. 安装依赖并构建
pnpm install
pnpm -r build

# 3a. 只装微信插件（大多数用户只需要这个）
dsh plugin --profile web add link:$(pwd)/packages/dsh-weixin

# 3b. 可选：装桌宠插件
dsh plugin --profile web add link:$(pwd)/packages/dsh-pet-maid

# 3c. 可选：装微信审批插件（独立仓库）
git clone https://github.com/Bonny0430/dsh-approval-wechat.git
dsh plugin --profile web add link:$(pwd)/dsh-approval-wechat

# 4. 重启 dsh web
dsh web
```

### 验证与卸载

安装成功后重启 `dsh web`：侧边栏出现「微信」入口（微信插件）、界面右下角出现桌宠（桌宠插件）即生效。卸载用 `dsh plugin --profile web remove ...` 后重启即可。

装好后，插件的配置项统一收在「设置 → 插件配置」里。

---

## License

[BSD-3-Clause](LICENSE)
