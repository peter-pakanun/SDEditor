const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const settleFocus = () => new Promise(resolve => setTimeout(resolve, 10));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function description(name = 'first', translation = 'translation') {
  return { filepath: `test/${name}.txt`, filedir: 'test', filename: `${name}.txt`,
    translations: { English: ['Source'], Thai: [translation] }, hasChanges: false, isMissing: false, needsReview: false };
}

test('an ended-version warning cannot activate a file in a switched source or language', async () => {
  for (const change of [editor => { editor.sourceIdentity = 'another-version'; }, editor => { editor.lang = 'German'; }, editor => { editor.branchId = 'another-branch'; }]) {
    const { editor, desc } = harness(), gate = deferred();
    editor.managedWarnBeforeEdit = () => gate.promise;
    let activations = 0; editor.runInlineRowActivation = async () => { activations++; return true; };
    const opening = editor.activateInlineRow(desc.filepath); await tick();
    change(editor); gate.resolve(true);
    assert.equal(await opening, false); assert.equal(activations, 0);
  }
});

test('early settings hydration scopes draft loading safely before the cloud client state initializes', async () => {
  const h = harness(), { editor, desc } = h;
  editor._cloud = { state: null, context() { assert.fail('Uninitialized cloud context cannot be read'); } };
  editor.cloudProfileId = 'stored-profile';
  assert.equal(editor.editorDraftScope(desc.filepath).profile, 'stored-profile');
  await editor.draftScopeChanged();
  editor._cloud.state = { activeProfile: 'ready-profile' };
  editor._cloud.context = () => ({ profile: editor._cloud.state.activeProfile });
  assert.equal(editor.editorDraftScope(desc.filepath).profile, 'ready-profile');
});

test('offline ClientText testing skips durable StatDescription draft listing and fences older results', async () => {
  const { editor, store } = harness(), listing = deferred(), started = deferred();
  let reads = 0;
  store.listTranslationDrafts = async () => { reads++; started.resolve(); return listing.promise; };
  const pending = editor.loadEditorDrafts(); await started.promise;
  editor.ctOfflineTest = true;
  await editor.loadEditorDrafts();
  assert.equal(reads, 1); assert.equal(editor._draftListingPending, null);
  listing.resolve([]); await pending;
  assert.deepEqual(copy(editor.inlineDraftRows), {}); assert.deepEqual(copy(editor.draftRecords), []);
  await editor.loadEditorDrafts(); assert.equal(reads, 1, 'test calls cannot trigger durable draft migration');
});

function harness({ records = new Map(), tm = false } = {}) {
  let config, nextId = 0;
  const windowListeners = new Map(), documentListeners = new Map();
  const listen = listeners => (name, handler, capture) => listeners.set(name, { handler, capture });
  const unlisten = listeners => (name, handler) => { if (listeners.get(name)?.handler === handler) listeners.delete(name); };
  const calls = { writes: [], discards: [], promotions: [], confirms: [], alerts: [], focused: 0 };
  const store = {
    translationDraftKey(scope) { return 'draft:' + JSON.stringify([scope.profile, scope.game, scope.sourceHash, scope.language, scope.filepath]); },
    async listTranslationDrafts(scope) { return [...records.values()].filter(r => r.profile === scope.profile && r.game === scope.game && r.language === scope.language && (r.state === 'active' || r.conflicts?.length)).map(copy); },
    async getTranslationDraft(key) { return records.has(key) ? copy(records.get(key)) : null; },
    async putTranslationDraft(record, options) {
      calls.writes.push({ record: copy(record), options: copy(options) });
      const old = records.get(record.key);
      if ((old?.revision || null) !== options.expectedRevision) throw new Error('Unexpected test draft revision');
      records.set(record.key, copy(record)); return { status: 'saved', record: copy(record) };
    },
    async discardTranslationDraft(key, expectedRevision) {
      calls.discards.push({ key, expectedRevision });
      const old = records.get(key);
      if (old?.state === 'discarded' && old.consumedRevision === expectedRevision)
        return { status: 'discarded', record: copy(old), duplicate: true };
      if (!old || old.revision !== expectedRevision) return { status: 'conflict', record: old ? copy(old) : null };
      const record = { ...old, state: 'discarded', consumedRevision: expectedRevision,
        revision: expectedRevision + ':discarded', translations: [], base: null, source: null, conflicts: [] };
      records.set(key, record); return { status: 'discarded', record: copy(record) };
    },
  };
  const window = { location: { search: '?lang=Thai' }, CloudUI: { mixin: {} }, OfflineStore: store,
    crypto: { randomUUID: () => 'test-id-' + (++nextId) }, addEventListener: listen(windowListeners), removeEventListener: unlisten(windowListeners), setTimeout, clearTimeout, performance };
  const document = { hidden: false, activeElement: null, querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener: listen(documentListeners), removeEventListener: unlisten(documentListeners), createElement() { return { set innerHTML(html) {
      this.value = html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');
    } }; } };
  const context = vm.createContext({ window, document, URLSearchParams, console, setTimeout, clearTimeout, performance,
    Vue: { defineComponent(value) { config = value; return value; }, createApp() { return { component() {}, directive() {}, mount() {} }; },
      nextTick(callback) { return Promise.resolve().then(callback); }, markRaw(value) { return value; }, toRaw(value) { return value; } } });
  for (const name of ['workspaceState.js', 'dictionaryScope.js', 'statDescCodec.js', 'helper.js', 'regexEngine.js', 'translationDiagnostics.js',
    ...(tm ? ['translationMemory.js', 'tmWorkerClient.js', 'tmUi.js'] : []),
    'terminologyDiagnostics.js', 'editorDictionaryIndex.js', 'dictionaryMatching.js', 'dictionaryWorkerClient.js', 'dictionaryWorkerUi.js', 'collaborationIntegration.js', 'inlineEditor.js', 'entryAlignment.js', 'entryAlignmentUi.js', 'editorSession.js', 'index.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', name), 'utf8'), context, { filename: name });
  }
  const editor = Object.assign({}, ...config.mixins.map(mixin => mixin.data?.() || {}), config.data(),
    ...config.mixins.map(mixin => mixin.methods || {}), config.methods, {
      lang: 'Thai', gameVersion: 'poe1', sourceIdentity: 'source-a', sourceLoaded: true, startupReady: true,
      dictionary: [], highlightDict: true, sideTab: 'dictionary', cloudUser: null, cloudProfileId: 'guest',
      filterDesc() { this.filteredDescs = this.descs; }, saveSettings() {}, scheduleEditorHLterRefresh() {},
      scheduleDictionaryDiagnosticScan() {}, autosizeEditorMultilineFields() {}, refreshGamePreview() {},
      syncHlScroll() {}, yieldEditorPaint() { return Promise.resolve(); }, restoreFileTableFocusAfterEditor() {},
      getEditorRef() { return { focus() { calls.focused++; } }; },
      appAlert(message) { calls.alerts.push(message); return Promise.resolve(); },
      appConfirm(message) { calls.confirms.push(message); return Promise.resolve(false); },
      $nextTick(callback) { return Promise.resolve().then(callback); },
      $refs: { editorSide: { scrollTop: 0 }, fileTableRegion: { contains() { return true; }, getClientRects() { return [{}]; } } },
    });
  const computed = Object.assign({}, ...config.mixins.map(mixin => mixin.computed || {}), config.computed);
  for (const [name, value] of Object.entries(computed)) {
    Object.defineProperty(editor, name, typeof value === 'function' ? { configurable: true, get: () => value.call(editor) }
      : { configurable: true, get: () => value.get.call(editor), set: next => value.set.call(editor, next) });
  }
  const desc = description(); editor.descs = [desc, description('second')]; editor.filteredDescs = editor.descs;
  editor._workspaceSourceBaseline = copy(editor.descs); editor.localDescs = { sourceHash: 'source-a', descs: [], status: {} };
  window.WorkspaceState.initializeWorkspace(editor.localDescs, { source: editor._workspaceSourceBaseline,
    sourceHash: 'source-a', game: 'poe1', language: 'Thai' });
  editor.persistTranslationBatch = async (updates, origin, options) => {
    calls.promotions.push({ updates: copy(updates), origin, options });
    for (const { desc, lines } of updates) {
      window.WorkspaceState.stageTranslation(editor.localDescs, { filepath: desc.filepath, translations: [...lines] }, editor.lang,
        { source: editor.workspaceSourceFile(desc.filepath), sourceHash: editor.sourceIdentity, game: editor.gameVersion });
      desc.translations[editor.lang] = [...lines];
    }
    if (options.draft) {
      const record = records.get(options.draft.key);
      if (record?.revision === options.draft.revision) records.set(record.key, { ...record, state: 'promoted', revision: record.revision + ':promoted', translations: [] });
    }
    return { status: 'local', draftConsumed: true };
  };
  editor.rebaseEditorAfterCommit = accepted => {
    editor.editorOriginalTranslations = [...accepted.translations];
    return { typedDuringSave: false };
  };
  return { editor, config, calls, window, store, records, desc, document, context, windowListeners, documentListeners };
}

async function inlineTMFixture(t, { sources = ['Damage'], translations = sources.map(() => ''), targets = sources.map(() => 'Remembered translation') } = {}) {
  const h = harness({ tm: true }), { editor, desc, window } = h;
  desc.stats = ['tm_test']; desc.variables = sources.map(() => '#'); desc.remarks = sources.map(() => '');
  desc.translations = { English: [...sources], Thai: [...translations] };
  editor._workspaceSourceBaseline = copy(editor.descs);
  window.WorkspaceState.initializeWorkspace(editor.localDescs, { source: editor._workspaceSourceBaseline,
    sourceHash: editor.sourceIdentity, game: editor.gameVersion, language: editor.lang });
  editor._tmLoadEpoch = 0; editor._tmQueryEpoch = 0;
  const units = sources.map((source, index) => window.TranslationMemory.normalizeUnit({ id: 'inline-tm-' + index,
    source, target: targets[index], gameScope: editor.gameVersion, context: window.TranslationMemory.contextFor(desc, index), revision: 2, localRevision: 3 }));
  window.OfflineStore.getTranslationMemory = async () => ({ units, tombstones: [], conflicts: [], localVersion: 1 });
  editor.acceptTranslationMemory(await window.OfflineStore.getTranslationMemory());
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true); assert.equal(editor.editorSessionActive, true);
  await editor.ensureTMWorker().waitReady({ generation: editor.tmGeneration });
  t.after(() => { clearTimeout(editor._draftTimer); editor._tmWorker?.dispose(); });
  return { ...h, units };
}

test('inline TM insertion persists a scoped whole-entry table/multiline draft without staging baseline text', async t => {
  const source = 'Head\\nFoot@{0}', target = 'หัว\\nเท้า@{0}';
  const { editor, desc, records, calls, window } = await inlineTMFixture(t, { sources: [source], targets: [target] });
  const baseline = copy(editor._workspaceSourceBaseline), committed = copy(desc.translations);
  editor.openEditorTM(0); await editor.queryTranslationMemory();
  assert.equal(editor.tmMatches[0].score, 101);
  await editor.useTMMatch();
  assert.deepEqual(copy(editor.serializeEditorTranslations()), [target]); assert.equal(editor.editorBlocks[0].tableColumns.length, 2);
  assert.equal(editor.editorBlocks[0].tableColumns[0].translation, 'หัว\nเท้า');
  assert.equal(editor.inlineDraftHasChanges, true); assert.equal(calls.promotions.length, 0);
  await editor.flushEditorDraft();
  const record = records.get(editor._draftSession.key);
  assert.equal(record.state, 'active'); assert.deepEqual(record.translations, [target]);
  assert.deepEqual([record.profile, record.game, record.branchId, record.sourceHash, record.language, record.filepath],
    ['guest', 'poe1', 'default', 'source-a', 'Thai', desc.filepath]);
  assert.equal(!!window.WorkspaceState.workspaceFile(editor.localDescs, editor.workspaceSourceFile(desc.filepath), 'Thai').staged, false);
  assert.deepEqual(desc.translations, committed); assert.deepEqual(editor._workspaceSourceBaseline, baseline);
});

test('inline TM prefill persists only selected blank exact entries and preserves existing text without staging', async t => {
  const sources = ['Head\\nFoot@{0}', 'Life', 'Existing'];
  const { editor, desc, records, calls } = await inlineTMFixture(t, { sources, translations: ['', '', 'keep existing'],
    targets: ['หัว\\nเท้า@{0}', 'พลังชีวิต', 'do not replace'] });
  const original = copy(desc.translations);
  await editor.previewTMPrefill();
  assert.deepEqual(copy(editor.tmPrefillRows.map(row => [row.index, row.match.score])), [[0, 101], [1, 101]]);
  editor.tmPrefillRows[1].selected = false;
  await editor.applyTMPrefill(); await editor.flushEditorDraft();
  assert.deepEqual(copy(editor.serializeEditorTranslations()), ['หัว\\nเท้า@{0}', '', 'keep existing']);
  assert.deepEqual(records.get(editor._draftSession.key).translations, ['หัว\\nเท้า@{0}', '', 'keep existing']);
  assert.equal(calls.promotions.length, 0); assert.deepEqual(desc.translations, original);
});

test('inline TM prefill retains the active row when its disabled trigger blurs during worker preparation', async t => {
  const { editor, document, records, calls } = await inlineTMFixture(t, { sources: ['Damage', 'Life'], targets: ['remembered damage', 'remembered life'] });
  const readiness = deferred(), worker = editor.ensureTMWorker(), waitReady = worker.waitReady.bind(worker), session = editor._draftSession;
  worker.waitReady = async options => { await readiness.promise; return waitReady(options); };
  const body = { closest() { return null; } };
  const panel = { closest(selector) { return selector.includes('[data-inline-focus-surface]') ? panel : null; },
    focus(options) { assert.equal(options.preventScroll, true); document.activeElement = panel; } };
  const trigger = { closest: selector => panel.closest(selector) };
  editor.$refs.tmResultsPanel = panel; document.activeElement = trigger;
  const preparing = editor.previewTMPrefill();
  assert.equal(editor.tmBusy, true);
  // Browsers can move focus to BODY when Vue disables the initiating button.
  // A deliberate panel focus before disabling must preserve the inline session.
  if (document.activeElement === trigger) document.activeElement = body;
  editor.inlineRowFocusOut({ relatedTarget: null });
  await settleFocus();
  assert.equal(editor.inlineActive, true); assert.equal(editor._draftSession, session);
  assert.equal(editor.inlineFocusContains(document.activeElement), true); assert.equal(editor.tmPrefillVisible, false);
  readiness.resolve(); await preparing;
  assert.equal(editor.tmPrefillVisible, true); assert.equal(editor.tmPrefillRows.length, 2);
  await editor.applyTMPrefill(); await editor.flushEditorDraft();
  assert.equal(editor.inlineActive, true); assert.equal(editor._draftSession, session);
  assert.deepEqual(records.get(session.key).translations, ['remembered damage', 'remembered life']);
  assert.equal(calls.promotions.length, 0);
});

test('inline TM prefill focuses its first checkbox and cancel or apply returns to the current table column', async t => {
  for (const action of ['cancel', 'apply']) await t.test(action, async t => {
    const { editor, desc, document, records, calls } = await inlineTMFixture(t, {
      sources: ['Life', 'Head\\nFoot@{0}'], targets: ['remembered life', 'หัว\\nเท้า@{0}'] });
    editor.setEditorFocus(1, 1);
    const session = editor._draftSession, requests = [], row = { dataset: { filepath: desc.filepath } };
    const field = { closest(selector) { return selector === 'tr[data-filepath]' ? row : null; },
      focus(options) { assert.equal(options.preventScroll, true); document.activeElement = field; } };
    const checkbox = { closest(selector) { return selector.includes('[data-inline-focus-surface]') ? checkbox : null; },
      focus(options) { assert.equal(options.preventScroll, true); document.activeElement = checkbox; } };
    editor.getEditorRef = (...args) => { requests.push(args); return field; };
    editor.$refs.tmPrefillDialog = { querySelector(selector) { assert.equal(selector, 'input[type="checkbox"]'); return checkbox; } };
    document.activeElement = field;
    await editor.previewTMPrefill();
    assert.equal(document.activeElement, checkbox); assert.equal(editor.tmPrefillVisible, true);
    editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
    assert.equal(editor.inlineActive, true); assert.equal(editor._draftSession, session);
    // Removing the dialog would leave BODY active unless closing restores the field.
    document.activeElement = { closest() { return null; } };
    await (action === 'cancel' ? editor.closeTMPrefill() : editor.applyTMPrefill());
    assert.equal(editor.tmPrefillVisible, false); assert.equal(document.activeElement, field);
    assert.deepEqual(requests.at(-1), ['translation', 1, 1]);
    editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
    assert.equal(editor.inlineActive, true); assert.equal(editor._draftSession, session);
    await editor.flushEditorDraft();
    if (action === 'apply') assert.deepEqual(records.get(session.key).translations, ['remembered life', 'หัว\\nเท้า@{0}']);
    else { assert.equal(records.size, 0); assert.deepEqual(copy(editor.serializeEditorTranslations()), ['', '']); }
    assert.equal(calls.promotions.length, 0); assert.deepEqual(desc.translations.Thai, ['', '']);
  });
});

test('an empty inline TM prefill preview focuses its close button', async t => {
  const { editor, document } = await inlineTMFixture(t, { translations: ['existing draft'] });
  const close = { closest(selector) { return selector.includes('[data-inline-focus-surface]') ? close : null; },
    focus(options) { assert.equal(options.preventScroll, true); document.activeElement = close; } };
  editor.$refs.tmPrefillDialog = { querySelector() { return null; } }; editor.$refs.tmPrefillClose = close;
  await editor.previewTMPrefill();
  assert.equal(editor.tmPrefillRows.length, 0); assert.equal(editor.tmPrefillVisible, true);
  assert.equal(document.activeElement, close);
  editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
  assert.equal(editor.inlineActive, true);
});

test('a delayed inline TM prefill preview cannot focus its dialog after the active row is replaced', async t => {
  const { editor, document } = await inlineTMFixture(t), frame = deferred(), waiting = deferred(), nextTick = editor.$nextTick;
  let dialogFocus = 0;
  editor.$refs.tmPrefillDialog = { querySelector() { return { focus() { dialogFocus++; } }; } };
  editor.$nextTick = () => { waiting.resolve(); return frame.promise; };
  const opening = editor.previewTMPrefill(); await waiting.promise;
  editor.$nextTick = nextTick;
  assert.equal(await editor.activateInlineRow(editor.descs[1].filepath), true);
  const replacementFocus = {}; document.activeElement = replacementFocus;
  frame.resolve(); await opening;
  assert.equal(dialogFocus, 0); assert.equal(document.activeElement, replacementFocus);
  assert.equal(editor.editorCurrentEditingDesc.filepath, editor.descs[1].filepath);
});

test('a delayed inline TM prefill close cannot refocus a replacement session for the same file', async t => {
  for (const action of ['cancel', 'apply']) await t.test(action, async t => {
    const { editor, desc, document, calls } = await inlineTMFixture(t), frame = deferred(), waiting = deferred();
    await editor.previewTMPrefill();
    const session = editor._draftSession, key = editor.tmFileKey(), nextTick = editor.$nextTick;
    editor.$nextTick = () => { waiting.resolve(); return frame.promise; };
    const closing = action === 'cancel' ? editor.closeTMPrefill() : editor.applyTMPrefill();
    await waiting.promise; editor.$nextTick = nextTick;
    assert.equal(editor.tmPrefillVisible, false);
    assert.equal(await editor.finishInlineSession({ promote: false }), true);
    assert.equal(await editor.activateInlineRow(desc.filepath), true);
    assert.notEqual(editor._draftSession, session); assert.equal(editor.tmFileKey(), key);
    const replacementFocus = {}, focusBefore = calls.focused; document.activeElement = replacementFocus;
    frame.resolve(); await closing;
    assert.equal(calls.focused, focusBefore); assert.equal(document.activeElement, replacementFocus);
    assert.equal(editor.inlineActive, true); assert.equal(calls.promotions.length, 0);
  });
});

test('opening TM for an active inline entry reveals a hidden sidebar without opening the full editor', async t => {
  const { editor } = await inlineTMFixture(t, { sources: ['Head@{0}', 'Mana@{0}'], targets: ['หัว@{0}', 'มานา@{0}'] });
  let panelFocus = 0; const fieldRequests = [], getField = editor.getEditorRef;
  editor.getEditorRef = (...args) => { fieldRequests.push(args); return getField(...args); };
  editor.$refs.tmResultsPanel = { focus(options) { assert.equal(options.preventScroll, true); panelFocus++; } };
  editor.inlineSidebarVisible = false; editor.editorFocusedColumnIndex = 1;
  await editor.openEditorTM(0, { focusPanel: true }); await editor.queryTranslationMemory();
  assert.equal(editor.inlineSidebarVisible, true); assert.equal(editor.sideTab, 'tm');
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true); assert.equal(editor.tmMatches[0].score, 101);
  assert.equal(panelFocus, 1); assert.equal(editor.editorFocusedColumnIndex, 1);
  await editor.useTMMatch();
  assert.deepEqual(fieldRequests.at(-1), ['translation', 0, 1]);
  await editor.openEditorTM(1, { focusPanel: true }); await editor.queryTranslationMemory();
  assert.equal(editor.editorFocusedIndex, 1); assert.equal(editor.editorFocusedColumnIndex, 0); assert.equal(panelFocus, 2);
});

test('delayed inline TM panel focus is cancelled when the real inline session closes', async t => {
  const { editor } = await inlineTMFixture(t), frame = deferred(); let panelFocus = 0;
  editor.$refs.tmResultsPanel = { focus() { panelFocus++; } };
  editor.$nextTick = () => frame.promise;
  const pending = editor.openEditorTM(0, { focusPanel: true });
  assert.equal(await editor.finishInlineSession({ promote: false }), true);
  frame.resolve(); await pending;
  assert.equal(editor.inlineActive, false); assert.equal(panelFocus, 0);
});

test('an inline TM replacement confirmation cannot insert into a newer file session', async t => {
  const { editor, desc, calls, records } = await inlineTMFixture(t, { translations: ['old draft'], targets: ['remembered'] });
  editor.openEditorTM(0); await editor.queryTranslationMemory();
  const confirm = deferred(); editor.appConfirm = () => confirm.promise;
  const pending = editor.useTMMatch(); await tick();
  const oldBlocks = editor.editorBlocks;
  assert.equal(await editor.activateInlineRow(editor.descs[1].filepath), true);
  const nextBlocks = editor.editorBlocks, focusBefore = calls.focused;
  confirm.resolve(true); await pending;
  assert.equal(oldBlocks[0].translation, 'old draft'); assert.equal(nextBlocks[0].translation, 'translation');
  assert.equal(editor.editorCurrentEditingDesc.filepath, editor.descs[1].filepath); assert.equal(calls.focused, focusBefore);
  assert.equal([...records.values()].some(record => record.translations?.includes('remembered')), false);
  assert.equal(desc.translations.Thai[0], 'old draft');
});

test('an inline TM prefill reviewed for one row cannot populate a newly activated row', async t => {
  const { editor, calls, records } = await inlineTMFixture(t, { sources: ['Damage', 'Life'], targets: ['remembered damage', 'remembered life'] });
  await editor.previewTMPrefill(); assert.equal(editor.tmPrefillRows.length, 2);
  assert.equal(await editor.activateInlineRow(editor.descs[1].filepath), true);
  const nextBlocks = editor.editorBlocks;
  await editor.applyTMPrefill();
  assert.equal(nextBlocks[0].translation, 'translation'); assert.equal(calls.promotions.length, 0); assert.equal(records.size, 0);
});

async function stagedDeletionFixture({ inline = false } = {}) {
  const h = harness(), { editor, desc, window, calls } = h;
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['staged translation'] }, 'Thai',
    { source: editor.workspaceSourceFile(desc.filepath), sourceHash: editor.sourceIdentity, game: editor.gameVersion });
  editor.applyWorkspaceOverlay();
  assert.equal(await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath)), true);
  calls.deletions = [];
  editor.persistStagedDeletion = async (selected, base, context) => {
    calls.deletions.push({ filepath: selected.filepath, base: copy(base), context });
    delete editor.localDescs.staged[context.language][selected.filepath];
    editor.applyWorkspaceOverlay();
    return { status: 'local', durable: true };
  };
  editor.rebaseEditorAfterCommit = window.CollaborationIntegration.mixin.methods.rebaseEditorAfterCommit;
  return h;
}

function enableDeletionWorker(h) {
  const { editor, window, context, calls, records } = h;
  calls.storage = [];
  calls.submissions = [];
  window.OfflineStore.putSaveSubmission = async batch => {
    const record = { batch: copy(batch), state: 'pending' }; calls.submissions.push(record); return record;
  };
  window.OfflineStore.updateSaveSubmission = async (batch, patch) => ({ batch: copy(batch), ...patch });
  context.crypto = require('node:crypto').webcrypto;
  window.PendingSaves = require('../public/pendingSaves.js');
  window.SaveWorkerClient = { create: () => ({
    save: batch => new Promise((resolve, reject) => calls.storage.push({ batch, resolve, reject })),
  }) };
  editor.persistStagedDeletion = window.CollaborationIntegration.mixin.methods.persistStagedDeletion;
  editor.persistTranslationBatch = window.CollaborationIntegration.mixin.methods.persistTranslationBatch;
  h.acknowledge = call => {
    if (call.batch.draft) {
      const record = records.get(call.batch.draft.key);
      if (record?.revision === call.batch.draft.revision) records.set(record.key,
        { ...record, revision: record.revision + ':promoted', state: 'promoted', translations: [] });
    }
    call.resolve({ jobId: call.batch.jobId, status: 'local', files: call.batch.files, draftConsumed: !!call.batch.draft });
  };
  return h;
}

async function waitForDeletionWrite(h, count = 1) {
  for (let attempt = 0; attempt < 25 && h.calls.storage.length < count; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(h.calls.storage.length, count);
  return h.calls.storage[count - 1];
}

for (const inline of [false, true]) {
  test(`${inline ? 'inline' : 'full'} worker-backed save keeps unrelated large-workspace rows through acknowledgement and editor close`, async () => {
    const h = enableDeletionWorker(harness()), { editor, desc, config, window } = h;
    editor.descs = [desc, ...Array.from({ length: 999 }, (_, index) => description('large_' + String(index).padStart(4, '0')))];
    editor._workspaceSourceBaseline = copy(editor.descs);
    editor.localDescs = { sourceHash: editor.sourceIdentity, descs: [], status: {} };
    window.WorkspaceState.initializeWorkspace(editor.localDescs, { source: editor._workspaceSourceBaseline,
      sourceHash: editor.sourceIdentity, game: editor.gameVersion, language: editor.lang });
    editor.selectedFileFilters = ['saved', 'localDraft', 'unchanged'];
    editor.filterDesc = config.methods.filterDesc;
    editor.rebaseEditorAfterCommit = window.CollaborationIntegration.mixin.methods.rebaseEditorAfterCommit;
    editor.filterDesc();
    assert.equal(await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath)), true);
    const untouched = editor.descs.at(-1), snapshot = editor._fileSearchSnapshot;
    const untouchedRecord = snapshot.files.get(untouched.filepath), untouchedRow = untouchedRecord.entry.row;
    const assertUntouched = () => {
      assert.equal(editor._fileSearchSnapshot.files.get(untouched.filepath), untouchedRecord,
        'An unrelated source record must survive the composed Save path.');
      assert.equal(editor.filteredDescs.find(row => row.filepath === untouched.filepath), untouchedRow,
        'An unrelated displayed row must retain its identity rather than being rebuilt.');
    };
    editor.editorBlocks[0].translation = 'Completed translation';
    let settled = false;
    const saving = editor.editorSave({ close: !inline }).then(result => { settled = true; return result; });
    const queuedSave = await waitForDeletionWrite(h);
    assert.equal(settled, !inline, 'Full Save & close releases navigation; inline Save waits for durable staging.');
    assert.equal(queuedSave.batch.deferDisplay, true);
    assert.equal(editor.localDescs.staged[editor.lang]?.[desc.filepath], undefined);
    assert.equal(desc.translations[editor.lang][0], 'translation');
    if (!inline) assert.equal(editor.editorVisible, false);
    assertUntouched();
    h.acknowledge(queuedSave);
    assert.equal(await saving, true);
    await editor._pendingSaves.drain();
    assertUntouched();
    assert.deepEqual(copy(editor.localDescs.staged[editor.lang][desc.filepath].translations), ['Completed translation']);
    assert.equal(editor.inlineDraftRows[desc.filepath], undefined);
    assert.equal(editor._pendingSaves.snapshot().jobs.length, 0);
    if (inline) {
      assert.equal(editor.inlineActive, true);
      assert.equal(await editor.finishInlineSession(), true, 'Leaving the saved inline row must complete normally.');
      assert.equal(editor.inlineActive, false);
      assertUntouched();
    } else assert.equal(editor.editorVisible, false);
    const incremental = JSON.stringify({ rows: editor.filteredDescs, counts: editor.statistic });
    editor.filterDesc();
    assert.equal(JSON.stringify({ rows: editor.filteredDescs, counts: editor.statistic }), incremental,
      'The completed incremental path must remain equivalent to a full rebuild.');
  });
}

for (const inline of [false, true]) {
  test(`${inline ? 'inline' : 'full'} save refreshes its acknowledged draft without listing unrelated drafts`, async () => {
    const h = harness(), { editor, desc, store, calls } = h;
    let listings = 0;
    const list = store.listTranslationDrafts;
    store.listTranslationDrafts = async (...args) => { listings++; return list(...args); };
    const refreshes = [];
    editor.filterDesc = options => { refreshes.push(options); editor.filteredDescs = editor.descs; };
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    const otherScope = editor.editorDraftScope(editor.descs[1].filepath);
    const other = { ...otherScope, key: editor.editorDraftKey(otherScope), id: 'other-draft', revision: 'other-revision',
      state: 'active', translations: ['Unrelated local text'], conflicts: [] };
    h.records.set(other.key, copy(other)); editor.draftRecords = [copy(other)];
    editor.inlineDraftRows[other.filepath] = copy(other);
    editor.editorBlocks[0].translation = 'Completed translation';
    assert.equal(await editor.editorSave({ close: !inline }), true);
    assert.equal(listings, 0, 'Single-key acknowledgements must not read the whole draft collection.');
    assert.equal(editor.inlineDraftRows[desc.filepath], undefined);
    assert.equal(editor.inlineDraftRows[other.filepath].translations[0], 'Unrelated local text');
    assert.equal(editor.draftRecords.length, 1); assert.equal(editor.draftRecords[0].id, other.id);
    assert.equal(calls.promotions[0].options.awaitDurable, true);
    assert.ok(refreshes.some(options => options?.changedFilepaths?.[0] === desc.filepath && options.draftOnly));
  });
}

