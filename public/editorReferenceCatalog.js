/* Read-only reference groups for the selected release. Preparation never activates
 * a workspace or joins a room. SD originals prepared here are kept in a bounded
 * session cache; they need preparation again after a reload. ClientText uses its
 * existing verified original cache, without publishing or staging translations. */
(function (root, factory) {
  const api = factory(root, typeof module === 'object' && module.exports ? require('./clientTextCodec.js') : null);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EditorReferenceCatalog = api;
})(typeof window === 'object' ? window : globalThis, function (root, Codec) {
  'use strict';
  const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const mode = group => group?.contentMode === 'clienttext' ? 'clienttext' : 'statdescription';
  const label = group => group.name || group.label || (mode(group) === 'clienttext'
    ? 'ClientText' + (group.language ? ' · ' + group.language : '') : 'StatDescription');
  const abort = () => Object.assign(new Error('Reference preparation was cancelled or its context changed.'), { name: 'AbortError', stale: true });
  const scopeKey = scope => JSON.stringify([scope?.accountId || 'guest', scope?.game || '', scope?.branchId || 'default', scope?.versionId || '', scope?.groupId || '', scope?.sourceHash || '', scope?.language || '']);
  const preparedKey = scope => scopeKey({ ...scope, sourceHash: '' });
  function sessionFor(host) {
    if (typeof host.editorLookupSession === 'function') return host.editorLookupSession();
    const ct = !!host.ctActive;
    const scope = ct ? host.ctWorkspace?.scope || {} : host.managedWorkspaceScope?.() || {
      accountId: host.cloudProfileId || host.cloudUser?.id || 'guest', game: host.gameVersion || '',
      branchId: host.branchId || 'default', sourceHash: host.sourceIdentity || '' };
    return { mode: ct ? 'clienttext' : 'statdescription', scope, language: host.lang || scope.language || '',
      unitId: ct ? host.ctSelection : host.editorCurrentEditingDesc?.filepath,
      toolsVisible: ct ? !!host.ctCurrentUnit : !!(host.editorToolsVisible ?? host.editorSessionActive ?? host.editorVisible),
      tool: ct ? host.ctTool : host.sideTab, group: host.activeContentGroup,
      version: ct ? host.ctWorkspace?.metadata?.version : host.managedActiveVersion };
  }
  function contextKey(host, session = sessionFor(host)) {
    return JSON.stringify([scopeKey(session.scope), session.mode, session.language,
      session.version?.id || '', session.group?.id || '', host.cloudUser?.id || '',
      host.cloudUser?.assignmentVersion, host.cloudUser?.role, host.cloudUser?.language,
      !!host.cloudCanAccessAllLanguages, session.generation ?? session.scope?.generation ?? 0,
      host.cloudSignedIn, host.cloudProfileId, host.gameVersion, host.branchId, host.managedCatalogAccess]);
  }
  function groupsFor(host, session) {
    const versionId = session.version?.id || session.scope?.versionId;
    // A standalone/local SD import has no named release catalog.
    if (!versionId || String(versionId).startsWith('local:')) return [];
    const details = [host.managedActiveDetails, host.managedSelectedDetails, host.managedVersionDetails]
      .find(value => value?.version?.id === versionId);
    const supplied = details?.contentGroups || session.version?.contentGroups || [];
    const groups = new Map(supplied.filter(group => group?.id && group.versionId === versionId).map(group => [group.id, group]));
    if (session.group?.id) groups.set(session.group.id, session.group);
    return [...groups.values()].filter(group => {
      if (!host.cloudSignedIn || host.cloudCanAccessAllLanguages) return true;
      const language = host.cloudUser?.language;
      if (!language) return group.id === session.group?.id;
      return mode(group) === 'clienttext' ? group.language === language
        : !group.teams?.length || group.teams.some(team => team.language === language);
    });
  }
  function groupScope(session, group, language) {
    const descriptor = group.assets?.find(asset => asset.role === 'source')?.descriptor;
    return { accountId: session.scope?.accountId || 'guest', game: session.scope?.game || session.version?.game,
      branchId: session.scope?.branchId || session.version?.branchId || 'default',
      versionId: session.version?.id || session.scope?.versionId, groupId: group.id, language,
      ...(mode(group) === 'statdescription' ? { contentMode: 'statdescription', sourceHash: descriptor?.baselineId || group.sourceHash || (group.id === session.group?.id ? session.scope?.sourceHash : '') } : {}) };
  }
  function allowsLanguage(host, group, language) {
    if (host.cloudSignedIn && !host.cloudCanAccessAllLanguages && language !== host.cloudUser?.language) return false;
    return mode(group) === 'clienttext' ? group.language === language
      : !group.teams?.length || group.teams.some(team => team.language === language);
  }
  function canBrowse(host, session, language) {
    const scope = session.scope || {};
    if (session.mode !== 'clienttext') return true;
    if (String(scope.groupId).startsWith('local:test:')) {
      const profile = host.cloudProfileId || host.cloudUser?.id || 'guest';
      return profile === scope.accountId && host.gameVersion === scope.game
        && (host.branchId || 'default') === (scope.branchId || 'default') && language === scope.language;
    }
    return !!root.ClientTextReferences?.teamAccess(host, { ...scope, language });
  }
  function sameSaved(left, right, language) {
    const a = left?.descs || [], b = right?.descs || [];
    return a.length === b.length && a.every((desc, index) => {
      const other = b[index], x = desc?.translations?.[language], y = other?.translations?.[language];
      return desc?.filepath === other?.filepath && (x === y || Array.isArray(x) && Array.isArray(y)
        && x.length === y.length && x.every((line, i) => line === y[i]));
    });
  }
  function activeSource(host, session, language) {
    const group = session.group || {}, scope = { ...session.scope, language };
    if (session.mode === 'clienttext') {
      if (language !== session.language) return null;
      return { mode: 'clienttext', scope, groupId: group.id || scope.groupId || '', groupLabel: label({ ...group, contentMode: 'clienttext' }),
        language, units: host.ctUnits || [], saved: host.ctSaved || {},
        contextReferences: root.ContentAdapters?.clienttext?.cachedContextReferenceIndex?.(host.ctUnits) };
    }
    return { mode: 'statdescription', scope, groupId: group.id || scope.groupId || '', groupLabel: label(group),
      language, descs: host.descs || [], workspace: host.localDescs };
  }
  function create(host) {
    let retainedContext = '', prepared = new Map(), generation = 0;
    const verified = new WeakMap();
    function validate(source) {
      if (source.mode !== 'clienttext') return;
      const codec = Codec || root.ClientTextCodec;
      if (!codec?.assertGame) throw new Error('ClientText workbook validation is unavailable. Reload the editor.');
      if (verified.has(source.units) && verified.get(source.units) === source.scope.game) return;
      codec.assertGame({ units: source.units }, source.scope.game);
      verified.set(source.units, source.scope.game);
    }
    async function load(session, language, options = {}) {
      const key = contextKey(host, session), client = host._cloud;
      const matches = () => !options.signal?.aborted && key === contextKey(host) && (!options.current || options.current());
      if (!matches()) throw abort();
      if (retainedContext !== key) { prepared.clear(); retainedContext = key; generation++; }
      const captured = generation;
      const current = () => captured === generation && matches();
      const check = () => { if (!current()) throw abort(); };
      check();
      if (session.version && (session.version.game && session.version.game !== session.scope?.game
        || (session.version.branchId || 'default') !== (session.scope?.branchId || 'default')))
        throw new Error('Reference groups belong to another game or branch.');
      // The SD editor and its other consumers retain their mixed catalog.
      // ClientText Lookup selects a single group *before* any storage reads.
      const single = session.mode === 'clienttext' && options.singleGroup !== undefined;
      if (single && !canBrowse(host, session, language)) throw new Error('This workbook is unavailable to the selected account or language.');
      const groups = groupsFor(host, session), sources = [], missing = [], errors = [];
      const activeId = session.group?.id || session.scope?.groupId || '';
      const selected = options.singleGroup || activeId;
      const active = single && selected !== activeId ? null : activeSource(host, session, language);
      if (single && selected !== activeId && !groups.some(group => group.id === selected && allowsLanguage(host, group, language)))
        throw new Error('This reference group is unavailable for the selected release and language.');
      if (active && (!host.cloudSignedIn || host.cloudCanAccessAllLanguages || language === host.cloudUser?.language || !groups.length)) {
        try { validate(active); sources.push(active); }
        catch (error) { missing.push({ id: active.groupId, label: active.groupLabel, mode: active.mode }); errors.push(active.groupLabel + ': ' + error.message); }
      }
      for (const candidate of groups) {
        if (single && (candidate.id !== selected || candidate.id === activeId)) continue;
        if (!allowsLanguage(host, candidate, language)) continue;
        if (active && candidate.id === active.groupId) continue;
        let group = candidate, scope = groupScope(session, group, language), cached;
        try {
          if (mode(group) === 'clienttext') {
            let metadata = await host._ctStore?.getMetadata(scope, { guard: current }); check();
            if (single && metadata?.state !== 'ready' && options.prepare) {
              if (!host.managedOnlineAvailable || !host.ctPrepareLookupGroup)
                throw new Error('Connect to prepare this ClientText reference.');
              await host.ctPrepareLookupGroup({ version: copy(session.version), group: copy(group), scope, signal: options.signal, current });
              check();
              metadata = await host._ctStore.getMetadata(scope, { guard: current }); check();
              if (metadata?.state !== 'ready') throw new Error('This workbook is not ready. Prepare it again.');
            }
            if (single && metadata?.state === 'ready') {
              if (['accountId','game','branchId','versionId','groupId','language'].some(name => metadata[name] !== scope[name])
                || !root.ClientTextReferences.matchesOriginal(metadata, group))
                throw new Error('The cached original does not match this workbook. Reopen the group to check its original.');
              // Lookup streams a compact index only after the first query.
              // Never touch getUnits/getSaved or the whole-workbook LRU here.
              cached = { mode: 'clienttext', scope, groupId: group.id, groupLabel: label(group), language,
                scan: true, revision: JSON.stringify([metadata.signature, metadata.sequence || 0, metadata.lookupRevision || 0]) };
            } else if (metadata?.state === 'ready') {
              const retained = prepared.get(preparedKey(scope));
              const original = metadata.signature && retained?.mode === 'clienttext'
                && retained.originalSignature === metadata.signature ? retained.units : null;
              const [units, saved] = await Promise.all([original || host._ctStore.getUnits(scope, { guard: current }), host._ctStore.getSaved(scope, { guard: current })]); check();
              cached = { mode: 'clienttext', scope, groupId: group.id, groupLabel: label(group), language, units, saved,
                ...(metadata.signature ? { originalSignature: metadata.signature } : {}),
                ...(original ? { contextReferences: retained.contextReferences } : {}) };
            }
          } else if (single && prepared.has(preparedKey(scope))) {
            const retained = prepared.get(preparedKey(scope));
            if (!scope.sourceHash || scope.sourceHash === retained.scope.sourceHash) {
              const workspace = await root.OfflineStore?.getVersionWorkspace(retained.scope, language); check();
              cached = sameSaved(retained.workspace, workspace, language) ? retained : { ...retained, workspace };
            } else prepared.delete(preparedKey(scope));
          }
          if (mode(group) === 'statdescription' && !cached && scope.sourceHash) {
            const descs = await root.OfflineStore?.getVersionSource(scope); check();
            if (descs?.length) {
              const workspace = await root.OfflineStore?.getVersionWorkspace(scope, language); check();
              cached = { mode: 'statdescription', scope, groupId: group.id, groupLabel: label(group), language, descs, workspace };
            }
          }
          if (!cached) {
            const retained = prepared.get(preparedKey(scope));
            if (retained?.mode === 'statdescription') {
              // Another tab may commit a sibling translation while its original
              // exists only in this session. Refresh Saved overlays on each read.
              const workspace = await root.OfflineStore?.getVersionWorkspace(retained.scope, language); check();
              cached = { ...retained, workspace };
            }
          }
          if (!cached && options.prepare && !(single && mode(group) === 'clienttext')) {
            if (!host.managedOnlineAvailable || !client?.request) throw new Error('Connect to prepare the missing reference originals.');
            const response = await client.request('/v1/content-groups/' + encodeURIComponent(group.id), { signal: options.signal }); check();
            const full = response.group || response.contentGroup;
            const version = response.version || full?.version;
            if (full?.id !== group.id || full.versionId !== scope.versionId || mode(full) !== mode(group)
              || version && (version.id !== scope.versionId || version.game !== scope.game || (version.branchId || 'default') !== scope.branchId)
              || mode(full) === 'clienttext' && full.language !== language) throw new Error('The reference group does not match the selected release and language.');
            group = full; scope = groupScope(session, full, language);
            if (mode(group) === 'clienttext') {
              // Vue binds Options API methods to the editor. Calling that bound
              // method with .call(facade) would still publish root progress.
              const cacheGroup = root.ClientTextUI?.mixin?.methods?.ctCacheGroup || host.ctCacheGroup;
              if (!cacheGroup || !host._ctWorker || !host._ctStore) throw new Error('Workbook preparation is unavailable.');
              // Reuse original verification without touching the editor's busy,
              // progress, selection, activation pointer or collaboration state.
              const facade = { _cloud: client, _ctStore: host._ctStore, _ctWorker: host._ctWorker,
                ctReport: progress => { check(); options.onProgress?.(progress); },
                ctInitializationStep: async (_name, callback) => callback(progress => { check(); options.onProgress?.(progress); }) };
              await cacheGroup.call(facade, copy(session.version), group, scope, { signal: options.signal, current }); check();
              const [metadata, units, saved] = await Promise.all([host._ctStore.getMetadata(scope, { guard: current }),
                host._ctStore.getUnits(scope, { guard: current }), host._ctStore.getSaved(scope, { guard: current })]); check();
              cached = { mode: 'clienttext', scope, groupId: group.id, groupLabel: label(group), language, units, saved,
                ...(metadata?.signature ? { originalSignature: metadata.signature } : {}) };
            } else {
              const archive = group.assets?.find(asset => asset.role === 'source')?.descriptor;
              if (!archive || !root.ManagedCollectionExports?.parseOriginal || !root.JSZip) throw new Error('StatDescription reference preparation is unavailable.');
              options.onProgress?.({ phase: 'Preparing reference original', workbook: label(group) });
              const blob = await client.request('/v1/content-groups/' + encodeURIComponent(group.id) + '/assets/source/original', { responseType: 'blob', timeout: 120000, signal: options.signal }); check();
              const descs = await root.ManagedCollectionExports.parseOriginal(blob, archive, language, root.JSZip, { current }); check();
              const workspace = await root.OfflineStore?.getVersionWorkspace(scope, language); check();
              cached = { mode: 'statdescription', scope, groupId: group.id, groupLabel: label(group), language, descs, workspace };
              prepared.set(preparedKey(scope), cached);
            }
          }
          if (cached) {
            if (!cached.scan) validate(cached);
            if (single && cached.mode === 'statdescription') prepared.set(preparedKey(cached.scope), cached);
            sources.push(cached);
          }
          else missing.push({ id: group.id, label: label(group), mode: mode(group) });
        } catch (error) {
          check();
          // Drop only the derived session index. The original cached workbook,
          // Saved values and history remain available for explicit recovery.
          prepared.delete(preparedKey(scope));
          missing.push({ id: group.id, label: label(group), mode: mode(group) });
          errors.push(label(group) + ': ' + error.message);
        }
      }
      check();
      // Build references before publishing catalog sources. Rendering and saved
      // overlay refreshes only consume this prepared, immutable-unit index.
      const adapter = root.ContentAdapters?.clienttext;
      for (const source of sources) {
        if (source.mode !== 'clienttext' || source.scan || !adapter?.contextReferenceIndex) continue;
        source.contextReferences ??= adapter.cachedContextReferenceIndex?.(source.units);
        if (!source.contextReferences) {
          source.contextReferences = await adapter.contextReferenceIndex(source.units, { guard: current });
          check();
        }
        if (source.originalSignature) prepared.set(preparedKey(source.scope), source);
      }
      check();
      return { sources, groups: groups.map(group => ({ id: group.id, label: label(group), mode: mode(group) })), missing, errors };
    }
    return { load, dispose() { generation++; prepared.clear(); retainedContext = ''; } };
  }
  return { create, sessionFor, contextKey, scopeKey, groupsFor, groupScope, activeSource, allowsLanguage, canBrowse, label };
});
