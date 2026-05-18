# Vision Proxy Tools 🦞

通过浏览器桥接让 AI Agent 使用 ChatGPT Plus / Web 能力的工具集。

## 为什么需要这个？

很多 AI Agent（如 DeepSeek）**不支持多模态**（看图、识图）。  
直接调 API 需要额外付费，而且免费 API 限流严重。

**Vision Proxy 方案**：  
通过 Chrome CDP 控制已经登录 **ChatGPT Plus** 的浏览器，把图片上传到 ChatGPT Web，获取分析结果后喂给主模型做推理决策。

```
用户发图 → CDP 桥接 → ChatGPT Web(Plus) → 文字描述 → DeepSeek(推理)
               只需 Plus 订阅费，无需额外 API 费用
```

## 工具列表

### 1. `vision-proxy-bridge.cjs` — ChatGPT 图片分析

将图片上传到 ChatGPT Web 进行分析并返回文字描述。

```bash
node vision-proxy-bridge.cjs /path/to/image.jpg
```

**返回：**
```json
{
  "success": true,
  "text": "ChatGPT 的分析结果...",
  "timing": { "total": 24000, "upload": 2000, "analysis": 20000 }
}
```

**实测性能：**
- 首次加载：~25s（含 ChatGPT 页面首次加载）
- 复用热启动：~10s
- 图片大小：自动压缩到 <100KB

### 2. `chatgpt-text.cjs` — ChatGPT 文字问答

向 ChatGPT Web 发送文字 prompt 并获取回复。

```bash
node chatgpt-text.cjs "你的问题"
```

### 3. `browser-debug.cjs` — 浏览器问题自诊断

当浏览器自动化遇到意外页面时，自动截屏 + ChatGPT 分析问题。

```bash
node browser-debug.cjs              # 自动诊断当前页面
node browser-debug.cjs --list       # 列出所有标签页
node browser-debug.cjs <tabId>      # 诊断指定标签页
```

**工作原理：**
1. CDP 截屏 → 2. ChatGPT 分析图片 → 3. 输出问题诊断和修复建议

---

## 前置条件

### 1. Chrome 远程调试模式

```bash
# 启动带 debug 端口的 Chrome
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.openclaw/chrome-debug-profile"
```

### 2. ChatGPT Plus 登录

确保 Chrome 已登录 [chatgpt.com](https://chatgpt.com) Plus 账号。

### 3. 验证连接

```bash
curl http://localhost:9222/json/version
# 返回 Chrome 版本信息即表示连接成功
```

---

## 使用场景

### 🤖 AI Agent 视觉增强
- AI Agent 可以通过此工具获取图片分析能力
- 主模型（如 DeepSeek）专注推理决策
- ChatGPT 专注多模态分析

### 🔧 浏览器自动化调试
- 自动化脚本遇到意外页面时自动诊断
- 无需人工干预即可识别并修复问题

### 💰 节省 API 费用
- 使用 ChatGPT Plus 订阅（$20/月）代替 API 按量付费
- 适合大量图片分析场景

---

## 技术原理

```
┌─────────────┐     CDP      ┌──────────────┐     HTTPS     ┌──────────┐
│  AI Agent    │ ──────────→  │  Chrome CDP   │ ──────────→  │ChatGPT   │
│  (DeepSeek)  │              │  localhost:   │              │ Web      │
│              │ ←──────────  │   9222       │ ←──────────  │ (Plus)   │
└─────────────┘    结果      └──────────────┘   回复       └──────────┘
                                  │
                            Page.captureScreenshot
                            DOM.setFileInputFiles
                            execCommand("insertText")
                            click send-button
                                  │
                            ┌─────┴─────┐
                            │ 标签页管理  │
                            │ 用后关闭   │
                            └───────────┘
```

### 关键技术点
- **CDP 连接**: Chrome DevTools Protocol WebSocket
- **图片上传**: `DOM.setFileInputFiles` 设置 `<input type=file>`
- **文本输入**: `execCommand("insertText")` — React 兼容
- **发送**: 点击 `button[data-testid="send-button"]`
- **回复读取**: 轮询 `[data-message-author-role=assistant]`

---

## 注意事项

- Chrome 148+ 需要用自定义 `--user-data-dir`
- 首次启动需要加载 ChatGPT 页面（~15s）
- 每完成一次分析自动关闭标签页，防止堆积
- 所有脚本会自动关闭浏览器：`pkill -x "Google Chrome"`

## License

MIT
