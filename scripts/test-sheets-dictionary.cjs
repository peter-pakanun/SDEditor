const test = require('node:test');
const assert = require('node:assert/strict');
const {start,trustedSender,dictionaryEntries} = require('../public/sheets-dictionary/connection.js');
const nonce = 'cd41dd2a-d0b1-476b-adb8-d4a305239dd7';
const origin = 'https://n-jrjzcxbj6guwliulwj5ff2x4dcm4hdoftyk26gy-0lu-script.googleusercontent.com';
const separate = 'https://n-separate-installation-0lu-script.googleusercontent.com';
const installationPath = '/integrations/sheets-dictionary/installation';
const requestsPath = '/v1/integrations/sheets-dictionary/installations';
const adminPath = '/v1/admin/sheets-dictionary/installations';
const grantPath = '/v1/integrations/sheets-dictionary/grants';
const grantId = '4af7641b-f65a-4154-b05e-cacbd9827a11';
const scopedToken = 'sde_dict_' + 'A'.repeat(43);
const flush = () => new Promise(resolve => setImmediate(resolve));

function node() {
  return {
    hidden:true, children:[], get childElementCount(){return this.children.length;},
    addEventListener(event,fn){this[event]=fn;}, setAttribute(name,value){this[name]=value;},
    append(...nodes){this.children.push(...nodes);}, replaceChildren(){this.children=[];}
  };
}

