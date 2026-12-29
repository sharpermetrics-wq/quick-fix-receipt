// Drives headless Chrome over CDP: mobile viewport, edits fields, downloads the PNG. Run: node test.mjs
import {spawn} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import assert from 'node:assert';

const dir = new URL('.', import.meta.url).pathname;
const out = dir + 'test-output';
rmSync(out, {recursive: true, force: true}); mkdirSync(out);
const profile = mkdtempSync('/tmp/qfr-');
const chrome = spawn('google-chrome', ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', 'about:blank'], {stdio: 'ignore', env: {...process.env, TMPDIR: '/tmp'}});
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  for (let i = 0; i < 300 && !existsSync(profile + '/DevToolsActivePort'); i++) await sleep(100);
  await sleep(300);
  const port = readFileSync(profile + '/DevToolsActivePort', 'utf8').split('\n')[0];
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(), errors = [], requests = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) pending.get(m.id)(m);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    pending.set(++id, m => m.error ? rej(new Error(m.error.message)) : res(m.result));
    ws.send(JSON.stringify({id, method, params}));
  });
  const js = async expression => (await send('Runtime.evaluate', {expression, returnByValue: true})).result.value;
  const shot = async name => writeFileSync(`${out}/${name}.png`, Buffer.from((await send('Page.captureScreenshot', {captureBeyondViewport: true})).data, 'base64'));

  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
  await send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: out});
  await send('Page.navigate', {url: 'file://' + dir + 'index.html'});
  await sleep(800);
  assert(await js('document.documentElement.scrollWidth <= 390'), 'no horizontal scroll at 390px');
  await shot('mobile-default');

  const set = values => js(`for (const [k,v] of Object.entries(${JSON.stringify(values)})) { const e=document.getElementById(k); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); }`);
  const canvas = () => js(`document.getElementById('c').toDataURL()`);
  let before = await canvas();
  for (const [k, v] of Object.entries({name: 'x', eh: 2, em: 5, ah: 9, am: 1, files: 77, deps: 12, quests: 'new quest'})) {
    await set({[k]: v});
    const after = await canvas();
    assert.notStrictEqual(after, before, k + ' edit updates receipt');
    before = after;
  }
  // Stress: long unbroken text, 25 quests, zero estimate, garbage numbers.
  await set({name: 'A'.repeat(80), eh: 0, em: 0, ah: 9999, am: 59, files: -5, deps: '', quests: Array(25).fill('W'.repeat(100)).join('\n')});
  assert((await js(`document.getElementById('c').height`)) > 1500, 'tall receipt grows');
  writeFileSync(`${out}/stress.png`, Buffer.from((await canvas()).split(',')[1], 'base64'));

  await set({name: 'Just one tiny button', eh: 0, em: 10, ah: 3, am: 47, files: 14, deps: 3, quests: 'Renamed everything\nUpdated Node "while I\'m here"\nFought a CSS div\nRead a 2014 forum thread'});
  await js(`document.getElementById('dl').click()`);
  const file = out + '/quick-fix-receipt.png';
  for (let i = 0; i < 50 && !existsSync(file); i++) await sleep(100);
  const png = readFileSync(file);
  assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');
  assert.strictEqual(png.readUInt32BE(16), 800);
  assert.strictEqual(png.readUInt32BE(20), await js(`document.getElementById('c').height`));
  assert(png.equals(Buffer.from((await canvas()).split(',')[1], 'base64')), 'download matches preview');
  assert.deepStrictEqual(errors, []);
  assert(requests.every(u => /^(file|data|blob):/.test(u)), 'no network requests');
  console.log(`PASS  PNG ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${png.length} bytes -> ${file}`);
  ws.close();
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(profile, {recursive: true, force: true});
}
