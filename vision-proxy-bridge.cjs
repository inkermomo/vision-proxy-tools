/**
 * vision-proxy-bridge.cjs — ChatGPT Web Vision Proxy
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const CDP_HOST = 'localhost';
const CDP_PORT = 9222;
const CHATGPT_URL = 'https://chatgpt.com';

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this._pending = new Map();
    this._msgId = 1;
    this.ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== undefined && this._pending.has(m.id)) {
        const {res,rej} = this._pending.get(m.id);
        this._pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message));
        else res(m);
      }
    });
    this.ws.addEventListener('error', () => {});
  }
  connect(t=10000) {
    return new Promise((res,rej) => {
      this.ws.addEventListener('open', ()=>res(), {once:true});
      this.ws.addEventListener('error', ()=>rej(new Error('WS error')), {once:true});
      setTimeout(()=>rej(new Error('Connect timeout')), t);
    });
  }
  send(m,p={}) {
    const id = this._msgId++;
    return new Promise((res,rej) => {
      this._pending.set(id,{res,rej});
      this.ws.send(JSON.stringify({id,method:m,params:p}));
      setTimeout(()=>{if(this._pending.has(id)){this._pending.delete(id);rej(new Error(m+' timeout'));}},30000);
    });
  }
  async evaluate(expr, retries=2) {
    for (let i=0; i<=retries; i++) {
      try {
        const r = await this.send('Runtime.evaluate',{expression:expr,returnByValue:true});
        if (r.result?.exceptionDetails) return null;
        return r.result?.result?.value;
      } catch (e) {
        if (i===retries) throw e;
        await new Promise(r=>setTimeout(r,1000));
      }
    }
  }
  close() { try { this.ws.close(); } catch {} }
}

function httpPut(p) {
  return new Promise((res,rej) => {
    const req = http.request({method:'PUT',hostname:CDP_HOST,port:CDP_PORT,path:p}, (r) => {
      let b=''; r.on('data',c=>b+=c); r.on('end',()=>{try{res(JSON.parse(b));}catch{res(b);}});
    });
    req.on('error',rej); req.end();
  });
}

async function setFileInput(cdp,selector,filePath) {
  const doc = await cdp.send('DOM.getDocument');
  const root = doc.result.root.nodeId;
  const qr = await cdp.send('DOM.querySelector',{nodeId:root,selector});
  if (!qr.result?.nodeId) throw new Error('Not found: '+selector);
  await cdp.send('DOM.setFileInputFiles',{files:[path.resolve(filePath)],nodeId:qr.result.nodeId});
}

const waitMs = ms => new Promise(r => setTimeout(r, ms));

async function pollResponse(cdp,timeoutMs=120000) {
  const start = Date.now();
  let lastText = '';
  let stable = 0;
  while (Date.now()-start < timeoutMs) {
    await waitMs(2000);
    const raw = await cdp.evaluate('JSON.stringify({texts:Array.from(document.querySelectorAll(\"[data-message-author-role=assistant]\")).map(el=>(el.innerText||\"\").substring(0,10000)),streaming:!!document.querySelector(\"[class*=streaming],[data-testid=stop-button]\")})');
    if (!raw) continue;
    const state = JSON.parse(raw);
    if (!state.texts||!state.texts.length) continue;
    const combined = state.texts.filter(Boolean).join('\n---\n');
    if (combined && combined !== lastText) { lastText=combined; stable=0; }
    else if (combined && !state.streaming) { stable++; if (stable>=3) break; }
  }
  return {text:lastText,elapsedMs:Date.now()-start,timedOut:Date.now()-start>=timeoutMs};
}

async function analyzeImage(imagePath, options={}) {
  const timings = {total:0,upload:0,analysis:0};
  const start = Date.now();
  const prompt = options.prompt || 'Describe this image in detail in Chinese. What is in this image? What are the key visual elements?';
  const timeoutMs = options.timeout || 120000;
  const absPath = path.resolve(imagePath);
  if (!fs.existsSync(absPath)) return {success:false,text:'',timing:timings,error:'File not found'};

  let cdp;
  let tabId;
  try {
    // 1. Create tab
    process.stdout.write('Tab…');
    const tab = await httpPut('/json/new');
    tabId = tab.id;
    cdp = new CdpSession(tab.webSocketDebuggerUrl);
    await cdp.connect();
    process.stdout.write('connected ');

    // 2. Navigate and wait for page to fully load (ChatGPT is a heavy SPA)
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate',{url:CHATGPT_URL});
    process.stdout.write('loading…');
    
    // Poll until document.title becomes 'ChatGPT' or timeout
    const loadStart = Date.now();
    let loaded = false;
    while (Date.now() - loadStart < 25000) {
      try {
        const t = await cdp.evaluate('document.title');
        if (t && t.includes('ChatGPT')) { loaded = true; break; }
        const u = await cdp.evaluate('location.href');
        if (u && u.startsWith(CHATGPT_URL)) { loaded = true; break; }
      } catch {}
      await waitMs(2000);
    }
    if (!loaded) throw new Error('ChatGPT page did not load within 25s');
    process.stdout.write('loaded ');

    // 3. New chat
    await cdp.evaluate('document.querySelector(\'a[href="/"]\')?.click()');
    await waitMs(3000);

    // 4. Upload
    const uploadStart = Date.now();
    await setFileInput(cdp,'#upload-photos',absPath);
    await cdp.evaluate('(()=>{const i=document.getElementById(\"upload-photos\");if(i){i.dispatchEvent(new Event(\"input\",{bubbles:true}));i.dispatchEvent(new Event(\"change\",{bubbles:true}));return\"ok\";}return\"no_input\";})()');
    await waitMs(2000);
    timings.upload = Date.now()-uploadStart;

        // 5. Type prompt into textarea
    const typed = await cdp.evaluate('(()=>{const t=document.querySelector("textarea");if(t){t.focus();t.value=' + JSON.stringify(prompt) + ';t.dispatchEvent(new Event("input",{bubbles:true}));return"typed";}return"no_ta";})()');
    await waitMs(800);

    // 6. Click send button (reliable with React)
    const sent = await cdp.evaluate('document.querySelector("button[data-testid=send-button]")?.click() || "no_send_btn"');

    // 7. Wait for response// 7. Wait for response
    const analysisStart = Date.now();
    const response = await pollResponse(cdp,timeoutMs);
    timings.analysis = Date.now()-analysisStart;
    timings.total = Date.now()-start;

    return {
      success: !!(response.text && response.text.length > 50),
      text: response.text || '',
      timing: timings,
      error: response.timedOut ? 'Timed out' : undefined,
    };
  } catch (err) {
    timings.total = Date.now()-start;
    return {success:false,text:'',timing:timings,error:err.message};
  } finally {
    if (cdp) cdp.close();
    if (tabId) await closeTab(tabId).catch(() => {});
  }
}

async function closeTab(tabId) {
  return new Promise((res) => {
    const req = http.request({ method: 'PUT', hostname: CDP_HOST, port: CDP_PORT, path: '/json/close/' + tabId }, (r) => {
      let b = ''; r.on('data', c => b += c); r.on('end', () => { process.stdout.write('tab_closed:' + tabId.substring(0,8)+' '); res(true); });
    });
    req.on('error', (e) => { process.stdout.write('close_err '); res(false); });
    req.end();
  });
}

module.exports = { analyzeImage };

if (require.main === module) {
  const img = process.argv[2];
  if (!img) { console.error('Usage: node vision-proxy-bridge.cjs <image>'); process.exit(1); }
  analyzeImage(img).then(r => {
    console.log('\nRESULT:');
    console.log(JSON.stringify(r,null,2));
    process.exit(r.success?0:1);
  }).catch(e => { console.error('FATAL:',e); process.exit(1); });
}
