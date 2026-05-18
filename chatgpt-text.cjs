/**
 * Send a text prompt to ChatGPT Web via CDP and get the response.
 * Lightweight version of vision-proxy-bridge, no image upload.
 */
const http = require('http');
const WebSocket = require('ws');
const CDP_HOST = 'localhost';
const CDP_PORT = 9222;
const CHATGPT_URL = 'https://chatgpt.com';

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.p = new Map(); this._id = 1;
    this.ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== undefined && this.p.has(m.id)) {
        const {res,rej} = this.p.get(m.id); this.p.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m);
      }
    });
  }
  connect(t=10000) { return new Promise((res,rej)=>{this.ws.addEventListener('open',()=>res(),{once:true});this.ws.addEventListener('error',()=>rej(new Error('WS error')),{once:true});setTimeout(()=>rej(new Error('Connect timeout')),t);}); }
  send(m,p={}) { const id=this._id++;return new Promise((res,rej)=>{this.p.set(id,{res,rej});this.ws.send(JSON.stringify({id,method:m,params:p}));setTimeout(()=>{if(this.p.has(id)){this.p.delete(id);rej(new Error(m+' timeout'));}},30000);}); }
  async eval(expr,retry=2){for(let i=0;i<=retry;i++){try{const r=await this.send('Runtime.evaluate',{expression:expr,returnByValue:true});if(r.result?.exceptionDetails)return null;return r.result?.result?.value;}catch(e){if(i===retry)throw e;await new Promise(r=>setTimeout(r,1000));}}}
  close(){try{this.ws.close();}catch{}}
}

const waitMs = ms => new Promise(r => setTimeout(r, ms));

async function askChatGPT(prompt, timeoutMs = 120000) {
  const tab = await new Promise((res) => {
    const req = http.request({method:'PUT',hostname:CDP_HOST,port:CDP_PORT,path:'/json/new'}, (r) => {
      let b=''; r.on('data',c=>b+=c); r.on('end',()=>res(JSON.parse(b)));
    }); req.end();
  });
  const tabId = tab.id;
  const cdp = new CDP(tab.webSocketDebuggerUrl);
  await cdp.connect();

  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', {url: CHATGPT_URL});
  
  // Wait for page load
  const loadStart = Date.now();
  let loaded = false;
  while (Date.now()-loadStart < 25000) {
    try {
      const t = await cdp.eval('document.title');
      if (t && t.includes('ChatGPT')) { loaded = true; break; }
      const u = await cdp.eval('location.href');
      if (u && u.startsWith(CHATGPT_URL)) { loaded = true; break; }
    } catch {}
    await waitMs(2000);
  }
  if (!loaded) throw new Error('Page did not load');

  // Focus and type prompt using execCommand (React compatible)
  await waitMs(1000);
  await cdp.eval('document.querySelector("textarea")?.focus()');
  await waitMs(300);
  await cdp.eval('document.execCommand("insertText",false,'+JSON.stringify(prompt)+')');
  await waitMs(1000);

  // Click send button
  await cdp.eval('document.querySelector("button[data-testid=send-button]")?.click()');
  console.error('[debug] Sent prompt, waiting for response...');
  
  // Poll response  // Poll response
  const start = Date.now();
  let lastText = '';
  let stable = 0;
  while (Date.now()-start < timeoutMs) {
    await waitMs(2000);
    const raw = await cdp.eval('JSON.stringify({texts:Array.from(document.querySelectorAll("[data-message-author-role=assistant]")).map(el=>(el.innerText||"").substring(0,20000)),streaming:!!document.querySelector("[data-testid=stop-button]")})');
    if (!raw) continue;
    const state = JSON.parse(raw);
    if (!state.texts||!state.texts.length) continue;
    const combined = state.texts.filter(Boolean).join('\n---\n');
    if (combined && combined !== lastText) { lastText=combined; stable=0; }
    else if (combined && !state.streaming) { stable++; if (stable>=3) break; }
  }

  // Close tab
  cdp.close();
  await new Promise((res) => {
    const req = http.request({method:'PUT',hostname:CDP_HOST,port:CDP_PORT,path:'/json/close/'+tabId}, (r) => { let b=''; r.on('data',c=>b+=c); r.on('end',res); });
    req.on('error',res); req.end();
  });

  return lastText;
}

module.exports = { askChatGPT };

if (require.main === module) {
  const p = process.argv[2];
  if (!p) { console.error('Usage: node chatgpt-text.cjs <prompt>'); process.exit(1); }
  askChatGPT(p).then(r => { console.log(r); process.exit(0); }).catch(e => { console.error(e); process.exit(1); });
}