test('a draft acknowledgement supersedes a stale pending listing without losing unrelated persisted drafts', async () => {
  const h = harness(), { editor, desc, store } = h;
  await editor.activateInlineRow(desc.filepath);
  const otherScope = editor.editorDraftScope(editor.descs[1].filepath);
  const other = { ...otherScope, key: editor.editorDraftKey(otherScope), id: 'other-draft', revision: 'other-revision',
    state: 'active', translations: ['Unrelated local text'], conflicts: [] };
  h.records.set(other.key, copy(other));
  const pending = deferred(), list = store.listTranslationDrafts;
  let listings = 0;
  store.listTranslationDrafts = (...args) => ++listings === 1 ? pending.promise : list(...args);
  const loading = editor.loadEditorDrafts();
  editor.editorBlocks[0].translation = 'New durable draft';
  assert.equal(await editor.flushEditorDraft(), true);
  pending.resolve([]); await loading; await tick();
  assert.equal(listings, 2, 'Only an overlapping stale listing requires a fresh background read.');
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'New durable draft');
  assert.equal(editor.inlineDraftRows[other.filepath].translations[0], 'Unrelated local text');
  assert.equal(editor.draftRecords.find(record => record.key === editor._draftSession.key).translations[0], 'New durable draft');
  assert.equal(editor.draftRecords.length, 2);
});

test('staged deletion is available only for a valid current-language stage in the current source', async () => {
  const h = harness(), { editor, desc, window } = h;
  await editor.editFile(desc.filepath);
  assert.equal(editor.editorHasStagedTranslation, false);
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['other language'] }, 'German', { source: desc });
  assert.equal(editor.editorHasStagedTranslation, false);
  const staged = window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['current staged text'] }, 'Thai', { source: desc });
  assert.equal(editor.editorHasStagedTranslation, true);
  staged.translations = [''];
  assert.equal(editor.editorHasStagedTranslation, false, 'A historical blank stage is inactive and remains recovery work.');
  staged.translations = ['current staged text'];
  staged.sourceHash = 'older-source';
  assert.equal(editor.editorHasStagedTranslation, false);
  staged.sourceHash = editor.sourceIdentity;
  editor.localDescs.sourceHash = 'another-workspace';
  assert.equal(editor.editorHasStagedTranslation, false);
});

function incompleteHistoryFixture() {
  const h = harness(), { editor, desc } = h;
  desc.translations.English = ['Source one', 'Source two'];
  desc.translations.Thai = ['First baseline', 'Second baseline'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  editor.localDescs.workspaceGroupId = 'selected-group';
  editor.managedWorkspaceScope = () => ({ accountId: 'guest', game: editor.gameVersion, branchId: 'default',
    sourceHash: editor.sourceIdentity, groupId: 'selected-group' });
  editor.localDescs.invalidTranslationArchive = { incomplete: { id: 'incomplete', filepath: desc.filepath,
    language: 'Thai', game: 'poe1', accountId: 'guest', branchId: 'default', groupId: 'selected-group',
    sourceHash: editor.sourceIdentity, archivedAt: 123,
    source: { english: [...desc.translations.English] }, stage: { translations: ['Retained first entry', ''] } } };
  return h;
}

test('incomplete SD History recovery creates a retained editable draft without staging its blank entry', async () => {
  const h = incompleteHistoryFixture(), { editor, desc, calls, records } = h;
  await editor.editFile(desc.filepath);
  const archive = copy(editor.localDescs.invalidTranslationArchive), baseline = copy(desc.translations.Thai);
  await editor.refreshHistory();
  const recovery = editor.historyItems.find(item => item.incompleteRecovery);
  assert.ok(recovery); assert.equal(recovery.id, 'invalid-sd:incomplete');
  assert.deepEqual(copy(recovery.translations), ['Retained first entry', '']);
  assert.equal(await editor.restoreHistoryRevision(recovery), true, 'Restore routes incomplete recovery through explicit entry alignment.');
  assert.equal(editor.entryAlignmentReady, true);
  assert.equal(await editor.applyEntryAlignment(), true);
  assert.deepEqual(copy(editor.serializeEditorTranslations()), ['Retained first entry', '']);
  assert.deepEqual(copy(records.get(editor._draftSession.key).translations), ['Retained first entry', '']);
  assert.deepEqual(copy(desc.translations.Thai), baseline);
  assert.equal(editor.editorHasStagedTranslation, false); assert.equal(calls.promotions.length, 0);
  assert.equal(await editor.editorSave({ close: false }), false);
  assert.equal(calls.promotions.length, 0); assert.equal(editor.editorVisible, true);
  assert.deepEqual(copy(editor.localDescs.invalidTranslationArchive), archive, 'Recovery evidence survives alignment and rejected Save.');
});

test('incomplete SD History recovery is hidden outside its account, source, branch, group, language and file', async t => {
  const changes = { account: { accountId: 'other-account' }, source: { sourceHash: 'other-source' },
    branch: { branchId: 'other-branch' }, group: { groupId: 'other-group' }, language: { language: 'German' },
    file: { filepath: 'another-file.txt' } };
  for (const [name, fields] of Object.entries(changes)) await t.test(name, async () => {
    const { editor, desc } = incompleteHistoryFixture();
    Object.assign(editor.localDescs.invalidTranslationArchive.incomplete, fields);
    await editor.editFile(desc.filepath); await editor.refreshHistory();
    assert.equal(editor.historyItems.some(item => item.incompleteRecovery), false);
    assert.equal(editor.editorHasStagedTranslation, false);
  });
  await t.test('source History', async () => {
    const { editor, desc } = incompleteHistoryFixture(); await editor.editFile(desc.filepath);
    editor.historyMode = 'source'; await editor.refreshHistory();
    assert.equal(editor.historyItems.some(item => item.incompleteRecovery), false);
  });
});

test('full and inline Save can complete a rejected blank draft using its original guarded checkpoint', async t => {
  for (const inline of [false, true]) await t.test(inline ? 'inline' : 'full', async () => {
    const { editor, desc, calls, records } = harness();
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    editor.editorBlocks[0].translation = '\\n@\u200b';
    assert.equal(await editor.editorSave({ close: false }), false);
    assert.equal(calls.promotions.length, 0);
    const retained = copy(records.get(editor._draftSession.key)), baseline = copy(editor._workspaceSourceBaseline);
    assert.deepEqual(retained.translations, ['\\n@\u200b']);
    editor.editorBlocks[0].translation = 'Completed translation';
    assert.equal(await editor.editorSave({ close: false }), true);
    const command = calls.promotions[0];
    assert.deepEqual(command.updates[0].lines, ['Completed translation']);
    assert.deepEqual([command.options.draft.id, command.options.draft.revision], [retained.id, retained.revision]);
    assert.equal(command.options.draft.replaceCheckpoint, true, 'Changed submitted text replaces only the captured checkpoint after the durable guard.');
    assert.equal(command.options.checkpoint.revision, retained.revision);
    assert.equal(calls.writes.length, 1, 'Direct Save journals new text without an extra draft write.');
    assert.deepEqual(copy(desc.translations.Thai), ['Completed translation']);
    assert.deepEqual(copy(editor._workspaceSourceBaseline), baseline);
    assert.equal(records.get(retained.key).state, 'promoted');
  });
});

test('staged deletion requires a danger confirmation and declining retains staged text and local drafts', async () => {
  const { editor, calls, desc, records } = await stagedDeletionFixture();
  editor.editorBlocks[0].translation = 'keep my unsaved draft';
  await editor.flushEditorDraft();
  const before = copy(editor.localDescs), drafts = copy([...records.entries()]), writes = calls.writes.length;
  let options;
  editor.appConfirm = async (message, config) => { calls.confirms.push(message); options = config; return false; };
  assert.equal(await editor.deleteEditorStagedTranslation(), false);
  assert.equal(options.danger, true);
  assert.match(options.title, /Delete staged translation/);
  assert.equal(options.confirmLabel, 'Delete staged translation');
  assert.equal(calls.confirms.length, 1); assert.equal(calls.deletions.length, 0);
  assert.equal(calls.writes.length, writes);
  assert.deepEqual(copy(editor.localDescs), before); assert.deepEqual(copy([...records.entries()]), drafts);
  assert.equal(desc.translations.Thai[0], 'staged translation');
  assert.equal(editor.editorBlocks[0].translation, 'keep my unsaved draft');
  assert.equal(editor.editorVisible, true);
});

test('an untracked shared baseline cannot become a staged deletion while private drafts stay recoverable', async () => {
  const h = enableDeletionWorker(await stagedDeletionFixture()), { editor, desc, calls, records } = h;
  editor.editorBlocks[0].translation = 'keep private typing'; await editor.flushEditorDraft();
  const before = copy(editor.localDescs), drafts = copy([...records.entries()]);
  const shared = { ...copy(editor.collaborationFile(desc)), revision: 1, trackedForExport: false };
  editor._collaboration = { fileBase: () => copy(shared) };
  editor.appConfirm = async () => { assert.fail('A mismatched snapshot must be rejected before confirmation'); };
  assert.equal(await editor.deleteEditorStagedTranslation(), false);
  assert.equal(calls.submissions.length, 0); assert.equal(calls.storage.length, 0);
  assert.equal(editor.pendingLocalSaves, 0); assert.equal(editor.localSaveError, '');
  assert.match(editor.collaborationNotice, /local and shared saved translations do not match/);
  assert.deepEqual(copy(editor.localDescs), before); assert.deepEqual(copy([...records.entries()]), drafts);
  assert.equal(editor.editorBlocks[0].translation, 'keep private typing'); assert.equal(editor.editorHasStagedTranslation, true);
});

test('confirmed staged deletion bypasses translation validation and resets a clean editor to its ZIP translation', async t => {
  for (const inline of [false, true]) await t.test(inline ? 'inline editor' : 'full editor', async () => {
    const { editor, calls, desc } = await stagedDeletionFixture({ inline });
    editor.appConfirm = async () => true;
    editor.validateEditor = () => assert.fail('Deleting a stage must not validate the translation');
    editor.editorSaveFindings = () => assert.fail('Deleting a stage must not run ordinary Save diagnostics');
    assert.equal(await editor.deleteEditorStagedTranslation(), true);
    assert.equal(calls.deletions.length, 1); assert.equal(calls.promotions.length, 0);
    assert.equal(editor.editorHasStagedTranslation, false);
    assert.equal(desc.translations.Thai[0], 'translation'); assert.equal(desc.hasChanges, false);
    assert.equal(editor.editorBlocks[0].translation, 'translation');
    assert.equal(editor.editorOriginalTranslations[0], 'translation');
    assert.equal(editor.editorSessionActive, true);
    assert.equal(editor.inlineActive, inline); assert.equal(editor.editorVisible, !inline);
    assert.equal(editor.editorCurrentEditingDesc.filepath, desc.filepath);
  });
});

test('clean staged deletion rebuilds every original ZIP entry including extra translation entries', async t => {
  for (const inline of [false, true]) await t.test(inline ? 'inline editor' : 'full editor', async () => {
    const h = await stagedDeletionFixture({ inline }), { editor, desc } = h;
    const baseline = editor.workspaceSourceFile(desc.filepath);
    baseline.translations.Thai = ['ZIP first', 'ZIP extra\\nline', 'ZIP third'];
    assert.equal(editor.editorBlocks.length, 1);
    editor.appConfirm = async () => true;
    assert.equal(await editor.deleteEditorStagedTranslation(), true);
    assert.deepEqual(copy(desc.translations.Thai), baseline.translations.Thai);
    assert.equal(editor.editorBlocks.length, 3);
    assert.deepEqual(copy(editor.serializeEditorTranslations()), baseline.translations.Thai);
    assert.deepEqual(copy(editor.editorOriginalTranslations), ['ZIP first', 'ZIP extra\nline', 'ZIP third']);
    assert.equal(editor.editorBlocks[1].english, ''); assert.equal(editor.editorBlocks[1].isMultiline, true);
    assert.equal(editor.editorHaveChanges(), false); assert.equal(editor.editorSessionActive, true);
    assert.deepEqual(copy(editor._draftSession.base.translations), baseline.translations.Thai);
  });
});

test('retrying an uncertain staged deletion rebases the retained same-editor draft before its next save', async () => {
  const h = enableDeletionWorker(await stagedDeletionFixture()), { editor, desc, calls, records, acknowledge } = h;
  editor.editorBlocks[0].translation = 'retained local draft'; await editor.flushEditorDraft();
  const session = editor._draftSession;
  editor.appConfirm = async () => true;
  const deleting = editor.deleteEditorStagedTranslation(), original = await waitForDeletionWrite(h);
  const payload = JSON.stringify(original.batch);
  original.reject(Object.assign(new Error('Worker acknowledgement was lost'), { durableUnknown: true }));
  assert.equal(await deleting, false);
  assert.equal(editor.editorBlocks[0].translation, 'retained local draft');
  assert.equal(editor.editorOriginalTranslations[0], 'staged translation');
  assert.equal(editor.pendingLocalSaves, 1); assert.equal(editor.editorHasStagedTranslation, true);
  const retrying = editor.retryPendingSaves(), retried = await waitForDeletionWrite(h, 2);
  assert.equal(JSON.stringify(retried.batch), payload);
  acknowledge(retried); await retrying;
  assert.equal(editor.pendingLocalSaves, 0); assert.equal(editor.editorHasStagedTranslation, false);
  assert.equal(editor._draftSession, session); assert.equal(editor.editorVisible, true);
  assert.equal(editor.editorBlocks[0].translation, 'retained local draft');
  assert.deepEqual(copy(editor.editorOriginalTranslations), ['translation']);
  assert.deepEqual(copy(session.base.translations), ['translation']);
  assert.deepEqual(records.get(session.key).base.translations, ['translation']);
  assert.equal(records.get(session.key).translations[0], 'retained local draft');
  assert.equal(desc.translations.Thai[0], 'translation');
  const saving = editor.editorSave({ close: false }), nextSave = await waitForDeletionWrite(h, 3);
  assert.deepEqual(copy(nextSave.batch.draft.base.translations), ['translation']);
  assert.deepEqual(copy(nextSave.batch.files[0].translations), ['retained local draft']);
  acknowledge(nextSave); assert.equal(await saving, true);
  assert.equal(desc.translations.Thai[0], 'retained local draft'); assert.equal(editor.editorVisible, true);
  assert.equal(calls.storage.length, 3);
});

test('a retried staged deletion cannot rebase another editor after its session or scope changes', async t => {
  const changes = {
    session: editor => { editor._draftSession = { ...editor._draftSession }; },
    openRun: editor => { editor._editorOpenRun++; },
    profile: editor => { editor.cloudProfileId = 'other-profile'; },
    language: editor => { editor.lang = 'German'; },
    source: editor => { editor.sourceIdentity = 'other-source'; },
    file: editor => { editor.editorCurrentEditingDesc = editor.descs[1]; },
  };
  for (const [name, change] of Object.entries(changes)) await t.test(name, async () => {
    const h = enableDeletionWorker(await stagedDeletionFixture()), { editor, acknowledge, records } = h;
    editor.editorBlocks[0].translation = 'retained first draft'; await editor.flushEditorDraft();
    editor.appConfirm = async () => true;
    const deleting = editor.deleteEditorStagedTranslation(), original = await waitForDeletionWrite(h);
    original.reject(Object.assign(new Error('Uncertain worker completion'), { durableUnknown: true }));
    assert.equal(await deleting, false);
    change(editor);
    editor.editorBlocks[0].translation = 'new editor draft';
    editor.editorOriginalTranslations = ['new editor committed'];
    const blocks = editor.editorBlocks, session = editor._draftSession, stored = copy([...records.entries()]);
    const retrying = editor.retryPendingSaves(), retried = await waitForDeletionWrite(h, 2);
    acknowledge(retried); await retrying;
    assert.equal(editor.editorBlocks, blocks); assert.equal(editor._draftSession, session);
    assert.equal(editor.editorBlocks[0].translation, 'new editor draft');
    assert.deepEqual(copy(editor.editorOriginalTranslations), ['new editor committed']);
    assert.deepEqual(copy([...records.entries()]), stored);
    assert.equal(editor.editorVisible, true);
  });
});

test('confirmed staged deletion preserves a durable local draft and new typing during the storage acknowledgement', async () => {
  const { editor, calls, desc, records } = await stagedDeletionFixture();
  editor.editorBlocks[0].translation = 'preserved draft'; await editor.flushEditorDraft();
  const session = editor._draftSession, record = copy(records.get(session.key)), gate = deferred(), persist = editor.persistStagedDeletion;
  editor.persistStagedDeletion = async (...args) => { await gate.promise; return persist(...args); };
  editor.appConfirm = async () => true;
  const deleting = editor.deleteEditorStagedTranslation(); await tick();
  assert.equal(editor.editorHasStagedTranslation, true); assert.equal(desc.translations.Thai[0], 'staged translation');
  assert.equal(editor.editorBlocks[0].translation, 'preserved draft');
  editor.editorBlocks[0].translation = 'typed while deleting'; gate.resolve();
  assert.equal(await deleting, true);
  assert.equal(calls.deletions.length, 1); assert.equal(editor._draftSession, session);
  assert.equal(editor.editorBlocks[0].translation, 'typed while deleting'); assert.equal(editor.editorVisible, true);
  assert.equal(desc.translations.Thai[0], 'translation'); assert.equal(editor.editorHasStagedTranslation, false);
  const retained = records.get(session.key);
  assert.equal(retained.state, 'active');
  assert.ok([record.translations[0], 'typed while deleting'].includes(retained.translations[0]));
  assert.equal(calls.promotions.length, 0);
});

test('a failed staged deletion retains the stage, draft and open editor without reporting success', async () => {
  const { editor, calls, desc, records } = await stagedDeletionFixture();
  editor.editorBlocks[0].translation = 'keep this draft'; await editor.flushEditorDraft();
  const workspace = copy(editor.localDescs), before = copy([...records.entries()]);
  editor.appConfirm = async () => true;
  editor.persistStagedDeletion = async () => { throw new Error('Storage quota exhausted'); };
  assert.equal(await editor.deleteEditorStagedTranslation(), false);
  assert.deepEqual(copy(editor.localDescs), workspace);
  assert.deepEqual(copy([...records.entries()]), before);
  assert.equal(desc.translations.Thai[0], 'staged translation'); assert.equal(editor.editorHasStagedTranslation, true);
  assert.equal(editor.editorBlocks[0].translation, 'keep this draft'); assert.equal(editor.editorVisible, true);
  assert.match(editor.collaborationNotice || editor.inlineDraftError || calls.alerts.join(' '), /Storage quota exhausted/);
  assert.equal(calls.promotions.length, 0); assert.equal(editor.editorSaving, false);
});

test('staged deletion confirmations expire after any editor, access, scope or committed-stage change', async t => {
  const changes = {
    profile: h => { h.editor.cloudProfileId = 'other-profile'; },
    game: h => { h.editor.gameVersion = 'poe2'; },
    language: h => { h.editor.lang = 'German'; },
    source: h => { h.editor.sourceIdentity = 'other-source'; },
    account: h => { h.editor.cloudUser.id = 'other-account'; },
    role: h => { h.editor.cloudUser.role = 'manager'; },
    assignment: h => { h.editor.cloudUser.assignmentVersion++; },
    access: h => { h.editor.cloudCanAccessAllLanguages = true; },
    session: h => { h.editor._draftSession = { ...h.editor._draftSession }; },
    openRun: h => { h.editor._editorOpenRun++; },
    file: h => { h.editor.editorCurrentEditingDesc = h.editor.descs[1]; },
    stage: h => { h.editor.localDescs.staged.Thai[h.desc.filepath].translations[0] = 'new peer stage'; },
    localStageWithUnchangedSharedBase: h => { h.editor.localDescs.staged.Thai[h.desc.filepath].translations[0] = 'new local save'; },
    base: h => { h.currentBase.revision++; },
  };
  for (const [name, change] of Object.entries(changes)) await t.test(name, async () => {
    const h = await stagedDeletionFixture(), { editor, calls, desc } = h, gate = deferred();
    editor.cloudUser = { id: 'first-account', role: 'translator', assignmentVersion: 1 };
    editor.cloudCanAccessAllLanguages = false;
    if (name === 'base' || name === 'localStageWithUnchangedSharedBase') {
      h.currentBase = { ...copy(editor.collaborationFile(desc)), revision: 1 };
      editor._collaboration = { fileBase: () => copy(h.currentBase) };
    }
    editor.appConfirm = () => gate.promise;
    const deleting = editor.deleteEditorStagedTranslation(); await tick();
    change(h); gate.resolve(true);
    assert.equal(await deleting, false);
    assert.equal(calls.deletions.length, 0); assert.equal(calls.promotions.length, 0);
    assert.equal(editor.localDescs.staged.Thai[desc.filepath] != null, true);
  });
});

test('row lookups index the raw corpus and only read the selected reactive description', () => {
  const { editor, context } = harness();
  const source = Array.from({ length: 20520 }, (_, index) => description(String(index)));
  let reads = 0;
  const proxies = source.map(desc => new Proxy(desc, { get(target, property) { reads++; return target[property]; } }));
  const corpus = new Proxy(proxies, { get(target, property) { reads++; return target[property]; } });
  context.Vue.toRaw = value => value === corpus ? source : value;
  editor.descs = corpus;
  const row = { filepath: source.at(-1).filepath };
  for (let i = 0; i < 100; i++) assert.equal(editor.getDescByFilepath(row.filepath), proxies.at(-1));
  assert.ok(reads <= 100, 'repeated rendering must not walk or subscribe to the reactive corpus: ' + reads);
  assert.equal(editor.getDescByFilepath('absent.txt'), undefined);
  source.at(-1).translations.Thai[0] = 'peer update';
  assert.equal(editor.getDescByFilepath(row.filepath).translations.Thai[0], 'peer update');
});

test('filepath index follows source replacement, additions, reordering and duplicate first-match semantics', () => {
  const { editor } = harness();
  const first = editor.descs[0], second = editor.descs[1];
  assert.equal(editor.getDescByFilepath(first.filepath), first);
  editor.descs.reverse();
  assert.equal(editor.getDescByFilepath(first.filepath), first);
  const added = description('added'); editor.descs.push(added);
  assert.equal(editor.getDescByFilepath(added.filepath), added);
  const replacement = description('first', 'new source');
  editor.descs = [replacement, second, first];
  assert.equal(editor.getDescByFilepath(first.filepath), replacement);
  editor.descs = [];
  assert.equal(editor.getDescByFilepath(first.filepath), undefined);
});

test('paired inline blocks reuse decoded text while tracking drafts, peer repairs and language/source changes', () => {
  const { editor, desc } = harness();
  desc.translations.English = ['Source\\nline', 'source-only'];
  desc.translations.Thai = ['translation\\nline'];
  let decodes = 0;
  const decode = editor.decodeEscapedNewlines.bind(editor);
  editor.decodeEscapedNewlines = text => { decodes++; return decode(text); };
  const first = editor.inlineRowBlocks(desc);
  assert.equal(first.length, 2); assert.equal(first[0].english, 'Source\nline'); assert.equal(first[1].translation, '');
  assert.equal(decodes, 4);
  for (let i = 0; i < 100; i++) assert.equal(editor.inlineRowBlocks(desc), first);
  assert.equal(decodes, 4, 'popup rerenders reuse decoded blocks in both columns');
  desc.translations.Thai[0] = 'peer update';
  const peer = editor.inlineRowBlocks(desc);
  assert.equal(peer[0].translation, 'peer update'); assert.equal(decodes, 5);
  editor.inlineDraftRows[desc.filepath] = { translations: ['draft', '', 'translation-only'] };
  const draft = editor.inlineRowBlocks(desc);
  assert.equal(draft.length, 3); assert.equal(draft[2].english, ''); assert.equal(draft[2].translation, 'translation-only');
  editor.inlineDraftRows[desc.filepath].translations[0] = 'new draft';
  assert.equal(editor.inlineRowBlocks(desc)[0].translation, 'new draft');
  delete editor.inlineDraftRows[desc.filepath];
  assert.equal(editor.inlineRowBlocks(desc)[0].translation, 'peer update');
  editor.lang = 'German'; desc.translations.German = ['Deutsch'];
  assert.equal(editor.inlineRowBlocks(desc)[0].translation, 'Deutsch');
  editor.descs = [{ ...desc, translations: { English: ['new source'], German: ['neu'] } }];
  assert.equal(editor.inlineRowBlocks(desc)[0].english, 'new source');
  assert.equal(editor.inlineRowBlocks(desc)[0].translation, 'neu');
});

test('inline row activation prepares the shared editing session without showing the full editor', async () => {
  const h = harness(), { editor, desc } = h;
  assert.equal(editor.inlineEditor, true);
  assert.equal(await editor.activateInlineRow(desc.filepath), true, editor.editorLoadError);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false); assert.equal(editor.editorSessionActive, true);
  assert.equal(editor.editorBlocks[0].english, 'Source'); assert.equal(editor.editorBlocks[0].translation, 'translation');
  assert.equal(h.calls.focused, 0); assert.equal(editor._draftSession.scope.filepath, desc.filepath);
});

test('a Dictionary replacement refreshes assistance after inline-to-full handoff without replacing the draft', async () => {
  const { editor, desc, config, calls } = harness();
  editor.dictionary = [{ _id: 'source-term', find: 'Source', replace: 'original suggestion', alts: [], tlnote: 'original note' }];
  assert.equal(await editor.activateInlineRow(desc.filepath), true, editor.editorLoadError);
  const blocks = editor.editorBlocks, session = editor._draftSession, pack = editor.editorDictionaryMatchPack;
  const client = editor.ensureDictionaryWorker(), generation = client.readyGeneration;
  blocks[0].translation = 'draft typed before publication';
  editor.dictionary[0].replace = 'replacement suggestion';
  editor.dictionary[0].tlnote = 'replacement note';
  config.watch.dictionary.handler.call(editor);
  assert.equal(editor.editorDictionaryMatchPack, pack);
  assert.equal(blocks[0].HLs[0].replace, 'original suggestion');
  assert.equal(await editor.openInlineFullEditor(desc.filepath), true, editor.editorLoadError);
  assert.equal(editor.editorBlocks, blocks); assert.equal(editor._draftSession, session);
  await client.waitReady({ generation: generation + 1 });
  blocks[0].translation = 'draft typed while the replacement completed';
  editor.translationInput(blocks[0], 0);
  const run = editor._editorDictionaryRefreshRun = (editor._editorDictionaryRefreshRun || 0) + 1;
  assert.equal(await editor.refreshEditorDictionaryHighlights(run), true);
  assert.equal(editor.editorBlocks, blocks); assert.equal(editor._draftSession, session);
  assert.equal(blocks[0].translation, 'draft typed while the replacement completed');
  assert.equal(blocks[0].HLs[0].replace, 'replacement suggestion');
  assert.match(blocks[0].translationHLter, /draft typed while the replacement completed/);
  assert.equal(editor.editorTranslationReadOnly, false);
  assert.equal(calls.promotions.length, 0, 'Background assistance cannot submit the draft.');
});

async function failedInlineClaimFixture() {
  const h = harness(), { editor, desc, context, window } = h;
  await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'preserved private draft';
  await editor.flushEditorDraft();
  await editor.finishInlineSession({ promote: false });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/collaborationUi.js'), 'utf8'), context);
  editor.collaborationState = window.CollaborationUI.mixin.data().collaborationState;
  editor.collabReceiveState = window.CollaborationUI.mixin.methods.collabReceiveState;
  const claims = [];
  const failure = 'Could not confirm editing availability. Try again.';
  const client = editor._collaboration = {
    lastStatus: { message: '', error: false },
    isEditing() { return false; }, leaveEdit() {},
    fileBase(filepath) { return { filepath, translations: ['translation'] }; },
    snapshot() { return { connected: true, peers: [], conflicts: [], pending: 0 }; },
    async claim(filepath) {
      claims.push(filepath);
      if (claims.length === 1) throw new Error(failure);
      return { granted: true };
    },
  };
  assert.equal(await editor.activateInlineRow(desc.filepath), false);
  assert.equal(editor.inlineActive, true); assert.equal(editor.inlineTransitionBusy, false);
  assert.match(editor.editorLoadError, /Could not confirm editing availability/);
  assert.equal(editor.collaborationNotice, failure); assert.equal(editor.collaborationState.error, failure);
  return { ...h, claims, client, failure };
}

test('selecting the failed inline row again retries its claim and retains its private draft', async () => {
  const { editor, desc, claims, calls } = await failedInlineClaimFixture();
  assert.equal(await editor.activateInlineRow(desc.filepath), true, editor.editorLoadError);
  assert.deepEqual(claims, [desc.filepath, desc.filepath]);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
  assert.equal(editor.editorReady, true); assert.equal(editor.editorLoadError, '');
  assert.equal(editor.collaborationNotice, ''); assert.equal(editor.collaborationState.error, '');
  assert.equal(editor.editorBlocks[0].translation, 'preserved private draft');
  assert.equal(calls.promotions.length, 0);
});

test('opening the full editor from a failed inline row retries instead of transferring its error', async () => {
  const { editor, desc, claims, calls } = await failedInlineClaimFixture();
  assert.equal(await editor.openInlineFullEditor(desc.filepath), true, editor.editorLoadError);
  assert.deepEqual(claims, [desc.filepath, desc.filepath]);
  assert.equal(editor.inlineActive, false); assert.equal(editor.editorVisible, true);
  assert.equal(editor.editorReady, true); assert.equal(editor.editorLoadError, '');
  assert.equal(editor.collaborationNotice, ''); assert.equal(editor.collaborationState.error, '');
  assert.equal(editor.editorBlocks[0].translation, 'preserved private draft');
  assert.equal(calls.promotions.length, 0);
});

test('a successful inline reopen clears only its own failure and retains a separate sync error', async () => {
  const { editor, desc, client } = await failedInlineClaimFixture();
  client.lastStatus = { message: 'Saved translations could not upload.', error: true };
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor.editorLoadError, '');
  assert.equal(editor.collaborationState.error, client.lastStatus.message);
  assert.equal(editor.collaborationNotice, '');
});

test('opening another row does not clear the failed file claim before that file succeeds', async () => {
  const { editor, desc, failure } = await failedInlineClaimFixture();
  assert.equal(await editor.activateInlineRow(editor.descs[1].filepath), true);
  assert.equal(editor.collaborationNotice, failure); assert.equal(editor.collaborationState.error, failure);
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor.collaborationNotice, ''); assert.equal(editor.collaborationState.error, '');
});

