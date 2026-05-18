/**
 * browser-debug.cjs — 浏览器自动化调试工具
 * 
 * 当网页操作遇到意外页面时，截屏 + ChatGPT 分析问题
 * 
 * 用法：
 *   node browser-debug.cjs                    # 截屏当前标签页并分析
 *   node browser-debug.cjs <tabId>            # 截屏指定标签页
 *   node browser-debug.cjs --list             # 列出所有标签页
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CDP_HOST = 'localhost';
const CDP_PORT = 9222;

// ---------------------------------------------------------------------------
// HTTP / CDP helpers
// ---------------------------------------------------------------------------

function httpGet(urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: CDP_HOST, port: CDP_PORT, path: urlPath }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(body); } });
    }).on('error', reject);
  });
}

async function listTabs() {
  return httpGet('/json');
}

function cdpSendRaw(wsUrl, method, params) {
  return new Promise((resolve, reject) => {
    const WebSocket = require('ws');
    const ws = new WebSocket(wsUrl);
    const p = new Map(); let id = 0;
    ws.on('message', d => {
      let m; try { m = JSON.parse(d.toString()); } catch { return; }
      if (m.id !== undefined && p.has(m.id)) {
        const [res, rej] = p.get(m.id); p.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m);
        ws.close();
      }
    });
    ws.on('open', () => {
      const nid = id++;
      p.set(nid, [resolve, reject]);
      ws.send(JSON.stringify({ id: nid, method, params }));
      setTimeout(() => { if (p.has(nid)) { p.delete(nid); reject(new Error('timeout')); ws.close(); } }, 15000);
    });
    ws.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === '--list') {
    const tabs = await listTabs();
    console.log('\n可用的标签页:');
    tabs.forEach(t => {
      const url = (t.url || '').substring(0, 70);
      const title = (t.title || '').substring(0, 40);
      if (url && url !== 'about:blank' && !url.includes('chrome://')) {
        console.log(`  ${t.id}  ${title.padEnd(30)} ${url}`);
      }
    });
    process.exit(0);
  }

  const tabs = await listTabs();

  // 找目标标签页
  let targetTab;
  if (args[0] && args[0] !== '--list') {
    targetTab = tabs.find(t => t.id === args[0]);
  } else {
    // 默认选第一个非系统的标签页
    targetTab = tabs.find(t => t.url && t.url !== 'about:blank' && !t.url.includes('chrome://') && !t.url.includes('ogs.google.com'));
  }

  if (!targetTab) {
    console.error('没有找到可用的标签页。运行 node browser-debug.cjs --list 查看');
    process.exit(1);
  }

  console.log(`目标标签页: ${targetTab.title || ''} — ${(targetTab.url || '').substring(0, 60)}`);

  // 截屏
  console.log('截屏中...');
  const result = await cdpSendRaw(targetTab.webSocketDebuggerUrl, 'Page.captureScreenshot', {
    format: 'jpeg',
    quality: 80,
  });

  const base64Data = result.result?.data;
  if (!base64Data) {
    console.error('截屏失败');
    process.exit(1);
  }

  const screenshotPath = '/tmp/browser_debug_screenshot.jpg';
  fs.writeFileSync(screenshotPath, Buffer.from(base64Data, 'base64'));
  console.log(`截屏已保存: ${screenshotPath}`);

  // 通过 ChatGPT 分析
  console.log('正在分析页面内容...');
  const bridgePath = path.resolve(__dirname, 'vision-proxy-bridge.cjs');
  const analysis = execSync(`node "${bridgePath}" "${screenshotPath}"`, {
    encoding: 'utf-8',
    timeout: 60000,
  });

  // 提取 RESULT: 后的 JSON
  const resultJson = JSON.parse(analysis.split('\nRESULT:\n')[1] || analysis);
  console.log('\n=== ChatGPT 分析结果 ===');
  console.log(resultJson.text || '(无文字内容)');
  console.log(`\n耗时: ${(resultJson.timing?.total / 1000).toFixed(1)}s`);

  // 清理
  fs.unlinkSync(screenshotPath);
}

main().catch(e => {
  console.error('错误:', e.message);
  process.exit(1);
});
