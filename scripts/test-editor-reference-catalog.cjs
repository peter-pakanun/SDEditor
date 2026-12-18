const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const publicDir = path.join(__dirname, '..', 'public');
const plain = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const sd = (text = 'Blade damage', target = 'Saved blade') => ({ filepath: 'same.txt', translations: { English: [text], Thai: [target] }, stats: ['blade_damage'] });
const unit = (target = 'Original') => ({ id: '["normal","Sheet","same"]', role: 'normal', sheet: 'Sheet', recordId: 'same',
  developerNotes: 'Developer note', fields: [{ id: 'Text', name: 'Text', kind: 'text', source: 'Blade damage', target }] });
function harness(options = {}) {
  const window = { ClientTextCodec: require('../public/clientTextCodec.js'), ClientTextUI: {isDNTSource: require('../public/clientTextUi.js').isDNTSource},
    ClientTextReferences: { teamAccess: () => true, matchesOriginal: () => true }, ContentAdapters: require('../public/contentAdapters.js'), ...options.window };
  const context = vm.createContext({ window, AbortController, setTimeout, clearTimeout });
  for (const name of ['editorReferenceCatalog.js', 'editorLookup.js']) vm.runInContext(fs.readFileSync(path.join(publicDir, name), 'utf8'), context, { filename: name });
  const api = window.EditorLookup;
  const session = { mode: 'statdescription', language: 'Thai', tool: 'lookup', toolsVisible: true,
    scope: { accountId: 'alice', game: 'poe2', branchId: 'default', versionId: 'release', groupId: 'sd', sourceHash: 'baseline' },
    version: { id: 'release', game: 'poe2', branchId: 'default', contentGroups: [] },
    group: { id: 'sd', versionId: 'release', contentMode: 'statdescription' }, ...options.session };
  const host = Object.assign(api.mixin.data(), api.mixin.methods, {
    descs: [sd()], localDescs: { descs: [] }, lang: 'Thai', sideTab: 'dictionary', editorToolsVisible: false,
    editorBlocks: [{ translation: 'Never a reference draft' }], ctValues: { Text: 'Never a ClientText draft' },
    editorLookupSession: () => session, managedOnlineAvailable: false, gameVersion: session.scope.game, cloudProfileId: session.scope.accountId,
    $refs: {}, $nextTick(callback) { callback?.(); return Promise.resolve(); },
  }, options.host);
  for (const [name, getter] of Object.entries(api.mixin.computed)) Object.defineProperty(host, name, { get: () => getter.call(host) });
  return { window, host, session, api, catalog: window.EditorReferenceCatalog.create(host) };
}
test('mixed references have composite identities and retain exact ClientText raw values', () => {
  const { api } = harness(), text = 'Literal \\n, actual\r\nline@column <img>', original = unit(text);
  original.fields[0].source = text;
  const sources = ['first', 'second'].flatMap(groupId => [
    { mode: 'statdescription', scope: { groupId }, groupId, descs: [sd()], workspace: null },
    { mode: 'clienttext', scope: { groupId }, groupId, language: 'Thai', units: [original], saved: { [original.id]: { values: { Text: text + ' saved' } } } },
  ]);
  const entries = api.buildCatalogIndex(sources, 'Thai');
  assert.equal(entries.length, 4); assert.equal(new Set(entries.map(entry => entry.key)).size, 4);
  const ct = entries.find(entry => entry.mode === 'clienttext');
  assert.equal(ct.reference.blocks[0].english, text); assert.equal(ct.reference.blocks[0].translation, text + ' saved');
  assert.equal(ct.reference.blocks[0].isTable, false); assert.deepEqual(plain(ct.reference.blocks[0].englishColumns), [text]);
  assert.equal(ct.reference.developerNotes, 'Developer note');
  assert.equal(api.searchIndex(entries, 'Developer note', 'metadata', false, true).length, 2);
  assert.equal(api.searchIndex(entries, '\\n', 'english', false, true).length, 2);
});

test('reloading the same reference languages reuses the SD scan and respects later catalog and saved changes', async () => {
  let reads = 0;
  const file = sd(), translations = file.translations;
  Object.defineProperty(file, 'translations', { get() { reads++; return translations; } });
  const { host, session } = harness({ host: { descs: [file] } });
  const initial = host.lookupLanguages;
  assert.deepEqual(plain(initial), ['Thai']);
  assert.equal(reads, 1);
  assert.equal(await host.lookupLoadCatalog(), true);
  assert.equal(host.lookupLanguages, initial);
  assert.equal(reads, 1);
  session.group.teams = [{ language: 'Thai' }, { language: 'German' }];
  assert.deepEqual(plain(host.lookupLanguages), ['Thai', 'German']);
  session.group.teams.pop();
  assert.deepEqual(plain(host.lookupLanguages), ['Thai']);
  host.localDescs.descs.push({ filepath: file.filepath, translations: { Japanese: ['保存'] } });
  host.invalidateEditorLookupIndex();
  assert.equal(await host.lookupLoadCatalog(), true);
  assert.deepEqual(plain(host.lookupLanguages), ['Thai', 'Japanese']);
});

test('Local Workbook saves retain the Lookup snapshot without catalog loads or corpus reads', () => {
  let reads = 0, loads = 0;
  const units = Array.from({ length: 2000 }, (_, index) => {
    const original = unit(); original.id += index; original.recordId += index;
    Object.defineProperty(original.fields[0], 'target', { get() { reads++; return 'Original target'; } });
    return original;
  });
  const { host, session, api } = harness({
    session: { mode: 'clienttext', version: { id: 'local:test:workbook' },
      scope: { accountId: 'alice', game: 'poe2', versionId: 'local:test:workbook', groupId: 'local:test:group', language: 'Thai' },
      group: { id: 'local:test:group', contentMode: 'clienttext' } },
    host: { ctUnits: units, ctSaved: {}, lookupLoadCatalog() { loads++; } },
  });
  host.lookupQuery = 'Original target'; host.lookupApplySearch(); host.lookupPage = 2;
  host.lookupSelect(host.lookupVisibleResults[0].key);
  const selected = host.lookupSelectedFilepath, results = host.lookupResults, reference = host.lookupSelectedReference, initialReads = reads;
  assert.equal(results.length, 2000); assert.ok(initialReads >= 2000);
  for (let index = 0; index < 5; index++) {
    host.ctSaved = { ...host.ctSaved, [units[20].id]: { values: { Text: 'Saved target ' + index } } };
    host.ctValues.Text = 'Unsaved draft ' + index;
    api.mixin.watch.ctRevision.call(host);
    api.mixin.watch.lookupResults.call(host, host.lookupResults);
    assert.equal(host.lookupResults, results);
    assert.equal(host.lookupSelectedReference, reference);
    assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Original target');
    assert.equal(host.lookupPage, 2); assert.equal(host.lookupSelectedFilepath, selected);
  }
  assert.equal(loads, 0); assert.equal(reads, initialReads, 'Saves must not traverse the workbook.');
  host.lookupQuery = 'Saved target 4'; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 1); assert.ok(reads > initialReads);
  host.lookupSelect(host.lookupResults[0].key);
  assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Saved target 4');
  host.ctSaved = { [units[20].id]: { values: { Text: 'Reopened target' } } };
  api.mixin.watch.ctRevision.call(host);
  session.tool = 'dictionary'; api.mixin.watch.lookupPanelActive.call(host, false);
  session.tool = 'lookup'; api.mixin.watch.lookupPanelActive.call(host, true);
  assert.equal(loads, 1);
  assert.equal(host.lookupResultCount, 0, 'Reopening refreshes the existing query against the latest save.');
});