test('a late inline claim failure cannot publish into a changed account, branch or client', async () => {
  for (const change of [editor => { editor.cloudUser = { id: 'another-account' }; },
    editor => { editor.branchId = 'another-branch'; }, editor => { editor._collaboration = null; }]) {
    const { editor, desc } = harness(), gate = deferred();
    editor._collaboration = { isEditing() { return false; }, claim() { return gate.promise; }, leaveEdit() {} };
    const opening = editor.activateInlineRow(desc.filepath); await tick();
    change(editor); editor.collaborationNotice = 'Current scope warning';
    gate.reject(new Error('Obsolete connection failure'));
    assert.equal(await opening, false);
    assert.equal(editor.collaborationNotice, 'Current scope warning');
    assert.equal(editor.editorLoadError, ''); assert.equal(editor.editorLoading, false);
    assert.equal(editor.inlineActive, false);
  }
});

test('row Enter opens the full surface, while Enter inside a translation input stays with input handling', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const row = { matches: selector => selector === 'tr[data-filepath]', closest(selector) { return selector === 'tr[data-filepath]' ? row : null; } };
  const event = target => ({ key: 'Enter', target, preventDefault() { this.prevented = true; }, stopPropagation() {} });
  editor.fileTableKeydown(event({ closest: () => row, matches: () => false, tagName: 'INPUT' }));
  await tick(); assert.equal(editor.editorVisible, false);
  editor.fileTableKeydown(event(row)); await tick();
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(h.calls.promotions.length, 0);
});

test('row double-click opens the same draft in the full editor and interactive descendants retain their own behavior', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'continue this draft';
  const session = editor._draftSession;
  for (const control of ['input', 'textarea', 'button', 'a', 'select', '[contenteditable="true"]', '.HLter']) {
    await editor.inlineRowDoubleClick({ target: { closest: selector => selector.split(', ').includes(control) ? { control } : null } }, desc.filepath);
    assert.equal(editor.editorVisible, false, control);
  }
  assert.equal(await editor.inlineRowDoubleClick({ target: { closest: () => null } }, desc.filepath), true);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(editor._draftSession, session); assert.equal(editor.editorBlocks[0].translation, 'continue this draft');
  assert.equal(h.records.get(session.key).translations[0], 'continue this draft');
  assert.equal(h.calls.promotions.length, 0);
});

test('double-click during inline hydration switches the pending session to the full editor without restarting it', async () => {
  const h = harness(), { editor, desc } = h, gate = deferred();
  let reads = 0;
  h.store.getTranslationDraft = async () => { reads++; await gate.promise; return null; };
  const opening = editor.activateInlineRow(desc.filepath); await tick();
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorLoading, true);
  assert.equal(await editor.inlineRowDoubleClick({ target: { closest: () => null } }, desc.filepath), true);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  gate.resolve(); assert.equal(await opening, true);
  assert.equal(reads, 1); assert.equal(editor.editorLoading, false); assert.equal(editor.editorVisible, true);
  assert.equal(h.calls.promotions.length, 0);
});

test('double-clicking another row while the outgoing draft is saving leaves the requested full editor open', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'preserve the outgoing draft';
  const gate = deferred(), put = h.store.putTranslationDraft;
  h.store.putTranslationDraft = async (...args) => { await gate.promise; return put(...args); };
  const filepath = editor.descs[1].filepath;
  const selection = editor.inlineRowClick({ target: { closest: () => null } }, filepath); await tick();
  const opening = editor.inlineRowDoubleClick({ target: { closest: () => null } }, filepath); await tick();
  gate.resolve(); await selection;
  assert.equal(await opening, true);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(editor.editorCurrentEditingDesc.filepath, filepath);
  assert.equal(desc.translations.Thai[0], 'preserve the outgoing draft');
});

test('a different-row full-editor request waits for a pending collaboration claim and keeps its full intent', async () => {
  const h = harness(), { editor, desc } = h, gate = deferred(), claims = [];
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; } };
  editor.claimCollaborationFile = async filepath => { claims.push(filepath); if (filepath === desc.filepath) await gate.promise; return true; };
  const selecting = editor.activateInlineRow(desc.filepath); await tick();
  assert.equal(editor.editorLoading, true); assert.equal(editor.inlineTransitionBusy, true);
  const filepath = editor.descs[1].filepath;
  await editor.inlineRowClick({ target: { closest: () => null } }, filepath);
  const opening = editor.inlineRowDoubleClick({ target: { closest: () => null } }, filepath); await tick();
  gate.resolve(); await selecting;
  assert.equal(await opening, true);
  assert.deepEqual(claims, [desc.filepath, filepath]);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(editor.editorCurrentEditingDesc.filepath, filepath);
});

test('a queued full-editor request cannot open after its account, source, language, game or access context changes', async () => {
  const changes = [editor => { editor.cloudProfileId = 'other-profile'; }, editor => { editor.sourceIdentity = 'other-source'; },
    editor => { editor.lang = 'German'; }, editor => { editor.gameVersion = 'poe2'; },
    editor => { editor.cloudUser = { id: 'other-account', role: 'translator', assignmentVersion: 2 }; },
    editor => { editor.cloudUser.role = 'manager'; }, editor => { editor.cloudUser.assignmentVersion++; },
    editor => { editor._collaboration = null; }];
  for (const change of changes) {
    const h = harness(), { editor, desc } = h, gate = deferred(), claims = [];
    editor.cloudUser = { id: 'first-account', role: 'translator', assignmentVersion: 1 };
    editor._collaboration = { leaveEdit() {}, fileBase() { return null; } };
    editor.claimCollaborationFile = async filepath => { claims.push(filepath); await gate.promise; return true; };
    const selecting = editor.activateInlineRow(desc.filepath); await tick();
    const opening = editor.openInlineFullEditor(editor.descs[1].filepath); await tick();
    change(editor); await editor.draftScopeChanged();
    gate.resolve(); await selecting;
    assert.equal(await opening, false); assert.equal(editor.editorVisible, false);
    assert.deepEqual(claims, [desc.filepath]);
  }
});

test('focusing and leaving unchanged inline text creates neither draft nor staged save', async () => {
  const h = harness(); await h.editor.activateInlineRow(h.desc.filepath);
  assert.equal(await h.editor.finishInlineSession(), true);
  assert.equal(h.calls.writes.length, 0); assert.equal(h.calls.promotions.length, 0); assert.equal(h.records.size, 0);
  assert.equal(h.editor.inlineActive, false); assert.deepEqual(h.desc.translations.Thai, ['translation']);
});

test('inline changes follow live edits, reverts and clears without showing draft controls for valid typing', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.inlineDraftHasChanges, false, 'opening a translated row is not an edit');
  assert.equal(editor.editorDraftBlocked, false);
  editor.editorBlocks[0].translation = 'new draft';
  assert.equal(editor.inlineDraftHasChanges, true, 'detect edits before the draft debounce writes');
  assert.equal(editor.editorDraftBlocked, false);
  await editor.flushEditorDraft();
  assert.equal(editor.editorDraftBlocked, false, 'a durable checkpoint alone does not need draft controls');
  editor.editorBlocks[0].translation = 'translation';
  assert.equal(editor.inlineDraftHasChanges, false, 'reverting to ZIP text removes the edit');
  assert.equal(editor.editorDraftBlocked, false);
  editor.editorBlocks[0].translation = '';
  assert.equal(editor.inlineDraftHasChanges, true, 'clearing an existing translation is a real edit');
  assert.equal(editor.editorDraftBlocked, false, 'missing text can still stage after confirmation');
});

test('discard is offered for live draft errors and hides immediately after correcting them', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  const block = editor.editorBlocks[0];
  block.translationDiagnostics = [{ level: 'error', message: 'Invalid tag' }];
  assert.equal(editor.editorDraftBlocked, false, 'errors in unchanged committed text are not a draft');
  block.translation = 'broken draft';
  assert.equal(editor.editorDraftBlocked, true);
  block.translation = 'corrected draft'; block.translationDiagnostics = [];
  assert.equal(editor.editorDraftBlocked, false, 'stale row findings must not keep the action visible');
  editor.inlineDraftFindings[desc.filepath] = [{ level: 'error', message: 'A staged deletion failed' }];
  assert.equal(editor.editorDraftBlocked, false, 'a deletion failure does not block saving the draft');
});

test('discarding a retained draft restarts the matching editor on the current commit and clears its save warning', async t => {
  for (const surface of ['inline', 'full', 'retained edits']) await t.test(surface, async () => {
    const { editor, desc, calls, records, window } = harness();
    if (surface === 'inline') await editor.activateInlineRow(desc.filepath);
    else await editor.editFile(desc.filepath, true);
    editor.editorBlocks[0].translation = 'draft from the old base';
    await editor.flushEditorDraft();
    const original = editor._draftSession, record = editor.inlineDraftFor(desc.filepath);
    editor._editorCollabBase = copy(record.base);
    const warning = { level: 'error', message: 'Review retained edits', deferredSave: true };
    const deletion = { level: 'error', message: 'Review saved deletion', deferredSave: true, submissionReset: true };
    const other = editor.descs[1].filepath;
    editor.inlineDraftFindings = { [desc.filepath]: [warning, deletion], [other]: [warning] };
    editor.rememberDraftStagingFailure(original.scope, record.translations);
    editor.collaborationNotice = warning.message;
    editor.appConfirm = async () => true;
    editor.refreshDraftCommittedFile = async filepath => {
      assert.equal(filepath, desc.filepath);
      window.WorkspaceState.stageTranslation(editor.localDescs, { filepath, translations: ['newer peer save'] },
        editor.lang, { source: editor.workspaceSourceFile(filepath), sourceHash: editor.sourceIdentity });
      desc.translations.Thai = ['newer peer save'];
      return true;
    };
    editor.draftRecoverySelected = record;
    assert.equal(await (surface === 'retained edits' ? editor.discardRecoveryDraft(record) : editor.discardEditorDraft()), true);
    assert.equal(records.get(record.key).state, 'discarded');
    assert.deepEqual(copy(editor.serializeEditorTranslations()), ['newer peer save']);
    assert.notEqual(editor._draftSession, original); assert.equal(editor._draftSession.record, null);
    assert.equal(editor.inlineActive, surface === 'inline');
    assert.deepEqual(copy(editor._draftSession.base.translations), ['newer peer save']);
    assert.deepEqual(editor.inlineFindingsFor(desc.filepath), [deletion]);
    assert.deepEqual(editor.inlineFindingsFor(other), [warning]);
    assert.equal(editor.collaborationNotice, ''); assert.equal(editor.draftStagingFailures[desc.filepath], undefined);
    editor.editorBlocks[0].translation = 'fresh replacement'; await editor.flushEditorDraft();
    assert.equal(await editor.editorSave({ close: false }), true);
    assert.deepEqual(copy(calls.promotions.at(-1).options.bases[desc.filepath].translations), ['newer peer save']);
  });
});

test('the retained-edits dialog clears only the discarded source and keeps warnings after a revision conflict', async () => {
  const { editor, desc, records } = harness(); await editor.editFile(desc.filepath, true);
  editor.editorBlocks[0].translation = 'retained'; await editor.flushEditorDraft();
  const record = copy(editor.inlineDraftFor(desc.filepath));
  await editor.editorExit();
  const older = { ...record, sourceHash: 'older-source' };
  older.key = editor.editorDraftKey(older); records.set(older.key, older);
  const warning = { level: 'error', message: 'Review retained edits', deferredSave: true };
  editor.inlineDraftFindings[desc.filepath] = [warning]; editor.appConfirm = async () => true;
  let refreshed = 0; editor.refreshDraftCommittedFile = async () => { refreshed++; return true; };
  editor.draftRecoverySelected = older;
  assert.equal(await editor.discardRecoveryDraft(older), true);
  assert.equal(refreshed, 0); assert.deepEqual(editor.inlineFindingsFor(desc.filepath), [warning]);
  editor.draftRecoverySelected = record; records.set(record.key, { ...record, revision: 'newer-revision' });
  assert.equal(await editor.discardRecoveryDraft(record), false);
  assert.equal(editor.draftRecoverySelected, null, 'The obsolete revision cannot be discarded repeatedly from the comparison.');
  assert.deepEqual(editor.inlineFindingsFor(desc.filepath), [warning]);
  assert.equal(records.get(record.key).state, 'active');
  editor.draftRecoverySelected = records.get(record.key);
  assert.equal(await editor.discardRecoveryDraft(editor.draftRecoverySelected), true);
  assert.equal(editor.inlineFindingsFor(desc.filepath).length, 0); assert.equal(editor.editorVisible, false);
});

test('switching language during discard preparation preserves the scoped draft', async () => {
  const { editor, desc, calls, records } = harness(); await editor.editFile(desc.filepath, true);
  editor.editorBlocks[0].translation = 'keep this Thai draft'; await editor.flushEditorDraft();
  const record = editor.inlineDraftFor(desc.filepath), started = deferred(), gate = deferred();
  editor.appConfirm = async () => true;
  editor.refreshDraftCommittedFile = () => { started.resolve(); return gate.promise; };
  const discarding = editor.discardEditorDraft();
  await started.promise; editor.lang = 'German'; gate.resolve(true);
  assert.equal(await discarding, false); assert.equal(calls.discards.length, 0);
  assert.equal(records.get(record.key).state, 'active');
  assert.deepEqual(records.get(record.key).translations, ['keep this Thai draft']);
});

test('a retained-file read completing after a workspace switch cannot replace the new workspace or open its comparison', async () => {
  const { editor, desc, store } = harness();
  const started = deferred(), gate = deferred();
  const scope = editor.editorDraftScope(desc.filepath);
  store.getWorkspaceRecords = async (captured, { filepaths }) => {
    assert.equal(captured.accountId, scope.profile);
    assert.equal(captured.sourceHash, scope.sourceHash);
    assert.deepEqual(copy(filepaths), [desc.filepath]);
    started.resolve();
    return gate.promise;
  };
  store.mergeWorkspaceRecords = () => assert.fail('A stale read must not update the active workspace');
  editor.draftRecoveryVisible = true;
  const selecting = editor.selectDraftRecovery(scope);
  await started.promise;
  editor.sourceIdentity = 'next-source';
  gate.resolve({ ...scope, staged: {} });
  await selecting;
  assert.equal(editor.draftRecoverySelected, null);
  assert.deepEqual(copy(desc.translations.Thai), ['translation']);
});

test('declined warnings expose discard only for the exact declined draft, including after reopening', async () => {
  const { editor, desc, calls } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Review wording' }], confirmations: ['Review wording'] });
  editor.editorSaveConfirmations = () => ['Review wording'];
  editor.editorBlocks[0].translation = 'warning draft';
  assert.equal(editor.editorDraftBlocked, false, 'an unconfirmed warning remains stageable');
  assert.equal(await editor.editorSave({ close: false, automatic: true }), false);
  assert.equal(editor.editorDraftBlocked, true);
  await editor.finishInlineSession({ promote: false }); await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.editorDraftBlocked, true);
  editor.editorBlocks[0].translation = 'changed wording';
  assert.equal(editor.editorDraftBlocked, false);
  calls.confirms.length = 0; editor.appConfirm = async () => true;
  assert.equal(await editor.editorSave({ close: false }), true);
  assert.equal(editor.editorDraftBlocked, false);
});

test('a declined warning no longer shows discard once the current save checks no longer require it', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Review wording' }], confirmations: ['Review wording'] });
  editor.editorSaveConfirmations = () => ['Review wording'];
  const block = editor.editorBlocks[0]; block.translation = 'warning draft';
  assert.equal(await editor.editorSave({ close: false, automatic: true }), false);
  assert.equal(editor.editorDraftBlocked, true);
  editor.editorSaveConfirmations = () => [];
  assert.equal(editor.editorDraftBlocked, false, 'a resolved warning is stageable even when the text did not change');
});

test('failed draft staging exposes discard without leaking to new typing, another row or another language', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  const persist = editor.persistTranslationBatch;
  editor.persistTranslationBatch = async () => { throw new Error('Storage unavailable'); };
  editor.editorBlocks[0].translation = 'failed save';
  assert.equal(await editor.editorSave({ close: false }), false);
  assert.equal(editor.editorDraftBlocked, true);
  editor.editorBlocks[0].translation = 'new typing';
  assert.equal(editor.editorDraftBlocked, false);
  editor.editorBlocks[0].translation = 'failed save';
  await editor.finishInlineSession({ promote: false }); await editor.activateInlineRow(editor.descs[1].filepath);
  editor.editorBlocks[0].translation = 'failed save';
  assert.equal(editor.editorDraftBlocked, false);
  await editor.finishInlineSession({ promote: false }); await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.editorDraftBlocked, true);
  editor.lang = 'German';
  assert.equal(editor.editorDraftBlocked, false);
  editor.lang = 'Thai'; editor.persistTranslationBatch = persist;
  assert.equal(await editor.editorSave({ close: false }), true);
  assert.equal(editor.editorDraftBlocked, false);
});

test('failed inline saves remain visible through metadata refresh, draft reads, unrelated saves and a pending retry', async t => {
  const { editor, desc, store } = harness();
  t.after(() => clearTimeout(editor._draftTimer));
  editor.activeContentGroup = { id: 'group-a', versionId: 'version-a', contentMode: 'statdescription', teams: [] };
  await editor.activateInlineRow(desc.filepath);
  const persist = editor.persistTranslationBatch, listing = store.listTranslationDrafts;
  editor.persistTranslationBatch = async () => { throw new Error('Storage unavailable'); };
  editor.editorBlocks[0].translation = 'failed save';
  assert.equal(await editor.editorSave({ close: false }), false);
  const failure = editor.inlineFindingsFor(desc.filepath).find(item => item.saveFailure);
  assert.match(failure.message, /Storage unavailable/);
  const session = editor._draftSession, blocks = editor.editorBlocks, scope = editor.editorContentGroupScopeKey;
  let reads = 0;
  store.listTranslationDrafts = async (...args) => { reads++; return listing(...args); };
  for (let revision = 1; revision <= 3; revision++) {
    editor.activeContentGroup = { ...copy(editor.activeContentGroup), teams: [{ language: 'Thai', saved: revision }], revision };
    assert.equal(editor.editorContentGroupScopeKey, scope);
    assert.equal(editor._draftSession, session); assert.equal(editor.editorBlocks, blocks);
    assert.equal(editor.inlineFindingsFor(desc.filepath).includes(failure), true);
    assert.ok(editor.draftStagingFailures[desc.filepath]);
  }
  assert.equal(reads, 0);
  await editor.loadEditorDrafts();
  assert.equal(editor.inlineFindingsFor(desc.filepath).includes(failure), true);
  // An automatic checkpoint cleanup must not resolve a failed staging operation.
  editor.editorBlocks[0].translation = 'translation'; await editor.flushEditorDraft();
  assert.equal(editor.inlineFindingsFor(desc.filepath).includes(failure), true);
  editor.editorBlocks[0].translation = 'failed save'; await editor.flushEditorDraft();
  await editor.finishInlineSession({ promote: false });
  await editor.activateInlineRow(editor.descs[1].filepath);
  editor.persistTranslationBatch = persist; editor.editorBlocks[0].translation = 'other file saved';
  assert.equal(await editor.editorSave({ close: false }), true);
  assert.equal(editor.inlineFindingsFor(desc.filepath).includes(failure), true);
  assert.ok(editor.draftStagingFailures[desc.filepath]);
  await editor.finishInlineSession({ promote: false }); await editor.activateInlineRow(desc.filepath);
  const retryGate = deferred(), started = deferred();
  editor.persistTranslationBatch = async (...args) => { started.resolve(); await retryGate.promise; return persist(...args); };
  const retry = editor.editorSave({ close: false }); await started.promise;
  assert.equal(editor.inlineFindingsFor(desc.filepath).includes(failure), true, 'Starting Retry cannot hide the failed operation');
  assert.ok(editor.draftStagingFailures[desc.filepath]);
  retryGate.resolve(); assert.equal(await retry, true);
  assert.deepEqual(copy(editor.inlineFindingsFor(desc.filepath)), []);
  assert.equal(editor.draftStagingFailures[desc.filepath], undefined);
});

test('a real content-group switch clears inline failures and detaches the outgoing draft', async t => {
  const { editor, desc, window } = harness(); t.after(() => clearTimeout(editor._draftTimer));
  editor.activeContentGroup = { id: 'group-a', versionId: 'version-a', contentMode: 'statdescription' };
  await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'outgoing draft';
  editor.inlineDraftFindings[desc.filepath] = [{ level: 'error', message: 'Old save failed', saveFailure: true }];
  editor.rememberDraftStagingFailure(editor.editorDraftScope(desc.filepath), ['outgoing draft']);
  const scope = editor.editorContentGroupScopeKey;
  editor.activeContentGroup.versionId = 'version-b';
  assert.notEqual(editor.editorContentGroupScopeKey, scope);
  window.InlineEditor.mixin.watch.editorContentGroupScopeKey.call(editor);
  await tick();
  assert.equal(editor._draftSession, null);
  assert.deepEqual(copy(editor.inlineDraftFindings), {}); assert.deepEqual(copy(editor.draftStagingFailures), {});
});

test('empty or incomplete ZIP translations remain unchanged when opened', async t => {
  for (const translations of [undefined, [], [''], ['kept first entry']]) {
    await t.test(JSON.stringify(translations) || 'missing language', async () => {
      const { editor, desc, calls, records } = harness();
      desc.translations.English = ['First source', 'Second source', 'Third source'];
      if (translations) desc.translations.Thai = translations;
      else delete desc.translations.Thai;
      editor._workspaceSourceBaseline = copy(editor.descs);
      await editor.activateInlineRow(desc.filepath);
      assert.equal(editor.editorBlocks.length, 3);
      assert.equal(editor.inlineDraftHasChanges, false, 'missing entries display as blanks without becoming edits');
      assert.equal(calls.writes.length, 0); assert.equal(records.size, 0);
      editor.editorBlocks[2].translation = 'new last entry';
      assert.equal(editor.inlineDraftHasChanges, true);
      editor.editorBlocks[2].translation = '';
      assert.equal(editor.inlineDraftHasChanges, false);
    });
  }
});

test('inline stage link follows live edits, reverts and peer changes to the current staged translation', async () => {
  const { editor, desc, window } = harness(); await editor.activateInlineRow(desc.filepath);
  const staged = window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['translation'] }, 'Thai', { source: desc });
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorBlocks[0].translation = 'new draft';
  assert.equal(editor.inlineDraftHasChanges, true, 'new input must be detected before the draft debounce writes');
  editor.editorBlocks[0].translation = 'translation';
  assert.equal(editor.inlineDraftHasChanges, false);
  staged.translations[0] = 'peer saved text';
  assert.equal(editor.inlineDraftHasChanges, true, 'compare with the current stage, not the session merge base');
  editor.editorBlocks[0].translation = 'peer saved text';
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorBlocks[0].translation = '';
  assert.equal(editor.inlineDraftHasChanges, true, 'clearing staged text can be staged');
});

test('inline stage comparison preserves whitespace around useful text and detects entry-count edits', async () => {
  const { editor, desc, window } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'committed text';
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['committed text'] }, 'Thai', { source: desc });
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorBlocks[0].translation = ' committed text ';
  assert.equal(editor.inlineDraftHasChanges, true, 'whitespace is part of the saved text');
  editor.editorBlocks[0].translation = 'committed text';
  editor.editorBlocks.push({ translation: '' });
  assert.equal(editor.inlineDraftHasChanges, true, 'an extra translation entry is a real edit');
});

test('inline stage comparison uses the selected language and current workspace source', async () => {
  const { editor, desc, window } = harness();
  desc.translations.German = ['ZIP German']; editor.lang = 'German';
  editor._workspaceSourceBaseline = copy(editor.descs);
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['German draft'] }, 'Thai', { source: desc });
  await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.inlineDraftHasChanges, false, 'another language stage does not make untouched ZIP text dirty');
  editor.editorBlocks[0].translation = 'German draft';
  assert.equal(editor.inlineDraftHasChanges, true, 'matching another language stage does not hide the link');
  const staged = window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['German draft'] }, 'German', { source: desc });
  assert.equal(editor.inlineDraftHasChanges, false);
  staged.sourceHash = 'older-source';
  assert.equal(editor.inlineDraftHasChanges, true, 'another source stage is ignored in favor of current ZIP text');
  editor.editorBlocks[0].translation = 'ZIP German';
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorBlocks[0].translation = 'outgoing draft';
  staged.sourceHash = 'source-a'; editor.sourceIdentity = 'source-b';
  assert.equal(editor.inlineDraftHasChanges, false, 'do not offer staging outgoing text during a source switch');
  editor.sourceIdentity = 'source-a'; editor.localDescs.sourceHash = 'another-workspace';
  assert.equal(editor.inlineDraftHasChanges, false, 'do not offer staging against an outgoing workspace');
  editor.localDescs.sourceHash = 'source-a'; editor.inlineActive = false;
  assert.equal(editor.inlineDraftHasChanges, false, 'an inactive inline session cannot offer staging');
});

test('inline stage comparison serializes table columns, placeholders and multiline text against ZIP and staged content', async () => {
  const { editor, desc, window } = harness();
  desc.translations.English = ['First@Second@{0}', 'Source\\nline'];
  desc.translations.Thai = ['first@second@{0}', 'line one\\nline two'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.inlineDraftHasChanges, false, 'opening serialized ZIP entries does not create an edit');
  editor.editorBlocks = [
    { isTable: true, translation: 'stale table cache', tableColumns: [
      { translation: 'first', englishExists: true }, { translation: 'second', englishExists: true },
      { translation: '{0}', englishExists: true },
      { translation: '', englishExists: false } ] },
    { isMultiline: true, translation: 'line one\r\nline two' },
  ];
  assert.equal(editor.inlineDraftHasChanges, false, 'use serialized columns and normalize displayed newlines');
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['first@second@{0}', 'line one\\nline two'] }, 'Thai', { source: desc });
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorBlocks[0].tableColumns[1].translation = 'changed column';
  assert.equal(editor.inlineDraftHasChanges, true);
  editor.editorBlocks[0].tableColumns[1].translation = 'second';
  editor.editorBlocks[1].translation = 'line one\\nline two';
  assert.equal(editor.inlineDraftHasChanges, false, 'literal escaped and displayed multiline values serialize identically');
  editor.editorBlocks[0].tableColumns[2].translation = '{1}';
  assert.equal(editor.inlineDraftHasChanges, true, 'a changed placeholder is still an edit');
});

test('inline stage link stays hidden for untouched table padding, empty separators and displayed newlines', async t => {
  const fixtures = [
    { name: 'partial table', english: 'First@Second', translation: 'first', serialized: 'first@' },
    { name: 'empty table separators', english: 'First@Second', translation: '@', serialized: '' },
    { name: 'literal escaped newlines', english: 'Source\\nline', translation: 'one\\ntwo', serialized: 'one\\ntwo' },
    { name: 'CRLF newlines', english: 'Source\\nline', translation: 'one\r\ntwo', serialized: 'one\\ntwo' },
  ];
  for (const fixture of fixtures) await t.test(fixture.name, async () => {
    const { editor, desc, window } = harness();
    desc.translations.English = [fixture.english]; desc.translations.Thai = [fixture.translation];
    editor._workspaceSourceBaseline = copy(editor.descs);
    await editor.activateInlineRow(desc.filepath);
    assert.deepEqual(copy(editor.serializeEditorTranslations()), [fixture.serialized]);
    assert.equal(editor.inlineDraftHasChanges, false, 'editor display normalization does not make a ZIP translation dirty');
    if (window.StatDescCodec.isBlankTranslation(fixture.translation)) {
      assert.throws(() => window.WorkspaceState.stageTranslation(editor.localDescs,
        { filepath: desc.filepath, translations: [fixture.translation] }, 'Thai', { source: desc }),
      error => error.code === 'SD_TRANSLATION_INVALID');
      assert.equal(editor.editorHasStagedTranslation, false);
      assert.equal(editor.inlineDraftHasChanges, false, 'Untouched invalid ZIP text remains the committed baseline.');
    } else {
      window.WorkspaceState.stageTranslation(editor.localDescs,
        { filepath: desc.filepath, translations: [fixture.translation] }, 'Thai', { source: desc });
      assert.equal(editor.inlineDraftHasChanges, false, 'the same normalization applies to staged translations');
    }
    const field = editor.editorBlocks[0].isTable ? editor.editorBlocks[0].tableColumns[0] : editor.editorBlocks[0];
    const before = field.translation;
    field.translation = 'actual edit';
    assert.equal(editor.inlineDraftHasChanges, true);
    field.translation = before;
    assert.equal(editor.inlineDraftHasChanges, false);
  });
});

test('inline stage link does not appear for loading, failed or outgoing scoped editor sessions', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'edited text';
  assert.equal(editor.inlineDraftHasChanges, true);
  editor.editorLoading = true;
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorLoading = false; editor.editorLoadError = 'Draft storage unavailable';
  assert.equal(editor.inlineDraftHasChanges, false);
  editor.editorLoadError = ''; editor.cloudProfileId = 'another-account';
  assert.equal(editor.inlineDraftHasChanges, false, 'do not offer staging under another account');
  editor.cloudProfileId = 'guest'; editor.lang = 'German';
  assert.equal(editor.inlineDraftHasChanges, false, 'do not compare outgoing Thai text with German committed text');
});

test('a resumed durable inline draft is compared with current committed text rather than its saved merge base', async () => {
  const h = harness(); await h.editor.activateInlineRow(h.desc.filepath);
  h.editor.editorBlocks[0].translation = 'resumed draft'; await h.editor.flushEditorDraft();
  await h.editor.finishInlineSession({ promote: false });
  const { editor, desc, window } = harness({ records: h.records });
  await editor.loadEditorDrafts(); await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.editorBlocks[0].translation, 'resumed draft');
  assert.equal(editor.inlineDraftHasChanges, true);
  const staged = window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['resumed draft'] }, 'Thai', { source: desc });
  assert.equal(editor.inlineDraftHasChanges, false, 'a peer stage matching the resumed draft removes the action');
  staged.translations[0] = 'peer changed again';
  assert.equal(editor.inlineDraftHasChanges, true);
  editor.editorBlocks[0].translation = 'peer changed again';
  assert.equal(editor.inlineDraftHasChanges, false);
});

function assertNoActiveEditorDraft(h, session) {
  const { editor, records, desc } = h;
  assert.notEqual(records.get(session.key)?.state, 'active', 'reverting must not retain an active durable draft');
  assert.equal(editor.inlineDraftFor(desc.filepath), null, 'the row must not display Local draft');
  assert.equal(editor.draftRecords.some(record => record.key === session.key && record.state === 'active'), false);
  assert.equal(editor.draftRecoveryItems.some(record => record.key === session.key), false);
  assert.equal(session.record, null); assert.equal(session.pendingRecord, null);
  assert.equal(!!session.writeError, false); assert.equal(editor.inlineDraftError, '');
}

