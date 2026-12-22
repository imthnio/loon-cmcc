// Offline regression for the Loon port: pure-Node, no dependencies.
// Usage: node tests/test-cmcc.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const scriptPath = path.join(root, 'Scripts', 'cmcc-ad-clean.js');
const pluginPath = path.join(root, 'Plugins', 'CMCC-Ad-Clean.lpx');
const legacyPluginPath = path.join(root, 'Plugins', 'CMCC-Ad-Clean-Legacy.lpx');
const readmePath = path.join(root, 'README.md');
const RAW_BASE = 'https://raw.githubusercontent.com/imthnio/loon-cmcc/main/';
const JSD_BASE = 'https://cdn.jsdelivr.net/gh/imthnio/loon-cmcc@main/';
const BASE_URL = 'https://client.app.coc.10086.cn/biz-orange/';
const code = fs.readFileSync(scriptPath, 'utf8');

function run(request, response, expose) {
  let doneArgs = null;
  const sandbox = {
    console, Uint8Array, Uint32Array, Int32Array, Math, JSON, String, Array, Object, RegExp, parseInt, isNaN,
    $request: request,
    $response: response,
    $done: (o) => { doneArgs = o; }
  };
  vm.createContext(sandbox);
  vm.runInContext(code + (expose ? '\nthis.__x={CM_AES,CM_KEYS,cmHex,cmB64Enc,cmB64Dec,cmUtf8Enc,cmUtf8Dec,cmMd5,CM_RULES,CM_BLANK_IMG,CM_BLANK_URL};' : ''), sandbox, { timeout: 5000 });
  return { done: doneArgs, ctx: sandbox };
}

const { ctx } = run({ url: 'https://x/', headers: {} }, { headers: {}, body: '' }, true);
const { CM_AES, CM_KEYS, cmHex, cmB64Enc, cmB64Dec, cmUtf8Enc, cmUtf8Dec, cmMd5, CM_RULES, CM_BLANK_IMG, CM_BLANK_URL } = ctx.__x;

function enc(obj, id) {
  const pair = CM_KEYS[String(id)];
  return cmB64Enc(CM_AES.encrypt(cmUtf8Enc(JSON.stringify(obj)), cmHex(pair[0]), cmHex(pair[1])));
}
function dec(body, id) {
  const pair = CM_KEYS[String(id)];
  return JSON.parse(cmUtf8Dec(CM_AES.decrypt(cmB64Dec(body), cmHex(pair[0]), cmHex(pair[1]))));
}
function dec_plain(s) { return JSON.parse(s); }
function call(apiPath, obj, id, reqHeaders) {
  const body = enc(obj, id);
  const r = run(
    { url: BASE_URL + apiPath + '?t=1', headers: reqHeaders || { 'x-nonce': 'n-123' } },
    { headers: { 'content-type': 'application/json', 'x-pen': String(id), 'r-token': 'r-token', 'content-length': String(body.length) }, body }
  );
  return r.done;
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function sha256(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }
function parseMeta(text) {
  const meta = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^#!([A-Za-z_]+)\s*=\s*(.+)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim();
  }
  return meta;
}
function expectRewrite(api, payload, check, id) {
  const keyPair = id || 14;
  const out = call(api, { retCode: '000000', rspBody: payload }, keyPair);
  assert(out && typeof out.body === 'string', api + ' not rewritten');
  const d = dec(out.body, keyPair);
  check(d.rspBody);
  const again = call(api, d, keyPair);
  assert(JSON.stringify(again) === '{}', api + ' not idempotent');
  return { out, data: d };
}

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
assert(out.headers['r-token'] === cmMd5('n-123+' + out.body), 'aggregation r-token mismatch');
assert(out.headers['content-length'] === String(out.body.length), 'aggregation content-length mismatch');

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