function localLookup() {
  const counts = { targets: 0, references: 0 }, adapters = require('../public/contentAdapters.js');
  const units = Array.from({ length: 24 }, (_, index) => {
    const row = unit(); row.id += index; row.recordId += index;
    row.metadata = { Tags: 'blade' };
    Object.defineProperty(row.fields[0], 'target', { get() { counts.targets++; return 'Original ' + index; } });
    return row;
  });
  const { host, session, api } = harness({
    session: { mode: 'clienttext', version: { id: 'local:test:workbook' },
      scope: { accountId: 'alice', game: 'poe2', versionId: 'local:test:workbook', groupId: 'local:test:group', language: 'Thai' },
      group: { id: 'local:test:group', contentMode: 'clienttext' } },
    host: { ctUnits: units, ctSaved: {} },
    window: { ContentAdapters: { ...adapters, clienttext: { ...adapters.clienttext,
      referenceMetadata(...args) { counts.references++; return adapters.clienttext.referenceMetadata(...args); } } } },
  });
  // Observe the real async load started by the watcher, including a render
  // between activation and publishing the refreshed catalog.
  let pending;
  host.lookupLoadCatalog = (...args) => pending = api.mixin.methods.lookupLoadCatalog.apply(host, args);
  async function reopen() {
    session.tool = 'dictionary'; api.mixin.watch.lookupPanelActive.call(host, false);
    api.mixin.watch.lookupResults.call(host, host.lookupResults);
    pending = null;
    session.tool = 'lookup'; api.mixin.watch.lookupPanelActive.call(host, true);
    api.mixin.watch.lookupResults.call(host, host.lookupResults);
    assert.equal(await pending, true);
    api.mixin.watch.lookupResults.call(host, host.lookupResults);
  }
  return { host, session, api, counts, reopen };
}

test('returning from Dictionary reuses an unchanged ClientText search and its selected reference', async () => {
  const { host, counts, reopen } = localLookup();
  assert.equal(await host.lookupLoadCatalog(), true);
  host.lookupQuery = 'Blade'; host.lookupApplySearch(); host.lookupPage = 2;
  const selected = host.lookupVisibleResults[0].key;
  host.lookupSelect(selected);
  assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Original 20');
  const before = { ...counts };
  assert.ok(before.targets >= host.ctUnits.length);
  for (let i = 0; i < 3; i++) {
    await reopen();
    assert.equal(host.lookupAppliedQuery, 'Blade'); assert.equal(host.lookupCurrentPage, 2);
    assert.equal(host.lookupSelectedFilepath, selected);
    assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Original 20');
    assert.deepEqual(counts, before, 'The same catalog must not rebuild values or reference details.');
  }
  assert.equal(before.references, 1, 'Only the selected result needs full reference metadata.');
});

test('CT ranks text before metadata and groups exact pairs across the active Dictionary and workbook only', async () => {
  const { host, session } = localLookup();
  const word = { _id: 'game', gameScope: 'poe2', find: 'Vorana', replace: 'วอรานา',
    tlnote: 'Boss', alts: [{ find: 'Knight', replace: 'อัศวิน' }] };
  const active = require('../public/dictionaryScope.js').activeEntries([word,
    { find: 'Vorana', replace: 'Shadowed entry' }, { gameScope: 'poe1', find: 'Other game', replace: 'Vorana' }], 'poe2');
  host.getActiveDictionaryEntries = () => active;
  const row = (recordId, source, target) => ({ ...unit(), recordId, id: recordId, fields: [
    { ...unit().fields[0], source, target, form: 'Feminine', id: 'Text:Feminine' }] });
  host.ctUnits = [row('Vorana-id', 'Other', 'Other'), row('one', 'Vorana', 'วอรานา'),
    row('two', 'Vorana', 'วอรานา'), row('three', 'Vorana', 'วอรานา '), row('four', 'vorana', 'วอรานา')];
  await host.lookupLoadCatalog();
  host.lookupQuery = 'Vorana'; host.lookupApplySearch();
  assert.equal(host.lookupResults.length, 6);
  assert.equal(host.lookupResultCount, 4);
  assert.equal(host.lookupVisibleResults[0].count, 3);
  assert.equal(host.lookupVisibleResults.at(-1).filename, 'Vorana-id');
  host.lookupSelect(host.lookupVisibleResults[0].key);
  assert.equal(host.lookupSelectedReference.mode, 'dictionary');
  assert.equal(host.lookupSelectedPair.items.length, 3);
  host.lookupSelect(host.lookupSelectedPair.items[2].key, true);
  assert.equal(host.lookupSelectedReference.filename, 'two');
  assert.equal(host.lookupVisibleResults[0].active, true);
  const event = { currentTarget: {} };
  let compared;
  host.ctOpenVersionCompare = (options, control) => { compared = options; assert.equal(control, event); };
  await host.lookupCompareVersion(event);
  assert.equal(compared.unit, host.ctUnits[2]); assert.equal(compared.field, host.ctUnits[2].fields[0]);
  assert.equal(compared.value, 'วอรานา'); assert.equal(compared.scope.groupId, session.scope.groupId);
  assert.equal(compared.language, 'Thai');
  host.lookupScope = 'translation'; host.lookupQuery = 'อัศวิน'; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 1); assert.equal(host.lookupResults[0].english, 'Knight');
  word.alts[0].replace = 'Changed'; host.editorDictionaryRevision = 1;
  assert.equal(host.lookupResultCount, 0, 'A Dictionary edit refreshes its own results');
  host.lookupScope = 'all'; host.lookupQuery = 'Vorana'; host.lookupCaseSensitive = true; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 3);
  assert.equal(host.ctValues.Text, 'Never a ClientText draft');
});