for (const inline of [true, false]) for (const original of ['', 'translation']) {
  const surface = inline ? 'inline' : 'full', originalName = original ? 'nonempty' : 'empty';
  test(`${surface} editing and reverting ${originalName} text before debounce creates no draft or stage`, async () => {
    const h = harness(), { editor, desc, calls } = h;
    desc.translations.Thai = [original]; editor._workspaceSourceBaseline = copy(editor.descs);
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    const session = editor._draftSession;
    editor.editorBlocks[0].translation = 'temporary typing'; editor.scheduleEditorDraft();
    editor.editorBlocks[0].translation = original; editor.scheduleEditorDraft();
    assert.equal(await editor.flushEditorDraft(), true);
    assertNoActiveEditorDraft(h, session);
    assert.equal(calls.writes.length, 0); assert.equal(calls.discards.length, 0);
    if (inline) assert.equal(await editor.finishInlineSession(), true);
    else await editor.editorExit();
    assert.equal(calls.promotions.length, 0); assert.deepEqual(desc.translations.Thai, [original]);
  });

  test(`${surface} reverting ${originalName} text removes a durable draft and leaves without staging`, async () => {
    const h = harness(), { editor, desc, calls, records } = h;
    desc.translations.Thai = [original]; editor._workspaceSourceBaseline = copy(editor.descs);
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    const session = editor._draftSession;
    editor.editorBlocks[0].translation = 'durable temporary text'; editor.scheduleEditorDraft();
    assert.equal(await editor.flushEditorDraft(), true);
    const revision = records.get(session.key).revision;
    assert.equal(records.get(session.key).state, 'active');
    editor.editorBlocks[0].translation = original; editor.scheduleEditorDraft();
    assert.equal(await editor.flushEditorDraft(), true);
    assertNoActiveEditorDraft(h, session);
    assert.deepEqual(calls.discards, [{ key: session.key, expectedRevision: revision }]);
    assert.equal(session.expectedRevision, records.get(session.key).revision);
    if (inline) assert.equal(await editor.finishInlineSession(), true);
    else await editor.editorExit();
    assert.equal(calls.promotions.length, 0); assert.deepEqual(desc.translations.Thai, [original]);
    editor.editorBlocks = [];
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    assert.equal(editor.editorBlocks[0].translation, original);
    assert.equal(editor._draftSession.record, null);
  });
}

test('reverting while the earlier draft write is in flight discards its acknowledged revision', async () => {
  const h = harness(), { editor, desc, calls, store, records } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession, gate = deferred(), put = store.putTranslationDraft;
  store.putTranslationDraft = async (...args) => { await gate.promise; return put(...args); };
  editor.editorBlocks[0].translation = 'pending temporary text';
  const writing = editor.flushEditorDraft(); await tick();
  assert.equal(editor.draftWritePending, 1);
  editor.editorBlocks[0].translation = 'translation';
  const reverting = editor.flushEditorDraft(); await tick();
  gate.resolve(); assert.equal(await writing, true); assert.equal(await reverting, true);
  assertNoActiveEditorDraft(h, session);
  assert.equal(calls.writes.length, 1, 'the revert should discard, not write another active draft');
  assert.equal(calls.discards[0].expectedRevision, calls.writes[0].record.revision);
  assert.equal(session.expectedRevision, records.get(session.key).revision);
  assert.equal(await editor.finishInlineSession(), true); assert.equal(calls.promotions.length, 0);
});

test('reverting a resumed draft to the committed text removes its saved copy and permits a fresh edit', async () => {
  const previous = harness(); await previous.editor.activateInlineRow(previous.desc.filepath);
  previous.editor.editorBlocks[0].translation = 'resumed local draft'; await previous.editor.flushEditorDraft();
  await previous.editor.finishInlineSession({ promote: false });
  const h = harness({ records: previous.records }), { editor, desc, calls } = h;
  await editor.loadEditorDrafts(); await editor.editFile(desc.filepath);
  const session = editor._draftSession;
  assert.equal(editor.editorBlocks[0].translation, 'resumed local draft');
  editor.editorBlocks[0].translation = 'translation'; assert.equal(await editor.flushEditorDraft(), true);
  assertNoActiveEditorDraft(h, session);
  const discardedRevision = session.expectedRevision;
  editor.editorBlocks[0].translation = 'new edit after revert'; assert.equal(await editor.flushEditorDraft(), true);
  assert.equal(calls.writes[0].options.expectedRevision, discardedRevision);
  assert.equal(h.records.get(session.key).translations[0], 'new edit after revert');
  assert.equal(editor.inlineDraftFor(desc.filepath).translations[0], 'new edit after revert');
});

test('reverting to the current staged translation clears the draft even when ZIP text differs', async t => {
  for (const stagedText of [' current staged text ', 'current staged text']) await t.test(JSON.stringify(stagedText), async () => {
    const h = harness(), { editor, desc, window, calls } = h;
    window.WorkspaceState.stageTranslation(editor.localDescs,
      { filepath: desc.filepath, translations: [stagedText] }, 'Thai', { source: desc });
    editor.applyWorkspaceOverlay(); await editor.activateInlineRow(desc.filepath);
    const session = editor._draftSession;
    editor.editorBlocks[0].translation = 'temporary staged correction'; await editor.flushEditorDraft();
    editor.editorBlocks[0].translation = stagedText; assert.equal(await editor.flushEditorDraft(), true);
    assertNoActiveEditorDraft(h, session);
    assert.equal(editor.editorHasStagedTranslation, true, 'draft cleanup must retain the existing stage');
    assert.equal(await editor.finishInlineSession(), true); assert.equal(calls.promotions.length, 0);
    assert.deepEqual(copy(desc.translations.Thai), [stagedText]);
  });
});

test('typing while reverted draft cleanup is in flight preserves the newer edit behind its discarded revision', async () => {
  const h = harness(), { editor, desc, store, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'first durable edit'; await editor.flushEditorDraft();
  const gate = deferred(), discard = store.discardTranslationDraft;
  store.discardTranslationDraft = async (...args) => { await gate.promise; return discard(...args); };
  editor.editorBlocks[0].translation = 'translation'; const reverting = editor.flushEditorDraft(); await tick();
  editor.editorBlocks[0].translation = 'new typing during cleanup'; const writing = editor.flushEditorDraft(); await tick();
  gate.resolve(); assert.equal(await reverting, true); assert.equal(await writing, true);
  assert.equal(calls.discards.length, 1);
  assert.equal(calls.writes.length, 2);
  assert.equal(calls.writes[1].options.expectedRevision, calls.discards[0].expectedRevision + ':discarded');
  assert.equal(h.records.get(session.key).translations[0], 'new typing during cleanup');
  assert.equal(session.record.translations[0], 'new typing during cleanup');
  assert.equal(editor.inlineDraftFor(desc.filepath).translations[0], 'new typing during cleanup');
  assert.equal(editor.editorBlocks[0].translation, 'new typing during cleanup');
});

for (const phase of ['read', 'discard']) test(`a peer commit during reverted draft ${phase} preserves the visible text as a new draft`, async () => {
  const h = harness(), { editor, desc, store, window, calls, records } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'first local draft'; await editor.flushEditorDraft();
  const gate = deferred(); let reachedGate = false;
  if (phase === 'read') {
    const get = store.getTranslationDraft;
    store.getTranslationDraft = async key => {
      const record = await get(key); reachedGate = true; await gate.promise; return record;
    };
  } else {
    const discard = store.discardTranslationDraft;
    store.discardTranslationDraft = async (...args) => { reachedGate = true; await gate.promise; return discard(...args); };
  }
  editor.editorBlocks[0].translation = 'translation'; const reverting = editor.flushEditorDraft(); await tick();
  assert.equal(reachedGate, true);
  window.WorkspaceState.stageTranslation(editor.localDescs,
    { filepath: desc.filepath, translations: ['peer committed change'] }, 'Thai', { source: desc });
  editor.applyWorkspaceOverlay();
  gate.resolve(); assert.equal(await reverting, true);
  assert.equal(records.get(session.key).state, 'active');
  assert.deepEqual(records.get(session.key).translations, ['translation'], 'reverted text now differs from the peer commit and must remain recoverable');
  assert.equal(session.record.translations[0], 'translation'); assert.equal(editor.editorBlocks[0].translation, 'translation');
  assert.equal(editor.inlineDraftFor(desc.filepath).translations[0], 'translation');
  assert.equal(editor.inlineDraftHasChanges, true); assert.equal(calls.promotions.length, 0);
  assert.equal(calls.discards.length, phase === 'read' ? 0 : 1);
});

test('reopening a detached session during reverted draft cleanup retains its queue and newer typing', async () => {
  const h = harness(), { editor, desc, store, calls, records } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'durable before revert'; await editor.flushEditorDraft();
  const gate = deferred(), discard = store.discardTranslationDraft;
  store.discardTranslationDraft = async (...args) => { await gate.promise; return discard(...args); };
  editor.editorBlocks[0].translation = 'translation'; const reverting = editor.flushEditorDraft(); await tick();
  const detached = editor.detachEditorSessionForScopeChange();
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor._draftSession, session); assert.equal(session.detached, false);
  assert.equal(editor.editorBlocks[0].translation, 'translation');
  editor.editorBlocks[0].translation = 'new edit after reopening'; const writing = editor.flushEditorDraft();
  gate.resolve(); assert.equal(await reverting, true); assert.equal(await detached, true); assert.equal(await writing, true);
  assert.equal(calls.discards.length, 1); assert.equal(calls.writes.length, 2);
  assert.equal(calls.writes[1].options.expectedRevision, calls.writes[0].record.revision + ':discarded');
  assert.equal(records.get(session.key).translations[0], 'new edit after reopening');
  assert.equal(editor._draftSession, session); assert.equal(editor.inlineDraftFor(desc.filepath).translations[0], 'new edit after reopening');
});

test('reverted draft cleanup preserves a different revision written by another tab during discard', async () => {
  const h = harness(), { editor, desc, store, records, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'this tab draft'; await editor.flushEditorDraft();
  const authored = copy(records.get(session.key)), peer = { ...authored, id: 'peer-tab', revision: 'peer-revision', translations: ['peer draft'] };
  const discard = store.discardTranslationDraft;
  store.discardTranslationDraft = async (...args) => { records.set(session.key, copy(peer)); return discard(...args); };
  editor.editorBlocks[0].translation = 'translation'; await editor.flushEditorDraft();
  assert.deepEqual(records.get(session.key), peer, 'cleanup must not delete a newer peer draft');
  assert.equal(calls.discards.length, 1); assert.equal(calls.discards[0].expectedRevision, authored.revision);
  assert.equal(calls.writes.length, 1, 'do not overwrite the conflicting draft with reverted local text');
  assert.equal(calls.promotions.length, 0); assert.equal(session.conflict, true);
  assert.equal(editor.editorBlocks[0].translation, 'translation');
  assert.equal(editor.inlineFindingsFor(desc.filepath).some(finding => finding.level === 'error'), true);
});

test('reverted draft cleanup does not discard an already-known conflict aggregate', async () => {
  const h = harness(), { editor, desc, records, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'authored local draft'; await editor.flushEditorDraft();
  const authored = copy(records.get(session.key)), preserved = { ...authored, id: 'other-tab', revision: 'other-tab-revision', translations: ['other preserved draft'] };
  const aggregate = { ...authored, revision: 'known-conflict', conflicts: [preserved] };
  records.set(session.key, copy(aggregate)); session.expectedRevision = aggregate.revision; session.conflict = true;
  editor.editorBlocks[0].translation = 'translation'; await editor.flushEditorDraft();
  assert.deepEqual(records.get(session.key), aggregate);
  assert.equal(calls.discards.length, 0, 'resolving a conflict requires explicit review');
  assert.equal(calls.writes.length, 1); assert.equal(calls.promotions.length, 0);
  assert.equal(session.conflict, true);
  await editor.loadEditorDrafts();
  assert.deepEqual(copy(editor.draftRecoveryItems.map(record => record.translations[0])), ['authored local draft', 'other preserved draft']);
});

test('failed reverted draft cleanup stays actionable and retries the same stored revision', async () => {
  const h = harness(), { editor, desc, store, records, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'persisted temporary edit'; await editor.flushEditorDraft();
  const authored = copy(records.get(session.key)), discard = store.discardTranslationDraft;
  store.discardTranslationDraft = async () => { throw new Error('draft cleanup unavailable'); };
  editor.editorBlocks[0].translation = 'translation'; assert.equal(await editor.flushEditorDraft(), false);
  assert.deepEqual(records.get(session.key), authored); assert.equal(editor.inlineActive, true);
  assert.equal(editor.editorBlocks[0].translation, 'translation'); assert.match(editor.inlineDraftError, /draft cleanup unavailable/);
  assert.equal(calls.promotions.length, 0);
  store.discardTranslationDraft = discard; assert.equal(await editor.flushEditorDraft(), true);
  assertNoActiveEditorDraft(h, session);
  assert.deepEqual(calls.discards, [{ key: session.key, expectedRevision: authored.revision }]);
});

test('fresh typing after an uncertain cleanup acknowledgement adopts its tombstone revision without a false conflict', async () => {
  const h = harness(), { editor, desc, store, records, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'durable temporary edit'; await editor.flushEditorDraft();
  const authored = copy(records.get(session.key)), discard = store.discardTranslationDraft;
  store.discardTranslationDraft = async (...args) => { await discard(...args); throw new Error('cleanup acknowledgement was lost'); };
  editor.editorBlocks[0].translation = 'translation'; assert.equal(await editor.flushEditorDraft(), false);
  const tombstone = copy(records.get(session.key));
  assert.equal(tombstone.state, 'discarded'); assert.equal(tombstone.consumedRevision, authored.revision);
  assert.equal(session.expectedRevision, authored.revision);
  assert.match(editor.inlineDraftError, /cleanup acknowledgement was lost/);
  editor.editorBlocks[0].translation = 'fresh typing after uncertain cleanup';
  assert.equal(await editor.flushEditorDraft(), true);
  assert.equal(calls.discards.length, 1); assert.equal(calls.writes.length, 2);
  assert.equal(calls.writes[1].options.expectedRevision, tombstone.revision);
  assert.equal(records.get(session.key).state, 'active');
  assert.deepEqual(records.get(session.key).translations, ['fresh typing after uncertain cleanup']);
  assert.equal(session.record.translations[0], 'fresh typing after uncertain cleanup');
  assert.equal(!!session.conflict, false); assert.equal(session.pendingRecord, null); assert.equal(session.writeError, null);
  assert.equal(editor.inlineDraftFor(desc.filepath).translations[0], 'fresh typing after uncertain cleanup');
  assert.equal(editor.inlineDraftError, ''); assert.deepEqual(copy(editor.inlineFindingsFor(desc.filepath)), []);
  assert.equal(calls.promotions.length, 0);
});

test('reverting after an uncertain draft-write acknowledgement removes the authored durable revision without replaying it', async () => {
  const h = harness(), { editor, desc, store, records, calls } = h;
  await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession, put = store.putTranslationDraft;
  store.putTranslationDraft = async (...args) => { await put(...args); throw new Error('draft acknowledgement was lost'); };
  editor.editorBlocks[0].translation = 'durable but unacknowledged edit'; assert.equal(await editor.flushEditorDraft(), false);
  const authored = copy(records.get(session.key));
  assert.equal(session.expectedRevision, null); assert.equal(session.pendingRecord.revision, authored.revision);
  editor.editorBlocks[0].translation = 'translation'; assert.equal(await editor.flushEditorDraft(), true);
  assertNoActiveEditorDraft(h, session);
  assert.equal(calls.writes.length, 1, 'reverting should inspect the uncertain revision instead of replaying a new draft');
  assert.deepEqual(calls.discards, [{ key: session.key, expectedRevision: authored.revision }]);
  assert.equal(await editor.finishInlineSession(), true); assert.equal(calls.promotions.length, 0);
});

test('reverting canonical table, newline and missing-entry display values removes the durable draft', async t => {
  const fixtures = [
    { name: 'partial table', english: ['First@Second'], translations: ['first'] },
    { name: 'empty table separators', english: ['First@Second'], translations: ['@'] },
    { name: 'CRLF text', english: ['Source\\nline'], translations: ['one\r\ntwo'] },
    { name: 'missing entries', english: ['First', 'Second', 'Third'], translations: ['kept first'] },
    { name: 'missing language', english: ['First', 'Second'] },
  ];
  for (const fixture of fixtures) await t.test(fixture.name, async () => {
    const h = harness(), { editor, desc, calls } = h;
    desc.translations.English = fixture.english;
    if (fixture.translations) desc.translations.Thai = fixture.translations;
    else delete desc.translations.Thai;
    editor._workspaceSourceBaseline = copy(editor.descs);
    await editor.activateInlineRow(desc.filepath);
    const session = editor._draftSession, block = editor.editorBlocks.at(-1);
    const field = block.isTable ? block.tableColumns[0] : block, original = field.translation;
    field.translation = 'not yet persisted'; editor.scheduleEditorDraft();
    field.translation = original; editor.scheduleEditorDraft();
    assert.equal(await editor.flushEditorDraft(), true);
    assertNoActiveEditorDraft(h, session);
    assert.equal(calls.writes.length, 0, 'canonical display values must not create a draft when returned before debounce');
    field.translation = 'temporary text'; assert.equal(await editor.flushEditorDraft(), true);
    field.translation = original; assert.equal(await editor.flushEditorDraft(), true);
    assertNoActiveEditorDraft(h, session);
    assert.equal(await editor.finishInlineSession(), true); assert.equal(calls.promotions.length, 0);
    assert.deepEqual(desc.translations.Thai, fixture.translations);
  });
});

test('inline and full editors share one durable draft; closing full editor keeps it without staging', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'local draft';
  await editor.flushEditorDraft(); const session = editor._draftSession;
  assert.equal(await editor.openInlineFullEditor(), true); assert.equal(editor._draftSession, session);
  editor.editorBlocks[0].translation = 'continued in full editor'; await editor.editorExit();
  assert.equal(editor.editorVisible, false); assert.equal(h.calls.promotions.length, 0);
  assert.deepEqual(desc.translations.Thai, ['translation']);
  const restored = harness({ records: h.records }); await restored.editor.loadEditorDrafts(); await restored.editor.activateInlineRow(desc.filepath);
  assert.equal(restored.editor.editorBlocks[0].translation, 'continued in full editor');
  assert.equal(restored.editor.inlineRowBlocks(desc)[0].translation, 'continued in full editor');
});

test('automatic errors remain below the filepath and keep the persisted draft without opening an alert', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'invalid draft';
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Broken tag' }], warnings: [], confirmations: [] });
  assert.equal(await editor.finishInlineSession(), true);
  assert.equal(h.calls.alerts.length, 0); assert.equal(h.calls.promotions.length, 0);
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'invalid draft');
  assert.equal(editor.inlineFindingsFor(desc.filepath)[0].level, 'error'); assert.equal(editor.inlineActive, false);
});

test('declined automatic warning keeps the draft and does not repeat for unchanged text within the session', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'warning draft';
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Check this wording' }], confirmations: ['Check this wording'] });
  assert.equal(await editor.editorSave({ close: false, automatic: true }), false);
  assert.equal(await editor.editorSave({ close: false, automatic: true }), false);
  assert.equal(h.calls.confirms.length, 1); assert.equal(h.calls.promotions.length, 0);
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'warning draft');
  assert.equal(await editor.finishInlineSession(), true); assert.equal(h.calls.confirms.length, 1);
});

test('a declined warning is asked again after the draft text changes', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Warning' }], confirmations: ['Warning'] });
  editor.editorBlocks[0].translation = 'first draft'; await editor.editorSave({ close: false, automatic: true });
  editor.editorBlocks[0].translation = 'second draft'; await editor.editorSave({ close: false, automatic: true });
  assert.equal(h.calls.confirms.length, 2); assert.equal(h.calls.promotions.length, 0);
});

test('scope changes preserve outgoing drafts under their original profile, language and source', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'outgoing draft';
  editor.lang = 'German'; editor.cloudProfileId = 'other-profile'; editor.sourceIdentity = 'source-b';
  await editor.draftScopeChanged();
  assert.equal(editor.inlineActive, false); assert.equal(editor.editorVisible, false);
  assert.equal(h.calls.writes[0].record.profile, 'guest'); assert.equal(h.calls.writes[0].record.language, 'Thai');
  assert.equal(h.calls.writes[0].record.sourceHash, 'source-a'); assert.equal(h.calls.writes[0].record.translations[0], 'outgoing draft');
  assert.deepEqual(Object.keys(editor.inlineDraftRows), []); assert.equal(h.calls.promotions.length, 0);
});

test('stale warning approval cannot promote a draft into a different language or profile', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'guarded draft';
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Warning' }], confirmations: ['Warning'] });
  const prompt = deferred(); editor.appConfirm = () => prompt.promise;
  const saving = editor.editorSave({ close: false, automatic: true }); await tick();
  editor.lang = 'German'; editor.cloudUser = { id: 'other', role: 'translator' }; prompt.resolve(true);
  assert.equal(await saving, false); assert.equal(h.calls.promotions.length, 0);
  assert.equal([...h.records.values()][0].language, 'Thai');
});

test('resuming a draft retains its original merge base after background committed data changes', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'my pending text'; await editor.flushEditorDraft();
  await editor.finishInlineSession({ promote: false });
  desc.translations.Thai = ['new remote text']; await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.editorBlocks[0].translation, 'my pending text');
  assert.deepEqual(copy(editor._draftSession.base.translations), ['translation']);
  assert.deepEqual(copy(editor._editorCollabBase.translations), ['translation']);
  assert.deepEqual(desc.translations.Thai, ['new remote text']);
});

test('failed local draft persistence keeps editing open and leaves committed data alone', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'must not lose';
  h.store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Invalid translation' }], warnings: [], confirmations: [] });
  assert.equal(await editor.finishInlineSession(), false);
  assert.equal(editor.inlineActive, true); assert.match(editor.inlineDraftError, /Quota exceeded/);
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'must not lose');
  assert.deepEqual(desc.translations.Thai, ['translation']); assert.equal(h.calls.promotions.length, 0);
});

test('file tools show Dictionary before opening a file and retain file content after inline focus ends', async () => {
  const { editor, desc } = harness();
  Object.assign(editor, { gameVersionSelected: true, loadingProgress: 100, needsInitialSettings: false });
  editor.dictionary = [{ _id: 'source', find: 'Source', replace: 'translation', alts: [] }];
  assert.equal(editor.editorSessionActive, false);
  assert.equal(editor.editorToolsMounted, true);
  assert.equal(editor.editorToolsVisible, true);
  assert.equal(editor.visibleDictionary.length, 1);
  await editor.activateInlineRow(desc.filepath);
  editor.gamePreviewSourceSegments = [{ type: 'text', text: 'Source' }];
  editor.gamePreviewSegments = [{ type: 'text', text: 'translation' }];
  editor.sideTab = 'preview';
  const blocks = editor.editorBlocks, preview = editor.gamePreviewSegments;
  assert.equal(editor.foundDictionarySet.has('source'), true);
  await editor.finishInlineSession({ promote: false });
  assert.equal(editor.editorSessionActive, false);
  assert.equal(editor.editorToolsVisible, true);
  assert.equal(editor.editorCurrentEditingDesc, desc);
  assert.equal(editor.editorBlocks, blocks);
  assert.equal(editor.gamePreviewSegments, preview);
  assert.equal(editor.foundDictionarySet.has('source'), true);
  assert.equal(editor.sideTab, 'preview');
  editor.inlineSidebarVisible = false;
  assert.equal(editor.editorToolsMounted, true, 'Hiding the sidebar keeps its controls mounted.');
  assert.equal(editor.editorToolsVisible, false);
});

test('retained file tools clear their file context on account, game, branch, source and language changes', async () => {
  for (const [property, value] of [['cloudProfileId', 'another-user'], ['gameVersion', 'poe2'],
    ['branchId', 'another-branch'], ['sourceIdentity', 'another-source'], ['lang', 'German']]) {
    const { editor, desc, config } = harness();
    await editor.activateInlineRow(desc.filepath);
    await editor.finishInlineSession({ promote: false });
    editor.gamePreviewSegments = [{ type: 'text', text: 'old translation' }];
    editor.gamePreviewSourceSegments = [{ type: 'text', text: 'old source' }];
    editor.previewGggVars = { '0': '123' };
    editor.editorLoading = true; editor.editorLoadError = 'Previous file failed';
    const previous = editor.editorToolsScope;
    editor[property] = value;
    assert.notEqual(editor.editorToolsScope, previous);
    config.watch.editorToolsScope.call(editor);
    assert.equal(editor.editorCurrentEditingDesc, null);
    assert.equal(editor.editorReady, true);
    assert.equal(editor.editorBlocks.length, 0);
    assert.equal(editor.editorDictionaryMatchPack, null);
    assert.equal(editor.gamePreviewSourceSegments.length, 0);
    assert.equal(editor.gamePreviewSegments.length, 0);
    assert.equal(Object.keys(editor.previewGggVars).length, 0);
  }
});

test('file tools mount only when their workspace or full-editor hosts exist', () => {
  const { editor } = harness();
  Object.assign(editor, { gameVersionSelected: true, loadingProgress: 100, needsInitialSettings: false });
  for (const [property, value] of [['gameVersionSelected', false], ['versionChooserVisible', true],
    ['loadingProgress', 50], ['needsInitialSettings', true], ['inlineEditor', false]]) {
    const previous = editor[property];
    editor[property] = value;
    assert.equal(editor.editorToolsMounted, false);
    editor[property] = previous;
  }
  editor.inlineEditor = false; editor.editorVisible = true;
  assert.equal(editor.editorToolsMounted, true);
  editor.sideTab = 'history'; editor.inlineEditor = true; editor.editorVisible = false;
  editor.$refs.rawFileDialog = { open: false };
  editor.endDictionaryEdit = editor.closeRawFileDialog = editor.resetEditorFilePathCopy = () => {};
  const { editorVisible } = harness().config.watch;
  editorVisible.call(editor, false);
  assert.equal(editor.sideTab, 'dictionary');
});

test('focus within the active row, sidebar or confirmation belongs to the same session', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const target = kind => ({ closest(selector) {
    if (selector === 'tr[data-filepath]') return kind === 'same' ? { dataset: { filepath: desc.filepath } } : kind === 'other' ? { dataset: { filepath: 'elsewhere' } } : null;
    return kind === 'side' || kind === 'dialog' ? {} : null;
  } });
  for (const kind of ['same', 'side', 'dialog']) assert.equal(editor.inlineFocusContains(target(kind)), true);
  assert.equal(editor.inlineFocusContains(target('other')), false);
});

test('row pointer capture retains the inline layout through focus changes until its click can run', async t => {
  const h = harness(), { editor, desc, document, documentListeners, window } = h;
  window.InlineEditor.mixin.mounted.call(editor); await tick(); await editor.activateInlineRow(desc.filepath);
  t.after(() => window.InlineEditor.mixin.beforeUnmount.call(editor));
  editor.editorBlocks[0].translation = 'preserve until the destination click';
  const next = editor.descs[1], row = { dataset: { filepath: next.filepath } },
    target = { closest: selector => selector.includes('tr[data-filepath]') ? row : null };
  document.activeElement = target;
  for (const name of ['pointerdown', 'pointerup', 'pointercancel']) assert.equal(documentListeners.get(name).capture, true);
  documentListeners.get('pointerdown').handler({ target, pointerId: 7, button: 0, isPrimary: true });
  let activated = 0; editor.activateInlineRow = async () => { activated++; return true; };
  documentListeners.get('focusin').handler({ target });
  await editor.inlineRowFocus({ target }, next.filepath);
  editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
  assert.equal(editor.inlineRowPointerPending(), true); assert.equal(editor.inlineActive, true);
  assert.equal(activated, 0, 'Pointer focus must leave activation to the delivered click.');
  assert.equal(h.calls.promotions.length, 0, 'A held row gesture cannot save or collapse the outgoing editor.');
  let released = false; const settling = editor.waitForInlineRowPointer().then(() => { released = true; });
  documentListeners.get('pointerup').handler({ pointerId: 8 }); await tick();
  assert.equal(released, false, 'Another pointer cannot release this gesture.');
  documentListeners.get('pointerup').handler({ pointerId: 7 });
  assert.equal(editor.inlineRowPointerPending(), true, 'The following click still owns the original row layout.');
  await editor.inlineRowClick({ target }, next.filepath);
  document.activeElement = { closest: selector => selector === 'tr[data-filepath]' ? { dataset: { filepath: desc.filepath } } : null };
  assert.equal(activated, 1); await settling;
  assert.equal(editor.inlineRowPointerPending(), false);
  await editor.inlineRowFocus({ target }, next.filepath);
  assert.equal(activated, 2, 'Keyboard focus keeps its immediate row activation.');
});

test('cancelled row gestures and window blur release deferred inline focusout without losing work', async t => {
  for (const ending of ['pointercancel', 'blur']) {
    const h = harness(), { editor, desc, document, documentListeners, windowListeners, window } = h;
    window.InlineEditor.mixin.mounted.call(editor); await tick(); await editor.activateInlineRow(desc.filepath);
    t.after(() => window.InlineEditor.mixin.beforeUnmount.call(editor));
    editor.editorBlocks[0].translation = 'save after ' + ending;
    const row = { dataset: { filepath: editor.descs[1].filepath } },
      target = { closest: selector => selector.includes('tr[data-filepath]') ? row : null };
    document.activeElement = { closest: () => null };
    documentListeners.get('pointerdown').handler({ target, pointerId: 9, button: 0, isPrimary: true });
    editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
    assert.equal(h.calls.promotions.length, 0, ending); assert.equal(editor.inlineActive, true, ending);
    const settling = editor.waitForInlineRowPointer();
    if (ending === 'blur') windowListeners.get('blur').handler();
    else documentListeners.get(ending).handler({ pointerId: 9 });
    await settling; await settleFocus();
    assert.equal(editor.inlineRowPointerPending(), false, ending);
    assert.equal(editor.inlineActive, false, ending); assert.equal(h.calls.promotions.length, 1, ending);
    assert.equal(desc.translations.Thai[0], 'save after ' + ending);
  }
});

test('a held row gesture cannot close an inline session after its source, account, language or session changes', async t => {
  for (const changed of ['source', 'account', 'language', 'session']) {
    const h = harness(), { editor, desc, document, documentListeners, window } = h;
    window.InlineEditor.mixin.mounted.call(editor); await tick(); await editor.activateInlineRow(desc.filepath);
    t.after(() => window.InlineEditor.mixin.beforeUnmount.call(editor));
    editor.editorBlocks[0].translation = 'recoverable old work';
    const target = { closest: () => ({ dataset: { filepath: editor.descs[1].filepath } }) };
    document.activeElement = { closest: () => null };
    documentListeners.get('pointerdown').handler({ target, pointerId: 2, button: 0, isPrimary: true });
    let closes = 0; editor.finishInlineSession = async () => { closes++; return true; };
    editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
    if (changed === 'source') editor.sourceIdentity = 'replacement-source';
    if (changed === 'account') editor.cloudProfileId = 'replacement-account';
    if (changed === 'language') editor.lang = 'German';
    if (changed === 'session') editor._draftSession = { ...editor._draftSession };
    documentListeners.get('pointerup').handler({ pointerId: 2 }); await settleFocus();
    assert.equal(editor.inlineRowPointerPending(), false, changed); assert.equal(closes, 0, changed);
    assert.equal(editor.inlineActive, true, changed); assert.equal(h.calls.promotions.length, 0, changed);
  }
});