// 7. Plugin regex coverage (new syntax).
const plugin = fs.readFileSync(pluginPath, 'utf8');
const lines = plugin.split(/\r?\n/).filter((l) => l.startsWith('request if') || l.startsWith('response if'));
const urls = [
  'https://client.app.coc.10086.cn/biz-orange/DN/homePage/getTopAreaList?x=1',
  'https://client.app.coc.10086.cn/biz-orange/DN/mypage/getMyPageWaterFall?x=1',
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
assert(hitsByLine.length === 4, 'new plugin must have 3 request rewrites and 1 response script');
assert(hitsByLine[3].length === 3, 'response script coverage failed');

// 8. Crypto primitives match Node built-ins (AES-128-CBC/PKCS7, MD5, UTF-8, Base64).
const cryptoInputs = ['', 'abc', '中文测试', '😀 emoji 中国移动 mix', 'a'.repeat(55), 'b'.repeat(64), 'c'.repeat(200)];
for (const s of cryptoInputs) {
  const nodeBytes = Buffer.from(s, 'utf8');
  const b64 = cmB64Enc(cmUtf8Enc(s));
  assert(Buffer.from(b64, 'base64').equals(nodeBytes), 'base64/utf8 encode mismatch for length ' + s.length);
  assert(cmUtf8Dec(new Uint8Array(nodeBytes)) === s, 'utf8 decode mismatch for length ' + s.length);
  if (s.length) {
    assert(cmB64Dec(b64) !== null && Buffer.from(cmB64Dec(b64)).equals(nodeBytes), 'base64/utf8 decode mismatch for length ' + s.length);
  }
  assert(cmMd5(s) === crypto.createHash('md5').update(s, 'utf8').digest('hex'), 'md5 mismatch for length ' + s.length);
}
for (const id of Object.keys(CM_KEYS)) {
  const key = Buffer.from(CM_KEYS[id][0], 'hex');
  const iv = Buffer.from(CM_KEYS[id][1], 'hex');
  assert(key.length === 16 && iv.length === 16, 'unexpected key/iv size for pair ' + id);
  for (const s of ['', '{"a":1}', '中文😀'.repeat(30), 'x'.repeat(1000)]) {
    const ct = CM_AES.encrypt(cmUtf8Enc(s), cmHex(CM_KEYS[id][0]), cmHex(CM_KEYS[id][1]));
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    const nodeCt = Buffer.concat([cipher.update(Buffer.from(s, 'utf8')), cipher.final()]);
    assert(Buffer.from(ct).equals(nodeCt), 'AES encrypt mismatch for pair ' + id + ' length ' + s.length);
    const pt = CM_AES.decrypt(new Uint8Array(nodeCt), cmHex(CM_KEYS[id][0]), cmHex(CM_KEYS[id][1]));
    assert(pt !== null && Buffer.from(pt).toString('utf8') === s, 'AES decrypt mismatch for pair ' + id + ' length ' + s.length);
  }
}
console.log('crypto: AES-128-CBC / MD5 / UTF-8 / Base64 match Node built-ins');

// 9. Every endpoint rule rewrites as intended and is idempotent.
const endpoints = Array.from(new Set(Object.keys(CM_RULES).concat(['DN/mypage/getMyPageWaterFall'])));
assert(endpoints.length === 14, 'expected 14 scripted endpoints, got ' + endpoints.length);

// Bottom bar: kept tabs stay fully visible (real icon/title/target), only decoration is cleared.
// This is the 12.1.2 gap fix: 首页 / 通信 / 我 were blanked or left as invisible placeholders.
const homeTab = { navigationId: 'CT00033', navigationName: '首页', navigationTitle: '', iconType: '2', navigationType: '1', navigationUrl: 'https://client.app.coc.10086.cn/home', imgSelected: 'http://img/home.png', imgUnSelected: 'http://img/home2.png', bubble: '1', bubbleShow: '1', bubbleText1: '新' };
const commTab = { navigationId: 'CT00113', navigationName: '通信', navigationTitle: '通信', iconType: '4', navigationType: '1', navigationUrl: 'https://client.app.coc.10086.cn/comm', imgSelected: 'http://img/comm.png', imgUnSelected: 'http://img/comm2.png', bubble: '3', bubbleShow: '1' };
const lingxiTab = { navigationId: 'qw2305190519', navigationName: '灵犀', iconType: '3', navigationType: '3', lingxiFlag: '1', lingxiPicture: 'http://img/lingxi.png', lingxiPictureGlobal: 'http://img/lingxi-g.png', nativeFunc: '3944', bubble: '2' };
const mineTab = { navigationId: 'ZF10001', navigationName: '我的', iconType: '1', navigationType: '3', navigationUrl: 'native://mine', imgSelected: 'http://img/mine.png', imgUnSelected: 'http://img/mine2.png', bubble: '1', bubbleShow: '1' };
const plainTab = { navigationId: 'X900', navigationName: '服务', iconType: '5', navigationType: '1', navigationUrl: 'https://example.invalid/service', imgSelected: 'http://img/s.png', bubble: '1' };
const h5AdTab = { navigationId: 'X901', navigationName: '弹窗', iconType: '2', navigationType: '1', navigationUrl: 'https://example.invalid/ad', imgSelected: 'http://img/a.png', bubble: '1' };
const nativeCustomTab = { navigationId: 'X902', navigationName: '本地入口', iconType: '4', navigationType: '3', nativeFunc: '9001', imgSelected: 'http://img/n.png', bubble: '1' };
const promo6 = { navigationId: 'X903', navigationName: '福利', iconType: '6' };
const promo7 = { navigationId: 'X904', navigationName: '活动', iconType: '7' };

expectRewrite('DN/init/getNavigation', {
  bnavigationService: { navigationList: [homeTab, h5AdTab, lingxiTab, promo6, commTab, nativeCustomTab, promo7, plainTab, mineTab] },
  labelList: { topTabList: [{ id: 1 }, { id: 2 }] }
}, (b) => {
  const list = b.bnavigationService.navigationList;
  assert(list.length === 6, 'only removable H5 / promo tabs should be dropped, got ' + list.length);
  assert(list.map((t) => t.navigationId).join(',') === 'CT00033,qw2305190519,CT00113,X902,X900,ZF10001', 'unexpected surviving tab order');
  for (const t of [homeTab, commTab, mineTab, plainTab]) {
    const kept = list.find((x) => x.navigationId === t.navigationId);
    assert(kept.imgSelected === t.imgSelected && kept.imgUnSelected === t.imgUnSelected, t.navigationName + ' icon was blanked');
    assert(kept.navigationName === t.navigationName && kept.navigationUrl === t.navigationUrl, t.navigationName + ' title/target was neutralised');
    assert(kept.bubble === '0' && kept.bubbleShow === '0' && kept.bubbleText1 === '', t.navigationName + ' badge was not cleared');
  }
  const comm = list.find((x) => x.navigationId === 'CT00113');
  assert(comm.iconType === '4' && comm.navigationType === '1' && comm.navigationTitle === '通信', 'core 通信 tab must keep its original type and artwork');
  const lx = list.find((x) => x.navigationId === 'qw2305190519');
  assert(lx.lingxiPicture === 'http://img/lingxi.png' && lx.lingxiPictureGlobal === 'http://img/lingxi-g.png' && lx.lingxiFlag === '1', 'lingxi tab artwork must stay intact so the slot is not left empty');
  assert(lx.bubble === '0' && lx.bubbleShow === '0', 'lingxi badge not cleared');
  const custom = list.find((x) => x.navigationId === 'X902');
  assert(custom.imgSelected === 'http://img/n.png' && custom.nativeFunc === '9001' && custom.navigationType === '3', 'native iconType 4 tab must stay visible and functional');
  assert(!list.some((x) => x.navigationId === 'X901' || x.navigationId === 'X903' || x.navigationId === 'X904'), 'removable tabs still present');
  assert(b.labelList.topTabList.length === 1, 'topTabList should keep only first entry');
});

expectRewrite('DN/bottomNavigationService/getNavigationInfo', {
  configProvinceList: [
    { navigationList: [promo6, h5AdTab, { navigationId: 'X910', iconType: '4', navigationType: '1', imgSelected: 'http://img/b.png' }, commTab] },
    { navigationList: [{ navigationId: 'X911', iconType: '2', navigationType: '1', imgSelected: 'http://img/c.png' }] }
  ]
}, (b) => {
  assert(b.configProvinceList[0].navigationList.length === 1, 'province promo/H5 tabs not removed');
  const kept = b.configProvinceList[0].navigationList[0];
  assert(kept.navigationId === 'CT00113' && kept.imgSelected === 'http://img/comm.png' && kept.bubble === '0', 'province core tab was not preserved visibly');
  assert(b.configProvinceList[1].navigationList.length === 0, 'province placeholder tab was left behind');
});

// 12.1.2 homepage popup: getSortInfo queue and getPopupInfo payload (encrypted x-pen form).
expectRewrite('DN/homepagePopup/getSortInfo', {
  popupSort: [{ popupType: '1', sort: '1' }, { popupType: '3', sort: '2' }]
}, (b) => {
  assert(Array.isArray(b.popupSort) && b.popupSort.length === 0, 'popupSort not emptied');
});
expectRewrite('DN/homePage/getPopupInfo', {
  popupInfo: { popupType: 'AI_BEAN', popupTitle: '【领AI豆福利】', popupText: '领200起AI豆，充值可抵2元>>', buttonText: '一键领取' }
}, (b) => {
  assert(b && typeof b === 'object' && Object.keys(b).length === 0, 'popup payload not wiped');
});

// Plaintext JSON fallback for the same two popup routes on apm.app.coc.10086.cn (no x-pen / AES).
{
  const rawSort = JSON.stringify({ retCode: '000000', rspBody: { popupSort: [{ popupType: '1', sort: '1' }] } });
  let pr = run({ url: 'https://apm.app.coc.10086.cn/biz-orange/DN/homepagePopup/getSortInfo?t=1', headers: { 'x-nonce': 'pn-1' } },
    { headers: { 'Content-Type': 'application/json', 'Content-Length': String(rawSort.length) }, body: rawSort });
  assert(pr.done && typeof pr.done.body === 'string', 'plaintext popup sort not rewritten');
  assert(dec_plain(pr.done.body).rspBody.popupSort.length === 0, 'plaintext popupSort not emptied');
  assert(pr.done.headers['Content-Length'] === String(pr.done.body.length), 'plaintext popup sort content-length not updated');
  let again = run({ url: 'https://apm.app.coc.10086.cn/biz-orange/DN/homepagePopup/getSortInfo?t=1', headers: {} }, { headers: { 'Content-Type': 'application/json' }, body: pr.done.body });
  assert(JSON.stringify(again.done) === '{}', 'plaintext popup sort not idempotent');

  const rawInfo = JSON.stringify({ retCode: '000000', rspBody: { popupInfo: { popupTitle: '【领AI豆福利】' } } });
  pr = run({ url: 'https://apm.app.coc.10086.cn/biz-orange/DN/homePage/getPopupInfo?t=1', headers: {} }, { headers: { 'Content-Type': 'application/json' }, body: rawInfo });
  assert(pr.done && typeof pr.done.body === 'string' && Object.keys(dec_plain(pr.done.body).rspBody).length === 0, 'plaintext popup info not wiped');
  again = run({ url: 'https://apm.app.coc.10086.cn/biz-orange/DN/homePage/getPopupInfo?t=1', headers: {} }, { headers: { 'Content-Type': 'application/json' }, body: pr.done.body });
  assert(JSON.stringify(again.done) === '{}', 'plaintext popup info not idempotent');
}

// No safe module present: leave payload untouched to avoid a blank home page.
out = call('DN/homePage/getTopAreaList', { retCode: '000000', rspBody: { lastPage: false, areaList: [{ areaId: 'A1', moduleList: [{ moduleId: 'AD01' }] }] } }, 14);
assert(JSON.stringify(out) === '{}', 'getTopAreaList without safe modules must pass through');

expectRewrite('DN/homePage/getTopAreaList', {
  lastPage: false,
  areaList: [
    { areaId: 'A1', moduleList: [{ moduleId: 'AD01' }] },
    { areaId: 'A2', moduleList: [{ moduleId: 'XBMB01' }, { moduleId: 'AD02' }] },
    { areaId: 'A3', moduleList: [{ moduleId: 'XBZB01' }] }
  ]
}, (b) => {
  assert(b.areaList.length === 2 && b.areaList[0].areaId === 'A2' && b.areaList[1].areaId === 'A3', 'homepage area keep/remove mismatch');
  assert(b.lastPage === true && b.lastAreaId === 'A3', 'homepage pagination tail mismatch');
});

{
  const res = expectRewrite('DN/multipleInterfaces/aggregationData', {
    popUpList: [{ id: 1 }], drawerOpens: [{ id: 2 }],
    systematicNotification: { a: 1 }, englishPop: { a: 1 }, esimPopup: { a: 1 }, topPullSecond: { a: 1 },
    lingxiEpiphany: { a: 1 }, cardPopup: { a: 1 }, cardReminderPopup: { a: 1 }, iopBridalGiftPopup: { a: 1 },
    iopBirthdayPopup: { a: 1 }, userLocationPop: { a: 1 }, clipboardPop: { a: 1 },
    suspensionAdver: {
      pageList: [{ x: 1 }], suspensionList: [{ x: 1 }], liveSuspensionList: [{ x: 1 }],
      lingXiPageList: [{ x: 1 }], floatingWindow: { a: 1 }
    },
    cardAdvers: { dataList: [{ a: 1 }] }
  }, (b) => {
    assert(b.popUpList.length === 0 && b.drawerOpens.length === 0, 'popup lists not cleared');
    assert(b.cardAdvers.dataList.length === 0, 'cardAdvers not cleared');
    assert(b.suspensionAdver.pageList.length === 0 && b.suspensionAdver.suspensionList.length === 0, 'suspension lists not cleared');
    assert(b.suspensionAdver.liveSuspensionList.length === 0 && b.suspensionAdver.lingXiPageList.length === 0, 'live suspension lists not cleared');
    assert(JSON.stringify(b.suspensionAdver.floatingWindow) === '{}', 'floatingWindow not cleared');
    for (const k of ['systematicNotification', 'englishPop', 'esimPopup', 'topPullSecond', 'lingxiEpiphany', 'cardPopup', 'cardReminderPopup', 'iopBridalGiftPopup', 'iopBirthdayPopup', 'userLocationPop', 'clipboardPop']) {
      assert(JSON.stringify(b[k]) === '{}', k + ' not cleared');
    }
  }, 2);
  assert(res.out.headers['content-length'] === String(res.out.body.length), 'aggregation (pair 2) content-length mismatch');
}

expectRewrite('DN/myPageNew/getMyPageNew', {
  areaList: [
    { areaName: '推荐卡片', cornerIsShow: '1' },
    { areaName: '我的服务', cornerIsShow: '1', cornerMark: '1', cards: [{ cornerIsShow: '1' }] },
    { areaName: '标题栏服务入口', cornerIsShow: '1' }
  ],
  cubeList: [{ areaName: '我的服务', cornerIsShow: '1' }, { areaName: '广告位', cornerIsShow: '1' }]
}, (b) => {
  assert(b.areaList.length === 2 && b.areaList[0].areaName === '我的服务' && b.areaList[1].areaName === '标题栏服务入口', 'my page areas mismatch');
  assert(b.areaList[0].cornerIsShow === '2' && b.areaList[0].cornerMark === '', 'my page corner not cleared');
  assert(b.areaList[0].cards[0].cornerIsShow === '2', 'nested corner not cleared');
  assert(b.areaList[1].cornerIsShow === '1', 'title bar entry should not be modified');
  assert(b.cubeList.length === 1 && b.cubeList[0].areaName === '我的服务' && b.cubeList[0].cornerIsShow === '2', 'cubeList mismatch');
});

expectRewrite('SHS/codeTable/getHomeCodeTableList', [{ labe: '热', labelState: '0' }, { x: 1 }], (b) => {
  assert(Array.isArray(b) && b[0].labe === null && b[0].labelState === '1' && b[1].x === 1, 'code table label not cleared');
});

expectRewrite('SHS/codeTable/getPointConfiqUration', {
  myPageDatas: [[{ showCornerMark: '1', cornerMark: '1', cornerMarkType: '1', name: 'a' }], [{ name: 'b' }]]
}, (b) => {
  const item = b.myPageDatas[0][0];
  assert(item.showCornerMark === null && item.cornerMark === null && item.cornerMarkType === null && item.name === 'a', 'point config corner not cleared');
  assert(b.myPageDatas[1][0].name === 'b', 'unrelated point config entry modified');
});

expectRewrite('DH/toast/august/getToast', { activity: [{ a: 1 }], service: [{ b: 1 }] }, (b) => {
  assert(b.activity.length === 0 && b.service.length === 0, 'toast not cleared');
});

expectRewrite('DH/message_query/index/getLatestPushMsg', { msgList: [{ id: 1 }] }, (b) => {
  assert(b.msgList.length === 0, 'push msg not cleared');
});

expectRewrite('DH/msg/ph/unReadTotal', { msgunread: 3, actunread: 2 }, (b) => {
  assert(b.msgunread === 0 && b.actunread === 0, 'unread counters not zeroed');
});

expectRewrite('DN/searchWord/getSearchWordInfo', { searchWordList: ['热词1', '热词2'] }, (b) => {
  assert(b.searchWordList.length === 0, 'search words not cleared');
});

expectRewrite('DN/mypage/getMyPageWaterFall', [{ a: 1 }], (b) => {
  assert(Array.isArray(b) && b.length === 0, 'my page waterfall not emptied');
});

// 10. Additional fail-open / edge cases.
function send(api, body, reqHeaders, resHeaders) {
  return run({ url: BASE_URL + api + '?t=1', headers: reqHeaders || {} }, { headers: resHeaders, body }).done;
}
const validBody = enc({ retCode: '000000', rspBody: { searchWordList: ['热词'] } }, 14);
assert(JSON.stringify(call('DN/unknown/getSomething', { retCode: '000000', rspBody: {} }, 14)) === '{}', 'unknown endpoint passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', validBody, { 'x-nonce': 'n-1' }, { 'x-pen': '99', 'r-token': 'rt' })) === '{}', 'unknown x-pen passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', validBody, {}, { 'x-pen': '14', 'r-token': 'rt' })) === '{}', 'missing x-nonce passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', 'not base64!!', { 'x-nonce': 'n-1' }, { 'x-pen': '14', 'r-token': 'rt' })) === '{}', 'invalid base64 passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', Buffer.alloc(16).toString('base64'), { 'x-nonce': 'n-1' }, { 'x-pen': '14', 'r-token': 'rt' })) === '{}', 'garbage ciphertext passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', '', { 'x-nonce': 'n-1' }, { 'x-pen': '14', 'r-token': 'rt' })) === '{}', 'empty body passthrough failed');
assert(JSON.stringify(send('DN/searchWord/getSearchWordInfo', validBody, { 'x-nonce': 'n-1' }, { 'x-pen': '14', 'r-token': 'rt', 'xd': '1' })) === '{}', 'xd header passthrough failed');