test('recent CT searches stay bounded, local and separate by authenticated account, game, workbook, group and language', () => {
  const map = new Map(), storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
  const { host, window, session } = harness({ window: { localStorage: storage }, session: { mode: 'clienttext' } });
  for (let i = 0; i < 12; i++) { host.lookupQuery = 'query ' + i; host.lookupApplySearch(); }
  assert.equal(host.lookupRecent.length, 8);
  host.lookupRecallQuery({ target: { value: 'query 7' } });
  assert.equal(host.lookupAppliedQuery, 'query 7'); assert.equal(host.lookupRecent[0], 'query 7');
  for (const [object, prop, value] of [[session.scope, 'accountId', 'other'], [host, 'cloudUser', {id:'other'}],
    [session.scope, 'game', 'poe1'], [session.scope, 'versionId', 'new'], [session.scope, 'sourceHash', 'other'],
    [host, 'lookupGroupFilter', 'sibling'], [host, 'lookupLanguage', 'German']]) {
    const before = object[prop]; object[prop] = value;
    assert.equal(host.lookupRecent.length, 0, prop); object[prop] = before;
  }
  assert.equal(host.lookupRecent[0], 'query 7');
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('Private browsing'); } });
  host.lookupQuery = 'Local'; host.lookupApplySearch();
  assert.equal(host.lookupRecent.length, 0); assert.equal(host.lookupAppliedQuery, 'Local');
});

function groupedLookup(store) {
  const group = { id: 'open', versionId: 'release', contentMode: 'clienttext', language: 'Thai' };
  const session = { mode: 'clienttext', group,
    scope: { accountId: 'alice', game: 'poe2', branchId: 'default', versionId: 'release', groupId: 'open', language: 'Thai' },
    version: { id: 'release', game: 'poe2', branchId: 'default', contentGroups: [group, { ...group, id: 'other' },
      { ...group, id: 'forbidden', language: 'German' }, { ...group, id: 'earlier', versionId: 'older' }] } };
  return harness({ session, host: { ctUnits: [unit('Active')], ctSaved: {}, _ctStore: store, managedOnlineAvailable: true,
    cloudSignedIn: true, cloudUser: {id:'alice',language:'Thai',role:'translator'} } });
}

test('CT group choice precedes reads, streams only the selected sibling, and preserves the query and draft', async () => {
  const original = unit(), calls = [];
  let ready = false, revision = 0, compared;
  const { host, api, session } = groupedLookup({
    async getMetadata(scope) { calls.push('metadata:' + scope.groupId); return ready && { ...scope, state: 'ready', signature: 'original', lookupRevision: revision }; },
    async scanReference(scope, visit, { guard }) {
      assert.ok(guard()); calls.push('scan:' + scope.groupId);
      visit([original], { [original.id]: { values: { Text: revision ? 'Changed' : '' } } });
    },
    async getUnit(scope, id) { assert.equal(id, original.id); calls.push('unit:' + scope.groupId); return original; },
    getUnits() { assert.fail('No whole workbook'); }, getSaved() { assert.fail('No aggregate Saved read'); },
  });
  host.ctPrepareLookupGroup = async ({group, scope, current}) => {
    assert.ok(current()); assert.equal(scope.groupId, group.id); calls.push('prepare:' + group.id); ready = true;
  };
  host.ctOpenVersionCompare = spec => { compared = spec; };
  await host.lookupLoadCatalog();
  host.lookupQuery = 'Blade'; host.lookupApplySearch();
  assert.deepEqual(plain(host.lookupGroups.map(group => group.id)), ['other']);
  assert.equal(host.lookupResults[0].translation, 'Active'); assert.deepEqual(calls, []);
  host.lookupGroupFilter = 'other'; await api.mixin.watch.lookupGroupFilter.call(host);
  assert.equal(host.lookupResultCount, 0); assert.equal(host.lookupPreparationAvailable, true);
  assert.deepEqual(calls, ['metadata:other']);
  assert.equal(await host.lookupPrepareReferences(), true); assert.equal(host.lookupResults[0].translation, '');
  assert.deepEqual(calls.slice(1), ['metadata:other','prepare:other','metadata:other','scan:other']);
  const same = host.lookupResults;
  host.lookupSelect(same[0].key);
  assert.equal(same[0].unit.fields, undefined, 'Search does not retain whole sibling records');
  await host.lookupCompareVersion({ currentTarget: {} });
  assert.equal(compared.unit, original); assert.equal(compared.field, original.fields[0]);
  assert.equal(compared.value, ''); assert.equal(compared.scope.groupId, 'other');
  session.tool = 'dictionary'; api.mixin.watch.lookupPanelActive.call(host, false);
  session.tool = 'lookup'; await host.lookupLoadCatalog();
  assert.equal(host.lookupResults, same); assert.equal(calls.filter(item => item === 'scan:other').length, 1);
  revision++; await host.lookupLoadCatalog();
  assert.equal(host.lookupResults[0].translation, 'Changed');
  host.lookupGroupFilter = ''; await api.mixin.watch.lookupGroupFilter.call(host);
  assert.equal(host.lookupResults[0].translation, 'Active'); assert.equal(host.lookupSelectedKey, '');
  assert.equal(host.lookupAppliedQuery, 'Blade'); assert.equal(host.ctValues.Text, 'Never a ClientText draft');
  assert.equal(host.lookupCatalogSources.length, 1);
});