function fixture(language = 'German', settings = {}) {
  const ui = new Map(), events = new Map(), sent = [], calls = [], grantCalls = [], requests = [];
  let user = {id:'user-1',language:'German',email:'test@example.test'}, revision = 1;
  const auth = {id:'user-1',token:'internal-test-value'};
  let tick, channel, socket, pauseDictionary, pauseGrant, activeGrants = settings.grants || [];
  const win = {
    location:{origin:'https://sdeditor.pages.dev',hash:settings.management ? '' : '#' + new URLSearchParams({nonce,language}),...settings.location},
    opener:settings.management ? null : {closed:false,postMessage:(message,target) => sent.push({message,target})},
    close(){this.closed=true;},
    addEventListener:(event,fn) => events.set(event,fn),
    setInterval:fn => { tick = fn; return 1; },clearInterval(){},setTimeout(){return 2;},clearTimeout(){},
    BroadcastChannel:class {constructor(){channel = this;} close(){}},
    WebSocket:class {constructor(){socket=this;} close(){this.onclose?.();} send(){}}
  };
  win.top = win;
  const doc = {createElement:node,getElementById:id => {
    if (!ui.has(id)) ui.set(id,node());
    return ui.get(id);
  }};
  const fetch = async (url,options) => {
    calls.push(url);
    const requested = new URL(url);
    assert.equal(requested.origin,settings.apiOrigin || 'https://sdeditor-api.poemaid.com');
    if (requested.pathname === installationPath) {
      assert.equal(options.headers,undefined);
      assert.equal(options.credentials,'omit');
      return {status:requested.searchParams.get('origin') === settings.additionalOrigin ? 204 : 403};
    }
    assert.equal(options.headers.Authorization,'Bearer ' + auth.token);
    let data;
    if (url.endsWith('/me')) data = {user,expiresAt:Date.now()+100000, sync:{language:user.language,dictionaryRevision:revision}};
    else if (requested.pathname === requestsPath) {
      requests.push(JSON.parse(options.body));
      data = {status:'pending'};
    }
    else if (requested.pathname === adminPath) {
      if (options.method === 'PUT') requests.push(JSON.parse(options.body));
      data = {installations:settings.installations || []};
    }
    else if (url.endsWith('/sync/ticket')) data = {ticket:'A'.repeat(43),sync:{language:user.canAccessAllLanguages ? JSON.parse(options.body).language : user.language}};
    else if (url.includes(grantPath)) {
      const body = options.body ? JSON.parse(options.body) : null;
      grantCalls.push({method:options.method, body, path:new URL(url).pathname});
      if (settings.grantStatus) return {ok:false,status:settings.grantStatus};
      if (options.method === 'POST') {
        if (pauseGrant) await pauseGrant;
        const grant = {id:grantId,createdAt:Date.now(),...body};
        activeGrants.push(grant);
        data = {token:scopedToken,grant};
      } else if (options.method === 'DELETE') {
        activeGrants = activeGrants.filter(grant => !url.endsWith('/' + grant.id));
        return {ok:true,status:204};
      } else data = {grants:activeGrants};
    }
    else {
      if (pauseDictionary) await pauseDictionary;
      data = {revision,entries:[{_id:'a',find:'Spear',replace:'Speer',alts:[],tlnote:'a note',private:'excluded'}],token:'never-send'};
    }
    return {ok:true,json:async()=>data};
  };
  start(win,doc,{readSignIn:async()=>auth,fetch});
  const tell = (type='hello',other={}) => events.get('message')({origin,source:win.opener,
    data:{nonce,language,type:'sde-sheets:'+type},...other});
  return {ui,win,doc,calls,sent,tell,grantCalls,requests,events, tick:()=>tick(), revoke:()=>channel.onmessage({data:'account-changed'}),
    update:lang=>{revision++;socket.onmessage({data:JSON.stringify({type:'sync_changed',sync:{language:lang,dictionaryRevision:revision}})});},
    setUser:value=>{user=value;}, pause:value=>{pauseDictionary=value;}, pauseGrant:value=>{pauseGrant=value;},lang:language};
}
test('restricts to verified senders and requires consent before releasing a dictionary',async()=>{
  assert.equal(trustedSender('http://127.0.0.1:4178','https://sdeditor.pages.dev'),false);
  assert.equal(trustedSender('http://127.0.0.1:4178','http://127.0.0.1:3333'),true);
  const f = fixture();
  f.tell('hello',{origin:'https://other-script.googleusercontent.com'});
  f.tell('hello',{source:{}});
  f.tell('hello',{data:{nonce:'incorrect',language:'German',type:'sde-sheets:hello'}});
  await flush(); assert.deepEqual(f.calls.map(url=>new URL(url).pathname),[installationPath]);
  f.tell(); await flush();
  assert.equal(f.ui.get('allow').hidden,false);
  assert.equal(f.sent.some(e=>e.message.entries),false);
  assert.equal(f.calls.some(url=>url.includes('/dictionaries/')),false);
  f.ui.get('allow').click(); await flush();
  const snapshots = () => f.sent.filter(e=>e.message.entries);
  assert.equal(snapshots().length,1);
  assert.equal(snapshots()[0].target,origin);
  assert.equal(snapshots()[0].message.entries[0].replace,'Speer');
  assert.doesNotMatch(JSON.stringify(f.sent),/internal-test-value|never-send|example\.test|excluded/);
  f.tick(); await flush();
  assert.equal(f.calls.filter(url=>url.includes('/dictionaries/')).length,1);
  f.update('German'); await flush();
  assert.equal(snapshots()[1].message.revision,2);
  f.setUser({id:'user-1',language:'Thai'}); f.tick(); await flush();
  assert.ok(f.sent.some(e=>e.message.state==='error'));
  assert.equal(f.ui.get('allow').hidden,true);
});
test('an unregistered Sheet can only request approval and waits before offering permission',async()=>{
  const settings = {};
  const f = fixture('German',settings);
  f.tell('hello',{origin:separate,source:{}});
  f.tell('hello',{origin:separate + '.example.test'});
  assert.match(f.ui.get('status').textContent,/Waiting for the Patch translator sidebar/);
  assert.equal(f.calls.length,0);
  const intro = hello(f.lang);
  f.tell('hello',{origin:separate,data:{...intro.data,workbook:{id:'bound-workbook',title:'German test'}}});
  await flush();
  assert.match(f.ui.get('status').textContent,/needs admin approval/);
  assert.equal(f.ui.get('installationOrigin').textContent,separate);
  assert.equal(f.ui.get('sheetTitle').value,'German test');
  assert.equal(f.ui.get('sheetLink').value,'https://docs.google.com/spreadsheets/d/bound-workbook/edit');
  assert.equal(f.ui.get('allow').hidden,true);
  assert.deepEqual(f.calls.map(url=>new URL(url).pathname),[installationPath]);
  assert.deepEqual(f.sent.map(item=>item.message.state),['retrying']);
  f.ui.get('sheetLink').value = 'https://example.test/spreadsheets/d/other/edit';
  await f.ui.get('installationForm').submit({preventDefault(){}});
  assert.equal(f.requests.length,0);
  f.ui.get('sheetLink').value = 'https://docs.google.com/spreadsheets/u/0/d/bound-workbook/edit#gid=123';
  await f.ui.get('installationForm').submit({preventDefault(){}});
  assert.deepEqual(f.requests,[{origin:separate,language:'German',sheetId:'bound-workbook',sheetTitle:'German test'}]);
  assert.match(f.ui.get('status').textContent,/Approval requested/);
  assert.equal(f.grantCalls.length,0);
  settings.additionalOrigin = separate;
  f.ui.get('checkInstallation').click();
  await flush();
  assert.equal(f.ui.get('allow').hidden,false);
  assert.equal(f.ui.get('installationForm').hidden,true);
});
test('an exact API-registered installation can consent and acknowledge its own grant',async()=>{
  const f = fixture('German',{additionalOrigin:separate});
  f.tell('hello',{...hello(f.lang),origin:separate});
  await flush();
  assert.equal(f.ui.get('allow').hidden,false);
  assert.equal(f.grantCalls.length,0);
  f.ui.get('allow').click();
  await flush();
  assert.deepEqual(f.grantCalls[0].body,{language:'German',origin:separate});
  assert.ok(f.sent.every(entry=>entry.target===separate));
  f.tell('grant-saved',ack(f.lang));
  assert.equal(f.win.closed,undefined);
  f.tell('grant-saved',{...ack(f.lang),origin:separate});
  assert.equal(f.win.closed,true);
});
test('a separately approved installation with an older sidebar cannot use the legacy live snapshot',async()=>{
  const f = fixture('German',{additionalOrigin:separate});
  f.tell('hello',{origin:separate});
  await flush();
  assert.match(f.ui.get('status').textContent,/Update the Apps Script sidebar/);
  assert.equal(f.ui.get('allow').hidden,true);
  assert.deepEqual(f.calls.map(url=>new URL(url).pathname),[installationPath]);
});
test('a connection link without its original opener shows how to restart from Sheets',async()=>{
  const f = fixture('German',{management:true,location:{hash:'#' + new URLSearchParams({nonce,language:'German'})}});
  await flush();
  assert.match(f.ui.get('status').textContent,/Connect to SDE from the sheet/);
  assert.equal(f.calls.length,0);
});
test('only plain dictionary fields are delivered, with legacy optional fields accepted',()=>{
  const result = dictionaryEntries([{_id:'a',find:'Spear',replace:'',alts:[{_id:'alt',find:'Spear',replace:'Speer',ignored:'secret'},
    {disabled:true,replace:'hidden'}]}, {deleted:true}, {disabled:true},{gameScope:'unexpected'}]);
  assert.deepEqual(result,[{_id:'a',find:'Spear',replace:'',alts:[{_id:'alt',find:'Spear',replace:'Speer'}],gameScope:'all',tlnote:''}]);
});
test('manager connection uses an explicit selected API language and cancels in-flight sends on account change',async()=>{
  const f = fixture('Brazilian Portuguese');
  f.setUser({id:'user-1',language:null,canAccessAllLanguages:true});
  f.tell(); await flush();
  let release; f.pause(new Promise(resolve=>{release=resolve;}));
  f.ui.get('allow').click(); await flush();
  assert.ok(f.calls.some(url=>url.endsWith('/dictionaries/Portuguese')));
  f.revoke(); release(); await flush();
  assert.equal(f.sent.some(e=>e.message.entries),false);
  assert.ok(f.sent.some(e=>e.message.state==='error'));
});