test('nonprimary, right-button and non-row pointer gestures keep normal inline focus behavior', async t => {
  const h = harness(), { editor, documentListeners, window } = h;
  window.InlineEditor.mixin.mounted.call(editor); await tick();
  t.after(() => window.InlineEditor.mixin.beforeUnmount.call(editor));
  const row = { closest: () => ({ dataset: { unitId: 'dialogue-record' } }) };
  for (const event of [{ target: row, button: 2, isPrimary: true }, { target: row, button: 0, isPrimary: false },
    { target: { closest: () => null }, button: 0, isPrimary: true }]) {
    documentListeners.get('pointerdown').handler({ pointerId: 1, ...event });
    assert.equal(editor.inlineRowPointerPending(), false);
  }
  documentListeners.get('pointerdown').handler({ target: row, pointerId: 1, button: 0, isPrimary: true });
  assert.equal(editor.inlineRowPointerPending(), true, 'ClientText rows share the same capture guard.');
  const settling = editor.waitForInlineRowPointer();
  window.InlineEditor.mixin.beforeUnmount.call(editor); await settling;
  assert.equal(editor.inlineRowPointerPending(), false); assert.equal(documentListeners.has('pointerdown'), false);
  assert.equal(documentListeners.has('pointerup'), false); assert.equal(documentListeners.has('pointercancel'), false);
});

test('clicking nonfocusable sidebar content focuses its surface and retains inline editing', async () => {
  const h = harness(), { editor, desc, document } = h;
  h.window.InlineEditor.mixin.mounted.call(editor); await tick(); await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'keep editing while using the sidebar';
  document.body = { closest: () => null }; document.activeElement = document.body;
  let focused = 0;
  const surface = { closest: selector => selector.includes('data-inline-focus-surface') ? surface : null,
    focus(options) { focused++; assert.equal(options.preventScroll, true); document.activeElement = surface; } };
  const background = { closest: selector => selector.includes('[tabindex]') ? surface : null };
  editor.inlineFocusSurfacePointerDown({ button: 0, target: background, currentTarget: surface });
  editor.inlineRowFocusOut({ relatedTarget: null });
  editor._inlineFocusIn({ target: surface });
  await settleFocus();
  assert.equal(editor.inlineActive, true); assert.equal(h.calls.promotions.length, 0);
  assert.equal(editor.editorBlocks[0].translation, 'keep editing while using the sidebar');
  assert.equal(focused, 1);
  const control = { closest: () => control };
  editor.inlineFocusSurfacePointerDown({ button: 0, target: control, currentTarget: surface });
  assert.equal(focused, 1, 'Inputs and buttons must retain their native focus behavior.');
  const disabled = { closest: () => disabled, matches: selector => selector === ':disabled' };
  editor.inlineFocusSurfacePointerDown({ button: 0, target: disabled, currentTarget: surface });
  assert.equal(focused, 2, 'A disabled sidebar control still belongs to the current file.');
  document.activeElement = document.body;
  editor.inlineRowFocusOut({ relatedTarget: null }); await settleFocus();
  assert.equal(editor.inlineActive, false); assert.equal(h.calls.promotions.length, 1);
  assert.equal(desc.translations.Thai[0], 'keep editing while using the sidebar');
});

test('sidebar background retention does not suppress an outside focus or another file selection', async () => {
  const h = harness(), { editor, desc, document } = h;
  h.window.InlineEditor.mixin.mounted.call(editor); await tick(); await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'stage when leaving';
  document.body = { closest: () => null }; document.activeElement = document.body;
  const surface = { closest: selector => selector.includes('data-inline-focus-surface') ? surface : null,
    focus() { document.activeElement = surface; } };
  editor.inlineFocusSurfacePointerDown({ button: 0, target: { closest: () => null }, currentTarget: surface });
  editor.inlineRowFocusOut({ relatedTarget: null });
  const outside = { closest: () => null }; document.activeElement = outside;
  editor._inlineFocusIn({ target: outside }); await settleFocus();
  assert.equal(editor.inlineActive, false); assert.equal(h.calls.promotions.length, 1);
  await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'stage before switching rows';
  await editor.inlineRowClick({ target: { closest: () => null } }, editor.descs[1].filepath);
  assert.equal(editor.editorCurrentEditingDesc.filepath, editor.descs[1].filepath);
  assert.equal(editor.inlineActive, true); assert.equal(h.calls.promotions.length, 2);
});

test('workspace chrome measurements follow header/footer resize and workspace recreation', () => {
  const h = harness(), { editor, context, document } = h;
  let observed = [], disconnected = 0, observer;
  context.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observer = this; }
    observe(target) { observed.push(target); }
    disconnect() { disconnected++; observed = []; }
  };
  let headerHeight = 61.2, footerHeight = 47.1;
  const header = { getBoundingClientRect: () => ({ height: headerHeight }) };
  const footer = { getBoundingClientRect: () => ({ height: footerHeight }) };
  const block = {};
  const workspace = () => { const values = new Map(); return { values, style: {
    getPropertyValue: name => values.get(name), setProperty: (name, value) => values.set(name, value),
  } }; };
  let currentWorkspace = workspace();
  document.querySelector = selector => selector === '.workspace' ? currentWorkspace : selector === '.workspaceHeader' ? header : selector === '.workspaceFooter' ? footer : null;
  document.querySelectorAll = () => [block, header, footer];
  editor.observeInlineBlocks();
  assert.equal(currentWorkspace.values.get('--workspace-header-height'), '62px');
  assert.equal(currentWorkspace.values.get('--workspace-footer-height'), '48px');
  assert.deepEqual(observed, [block, header, footer]);
  headerHeight = 90; footerHeight = 66; observer.callback();
  assert.equal(currentWorkspace.values.get('--workspace-header-height'), '90px');
  assert.equal(currentWorkspace.values.get('--workspace-footer-height'), '66px');
  currentWorkspace = workspace(); editor.observeInlineBlocks();
  assert.equal(currentWorkspace.values.get('--workspace-header-height'), '90px');
  assert.equal(currentWorkspace.values.get('--workspace-footer-height'), '66px');
  assert.equal(disconnected, 2); assert.deepEqual(observed, [block, header, footer]);
});

test('a clean automatic promotion submits the durable draft identity and consumes only after save', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'ready translation';
  await editor.flushEditorDraft();
  assert.equal(await editor.finishInlineSession(), true);
  assert.equal(h.calls.promotions.length, 1); assert.equal(h.calls.confirms.length, 0);
  const submitted = h.calls.promotions[0];
  assert.equal(submitted.options.awaitDurable, true); assert.equal(submitted.options.inline, true);
  assert.equal(submitted.options.draft.id, h.calls.writes[0].record.id);
  assert.equal(submitted.options.draft.revision, h.calls.writes[0].record.revision);
  assert.deepEqual(copy(submitted.options.draft.base.translations), ['translation']);
  assert.deepEqual(copy(desc.translations.Thai), ['ready translation']);
  assert.equal(editor.inlineDraftRows[desc.filepath], undefined);
});

test('opening unchanged display-only placeholders does not create intentional blank saves', async () => {
  const h = harness(), { editor, desc } = h;
  desc.translations.Thai = []; editor._workspaceSourceBaseline = copy(editor.descs);
  await editor.activateInlineRow(desc.filepath); assert.equal(editor.editorBlocks[0].translation, '');
  await editor.finishInlineSession();
  assert.equal(h.calls.writes.length, 0); assert.equal(h.calls.promotions.length, 0);
});

test('Dropped files keep inline edits local and request full-editor review', async () => {
  const h = harness(), { editor, desc, window } = h;
  const old = copy(desc); old.translations.English = ['Older English']; old.translations.Thai = ['Preserved translation'];
  window.WorkspaceState.dropTranslation(editor.localDescs, old, 'Thai', {
    game: 'poe1', originSourceHash: 'old-source', targetSourceHash: 'source-a',
  });
  await editor.activateInlineRow(desc.filepath); editor.editorBlocks[0].translation = 'draft correction';
  await editor.finishInlineSession();
  assert.equal(h.calls.promotions.length, 0); assert.equal(h.calls.writes.length, 1);
  assert.match(editor.inlineFindingsFor(desc.filepath)[0].message, /full editor/);
  assert.ok(window.WorkspaceState.droppedForFile(editor.localDescs, desc.filepath, 'Thai'));
});

test('a failed draft read ends loading and presents a recoverable editor error', async () => {
  const h = harness(); h.store.getTranslationDraft = async () => { throw new Error('Storage unavailable'); };
  assert.equal(await h.editor.activateInlineRow(h.desc.filepath), false);
  assert.equal(h.editor.editorLoading, false); assert.match(h.editor.editorLoadError, /Storage unavailable/);
  assert.equal(h.calls.promotions.length, 0);
});

test('a failed inline preparation retries on the same row without staging its text', async () => {
  const h = harness(), { editor, desc, store } = h;
  const get = store.getTranslationDraft;
  store.getTranslationDraft = async () => { throw new Error('Storage unavailable'); };
  assert.equal(await editor.activateInlineRow(desc.filepath), false);
  store.getTranslationDraft = get;
  assert.equal(await editor.activateInlineRow(desc.filepath), true, editor.editorLoadError);
  assert.equal(editor.editorLoadError, ''); assert.equal(editor.editorReady, true);
  assert.equal(editor.editorBlocks[0].translation, 'translation');
  assert.equal(h.calls.promotions.length, 0);
});

test('late stored draft reads cannot hydrate an editor after its scope changes', async () => {
  const h = harness(), pending = deferred(); h.store.getTranslationDraft = () => pending.promise;
  const opening = h.editor.activateInlineRow(h.desc.filepath); await tick();
  h.editor.lang = 'German'; await h.editor.detachEditorSessionForScopeChange(); pending.resolve(null);
  assert.equal(await opening, false); assert.equal(h.editor.editorVisible, false); assert.equal(h.editor.inlineActive, false);
  assert.equal(h.editor._draftSession, null);
});

test('typing already persisted during an older save rebases the durable draft for the next local save', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'submitted text'; await editor.flushEditorDraft();
  const session = editor._draftSession;
  editor.editorBlocks[0].translation = 'typing continues'; await editor.flushEditorDraft();
  desc.translations.Thai = ['submitted text'];
  await editor.editorDraftCommitted(session, ['submitted text'], { draftConsumed: false });
  const stored = h.records.get(session.key);
  assert.equal(stored.translations[0], 'typing continues');
  assert.deepEqual(copy(stored.base.translations), ['submitted text']);
  assert.equal(editor.editorBlocks[0].translation, 'typing continues');
});

for (const inline of [false, true]) {
  test(`${inline ? 'inline' : 'full'} save retains the conflict aggregate and findings when newer typing competes with another tab`, async () => {
    const h = harness(), { editor, desc, store, records } = h;
    await (inline ? editor.activateInlineRow(desc.filepath) : editor.editFile(desc.filepath));
    editor.editorBlocks[0].translation = 'submitted text'; await editor.flushEditorDraft();
    const session = editor._draftSession, submittedDraft = records.get(session.key);
    records.set(session.key, { ...submittedDraft, state: 'promoted', revision: submittedDraft.revision + ':promoted', translations: [] });
    desc.translations.Thai = ['submitted text']; editor.editorBlocks[0].translation = 'typing continues';
    store.putTranslationDraft = async record => {
      const aggregate = { ...copy(record), id: 'other-tab', revision: 'peer-revision', translations: ['peer text'], conflicts: [copy(record)] };
      records.set(record.key, aggregate);
      return { status: 'conflict', record: copy(aggregate), preserved: copy(record) };
    };
    await editor.editorDraftCommitted(session, ['submitted text'], { draftConsumed: true }, { translations: ['submitted text'] });
    const visible = editor.draftRecords.find(record => record.key === session.key);
    assert.equal(visible.id, 'other-tab'); assert.equal(visible.translations[0], 'peer text');
    assert.equal(visible.conflicts.length, 1); assert.equal(visible.conflicts[0].translations[0], 'typing continues');
    assert.deepEqual(copy(visible), records.get(session.key));
    assert.equal(session.record.translations[0], 'typing continues', 'The editor retains its authored variant.');
    assert.equal(session.conflict, true); assert.equal(editor.editorBlocks[0].translation, 'typing continues');
    assert.match(editor.inlineFindingsFor(desc.filepath)[0].message, /Another tab changed this draft/);
  });
}

test('a failed post-save write of newer typing preserves its pending draft and error findings', async () => {
  const h = harness(), { editor, desc, store, records } = h;
  await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'submitted text'; await editor.flushEditorDraft();
  const session = editor._draftSession, submittedDraft = records.get(session.key);
  records.set(session.key, { ...submittedDraft, state: 'promoted', revision: submittedDraft.revision + ':promoted', translations: [] });
  desc.translations.Thai = ['submitted text']; editor.editorBlocks[0].translation = 'typing continues';
  const findings = [{ level: 'error', message: 'Retained draft finding' }]; editor.inlineDraftFindings[desc.filepath] = findings;
  store.putTranslationDraft = async () => { throw new Error('Storage unavailable'); };
  await editor.editorDraftCommitted(session, ['submitted text'], { draftConsumed: true }, { translations: ['submitted text'] });
  assert.equal(session.pendingRecord.translations[0], 'typing continues');
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'typing continues');
  assert.equal(editor.inlineFindingsFor(desc.filepath), findings);
  assert.match(editor.inlineDraftError, /Storage unavailable/);
  assert.equal(session.writeError.message, 'Storage unavailable');
  assert.equal(records.get(session.key).state, 'promoted');
});

for (const change of [
  { name: 'source', apply(editor) { editor.sourceIdentity = 'source-b'; } },
  { name: 'account', apply(editor) { editor.cloudProfileId = 'account-b'; editor.cloudUser = { id: 'account-b' }; } },
  { name: 'language', apply(editor) { editor.lang = 'German'; } },
]) {
  test(`pending inline finish preserves its old draft and cannot close the next ${change.name} session`, async () => {
    const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
    editor.editorBlocks[0].translation = 'outgoing unsaved text';
    const gate = deferred(), put = h.store.putTranslationDraft;
    h.store.putTranslationDraft = async (...args) => { await gate.promise; return put(...args); };
    const finishing = editor.finishInlineSession({ promote: false }); await tick();
    change.apply(editor);
    const switching = editor.draftScopeChanged();
    assert.equal(editor._draftSession, null);
    await editor.editFile(editor.descs[1].filepath);
    const nextSession = editor._draftSession;
    assert.ok(nextSession); assert.equal(editor.editorVisible, true);
    gate.resolve(); assert.equal(await finishing, false); await switching;
    assert.equal(editor._draftSession, nextSession); assert.equal(editor.editorVisible, true);
    assert.equal(h.calls.promotions.length, 0);
    const preserved = [...h.records.values()].find(record => record.filepath === desc.filepath);
    assert.equal(preserved.profile, 'guest'); assert.equal(preserved.sourceHash, 'source-a'); assert.equal(preserved.language, 'Thai');
    assert.equal(preserved.translations[0], 'outgoing unsaved text');
  });
}

test('scope changes do not display another language draft diagnostics under matching filepaths', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'bad Thai draft';
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Thai error' }], warnings: [], confirmations: [] });
  await editor.finishInlineSession(); assert.equal(editor.inlineFindingsFor(desc.filepath).length, 1);
  editor.lang = 'German'; await editor.draftScopeChanged();
  assert.equal(editor.inlineDraftRows[desc.filepath], undefined);
  assert.equal(editor.inlineFindingsFor(desc.filepath).length, 0);
});

test('a late outgoing-scope draft conflict cannot add findings to the newly selected language', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'outgoing draft';
  const gate = deferred();
  h.store.putTranslationDraft = async record => {
    await gate.promise;
    return { status: 'conflict', record: { ...record, revision: 'other-tab-revision', translations: ['other tab'], conflicts: [record] } };
  };
  const writing = editor.flushEditorDraft(); await tick();
  editor.lang = 'German'; const switching = editor.draftScopeChanged(); gate.resolve();
  await writing; await switching;
  assert.equal(editor.inlineFindingsFor(desc.filepath).length, 0);
  assert.equal(editor.inlineDraftRows[desc.filepath], undefined);
});

test('failed new draft survives scope detachment and reopening when no durable draft exists', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const put = h.store.putTranslationDraft;
  h.store.putTranslationDraft = async () => { throw new Error('Quota exhausted'); };
  editor.editorBlocks[0].translation = 'only recoverable copy';
  assert.equal(await editor.flushEditorDraft(), false);
  const retained = editor._draftSession, pendingId = retained.pendingRecord.id;
  editor.sourceIdentity = 'source-b'; await editor.draftScopeChanged();
  editor.sourceIdentity = 'source-a'; await editor.draftScopeChanged();
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'only recoverable copy');
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor._draftSession, retained); assert.equal(retained.detached, false);
  assert.equal(editor.editorBlocks[0].translation, 'only recoverable copy');
  assert.equal(retained.expectedRevision, null); assert.equal(retained.pendingRecord.id, pendingId);
  h.store.putTranslationDraft = put;
  assert.equal(await editor.flushEditorDraft(), true);
  assert.equal(h.records.get(retained.key).translations[0], 'only recoverable copy');
});

test('reopening retained failed text preserves its original expected revision even if storage changed elsewhere', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'durable older draft'; await editor.flushEditorDraft();
  const durable = copy(editor._draftSession.record);
  h.store.putTranslationDraft = async () => { throw new Error('Write failed'); };
  editor.editorBlocks[0].translation = 'newer failed draft'; await editor.flushEditorDraft();
  const retained = editor._draftSession;
  await editor.detachEditorSessionForScopeChange();
  h.records.set(durable.key, { ...durable, revision: 'another-tab', translations: ['another tab saved'] });
  await editor.activateInlineRow(desc.filepath);
  assert.equal(editor._draftSession, retained); assert.equal(editor.editorBlocks[0].translation, 'newer failed draft');
  assert.equal(retained.expectedRevision, durable.revision);
  assert.deepEqual(copy(retained.base.translations), ['translation']);
  assert.deepEqual(copy(retained.source.translations.English), ['Source']);
});

test('failed draft listing still publishes retained pending recovery rows in their own scope', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  h.store.putTranslationDraft = async () => { throw new Error('Write unavailable'); };
  editor.editorBlocks[0].translation = 'retained pending copy'; await editor.flushEditorDraft();
  await editor.detachEditorSessionForScopeChange(); editor.inlineDraftRows = {}; editor.draftRecords = [];
  h.store.listTranslationDrafts = async () => { throw new Error('Read unavailable'); };
  await editor.loadEditorDrafts();
  assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'retained pending copy');
  assert.equal(editor.draftRecoveryItems[0].translations[0], 'retained pending copy');
  editor.lang = 'German'; await editor.loadEditorDrafts();
  assert.equal(editor.inlineDraftRows[desc.filepath], undefined); assert.equal(editor.draftRecoveryItems.length, 0);
});

test('reopening an in-flight detached session preserves write ordering for further typing', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const gate = deferred(), put = h.store.putTranslationDraft;
  h.store.putTranslationDraft = async (...args) => { await gate.promise; return put(...args); };
  editor.editorBlocks[0].translation = 'first pending text'; const writing = editor.flushEditorDraft(); await tick();
  const retained = editor._draftSession, detached = editor.detachEditorSessionForScopeChange();
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  assert.equal(editor._draftSession, retained); assert.equal(editor.editorBlocks[0].translation, 'first pending text');
  editor.editorBlocks[0].translation = 'typed after reopen'; const nextWrite = editor.flushEditorDraft();
  gate.resolve(); await writing; await detached; assert.equal(await nextWrite, true);
  assert.equal(h.calls.writes.length, 2); assert.equal(h.calls.writes[1].options.expectedRevision, h.calls.writes[0].record.revision);
  assert.equal(h.records.get(retained.key).translations[0], 'typed after reopen');
});

test('closed durable sessions reread current storage instead of reviving discarded text', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'later discarded'; await editor.flushEditorDraft();
  const record = copy(editor._draftSession.record); await editor.finishInlineSession({ promote: false });
  h.records.set(record.key, { ...record, state: 'discarded', revision: record.revision + ':discarded', translations: [] });
  await editor.activateInlineRow(desc.filepath);
  assert.equal(editor.editorBlocks[0].translation, 'translation');
  assert.equal(editor._draftSession.record, null); assert.equal(editor._draftSession.expectedRevision, record.revision + ':discarded');
});

test('beforeunload still protects detached failed drafts after the active error display is cleared', async () => {
  const h = harness(), { editor, desc } = h; h.window.InlineEditor.mixin.mounted.call(editor); await tick();
  await editor.activateInlineRow(desc.filepath);
  h.store.putTranslationDraft = async () => { throw new Error('Quota exhausted'); };
  editor.editorBlocks[0].translation = 'still only in memory'; await editor.flushEditorDraft();
  await editor.detachEditorSessionForScopeChange(); editor.inlineDraftError = '';
  let prevented = false; editor._draftBeforeUnload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test('declined warning is retained across closing and reopening the same draft session', async () => {
  const h = harness(), { editor, desc } = h;
  editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Review warning' }], confirmations: ['Review warning'] });
  await editor.activateInlineRow(desc.filepath); editor.editorBlocks[0].translation = 'warning draft';
  await editor.finishInlineSession(); assert.equal(h.calls.confirms.length, 1);
  await editor.activateInlineRow(desc.filepath); await editor.finishInlineSession();
  assert.equal(h.calls.confirms.length, 1); assert.equal(h.calls.promotions.length, 0);
});

test('explicit Save and next promotes before navigating, while ordinary navigation only keeps a draft', async () => {
  const h = harness(), { editor, desc } = h; await editor.editFile(desc.filepath);
  editor.editorBlocks[0].translation = 'save this before next';
  assert.equal(await editor.saveAndSkipFile(), true);
  assert.equal(h.calls.promotions.length, 1); assert.equal(editor.editorCurrentEditingDesc.filepath, editor.descs[1].filepath);
  assert.deepEqual(copy(desc.translations.Thai), ['save this before next']);
  editor.editorBlocks[0].translation = 'keep this as draft';
  assert.equal(await editor.editFile(desc.filepath), true);
  assert.equal(h.calls.promotions.length, 1);
  assert.equal(editor.inlineDraftRows[editor.descs[1].filepath].translations[0], 'keep this as draft');
  assert.deepEqual(copy(editor.descs[1].translations.Thai), ['translation']);
});

test('conflict retries keep the authored variant and never replace another tab primary draft', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession;
  const primary = { ...session.scope, key: session.key, id: 'tab-a', revision: 'a1', state: 'active',
    translations: ['draft A'], base: copy(session.base), source: copy(session.source), updatedAt: 1, conflicts: [] };
  h.records.set(primary.key, copy(primary));
  h.store.putTranslationDraft = async (record, options) => {
    h.calls.writes.push({ record: copy(record), options: copy(options) });
    const current = h.records.get(primary.key);
    const aggregate = { ...current, revision: record.revision + ':conflict', conflicts: [...current.conflicts, copy(record)] };
    h.records.set(primary.key, aggregate);
    return { status: 'conflict', record: copy(aggregate), preserved: copy(record) };
  };
  editor.editorBlocks[0].translation = 'draft B'; assert.equal(await editor.flushEditorDraft(), true);
  assert.equal(session.record.translations[0], 'draft B'); assert.equal(session.conflict, true);
  assert.equal(editor.editorBlocks[0].translation, 'draft B');
  assert.equal(await editor.editorSave({ close: false }), false);
  assert.equal(await editor.editorSave({ close: false }), false);
  assert.equal(h.calls.writes.length, 1, 'Repeated Stage must not mint identical conflicting variants.');
  assert.equal(h.calls.promotions.length, 0);
  editor.editorBlocks[0].translation = 'draft B continued'; await editor.flushEditorDraft();
  assert.equal(h.calls.writes.length, 2);
  assert.equal(await editor.editFile(editor.descs[1].filepath), true);
  assert.equal(h.calls.writes.length, 2, 'Navigation preserves the same authored variant without a duplicate write.');
  const stored = h.records.get(primary.key);
  assert.equal(stored.translations[0], 'draft A');
  assert.deepEqual(stored.conflicts.map(record => record.translations[0]), ['draft B', 'draft B continued']);
  await editor.openDraftRecovery();
  assert.deepEqual(copy(editor.draftRecoveryItems.map(record => record.translations[0])), ['draft A', 'draft B', 'draft B continued']);
});

test('recovery compares committed text with the preserved draft and cancel keeps the existing draft unchanged', async () => {
  const h = harness(), { editor, desc } = h;
  await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'already editing this'; await editor.flushEditorDraft();
  const stored = copy(h.records.get(editor._draftSession.key)), writes = h.calls.writes.length;
  editor.renderInlineDiffHtml = (oldText, newText) => JSON.stringify([oldText, newText]);
  editor.draftRecoverySelected = { ...stored, translations: ['preserved choice'] };
  await editor.recoverSelectedDraft();
  assert.equal(editor.editorCompareActive, true); assert.equal(editor.editorVisible, true);
  assert.equal(editor.editorBlocks[0].translationDiffHtml, JSON.stringify(['translation', 'preserved choice']));
  assert.equal(editor.draftRecoveryCandidate.originalBlocks[0].translation, 'already editing this');
  await editor.flushEditorDraft(); assert.equal(h.calls.writes.length, writes, 'Preview content must never be autosaved.');
  editor.exitEditorCompareMode(); await tick(); await editor.flushEditorDraft();
  assert.equal(editor.editorCompareActive, false); assert.equal(editor.draftRecoveryCandidate, null);
  assert.equal(editor.editorBlocks[0].translation, 'already editing this');
  assert.deepEqual(h.records.get(stored.key), stored); assert.equal(h.calls.writes.length, writes);
  assert.equal(h.calls.promotions.length, 0);
});

test('recovery includes unmatched source and translation blocks and preserves source/table comparisons', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  const scope = editor.editorDraftScope(desc.filepath);
  editor.renderInlineDiffHtml = (oldText, newText) => JSON.stringify([oldText, newText]);
  editor.draftRecoverySelected = { ...scope, sourceHash: 'older-source', translations: ['preserved@extra column', 'unmatched translation'],
    source: { translations: { English: ['Older@source column', 'Old second block', 'Old third block'] } } };
  await editor.recoverSelectedDraft();
  assert.equal(editor.editorBlocks.length, 3); assert.equal(editor.editorShowEnglishDiff, true);
  assert.equal(editor.editorBlocks[0].translationDiffHtml, JSON.stringify(['translation', 'preserved@extra column']));
  assert.equal(editor.editorBlocks[0].englishDiffHtml, JSON.stringify(['Older@source column', 'Source']));
  assert.equal(editor.editorBlocks[0].translationCompareColumns.length, 2);
  assert.equal(editor.editorBlocks[0].translationCompareColumns[1].translationDiffHtml, JSON.stringify(['', 'extra column']));
  assert.equal(editor.editorBlocks[1].translationDiffHtml, JSON.stringify(['', 'unmatched translation']));
  assert.equal(editor.editorBlocks[2].englishDiffHtml, JSON.stringify(['Old third block', '']));
  assert.equal(h.calls.writes.length, 0); assert.equal(h.calls.promotions.length, 0);
  editor.exitEditorCompareMode(); await tick();
  assert.equal(editor.editorBlocks.length, 1); assert.equal(editor.editorBlocks[0].translation, 'translation');
});

test('recovery rejects a committed base changed during review and leaves current draft plus comparison intact', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'existing local draft'; await editor.flushEditorDraft();
  const stored = copy(h.records.get(editor._draftSession.key));
  editor.draftRecoverySelected = { ...stored, translations: ['selected recovery'] };
  await editor.recoverSelectedDraft(); const candidate = editor.draftRecoveryCandidate;
  editor.localDescs.staged.Thai = { [desc.filepath]: { translations: ['peer changed committed'], sourceHash: editor.sourceIdentity } };
  await editor.applyRecoveredDraft();
  assert.equal(editor.editorCompareActive, true); assert.equal(editor.draftRecoveryCandidate, candidate);
  assert.match(editor.collaborationNotice, /committed translation changed/);
  assert.deepEqual(h.records.get(stored.key), stored); assert.equal(h.calls.promotions.length, 0);
  editor.exitEditorCompareMode(); await tick();
  assert.equal(editor.editorBlocks[0].translation, 'existing local draft');
});

test('direct draft review compares the collaboration base and rejects another shared change during preparation', async () => {
  const h = harness(), { editor, desc } = h;
  await editor.editFile(desc.filepath);
  editor.editorBlocks[0].translation = 'retained translation'; await editor.flushEditorDraft({ force: true });
  const stored = copy(h.records.get(editor._draftSession.key));
  let base = { filepath: desc.filepath, translations: ['shared committed'], trackedForExport: true, needsReview: false, revision: 7 };
  editor._collaboration = { fileBase: () => copy(base) };
  editor.renderInlineDiffHtml = (before, after) => JSON.stringify([before, after]);
  assert.equal(editor.editorDraftBaseChanged, true);
  await editor.reviewEditorDraft();
  const recovery = editor.draftRecoveryCandidate;
  assert.deepEqual(copy(recovery.base), base);
  assert.equal(editor.editorBlocks[0].translationDiffHtml, JSON.stringify(['shared committed', 'retained translation']));
  const gate = deferred(), prepare = editor.prepareMatchedEditorBlocks;
  editor.prepareMatchedEditorBlocks = async (...args) => { await gate.promise; return prepare.apply(editor, args); };
  const applying = editor.applyRecoveredDraft();
  base = { ...base, revision: 8, translations: ['newer shared committed'] }; gate.resolve();
  await applying;
  assert.equal(editor.editorCompareActive, true); assert.equal(editor.draftRecoveryCandidate, recovery);
  assert.match(editor.collaborationNotice, /committed translation changed/);
  assert.deepEqual(h.records.get(stored.key), stored); assert.equal(h.calls.promotions.length, 0);
});

test('direct draft review cannot open a comparison after its context changes while retaining the draft', async () => {
  const h = harness(), { editor, desc } = h; await editor.editFile(desc.filepath);
  const gate = deferred(); editor.flushEditorDraft = () => gate.promise;
  const reviewing = editor.reviewEditorDraft();
  editor.sourceIdentity = 'another-source'; gate.resolve(true); await reviewing;
  assert.equal(editor.editorCompareActive, false); assert.equal(editor.draftRecoveryCandidate, null);
  assert.equal(h.calls.promotions.length, 0);
});