test('CT scans defer until a query and discard a stale group or revoked language before publishing', async () => {
  let entered = deferred(), pending = deferred(), scans = 0;
  const {host, api} = groupedLookup({
    async getMetadata(scope) { return { ...scope, state: 'ready', signature: 'other' }; },
    async scanReference(scope, visit, { guard }) {
      scans++; entered.resolve(); await pending.promise;
      assert.equal(guard(), false); visit([unit('Stale')], {});
    },
  });
  host.lookupGroupFilter = 'other'; await api.mixin.watch.lookupGroupFilter.call(host); assert.equal(scans, 0);
  let last;
  host.lookupLoadCatalog = options => last = api.mixin.methods.lookupLoadCatalog.call(host, options);
  host.lookupQuery = 'Blade'; host.lookupApplySearch(); await entered.promise;
  const first = last;
  host.lookupGroupFilter = ''; await api.mixin.watch.lookupGroupFilter.call(host);
  pending.resolve(); assert.equal(await first, false);
  assert.equal(host.lookupResults[0].translation, 'Active');
  entered = deferred(); pending = deferred(); host.lookupGroupFilter = 'other';
  const second = api.mixin.watch.lookupGroupFilter.call(host); await entered.promise;
  host.cloudUser.language = 'German'; pending.resolve();
  assert.equal(await second, false); assert.equal(host.lookupResultCount, 0);
  assert.equal(host.lookupScanning, false);
});

test('CT rejects stale access and mismatched reference metadata before touching original rows', async () => {
  let calls = 0;
  const {host, window} = groupedLookup({
    async getMetadata(scope) { calls++; return { ...scope, state: 'ready', accountId: 'someone-else' }; },
    async scanReference() { assert.fail('Wrong account'); },
  });
  window.ClientTextReferences = require('../public/clientTextReferences.js');
  host.lookupGroupFilter = 'other'; host.lookupQuery = 'Blade'; host.lookupApplySearch();
  assert.equal(await host.lookupLoadCatalog(), false);
  assert.match(host.lookupPreparationError, /cached original/); assert.equal(calls, 1);
  host.cloudSignedIn = false;
  assert.equal(await host.lookupLoadCatalog(), false); assert.equal(calls, 1);
  assert.equal(host.lookupRecent.length, 0); assert.equal(host.lookupResultCount, 0);
});

test('a manager using a different reference language keeps the active Dictionary language distinct', async () => {
  const {host, window} = groupedLookup({
    async getMetadata(scope) { return { ...scope, state:'ready', signature:'German-file' }; },
    async scanReference(scope, visit) { assert.equal(scope.language, 'German'); visit([unit()], {}); },
  });
  window.ClientTextReferences.teamAccess = require('../public/clientTextReferences.js').teamAccess;
  host.cloudUser.role = 'manager'; host.cloudCanAccessAllLanguages = true;
  const words = [{find:'Blade damage',replace:'Original'}];
  host.getActiveDictionaryEntries = () => words;
  host.lookupLanguage = 'German'; host.lookupGroupFilter = 'forbidden';
  host.lookupQuery = 'Blade'; host.lookupApplySearch();
  assert.equal(await host.lookupLoadCatalog(), true);
  assert.equal(host.lookupResultCount, 2, 'The same strings in different languages are separate pairs');
  host.lookupSelect(host.lookupResults[0].key);
  assert.equal(host.lookupSelectedReference.lang, 'Thai');
  host.lookupSelect(host.lookupResults[1].key);
  assert.equal(host.lookupSelectedReference.lang, 'German');
});

test('a selected SD sibling reuses its original and unchanged index until switching groups', async () => {
  let reads = 0, saved = 'Saved';
  const {host, window, session, api} = groupedLookup({});
  session.version.contentGroups.push({id:'sd',versionId:'release',contentMode:'statdescription',sourceHash:'original'});
  window.OfflineStore = {
    async getVersionSource() { reads++; return [sd()]; },
    async getVersionWorkspace() { return {descs:[sd('Blade damage', saved)]}; },
  };
  const select = id => { host.lookupGroupFilter = id; return api.mixin.watch.lookupGroupFilter.call(host); };
  host.lookupQuery = 'Blade'; host.lookupApplySearch();
  await select('sd');
  const initial = host.lookupResults;
  assert.equal(initial[0].translation, 'Saved');
  await host.lookupLoadCatalog(); assert.equal(host.lookupResults, initial);
  saved = 'Another tab'; await host.lookupLoadCatalog();
  assert.equal(host.lookupResults[0].translation, saved); assert.equal(reads, 1);
  await select(''); await select('sd'); assert.equal(reads, 2);
});

test('a Saved change refreshes ClientText once even when Lookup renders before its catalog resolves', async () => {
  const { host, api, counts, reopen } = localLookup();
  assert.equal(await host.lookupLoadCatalog(), true);
  host.lookupQuery = 'Blade'; host.lookupApplySearch();
  host.lookupSelect(host.lookupResults[0].key);
  host.ctSaved = { [host.ctUnits[0].id]: { values: { Text: 'Newly saved' } } };
  api.mixin.watch.ctRevision.call(host);
  assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Original 0');
  const before = counts.targets;
  await reopen();
  assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Newly saved');
  assert.ok(counts.targets - before <= host.ctUnits.length, 'One activation should scan the corpus at most once.');
  host.ctUnits = [unit('Replacement workbook')];
  await reopen();
  assert.equal(host.lookupResultCount, 1); assert.equal(host.lookupSelectedReference, null);
  host.lookupSelect(host.lookupResults[0].key);
  assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Replacement workbook');
});

test('a changed sibling catalog and a different release cannot reuse the previous ClientText results', async () => {
  let saved = {};
  const sibling = unit(), { host, session, api } = harness({ host: { _ctStore: {
    async getMetadata() { return { state: 'ready', signature: 'same-original' }; },
    async getUnits() { return [sibling]; }, async getSaved() { return saved; },
  } } });
  session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  assert.equal(await host.lookupLoadCatalog(), true);
  host.lookupQuery = 'Original'; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 1);
  saved = { [sibling.id]: { values: { Text: 'Other tab' } } };
  assert.equal(await host.lookupLoadCatalog(), true);
  assert.equal(host.lookupResultCount, 0);
  host.lookupQuery = 'Other tab'; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 1);
  session.tool = 'dictionary'; session.version.id = session.scope.versionId = 'new-release';
  api.mixin.watch.lookupSessionKey.call(host);
  session.tool = 'lookup';
  assert.equal(await host.lookupLoadCatalog(), true);
  assert.equal(host.lookupResultCount, 0);
});

