const test = require('node:test');
const assert = require('node:assert/strict');
const {start,trustedSender,dictionaryEntries} = require('../public/sheets-dictionary/connection.js');
const nonce = 'cd41dd2a-d0b1-476b-adb8-d4a305239dd7';
const origin = 'https://n-jrjzcxbj6guwliulwj5ff2x4dcm4hdoftyk26gy-0lu-script.googleusercontent.com';
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(language = 'German') {
  const ui = new Map(), events = new Map(), sent = [], calls = [];
  let user = {id:'user-1',language:'German',email:'test@example.test'}, revision = 1;
  const auth = {id:'user-1',token:'internal-test-value'};
  let tick, channel, socket, pauseDictionary;
  const win = {
    location:{origin:'https://sdeditor.pages.dev',hash:'#' + new URLSearchParams({nonce,language})},
    opener:{closed:false,postMessage:(message,target) => sent.push({message,target})},
    addEventListener:(event,fn) => events.set(event,fn),
    setInterval:fn => { tick = fn; return 1; },clearInterval(){},setTimeout(){return 2;},clearTimeout(){},
    BroadcastChannel:class {constructor(){channel = this;} close(){}},
    WebSocket:class {constructor(){socket=this;} close(){this.onclose?.();} send(){}}
  };
  win.top = win;
  const doc = {getElementById:id => {
    if (!ui.has(id)) ui.set(id,{hidden:true,addEventListener(event,fn){this[event]=fn;}});
    return ui.get(id);
  }};
  const fetch = async (url,options) => {
    calls.push(url);
    assert.equal(new URL(url).origin,'https://sdeditor-api.poemaid.com');
    assert.equal(options.headers.Authorization,'Bearer ' + auth.token);
    let data;
    if (url.endsWith('/me')) data = {user,expiresAt:Date.now()+100000, sync:{language:user.language,dictionaryRevision:revision}};
    else if (url.endsWith('/sync/ticket')) data = {ticket:'A'.repeat(43),sync:{language:user.canAccessAllLanguages ? JSON.parse(options.body).language : user.language}};
    else {
      if (pauseDictionary) await pauseDictionary;
      data = {revision,entries:[{_id:'a',find:'Spear',replace:'Speer',alts:[],tlnote:'a note',private:'excluded'}],token:'never-send'};
    }
    return {ok:true,json:async()=>data};
  };
  start(win,doc,{readSignIn:async()=>auth,fetch});
  const tell = (type='hello',other={}) => events.get('message')({origin,source:win.opener,
    data:{nonce,language,type:'sde-sheets:'+type},...other});
  return {ui,win,doc,calls,sent,tell, tick:()=>tick(), revoke:()=>channel.onmessage({data:'account-changed'}),
    update:lang=>{revision++;socket.onmessage({data:JSON.stringify({type:'sync_changed',sync:{language:lang,dictionaryRevision:revision}})});},
    setUser:value=>{user=value;}, pause:value=>{pauseDictionary=value;},lang:language};
}
test('restricts to verified senders and requires consent before releasing a dictionary',async()=>{
  assert.equal(trustedSender('http://127.0.0.1:4178','https://sdeditor.pages.dev'),false);
  assert.equal(trustedSender('http://127.0.0.1:4178','http://127.0.0.1:3333'),true);
  const f = fixture();
  f.tell('hello',{origin:'https://other-script.googleusercontent.com'});
  f.tell('hello',{source:{}});
  f.tell('hello',{data:{nonce:'incorrect',language:'German',type:'sde-sheets:hello'}});
  await flush(); assert.equal(f.calls.length,0);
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
