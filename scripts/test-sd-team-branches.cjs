const test = require('node:test');
const assert = require('node:assert/strict');
const SDTeams = require('../public/sdTeamBranches.js');

const scope = { accountId: 'translator', game: 'poe2', branchId: 'default', language: 'Thai', logicalKey: 'statdescription' };
const archive = { baselineId: 'baseline-v7', zipHash: 'a'.repeat(64), zipSize: 1024 };

test('team advancement retains the exact predecessor identity and accepted sequence captured at import', () => {
  const checkpoint = { id: 'checkpoint-v7', baselineId: 'baseline-v7', parentBaselineId: 'baseline-v6', parentHeadId: 'entry-v6', parentSequence: 8 };
  const state = { revision: 2, head: { id: 'entry-v6', baselineId: 'baseline-v6', sequence: 8 } };
  const body = SDTeams.advanceBody(scope, checkpoint, 'room-v7', state);
  assert.deepEqual(body, { game: 'poe2', branchId: 'default', language: 'Thai', logicalKey: 'statdescription', baselineId: 'baseline-v7',
    roomId: 'room-v7', expectedHeadId: 'entry-v6', expectedOriginVersionId: null, expectedRevision: 2,
    expectedPredecessorSequence: 8, idempotencyKey: 'checkpoint-v7' });
  assert.throws(() => SDTeams.advanceBody(scope, checkpoint, 'room-v7', { ...state, head: { ...state.head, sequence: 9 } }), { code: 'SD_TEAM_PREDECESSOR_CHANGED' });
  assert.throws(() => SDTeams.advanceBody(scope, checkpoint, 'room-v7', { ...state, head: { ...state.head, id: 'entry-other' } }), { code: 'SD_TEAM_HEAD_CHANGED' });
});

test('the graph retains local advances before the team head and keeps Origin distinct', () => {
  const branch = { head: { id: 'team-v7', baselineId: 'v7' }, origin: { versionId: 'release-v9', baselineId: 'v9' },
    history: [{ id: 'team-v7', baselineId: 'v7' }, { id: 'team-v6', baselineId: 'v6' }] };
  const rows = SDTeams.graphRows(branch, [{ id: 'local-v7', baselineId: 'v7' }, { id: 'local-v8', baselineId: 'v8' }]);
  assert.deepEqual(rows.map(row => [row.id, row.type]), [['local-v8', 'pending'], ['team-v7', 'team'], ['team-v6', 'team'], ['origin:release-v9', 'origin']]);
});

test('an explicitly adopted starting source stays independent of the current Origin', () => {
  const checkpoint = { id: 'adopted', baselineId: archive.baselineId, parentBaselineId: '', adoptExisting: true };
  const state = { revision: 0, head: null, origin: { versionId: 'v5', baselineId: 'baseline-v5', roomId: 'room-v5', sequence: 18 } };
  const command = SDTeams.advanceBody(scope, checkpoint, 'room-v7', state);
  assert.equal(command.adoptExisting, true);
  assert.equal(command.expectedHeadId, null);
  assert.equal(command.expectedOriginVersionId, null);
  assert.equal(command.expectedPredecessorSequence, null);
  assert.throws(() => SDTeams.advanceBody(scope, checkpoint, 'room-v7', { ...state, head: { id: 'already-started' } }), { code: 'SD_TEAM_HEAD_CHANGED' });
});

test('a retained original from another team skips reading or uploading the local ZIP', async () => {
  const sent = [];
  const original = { archive, zipHash: archive.zipHash };
  const translator = { ...scope, language: 'German' };
  const vm = { sdTeamOriginalsLoaded: true };
  const client = { request: async (path, options) => { sent.push({ path, options }); return { status: 'ready', original }; } };
  const result = await SDTeams.mixin.methods.sdTeamEnsureOriginal.call(vm, archive, { scope: translator, client, current: () => true });
  assert.equal(result, original);
  assert.deepEqual(sent, [{ path: '/v1/sd-originals/poe2/claim', options: { method: 'POST', body: { zipHash: archive.zipHash, zipSize: archive.zipSize, archive }, signal: undefined } }]);
});

test('canonical parser differences stop branch attachment without substituting another baseline', async () => {
  const client = { request: async () => ({ status: 'ready', original: { archive: { ...archive, baselineId: 'different-parser' } } }) };
  await assert.rejects(SDTeams.mixin.methods.sdTeamEnsureOriginal.call({}, archive, { scope, client, current: () => true }), /different parser decisions/);
});

