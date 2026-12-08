/* A first-party, read-only window for the Patch translator Editor add-on. */
(() => {
  'use strict';
  const API = 'https://sdeditor-api.poemaid.com';
  const prefix = 'sde-sheets:';
  const installationPath = '/integrations/sheets-dictionary/installation';
  const grantsPath = '/v1/integrations/sheets-dictionary/grants';
  const requestsPath = '/v1/integrations/sheets-dictionary/installations';
  const administrationPath = '/v1/admin/sheets-dictionary/installations';
  const persistentCapability = 'persistent-dictionary-v1';
  const grantIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const grantTokenPattern = /^sde_dict_[A-Za-z0-9_-]{43}$/;
  const sheetsSandboxOrigin = /^https:\/\/[a-z0-9][a-z0-9-]{0,55}-script\.googleusercontent\.com$/;
  const sheetIdPattern = /^[A-Za-z0-9_-]{1,200}$/;
  const sheetUrl = id => 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
  function sheetIdFromLink(value) {
    if (!value) return '';
    let link;
    try { link = new URL(value); } catch { throw Error('Enter a Google Sheets workbook link.'); }
    const id = /^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{1,200})(?:\/|$)/.exec(link.pathname)?.[1];
    if (link.origin !== 'https://docs.google.com' || link.username || link.password || !id) {
      throw Error('Enter a Google Sheets workbook link.');
    }
    return id;
  }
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
        response.status === 409 ? 'This installation changed. Refresh permissions and try again.' :
          'Could not reach SDE. Try again.';
      throw Object.assign(Error(message),{status:response.status});
    }
    return response.status === 204 ? null : response.json();
  }

  function startManagement(win, doc, lookupSignIn, apiRequest) {
    const el = id => doc.getElementById(id);
    const list = el('grants');
    const installations = el('installations');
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
    function renderInstallations(entries, userId) {
      for (const entry of entries) {
        if (!sheetsSandboxOrigin.test(entry?.origin || '') || !grantIdPattern.test(entry.id) ||
            !['pending','approved','denied'].includes(entry.status)) continue;
        const row = doc.createElement('li');
        const heading = doc.createElement('strong');
        heading.textContent = entry.sheetTitle || 'Workbook name unavailable';
        const details = doc.createElement('p');
        details.textContent = entry.origin + ' · ' + entry.status + ' · Requested by ' + entry.requester;
        row.append(heading, details);
        if (sheetIdPattern.test(entry.sheetId || '')) {
          const link = doc.createElement('a');
          link.href = sheetUrl(entry.sheetId);
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'Open Google Sheet';
          row.append(link);
        }
        const actions = doc.createElement('div');
        actions.className = 'actions';
        const approve = entry.status !== 'approved' ? 'Approve' : '';
        const deny = entry.status === 'pending' ? 'Deny' : entry.status === 'approved' ? 'Revoke installation' : '';
        for (const [label, decision] of [[approve,'approved'],[deny,'denied']]) {
          if (!label) continue;
          const button = doc.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.addEventListener('click', () => void refresh({installation:{id:entry.id,origin:entry.origin,
            expectedStatus:entry.status,status:decision},userId}));
          actions.append(button);
        }
        row.append(actions);
        installations.append(row);
      }
      if (!installations.childElementCount) {
        const empty = doc.createElement('li');
        empty.textContent = 'No installation requests.';
        installations.append(empty);
      }
    }

    async function refresh(action) {
      const attempt = ++generation;
      list.replaceChildren();
      installations.replaceChildren();
      el('installationManagement').hidden = true;
      el('account').textContent = '';
      el('signin').hidden = true;
      refreshButton.disabled = true;
      const status = el('status');
      status.textContent = action ? 'Updating permissions…' : 'Loading dictionary permissions…';
      try {
        const auth = await lookupSignIn();
        if (attempt !== generation) return;
        if (!auth) { status.textContent = 'Sign in to SDE to manage dictionary permissions.'; el('signin').hidden = false; return; }
        if (action && auth.id !== action.userId) throw Error('Your SDE account changed. Open its permissions to try again.');
        if (action?.installation) await apiRequest(administrationPath, auth, 'PUT', action.installation);
        else if (action) await apiRequest(grantsPath + '/' + action.id, auth, 'DELETE');
        const [profile, result] = await Promise.all([
          apiRequest('/v1/me', auth), apiRequest(grantsPath, auth)
        ]);
        let requests = null;
        if (profile.user?.id === auth.id && profile.user.isAdmin) {
          try { requests = await apiRequest(administrationPath, auth); }
          catch (error) { if (error.status !== 404) throw error; }
        }
        const active = await lookupSignIn();
        if (attempt !== generation) return;
        if (active?.id !== auth.id || active.token !== auth.token) return void refresh();
        if (profile.user?.id !== auth.id) throw Error('Could not verify your SDE account.');
        if (!Array.isArray(result?.grants)) throw Error('SDE returned an incomplete list of permissions.');
        el('account').textContent = profile.user.email || profile.user.name || 'Signed in to SDE';
        render(result.grants, auth.id);
        if (Array.isArray(requests?.installations)) {
          el('installationManagement').hidden = false;
          renderInstallations(requests.installations, auth.id);
        }
        status.textContent = action?.installation ? 'Installation approval updated.' : action ? 'Dictionary permission revoked.' :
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
    const el = id => doc.getElementById(id);
    const opener = win.opener;
    if (!win.location.hash && !opener) {
      startManagement(win, doc, lookupSignIn, apiRequest);
      return;
    }
    const params = new URLSearchParams(win.location.hash.slice(1));
    const nonce = params.get('nonce'), language = params.get('language');
    if (!opener || opener.closed || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(nonce || '') ||
        !languages.has(language)) {
      el('status').textContent = 'Open Settings → Global → Lookup sources → Connect to SDE from the sheet to start a new connection.';
      return;
    }
    const apiLanguage = language === 'Brazilian Portuguese' ? 'Portuguese' : language;
    let peer = '', epoch = 0, session = null, consent = false, knownRevision = null, busy = false, scheduled = false;
    let socket = null, socketRevision = null, lastSocketEvent = 0, lastSnapshotCheck = 0, retrySocketAfter = 0;
    let stopped = false, deadline = null, expiresAt = 0, expiryTimer = null;
    let persistent = false, legacyFallback = false, handoff = null, handoffTimer = null, registeredInstallation = false;
    let handshakeError = '';
    let checkingInstallation = false, candidate = null, requestingInstallation = false, requestStatus = '';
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
            if (registeredInstallation || ![404,405,501].includes(error.status)) {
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
    function acceptHello(origin, capability, registered = false) {
      if (stopped || opener.closed || (peer && peer !== origin)) return;
      if (!peer) {
        peer = origin;
        persistent = capability === persistentCapability;
        registeredInstallation = registered;
        el('installationForm').hidden = true;
        win.clearTimeout(deadline);
        void refresh();
      }
      post('status',{state:consent && knownRevision !== null ? 'connected' : 'ready'});
    }
    function showInstallationStatus() {
      const message = requestStatus === 'pending' ?
        'Approval requested. Check approval after your SDE administrator has reviewed the installation.' :
        requestStatus === 'denied' ? 'This installation is denied. Contact your SDE administrator.' :
        'This Sheets installation needs admin approval for dictionary sync.';
      paint(message);
    }
    async function verifyInstallation(request) {
      if (checkingInstallation || stopped || opener.closed || peer) return;
      const {origin, capability, workbook} = request;
      checkingInstallation = true;
      const url = new URL(installationPath, api);
      url.searchParams.set('origin', origin);
      try {
        const response = await sendFetch(url.href,{credentials:'omit',cache:'no-store',redirect:'error',
          signal:AbortSignal.timeout(5000)});
        if (stopped || peer) return;
        if (response.status === 204 && capability === persistentCapability) {
          acceptHello(origin, capability, true);
          return;
        }
        if (![204,403,404].includes(response.status)) throw Error('Could not check this installation.');
        if (!candidate) {
          candidate = request;
          win.clearTimeout(deadline);
          el('installationOrigin').textContent = origin;
          el('sheetTitle').value = typeof workbook?.title === 'string' ? workbook.title.slice(0,250) : '';
          el('sheetLink').value = typeof workbook?.id === 'string' && sheetIdPattern.test(workbook.id) ? sheetUrl(workbook.id) : '';
          opener.postMessage({type:prefix + 'status',nonce,language,state:'retrying',
            message:'Check the SDE window to complete installation approval.'},origin);
        }
        el('installationForm').hidden = response.status !== 403 || capability !== persistentCapability;
        if (capability !== persistentCapability) {
          paint('Update the Apps Script sidebar to use dictionary sync on this installation.');
        } else if (response.status === 404) {
          paint('This SDE server does not support installation approvals yet.');
        } else {
          showInstallationStatus();
        }
      } catch {
        if (stopped || peer) return;
        handshakeError = 'Could not check this Sheets installation with SDE. Open Connect to SDE again.';
        paint('Could not check this Sheets installation with SDE. The connection will retry.');
      } finally { checkingInstallation = false; }
    }
    async function requestInstallation(event) {
      event.preventDefault();
      if (!candidate || requestingInstallation || stopped || opener.closed || peer) return;
      const request = candidate;
      requestingInstallation = true;
      el('requestInstallation').disabled = true;
      try {
        const sheetId = sheetIdFromLink(el('sheetLink').value.trim());
        const auth = await lookupSignIn();
        if (stopped || opener.closed || peer) return;
        if (!auth) {
          paint('Sign in to SDE, then request approval here.',{signin:true});
          return;
        }
        const result = await apiRequest(requestsPath, auth, 'POST', {
          origin:request.origin, language:apiLanguage, sheetId, sheetTitle:el('sheetTitle').value.trim()
        });
        if (stopped || opener.closed || peer) return;
        requestStatus = result?.status;
        if (requestStatus === 'approved') void verifyInstallation(request);
        else showInstallationStatus();
      } catch (error) {
        if (!stopped && !peer) paint(error.message,{signin:error.status === 401});
      } finally {
        requestingInstallation = false;
        el('requestInstallation').disabled = false;
      }
    }
    paint('Waiting for the Patch translator sidebar…');
    win.addEventListener('message',event => {
      if (stopped || event.source !== opener || event.data?.nonce !== nonce ||
          event.data.language !== language || (peer && peer !== event.origin)) return;
      if (!peer && !trustedSender(event.origin,win.location.origin)) {
        if (!candidate && event.data.type === prefix + 'hello' && sheetsSandboxOrigin.test(event.origin)) {
          void verifyInstallation({origin:event.origin,capability:event.data.capability,workbook:event.data.workbook});
        }
        return;
      }
      if (event.data.type === prefix + 'disconnect' && peer) { stop(); return; }
      if (event.data.type === prefix + 'grant-saved' && handoff && event.data.grantId === handoff.id) {
        handoff = null;
        stop(false);
        paint('Automatic dictionary sync is connected. You can close this window.');
        win.close();
        return;
      }
      if (event.data.type === prefix + 'hello') acceptHello(event.origin, event.data.capability);
    });
    el('allow').addEventListener('click',() => {
      if (!peer || !session || stopped || consent) return;
      consent = true;
      paint('Connecting to the ' + language + ' dictionary…',{disconnect:true});
      void refresh();
    });
    el('installationForm').addEventListener('submit',requestInstallation);
    el('checkInstallation').addEventListener('click',() => { if (candidate) void verifyInstallation(candidate); });
    el('check').addEventListener('click',() => {
      if (peer) void refresh();
      else if (candidate) showInstallationStatus();
    });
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
      if (peer) return;
      stop();
      paint(handshakeError || 'The sidebar did not respond. Return to the sheet and open Connect to SDE again.');
    },30000);
  }
  if (typeof module === 'object' && module.exports) module.exports = {start,trustedSender,dictionaryEntries};
  else start(window,document);
})();