test('recovery application is guarded by draft revision, source, account, language and editor session', async () => {
  const changes = [editor => { editor._draftSession.expectedRevision = 'another draft revision'; },
    editor => { editor.sourceIdentity = 'other-source'; }, editor => { editor.cloudProfileId = 'other-account'; },
    editor => { editor.lang = 'German'; }, editor => { editor._editorOpenRun++; },
    editor => { editor._collaboration = {}; }, editor => { editor.cloudUser = { role: 'translator' }; }];
  for (const change of changes) {
    const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
    editor.editorBlocks[0].translation = 'original local draft'; await editor.flushEditorDraft();
    const stored = copy(h.records.get(editor._draftSession.key));
    editor.draftRecoverySelected = { ...stored, translations: ['selected recovery'] }; await editor.recoverSelectedDraft();
    const candidate = editor.draftRecoveryCandidate; change(editor);
    await editor.applyRecoveredDraft();
    assert.equal(editor.draftRecoveryCandidate, candidate); assert.equal(editor.editorCompareActive, true);
    assert.deepEqual(h.records.get(stored.key), stored); assert.equal(h.calls.writes.length, 1); assert.equal(h.calls.promotions.length, 0);
  }
});

test('reviewed recovery creates a new local draft against the reviewed current base without staging or retargeting the old source copy', async () => {
  const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
  editor.editorBlocks[0].translation = 'existing local draft'; await editor.flushEditorDraft();
  const currentKey = editor._draftSession.key, priorRevision = editor._draftSession.expectedRevision;
  editor.localDescs.staged.Thai = { [desc.filepath]: { translations: ['current committed'], sourceHash: editor.sourceIdentity } };
  const old = { ...copy(h.records.get(currentKey)), sourceHash: 'older-source', id: 'old-source-draft', revision: 'old-source-revision',
    translations: ['recovered draft', 'unmatched block'], source: { translations: { English: ['Old source', 'Second old source'] } } };
  old.key = editor.editorDraftKey(old); h.records.set(old.key, copy(old));
  editor.draftRecoverySelected = old; await editor.recoverSelectedDraft(); await editor.applyRecoveredDraft();
  assert.equal(editor.editorCompareActive, false); assert.equal(editor.draftRecoveryCandidate, null);
  assert.deepEqual(copy(editor.serializeEditorTranslations()), ['recovered draft', 'unmatched block']);
  const recovered = h.records.get(currentKey);
  assert.deepEqual(recovered.translations, ['recovered draft', 'unmatched block']);
  assert.deepEqual(recovered.base.translations, ['current committed']);
  assert.equal(recovered.sourceHash, 'source-a'); assert.notEqual(recovered.revision, priorRevision);
  assert.equal(h.calls.writes.at(-1).options.resolveConflicts, true);
  assert.deepEqual(h.records.get(old.key), old); assert.equal(h.calls.promotions.length, 0);
  assert.deepEqual(copy(editor.localDescs.staged.Thai[desc.filepath].translations), ['current committed']);
});

test('Settings and Local drafts wait for an in-flight blur warning decision before opening and retain declined drafts', async () => {
  for (const dialog of ['settings', 'recovery']) {
    const h = harness(), { editor, desc } = h; await editor.activateInlineRow(desc.filepath);
    editor.editorBlocks[0].translation = 'keep this warning draft';
    editor.editorSaveFindings = () => ({ errors: [], warnings: [{ message: 'Review wording' }], confirmations: ['Review wording'] });
    const confirmation = deferred(); let prompts = 0, recoveryOpened = 0;
    editor.appConfirm = () => { prompts++; return confirmation.promise; };
    editor.$refs.draftRecoveryDialog = { showModal() { recoveryOpened++; } };
    const leaving = editor.finishInlineSession(); await tick();
    assert.equal(prompts, 1); assert.equal(editor.inlineActive, true);
    const opening = dialog === 'settings' ? editor.openSettings('general', 'settingsLanguage') : editor.openDraftRecovery();
    await tick();
    assert.equal(!!editor.showSetting, false); assert.equal(editor.draftRecoveryVisible, false); assert.equal(recoveryOpened, 0);
    assert.equal(prompts, 1, 'Opening the second dialog must reuse the pending blur decision.');
    confirmation.resolve(false); assert.equal(await leaving, true); await opening; await tick();
    assert.equal(editor.inlineActive, false); assert.equal(h.calls.promotions.length, 0);
    assert.equal(editor.inlineDraftRows[desc.filepath].translations[0], 'keep this warning draft');
    assert.equal([...h.records.values()][0].state, 'active');
    if (dialog === 'settings') {
      assert.equal(editor.showSetting, true); assert.equal(editor._settingsFocusControl, 'settingsLanguage');
    } else {
      assert.equal(editor.draftRecoveryVisible, true); assert.equal(recoveryOpened, 1);
      assert.equal(editor.draftRecoveryItems[0].translations[0], 'keep this warning draft');
    }
  }
});

function inlineArrowEvent(filepath, changes = {}) {
  return { key: 'ArrowDown', ctrlKey: true,
    target: { tagName: 'INPUT', closest: selector => selector === 'tr[data-filepath]' ? { dataset: { filepath } } : null },
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...changes };
}

function inlineTabEvent(filepath, changes = {}) {
  return inlineArrowEvent(filepath, { key: 'Tab', ctrlKey: false, ...changes });
}

async function dispatchInlineTab(editor, event, index = 0, column = 0) {
  const navigate = editor.moveInlineTranslation;
  let pending;
  editor.moveInlineTranslation = function (...args) { return pending = navigate.apply(this, args); };
  try {
    editor.translationKeydown(event, index, column);
    return pending ? await pending : undefined;
  } finally { editor.moveInlineTranslation = navigate; }
}

async function dispatchInlineFullEditorShortcut(editor, event, index = 0, column = 0) {
  const open = editor.openInlineFullEditor;
  let pending;
  editor.openInlineFullEditor = function (...args) { return pending = open.apply(this, args); };
  try {
    editor.translationKeydown(event, index, column);
    return pending ? await pending : undefined;
  } finally { editor.openInlineFullEditor = open; }
}

async function dispatchEditorEscape(editor, changes = {}) {
  const exit = editor.editorExit;
  let pending;
  editor.editorExit = function (...args) { return pending = exit.apply(this, args); };
  try {
    editor.editorEsc(inlineArrowEvent(editor.editorCurrentEditingDesc?.filepath, { key: 'Escape', code: 'Escape', ctrlKey: false, ...changes }));
    return pending ? await pending : undefined;
  } finally { editor.editorExit = exit; }
}

async function launchedInlineFullEditorHarness({ table = false } = {}) {
  const h = harness(), { editor, desc, calls } = h;
  desc.translations.English = ['First source', table ? 'Left source@Middle source@Right source' : 'Second source\\nline'];
  desc.translations.Thai = ['first', table ? 'left@middle@right' : 'second\\nline'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  calls.translationFocus = []; calls.leaveEdits = 0;
  editor._collaboration = { leaveEdit() { calls.leaveEdits++; }, fileBase() { return null; }, isEditing() { return false; } };
  editor.claimCollaborationFile = async () => true;
  editor.getEditorRef = (...args) => ({ focus() {
    calls.translationFocus.push(args); editor.setEditorFocus(args[1], args[2]);
  }, scrollIntoView() {} });
  editor.$refs.fileTableRegion.querySelectorAll = () => [];
  await editor.activateInlineRow(desc.filepath);
  h.launchFocus = [1, table ? 2 : 0];
  assert.equal(await dispatchInlineFullEditorShortcut(editor, inlineArrowEvent(desc.filepath, { key: 'Enter' }), ...h.launchFocus), true);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  calls.translationFocus = []; calls.leaveEdits = 0;
  return h;
}

async function inlineNavigationHarness({ current = 'first', table = false } = {}) {
  const h = harness(), { editor, calls } = h;
  h.rows = [description('first'), description('second'), description('third')];
  if (table) {
    h.rows[1].translations.English = ['Source@Second source'];
    h.rows[1].translations.Thai = ['Translation@Second translation'];
  }
  editor.descs = [h.rows[2], h.rows[0], h.rows[1]];
  editor.filteredDescs = editor.descs;
  editor._workspaceSourceBaseline = copy(editor.descs);
  editor.currentSort = 'filename'; editor.currentSortDir = 'asc'; editor.pageSize = 1;
  editor.currentPage = h.rows.findIndex(row => row.filename === current + '.txt') + 1;
  calls.translationFocus = []; calls.reveals = [];
  editor.getEditorRef = (...args) => ({ focus(options) { calls.translationFocus.push({ args, options }); } });
  editor.focusSelectedFileRow = moveFocus => { calls.reveals.push({ moveFocus, filepath: editor.selectedFilepath }); };
  assert.equal(await editor.activateInlineRow(h.rows.find(row => row.filename === current + '.txt').filepath), true);
  return h;
}

for (const direction of [-1, 1]) {
  const shortcut = direction < 0 ? 'Ctrl+Up' : 'Ctrl+Down';
  test(`${shortcut} hydrates and paints the destination before the outgoing draft promotion starts`, { timeout: 3000 }, async t => {
    const h = enableDeletionWorker(await inlineNavigationHarness({ current: 'second' }));
    const { editor, rows, calls, store, records } = h;
    const outgoing = rows[1], next = rows[direction < 0 ? 0 : 2], session = editor._draftSession;
    const nextKey = editor.editorDraftKey(editor.editorDraftScope(next.filepath));
    const hydration = deferred(), hydrating = deferred(), paint = deferred(), painting = deferred();
    t.after(() => { hydration.resolve(); paint.resolve(); editor._pendingSaves?.dispose(); });
    const read = store.getTranslationDraft;
    store.getTranslationDraft = async key => {
      if (key === nextKey) { hydrating.resolve(); await hydration.promise; }
      return read(key);
    };
    editor.yieldEditorPaint = async () => {
      if (!editor.editorLoading && editor.editorCurrentEditingDesc?.filepath === next.filepath) {
        painting.resolve(); await paint.promise;
      }
    };
    editor.editorBlocks[0].translation = 'Submitted outgoing inline draft';
    const event = inlineArrowEvent(outgoing.filepath, { key: direction < 0 ? 'ArrowUp' : 'ArrowDown' });
    const navigating = dispatchInlineNavigationKey(editor, event, true);
    await hydrating.promise; await settleFocus();
    assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
    assert.equal(editor.pendingLocalSaves, 1); assert.equal(calls.storage.length, 0,
      'Draft hydration must finish before the old promotion can take the IndexedDB store.');
    assert.equal(records.get(session.key), undefined);
    assert.equal(calls.submissions.length, 1);
    assert.equal(outgoing.translations.Thai[0], 'translation');
    hydration.resolve(); await painting.promise; await settleFocus();
    assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
    assert.equal(editor.editorTranslationReadOnly, false); assert.equal(calls.storage.length, 0,
      'The editable destination paint must have priority over worker intake.');
    paint.resolve(); assert.equal(await navigating, true);
    const promotion = await waitForDeletionWrite(h);
    assert.equal(promotion.batch.files[0].filepath, outgoing.filepath);
    assert.equal(promotion.batch.draft, undefined);
    assert.equal(promotion.batch.checkpoint.key, session.key);
    assert.equal(promotion.batch.deferDisplay, true);
    assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
    const nextSession = editor._draftSession, blocks = editor.editorBlocks;
    editor.editorBlocks[0].translation = 'Typing in the ready destination';
    assert.equal(await editor.flushEditorDraft(), true);
    const retained = JSON.stringify(records.get(nextSession.key));
    h.acknowledge(promotion); await editor._pendingSaves.drain();
    assert.equal(outgoing.translations.Thai[0], 'Submitted outgoing inline draft');
    assert.equal(records.get(session.key), undefined);
    assert.equal(editor.inlineDraftRows[outgoing.filepath], undefined);
    assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
    assert.equal(editor._draftSession, nextSession); assert.equal(editor.editorBlocks, blocks);
    assert.equal(editor.editorBlocks[0].translation, 'Typing in the ready destination');
    assert.equal(JSON.stringify(records.get(nextSession.key)), retained);
  });

  test(`${shortcut} releases the queue before reopening a destination with a pending draft promotion`, { timeout: 3000 }, async t => {
    const h = enableDeletionWorker(await inlineNavigationHarness({ current: 'second' }));
    const { editor, rows, calls } = h;
    const next = rows[direction < 0 ? 0 : 2], outgoing = rows[1];
    t.after(() => editor._pendingSaves?.dispose());
    assert.equal(await editor.activateInlineRow(next.filepath), true);
    editor.editorBlocks[0].translation = 'Previously submitted destination draft';
    assert.equal(await editor.saveInlineDraft(), true);
    assert.equal(await editor.activateInlineRow(outgoing.filepath), true);
    editor.editorBlocks[0].translation = 'Outgoing draft to promote';
    const navigating = editor.moveInlineFile(direction);
    const destinationPromotion = await waitForDeletionWrite(h);
    assert.equal(destinationPromotion.batch.files[0].filepath, next.filepath);
    h.acknowledge(destinationPromotion);
    const outgoingPromotion = await waitForDeletionWrite(h, 2);
    assert.equal(outgoingPromotion.batch.files[0].filepath, outgoing.filepath);
    h.acknowledge(outgoingPromotion);
    assert.equal(await navigating, true);
    assert.equal(editor.pendingLocalSaves, 0);
    assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
    assert.equal(editor.editorBlocks[0].translation, 'Previously submitted destination draft');
    assert.equal(editor.inlineActive, true); assert.equal(editor.editorTranslationReadOnly, false);
  });
}

test('inline transitions release queued work after draft failure, failed opening, cancellation and scope changes', async t => {
  for (const outcome of ['draft write failed', 'open rejected', 'open failed', 'cancelled', 'language changed', 'source changed']) {
    await t.test(outcome, { timeout: 3000 }, async () => {
      const { editor, rows, store, window } = await inlineNavigationHarness();
      const saved = [];
      editor._pendingSaves = require('../public/pendingSaves.js').create({ save: async batch => { saved.push(batch.jobId); return {}; } });
      window.PendingSaves = require('../public/pendingSaves.js');
      editor._pendingSaves.enqueue({ jobId: outcome, game: 'poe1', language: 'Thai', sourceHash: 'source-a', accountId: '',
        files: [{ filepath: 'unrelated.txt', translations: ['Already queued work'] }], revisions: [] });
      if (outcome === 'draft write failed') {
        editor.editorBlocks[0].translation = 'Preserve this outgoing draft';
        store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
        editor.editorSaveFindings = () => ({ errors: [{ message: 'Invalid translation' }], warnings: [], confirmations: [] });
      }
      if (outcome === 'open rejected') editor.editFile = async () => false;
      if (outcome === 'open failed') editor.editFile = async () => { throw new Error('Could not prepare inline destination'); };
      if (outcome === 'cancelled') editor.editFile = async () => { editor._editorOpenCancelRevision = (editor._editorOpenCancelRevision || 0) + 1; return true; };
      if (outcome === 'language changed') editor.editFile = async () => { editor.lang = 'German'; return true; };
      if (outcome === 'source changed') editor.editFile = async () => { editor.sourceIdentity = 'source-b'; return true; };
      try {
        if (outcome === 'open failed') await assert.rejects(editor.activateInlineRow(rows[1].filepath), /Could not prepare inline destination/);
        else assert.equal(await editor.activateInlineRow(rows[1].filepath), false);
        await editor._pendingSaves.drain();
        assert.deepEqual(saved, [outcome]); assert.equal(editor.inlineTransitionBusy, false);
      } finally { editor._pendingSaves.dispose(); }
    });
  }
});

for (const exit of ['Escape', 'editorExit']) test(`${exit} cancels a queued manual row selection during the inline navigation paint`, { timeout: 3000 }, async t => {
  const h = enableDeletionWorker(await inlineNavigationHarness());
  const { editor, rows, calls, records } = h;
  const outgoingSession = editor._draftSession, painting = deferred(), paint = deferred();
  t.after(() => { paint.resolve(); editor._pendingSaves?.dispose(); });
  const opened = [], open = editor.editFile;
  editor.editFile = function (filepath, ...args) { opened.push(filepath); return open.call(this, filepath, ...args); };
  editor.yieldEditorPaint = async () => {
    if (!editor.editorLoading && editor.editorCurrentEditingDesc?.filepath === rows[1].filepath) {
      painting.resolve(); await paint.promise;
    }
  };
  editor.editorBlocks[0].translation = 'Outgoing translation queued for promotion';
  const navigating = dispatchInlineNavigationKey(editor, inlineArrowEvent(rows[0].filepath), true);
  await painting.promise; await settleFocus();
  assert.equal(calls.storage.length, 0); assert.equal(editor.pendingLocalSaves, 1);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(await editor.activateInlineRow(rows[2].filepath), false);
  assert.equal(editor._inlineRequestedPath, rows[2].filepath);
  const destinationSession = editor._draftSession;
  editor.editorBlocks[0].translation = 'Keep the destination local draft on exit';
  if (exit === 'Escape') {
    const finish = editor.finishInlineSession;
    let closing;
    editor.finishInlineSession = function (options) { return closing = finish.call(this, options); };
    const event = { key: 'Escape', code: 'Escape', target: { closest: () => null }, preventDefault() { this.defaultPrevented = true; } };
    editor.handleKeydown(event);
    assert.equal(event.defaultPrevented, true); assert.ok(closing); assert.equal(await closing, true);
  } else assert.equal(await editor.editorExit(), true);
  assert.equal(editor._inlineRequestedPath, null); assert.equal(editor.inlineActive, false);
  assert.equal(editor.editorVisible, false); assert.equal(editor._draftSession, null);
  assert.equal(records.get(destinationSession.key).state, 'active');
  assert.equal(records.get(destinationSession.key).translations[0], 'Keep the destination local draft on exit');
  paint.resolve(); assert.equal(await navigating, false); await settleFocus();
  assert.deepEqual(opened, [rows[1].filepath], 'The queued manual selection must not reopen a third row after cancellation.');
  const promotion = await waitForDeletionWrite(h);
  assert.equal(promotion.batch.files[0].filepath, rows[0].filepath);
  h.acknowledge(promotion); await editor._pendingSaves.drain(); await settleFocus();
  assert.deepEqual(opened, [rows[1].filepath], 'The queued manual selection must not reopen a third row after cancellation.');
  assert.equal(calls.translationFocus.length, 0); assert.equal(editor.navigationBusy, false);
  assert.equal(editor.inlineActive, false); assert.equal(editor.editorVisible, false);
  assert.equal(records.get(outgoingSession.key), undefined);
  assert.equal(rows[0].translations.Thai[0], 'Outgoing translation queued for promotion');
  assert.equal(records.get(destinationSession.key).state, 'active');
  assert.equal(records.get(destinationSession.key).translations[0], 'Keep the destination local draft on exit');
});

test('a cancelled inline paint cannot clear the transition owned by a newly selected row', { timeout: 3000 }, async t => {
  const h = enableDeletionWorker(await inlineNavigationHarness());
  const { editor, rows, calls, store } = h;
  const painting = deferred(), paint = deferred(), hydrating = deferred(), hydration = deferred();
  t.after(() => { paint.resolve(); hydration.resolve(); editor._pendingSaves?.dispose(); });
  editor.yieldEditorPaint = async () => {
    if (!editor.editorLoading && editor.editorCurrentEditingDesc?.filepath === rows[1].filepath) {
      painting.resolve(); await paint.promise;
    }
  };
  const read = store.getTranslationDraft, freshKey = editor.editorDraftKey(editor.editorDraftScope(rows[2].filepath));
  store.getTranslationDraft = async key => {
    if (key === freshKey) { hydrating.resolve(); await hydration.promise; }
    return read(key);
  };
  editor.editorBlocks[0].translation = 'Preserve the outgoing queued promotion';
  const navigating = editor.moveInlineFile(1);
  await painting.promise;
  assert.equal(await editor.editorExit(), true);
  const selecting = editor.activateInlineRow(rows[2].filepath);
  await hydrating.promise;
  const activation = editor._inlineActivationToken;
  assert.equal(editor.inlineTransitionBusy, true); assert.equal(editor._nextEditorSurface, 'inline');
  paint.resolve(); assert.equal(await navigating, false); await settleFocus();
  assert.equal(editor._inlineActivationToken, activation);
  assert.equal(editor.inlineTransitionBusy, true, 'The cancelled activation must not unlock the newer activation.');
  assert.equal(editor._nextEditorSurface, 'inline', 'The newer activation must retain its intended editing surface.');
  const promotion = await waitForDeletionWrite(h);
  assert.equal(promotion.batch.files[0].filepath, rows[0].filepath);
  hydration.resolve(); assert.equal(await selecting, true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
  assert.equal(editor.inlineTransitionBusy, false); assert.equal(editor.editorTranslationReadOnly, false);
  editor.editorBlocks[0].translation = 'New typing in the fresh manual selection';
  h.acknowledge(promotion); await editor._pendingSaves.drain();
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(editor.editorBlocks[0].translation, 'New typing in the fresh manual selection');
  assert.equal(calls.translationFocus.length, 0); assert.equal(editor.navigationBusy, false);
});

test('Ctrl+Up and Ctrl+Down from inline translation text consume the shortcut before autocomplete handling', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  const directions = []; editor.moveInlineFile = async direction => { directions.push(direction); return true; };
  editor.hlPopup.visible = true; editor.hlPopup.filter = 'keep';
  for (const [key, direction] of [['ArrowUp', -1], ['ArrowDown', 1]]) {
    const event = inlineArrowEvent(desc.filepath, { key });
    editor.translationKeydown(event, 0);
    assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
    assert.equal(directions.at(-1), direction);
    assert.equal(editor.hlPopup.filter, 'keep');
  }
  assert.deepEqual(directions, [-1, 1]);
});

test('inline Tab and Shift+Tab follow translation blocks and table columns without leaving the draft', async () => {
  const { editor, desc, calls } = harness();
  desc.translations.English = ['First source', 'Left source@Right source', 'Multiline\\nsource', 'Last left@Last right'];
  desc.translations.Thai = ['first', 'left@right', 'multiline\\ntranslation', 'last left@last right'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  const session = editor._draftSession, fields = [[0, null], [1, 0], [1, 1], [2, null], [3, 0], [3, 1]], focused = [];
  editor.getEditorRef = (...args) => ({ focus() {
    focused.push(args); editor.setEditorFocus(args[1], args[2]);
  } });
  editor.editorBlocks[0].words = [{ replace: 'captured replacement' }];
  editor.editorBlocks[0].translation = 'unsaved first translation';
  for (const direction of [1, -1]) {
    const positions = direction > 0 ? fields : fields.slice().reverse();
    for (let i = 0; i < positions.length - 1; i++) {
      const [index, column] = positions[i], [nextIndex, nextColumn] = positions[i + 1];
      const event = inlineTabEvent(desc.filepath, { shiftKey: direction < 0, target: {
        tagName: index === 2 ? 'TEXTAREA' : 'INPUT',
        closest: selector => selector === 'tr[data-filepath]' ? { dataset: { filepath: desc.filepath } } : null,
      } });
      assert.equal(await dispatchInlineTab(editor, event, index, column ?? 0), true);
      assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
      assert.deepEqual(focused.at(-1), ['translation', nextIndex, nextColumn]);
      assert.equal(editor.editorFocusedIndex, nextIndex); assert.equal(editor.editorFocusedColumnIndex, nextColumn ?? 0);
    }
  }
  assert.equal(editor._draftSession, session); assert.equal(editor.editorCurrentEditingDesc, desc);
  assert.equal(editor.editorBlocks[0].translation, 'unsaved first translation');
  assert.equal(calls.promotions.length, 0); assert.equal(calls.writes.length, 0);
});

test('inline Tab closes autocomplete before focusing another translation field', async () => {
  const { editor, desc, calls } = harness();
  desc.translations.English = ['First source', 'Second source'];
  desc.translations.Thai = ['first', 'second'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  await editor.activateInlineRow(desc.filepath);
  editor.hlPopup.visible = true; editor.hlPopup.filter = 'old block';
  editor.openHlPopup = () => assert.fail('Moving focus must not reopen autocomplete or focus its filter');
  const focused = [];
  editor.getEditorRef = (...args) => ({ focus() {
    assert.equal(editor.hlPopup.visible, false);
    focused.push(args); editor.setEditorFocus(args[1], args[2]);
  } });
  assert.equal(await dispatchInlineTab(editor, inlineTabEvent(desc.filepath), 0), true);
  await tick();
  assert.deepEqual(focused, [['translation', 1, null]]); assert.equal(editor.hlPopup.filter, '');
  assert.equal(calls.promotions.length, 0);
});

test('inline Tab enters the next file at its first table column across pages', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness({ table: true });
  const event = inlineTabEvent(rows[0].filepath);
  assert.equal(await dispatchInlineTab(editor, event), true);
  assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath); assert.equal(editor.currentPage, 2);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, 0]);
  assert.equal(calls.reveals.at(-1).moveFocus, false);
});

for (const table of [false, true]) test(`inline Shift+Tab enters the previous file at its final ${table ? 'table column' : 'block'}`, async () => {
  const { editor, rows, calls } = await inlineNavigationHarness({ current: 'third' });
  rows[1].translations.English = ['First source', table ? 'Left source@Middle source@Right source' : 'Last source'];
  rows[1].translations.Thai = ['first', table ? 'left@middle@right' : 'last'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  const event = inlineTabEvent(rows[2].filepath, { shiftKey: true });
  assert.equal(await dispatchInlineTab(editor, event), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath); assert.equal(editor.currentPage, 2);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 1, table ? 2 : null]);
  assert.equal(calls.translationFocus.at(-1).options.preventScroll, false);
  assert.equal(await dispatchInlineTab(editor, inlineTabEvent(rows[1].filepath), 1, table ? 2 : 0), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath); assert.equal(editor.currentPage, 3);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
  assert.equal(await editor.moveInlineFile(-1), true);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null], 'Ctrl+Up keeps its first-field destination');
});

for (const direction of [-1, 1]) test(`inline ${direction < 0 ? 'Shift+Tab' : 'Tab'} skips occupied files across pages`, async () => {
  const { editor, rows, calls } = await inlineNavigationHarness({ current: direction < 0 ? 'third' : 'first' });
  const destination = rows[direction < 0 ? 0 : 2], claims = [];
  destination.translations.English = ['First source', 'Left source@Right source'];
  destination.translations.Thai = ['first', 'left@right'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing(filepath) { return filepath === rows[1].filepath; } };
  editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return true; };
  const event = inlineTabEvent(editor.editorCurrentEditingDesc.filepath, { shiftKey: direction < 0 });
  assert.equal(await dispatchInlineTab(editor, event), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, destination.filepath);
  assert.equal(editor.currentPage, direction < 0 ? 1 : 3);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', direction < 0 ? 1 : 0, direction < 0 ? 1 : null]);
  assert.deepEqual(claims, [{ filepath: destination.filepath, automatic: true }]);
});

test('inline Tab leaves full-editor text, sidebar and popup controls, modifiers and IME untouched', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.moveInlineTranslation = () => assert.fail('An unrelated or native Tab must not navigate translations');
  for (const changes of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'Enter' },
    { target: { tagName: 'INPUT', closest: () => null } },
    { target: { tagName: 'INPUT', closest: () => ({ dataset: { filepath: 'test/other.txt' } }) } }]) {
    const event = inlineTabEvent(desc.filepath, changes);
    editor.translationKeydown(event, 0);
    assert.equal(!!event.defaultPrevented, false); assert.equal(!!event.propagationStopped, false);
  }
  const prevented = inlineTabEvent(desc.filepath, { defaultPrevented: true });
  editor.translationKeydown(prevented, 0); assert.equal(!!prevented.propagationStopped, false);
  editor.editorVisible = true;
  for (const shiftKey of [false, true]) {
    const event = inlineTabEvent(desc.filepath, { shiftKey });
    editor.translationKeydown(event, 0);
    assert.equal(!!event.defaultPrevented, false); assert.equal(!!event.propagationStopped, false);
  }
});

test('inline Tab consumes busy, read-only and blocked navigation without moving or promoting', async () => {
  const changes = [editor => { editor.editorSaving = true; }, editor => { editor.navigationBusy = true; },
    editor => { editor.inlineTransitionBusy = true; }, editor => { editor._importingSource = true; },
    editor => { editor.versionStorageLoading = true; }, editor => { editor.draftRecoveryVisible = true; },
    editor => { editor.editorLoading = true; }, editor => { editor.editorLoadError = 'Load failed'; },
    editor => { editor.collaborationConflictVisible = true; }, editor => { editor.importDialogVisible = true; },
    editor => { editor.$refs.diagnosticScanDialog = { open: true }; },
    editor => { Object.defineProperty(editor, 'editorTranslationReadOnly', { get: () => true }); }];
  for (const change of changes) {
    const { editor, desc, calls } = harness();
    desc.translations.English = ['First source', 'Second source']; desc.translations.Thai = ['first', 'second'];
    editor._workspaceSourceBaseline = copy(editor.descs); await editor.activateInlineRow(desc.filepath);
    const session = editor._draftSession; editor.editorBlocks[0].translation = 'retain blocked draft'; change(editor);
    for (const [index, shiftKey] of [[0, false], [0, true], [1, false]]) {
      const event = inlineTabEvent(desc.filepath, { shiftKey });
      assert.equal(await dispatchInlineTab(editor, event, index), false);
      assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
    }
    assert.equal(editor._draftSession, session); assert.equal(editor.editorCurrentEditingDesc, desc);
    assert.equal(editor.editorBlocks[0].translation, 'retain blocked draft');
    assert.equal(calls.promotions.length, 0); assert.equal(calls.focused, 0);
  }
});

test('inline Tab stops at both file-list bounds without wrapping or promoting the draft', async () => {
  for (const [current, shiftKey] of [['first', true], ['third', false]]) {
    const { editor, calls } = await inlineNavigationHarness({ current });
    const desc = editor.editorCurrentEditingDesc, session = editor._draftSession;
    editor.editorBlocks[0].translation = 'retain draft at Tab boundary';
    const event = inlineTabEvent(desc.filepath, { shiftKey });
    assert.equal(await dispatchInlineTab(editor, event), false);
    assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
    assert.equal(editor.editorCurrentEditingDesc, desc); assert.equal(editor._draftSession, session);
    assert.equal(calls.promotions.length, 0); assert.equal(calls.translationFocus.length, 0);
  }
});

test('inline Tab retains current text and focus when its recovery checkpoint cannot persist', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'retain this failing Tab draft';
  store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Invalid translation' }], warnings: [], confirmations: [] });
  const event = inlineTabEvent(rows[0].filepath);
  assert.equal(await dispatchInlineTab(editor, event), false);
  assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[0].filepath); assert.equal(editor.inlineActive, true);
  assert.equal(editor.editorBlocks[0].translation, 'retain this failing Tab draft'); assert.match(editor.inlineDraftError, /Quota exceeded/);
  assert.equal(calls.translationFocus.length, 0); assert.equal(calls.promotions.length, 0);
});