test('a teammate advancing the same source still synchronizes the retained local workspace before acknowledgment', async () => {
  const order = [], checkpoints = [{ id: 'offline-v7', baselineId: archive.baselineId, parentBaselineId: 'old-baseline', archive }];
  const state = { revision: 4, head: { id: 'team-v7', baselineId: archive.baselineId, roomId: 'room-v7' } };
  const oldStore = globalThis.OfflineStore;
  globalThis.OfflineStore = { listSDTeamBranchCheckpoints: async () => checkpoints, putSDTeamBranchView: async () => order.push('view'),
    ackSDTeamBranchCheckpoint: async (_scope, id) => order.push('ack:' + id) };
  try {
    const client = { request: async path => { assert.match(path, /^\/v1\/sd-team-branch\?/); return state; } };
    const vm = { sdTeamBranchVisible: true, _cloud: client, sdTeamPolicy: {}, sdTeamRequestContext: () => ({ scope, client, current: () => true }),
      sdTeamSyncCheckpointRoom: async item => { order.push('sync:' + item.id); return { id: 'room-v7', remoteChanged: false }; } };
    await SDTeams.mixin.methods.sdTeamDrain.call(vm);
    assert.deepEqual(order, ['sync:offline-v7', 'view', 'ack:offline-v7']);
    assert.deepEqual(vm.sdTeamCheckpoints, []);
  } finally { globalThis.OfflineStore = oldStore; }
});

test('queued duplicates of an earlier team version stop without syncing that room or acknowledging the queue', async () => {
  const checkpoint = { id: 'duplicate-v7', baselineId: archive.baselineId, parentBaselineId: 'baseline-v8', archive };
  const earlier = { id: 'team-v7', baselineId: archive.baselineId, roomId: 'room-v7', archive };
  const state = { revision: 4, head: { id: 'team-v8', baselineId: 'baseline-v8' }, history: [earlier] };
  const oldStore = globalThis.OfflineStore;
  const calls = [];
  globalThis.OfflineStore = { listSDTeamBranchCheckpoints: async () => [checkpoint] };
  try {
    const client = { request: async (path, options) => {
      calls.push(path);
      if (path !== '/v1/sd-team-branch/advance') return state;
      assert.equal(options.body, checkpoint.advanceBody);
      throw Object.assign(new Error('Open it from the branch history.'), { code: 'SD_TEAM_VERSION_EXISTS', status: 409 });
    } };
    const vm = { sdTeamBranchVisible: true, _cloud: client, sdTeamPolicy: {}, sdTeamRequestContext: () => ({ scope, client, current: () => true }) };
    await SDTeams.mixin.methods.sdTeamDrain.call(vm);
    assert.deepEqual(calls, [SDTeams.branchPath(scope)]);
    assert.deepEqual(vm.sdTeamCheckpoints, [checkpoint]);
    assert.equal(vm.sdTeamDuplicateVersion, earlier);
    assert.equal(vm.sdTeamSyncConflict, true);
    assert.match(vm.sdTeamSyncError, /Keep queued versions on this device/);

    calls.length = 0;
    checkpoint.advanceBody = { idempotencyKey: checkpoint.id, expectedHeadId: state.head.id, baselineId: checkpoint.baselineId };
    await SDTeams.mixin.methods.sdTeamDrain.call(vm);
    assert.deepEqual(calls, [SDTeams.branchPath(scope), '/v1/sd-team-branch/advance']);
    assert.deepEqual(vm.sdTeamCheckpoints, [checkpoint]);
    assert.equal(vm.sdTeamDuplicateVersion, earlier);
    assert.equal(vm.sdTeamSyncConflict, true);
    assert.match(vm.sdTeamSyncError, /Keep queued versions on this device/);
  } finally { globalThis.OfflineStore = oldStore; }
});

test('the queue reconciles an exact Origin and clears an obsolete empty import without advancing', async () => {
  const methods = SDTeams.mixin.methods, obsolete = { ...archive, baselineId: 'obsolete', zipHash: 'b'.repeat(64) };
  const checkpoints = [
    { id: 'empty', baselineId: obsolete.baselineId, archive: obsolete, parentBaselineId: 'stale' },
    { id: 'matched', baselineId: archive.baselineId, archive, parentBaselineId: 'stale' },
  ];
  const origin = { baselineId: archive.baselineId, zipHash: archive.zipHash, roomId: 'origin', archive };
  const state = { queuedMerge: true, head: null, origin };
  const order = [], oldStore = globalThis.OfflineStore;
  globalThis.OfflineStore = { listSDTeamBranchCheckpoints: async () => checkpoints, putSDTeamBranchView: async () => {},
    ackSDTeamBranchCheckpoint: async (_scope, id) => order.push('ack:' + id) };
  try {
    const client = { request: async requestPath => { assert.match(requestPath, /^\/v1\/sd-team-branch\?/); return state; } };
    const vm = { sdTeamBranchVisible: true, _cloud: client, sdTeamPolicy: {}, sdTeamRequestContext: () => ({ scope, client, current: () => true }),
      sdTeamQueuedSaved: async checkpoint => { order.push('check:' + checkpoint.id); return {}; },
      sdTeamMergeQueued: async (checkpoint, target) => { assert.equal(target, origin); order.push('merge:' + checkpoint.id); } };
    await methods.sdTeamDrain.call(vm);
    assert.deepEqual(order, ['check:empty', 'ack:empty', 'merge:matched', 'ack:matched']);
    assert.deepEqual(vm.sdTeamCheckpoints, []);
    assert.equal(vm.sdTeamSyncError, '');
  } finally { globalThis.OfflineStore = oldStore; }
});