// Header names are matched case-insensitively and rewritten in place.
{
  const res = send('DN/searchWord/getSearchWordInfo', validBody, { 'X-Nonce': 'n-9' },
    { 'X-Pen': '14', 'R-Token': 'rt', 'Content-Length': '0', 'Content-Type': 'application/json' });
  assert(res && typeof res.body === 'string', 'mixed-case headers not rewritten');
  assert(res.headers['X-Pen'] === '14', 'x-pen header key not preserved');
  assert(res.headers['R-Token'] === cmMd5('n-9+' + res.body), 'mixed-case r-token not recomputed');
  assert(res.headers['Content-Length'] === String(res.body.length), 'mixed-case content-length not updated');
  assert(res.headers['Content-Type'] === 'application/json', 'content-type header not preserved');
  const d2 = dec(res.body, 14);
  assert(d2.rspBody.searchWordList.length === 0, 'mixed-case header rewrite body mismatch');
}

// 11. Plugin manifests: metadata, icon, script link, #!source hashes, MITM hosts.
const plugins = [
  { file: 'CMCC-Ad-Clean.lpx', path: pluginPath, legacy: false, text: plugin },
  { file: 'CMCC-Ad-Clean-Legacy.lpx', path: legacyPluginPath, legacy: true, text: fs.readFileSync(legacyPluginPath, 'utf8') }
];
const mitmHosts = ['client.app.coc.10086.cn', 'apm.app.coc.10086.cn', 'res.app.coc.10086.cn'];

