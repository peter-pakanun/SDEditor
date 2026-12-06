/* A first-party, read-only window for the Patch translator Editor add-on. */
(() => {
  'use strict';
  const API = 'https://sdeditor-api.poemaid.com';
  const prefix = 'sde-sheets:';
  const grantsPath = '/v1/integrations/sheets-dictionary/grants';
  const persistentCapability = 'persistent-dictionary-v1';
  const grantIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const grantTokenPattern = /^sde_dict_[A-Za-z0-9_-]{43}$/;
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

  function resolveApi(win) {
    const origin = win.location.origin;
    const localApi = origin === 'http://127.0.0.1:3333' && new URLSearchParams(win.location.search).get('api') === 'local';
    return localApi ? 'http://127.0.0.1:3334' : API;
  }

  async function request(sendFetch, url, auth, method = 'GET', body) {
    const response = await sendFetch(url,{method,cache:'no-store',credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(15000), keepalive:method === 'DELETE',
      headers:{Authorization:'Bearer ' + auth.token,'X-SDEditor-Dictionary-Version':'2',...(body ? {'Content-Type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {})});
    if (!response.ok) {
      const message = response.status === 401 ? 'Your SDE session expired. Sign in again.' :
        response.status === 403 ? 'Your SDE account cannot access this dictionary.' :
          'Could not reach SDE. Try again.';
      throw Object.assign(Error(message),{status:response.status});
    }
    return response.status === 204 ? null : response.json();
  }

  function startManagement(win, doc, lookupSignIn, apiRequest) {
    const el = id => doc.getElementById(id);
    const list = el('grants');
    const refreshButton = el('refreshGrants');
    let generation = 0;

    function render(grants, userId) {
      for (const grant of grants) {
        if (!grantIdPattern.test(grant?.id || '') || !languages.has(grant.language)) continue;
        const row = doc.createElement('li');
        const label = doc.createElement('span');
        const date = new Date(grant.createdAt);
        const connected = Number.isFinite(date.getTime()) ? ' · Connected ' + date.toLocaleString() : '';
        label.textContent = grant.language + ' dictionary' + connected;
        const revoke = doc.createElement('button');
        revoke.type = 'button';
        revoke.textContent = 'Revoke';
        revoke.setAttribute('aria-label', 'Revoke ' + label.textContent);
        revoke.addEventListener('click', () => void refresh({id:grant.id, userId}));
        row.append(label, revoke);
        list.append(row);
      }
    }

    async function refresh(revocation) {
      const attempt = ++generation;
      list.replaceChildren();
      el('account').textContent = '';
      el('signin').hidden = true;
      refreshButton.disabled = true;
      const status = el('status');
      status.textContent = revocation ? 'Revoking dictionary permission…' : 'Loading dictionary permissions…';
      try {
        const auth = await lookupSignIn();
        if (attempt !== generation) return;
        if (!auth) { status.textContent = 'Sign in to SDE to manage dictionary permissions.'; el('signin').hidden = false; return; }
        if (revocation && auth.id !== revocation.userId) throw Error('Your SDE account changed. Open its permissions to try again.');
        if (revocation) await apiRequest(grantsPath + '/' + revocation.id, auth, 'DELETE');
        const [profile, result] = await Promise.all([
          apiRequest('/v1/me', auth), apiRequest(grantsPath, auth)
        ]);
        const active = await lookupSignIn();
        if (attempt !== generation) return;
        if (active?.id !== auth.id || active.token !== auth.token) return void refresh();
        if (profile.user?.id !== auth.id) throw Error('Could not verify your SDE account.');
        if (!Array.isArray(result?.grants)) throw Error('SDE returned an incomplete list of permissions.');
        el('account').textContent = profile.user.email || profile.user.name || 'Signed in to SDE';
        render(result.grants, auth.id);
        status.textContent = revocation ? 'Dictionary permission revoked.' :
          list.childElementCount ? 'Revoke a connection to stop its next sync.' : 'No active dictionary permissions.';
      } catch (error) {
        if (attempt !== generation) return;
        status.textContent = error.status === 404 ?
          'Automatic dictionary permissions are unavailable on this server.' : error.message;
        el('signin').hidden = error.status !== 401;
      } finally {
        if (attempt === generation) refreshButton.disabled = false;
      }
    }

    el('pageTitle').textContent = 'Sheets dictionary permissions';
    el('management').hidden = false;
    refreshButton.addEventListener('click', () => void refresh());
    win.addEventListener('focus', () => { if (!refreshButton.disabled) void refresh(); });
    const accountChannel = win.BroadcastChannel ? new win.BroadcastChannel('sdeditor-cloud-account') : null;
    if (accountChannel) accountChannel.onmessage = event => {
      if (event.data === 'account-changed') void refresh();
    };
    win.addEventListener('pagehide', () => { generation++; accountChannel?.close(); });
    void refresh();
  }

  function start(win, doc, options = {}) {
    if (win !== win.top) return;
    const lookupSignIn = options.readSignIn || readSignIn;
    const api = resolveApi(win);
    const sendFetch = options.fetch || win.fetch.bind(win);
    const apiRequest = (path, auth, method, body) => request(sendFetch, api + path, auth, method, body);
    if (!win.opener) {
      startManagement(win, doc, lookupSignIn, apiRequest);
      return;
    }
    const params = new URLSearchParams(win.location.hash.slice(1));
    const nonce = params.get('nonce'), language = params.get('language');
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(nonce || '') || !languages.has(language)) return;
    const opener = win.opener;
    const apiLanguage = language === 'Brazilian Portuguese' ? 'Portuguese' : language;
    const el = id => doc.getElementById(id);
    let peer = '', epoch = 0, session = null, consent = false, knownRevision = null, busy = false, scheduled = false;
    let socket = null, socketRevision = null, lastSocketEvent = 0, lastSnapshotCheck = 0, retrySocketAfter = 0;
    let stopped = false, deadline = null, expiresAt = 0, expiryTimer = null;
    let persistent = false, legacyFallback = false, handoff = null, handoffTimer = null;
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
      win.clearTimeout(handoffTimer);
      if (handoff) {
        const undelivered = handoff;
        handoff = null;
        void revoke(undelivered.id, undelivered.auth);
      }
      expiresAt = 0;
    }
    function stop(notify = true) {
      if (stopped) return;
      if (notify) post('status',{state:'disconnected'});
      stopped = true;
      reset();
      win.clearInterval(timer);
      win.clearTimeout(deadline);
      accountChannel?.close();
      paint('Disconnected. To reconnect, use the button in Patch translator.');
    }
    async function revoke(id, auth) {
      try { await apiRequest(grantsPath + '/' + id, auth, 'DELETE'); }
      catch { /* The account owner can revoke it on the permissions page if this window is closing. */ }
    }
    function current(generation) { return !stopped && generation === epoch; }
    async function offerGrant(generation, auth) {
      const result = await apiRequest(grantsPath, auth, 'POST', {language:apiLanguage,origin:peer});
      const {grant,token} = result || {};
      if (!grantIdPattern.test(grant?.id || '')) throw Error('SDE returned an invalid permission.');
      if (!current(generation) || opener.closed) { void revoke(grant.id, auth); return; }
      if (!grantTokenPattern.test(token || '') || grant.origin !== peer || grant.language !== apiLanguage) {
        void revoke(grant.id, auth);
        throw Error('SDE returned an invalid permission.');
      }
      let liveAccount;
      try { liveAccount = await lookupSignIn(); }
      catch (error) { void revoke(grant.id, auth); throw error; }
      if (!current(generation) || opener.closed) { void revoke(grant.id, auth); return; }
      if (liveAccount?.id !== auth.id || liveAccount.token !== auth.token) {
        void revoke(grant.id, auth);
        throw Object.assign(Error('Your SDE sign-in changed. Reconnect to choose an account.'),{status:401});
      }
      handoff = {id:grant.id, auth};
      paint('Waiting for the sidebar to save your permission…',{disconnect:true});
      handoffTimer = win.setTimeout(() => {
        if (!handoff) return;
        stop();
        paint('The sidebar did not confirm the permission. Reopen Connect to SDE to try again.');
      },30000);
      try { post('grant',{grantId:grant.id, token}); }
      catch (error) {
        handoff = null;
        win.clearTimeout(handoffTimer);
        void revoke(grant.id, auth);
        throw error;
      }
    }
    async function openSocket(generation, auth, user) {
      if (socket || !win.WebSocket || Date.now() < retrySocketAfter) return;
      retrySocketAfter = Date.now() + 45000;
      const ticket = await apiRequest('/v1/sync/ticket',auth,'POST',user.canAccessAllLanguages ? {language:apiLanguage} : {});
      if (!current(generation) || !consent) return;
      if (ticket.sync?.language !== apiLanguage || !/^[A-Za-z0-9_-]{43}$/.test(ticket.ticket)) return;
      const url = new URL('/v1/collaboration/ws', api);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('ticket', ticket.ticket);
      const live = new win.WebSocket(url.href);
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
      if (handoff) return;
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
        const profile = await apiRequest('/v1/me',auth);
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
        const permission = 'Patch translator can read the ' + language + ' dictionary, including its alternates and translator notes';
        el('permission').textContent = persistent ?
          permission + '. Sync continues in this browser after you close this window. You can revoke access in SDE.' :
          permission + ', while this window is open.';
        el('allow').textContent = persistent ? 'Allow automatic sync' : 'Connect dictionary';
        if (!consent) { paint('Allow this Sheets sidebar to use your dictionary?',{allow:true}); return; }
        if (persistent && !legacyFallback) {
          try { await offerGrant(generation, auth); return; }
          catch (error) {
            if (!current(generation)) return;
            if (![404,405,501].includes(error.status)) {
              if ([401,403].includes(error.status)) throw error;
              consent = false;
              paint('Could not create the permission. Check your connection and try again.',{allow:true});
              return;
            }
            legacyFallback = true;
            el('permission').textContent = permission + ', while this window is open.';
          }
        }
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
          const dictionary = await apiRequest('/v1/dictionaries/' + encodeURIComponent(apiLanguage),auth);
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
        paint(legacyFallback ?
          'Automatic sync is unavailable. Keep this window open for live updates.' :
          'Connected. You can return to the patch notes and leave this window open.',{disconnect:true});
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
      if (event.data.type === prefix + 'grant-saved' && handoff && event.data.grantId === handoff.id) {
        handoff = null;
        stop(false);
        paint('Automatic dictionary sync is connected. You can close this window.');
        win.close();
        return;
      }
      if (event.data.type !== prefix + 'hello') return;
      if (!peer) {
        peer = event.origin;
        persistent = event.data.capability === persistentCapability;
        win.clearTimeout(deadline);
        void refresh();
      }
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