test('a queued draft or recoverable submission prevents automatic acknowledgment', async () => {
  const methods = SDTeams.mixin.methods, oldStore = globalThis.OfflineStore;
  const checkpoint = { baselineId: archive.baselineId }, saved = { 'file.txt': { translations: ['Saved'] } };
  const draft = { state: 'active' };
  let drafts = [draft], submissions = [];
  globalThis.OfflineStore = {
    getVersionWorkspace: async localScope => ({ sourceHash: localScope.sourceHash, staged: { Thai: saved } }),
    listTranslationDrafts: async localScope => { assert.equal(localScope.profile, scope.accountId); return drafts; },
    listSaveSubmissions: async () => submissions,
  };
  try {
    const request = { scope, current: () => true };
    await assert.rejects(methods.sdTeamQueuedSaved.call({}, checkpoint, request), /drafts or recovery/);
    drafts = []; submissions = [{}];
    await assert.rejects(methods.sdTeamQueuedSaved.call({}, checkpoint, request), /drafts or recovery/);
    submissions = [];
    assert.deepEqual(await methods.sdTeamQueuedSaved.call({}, checkpoint, request), saved);
  } finally { globalThis.OfflineStore = oldStore; }
});

test('Keep on this device confirms during a background drain and shows progress until local retention completes', async () => {
  const methods = SDTeams.mixin.methods, order = [];
  let finishDrain;
  const done = new Promise(resolve => { finishDrain = resolve; });
  const vm = { sdTeamSyncConflict: true, sdTeamCheckpoints: [{ id: 'queued' }], _sdTeamDrain: { done },
    sdTeamRequestContext: () => ({ scope, current: () => true }),
    appConfirm: async () => { order.push('confirm'); return true; },
    managedLoadLocal: async () => order.push('reload'), sdTeamRefresh: () => order.push('refresh') };
  const oldStore = globalThis.OfflineStore;
  globalThis.OfflineStore = { ackSDTeamBranchCheckpoint: async () => order.push('keep') };
  try {
    const keep = methods.sdTeamKeepLocal.call(vm);
    await Promise.resolve();
    assert.deepEqual(order, ['confirm']);
    assert.equal(vm.sdTeamKeepingLocal, true);
    finishDrain();
    await keep;
    assert.deepEqual(order, ['confirm', 'keep', 'reload', 'refresh']);
    assert.equal(vm.sdTeamKeepingLocal, false);
    assert.deepEqual(vm.sdTeamCheckpoints, []);
  } finally { globalThis.OfflineStore = oldStore; }
});

test('online import hydrates the predecessor before capturing its exact sequence', async () => {
  const source = { id: 'team-v6', baselineId: 'baseline-v6', roomId: 'room-v6', sequence: 12 };
  const order = [], client = { request: async () => { order.push('read-branch'); return { head: source }; } };
  const vm = { sdTeamBranchVisible: true, sdTeamBusy: false, sdTeamScopeKey: 'scope-key', sourceLoaded: true,
    sourceIdentity: source.baselineId, sdTeamWorkingNode: source, sdTeamCheckpoints: [], sdTeamBranch: { head: source },
    readImportZipIdentity: async () => null,
    sdTeamNodeActive: () => true, sdTeamRequestContext: () => ({ scope, client, current: () => true }),
    async initializeCollaboration() {
      order.push('initialize');
      this._collaboration = { startRemote: async () => order.push('hydrate'), room: () => ({ ...source, identity: { sourceHash: source.baselineId } }) };
    },
    importUpdateZipFile: async (_file, _parsed, options) => { order.push('import'); assert.equal(options.teamImport.parentSequence, 12); } };
  await SDTeams.mixin.methods.sdTeamImportNext.call(vm, { name: 'Next.zip' });
  assert.deepEqual(order, ['initialize', 'hydrate', 'read-branch', 'import']);
  client.request = async () => ({ head: { ...source, sequence: 13 } });
  await SDTeams.mixin.methods.sdTeamImportNext.call(vm, { name: 'Next.zip' });
  assert.match(vm.sdTeamActionError, /accepted team work changed/);
  assert.equal(order.filter(step => step === 'import').length, 1);
});