for (const p of plugins) {
  const meta = parseMeta(p.text);
  assert(meta.name && meta.desc && meta.author && meta.homepage === 'https://github.com/imthnio/loon-cmcc', p.file + ': incomplete metadata');
  assert(meta.type === 'normal', p.file + ': #!type must be normal');
  assert(meta.system === 'iOS,iPadOS,tvOS,macOS', p.file + ': #!system mismatch');
  assert(meta.system_version === '15', p.file + ': #!system_version mismatch');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(meta.date || ''), p.file + ': #!date invalid');
  assert(meta.tag && meta.tag.includes('去广告'), p.file + ': #!tag missing');
  assert(meta.desc.includes('Loon 3.5.1(982)') === p.legacy, p.file + ': legacy marker in #!desc mismatch');
  if (p.legacy) {
    assert(!('loon_version' in meta), p.file + ': legacy plugin must not require Loon 3.5.1(983)');
  } else {
    assert(meta.loon_version === '3.5.1(983)', p.file + ': #!loon_version must be 3.5.1(983)');
  }

  // Icon must be a real PNG reachable from the raw repo URL.
  assert(meta.icon && meta.icon.startsWith(RAW_BASE + 'App-Icons/'), p.file + ': unexpected #!icon URL');
  const iconPath = path.join(root, meta.icon.slice(RAW_BASE.length));
  assert(fs.existsSync(iconPath), p.file + ': icon file missing at ' + iconPath);
  const png = fs.readFileSync(iconPath);
  assert(png.slice(0, 8).toString('hex') === '89504e470d0a1a0a', p.file + ': icon is not a PNG');

  // #!source must cover both documented install URLs (raw + jsDelivr).
  const declared = (meta.source || '').split(',').map((s) => s.trim()).filter(Boolean).sort();
  const expected = [sha256(RAW_BASE + 'Plugins/' + p.file), sha256(JSD_BASE + 'Plugins/' + p.file)].sort();
  assert(JSON.stringify(declared) === JSON.stringify(expected), p.file + ': #!source hashes do not match documented URLs');

  // Script reference must resolve to the repository's script file.
  let scriptUrl;
  if (p.legacy) {
    const m = /^http-response (\S+) script-path=([^,\s]+)/m.exec(p.text);
    assert(m, p.file + ': legacy script line not found');
    scriptUrl = m[2];
    const legacyRe = new RegExp(m[1]);
    assert(legacyRe.test(BASE_URL + 'DN/init/getNavigation'), p.file + ': legacy script regex guard missing');
    assert(!legacyRe.test('https://evil.example/biz-orange/DN/init/getNavigation'), p.file + ': legacy script regex matches foreign host');
  } else {
    const m = /^response if \$\{url\} ~= \/(.+?)\/ then script\("([^"]+)"\) with requires_body=true/m.exec(p.text);
    assert(m, p.file + ': new script line not found');
    scriptUrl = m[2];
    const newRe = new RegExp(m[1]);
    assert(newRe.test(BASE_URL + 'DN/init/getNavigation'), p.file + ': new script regex guard missing');
    assert(!newRe.test('https://evil.example/biz-orange/DN/init/getNavigation'), p.file + ': new script regex matches foreign host');
  }
  assert(scriptUrl === RAW_BASE + 'Scripts/cmcc-ad-clean.js', p.file + ': script URL mismatch: ' + scriptUrl);

  // MITM hosts.
  const mitm = /\[Mitm\]\s*\n\s*hostname\s*=\s*([^\n]+)/i.exec(p.text);
  assert(mitm, p.file + ': [Mitm] hostname missing');
  const hosts = mitm[1].split(',').map((s) => s.trim());
  for (const h of mitmHosts) assert(hosts.includes(h), p.file + ': missing MITM host ' + h);

  // Response regex must match all 14 endpoints on both API hosts (with and without query) and nothing else.
  const respLine = p.legacy
    ? p.text.split(/\r?\n/).find((l) => l.startsWith('http-response'))
    : p.text.split(/\r?\n/).find((l) => l.startsWith('response if'));
  const respRe = new RegExp(p.legacy ? /^http-response (\S+)/.exec(respLine)[1] : /~= \/(.+?)\/ then/.exec(respLine)[1]);
  for (const ep of endpoints) {
    for (const host of ['client.app.coc.10086.cn', 'apm.app.coc.10086.cn']) {
      const base = 'https://' + host + '/biz-orange/';
      assert(respRe.test(base + ep), p.file + ': response regex misses ' + host + '/' + ep);
      assert(respRe.test(base + ep + '?t=1'), p.file + ': response regex misses ' + host + '/' + ep + ' with query');
      assert(!respRe.test(base + ep + 'X'), p.file + ': response regex over-matches suffix of ' + host + '/' + ep);
      assert(!respRe.test('https://evil.example/biz-orange/' + ep), p.file + ': response regex matches foreign host for ' + ep);
    }
    assert(!respRe.test('https://client.app.coc.10086.cn.evil.example/biz-orange/' + ep), p.file + ': response regex host not anchored for ' + ep);
  }

  // Request rewrites: exact targets and actions.
  if (p.legacy) {
    const rw = p.text.split(/\r?\n/).filter((l) => /^\^https/.test(l)).map((l) => {
      const m = /^(\S+) (\S+)$/.exec(l);
      assert(m, p.file + ': cannot parse legacy rewrite: ' + l);
      return { re: new RegExp(m[1]), action: m[2] };
    });
    assert(rw.length === 3, p.file + ': expected 3 legacy request rewrites');
    assert(rw[0].re.test('https://res.app.coc.10086.cn/zmfs/blank.png') && rw[0].action === 'reject-img', 'legacy blank.png rewrite mismatch');
    assert(rw[1].re.test('https://res.app.coc.10086.cn/zmfs/blank.html') && rw[1].action === 'reject-200', 'legacy blank.html rewrite mismatch');
    assert(rw[2].re.test('https://client.app.coc.10086.cn/biz-orange/DN/init/startInit?t=1') && rw[2].action === 'reject', 'legacy startInit rewrite mismatch');
  } else {
    const rw = p.text.split(/\r?\n/).filter((l) => l.startsWith('request if')).map((l) => {
      const m = /^request if \$\{url\} ~= \/(.+?)\/ then (.+)$/.exec(l);
      assert(m, p.file + ': cannot parse new rewrite: ' + l);
      return { re: new RegExp(m[1]), action: m[2] };
    });
    assert(rw.length === 3, p.file + ': expected 3 new request rewrites');
    assert(rw[0].re.test('https://res.app.coc.10086.cn/zmfs/blank.png') && rw[0].action === 'reject_img(200)', 'new blank.png rewrite mismatch');
    assert(rw[1].re.test('https://res.app.coc.10086.cn/zmfs/blank.html') && rw[1].action === 'reject(200)', 'new blank.html rewrite mismatch');
    assert(rw[2].re.test('https://client.app.coc.10086.cn/biz-orange/DN/init/startInit?t=1') && rw[2].action === 'reject', 'new startInit rewrite mismatch');
  }
}
assert(fs.readFileSync(path.join(root, 'App-Icons', 'cmcc.png')).equals(fs.readFileSync(path.join(root, 'App-Icons', 'cmcc-official.png'))), 'cmcc.png alias differs from cmcc-official.png');

// 12. README: both plugins and all install URLs documented, no malformed URL lines.
const readme = fs.readFileSync(readmePath, 'utf8');
assert(!/^https?:\/\/\S+`$/m.test(readme), 'README contains malformed URL with trailing backtick');
for (const p of plugins) {
  for (const base of [RAW_BASE, JSD_BASE]) {
    const url = base + 'Plugins/' + p.file;
    assert(readme.includes(url), 'README missing install URL: ' + url);
  }
}
const readmeLpx = Array.from(new Set((readme.match(/https:\/\/[^\s`|)]+\.lpx/g) || [])));
assert(readmeLpx.length === 4, 'README should reference exactly 4 plugin URLs, got ' + readmeLpx.length);
for (const url of readmeLpx) {
  const name = url.split('/').pop();
  const p = plugins.find((x) => x.file === name);
  assert(p, 'README references unknown plugin ' + url);
  const declared = parseMeta(p.text).source.split(',').map((s) => s.trim());
  assert(declared.includes(sha256(url)), 'README URL fails #!source check: ' + url);
}

console.log('rules: 14 endpoints verified; plugins: 2 manifests verified; readme: 4 install URLs verified');
console.log('ALL TESTS PASSED');
