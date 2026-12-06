/* A first-party, read-only window for the Patch translator Editor add-on. */
(() => {
  'use strict';
  const API = 'https://sdeditor-api.poemaid.com';
  const prefix = 'sde-sheets:';
  const addOnOrigins = new Set([
    'https://n-jrjzcxbj6guwliulwj5ff2x4dcm4hdoftyk26gy-0lu-script.googleusercontent.com',
    'https://n-j63kz7krgrmsn3k22pxwg5y4q7iqetw5mquwjoy-0lu-script.googleusercontent.com'
  ]);
  const languages = new Set(['French','German','Japanese','Korean','Polish','Portuguese','Brazilian Portuguese',
    'Russian','Simplified Chinese','Spanish','Thai','Traditional Chinese','Turkish']);

  function trustedSender(origin, localOrigin) {
    return addOnOrigins.has(origin) || (localOrigin === 'http://127.0.0.1:3333' && origin === 'http://127.0.0.1:4178');
  }
  function dictionaryEntries(entries) {
    if (!Array.isArray(entries)) throw Error('SDE returned an incomplete dictionary.');
    const text = value => typeof value === 'string' ? value : '';
    const visible = item => item && typeof item === 'object' && !item.deleted && !item.disabled;
    const fields = item => ({_id:text(item._id),find:text(item.find),replace:text(item.replace)});
    return entries.filter(item => visible(item) && [undefined,'all','poe1','poe2'].includes(item.gameScope)).map(item => ({
      ...fields(item),tlnote:text(item.tlnote),gameScope:item.gameScope || 'all',
      alts:Array.isArray(item.alts) ? item.alts.filter(visible).map(fields) : []
    }));
  }
  // Read the existing sign-in without opening a new SDE database or running a migration.
  // The SDE editor owns this record and performs sign-in, sign-out and upgrades.
  function readSignIn() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('sdeditor');
      request.onupgradeneeded = () => { request.transaction.abort(); };
      request.onerror = () => request.error?.name === 'AbortError' ? resolve(null) : reject(Error('Open SDE to finish signing in.'));
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('kv')) { db.close(); resolve(null); return; }
        const tx = db.transaction('kv', 'readonly');
        const row = tx.objectStore('kv').get('hybrid_v1');
        tx.oncomplete = () => {
          db.close();
          const state = row.result?.value;
          const auth = state?.auth;
          resolve(auth?.token && auth.user?.id && state.activeProfile === auth.user.id
            ? {token:auth.token, id:auth.user.id} : null);
        };
        tx.onabort = tx.onerror = () => { db.close(); reject(Error('Could not read your SDE sign-in.')); };
      };
    });
  }

  function start(win, doc, options = {}) {
    const params = new URLSearchParams(win.location.hash.slice(1));
    const nonce = params.get('nonce'), language = params.get('language');
    if (win !== win.top || !win.opener || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(nonce || '') || !languages.has(language)) return;
    const opener = win.opener;
    const apiLanguage = language === 'Brazilian Portuguese' ? 'Portuguese' : language;
    const lookupSignIn = options.readSignIn || readSignIn;
    const sendFetch = options.fetch || win.fetch.bind(win);
    const el = id => doc.getElementById(id);
    let peer = '', epoch = 0, session = null, consent = false, knownRevision = null, busy = false, scheduled = false;
    let socket = null, socketRevision = null, lastSocketEvent = 0, lastSnapshotCheck = 0, retrySocketAfter = 0;
    let stopped = false, deadline = null, expiresAt = 0, expiryTimer = null;
    function post(type, payload) {
      if (!peer || opener.closed) return;
      opener.postMessage({type:prefix + type,nonce,language,...payload},peer);
    }
    function paint(message, {allow=false,signin=false,disconnect=false} = {}) {
      el('status').textContent = message;
      el('allow').hidden = !allow;
      el('signin').hidden = !signin;
      el('check').hidden = !signin;
      el('disconnect').hidden = !disconnect;
    }
    function reset() {
      epoch++;
      consent = false;
      knownRevision = null;
      session = null;
      el('account').textContent = '';
      el('permission').hidden = true;
      if (socket) { const previous = socket; socket = null; previous.close(); }
      socketRevision = null;
      lastSnapshotCheck = 0;
      retrySocketAfter = 0;
      win.clearTimeout(expiryTimer);
      expiresAt = 0;
    }
    function stop() {
      if (stopped) return;
      post('status',{state:'disconnected'});
      stopped = true;
      reset();
      win.clearInterval(timer);
      win.clearTimeout(deadline);
      accountChannel?.close();
      paint('Disconnected. To reconnect, use the button in Patch translator.');
    }
    async function request(path, auth, method = 'GET', body) {
      const response = await sendFetch(API + path,{method,cache:'no-store',credentials:'omit',redirect:'error',
        signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer ' + auth.token,'X-SDEditor-Dictionary-Version':'2',...(body ? {'Content-Type':'application/json'} : {})},
        ...(body ? {body:JSON.stringify(body)} : {})});
      if (!response.ok) {
        const message = response.status === 401 ? 'Your SDE session expired. Sign in again.' :
          response.status === 403 ? 'Your SDE account cannot read this language.' : 'Could not reach the SDE dictionary. Trying again.';
        throw Object.assign(Error(message),{status:response.status});
      }
      return response.json();
    }
    function current(generation) { return !stopped && generation === epoch; }
    async function openSocket(generation, auth, user) {
      if (socket || !win.WebSocket || Date.now() < retrySocketAfter) return;
      retrySocketAfter = Date.now() + 45000;
      const ticket = await request('/v1/sync/ticket',auth,'POST',user.canAccessAllLanguages ? {language:apiLanguage} : {});
      if (!current(generation) || !consent) return;
      if (ticket.sync?.language !== apiLanguage || !/^[A-Za-z0-9_-]{43}$/.test(ticket.ticket)) return;
      const live = new win.WebSocket('wss://sdeditor-api.poemaid.com/v1/collaboration/ws?ticket=' + encodeURIComponent(ticket.ticket));
      socket = live;
      lastSocketEvent = Date.now();
      live.onmessage = event => {
        if (socket !== live || !current(generation)) return;
        lastSocketEvent = Date.now();
        let data; try { data = JSON.parse(event.data); } catch { return; }
        if (!['sync_ready','sync_changed'].includes(data.type)) return;
        if (data.sync?.language !== apiLanguage || !Number.isSafeInteger(data.sync.dictionaryRevision)) { live.close(); return; }
        socketRevision = data.sync.dictionaryRevision;
        if (knownRevision !== socketRevision) void refresh();
      };
      live.onclose = () => { if (socket === live) { socket = null; socketRevision = null; void refresh(); } };
    }
    async function refresh() {
      if (stopped || !peer) return;
      if (opener.closed) { stop(); return; }
      if (busy) { scheduled = true; return; }
      busy = true;
      const generation = epoch;
      try {
        const auth = await lookupSignIn();
        if (!current(generation)) return;
        if (!auth || (session && (auth.id !== session.id || auth.token !== session.token))) {
          if (consent) post('status',{state:'error',message:'The SDE account changed or signed out. Reconnect to choose an account.'});
          reset();
          paint('Sign in to SDE, then check your sign-in here.',{signin:true});
          return;
        }
        const profile = await request('/v1/me',auth);
        if (!current(generation)) return;
        if (profile.user?.id !== auth.id || !(profile.user.canAccessAllLanguages || profile.user.language === apiLanguage))
          throw Object.assign(Error('Your SDE account cannot read the ' + language + ' dictionary.'),{status:403});
        if (!Number.isFinite(profile.expiresAt) || profile.expiresAt <= Date.now()) throw Object.assign(Error('Your SDE session expired. Sign in again.'),{status:401});
        if (expiresAt !== profile.expiresAt) {
          win.clearTimeout(expiryTimer);
          expiresAt = profile.expiresAt;
          expiryTimer = win.setTimeout(() => {
            if (!current(generation)) return;
            if (Date.now() < expiresAt) { expiresAt = 0; void refresh(); return; }
            post('status',{state:'error',message:'Your SDE session expired. Sign in again.'});
            reset(); paint('Your SDE session expired. Sign in again.',{signin:true});
          },Math.min(2147483647,expiresAt - Date.now()));
        }
        session = auth;
        el('account').textContent = profile.user.email || profile.user.name || 'Signed in to SDE';
        el('permission').hidden = false;
        el('permission').textContent = 'Patch translator can read the ' + language + ' dictionary, including its alternates and translator notes, while this window is open.';
        if (!consent) { paint('Allow this Sheets sidebar to use your dictionary?',{allow:true}); return; }
        // A closed or unavailable socket falls back to polling. /me includes
        // revisions for the assigned language only, so a manager viewing another
        // language uses a fresh dictionary when no usable socket hint exists.
        try { await openSocket(generation,auth,profile.user); } catch (error) {
          if (error.status === 401 || error.status === 403) throw error;
        }
        if (!current(generation)) return;
        const revision = profile.sync?.language === apiLanguage ? profile.sync.dictionaryRevision : socketRevision;
        const auditOtherLanguage = profile.sync?.language !== apiLanguage && Date.now() - lastSnapshotCheck >= 180000;
        if (knownRevision === null || knownRevision !== revision || auditOtherLanguage) {
          const dictionary = await request('/v1/dictionaries/' + encodeURIComponent(apiLanguage),auth);
          if (!current(generation)) return;
          if (!Number.isSafeInteger(dictionary.revision) || dictionary.revision < 0) throw Error('SDE returned an invalid revision.');
          if (dictionary.revision !== knownRevision) {
            const liveAccount = await lookupSignIn();
            if (!current(generation)) return;
            if (liveAccount?.id !== auth.id || liveAccount.token !== auth.token)
              throw Object.assign(Error('Your SDE sign-in changed. Reconnect to choose an account.'),{status:401});
            post('dictionary',{revision:dictionary.revision,entries:dictionaryEntries(dictionary.entries)});
            knownRevision = dictionary.revision;
          }
          lastSnapshotCheck = Date.now();
        }
        paint('Connected. You can return to the patch notes and leave this window open.',{disconnect:true});
        post('status',{state:'connected'});
      } catch (error) {
        if (!current(generation)) return;
        if (error.status === 401 || error.status === 403) {
          post('status',{state:'error',message:error.message});
          reset();
          paint(error.message,{signin:true});
        } else {
          const message = 'Could not check the SDE dictionary. The connection will retry.';
          post('status',{state:'retrying',message});
          paint(message,{signin:!consent,disconnect:consent});
        }
      } finally {
        busy = false;
        if (scheduled) { scheduled = false; void refresh(); }
      }
    }
    win.addEventListener('message',event => {
      if (stopped || event.source !== opener || !trustedSender(event.origin,win.location.origin) ||
          event.data?.nonce !== nonce || event.data.language !== language || (peer && peer !== event.origin)) return;
      if (event.data.type === prefix + 'disconnect' && peer) { stop(); return; }
      if (event.data.type !== prefix + 'hello') return;
      if (!peer) { peer = event.origin; win.clearTimeout(deadline); void refresh(); }
      post('status',{state:consent && knownRevision !== null ? 'connected' : 'ready'});
    });
    el('allow').addEventListener('click',() => {
      if (!peer || !session || stopped || consent) return;
      consent = true;
      paint('Connecting to the ' + language + ' dictionary…',{disconnect:true});
      void refresh();
    });
    el('check').addEventListener('click',() => void refresh());
    el('disconnect').addEventListener('click',stop);
    const accountChannel = win.BroadcastChannel ? new win.BroadcastChannel('sdeditor-cloud-account') : null;
    if (accountChannel) accountChannel.onmessage = event => {
      if (event.data !== 'account-changed' || stopped || !peer) return;
      if (consent) post('status',{state:'error',message:'The SDE account changed. Reconnect to choose an account.'});
      reset(); void refresh();
    };
    win.addEventListener('pagehide',stop);
    win.addEventListener('focus',() => void refresh());
    const timer = win.setInterval(() => {
      if (!peer) return;
      if (socket && Date.now() - lastSocketEvent > 50000) socket.close();
      else if (socket?.readyState === 1) socket.send(JSON.stringify({type:'heartbeat'}));
      void refresh();
    },20000);
    deadline = win.setTimeout(() => {
      if (!peer) { stop(); paint('This window could not verify the rehearsal add-on. Open the connection again from its Global settings.'); }
    },30000);
  }
  if (typeof module === 'object' && module.exports) module.exports = {start,trustedSender,dictionaryEntries};
  else start(window,document);
})();