test('rendered Lookup filters raw and formatted DNT fields, retains ordinary siblings and target-only markers, and refreshes cached references',()=>{
  const original=unit(),base=original.fields[0];original.fields=[
    {...base,id:'Hidden',name:'Hidden',source:'[DNT] HIDDEN_NEEDLE',target:'Hidden target needle'},
    {...base,id:'Wrapped',name:'Wrapped',source:'<augurypopuptext>{[DNT] WRAPPED_NEEDLE}',target:'Wrapped target needle'},
    {...base,id:'Ordinary',name:'Ordinary',source:'Ordinary sibling',target:'[DNT] target-only needle'}];
  const before=plain(original),{host,api}=harness({session:{mode:'clienttext',group:{id:'ct',contentMode:'clienttext'}},
    host:{ctActive:true,ctUnits:[original],ctSaved:{},hideDNT:true}});
  for(const [scope,query]of [['english','HIDDEN_NEEDLE'],['english','WRAPPED_NEEDLE'],['translation','Hidden target needle'],['path','Wrapped']]){
    host.lookupScope=scope;host.lookupQuery=query;host.lookupApplySearch();assert.equal(host.lookupResults.length,0,scope+': '+query);
  }
  host.lookupScope='translation';host.lookupQuery='target-only';host.lookupApplySearch();assert.equal(host.lookupResults.length,1);
  const ordinary=host.lookupResults[0].key;host.lookupSelect(ordinary);
  assert.equal(host.lookupSelectedReference.blocks[0].fieldId,'Ordinary');
  for(const enabled of [false,true,false,true]){
    host.hideDNT=enabled;api.mixin.watch.hideDNT.handler.call(host,enabled);
    assert.equal(host.lookupSelectedReference.blocks[0].fieldId,'Ordinary','ordinary selected references survive the visibility change');
  }
  host.lookupScope='english';host.lookupQuery='HIDDEN_NEEDLE';host.hideDNT=false;host.lookupApplySearch();
  const hidden=host.lookupResults[0].key;host.lookupSelect(hidden);assert.equal(host.lookupSelectedReference.blocks[0].fieldId,'Hidden');
  host.hideDNT=true;assert.equal(host.lookupResults.length,0,'cache identity follows the setting even before watcher delivery');
  assert.equal(host.lookupSelectedReference,null);api.mixin.watch.hideDNT.handler.call(host,true);assert.equal(host.lookupSelectedFilepath,'');
  host.hideDNT=false;api.mixin.watch.hideDNT.handler.call(host,false);assert.equal(host.lookupResults.length,1);
  assert.deepEqual(plain(original),before);assert.equal(host.ctValues.Text,'Never a ClientText draft');
});

test('DNT filtering affects ClientText fields in sibling Lookup catalogs while retaining SD results and selection',()=>{
  const {host,api}=harness({host:{hideDNT:false}}),original=unit(),hidden={...unit(),id:'hidden'};
  original.fields[0].source='Ordinary SHARED_NEEDLE';hidden.fields[0].source='DNT SHARED_NEEDLE';
  const sdDnt={...sd('[DNT] SHARED_NEEDLE'),isDNT:true};
  host.lookupCatalogKey=host.lookupSessionKey;
  host.lookupCatalogSources=[{mode:'statdescription',scope:{groupId:'sibling-sd'},groupId:'sibling-sd',descs:[sdDnt]},
    {mode:'clienttext',scope:{groupId:'sibling-ct'},groupId:'sibling-ct',language:'Thai',units:[original,hidden],saved:{}}];
  host.lookupScope='english';host.lookupQuery='SHARED_NEEDLE';host.lookupApplySearch();assert.equal(host.lookupResultCount,3);
  host.lookupSelect(host.lookupResults.find(entry=>entry.mode==='statdescription').key);const selected=host.lookupSelectedFilepath;
  for(const enabled of [true,false,true,false]){
    host.hideDNT=enabled;api.mixin.watch.hideDNT.handler.call(host,enabled);
    assert.equal(host.lookupResultCount,enabled?2:3);assert.equal(host.lookupSelectedFilepath,selected);
    assert.equal(host.lookupSelectedReference.isDNT,true,'existing SD Lookup includes hidden files independently of worklist filters');
  }
});

test('Hide DNT retains SD-only Lookup pagination and the selected reference',()=>{
  const descs=Array.from({length:23},(_,index)=>({...sd('[DNT] shared source'),filepath:'reference-'+index+'.txt',isDNT:true})),
    {host,api}=harness({host:{descs,hideDNT:false}});
  host.lookupQuery='shared source';host.lookupApplySearch();host.lookupPage=2;host.lookupSelect(host.lookupResults.at(-1).key);
  const selected=host.lookupSelectedFilepath;
  for(const enabled of [true,false,true]){
    host.hideDNT=enabled;api.mixin.watch.hideDNT.handler.call(host,enabled);
    assert.equal(host.lookupResultCount,23);assert.equal(host.lookupPage,2);assert.equal(host.lookupCurrentPage,2);
    assert.equal(host.lookupSelectedFilepath,selected);assert.equal(host.lookupSelectedReference.isDNT,true);
  }
});

test('Lookup visibility changes fence a selected hidden reference while inactive and filter a pending catalog result',async()=>{
  const original=unit();original.fields[0].source='[DNT] HIDDEN_NEEDLE';
  const {host,api,session}=harness({session:{mode:'clienttext',group:{id:'ct',contentMode:'clienttext'}},host:{ctUnits:[original],ctSaved:{},hideDNT:false}});
  host.lookupQuery='HIDDEN_NEEDLE';host.lookupApplySearch();host.lookupSelect(host.lookupResults[0].key);
  session.toolsVisible=false;host.hideDNT=true;api.mixin.watch.hideDNT.handler.call(host,true);assert.equal(host.lookupSelectedFilepath,'');
  session.toolsVisible=true;assert.equal(host.lookupSelectedReference,null);assert.equal(host.lookupResults.length,0);
  const held=deferred();host._editorReferenceCatalog={load:()=>held.promise};const pending=host.lookupLoadCatalog();
  host.hideDNT=false;api.mixin.watch.hideDNT.handler.call(host,false);host.hideDNT=true;api.mixin.watch.hideDNT.handler.call(host,true);
  held.resolve({sources:[{mode:'clienttext',scope:session.scope,groupId:'ct',language:'Thai',units:[original],saved:{}}],groups:[],missing:[],errors:[]});
  assert.equal(await pending,true);assert.equal(host.lookupResults.length,0);
  host.hideDNT=false;api.mixin.watch.hideDNT.handler.call(host,false);assert.equal(host.lookupResults.length,1);
});