const hello = language => ({data:{nonce,language,type:'sde-sheets:hello',capability:'persistent-dictionary-v1'}});
const ack = (language,id=grantId) => ({data:{nonce,language,type:'sde-sheets:grant-saved',grantId:id}});

test('persistent consent sends a scoped grant to one verified opener and closes only after acknowledgement',async()=>{
  const f = fixture('Brazilian Portuguese');
  f.setUser({id:'user-1',language:'Portuguese'});
  f.tell('hello',hello(f.lang)); await flush();
  assert.equal(f.ui.get('allow').textContent,'Allow automatic sync');
  assert.match(f.ui.get('permission').textContent,/after you close this window/);
  assert.equal(f.grantCalls.length,0);
  f.ui.get('allow').click(); await flush();
  assert.deepEqual(f.grantCalls,[{method:'POST',path:grantPath,body:{language:'Portuguese',origin}}]);
  assert.deepEqual(f.sent.find(entry=>entry.message.type==='sde-sheets:grant'),{
    message:{type:'sde-sheets:grant',nonce,language:f.lang,grantId,token:scopedToken},target:origin
  });
  assert.doesNotMatch(JSON.stringify(f.sent),/internal-test-value|example\.test/);
  f.tell('grant-saved',ack(f.lang,'invalid'));
  assert.equal(f.win.closed,undefined);
  f.tell('grant-saved',ack(f.lang));
  assert.equal(f.win.closed,true);
  f.events.get('pagehide')();
  await flush();
  assert.equal(f.grantCalls.length,1);
  assert.equal(f.sent.some(entry=>entry.message.state==='disconnected'),false);
  assert.equal(f.calls.some(url=>url.includes('/dictionaries/')),false);
});