for (const table of [false, true]) test(`inline Ctrl+Enter opens the full editor on the same ${table ? 'table column' : 'translation block'} and shares its unsaved draft`, async () => {
  const { editor, desc, calls, records } = harness();
  desc.translations.English = ['First source', table ? 'Left source@Middle source@Right source' : 'Second source\\nline'];
  desc.translations.Thai = ['first', table ? 'left@middle@right' : 'second\\nline'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  await editor.activateInlineRow(desc.filepath);
  const blocks = editor.editorBlocks, session = editor._draftSession, column = table ? 2 : 0, focus = [];
  const field = table ? blocks[1].tableColumns[column] : blocks[1];
  field.translation = 'not staged before opening full editor';
  editor.editorFocusedIndex = 0; editor.editorFocusedColumnIndex = 0;
  editor.getEditorRef = (...args) => ({ focus() { focus.push(args); editor.setEditorFocus(args[1], args[2]); } });
  editor.hlPopup.visible = true; editor.hlPopup.filter = 'inline autocomplete';
  editor.hlPopupCtrlEnterAction = () => assert.fail('Ctrl+Enter on translation text must not perform a Dictionary action');
  const event = inlineArrowEvent(desc.filepath, { key: 'Enter', code: 'Enter' });
  assert.equal(await dispatchInlineFullEditorShortcut(editor, event, 1, column), true);
  await tick(); editor.handleKeydown(event);
  assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
  assert.equal(editor.inlineActive, false); assert.equal(editor.editorVisible, true);
  assert.equal(editor.editorCurrentEditingDesc, desc); assert.equal(editor.editorBlocks, blocks); assert.equal(editor._draftSession, session);
  assert.equal(editor.hlPopup.visible, false); assert.equal(field.translation, 'not staged before opening full editor');
  assert.deepEqual(focus, [['translation', 1, table ? column : null]]);
  assert.equal(editor.editorFocusedIndex, 1); assert.equal(editor.editorFocusedColumnIndex, column);
  assert.equal(calls.promotions.length, 0); assert.equal(calls.writes.length, 1);
  assert.equal(records.get(session.key).state, 'active');
  assert.deepEqual(desc.translations.Thai, ['first', table ? 'left@middle@right' : 'second\\nline']);
});

test('inline Ctrl+Enter preserves the requested block and column when focus changes during draft flushing', async () => {
  const { editor, desc } = harness(), gate = deferred(), focus = [];
  desc.translations.English = ['First source', 'Left source@Right source'];
  desc.translations.Thai = ['first', 'left@right']; editor._workspaceSourceBaseline = copy(editor.descs);
  await editor.activateInlineRow(desc.filepath);
  editor.flushEditorDraft = async () => { await gate.promise; return true; };
  editor.getEditorRef = (...args) => ({ focus() { focus.push(args); } });
  const opening = dispatchInlineFullEditorShortcut(editor, inlineArrowEvent(desc.filepath, { key: 'Enter' }), 1, 1);
  await tick(); editor.setEditorFocus(0, 0); gate.resolve();
  assert.equal(await opening, true); await tick();
  assert.deepEqual(focus, [['translation', 1, 1]]);
});

test('inline Ctrl+Enter leaves plain Enter, modifiers, IME, unrelated controls and full-editor text alone', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.openInlineFullEditor = () => assert.fail('A native or unrelated key must not open the full editor');
  for (const changes of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }, { metaKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'Home' },
    { target: { tagName: 'INPUT', closest: () => null } },
    { target: { tagName: 'INPUT', closest: () => ({ dataset: { filepath: 'test/other.txt' } }) } }]) {
    const event = inlineArrowEvent(desc.filepath, { key: 'Enter', ...changes });
    editor.translationKeydown(event, 0);
    assert.equal(!!event.defaultPrevented, false); assert.equal(!!event.propagationStopped, false);
  }
  const prevented = inlineArrowEvent(desc.filepath, { key: 'Enter', defaultPrevented: true });
  editor.translationKeydown(prevented, 0); assert.equal(!!prevented.propagationStopped, false);
  editor.editorVisible = true;
  const full = inlineArrowEvent(desc.filepath, { key: 'Enter' }); editor.translationKeydown(full, 0);
  assert.equal(!!full.defaultPrevented, false); assert.equal(!!full.propagationStopped, false);
});

test('Ctrl+Enter from the autocomplete filter retains its Dictionary action', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  let dictionaryActions = 0;
  editor.hlPopup.visible = true;
  editor.hlPopupCtrlEnterAction = () => { dictionaryActions++; return true; };
  editor.openInlineFullEditor = () => assert.fail('Autocomplete filter shortcuts must retain the current inline surface');
  const event = inlineArrowEvent(desc.filepath, { key: 'Enter', code: 'Enter', target: { tagName: 'INPUT', closest: () => null } });
  assert.equal(editor.inlineTranslationKeydown(event, 0), false);
  editor.hlPopupFilterKeydown(event); editor.handleKeydown(event);
  assert.equal(dictionaryActions, 1); assert.equal(event.defaultPrevented, true);
  assert.equal(!!event.propagationStopped, false); assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
});

test('inline Ctrl+Enter consumes busy and blocked states without opening or promoting', async () => {
  const changes = [editor => { editor.editorSaving = true; }, editor => { editor.navigationBusy = true; },
    editor => { editor.inlineTransitionBusy = true; }, editor => { editor._importingSource = true; },
    editor => { editor.versionStorageLoading = true; }, editor => { editor.draftRecoveryVisible = true; },
    editor => { editor.editorLoading = true; }, editor => { editor.editorLoadError = 'Load failed'; },
    editor => { editor.collaborationConflictVisible = true; }, editor => { editor.importDialogVisible = true; },
    editor => { editor.$refs.diagnosticScanDialog = { open: true }; },
    editor => { Object.defineProperty(editor, 'editorTranslationReadOnly', { get: () => true }); }];
  for (const change of changes) {
    const { editor, desc, calls } = harness(); await editor.activateInlineRow(desc.filepath);
    const session = editor._draftSession; editor.editorBlocks[0].translation = 'retain blocked inline draft'; change(editor);
    editor.openInlineFullEditor = () => assert.fail('A blocked shortcut must not open the full editor');
    const event = inlineArrowEvent(desc.filepath, { key: 'Enter' }); editor.translationKeydown(event, 0);
    assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
    assert.equal(editor._draftSession, session); assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
    assert.equal(calls.promotions.length, 0); assert.equal(calls.focused, 0);
  }
});

test('inline Ctrl+Enter retains the inline draft when its flush fails', async () => {
  const { editor, desc, calls, store } = harness(); await editor.activateInlineRow(desc.filepath);
  const session = editor._draftSession; editor.editorBlocks[0].translation = 'retain this unstored full-editor draft';
  store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
  const event = inlineArrowEvent(desc.filepath, { key: 'Enter' });
  assert.equal(await dispatchInlineFullEditorShortcut(editor, event), false); await tick();
  assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false); assert.equal(editor._draftSession, session);
  assert.equal(editor.editorBlocks[0].translation, 'retain this unstored full-editor draft'); assert.match(editor.inlineDraftError, /Quota exceeded/);
  assert.equal(calls.promotions.length, 0); assert.equal(calls.focused, 0);
});

test('pending inline Ctrl+Enter cannot open or focus after its scope or editing session changes', async () => {
  const changes = [editor => { editor.lang = 'German'; }, editor => { editor.sourceIdentity = 'another-source'; },
    editor => { editor.branchId = 'another-branch'; }, editor => { editor._draftSession = { ...editor._draftSession }; },
    editor => { editor.editorBlocks = editor.editorBlocks.slice(); }, editor => { editor._editorOpenRun++; },
    editor => { editor._editorOpenCancelRevision = (editor._editorOpenCancelRevision || 0) + 1; },
    editor => { editor.inlineActive = false; editor._draftSession = null; }];
  for (const change of changes) {
    const { editor, desc, calls } = harness(), gate = deferred(); await editor.activateInlineRow(desc.filepath);
    editor.flushEditorDraft = async () => { await gate.promise; return true; };
    const opening = dispatchInlineFullEditorShortcut(editor, inlineArrowEvent(desc.filepath, { key: 'Enter' }));
    await tick(); change(editor); gate.resolve();
    assert.equal(await opening, false); await tick();
    assert.equal(editor.editorVisible, false); assert.equal(calls.focused, 0); assert.equal(calls.promotions.length, 0);
  }
});

test('inline-to-full focus callbacks cannot focus after exit, scope changes or replacement sessions', async () => {
  const changes = [async editor => { await editor.editorExit(); }, editor => { editor.lang = 'German'; },
    editor => { editor.sourceIdentity = 'another-source'; }, editor => { editor._draftSession = { ...editor._draftSession }; },
    editor => { editor.editorBlocks = editor.editorBlocks.slice(); }, editor => { editor._editorOpenRun++; }];
  for (const change of changes) {
    const { editor, desc, calls } = harness(), render = deferred(); await editor.activateInlineRow(desc.filepath);
    editor.$nextTick = callback => render.promise.then(callback);
    const opening = dispatchInlineFullEditorShortcut(editor, inlineArrowEvent(desc.filepath, { key: 'Enter' }));
    await tick(); assert.equal(editor.editorVisible, true);
    await change(editor); render.resolve(); await opening; await tick();
    assert.equal(calls.focused, 0, 'A deferred handoff must not steal focus from another surface or session');
    assert.equal(calls.promotions.length, 0);
  }
});

for (const table of [false, true]) test(`Escape returns a Ctrl+Enter full editor to its launch ${table ? 'table column' : 'block'} and retains full-editor changes`, async () => {
  const { editor, desc, calls, records, launchFocus } = await launchedInlineFullEditorHarness({ table });
  const blocks = editor.editorBlocks, session = editor._draftSession, [index, column] = launchFocus;
  const field = table ? blocks[index].tableColumns[column] : blocks[index];
  field.translation = 'draft continued in full editor'; editor.setEditorFocus(0, 0);
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
  assert.equal(editor.editorCurrentEditingDesc, desc); assert.equal(editor.editorBlocks, blocks); assert.equal(editor._draftSession, session);
  assert.equal(field.translation, 'draft continued in full editor');
  assert.deepEqual(calls.translationFocus, [['translation', index, table ? column : null]]);
  assert.equal(editor.editorFocusedIndex, index); assert.equal(editor.editorFocusedColumnIndex, column);
  assert.equal(calls.promotions.length, 0); assert.equal(calls.leaveEdits, 0);
  assert.equal(records.get(session.key).state, 'active');
  assert.deepEqual(desc.translations.Thai, ['first', table ? 'left@middle@right' : 'second\\nline']);
});

test('a fast untouched Ctrl+Enter return consumes Escape before the document listener can close its restored inline session', async () => {
  const { editor, desc, calls } = await launchedInlineFullEditorHarness(), session = editor._draftSession, blocks = editor.editorBlocks;
  const exit = editor.editorExit;
  let returning;
  editor.editorExit = function (...args) { return returning = exit.apply(this, args); };
  const event = inlineArrowEvent(desc.filepath, { key: 'Escape', code: 'Escape', ctrlKey: false,
    target: { tagName: 'TEXTAREA', closest: selector => selector === '.editor' ? {} : null } });
  try {
    assert.equal(calls.writes.length, 0, 'The untouched draft takes the immediate flush path');
    editor.editorEsc(event);
    assert.equal(event.defaultPrevented, true, 'The element listener must consume Escape before any asynchronous handoff');
    await returning; await tick();
    assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
    editor.handleKeydown(event); await tick();
    assert.equal(editor.inlineActive, true, 'The same bubbling event must not finish the newly restored inline session');
    assert.equal(editor.editorVisible, false); assert.equal(editor._draftSession, session); assert.equal(editor.editorBlocks, blocks);
    assert.deepEqual(calls.translationFocus, [['translation', 1, null]]);
    assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0); assert.equal(calls.writes.length, 0);
  } finally { editor.editorExit = exit; }
});

test('ordinary full-editor Escape also consumes its event before the document listener', async () => {
  const { editor, desc, calls } = harness(); await editor.activateInlineRow(desc.filepath); await editor.openInlineFullEditor(desc.filepath);
  const exit = editor.editorExit;
  let closing;
  editor.editorExit = function (...args) { return closing = exit.apply(this, args); };
  const event = inlineArrowEvent(desc.filepath, { key: 'Escape', code: 'Escape', ctrlKey: false,
    target: { tagName: 'INPUT', closest: selector => selector === '.editor' ? {} : null } });
  try {
    editor.editorEsc(event); assert.equal(event.defaultPrevented, true);
    await closing; await tick(); editor.handleKeydown(event); await tick();
    assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, null);
    assert.equal(calls.promotions.length, 0);
  } finally { editor.editorExit = exit; }
});

test('Escape closes a full-editor autocomplete popup before returning to the inline launch field', async () => {
  const { editor, calls, launchFocus } = await launchedInlineFullEditorHarness({ table: true });
  editor.setEditorFocus(0, 0);
  editor.hlPopup.visible = true; editor.hlPopup.editorIndex = 0; editor.hlPopup.columnIndex = 0;
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.hlPopup.visible, false); assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
  calls.translationFocus = [];
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
  assert.deepEqual(calls.translationFocus, [['translation', ...launchFocus]]);
});

test('IME Escape and already-consumed Escape leave a launched full editor unchanged', async () => {
  const { editor, calls } = await launchedInlineFullEditorHarness();
  const session = editor._draftSession;
  for (const changes of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    await dispatchEditorEscape(editor, changes);
    assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, session);
  }
  assert.equal(calls.translationFocus.length, 0); assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
});

test('Escape retains a launched full editor when busy and can return after the busy state clears', async () => {
  for (const flag of ['editorSaving', 'navigationBusy', 'inlineTransitionBusy', '_importingSource', 'versionStorageLoading']) {
    const { editor, calls } = await launchedInlineFullEditorHarness(), session = editor._draftSession;
    editor[flag] = true;
    await dispatchEditorEscape(editor); await tick();
    assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, session);
    assert.equal(calls.translationFocus.length, 0); assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
    editor[flag] = false;
    await dispatchEditorEscape(editor); await tick();
    assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true); assert.equal(editor._draftSession, session);
  }
});

test('Escape keeps a failed full-editor draft open and retries the same inline launch destination', async () => {
  const { editor, calls, store, launchFocus } = await launchedInlineFullEditorHarness({ table: true });
  const session = editor._draftSession, write = store.putTranslationDraft;
  editor.editorBlocks[1].tableColumns[2].translation = 'retain this return draft'; editor.setEditorFocus(0, 0);
  store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, session);
  assert.equal(editor.editorBlocks[1].tableColumns[2].translation, 'retain this return draft'); assert.match(editor.inlineDraftError, /Quota exceeded/);
  assert.equal(calls.translationFocus.length, 0); assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
  store.putTranslationDraft = write;
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
  assert.deepEqual(calls.translationFocus, [['translation', ...launchFocus]]);
});

test('repeated Escape while the return draft is flushing performs one inline return and one focus', async () => {
  const { editor, calls, launchFocus } = await launchedInlineFullEditorHarness({ table: true }), gate = deferred();
  const exit = editor.editorExit, returning = [];
  let flushes = 0;
  editor.flushEditorDraft = async () => { flushes++; await gate.promise; return true; };
  editor.editorExit = function (...args) {
    const pending = exit.apply(this, args); returning.push(pending); return pending;
  };
  try {
    editor.editorEsc(inlineArrowEvent(editor.editorCurrentEditingDesc.filepath, { key: 'Escape', ctrlKey: false }));
    editor.editorEsc(inlineArrowEvent(editor.editorCurrentEditingDesc.filepath, { key: 'Escape', ctrlKey: false }));
    await tick(); assert.equal(flushes, 1); assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
    gate.resolve(); await Promise.all(returning); await tick();
    assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
    assert.deepEqual(calls.translationFocus, [['translation', ...launchFocus]]);
    assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
  } finally { editor.editorExit = exit; }
});

test('Escape restores the held inline launch row even when current filters no longer include it', async () => {
  const { editor, desc, calls } = await launchedInlineFullEditorHarness(), held = editor._inlineHeldRows;
  assert.ok(held.some(row => row.filepath === desc.filepath));
  editor.filteredDescs = editor.descs.filter(row => row.filepath !== desc.filepath);
  assert.equal(editor.descsDisplay.some(row => row.filepath === desc.filepath), false);
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false); assert.equal(editor._inlineHeldRows, held);
  assert.ok(editor.descsDisplay.some(row => row.filepath === desc.filepath));
  assert.deepEqual(calls.translationFocus, [['translation', 1, null]]);
});

test('Escape exits full-editor comparison and returns its editable draft with supported inline tools', async () => {
  const { editor, calls, records, config } = await launchedInlineFullEditorHarness({ table: true }), session = editor._draftSession;
  editor.editorBlocks[1].tableColumns[2].translation = 'draft edited before comparing';
  editor.historyMode = 'translation'; editor.sideTab = 'history';
  editor.historySelectedA = { savedAt: 1, translations: ['older first', 'older left@older middle@older right'] };
  editor.historySelectedB = { savedAt: 2, translations: ['newer first', 'newer left@newer middle@newer right'] };
  editor.enterEditorCompareModeFromHistory();
  assert.equal(editor.editorTranslationReadOnly, true);
  assert.equal(editor.editorBlocks[1].translationCompareColumns.length, 3);
  await dispatchEditorEscape(editor); await tick();
  config.watch.editorVisible.call(editor, editor.editorVisible);
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
  assert.equal(editor.editorCompareActive, false); assert.equal(editor.editorTranslationReadOnly, false);
  assert.equal(editor.sideTab, 'dictionary'); assert.equal(editor._draftSession, session);
  assert.equal(records.get(session.key).translations[1], 'left@middle@draft edited before comparing');
  assert.deepEqual(calls.translationFocus, [['translation', 1, 2]]);
  assert.equal(calls.promotions.length, 0); assert.equal(calls.leaveEdits, 0);
});

test('a pending full-to-inline return cannot switch or close a newer scope or editing session', async () => {
  const changes = [editor => { editor.lang = 'German'; }, editor => { editor.sourceIdentity = 'another-source'; },
    editor => { editor.cloudProfileId = 'another-profile'; }, editor => { editor.branchId = 'another-branch'; },
    editor => { editor._draftSession = { ...editor._draftSession }; }, editor => { editor.editorBlocks = editor.editorBlocks.slice(); },
    editor => { editor.editorCurrentEditingDesc = { ...editor.editorCurrentEditingDesc }; }, editor => { editor._editorOpenRun++; },
    editor => { editor._editorOpenCancelRevision = (editor._editorOpenCancelRevision || 0) + 1; }];
  for (const change of changes) {
    const { editor, calls } = await launchedInlineFullEditorHarness(), gate = deferred();
    editor.flushEditorDraft = async () => { await gate.promise; return true; };
    const returning = dispatchEditorEscape(editor); await tick();
    change(editor); const session = editor._draftSession; gate.resolve(); await returning; await tick();
    assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, session);
    assert.equal(calls.translationFocus.length, 0); assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
  }
});

test('a full-to-inline return cannot steal focus after its render is superseded', async () => {
  const changes = [editor => { editor.lang = 'German'; }, editor => { editor.sourceIdentity = 'another-source'; },
    editor => { editor._draftSession = { ...editor._draftSession }; }, editor => { editor.editorBlocks = editor.editorBlocks.slice(); },
    editor => { editor._editorOpenRun++; }, editor => { editor.inlineActive = false; editor.editorVisible = true; }];
  for (const change of changes) {
    const { editor, calls } = await launchedInlineFullEditorHarness(), render = deferred();
    editor.$nextTick = callback => render.promise.then(callback);
    const returning = dispatchEditorEscape(editor); await tick();
    assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, true);
    change(editor); const session = editor._draftSession; render.resolve(); await returning; await tick();
    assert.equal(editor._draftSession, session); assert.equal(calls.translationFocus.length, 0);
    assert.equal(calls.leaveEdits, 0); assert.equal(calls.promotions.length, 0);
  }
});

test('normal Close exits a Ctrl+Enter full editor and clears the inline-return intent', async () => {
  const { editor, desc, calls } = await launchedInlineFullEditorHarness();
  await editor.editorExit(); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, null);
  assert.equal(calls.leaveEdits, 1); assert.equal(calls.translationFocus.length, 0);
  await editor.activateInlineRow(desc.filepath); await editor.openInlineFullEditor(desc.filepath);
  calls.translationFocus = []; await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, null);
  assert.equal(calls.translationFocus.length, 0);
});

test('Escape normally closes a full editor opened from a row action without Ctrl+Enter', async () => {
  const { editor, desc, calls } = harness(); await editor.activateInlineRow(desc.filepath);
  await editor.openInlineFullEditor(desc.filepath); calls.focused = 0;
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, null);
  assert.equal(calls.focused, 0); assert.equal(calls.promotions.length, 0);
});

test('opening a different full-editor file clears an earlier Ctrl+Enter inline-return intent', async () => {
  const { editor, calls } = await launchedInlineFullEditorHarness(), next = editor.descs[1];
  assert.equal(await editor.editFile(next.filepath, true), true); await tick();
  calls.translationFocus = [];
  await dispatchEditorEscape(editor); await tick();
  assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
  assert.equal(editor.editorVisible, false); assert.equal(editor.inlineActive, false); assert.equal(editor._draftSession, null);
  assert.equal(calls.translationFocus.length, 0); assert.equal(calls.promotions.length, 0);
});

test('inline row shortcuts leave ordinary arrows, IME, other modifiers, popup filters and full-editor text alone', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.moveInlineFile = () => assert.fail('A native or unrelated key must not navigate files');
  for (const changes of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'ArrowLeft' },
    { target: { tagName: 'INPUT', closest: () => null } },
    { target: { tagName: 'INPUT', closest: () => ({ dataset: { filepath: 'test/other.txt' } }) } }]) {
    const event = inlineArrowEvent(desc.filepath, changes);
    assert.equal(editor.inlineTranslationKeydown(event), false);
    assert.equal(!!event.defaultPrevented, false); assert.equal(!!event.propagationStopped, false);
  }
  const prevented = inlineArrowEvent(desc.filepath, { defaultPrevented: true });
  assert.equal(editor.inlineTranslationKeydown(prevented), false); assert.equal(!!prevented.propagationStopped, false);
  editor.inlineActive = false; editor.editorVisible = true;
  const full = inlineArrowEvent(desc.filepath); editor.translationKeydown(full, 0);
  assert.equal(!!full.defaultPrevented, false); assert.equal(!!full.propagationStopped, false);
});

test('inline Ctrl+Arrow navigation follows sorted rows across pages and focuses the first translation', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
  assert.equal(editor.currentPage, 2); assert.equal(editor.selectedFilepath, rows[1].filepath);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
  assert.equal(calls.reveals.at(-1).moveFocus, false);
  assert.equal(calls.reveals.at(-1).filepath, rows[1].filepath);
  assert.equal(await editor.moveInlineFile(-1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[0].filepath); assert.equal(editor.currentPage, 1);
  editor.currentSortDir = 'desc';
  assert.equal(await editor.moveInlineFile(-1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath); assert.equal(editor.currentPage, 2);
});

test('F1 and F2 continue from a selected inline row after the editor closes on focus loss', async t => {
  for (const [key, destination] of [['F1', 0], ['F2', 2]]) {
    const { editor, rows, window, document, documentListeners, calls } = await inlineNavigationHarness({ current: 'second' });
    window.InlineEditor.mixin.mounted.call(editor);
    t.after(() => window.InlineEditor.mixin.beforeUnmount.call(editor));
    const target = editor.$refs.searchInput = { tagName: 'INPUT', closest: () => null };
    editor.editorBlocks[0].translation = 'Save the selected row on blur';
    document.activeElement = target;
    documentListeners.get('focusin').handler({ target });
    assert.equal(await editor._inlineFinishing, true);
    assert.equal(editor.inlineActive, false);
    assert.equal(editor.selectedFilepath, rows[1].filepath);
    assert.equal(editor.searchText, '');

    const navigate = editor.saveAndSkipFile;
    let pending;
    editor.saveAndSkipFile = (...args) => pending = navigate.apply(editor, args);
    editor.handleKeydown({ key, code: key, target, preventDefault() {} });
    assert.equal(await pending, true);
    assert.equal(editor.editorCurrentEditingDesc.filepath, rows[destination].filepath, key);
    assert.equal(editor.currentPage, destination + 1);
    assert.equal(calls.promotions.length, 1, 'Blur saved the row exactly once');
  }
});

test('inline attention jumps use the existing guarded promotion and retain context rows', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  editor.filteredDescs = editor.filteredDescs.map(row => ({ ...row, isMissing: row.filepath === rows[2].filepath, isDropped: false, hasDiagnosticError: false, hasDiagnosticWarning: false }));
  assert.equal(await editor.moveInlineFile(1, undefined, { attentionOnly: true }), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorVisible, false);
  assert.equal(editor.filteredDescs.length, rows.length); assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
  assert.equal(await editor.moveInlineFile(1, undefined, { attentionOnly: true }), false);
});

test('inline keyboard navigation focuses column zero for table entries', async () => {
  const { editor, calls } = await inlineNavigationHarness({ table: true });
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(editor.editorBlocks[0].isTable, true);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, 0]);
});

test('inline keyboard navigation stops at both bounds without staging the current draft or wrapping', async () => {
  for (const [current, direction] of [['first', -1], ['third', 1]]) {
    const { editor, calls } = await inlineNavigationHarness({ current });
    editor.editorBlocks[0].translation = 'retain draft at list boundary';
    const desc = editor.editorCurrentEditingDesc, session = editor._draftSession;
    assert.equal(await editor.moveInlineFile(direction), false);
    assert.equal(editor.editorCurrentEditingDesc, desc); assert.equal(editor._draftSession, session);
    assert.equal(editor.inlineActive, true); assert.equal(calls.promotions.length, 0);
    assert.equal(calls.translationFocus.length, 0);
  }
});

test('a filtered-out active row keeps its sorted anchor when navigating in either direction', async () => {
  for (const direction of [-1, 1]) {
    const { editor, rows } = await inlineNavigationHarness({ current: 'second' });
    editor.filteredDescs = [rows[2], rows[0]];
    editor.filterDesc = () => { editor.filteredDescs = [rows[2], rows[0]]; };
    assert.equal(await editor.moveInlineFile(direction), true);
    assert.equal(editor.editorCurrentEditingDesc.filepath, rows[direction < 0 ? 0 : 2].filepath);
  }
});

test('navigation snapshots the outgoing anchor before draft promotion removes it from the filter', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'newly saved translation';
  editor.filterDesc = () => { editor.filteredDescs = editor.descs.filter(row => row.translations.Thai[0] !== 'newly saved translation'); };
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(calls.promotions.length, 1); assert.equal(rows[0].translations.Thai[0], 'newly saved translation');
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(editor.currentPage, 1, 'The remaining first result moves onto the first page');
});

test('a stale inline row request after saving cannot clear the search or status filters', async () => {
  const { editor, desc, config, calls } = harness();
  editor.filterDesc = config.methods.filterDesc;
  editor.searchText = 'translation'; editor.selectedFileFilters = ['unchanged'];
  editor.filterDesc();
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  editor.editorBlocks[0].translation = 'corrected text';
  assert.equal(await editor.finishInlineSession(), true);
  assert.equal(editor.filteredDescs.some(row => row.filepath === desc.filepath), false);
  assert.equal(await editor.activateInlineRow(desc.filepath), false);
  assert.equal(editor.searchText, 'translation');
  assert.deepEqual(copy(editor.selectedFileFilters), ['unchanged']);
  assert.equal(editor.inlineActive, false); assert.equal(calls.promotions.length, 1);
  assert.equal(desc.translations.Thai[0], 'corrected text');
});

test('opening a visible held row keeps the filters when its committed status has changed', async () => {
  const { editor, desc, config } = harness(), next = editor.descs[1];
  editor.filterDesc = config.methods.filterDesc;
  editor.searchText = 'translation'; editor.selectedFileFilters = ['unchanged'];
  editor.filterDesc();
  assert.equal(await editor.activateInlineRow(desc.filepath), true);
  const held = editor.descsDisplay.slice();
  await editor.persistTranslationBatch([{ desc: next, lines: ['saved text'] }], 'fixture', {});
  editor.filterDesc({ changedFilepaths: [next.filepath] });
  assert.equal(editor.filteredDescs.some(row => row.filepath === next.filepath), false);
  assert.equal(editor.descsDisplay.some(row => row.filepath === next.filepath), true);
  assert.equal(await editor.activateInlineRow(next.filepath), true);
  assert.equal(editor.searchText, 'translation');
  assert.deepEqual(copy(editor.selectedFileFilters), ['unchanged']);
  assert.deepEqual(copy(editor.descsDisplay), copy(held));
  assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
  assert.equal(await editor.finishInlineSession(), true);
  assert.equal(editor.descsDisplay.some(row => row.filepath === next.filepath), false);
});

test('a comment opens a filtered-out file in the full editor without resetting the workspace', async () => {
  const { editor, config } = harness(), next = editor.descs[1];
  editor.filterDesc = config.methods.filterDesc;
  editor.searchText = 'first.txt'; editor.selectedFileFilters = ['unchanged'];
  editor.filterDesc();
  await editor.commentsOpenFile(next.filepath);
  assert.equal(editor.editorCurrentEditingDesc.filepath, next.filepath);
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(editor.sideTab, 'comments'); assert.equal(editor.navigationBusy, false);
  assert.equal(editor.searchText, 'first.txt');
  assert.deepEqual(copy(editor.selectedFileFilters), ['unchanged']);
});

test('inline keyboard navigation skips occupied files and requests claims without interrupting prompts', async () => {
  const { editor, rows } = await inlineNavigationHarness();
  const claims = [];
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing(filepath) { return filepath === rows[1].filepath; } };
  editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return true; };
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.deepEqual(claims, [{ filepath: rows[2].filepath, automatic: true }]);
});

test('automatic claim rejection advances to the next available inline row', async () => {
  const { editor, rows } = await inlineNavigationHarness();
  const claims = [];
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing() { return false; } };
  editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return filepath !== rows[1].filepath; };
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.deepEqual(claims, [{ filepath: rows[1].filepath, automatic: true }, { filepath: rows[2].filepath, automatic: true }]);
});