test('ClientText queries do not interpret literal backslash-n as an actual newline', () => {
  const { api } = harness(), literal = unit(), actual = unit();
  literal.id = 'literal'; literal.fields[0].source = 'A\\nB';
  actual.id = 'actual'; actual.fields[0].source = 'A\nB';
  const entries = api.buildCatalogIndex([{ mode: 'clienttext', scope: {}, language: 'Thai', units: [literal, actual], saved: {} }], 'Thai');
  assert.deepEqual(Array.from(api.searchIndex(entries, 'A\\nB', 'english', false, true), entry => entry.unit.id), ['literal']);
  assert.deepEqual(Array.from(api.searchIndex(entries, 'A B', 'english', false, true), entry => entry.unit.id), ['actual']);
  assert.deepEqual(Array.from(api.searchIndex(entries, '\\n', 'english', false, true), entry => entry.unit.id), ['literal']);
});
test('ClientText metadata lookup includes immutable Tags and Character Class keys and exact raw values', () => {
  const { api } = harness(), original = unit();
  original.metadata = { Tags: ' weapon\\nspell ', 'Character Class': '  Una\r\nRanger  ', 'Empty metadata': '' };
  const before = plain(original);
  const entries = api.buildCatalogIndex([{ mode: 'clienttext', scope: {}, language: 'Thai', units: [original], saved: {} }], 'Thai');
  for (const query of ['Tags', 'weapon\\nspell', 'Character Class', 'uNA rANger'])
    assert.equal(api.searchIndex(entries, query, 'metadata', false, true).length, 1, query + ' matches workbook metadata');
  assert.equal(api.searchIndex(entries, 'Una Ranger', 'english', false, true).length, 0);
  assert.deepEqual(plain(original), before, 'Metadata lookup cannot normalize or replace immutable raw cell values');
});
test('neutral CT session visibility controls Lookup without consulting SD fields or drafts', () => {
  const original = unit(), { host, session } = harness({ session: { mode: 'clienttext', group: { id: 'ct', contentMode: 'clienttext' } },
    host: { ctUnits: [original], ctSaved: { [original.id]: { values: { Text: 'Committed CT' } } } } });
  host.lookupQuery = 'Committed'; host.lookupApplySearch();
  assert.equal(host.lookupResults.length, 1); assert.equal(host.lookupResults[0].mode, 'clienttext');
  host.lookupSelect(host.lookupResults[0].key); assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Committed CT');
  assert.equal(host.ctValues.Text, 'Never a ClientText draft'); assert.equal(host.editorBlocks[0].translation, 'Never a reference draft');
  host.lookupQuery = 'Never a'; host.lookupApplySearch(); assert.equal(host.lookupResults.length, 0);
  session.toolsVisible = false; assert.equal(host.lookupResults.length, 0);
});
test('mode/group filters and read-only references retain SD pagination and saved overlays', async () => {
  const { host, session } = harness();
  const rows = Array.from({ length: 23 }, (_, index) => ({ ...sd(), filepath: index + '.txt' }));
  host.lookupCatalogKey = host.lookupSessionKey;
  host.lookupCatalogSources = [{ mode: 'statdescription', scope: { groupId: 'sibling' }, groupId: 'sibling', descs: rows },
    { mode: 'clienttext', scope: { groupId: 'ct' }, groupId: 'ct', language: 'Thai', units: [unit()], saved: {} }];
  host.lookupQuery = 'Blade'; host.lookupApplySearch(); assert.equal(host.lookupResultCount, 24); assert.equal(host.lookupPageCount, 2);
  host.lookupModeFilter = 'clienttext'; host.lookupApplySearch(); assert.equal(host.lookupResultCount, 1);
  host.lookupSelect(host.lookupResults[0].key); assert.equal(host.lookupSelectedReference.blocks[0].translation, 'Original');
  host.lookupModeFilter = 'all'; host.lookupGroupFilter = 'sibling'; host.lookupApplySearch();
  assert.equal(host.lookupResultCount, 23); assert.equal(host.lookupSelectedKey, '');
  assert.equal(session.group.id, 'sd'); assert.equal(host.editorBlocks[0].translation, 'Never a reference draft');
});
test('cached catalog loads only authorized groups of the current release and captured account', async () => {
  const calls = [], original = unit();
  const { host, session, catalog } = harness({ host: { cloudSignedIn: true, cloudUser: { id: 'alice', language: 'Thai', role: 'translator' },
    _ctStore: { async getMetadata(scope) { calls.push(plain(scope)); return { state: 'ready' }; },
      async getUnits() { return [original]; }, async getSaved() { return { [original.id]: { values: { Text: 'Cached saved' } } }; } } } });
  session.version.contentGroups = [session.group, { id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' },
    { id: 'foreign-language', versionId: 'release', contentMode: 'clienttext', language: 'German' },
    { id: 'old-release', versionId: 'old', contentMode: 'clienttext', language: 'Thai' }];
  const result = await catalog.load(session, 'Thai');
  assert.deepEqual(Array.from(result.sources, source => source.groupId), ['sd', 'ct']);
  assert.equal(calls.length, 1); assert.equal(calls[0].accountId, 'alice'); assert.equal(calls[0].groupId, 'ct');
  assert.equal(result.missing.length, 0);
  const foreign = await catalog.load(session, 'German'); assert.equal(foreign.sources.length, 0); assert.equal(calls.length, 1);
});

test('catalog prepares generic context indexes for complete active and sibling workbook groups', async () => {
  const A = require('../public/contentAdapters.js'), builds = [], ref = 'Assets/Actors/Huntress';
  const dialogue = group => ({ id: group + '-dialogue', role: 'gender', sheet: 'Conversations', recordId: group + '-line',
    metadata: { Speaker: ref, Tags: 'ring, unknown' }, fields: [{ id: 'Text', name: 'Text', source: 'Greeting', target: '' }] });
  const records = (group, name) => [dialogue(group),
    { id: group + '-actor', role: 'normal', sheet: 'Actors', recordId: ref,
      fields: [{ id: 'Title', name: 'Title', source: name, target: 'Translated title', sourceCell: 'B10' }] },
    { id: group + '-ring', role: 'normal', sheet: 'RelatedItems', recordId: 'ring',
      fields: [{ id: 'Label', name: 'Label', source: 'Rings', target: '', sourceCell: 'C3' }] }];
  const activeUnits = records('active', 'Huntress'), siblingUnits = records('sibling', 'Different English label');
  const before = JSON.stringify([activeUnits, siblingUnits]);
  const { host, session, catalog, api, window } = harness({
    window: { ContentAdapters: { ...A, clienttext: { ...A.clienttext,
      async contextReferenceIndex(units, options) { builds.push(units); assert.ok(options.guard()); return A.clienttext.contextReferenceIndex(units, options); } } } },
    session: { mode: 'clienttext', group: { id: 'active', versionId: 'release', contentMode: 'clienttext', language: 'Thai' },
      scope: { accountId: 'alice', game: 'poe2', branchId: 'default', versionId: 'release', groupId: 'active' } },
    host: { ctUnits: activeUnits, ctSaved: {}, _ctStore: { async getMetadata() { return { state: 'ready' }; },
      async getUnits() { return siblingUnits; }, async getSaved() { return {}; } } },
  });
  session.version.contentGroups = [session.group, { id: 'sibling', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  const result = await catalog.load(session, 'Thai');
  assert.deepEqual(builds, [activeUnits, siblingUnits]);
  assert.notEqual(result.sources[0].contextReferences, result.sources[1].contextReferences);
  assert.equal(result.sources[0].contextReferences.size, 2);
  assert.equal(result.sources[0].contextReferences, window.EditorReferenceCatalog.activeSource(host, session, 'Thai').contextReferences);
  for (const source of result.sources) {
    const entry = api.buildCatalogIndex([source], 'Thai').find(entry => entry.unit.id === source.groupId + '-dialogue');
    const speaker = entry.reference.referenceMetadata[0];
    assert.equal(speaker.display, source.groupId === 'active' ? 'Huntress' : 'Different English label');
    assert.ok(speaker.parts[0].tooltip.includes('Actors!B10'));
    assert.ok(speaker.parts[0].tooltip.includes('normal workbook'));
    const tags = entry.reference.referenceMetadata[1];
    assert.equal(tags.value, 'ring, unknown'); assert.equal(tags.parts.map(part => part.text).join(''), 'ring, unknown');
    assert.ok(tags.parts[0].tooltip.includes('Rings'));
  }
  await catalog.load(session, 'Thai'); assert.equal(builds.length, 2, 'Repeated loads reuse indexes for unchanged immutable units');
  assert.equal(JSON.stringify([activeUnits, siblingUnits]), before);
});

test('late context index preparation cannot publish into a replacement Lookup session', async () => {
  const entered = deferred(), pending = deferred(), original = unit(); let guard;
  const { host, session } = harness({ session: { mode: 'clienttext', group: { id: 'ct', contentMode: 'clienttext' } },
    host: { ctUnits: [original], ctSaved: {} }, window: { ContentAdapters: { clienttext: {
      cachedContextReferenceIndex() {}, async contextReferenceIndex(_units, options) {
        guard = options.guard; assert.ok(guard()); entered.resolve(); await pending.promise; return new Map();
      } } } } });
  const loading = host.lookupLoadCatalog(); await entered.promise;
  session.language = 'German'; assert.equal(guard(), false); pending.resolve();
  assert.equal(await loading, false); assert.equal(host.lookupCatalogSources.length, 0);
});

test('catalog reuses verified sibling originals across fresh storage arrays and refreshes Saved overlays', async () => {
  const A = require('../public/contentAdapters.js'); let reads = 0, signature = 'first-original', saved = 'First saved';
  const row = { ...unit(), metadata: { Context: 'Assets/Person' } };
  const target = { id: 'person', recordId: 'Assets/Person', role: 'normal', sheet: 'People',
    fields: [{ id: 'Name', name: 'Name', source: 'Huntress', target: '', sourceCell: 'B2' }] };
  const units = [row, target];
  const { session, catalog } = harness({ host: { _ctStore: {
    async getMetadata() { return { state: 'ready', signature }; },
    async getUnits() { reads++; return [...units]; },
    async getSaved() { return { [row.id]: { values: { Text: saved } } }; },
  } } });
  session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  const initial = (await catalog.load(session, 'Thai')).sources[1];
  assert.equal(reads, 1); assert.equal(initial.contextReferences, A.clienttext.cachedContextReferenceIndex(initial.units));
  saved = '';
  const refreshed = (await catalog.load(session, 'Thai')).sources[1];
  assert.equal(refreshed.units, initial.units); assert.equal(refreshed.contextReferences, initial.contextReferences);
  assert.equal(reads, 1); assert.equal(refreshed.saved[row.id].values.Text, '', 'Committed blank overlay must refresh');
  signature = 'replacement-original';
  const replacement = (await catalog.load(session, 'Thai')).sources[1];
  assert.equal(reads, 2); assert.notEqual(replacement.units, initial.units); assert.notEqual(replacement.contextReferences, initial.contextReferences);
});
test('standalone imported content searches only the active mode without reading sibling storage', async () => {
  const { host, session, catalog } = harness({ session: { version: null, scope: { accountId: 'guest', game: 'poe2' } },
    host: { _ctStore: { getMetadata() { assert.fail('Standalone references must not traverse another mode'); } } } });
  host.managedActiveDetails = { version: { id: 'other' }, contentGroups: [{ id: 'ct', versionId: 'other', contentMode: 'clienttext', language: 'Thai' }] };
  const result = await catalog.load(session, 'Thai'); assert.equal(result.sources.length, 1); assert.equal(result.groups.length, 0);
});
test('late cached loads cannot publish across account, game, branch, version, mode, group, language or access changes', async () => {
  for (const change of ['account', 'game', 'branch', 'release', 'source', 'mode', 'group', 'language', 'access', 'generation']) {
    const pending = deferred(), entered = deferred();
    const { host, session } = harness({ host: { _ctStore: {
      async getMetadata() { return { state: 'ready' }; }, async getUnits() { entered.resolve(); return pending.promise; }, async getSaved() { return {}; } } } });
    session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
    const loading = host.lookupLoadCatalog(); await entered.promise;
    if (change === 'account') session.scope.accountId = 'bob';
    if (change === 'game') session.scope.game = 'poe1';
    if (change === 'branch') session.scope.branchId = 'alternate';
    if (change === 'release') session.version.id = 'next';
    if (change === 'source') session.scope.sourceHash = 'another-original';
    if (change === 'mode') session.mode = 'clienttext';
    if (change === 'group') session.group.id = session.scope.groupId = 'another';
    if (change === 'language') session.language = 'German';
    if (change === 'access') host.cloudUser = { id: 'alice', assignmentVersion: 2 };
    if (change === 'generation') session.generation = 1;
    pending.resolve([unit()]); assert.equal(await loading, false); assert.equal(host.lookupCatalogSources.length, 0);
  }
});
test('explicit workbook preparation reuses the cache service with isolated progress and no activation', async () => {
  const requests = [], progress = [], original = unit(); let ready = false;
  const { host, session, catalog } = harness({ host: { managedOnlineAvailable: true, ctBusy: false, ctProgress: 'untouched',
    _cloud: { async request(route) { requests.push(route); return { group: { id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' } }; } },
    _ctWorker: {}, _ctStore: { async getMetadata() { return ready ? { state: 'ready' } : undefined; }, async getUnits() { return [original]; }, async getSaved() { return {}; } },
    async ctCacheGroup(version, group, scope, options) {
      assert.notEqual(this, host); assert.equal(this.ctBusy, undefined); assert.equal(scope.accountId, 'alice');
      assert.equal(scope.language, 'Thai'); assert.equal(version.id, 'release'); assert.equal(group.id, 'ct');
      assert.ok(options.current()); this.ctReport({ phase: 'Parsed' }); ready = true;
    }, ctActivate() { assert.fail('Preparation must not activate'); }, ctOpenGroup() { assert.fail('Preparation must not open or join'); } } });
  session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  const initial = await catalog.load(session, 'Thai'); assert.equal(initial.missing.length, 1); assert.equal(requests.length, 0);
  const result = await catalog.load(session, 'Thai', { prepare: true, onProgress: value => progress.push(value) });
  assert.equal(result.sources.length, 2); assert.equal(result.missing.length, 0); assert.equal(host.ctBusy, false); assert.equal(host.ctProgress, 'untouched');
  assert.equal(progress.length, 1); assert.equal(requests.length, 1); assert.equal(session.group.id, 'sd');
});
test('Vue-bound host cache methods cannot bypass the isolated preparation facade', async () => {
  let ready = false;
  const { session, catalog } = harness({ window: { ClientTextUI: { mixin: { methods: {
    async ctCacheGroup(_version, _group, _scope, options) {
      assert.equal(this.ctProgress, undefined); assert.ok(options.current()); this.ctReport({ phase: 'Parsed' }); ready = true;
    } } } } }, host: { managedOnlineAvailable: true, ctProgress: 'Preserved', _ctWorker: {},
      ctCacheGroup() { assert.fail('The Vue-bound editor method must not be invoked with a fake receiver'); },
      _cloud: { async request() { return { group: { id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' } }; } },
      _ctStore: { async getMetadata() { return ready ? { state: 'ready' } : null; }, async getUnits() { return [unit()]; }, async getSaved() { return {}; } } } });
  session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  const result = await catalog.load(session, 'Thai', { prepare: true }); assert.equal(result.missing.length, 0);
});
test('prepared SD originals stay in a bounded release memory cache without persistence or room joins', async () => {
  let parsed = 0, downloaded = 0, saved = 'Local staged sibling';
  const descriptor = { baselineId: 'sibling-baseline', zipHash: 'verified' };
  const group = { id: 'sibling', versionId: 'release', contentMode: 'statdescription', assets: [{ role: 'source', descriptor }] };
  const { host, session, catalog } = harness({ window: { JSZip: {}, OfflineStore: {
      async getVersionSource() {}, async getVersionWorkspace() { return { descs: [{ ...sd(), translations: { Thai: [saved] } }] }; },
      saveSourceWorkspaceWithRevisions() { assert.fail('Reference preparation must not activate a source'); } },
    ManagedCollectionExports: { async parseOriginal(_blob, archive, language, _zip, options) {
      assert.equal(archive.baselineId, descriptor.baselineId); assert.equal(language, 'Thai'); assert.ok(options.current()); parsed++; return [sd()]; } } },
    host: { managedOnlineAvailable: true, _cloud: { async request(route) { downloaded++; return route.endsWith('/original') ? {} : { group }; } } } });
  session.version.contentGroups = [group];
  await catalog.load(session, 'Thai', { prepare: true }); assert.equal(parsed, 1); assert.equal(downloaded, 2);
  const retained = await catalog.load(session, 'Thai'); assert.equal(parsed, 1); assert.equal(downloaded, 2);
  assert.equal(retained.sources[1].workspace.descs[0].translations.Thai[0], 'Local staged sibling');
  saved = '';
  const refreshed = await catalog.load(session, 'Thai');
  assert.equal(refreshed.sources[1].workspace.descs[0].translations.Thai[0], '', 'A sibling committed blank refreshes the retained source overlay');
  session.version = { ...session.version, id: 'next', contentGroups: [] };
  await catalog.load(session, 'Thai'); session.version = { ...session.version, id: 'release', contentGroups: [group] };
  const reloaded = await catalog.load(session, 'Thai'); assert.equal(reloaded.missing.length, 1);
});
test('lookup delayed focus and scrolling cannot affect replacement sessions', () => {
  const callbacks = [], refs = { lookupSearchInput: { focus() { assert.fail('Stale session must not focus replacement Lookup'); } },
    lookupResultsList: { scrollTop: 19 }, lookupReference: { scrollTop: 29 } };
  const { host, session } = harness({ host: { $nextTick(callback) { callbacks.push(callback); }, getEditorComponentRef(name) { return refs[name]; } } });
  host.lookupQuery = 'Blade'; host.lookupApplySearch(); host.lookupSelect(host.lookupResults[0].key); host.lookupFocusSearch();
  session.mode = 'clienttext'; session.scope.groupId = 'replacement';
  for (const callback of callbacks) callback();
  assert.equal(refs.lookupResultsList.scrollTop, 19); assert.equal(refs.lookupReference.scrollTop, 29);
});
test('cancelled explicit preparation publishes no catalog and releases only its browser work', async () => {
  const pending = deferred(), entered = deferred(), work = [];
  const { host, session } = harness({ host: { managedOnlineAvailable: true,
    setBrowserWork(scope, value) { work.push({ scope, ...value }); },
    _cloud: { async request() { entered.resolve(); return pending.promise; } },
    _ctStore: { async getMetadata() {} }, _ctWorker: {} } });
  session.version.contentGroups = [{ id: 'ct', versionId: 'release', contentMode: 'clienttext', language: 'Thai' }];
  await host.lookupLoadCatalog(); const preparing = host.lookupPrepareReferences(); await entered.promise;
  host.lookupCancelPreparation(); pending.resolve({ group: session.version.contentGroups[0] });
  assert.equal(await preparing, false); assert.equal(host.lookupPreparing, false); assert.equal(host.lookupCatalogSources.length, 1);
  assert.equal(work[0].active, true); assert.equal(work.at(-1).active, false); assert.equal(work[0].key, work.at(-1).key);
});
