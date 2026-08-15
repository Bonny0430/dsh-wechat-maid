# dsh-weixin

微信个人号接入 DSH Web GUI 的插件：通过微信官方 ClawBot 接口，实现 (1) 微信端单聊双向对话（与 Web 共享同一 agent 会话与记忆）、(2) 主动定时消息（到点唤醒 agent 干活后把结果推到微信）、(3) 会话 1:1 同步（把微信绑定到任意 Web 会话，双向互通）、(4) 微信审批通道（配合 dsh-approval-wechat，agent 忙碌时也能在微信直接批准）。

## 能力

- **单聊双向对话**：在微信发消息 -> agent 处理 -> 回复到微信；微信与 Web 共享同一个 agent 会话（默认 session id 为 dsh-weixin，也出现在 Web 会话列表里）。微信消息以**插话（steer）**进入 agent，agent 忙碌时在下一步边界即时处理，无需等整轮结束。
- **会话绑定（1:1 同步）**：侧边栏「微信」面板的「绑定会话」下拉框，可把微信绑定到任意 Web 会话（持久化于 `~/.dsh/dsh-weixin-binding.json`）。客户端**自动跟随** Web 当前打开的会话。绑定后：
  - 微信消息路由进该会话——若该会话正被 Web 打开（agent 已 live），直接复用同一 agent，两边真正同一会话；
  - 该会话的对话**双向镜像**到微信：电脑端发的消息即时推送（前缀 `📤 你（电脑端）：`），agent 每轮完成的**最终回复**自动推送（前缀 `🤖 Agent：`，只推最终回复不推中间过程）；
  - 微信自己发的消息不重复回推（避免回声），但其回复同样镜像。
- **镜像过滤**：系统注入内容（AGENTS.md、system-prompt 快照、技能目录、上下文压缩摘要等）不会被当作你的消息推送——只有真实用户输入（source.kind === 'user'）才会镜像。
- **主动消息**：agent 工具 `weixin_send` 随时把消息推到用户微信。
- **定时消息**：内置 cron 定时任务（存于 `~/.dsh/dsh-weixin-tasks.json`），到点 agent 醒来执行任务后调用 weixin_send 汇报。
- **连接管理**：侧边栏「微信」面板查看状态、扫码登录、断开。

## 底层

- 微信接入走官方 ClawBot 接口，依赖 npm 包 weixin-agent-sdk（login 扫码 + start 长轮询 + sendMessage 主动发送）。
- DSH 侧只依赖官方 @deepseek-ai/* SDK（cordis / dsh-tools / dsh-session / dsh-llm / dsh-agent / dsh-settings / dsh-system-prompt / dsh-host-webserver），不改 DSH 源码。

## 安装

与其他 dsh 插件一致，通过 link: 安装后重启 dsh web：

```sh
git clone https://github.com/Bonny0430/dsh-wechat-maid.git
cd dsh-wechat-maid
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-weixin
dsh web
```

配套审批插件（可选，独立仓库）：

```sh
git clone https://github.com/Bonny0430/dsh-approval-wechat.git
dsh plugin --profile web add link:$(pwd)/dsh-approval-wechat
```

## 使用

1. 侧边栏点「微信」，点「连接」。
2. 二维码打印在运行 dsh web 的终端，用微信扫码完成登录。
3. 在微信里给机器人发消息即可对话；agent 可在任意时刻用 weixin_send 主动推送。
4. （可选）在面板「绑定会话」下拉框选择要 1:1 同步的会话——微信消息进入该会话，该会话的消息与回复自动镜像到微信。
5. （可选）配合 dsh-approval-wechat：agent 请求审批时微信收到「🔐 DSH 需要你的批准」，回复「允许 / 拒绝」即可，agent 忙碌时也即时生效，无需点暂停。

## 限制

- 主动推送需最近约 24 小时内收到过至少一条微信消息（微信平台 context_token 限制）。
- 首次连接需在运行 dsh web 的终端扫码（二维码不在网页内渲染）。
- 定时主动消息依赖 DSH 进程常驻（dsh web 在跑）。
- 镜像推送同样受 context_token 限制：长时间静默后需先在微信发一条消息恢复。