test('inline keyboard navigation preserves an invalid outgoing draft and its findings', async () => {
  const { editor, rows, calls, records } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'invalid outgoing draft';
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Broken tag' }], warnings: [], confirmations: [] });
  assert.equal(await editor.moveInlineFile(1), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(editor.inlineDraftRows[rows[0].filepath].translations[0], 'invalid outgoing draft');
  assert.equal([...records.values()][0].state, 'active'); assert.equal(editor.inlineFindingsFor(rows[0].filepath)[0].level, 'error');
  assert.equal(calls.promotions.length, 0); assert.equal(calls.alerts.length, 0);
});

test('inline keyboard navigation retains focus and text on the current row after draft persistence fails', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'keep this pending draft';
  store.putTranslationDraft = async () => { throw new Error('Quota exceeded'); };
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Invalid translation' }], warnings: [], confirmations: [] });
  assert.equal(await editor.moveInlineFile(1), false);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[0].filepath); assert.equal(editor.inlineActive, true);
  assert.equal(editor.editorBlocks[0].translation, 'keep this pending draft');
  assert.match(editor.inlineDraftError, /Quota exceeded/);
  assert.equal(calls.translationFocus.length, 0); assert.equal(calls.promotions.length, 0);
});

test('inline keyboard navigation ignores busy, read-only, import and overlay states', async () => {
  const changes = [editor => { editor.editorLoading = true; }, editor => { editor.editorSaving = true; },
    editor => { editor.navigationBusy = true; }, editor => { editor.inlineTransitionBusy = true; },
    editor => { editor._importingSource = true; }, editor => { editor.editorLoadError = 'Load failed'; },
    editor => { editor.collaborationConflictVisible = true; }, editor => { editor.importDialogVisible = true; },
    editor => { editor.$refs.diagnosticScanDialog = { open: true }; },
    editor => { Object.defineProperty(editor, 'editorTranslationReadOnly', { get: () => true }); }];
  for (const change of changes) {
    const { editor, rows, calls } = await inlineNavigationHarness(); change(editor);
    assert.equal(await editor.moveInlineFile(1), false);
    assert.equal(editor.editorCurrentEditingDesc.filepath, rows[0].filepath);
    assert.equal(calls.translationFocus.length, 0); assert.equal(calls.promotions.length, 0);
  }
});

test('a queued inline keyboard destination cannot steal focus after its language or source changes', async () => {
  for (const change of [editor => { editor.lang = 'German'; }, editor => { editor.sourceIdentity = 'another-source'; }]) {
    const { editor, rows, calls, store } = await inlineNavigationHarness();
    const gate = deferred(); store.getTranslationDraft = async () => { await gate.promise; return null; };
    const navigating = editor.moveInlineFile(1); await tick(); change(editor);
    gate.resolve(); assert.equal(await navigating, false); await tick();
    assert.equal(calls.translationFocus.length, 0);
    assert.equal(editor.navigationBusy, false);
    assert.notEqual(editor.editorCurrentEditingDesc?.filepath, rows[2].filepath);
  }
});

test('a manual row selection supersedes pending inline keyboard navigation without stealing text focus', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  const gate = deferred(); let reads = 0;
  store.getTranslationDraft = async () => { if (++reads === 1) await gate.promise; return null; };
  const navigating = editor.moveInlineFile(1); await tick();
  const selecting = editor.activateInlineRow(rows[2].filepath); await tick();
  gate.resolve(); assert.equal(await navigating, false); await selecting; await tick();
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(calls.translationFocus.length, 0); assert.equal(editor.navigationBusy, false);
});

test('a full-editor request supersedes pending inline keyboard navigation', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  const gate = deferred(); store.getTranslationDraft = async () => { await gate.promise; return null; };
  const navigating = editor.moveInlineFile(1); await tick();
  const opening = editor.openInlineFullEditor(rows[1].filepath); await tick();
  gate.resolve(); assert.equal(await navigating, false); assert.equal(await opening, true); await tick();
  assert.equal(editor.editorVisible, true); assert.equal(editor.inlineActive, false);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(calls.reveals.length, 0, 'The inline shortcut must not scroll the file table after a full-editor request');
});

test('denied automatic claims restore the original inline row and its table-field focus', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  await editor.finishInlineSession({ promote: false });
  rows[0].translations.English = ['Source', 'First column@Second column'];
  rows[0].translations.Thai = ['translation', 'left@right'];
  editor._workspaceSourceBaseline = copy(editor.descs);
  assert.equal(await editor.activateInlineRow(rows[0].filepath), true);
  editor.editorFocusedIndex = 1; editor.editorFocusedColumnIndex = 1;
  const claims = [];
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing() { return false; } };
  editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return filepath === rows[0].filepath; };
  assert.equal(await editor.moveInlineFile(1), false);
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorCurrentEditingDesc.filepath, rows[0].filepath);
  assert.equal(editor.currentPage, 1); assert.equal(editor.selectedFilepath, rows[0].filepath);
  assert.deepEqual(copy(editor.serializeEditorTranslations()), ['translation', 'left@right']);
  assert.deepEqual(claims, [{ filepath: rows[1].filepath, automatic: true },
    { filepath: rows[2].filepath, automatic: true }, { filepath: rows[0].filepath, automatic: true }]);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 1, 1]);
  assert.equal(calls.reveals.at(-1).moveFocus, false); assert.equal(editor.navigationBusy, false);
});

test('a manual row click queued during keyboard draft persistence retains manual claim behavior', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'save outgoing draft before manual selection';
  const gate = deferred(), put = store.putTranslationDraft, claims = [];
  store.putTranslationDraft = async (...args) => { await gate.promise; return put(...args); };
  editor.flushEditorDraft();
  editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing() { return false; } };
  editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return true; };
  const navigating = editor.moveInlineFile(1); await tick();
  assert.equal(editor.draftWritePending, 1);
  await editor.inlineRowClick({ target: { closest: () => null } }, rows[2].filepath);
  gate.resolve(); assert.equal(await navigating, false); await tick();
  assert.equal(editor.inlineActive, true); assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.deepEqual(claims, [{ filepath: rows[2].filepath, automatic: false }]);
  assert.equal(rows[0].translations.Thai[0], 'save outgoing draft before manual selection');
  assert.equal(calls.translationFocus.length, 0); assert.equal(editor.navigationBusy, false);
});

function fileTableArrowEvent(editor, filepath = editor.selectedFilepath, changes = {}) {
  const row = { tagName: 'TR', dataset: { filepath },
    matches: selector => selector === 'tr[data-filepath]',
    closest: selector => selector === 'tr[data-filepath]' ? row : null };
  return inlineArrowEvent(filepath, { target: filepath == null ? editor.$refs.fileTableRegion : row, ...changes });
}

async function dispatchInlineNavigationKey(editor, event, translation = false) {
  const navigate = editor.moveInlineFile;
  let pending;
  editor.moveInlineFile = function (...args) { return pending = navigate.apply(this, args); };
  try {
    if (translation) editor.translationKeydown(event, 0);
    else editor.fileTableKeydown(event);
    return pending ? await pending : undefined;
  } finally { editor.moveInlineFile = navigate; }
}

test('Ctrl+Arrow from the file table, rows and non-input row descendants uses inline navigation', () => {
  const { editor, desc } = harness(), requests = [];
  editor.selectedFilepath = desc.filepath;
  editor.moveInlineFile = (direction, filepath) => { requests.push({ direction, filepath }); return Promise.resolve(true); };
  for (const [filepath, key] of [[null, 'ArrowDown'], [desc.filepath, 'ArrowUp']]) {
    const event = fileTableArrowEvent(editor, filepath, { key });
    editor.fileTableKeydown(event);
    assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
  }
  const row = fileTableArrowEvent(editor, desc.filepath).target;
  const descendant = fileTableArrowEvent(editor, desc.filepath,
    { target: { tagName: 'BUTTON', closest: selector => selector === 'tr[data-filepath]' ? row : null } });
  editor.fileTableKeydown(descendant);
  assert.equal(descendant.defaultPrevented, true); assert.equal(descendant.propagationStopped, true);
  assert.deepEqual(requests, [{ direction: 1, filepath: desc.filepath },
    { direction: -1, filepath: desc.filepath }, { direction: 1, filepath: desc.filepath }]);
});

test('table Ctrl+Arrow leaves editable controls, IME, modified shortcuts and unrelated surfaces alone', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  editor.moveInlineFile = () => assert.fail('An unrelated or native key must not navigate inline rows');
  const row = fileTableArrowEvent(editor, desc.filepath).target;
  const editable = tagName => ({ tagName, closest: selector => selector === 'tr[data-filepath]' ? row : null });
  for (const changes of [{ altKey: true }, { metaKey: true }, { shiftKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'ArrowLeft' }, { key: 'Home' },
    { target: editable('INPUT') }, { target: editable('TEXTAREA') }, { target: editable('SELECT') },
    { target: { ...editable('DIV'), isContentEditable: true } },
    { target: { tagName: 'BUTTON', closest: () => null } }]) {
    const event = fileTableArrowEvent(editor, desc.filepath, changes);
    editor.fileTableKeydown(event);
    assert.equal(!!event.defaultPrevented, false); assert.equal(!!event.propagationStopped, false);
  }
  const prevented = fileTableArrowEvent(editor, desc.filepath, { defaultPrevented: true });
  editor.fileTableKeydown(prevented); assert.equal(!!prevented.propagationStopped, false);
  for (const [property, value] of [['inlineEditor', false], ['editorVisible', true], ['importDialogVisible', true]]) {
    const before = editor[property]; editor[property] = value;
    const event = fileTableArrowEvent(editor, desc.filepath);
    editor.fileTableKeydown(event);
    assert.equal(!!event.defaultPrevented, false, property); assert.equal(!!event.propagationStopped, false, property);
    editor[property] = before;
  }
});

test('a translation Ctrl+Arrow event cannot navigate twice when it reaches the file table handler', async () => {
  const { editor, desc } = harness(); await editor.activateInlineRow(desc.filepath);
  let requests = 0;
  editor.moveInlineFile = async () => { requests++; return true; };
  const event = inlineArrowEvent(desc.filepath);
  editor.translationKeydown(event, 0);
  editor.fileTableKeydown(event);
  assert.equal(requests, 1); assert.equal(event.defaultPrevented, true); assert.equal(event.propagationStopped, true);
});

test('Ctrl+Down starts from an inactive table selection and continues from translation and row focus', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  assert.equal(await editor.finishInlineSession({ promote: false }), true);
  assert.equal(editor.inlineActive, false);
  const fromTable = fileTableArrowEvent(editor, null);
  assert.equal(await dispatchInlineNavigationKey(editor, fromTable), true);
  assert.equal(fromTable.defaultPrevented, true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(editor.selectedFilepath, rows[1].filepath); assert.equal(editor.currentPage, 2);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
  assert.equal(await dispatchInlineNavigationKey(editor, inlineArrowEvent(rows[1].filepath), true), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(editor.selectedFilepath, rows[2].filepath); assert.equal(editor.currentPage, 3);
  const finalDown = fileTableArrowEvent(editor, rows[2].filepath);
  assert.equal(await dispatchInlineNavigationKey(editor, finalDown), false);
  assert.equal(finalDown.defaultPrevented, true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(calls.translationFocus.length, 2, 'The last row must not wrap or take focus again');
  assert.equal(await dispatchInlineNavigationKey(editor, fileTableArrowEvent(editor, rows[2].filepath, { key: 'ArrowUp' })), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath); assert.equal(editor.currentPage, 2);
});

test('a focused file row anchors Ctrl+Arrow even when selection and the active draft are on another row', async () => {
  const { editor, rows, calls } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'preserve the outgoing file';
  assert.equal(editor.selectedFilepath, rows[0].filepath);
  assert.equal(await dispatchInlineNavigationKey(editor, fileTableArrowEvent(editor, rows[1].filepath)), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(editor.selectedFilepath, rows[2].filepath); assert.equal(editor.currentPage, 3);
  assert.equal(rows[0].translations.Thai[0], 'preserve the outgoing file'); assert.equal(calls.promotions.length, 1);
  assert.deepEqual(calls.translationFocus.at(-1).args, ['translation', 0, null]);
});

test('inactive table navigation skips occupied rows without reopening an outgoing editor after denied claims', async () => {
  for (const denyAll of [false, true]) {
    const { editor, rows, calls } = await inlineNavigationHarness();
    assert.equal(await editor.finishInlineSession({ promote: false }), true);
    const claims = [];
    editor._collaboration = { leaveEdit() {}, fileBase() { return null; }, isEditing(filepath) { return !denyAll && filepath === rows[1].filepath; } };
    editor.claimCollaborationFile = async (filepath, automatic) => { claims.push({ filepath, automatic }); return !denyAll; };
    assert.equal(await dispatchInlineNavigationKey(editor, fileTableArrowEvent(editor, null)), !denyAll);
    if (denyAll) {
      assert.equal(editor.inlineActive, false);
      assert.equal(calls.translationFocus.length, 0);
      assert.deepEqual(claims, [{ filepath: rows[1].filepath, automatic: true }, { filepath: rows[2].filepath, automatic: true }]);
    } else {
      assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
      assert.deepEqual(claims, [{ filepath: rows[2].filepath, automatic: true }]);
    }
    assert.equal(editor.navigationBusy, false);
  }
});

test('table Ctrl+Arrow preserves an invalid outgoing draft through the normal inline workflow', async () => {
  const { editor, rows, calls, records } = await inlineNavigationHarness();
  editor.editorBlocks[0].translation = 'invalid table-origin draft';
  editor.editorSaveFindings = () => ({ errors: [{ message: 'Broken tag' }], warnings: [], confirmations: [] });
  assert.equal(await dispatchInlineNavigationKey(editor, fileTableArrowEvent(editor, null)), true);
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[1].filepath);
  assert.equal(editor.inlineDraftRows[rows[0].filepath].translations[0], 'invalid table-origin draft');
  assert.equal([...records.values()][0].state, 'active');
  assert.equal(editor.inlineFindingsFor(rows[0].filepath)[0].level, 'error');
  assert.equal(calls.promotions.length, 0); assert.equal(calls.alerts.length, 0);
});

test('pending table Ctrl+Arrow does not move again or steal focus from a newer manual row selection', async () => {
  const { editor, rows, calls, store } = await inlineNavigationHarness();
  assert.equal(await editor.finishInlineSession({ promote: false }), true);
  const gate = deferred(); let reads = 0;
  store.getTranslationDraft = async () => { if (++reads === 1) await gate.promise; return null; };
  const navigating = dispatchInlineNavigationKey(editor, fileTableArrowEvent(editor, null));
  await tick(); assert.equal(editor.navigationBusy, true);
  const repeated = fileTableArrowEvent(editor, rows[1].filepath);
  editor.fileTableKeydown(repeated); assert.equal(repeated.defaultPrevented, true);
  assert.equal(reads, 1, 'A repeat during hydration must not start another destination');
  const selecting = editor.activateInlineRow(rows[2].filepath); await tick();
  gate.resolve(); assert.equal(await navigating, false); await selecting; await tick();
  assert.equal(editor.editorCurrentEditingDesc.filepath, rows[2].filepath);
  assert.equal(calls.translationFocus.length, 0); assert.equal(editor.navigationBusy, false);
});

function normalizedDraftFixture(extraDependencies = {}) {
  const N = require('../public/normalizedStore.js'), values = new Map(Object.values(N.stores).map(name => [name, new Map()]));
  const writes = [], reads = [];
  const db = { transaction(names) {
    const pending = []; let finished = false;
    const tx = { objectStore(name) {
      assert.ok(names.includes(name));
      return {
        get(id) { const req = {}; reads.push({ name, id }); queueMicrotask(() => {
          const previous = pending.findLast(write => write.name === name && write.id === id);
          req.result = previous ? copy(previous.value) : values.get(name).get(id) && copy(values.get(name).get(id)); req.onsuccess?.();
        }); return req; },
        put(row) { pending.push({ name, id: row.key, value: copy(row) }); },
        delete(id) { pending.push({ name, id }); },
        index(indexName) { return { getAll(scope) { const req = {}; queueMicrotask(() => {
          const field = indexName === 'by_path' ? 'pathKey' : indexName === 'by_kind' ? 'kindScope' : 'scope';
          req.result = [...values.get(name).values()].filter(row => row[field] === scope).map(copy); req.onsuccess?.();
        }); return req; } }; },
      };
    }, abort() { if (!finished) { finished = true; queueMicrotask(() => tx.onabort?.()); } } };
    setImmediate(() => { if (finished) return; finished = true;
      for (const write of pending) { writes.push(write); if (write.value) values.get(write.name).set(write.id, write.value); else values.get(write.name).delete(write.id); }
      tx.oncomplete?.();
    });
    return tx;
  } };
  const normalizeScope = scope => ({ accountId: scope.accountId || 'guest', game: scope.game, branchId: scope.branchId || 'default', sourceHash: scope.sourceHash });
  const api = N.create({ openDb: async () => db, normalizeScope, W: require('../public/workspaceState.js'), ...extraDependencies });
  const scope = { accountId: 'guest', game: 'poe1', branchId: 'default', sourceHash: 'source' };
  const source = { filepath: 'stat.txt', translations: { English: ['Source'], Thai: ['Original'], German: ['Original DE'] } };
  values.get(N.stores.baseline).set(api.key(api.baselineKey(scope), source.filepath), api.row(api.baselineKey(scope), source.filepath, source));
  const draftKey = 'translation_draft_v1:' + JSON.stringify(['guest', 'poe1', 'source', 'Thai', source.filepath]);
  const batch = { jobId: 'submitted', game: 'poe1', sourceHash: 'source', language: 'Thai', accountId: '', workspaceScope: scope,
    checkpoint: { key: draftKey, id: 'session', revision: null }, bases: { [source.filepath]: { translations: ['Original'] } },
    files: [{ filepath: source.filepath, translations: ['Submitted'] }] };
  const seedSubmission = value => values.get(N.stores.submissions).set(api.key(api.scopeKey(scope), value.jobId),
    api.row(api.scopeKey(scope), value.jobId, { batch: copy(value), state: 'queued', createdAt: 1 }));
  seedSubmission(batch);
  return { api, N, scope, source, draftKey, batch, values, db, reads, writes, seedSubmission };
}

test('normalized checkpoints compact and hydrate every recovery variant using one immutable per-file read', async () => {
  const h = normalizedDraftFixture(), { api, scope, source, draftKey } = h;
  const draft = { profile: scope.accountId, game: scope.game, sourceHash: scope.sourceHash, language: 'Thai', filepath: source.filepath,
    key: draftKey, id: 'primary', revision: 'primary-revision', state: 'active', source: copy(source), translations: ['Primary'], base: { translations: ['Original'] } };
  draft.conflicts = [{ ...copy(draft), id: 'variant', revision: 'variant-revision', translations: ['Variant'] }];
  draft.recovery = [{ ...copy(draft), id: 'older', revision: 'older-revision', translations: ['Older'] }];
  const row = api.draftRow(draft, source);
  assert.equal(row.value.source, undefined); assert.equal(row.value.conflicts[0].source, undefined); assert.equal(row.value.recovery[0].source, undefined);
  const hydrated = await api.hydrateDraft(h.db.transaction([h.N.stores.baseline], 'readonly'), row.value);
  assert.deepEqual(hydrated.source, source); assert.deepEqual(hydrated.conflicts[0].source, source); assert.deepEqual(hydrated.recovery[0].source, source);
  assert.equal(h.reads.length, 1, 'All same-baseline variants share a single per-file lookup.');
});

test('checkpoint normalization keeps anomalous captured source evidence instead of replacing it with the baseline', async () => {
  const h = normalizedDraftFixture(), { api, scope, source, draftKey } = h;
  const captured = { ...copy(source), translations: { ...copy(source.translations), English: ['Different captured comparison source'] } };
  const draft = { profile: scope.accountId, game: scope.game, sourceHash: scope.sourceHash, language: 'Thai', filepath: source.filepath,
    key: draftKey, id: 'primary', revision: 'primary-revision', state: 'active', source: captured,
    sourceRef: { game: scope.game, sourceHash: scope.sourceHash, filepath: source.filepath },
    translations: ['Recovered text'], base: { translations: ['Original'] } };
  draft.conflicts = [{ ...copy(draft), source: copy(source), id: 'matching-source', revision: 'matching-revision' }];
  const row = api.draftRow(draft, source);
  assert.deepEqual(row.value.source, captured); assert.equal(row.value.sourceRef, undefined);
  assert.equal(row.value.conflicts[0].source, undefined); assert.deepEqual(row.value.conflicts[0].sourceRef, draft.sourceRef);
  const hydrated = await api.hydrateDraft(h.db.transaction([h.N.stores.baseline], 'readonly'), row.value);
  assert.deepEqual(hydrated.source, captured); assert.deepEqual(hydrated.conflicts[0].source, source);
});

test('a concurrent checkpoint transfer returns the actual retained normalized revision instead of stale legacy text', async () => {
  for (const state of ['active', 'promoted']) {
    let h;
    h = normalizedDraftFixture({ legacyGet: async id => {
      assert.equal(id, h.draftKey);
      h.values.get(h.N.stores.drafts).set(id, h.api.draftRow({ ...legacy, state, revision: 'newer-normalized-revision',
        translations: state === 'active' ? ['Newer normalized text'] : [] }, h.source));
      return copy(legacy);
    } });
    const legacy = { profile: h.scope.accountId, game: h.scope.game, sourceHash: h.scope.sourceHash, language: 'Thai', filepath: h.source.filepath,
      key: h.draftKey, id: 'draft-session', revision: 'old-legacy-revision', state: 'active', source: copy(h.source),
      translations: ['Stale legacy text'], base: { translations: ['Original'] } };
    const actual = await h.api.draftGet(h.draftKey);
    assert.equal(actual.revision, 'newer-normalized-revision'); assert.equal(actual.state, state);
    assert.deepEqual(actual.source, h.source);
    assert.deepEqual(actual.translations, state === 'active' ? ['Newer normalized text'] : []);
    assert.equal(h.writes.filter(write => write.name === h.N.stores.drafts).length, 0);
    assert.deepEqual(legacy.translations, ['Stale legacy text']);
  }
});

test('durable submission sequence preserves equal-clock intake order and retries write nothing', async () => {
  const h = normalizedDraftFixture(), { api, N, scope, values } = h;
  const id = api.scopeKey(scope);
  values.get(N.stores.submissions).clear();
  // A removed workspace remains removed while its retained recovery commands
  // receive ordering; the sequence lives in a separate scoped metadata row.
  values.get(N.stores.migration).set(id, { key: id, scope: id, value: { state: 'ready', removed: true } });
  const first = { ...copy(h.batch), jobId: 'z-first' }, second = { ...copy(h.batch), jobId: 'a-second' };
  const clock = Date.now; Date.now = () => 1234;
  try {
    const a = await api.putSubmission(first), b = await api.putSubmission(second);
    assert.equal(a.createdAt, b.createdAt); assert.equal(a.sequence, 1); assert.equal(b.sequence, 2);
    assert.equal(values.get(N.stores.meta).size, 0);
    const count = h.writes.length;
    assert.deepEqual(await api.putSubmission(first), a); assert.equal(h.writes.length, count);
    const listed = await api.listSubmissions({ ...scope, language: 'Thai' });
    assert.deepEqual(listed.map(record => record.batch.jobId), ['z-first', 'a-second']);
    const different = { ...copy(first), files: [{ ...copy(first.files[0]), translations: ['Different content'] }] };
    await assert.rejects(api.putSubmission(different), /identifier.*different content/);
    assert.equal(h.writes.length, count);
    values.get(N.stores.submissions).delete(api.key(id, first.jobId));
    values.get(N.stores.receipts).set(api.key(id, first.jobId), api.row(id, first.jobId, { jobId: first.jobId, result: { status: 'local' } }));
    const completed = await api.putSubmission(first);
    assert.equal(completed.state, 'completed'); assert.deepEqual(completed.batch, first);
    assert.equal(h.writes.length, count, 'A receipt-backed retry does not re-journal or increment its sequence.');
  } finally { Date.now = clock; }
});

test('reviewing a direct submission creates a compact checkpoint and discard resolves its durable journal', async () => {
  const h = normalizedDraftFixture(), { api, batch, draftKey, values, N, scope } = h;
  await api.updateSubmission(batch, { state: 'review', error: { code: 'DRAFT_BASE_CHANGED', message: 'Changed base' } });
  const row = values.get(N.stores.drafts).get(draftKey);
  assert.equal(row.value.source, undefined); assert.equal(row.value.sourceRef.sourceHash, scope.sourceHash);
  assert.deepEqual(row.value.translations, ['Submitted']); assert.deepEqual(row.value.submissionJobIds, [batch.jobId]);
  const reviewed = await api.draftUpdate(draftKey, current => ({ status: 'discarded', record: { ...current, state: 'discarded',
    consumedRevision: current.revision, revision: current.revision + ':discarded', translations: [], base: null, source: null } }));
  assert.equal(reviewed.status, 'discarded'); assert.equal(values.get(N.stores.submissions).size, 0);
});

test('new submitted recovery invalidates an old checkpoint review while repeated recovery does not duplicate variants', async () => {
  const h = normalizedDraftFixture(), { api, batch, draftKey, values, N, scope, source } = h;
  const previous = { profile: scope.accountId, game: scope.game, sourceHash: scope.sourceHash, language: 'Thai', filepath: source.filepath,
    key: draftKey, id: 'primary', revision: 'reviewed-revision', state: 'active', source: copy(source),
    translations: ['Other tab text'], base: { translations: ['Original'] }, conflicts: [] };
  values.get(N.stores.drafts).set(draftKey, api.draftRow(previous, source));
  await api.updateSubmission(batch, { state: 'review' });
  const row = values.get(N.stores.drafts).get(draftKey);
  assert.equal(row.value.translations[0], 'Other tab text'); assert.notEqual(row.value.revision, previous.revision);
  assert.equal(row.value.conflicts.length, 1); assert.equal(row.value.conflicts[0].submissionJobId, batch.jobId);
  const writes = h.writes.length;
  await api.updateSubmission(batch, { state: 'review' });
  assert.equal(h.writes.length, writes, 'An unchanged review retry writes nothing.');
  const stale = await api.draftUpdate(draftKey, current => ({ status: current.revision === previous.revision ? 'discarded' : 'conflict', record: current, write: false }));
  assert.equal(stale.status, 'conflict');
});

test('equal submitted recovery links its journal without creating a second checkpoint copy', async () => {
  const h = normalizedDraftFixture(), { api, batch, draftKey, values, N, scope, source } = h;
  const previous = { profile: scope.accountId, game: scope.game, sourceHash: scope.sourceHash, language: 'Thai', filepath: source.filepath,
    key: draftKey, id: 'primary', revision: 'primary-revision', state: 'active', source: copy(source),
    translations: ['Submitted'], base: copy(batch.bases[source.filepath]), conflicts: [] };
  values.get(N.stores.drafts).set(draftKey, api.draftRow(previous, source));
  await api.updateSubmission(batch, { state: 'review' });
  const current = values.get(N.stores.drafts).get(draftKey).value;
  assert.equal(current.revision, previous.revision); assert.equal(current.conflicts.length, 0);
  assert.deepEqual(current.submissionJobIds, [batch.jobId]);
});

test('editing a submitted recovery preserves the journal links through the next explicit Save', async () => {
  const h = harness(), { editor, desc, calls } = h;
  await editor.editFile(desc.filepath); editor.editorBlocks[0].translation = 'Reviewed draft'; await editor.flushEditorDraft();
  editor._draftSession.record.submissionJobId = 'review-one'; editor._draftSession.record.submissionJobIds = ['review-one', 'review-two'];
  editor.editorBlocks[0].translation = 'Edited reviewed draft'; await editor.flushEditorDraft();
  assert.deepEqual(copy(editor._draftSession.record.submissionJobIds), ['review-one', 'review-two']);
  assert.equal(await editor.editorSave({ close: false }), true);
  assert.deepEqual(copy(calls.promotions.at(-1).options.draft.submissionJobIds), ['review-one', 'review-two']);
});

test('cold import recovery reconstructs exact snapshots while one-file writes exclude every archived record', async () => {
  const h = normalizedDraftFixture(), { api, N, scope, source, values } = h;
  const archive = [{ id: 'retained-recovery', at: 5, sourceHash: 'previous', reason: 'Changed duplicate selection',
    descs: [{ ...copy(source), translations: { English: ['Earlier English'], Thai: ['Earlier staged Thai'], German: ['Earlier German'] } },
      { ...copy(source), translations: { English: ['Duplicate original English'], Thai: ['Duplicate entry'] } }],
    status: { [source.filepath]: { needsReview: true, lastEditedAt: 3 } } },
    { sourceHash: 'another', descs: [], status: {}, custom: { retained: true } }, { id: 'metadata-only', reason: 'Retained context' }];
  const workspace = { game: scope.game, sourceHash: scope.sourceHash, stagedVersion: 1, descs: [copy(source)],
    staged: {}, status: {}, importRecovery: copy(archive) };
  const selected = [N.stores.meta, N.stores.baseline, N.stores.files, N.stores.records];
  await api.transaction(selected, 'readwrite', tx => api.writeWorkspace(tx, scope, workspace));
  const storedMeta = values.get(N.stores.meta).get(api.scopeKey(scope)).value;
  assert.equal(storedMeta.importRecovery, undefined);
  assert.ok(JSON.stringify(storedMeta).length < 256, 'Hot metadata excludes all archived file arrays.');
  const archivedRows = [...values.get(N.stores.records).values()].filter(row => row.value.field === 'importRecovery');
  assert.ok(archivedRows.length > archive.length);
  assert.ok(archivedRows.every(row => !Object.hasOwn(row, 'pathKey')));
  assert.ok(archivedRows.filter(row => row.value.kind === 'group').every(row => !(row.value.data.descs || []).length));
  const cold = await api.transaction(selected, 'readonly', tx => api.readWorkspace(tx, scope));
  assert.deepEqual(cold.importRecovery, archive); assert.equal(cold._storageArchiveKinds, undefined);
  const partial = await api.transaction(selected, 'readonly', tx => api.readWorkspace(tx, scope, [source.filepath]));
  assert.equal(partial.importRecovery, undefined);
  const merged = api.mergeWorkspaceRecords(cold, partial);
  assert.equal(merged.importRecovery, cold.importRecovery); assert.equal(merged._storageArchiveKinds, undefined);
  partial.status[source.filepath] = { lastEditedAt: 20 };
  const previousWrites = h.writes.length;
  await api.transaction(selected, 'readwrite', tx => api.writeWorkspace(tx, scope, partial, [source.filepath]));
  assert.equal(h.writes.slice(previousWrites).filter(write => write.value?.value?.field === 'importRecovery').length, 0);
  assert.deepEqual([...values.get(N.stores.records).values()].filter(row => row.value.field === 'importRecovery'), archivedRows);
  const after = await api.transaction(selected, 'readonly', tx => api.readWorkspace(tx, scope));
  assert.deepEqual(after.importRecovery, archive);
});