test('canceling before acknowledgement revokes the issued permission and does not reveal it after cancellation',async()=>{
  const f = fixture();
  f.tell('hello',hello(f.lang)); await flush();
  let release; f.pauseGrant(new Promise(resolve=>{release=resolve;}));
  f.ui.get('allow').click(); await flush();
  f.events.get('pagehide')();
  release(); await flush();
  assert.deepEqual(f.grantCalls.map(call=>call.method),['POST','DELETE']);
  assert.equal(f.grantCalls[1].path,grantPath + '/' + grantId);
  assert.equal(f.sent.some(entry=>entry.message.type==='sde-sheets:grant'),false);
});

test('older API still permits live updates and exact loopback can target the local API',async()=>{
  const f = fixture('German',{grantStatus:404,apiOrigin:'http://127.0.0.1:3334',
    location:{origin:'http://127.0.0.1:3333',search:'?api=local'}});
  f.tell('hello',hello(f.lang)); await flush();
  f.ui.get('allow').click(); await flush();
  assert.match(f.ui.get('status').textContent,/Keep this window open/);
  assert.ok(f.sent.some(entry=>entry.message.type==='sde-sheets:dictionary'));
  assert.equal(f.sent.some(entry=>entry.message.type==='sde-sheets:grant'),false);
});

test('the standalone permissions page lists and revokes grants without exposing credentials',async()=>{
  const f = fixture('German',{management:true,grants:[{id:grantId,language:'German',origin,createdAt:12345}]});
  await flush();
  assert.equal(f.ui.get('pageTitle').textContent,'Sheets dictionary permissions');
  assert.equal(f.ui.get('management').hidden,false);
  const row = f.ui.get('grants').children[0];
  assert.match(row.children[0].textContent,/German dictionary/);
  assert.doesNotMatch(row.children[0].textContent,/internal-test-value|sde_dict_/);
  row.children[1].click(); await flush();
  assert.deepEqual(f.grantCalls.map(call=>call.method),['GET','DELETE','GET']);
  assert.equal(f.grantCalls[1].path,grantPath + '/' + grantId);
  assert.equal(f.ui.get('grants').children.length,0);
  assert.equal(f.ui.get('status').textContent,'Dictionary permission revoked.');
});

test('only the administrator sees installation actions and can send a decision for a trusted workbook',async()=>{
  const pending = {id:grantId,origin:separate,sheetId:'test-sheet',sheetTitle:'Test workbook',
    status:'pending',requester:'translator@example.test'};
  const f = fixture('German',{management:true,installations:[pending]});
  await flush();
  assert.equal(f.ui.get('installationManagement').hidden,true);
  f.setUser({id:'user-1',language:'German',isAdmin:true});
  f.ui.get('refreshGrants').click();
  await flush();
  assert.equal(f.ui.get('installationManagement').hidden,false);
  const row = f.ui.get('installations').children[0];
  assert.equal(row.children[0].textContent,'Test workbook');
  assert.equal(row.children[2].href,'https://docs.google.com/spreadsheets/d/test-sheet/edit');
  row.children[3].children[0].click();
  await flush();
  assert.deepEqual(f.requests,[{id:grantId,origin:separate,expectedStatus:'pending',status:'approved'}]);
});
