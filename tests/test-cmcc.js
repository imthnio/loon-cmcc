// Offline regression for the Loon port: pure-Node, no dependencies.
// Usage: node tests/test-cmcc.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const scriptPath = path.join(root, 'Scripts', 'cmcc-ad-clean.js');
const pluginPath = path.join(root, 'Plugins', 'CMCC-Ad-Clean.lpx');
const code = fs.readFileSync(scriptPath, 'utf8');

function run(request, response, expose) {
  let doneArgs = null;
  const sandbox = {
    console, Uint8Array, Int32Array, Math, JSON, String, Array, Object, RegExp, parseInt, isNaN,
    $request: request,
    $response: response,
    $done: (o) => { doneArgs = o; }
  };
  vm.createContext(sandbox);
  vm.runInContext(code + (expose ? '\nthis.__x={CM_AES,CM_KEYS,cmHex,cmB64Enc,cmB64Dec,cmUtf8Enc,cmUtf8Dec,cmMd5};' : ''), sandbox, { timeout: 5000 });
  return { done: doneArgs, ctx: sandbox };
}

const { ctx } = run({ url: 'https://x/', headers: {} }, { headers: {}, body: '' }, true);
const { CM_AES, CM_KEYS, cmHex, cmB64Enc, cmB64Dec, cmUtf8Enc, cmUtf8Dec, cmMd5 } = ctx.__x;

function enc(obj, id) {
  const pair = CM_KEYS[String(id)];
  return cmB64Enc(CM_AES.encrypt(cmUtf8Enc(JSON.stringify(obj)), cmHex(pair[0]), cmHex(pair[1])));
}
function dec(body, id) {
  const pair = CM_KEYS[String(id)];
  return JSON.parse(cmUtf8Dec(CM_AES.decrypt(cmB64Dec(body), cmHex(pair[0]), cmHex(pair[1]))));
}
function call(apiPath, obj, id, reqHeaders) {
  const body = enc(obj, id);
  const r = run(
    { url: 'https://client.app.coc.10086.cn/biz-orange/' + apiPath + '?t=1', headers: reqHeaders || { 'x-nonce': 'n-123' } },
    { headers: { 'content-type': 'application/json', 'x-pen': String(id), 'r-token': 'r-token', 'content-length': String(body.length) }, body }
  );
  return r.done;
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

// 1. Homepage: ad-only areas dropped, safe modules kept, pagination closed.
let out = call('DN/homePage/getTopAreaList', {
  retCode: '000000',
  rspBody: { lastPage: false, areaList: [
    { areaId: 'A1', moduleList: [{ moduleId: 'AD01' }] },
    { areaId: 'A2', moduleList: [{ moduleId: 'XBMB01' }] }
  ] }
}, 14);
assert(out && out.body, 'homepage not rewritten');
let d = dec(out.body, 14);
console.log('homepage:', JSON.stringify(d.rspBody));
assert(d.rspBody.areaList.length === 1 && d.rspBody.areaList[0].areaId === 'A2', 'area filter failed');
assert(d.rspBody.lastPage === true && d.rspBody.lastAreaId === 'A2', 'pagination failed');
assert(out.headers['r-token'] === cmMd5('n-123+' + out.body), 'r-token mismatch');
assert(out.headers['content-length'] === String(out.body.length), 'content-length mismatch');

// 2. Aggregation: popups, card ads, suspension adverts stripped (key pair 2).
out = call('DN/multipleInterfaces/aggregationData', {
  retCode: '000000',
  rspBody: {
    popUpList: [{ id: 1 }], drawerOpens: [], cardAdvers: { dataList: [{ a: 1 }] },
    suspensionAdver: { pageList: [{ x: 1 }], floatingWindow: { a: 1 } }
  }
}, 2);
d = dec(out.body, 2);
console.log('aggregation:', JSON.stringify(d.rspBody));
assert(d.rspBody.popUpList.length === 0 && d.rspBody.cardAdvers.dataList.length === 0, 'aggregation ads failed');
assert(d.rspBody.suspensionAdver.pageList.length === 0, 'suspension ads failed');

// 3. No x-pen: pass through.
const rawBody = enc({ retCode: '000000', rspBody: { popUpList: [{ id: 1 }] } }, 14);
let r = run({ url: 'https://client.app.coc.10086.cn/biz-orange/DN/multipleInterfaces/aggregationData', headers: {} },
  { headers: { 'content-type': 'application/json' }, body: rawBody });
assert(JSON.stringify(r.done) === '{}', 'no x-pen passthrough failed');

// 4. xd present: pass through.
r = run({ url: 'https://client.app.coc.10086.cn/biz-orange/DN/multipleInterfaces/aggregationData', headers: {} },
  { headers: { 'x-pen': '14', 'xd': '1' }, body: rawBody });
assert(JSON.stringify(r.done) === '{}', 'xd passthrough failed');

// 5. Non-000000 retCode: pass through.
out = call('DN/multipleInterfaces/aggregationData', { retCode: '999999', rspBody: { popUpList: [{ id: 1 }] } }, 14);
assert(JSON.stringify(out) === '{}', 'retCode passthrough failed');

// 6. Nothing to remove: pass through.
out = call('DN/searchWord/getSearchWordInfo', { retCode: '000000', rspBody: { searchWordList: [] } }, 14);
assert(JSON.stringify(out) === '{}', 'no-change passthrough failed');

// 7. Plugin regex coverage.
const plugin = fs.readFileSync(pluginPath, 'utf8');
const lines = plugin.split(/\r?\n/).filter((l) => l.startsWith('request if') || l.startsWith('response if'));
const urls = [
  'https://client.app.coc.10086.cn/biz-orange/DN/homePage/getTopAreaList?x=1',
  'https://client.app.coc.10086.cn/biz-orange/DN/mypage/getMyPageWaterFall',
  'https://client.app.coc.10086.cn/biz-orange/DH/msg/ph/unReadTotal?t=1',
  'https://client.app.coc.10086.cn/biz-orange/DN/init/startInit?t=1',
  'https://res.app.coc.10086.cn/zmfs/blank.png',
  'https://res.app.coc.10086.cn/zmfs/blank.html'
];
const hitsByLine = lines.map((l) => {
  const m = /~= \/(.+?)\/ then/.exec(l);
  assert(m, 'regex parse failed: ' + l);
  return urls.filter((u) => new RegExp(m[1]).test(u));
});
console.log('request rewrites:', lines.filter((l) => l.startsWith('request if')).length, 'response scripts:', lines.filter((l) => l.startsWith('response if')).length);
assert(hitsByLine[0].length === 1 && hitsByLine[1].length === 1 && hitsByLine[2].length === 1, 'request rewrite coverage failed');
assert(hitsByLine[3].length === 3, 'response script coverage failed');
console.log('ALL TESTS PASSED');
