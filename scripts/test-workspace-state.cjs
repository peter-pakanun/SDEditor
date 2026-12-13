const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../public/workspaceState.js');
const P = require('../public/collaborationProtocol.js');

test('source metadata survives language status projections', () => {
  const local = { translations: { English: ['One'], Thai: ['one'] } };
  const status = { needsReview: true, deleted: false, deletedAt: 0, lastSourceAt: 42 };
  W.fileStatus(status, 'Thai', local);
  W.setFileStatus(status, 'German', { needsReview: false }, local);
  assert.equal(status.lastSourceAt, 42);
  assert.equal(status.deleted, false);
  assert.equal(status.deletedAt, 0);
  assert.equal(W.fileStatus(status, 'Thai', local).needsReview, true);
  W.setFileStatus(status, 'Thai', { needsReview: false });
  assert.equal(status.lastSourceAt, 42);
});

test('a migrated workspace does not rescan the archive on each language switch or save', () => {
  const workspace = { descs: [{ filepath: 'a.txt', translations: { English: ['One'], Thai: ['one'] }, hasChanges: true }], status: {} };
  W.scopeWorkspace(workspace, 'Thai');
  Object.defineProperty(workspace, 'descs', { get() { assert.fail('The migrated archive should not be traversed again.'); } });
  W.scopeWorkspace(workspace, 'German');
  assert.equal(workspace.languageStatusVersion, 1);
});

test('legacy Thai metadata belongs to Thai when German is selected first', () => {
  const local = { filepath: 'a.txt', translations: { English: ['One'], Thai: ['one'] }, hasChanges: true, isMissing: false };
  const status = { needsReview: true, lastEditedAt: 5, reviewCandidates: { Thai: { translations: ['one'] } } };
  W.scopeWorkspace({ descs: [local], status: { 'a.txt': status } }, 'German');
  assert.deepEqual(W.descriptionStatus(local, 'German'), { hasChanges: false, isMissing: false });
  assert.deepEqual(W.fileStatus(status, 'German', local), { needsReview: false });
  assert.equal(W.descriptionStatus(local, 'Thai').hasChanges, true);
  assert.deepEqual(W.fileStatus(status, 'Thai', local), { needsReview: true, lastEditedAt: 5 });
});

test('explicit metadata owner wins over translation keys and fallback', () => {
  const local = { statusLanguage: 'Thai', hasChanges: true, isMissing: true,
    translations: { English: ['One'], Thai: [''], German: ['eins'] } };
  const status = { statusLanguage: 'German', needsReview: true, lastExportedAt: 8 };
  assert.equal(W.descriptionStatus(local, 'German', 'French').hasChanges, false);
  assert.equal(W.descriptionStatus(local, 'Thai').isMissing, true);
  assert.equal(W.fileStatus(status, 'Thai', local, 'French').needsReview, false);
  assert.equal(W.fileStatus(status, 'German', local).lastExportedAt, 8);
});

test('setting German flags and timestamps preserves independent Thai metadata', () => {
  const local = { translations: { English: ['One'], Thai: ['one'] }, hasChanges: true };
  const status = { needsReview: true, lastEditedAt: 5, reviewCandidates: { Thai: { translations: ['old Thai'] } } };
  W.scopeWorkspace({ descs: [local], status: { 'a.txt': status } }, 'Thai');
  local.translations.German = ['eins'];
  W.setDescriptionStatus(local, 'German', { hasChanges: false, isMissing: true });
  W.setFileStatus(status, 'German', { needsReview: false, lastTranslatedAt: 9,
    reviewCandidates: { Thai: { translations: ['must not overwrite'] }, German: { translations: ['old German'] } } }, local);
  assert.deepEqual(W.descriptionStatus(local, 'Thai'), { hasChanges: true, isMissing: false });
  assert.deepEqual(W.descriptionStatus(local, 'German'), { hasChanges: false, isMissing: true });
  assert.deepEqual(W.fileStatus(status, 'Thai', local), { needsReview: true, lastEditedAt: 5 });
  assert.deepEqual(W.fileStatus(status, 'German', local), { needsReview: false, lastTranslatedAt: 9 });
  assert.equal(status.lastEditedAt, undefined, 'Thai timestamps are not projected into German.');
  assert.equal(status.statusLanguage, 'German');
  assert.deepEqual(status.reviewCandidates.Thai.translations, ['old Thai']);
  assert.deepEqual(status.reviewCandidates.German.translations, ['old German']);
});

test('a captured status patch applies only the selected language entry', () => {
  const local = { translations: { English: ['One'], Thai: ['one'] } };
  const status = {};
  W.setFileStatus(status, 'Thai', { needsReview: true, lastEditedAt: 5 }, local);
  W.setFileStatus(status, 'German', { needsReview: true, lastEditedAt: 99,
    languageStatus: { Thai: { needsReview: true, lastEditedAt: 99 }, German: { needsReview: false, lastEditedAt: 7 } } }, local);
  assert.equal(W.fileStatus(status, 'Thai', local).lastEditedAt, 5);
  assert.deepEqual(W.fileStatus(status, 'German', local), { needsReview: false, lastEditedAt: 7 });
});

test('explicit status writes retain bare legacy metadata while identifiable Thai status stays scoped', () => {
  const bare = { marker: 'kept', lastExportedAt: 3 };
  W.setFileStatus(bare, 'Thai', { lastEditedAt: 7, needsReview: false });
  assert.deepEqual(W.fileStatus(bare, 'Thai'), { marker: 'kept', lastExportedAt: 3, lastEditedAt: 7, needsReview: false });
  const thai = { marker: 'Thai only', needsReview: true };
  const local = { translations: { English: ['One'], Thai: ['one'] } };
  W.setFileStatus(thai, 'German', { needsReview: false }, local);
  assert.deepEqual(W.fileStatus(thai, 'Thai', local), { marker: 'Thai only', needsReview: true });
  assert.deepEqual(W.fileStatus(thai, 'German', local), { needsReview: false });
});

test('protocol projection migrates Thai review text while German shared files change', () => {
  const workspace = { descs: [{ filepath: 'a.txt', translations: { English: ['One'], Thai: ['one'] }, hasChanges: true }],
    status: { 'a.txt': { needsReview: true, lastEditedAt: 5 } } };
  const before = structuredClone(workspace);
  const projected = P.projectWorkspace(workspace, [{ filepath: 'a.txt', translations: ['eins'], trackedForExport: false, needsReview: false }], 'German');
  const local = projected.descs[0], status = projected.status['a.txt'];
  assert.deepEqual(workspace, before, 'Public projection leaves caller-owned state unchanged.');
  assert.deepEqual(local.translations.Thai, ['one']);
  assert.deepEqual(local.translations.German, [''], 'A baseline projection cannot create a staged German save.');
  assert.equal(W.descriptionStatus(local, 'Thai').hasChanges, false);
  assert.equal(W.descriptionStatus(local, 'German').hasChanges, false);
  assert.deepEqual(W.droppedForFile(projected, 'a.txt', 'Thai').snapshot.translations, ['one']);
  assert.equal(W.fileStatus(status, 'Thai', local).needsReview, false);
  assert.equal(W.fileStatus(status, 'German', local).needsReview, false);
  assert.equal(W.fileStatus(status, 'Thai', local).lastEditedAt, 5);
});

const sourceDesc = (english = 'One', translations = { Thai: ['one'], German: ['eins'] }) => ({ filepath: 'a.txt', name: 'stat',
  stats: ['stat'], variables: ['#'], remarks: ['remark'], translations: { English: [english], ...translations } });
const modern = (source = sourceDesc(), hash = 'old') => W.initializeWorkspace({ sourceHash: hash, descs: [], status: {} },
  { source: [source], sourceHash: hash, game: 'poe1', language: 'Thai' });
const online = (source = sourceDesc(), hash = 'old') => Object.assign(modern(source, hash), { workspaceOrigin: 'online' });

test('overflowing immutable SD originals match their exact local and collaboration baseline views without changing recovery', () => {
  const source = sourceDesc('One', { Thai: ['one', 'removed translation'] }), workspace = online(source, 'current');
  const previous = { ...source, translations: { English: ['One', 'Removed'], Thai: ['older one', 'older removed'] } };
  const candidate = W.dropTranslation(workspace, previous, 'Thai', { id: 'shared-overflow', ownership: 'online', revision: 3,
    originSourceHash: 'previous', translations: ['older one', 'older removed'] });
  const raw = { filepath: source.filepath, translations: ['one', 'removed translation'], revision: 0,
    needsReview: false, trackedForExport: false };
  const shared = { ...structuredClone(raw), translations: ['one'] };
  const before = structuredClone({ source, workspace, raw, shared });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').needsReview, true, 'Dropped review is independent of an unstaged baseline base.');
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', shared), true);
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw, shared), true);
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', shared, raw), true);
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw), true);
  assert.deepEqual({ source, workspace, raw, shared }, before, 'Base matching must not alter immutable entries, frozen recovery or request bytes.');
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai').id, candidate.id);
});

test('overflow base equivalence cannot hide authored revisions, stages, changed entries or a different source view', () => {
  const source = sourceDesc('One', { Thai: ['one', 'removed translation'], German: ['eins'] });
  const workspace = online(source, 'current'), raw = { translations: ['one', 'removed translation'], revision: 0 };
  const shared = { translations: ['one'], revision: 0 };
  for (const patch of [{ revision: 1 }, { trackedForExport: true }, { needsReview: true }, { filepath: 'another.txt' }]) {
    assert.equal(W.translationBaseMatches(workspace, source, 'Thai', { ...shared, ...patch }), false);
    assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw, { ...shared, ...patch }), false);
  }
  for (const translations of [['changed'], ['one', 'changed removed'], ['one', 'removed translation', 'extra']]) {
    assert.equal(W.translationBaseMatches(workspace, source, 'Thai', { translations, revision: 0 }), false);
    assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw, { translations, revision: 0 }), false);
  }
  assert.equal(W.translationBaseMatches(workspace, source, 'German', shared), false, 'A different language cannot borrow the overflowing block.');
  assert.equal(W.translationBaseMatches(workspace, { ...source, translations: { English: ['One', 'Two', 'Three'], Thai: source.translations.Thai } }, 'Thai', shared), false,
    'Short translations use ordinary exact padded-base matching.');
  assert.equal(W.translationBaseMatches({ ...workspace, contentMode: 'clienttext' }, source, 'Thai', shared), false);
  W.stageTranslation(workspace, { filepath: source.filepath, translations: ['one'] }, 'Thai', { source });
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw), false, 'An authored stage cannot match the raw overflow through a prefix.');
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', raw, shared), false, 'An explicit current view cannot bypass an active stage.');
  assert.equal(W.translationBaseMatches(workspace, source, 'Thai', { ...shared, trackedForExport: true, revision: 9 }), true,
    'Ordinary exact committed text comparisons retain their existing semantics.');
});

test('shared-only legacy recovery is discoverable locally without becoming local Dropped workload', () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  W.stageTranslation(workspace, { filepath: source.filepath, translations: ['local correction'] }, 'Thai', { source });
  const before = W.workspaceFile(workspace, source, 'Thai');
  W.dropTranslation(workspace, sourceDesc('Previous managed source'), 'Thai', { id: 'dropped_legacy-shared', ownership: 'online', game: 'poe1',
    originSourceHash: 'managed-previous', targetSourceHash: 'current', translations: ['shared preserved text'] });
  const state = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(state.hasSharedRecovery, true); assert.equal(state.hasLocalRecovery, false);
  for (const field of ['isDropped', 'isMissing', 'isRevised', 'hasChanges', 'needsReview']) assert.equal(state[field], before[field], field);
  assert.equal(state.isDropped, false); assert.equal(state.isRevised, true);
  const status = W.setFileMetadata({}, 'Thai', { lastEditedAt: 7, hasSharedRecovery: true });
  assert.equal(status.hasSharedRecovery, undefined); assert.equal(status.languageStatus.Thai.hasSharedRecovery, undefined);
});

test('an absent SD language is Missing without Error while tagged incomplete blocks are both', () => {
  const absent = sourceDesc('One', {}), before = structuredClone(absent), workspace = modern(absent, 'current');
  const state = W.workspaceFile(workspace, absent, 'Thai');
  assert.equal(state.isMissing, true); assert.equal(state.isInvalidTranslation, false);
  assert.equal(state.languageBlockPresent, false); assert.equal(state.translationIssues.valid, false);
  assert.equal(state.hasChanges, false); assert.deepEqual(state.translations, ['']);
  for (const values of [[], [''], [' \t'], ['\\n@\u200b'], ['useful', '']]) {
    const tagged = sourceDesc('One', { Thai: values });
    const projected = W.workspaceFile(modern(tagged, 'current'), tagged, 'Thai');
    assert.equal(projected.isMissing, true); assert.equal(projected.isInvalidTranslation, true);
    assert.equal(projected.languageBlockPresent, true); assert.equal(projected.hasChanges, false);
  }
  assert.deepEqual(absent, before, 'Rendering a Missing row cannot insert a baseline language tag.');
});

test('complete saves on an absent SD baseline and their reset preserve language-tag provenance', () => {
  const source = sourceDesc('One', { German: ['eins'] }), before = structuredClone(source), workspace = modern(source, 'current');
  assert.throws(() => W.stageTranslation(workspace, { filepath: 'a.txt', translations: [''] }, 'Thai', { source }),
    { code: 'SD_TRANSLATION_INVALID' }, 'An absent baseline never permits a newly staged blank.');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['หนึ่ง'] }, 'Thai', { source });
  const saved = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(saved.hasChanges, true); assert.equal(saved.isMissing, false); assert.equal(saved.isInvalidTranslation, false);
  assert.equal(saved.languageBlockPresent, true); assert.equal(saved.isRevised, false);
  assert.deepEqual(W.workspaceFile(workspace, source, 'German').translations, ['eins']);
  assert.equal(W.workspaceFile(workspace, source, 'French').isInvalidTranslation, false);
  const reset = P.projectWorkspace(workspace, [{ filepath: 'a.txt', translations: [], trackedForExport: false,
    stagingReset: true, revision: 2 }], 'Thai', [source]);
  const resetState = W.workspaceFile(reset, source, 'Thai');
  assert.equal(resetState.hasChanges, false); assert.equal(resetState.isMissing, true);
  assert.equal(resetState.isInvalidTranslation, false); assert.equal(resetState.languageBlockPresent, false);
  assert.deepEqual(source, before, 'Saving, switching language and a server reset keep the immutable tag absence.');
});

test('legacy migration captures staged and dropped text before pruning every modern boolean flag', () => {
  const source = sourceDesc('One', { Thai: ['one'], German: [''] });
  const local = sourceDesc('One', { Thai: ['one'] });
  Object.assign(local, { hasChanges: true, isMissing: false, isEdited: true, isRevised: true, isDropped: false, statusLanguage: 'Thai',
    languageStatus: { Thai: { hasChanges: true, isMissing: false } } });
  const workspace = { sourceHash: 'current', descs: [local], status: { 'a.txt': { statusLanguage: 'German', needsReview: true,
    deleted: false, deletedAt: 0, lastSourceAt: 42,
    languageStatus: { Thai: { needsReview: false, lastEditedAt: 11 }, German: { needsReview: true, lastTranslatedAt: 22 } },
    reviewCandidates: { German: { sourceHash: 'old', translations: ['old German'] } } } },
    history: [{ hasChanges: true, isMissing: false, needsReview: true, translations: ['historic'] }] };
  W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', game: 'poe1', language: 'German' });
  assert.deepEqual(workspace.staged.Thai['a.txt'].translations, ['one']);
  assert.deepEqual(W.droppedForFile(workspace, 'a.txt', 'German').snapshot.translations, ['old German']);
  assert.equal(workspace.statusMetadataVersion, 1);
  for (const value of [local, workspace.status['a.txt'], ...Object.values(workspace.status['a.txt'].languageStatus)]) {
    for (const field of ['hasChanges', 'isMissing', 'isEdited', 'isRevised', 'isDropped', 'needsReview', 'trackedForExport']) assert.equal(Object.hasOwn(value, field), false, field);
  }
  assert.equal(local.languageStatus, undefined);
  assert.equal(workspace.status['a.txt'].languageStatus.Thai.lastEditedAt, 11);
  assert.equal(workspace.status['a.txt'].languageStatus.German.lastTranslatedAt, 22);
  assert.equal(workspace.status['a.txt'].lastSourceAt, 42); assert.equal(workspace.status['a.txt'].deleted, false);
  assert.equal(workspace.history[0].needsReview, true, 'History retains the meaning of its old snapshot.');
});

test('legacy migration does not stage absent ZIP translations padded for ordinary or DNT editor rows', () => {
  for (const english of ['One', '[DNT] One']) for (const baseline of [{}, { Thai: [] }, { Thai: [''] }]) {
    const source = sourceDesc(english, baseline);
    const local = sourceDesc(english, { Thai: [''] });
    local.hasChanges = false;
    const workspace = { descs: [local], status: {} };
    W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', game: 'poe1', language: 'Thai' });
    assert.equal(workspace.staged.Thai?.['a.txt'], undefined, JSON.stringify([english, baseline]));
    const state = W.workspaceFile(workspace, source, 'Thai');
    assert.equal(state.hasChanges, false);
    assert.equal(state.isMissing, true);
    assert.deepEqual(state.translations, ['']);
    assert.deepEqual(source.translations, { English: [english], ...baseline }, 'Migration leaves the immutable ZIP intact.');
  }
});

test('legacy migration ignores display padding after a partial ZIP translation without truncating extra entries', () => {
  const source = sourceDesc('One', { Thai: ['one'] });
  source.translations.English.push('Two');
  const local = structuredClone(source);
  local.translations.Thai = ['one', ''];
  local.hasChanges = false;
  const workspace = { descs: [local], status: {} };
  W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', language: 'Thai' });
  assert.equal(workspace.staged.Thai?.['a.txt'], undefined);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isMissing, true);

  const extra = structuredClone(local);
  extra.translations.Thai = ['one', '', ''];
  const mismatched = { descs: [extra], status: {} };
  W.initializeWorkspace(mismatched, { source: [source], sourceHash: 'current', language: 'Thai' });
  assert.equal(mismatched.staged.Thai?.['a.txt'], undefined);
  assert.deepEqual(Object.values(mismatched.invalidTranslationArchive)[0].stage.translations, ['one', '', '']);
  assert.equal(W.workspaceFile(mismatched, source, 'Thai').isMissing, true);
});

test('legacy migration preserves valid differences and unchanged saves while archiving explicit blanks', () => {
  for (const [baseline, saved, hasChanges] of [
    [{}, ['authored'], false],
    [{ Thai: ['one'] }, ['changed'], false],
    [{ Thai: ['one'] }, [''], false],
    [{}, [''], true],
    [{ Thai: ['one'] }, ['one'], true],
  ]) {
    const source = sourceDesc('One', baseline);
    const local = sourceDesc('One', { Thai: saved });
    local.hasChanges = hasChanges;
    const workspace = { descs: [local], status: {} };
    W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', language: 'Thai' });
    if (saved.some(text => !text.trim())) {
      assert.equal(workspace.staged.Thai?.['a.txt'], undefined);
      assert.deepEqual(Object.values(workspace.invalidTranslationArchive)[0].stage.translations, saved);
      assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, false);
    } else {
      assert.deepEqual(workspace.staged.Thai['a.txt'].translations, saved);
      assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, true);
    }
  }
});

test('legacy padded translation comparison stays scoped to each language', () => {
  const source = sourceDesc('One', { Thai: ['one'] });
  const local = sourceDesc('One', { Thai: ['correction'], German: [''] });
  local.statusLanguage = 'German'; local.hasChanges = false;
  const workspace = { descs: [local], status: {} };
  W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', language: 'German' });
  assert.deepEqual(workspace.staged.Thai['a.txt'].translations, ['correction']);
  assert.equal(workspace.staged.German?.['a.txt'], undefined);
});

function placeholderRepairFixture({ shared = false, account = true, pending = false } = {}) {
  const source = sourceDesc('One', {}), workspace = modern(source, 'current');
  workspace.descs = [sourceDesc('One', { Thai: [''] })];
  workspace.staged.Thai = { 'a.txt': { sourceHash: 'current', translations: [''], before: [], savedAt: 7 } };
  const identity = { accountId: 'account', game: 'poe1', sourceHash: 'current', language: 'Thai' };
  const room = { mode: 'sparse', identity, local: {}, shared: {}, outbox: [], conflicts: [],
    recovery: [{ id: 'join-recovery', at: 7, reason: 'Local edited translation before joining',
      files: [{ filepath: 'a.txt', translations: [''], trackedForExport: true, needsReview: false }] }] };
  room.local['a.txt'] = { filepath: 'a.txt', translations: [''], trackedForExport: true, needsReview: false, revision: shared ? 1 : 0 };
  if (shared) room.shared['a.txt'] = structuredClone(room.local['a.txt']);
  if (pending) {
    room.outbox.push({ id: 'join-pending', origin: 'merge', kind: 'join', status: 'pending', files: [{
      base: { filepath: 'a.txt', translations: [''], trackedForExport: false, needsReview: false, revision: 0 },
      yours: structuredClone(room.local['a.txt']),
    }] });
    room.conflicts.push({ id: 'join-conflict', mutationId: 'join-pending', filepath: 'a.txt' });
  }
  if (account) workspace.collaborationAccountId = identity.accountId;
  const collaboration = { rooms: account ? { [P.scopeKey(identity)]: room } : {} };
  const options = { source: [source], collaboration, receipts: [], revisions: [], game: 'poe1', evidenceComplete: true };
  return { source, workspace, room, options };
}

test('local migration placeholder repair preserves a recovery snapshot and is idempotent', () => {
  const { source, workspace, options } = placeholderRepairFixture({ account: false });
  const before = structuredClone(workspace.staged.Thai['a.txt']);
  assert.equal(W.repairLegacyPlaceholders(workspace, options), true);
  assert.equal(workspace.staged.Thai['a.txt'], undefined);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, false);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isMissing, true);
  const archive = Object.values(workspace.placeholderRepairArchive);
  assert.equal(archive.length, 1); assert.deepEqual(archive[0].staged, before);
  assert.equal(archive[0].sourceHash, 'current'); assert.equal(archive[0].language, 'Thai');
  assert.equal(archive[0].status, 'local');
  const repaired = structuredClone(workspace);
  assert.equal(W.repairLegacyPlaceholders(workspace, options), false);
  assert.deepEqual(workspace, repaired);
  assert.deepEqual(source.translations, { English: ['One'] });
});

test('own pending placeholder joins are canceled without removing unrelated queued work or recovery', () => {
  const { workspace, room, options } = placeholderRepairFixture({ pending: true });
  const unrelated = { id: 'actual-save', origin: 'save', files: [{ yours: { filepath: 'b.txt', translations: ['authored'] } }] };
  room.outbox.push(unrelated);
  const recovery = structuredClone(room.recovery), stage = structuredClone(workspace.staged.Thai['a.txt']);
  assert.equal(W.repairLegacyPlaceholders(workspace, options), true);
  assert.deepEqual(room.outbox, [unrelated]); assert.deepEqual(room.conflicts, []);
  assert.deepEqual(room.recovery, recovery);
  assert.equal(workspace.staged.Thai['a.txt'], undefined); assert.equal(room.local['a.txt'], undefined);
  assert.deepEqual(Object.values(workspace.placeholderRepairArchive)[0].staged, stage);
  assert.equal(room.placeholderRepairs.length, 1);
  assert.equal(room.placeholderRepairs[0].filepath, 'a.txt');
  const queued = structuredClone(room.placeholderRepairs);
  assert.equal(W.repairLegacyPlaceholders(workspace, options), false);
  assert.deepEqual(room.placeholderRepairs, queued);
});

test('already shared invalid placeholder is excluded from Saved while its server repair remains queued', () => {
  const { workspace, source, room, options } = placeholderRepairFixture({ shared: true });
  const shared = structuredClone(room.shared['a.txt']), stage = structuredClone(workspace.staged.Thai['a.txt']);
  assert.equal(W.repairLegacyPlaceholders(workspace, options), true);
  assert.deepEqual(workspace.staged.Thai['a.txt'], stage);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, false);
  assert.deepEqual(room.shared['a.txt'], shared);
  assert.equal(room.placeholderRepairs.length, 1); assert.equal(room.placeholderRepairs[0].baseRevision, 1);
  assert.equal(Object.values(workspace.placeholderRepairArchive)[0].status, 'pending');
});

test('placeholder repair protects authored work, dropped provenance and incompatible shared scopes', () => {
  const protectors = [
    ['explicit save', f => { f.workspace.staged.Thai['a.txt'].saveOrigin = 'save'; }],
    ['explicit legacy save', f => { f.workspace.staged.Thai['a.txt'].saveOrigin = 'legacy_save'; }],
    ['previous translation', f => { f.workspace.staged.Thai['a.txt'].before = ['old text']; }],
    ['nonempty text', f => { f.workspace.staged.Thai['a.txt'].translations = ['authored']; }],
    ['extra blank entry', f => { f.workspace.staged.Thai['a.txt'].translations = ['', '']; }],
    ['different stage source', f => { f.workspace.staged.Thai['a.txt'].sourceHash = 'old'; }],
    ['ZIP already has a blank translation', f => { f.source.translations.Thai = ['']; }],
    ['authored timestamp', f => { f.workspace.status['a.txt'] = { statusLanguage: 'Thai', lastEditedAt: 9 }; }],
    ['authored language timestamp', f => { f.workspace.status['a.txt'] = { languageStatus: { Thai: { lastTranslatedAt: 9 } } }; }],
    ['translation history', f => { f.options.revisions.push({ filepath: 'a.txt', lang: 'Thai', translations: [''], savedAt: 9 }); }],
    ['save receipt', f => { f.options.receipts.push({ signature: JSON.stringify({ scope: ['poe1', 'Thai', 'current', 'account'],
      files: [{ filepath: 'a.txt', translations: [''] }] }) }); }],
    ['active Dropped', f => { W.dropTranslation(f.workspace, f.source, 'Thai', { id: 'dropped', translations: ['old'] }); }],
    ['resolved Dropped assignment', f => {
      const candidate = W.dropTranslation(f.workspace, f.source, 'Thai', { id: 'dropped', translations: ['old'] });
      W.discardDropped(f.workspace, 'a.txt', 'Thai', { id: candidate.id, revision: candidate.revision });
    }],
    ['explicit pending save', f => { f.room.outbox.push({ id: 'blank-save', origin: 'save', files: [{ yours: f.room.local['a.txt'] }] }); }],
    ['unknown join provenance', f => { f.room.recovery = []; }],
    ['another account room', f => { f.room.identity.accountId = 'other'; }],
    ['another language room', f => { f.room.identity.language = 'German'; }],
    ['another game room', f => { f.room.identity.game = 'poe2'; }],
    ['another source room', f => { f.room.identity.sourceHash = 'future'; }],
    ['later shared revision', f => { f.room.shared['a.txt'].revision = 2; }],
    ['shared nonblank text', f => { f.room.shared['a.txt'].translations = ['authored']; }],
    ['shared review text', f => { f.room.shared['a.txt'].needsReview = true; }],
    ['shared untracked text', f => { f.room.shared['a.txt'].trackedForExport = false; }],
  ];
  for (const [name, protect] of protectors) {
    const fixture = placeholderRepairFixture({ shared: true });
    protect(fixture);
    const before = structuredClone(fixture.workspace.staged), outbox = structuredClone(fixture.room.outbox);
    assert.equal(W.repairLegacyPlaceholders(fixture.workspace, fixture.options), false, name);
    assert.deepEqual(fixture.workspace.staged, before, name);
    assert.deepEqual(fixture.room.outbox, outbox, name);
    assert.equal(fixture.room.placeholderRepairs, undefined, name);
    assert.equal(fixture.workspace.placeholderRepairArchive, undefined, name);
  }
});

test('placeholder repair waits for complete evidence and preserves unrelated language text', () => {
  const fixture = placeholderRepairFixture({ shared: true });
  const stage = structuredClone(fixture.workspace.staged);
  assert.equal(W.repairLegacyPlaceholders(fixture.workspace, { ...fixture.options, evidenceComplete: false }), false);
  assert.deepEqual(fixture.workspace.staged, stage); assert.equal(fixture.workspace.placeholderRepairVersion, undefined);
  assert.equal(W.repairLegacyPlaceholders(fixture.workspace, { ...fixture.options, source: [] }), false);
  assert.equal(fixture.workspace.placeholderRepairVersion, undefined);
  fixture.workspace.staged.German = { 'a.txt': { sourceHash: 'current', translations: [''], before: [], savedAt: 8 } };
  const german = structuredClone(fixture.workspace.staged.German);
  assert.equal(W.repairLegacyPlaceholders(fixture.workspace, fixture.options), true);
  assert.deepEqual(fixture.workspace.staged.German, german, 'No German room evidence means no German repair.');
  assert.equal(Object.values(fixture.workspace.placeholderRepairArchive).length, 1);
});

test('authored staged provenance survives unchanged server acknowledgments', () => {
  const source = sourceDesc('One', {}), workspace = modern(source, 'current');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['authored'] }, 'Thai', { source, saveOrigin: 'legacy_save' });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['authored'], beforeTranslations: [] }, 'Thai', { source });
  assert.equal(workspace.staged.Thai['a.txt'].saveOrigin, 'legacy_save');
});

test('clean metadata readers and writes cannot regenerate persisted false status flags', () => {
  const local = sourceDesc(), status = { statusLanguage: 'Thai', lastEditedAt: 5, languageStatus: { Thai: { lastEditedAt: 5 } } };
  const before = structuredClone(local);
  assert.equal(W.descriptionStatus(local, 'Thai').hasChanges, false); assert.deepEqual(local, before);
  assert.equal(W.fileStatus(status, 'German', local).needsReview, false); assert.equal(status.languageStatus.German, undefined);
  W.setFileMetadata(status, 'German', { lastTranslatedAt: 8, needsReview: true, hasChanges: true, isMissing: true, deleted: true, deletedAt: 9 }, local);
  assert.deepEqual(status.languageStatus.Thai, { lastEditedAt: 5 });
  assert.deepEqual(status.languageStatus.German, { lastTranslatedAt: 8 });
  assert.equal(status.needsReview, undefined); assert.equal(status.lastEditedAt, undefined); assert.equal(status.deleted, true); assert.equal(status.deletedAt, 9);
});

test('modern flag pruning is one-time on load and works for future workspace versions', () => {
  const workspace = { stagedVersion: 2, sourceHash: 'current', sourceBaseline: { sourceHash: 'current' },
    descs: [{ filepath: 'a.txt', hasChanges: true, translations: { Thai: ['one'] } }], status: {} };
  W.initializeWorkspace(workspace, { language: 'Thai' }); assert.equal(workspace.descs[0].hasChanges, undefined);
  Object.defineProperty(workspace, 'descs', { get() { assert.fail('A clean modern workspace must not rescan descriptions on load.'); } });
  W.initializeWorkspace(workspace, { language: 'German' }); assert.equal(workspace.statusMetadataVersion, 1);
});

test('Saved and Revised derive independently from selected-language staged text and its complete ZIP baseline', () => {
  const source = sourceDesc(), workspace = modern(source);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['edited Thai'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, true);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  assert.equal(Object.hasOwn(W.workspaceFile(workspace, source, 'Thai'), 'isEdited'), false);
  assert.equal(W.workspaceFile(workspace, source, 'German').hasChanges, false);
  assert.equal(W.workspaceFile(workspace, source, 'German').isRevised, false);
  assert.deepEqual(W.workspaceFile(workspace, source, 'German').translations, ['eins']);
});

test('Dropped derives from an unresolved candidate even when current committed translation is complete', () => {
  const source = sourceDesc('Current English'), workspace = modern(source, 'current');
  const candidate = W.dropTranslation(workspace, sourceDesc('Old English'), 'Thai',
    { id: 'candidate', game: 'poe1', originSourceHash: 'old', targetSourceHash: 'current' });
  const current = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(current.isDropped, true); assert.equal(current.isMissing, false);
  assert.equal(current.needsReview, false, 'Legacy review transport remains separate from the visible dropped status.');
  assert.deepEqual(current.translations, ['one']); assert.equal(current.hasChanges, false); assert.equal(current.isRevised, false);
  assert.equal(W.workspaceFile(workspace, source, 'German').isDropped, false);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['accepted'] }, 'Thai',
    { source, sourceHash: 'current', promoteDropped: { id: candidate.id, revision: 0, targetSourceHash: 'current' } });
  const saved = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(saved.isDropped, false); assert.equal(saved.hasChanges, true); assert.equal(saved.isRevised, false);
  assert.equal(saved.isMissing, false); assert.equal(workspace.droppedArchive.candidate.status, 'promoted');
});

test('persisted status flags do not control modern Saved, Revised, Missing, or Dropped values', () => {
  const source = sourceDesc(), workspace = modern(source);
  source.hasChanges = true; source.isEdited = true; source.isRevised = true; source.isMissing = true; source.isDropped = true; source.needsReview = true;
  workspace.status['a.txt'] = { hasChanges: true, isEdited: true, isRevised: true, isMissing: true, isDropped: true, needsReview: true,
    languageStatus: { Thai: { hasChanges: true, isEdited: true, isRevised: true, isMissing: true, isDropped: true, needsReview: true } } };
  const before = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(before.hasChanges, false); assert.equal(before.isRevised, false); assert.equal(before.isMissing, false); assert.equal(before.isDropped, false);
  const candidate = W.dropTranslation(workspace, sourceDesc(), 'Thai', { id: 'candidate', game: 'poe1', originSourceHash: 'old' });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'], trackedForExport: false, isRevised: false, isMissing: true }, 'Thai', { source });
  const after = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(after.hasChanges, true); assert.equal(after.isRevised, false); assert.equal(after.isMissing, false);
  assert.equal(after.isDropped, true, 'A saved file still has Dropped status while its separate candidate is unresolved.');
  W.discardDropped(workspace, 'a.txt', 'Thai', { id: candidate.id, revision: candidate.revision });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, false);
});

test('an initially Missing ZIP translation stays ordinary Saved after fills and later corrections', () => {
  const source = sourceDesc('One', { Thai: [''] }), workspace = modern(source);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['filled'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['filled'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['corrected fill'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  assert.throws(() => W.stageTranslation(workspace, { filepath: 'a.txt', translations: [''] }, 'Thai', { source }), { code: 'SD_TRANSLATION_INVALID' });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, true);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isMissing, false);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
});

test('repeated server acknowledgments preserve server-derived before text', () => {
  const source = sourceDesc(), workspace = modern(source);
  const file = { filepath: 'a.txt', translations: ['new'], beforeTranslations: ['one'] };
  W.stageTranslation(workspace, file, 'Thai', { source });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['new'] }, 'Thai', { source });
  assert.deepEqual(workspace.staged.Thai['a.txt'].before, ['one']);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  assert.deepEqual(P.fileState(file).beforeTranslations, ['one']);
});

test('Revised compares every save with the immutable ZIP rather than the immediately preceding save', () => {
  const source = sourceDesc(), workspace = modern(source);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasChanges, true);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'], beforeTranslations: ['correction'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true, 'A repeated confirmation does not erase the correction from the ZIP.');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'], beforeTranslations: ['correction'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false, 'Restoring the original ZIP text removes Revised.');
  assert.deepEqual(source.translations.Thai, ['one']);
});

test('a partially translated immutable ZIP belongs to Missing work even after every line is saved and corrected', () => {
  const source = sourceDesc('One', { Thai: ['one', ''] });
  source.translations.English.push('Two'); source.variables.push('#'); source.remarks.push('remark');
  const workspace = modern(source);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one', 'two'] }, 'Thai', { source });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['corrected one', 'corrected two'] }, 'Thai', { source });
  const state = W.workspaceFile(workspace, source, 'Thai');
  assert.equal(state.hasChanges, true); assert.equal(state.isMissing, false); assert.equal(state.isRevised, false);
});

for (const action of ['promote', 'discard']) test(`Dropped ${action} history keeps later saves ordinary Saved in the same source version`, () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  const candidate = W.dropTranslation(workspace, sourceDesc('Old English'), 'Thai',
    { id: 'candidate', game: 'poe1', originSourceHash: 'old', targetSourceHash: 'current' });
  if (action === 'promote') W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['accepted'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: candidate.revision, targetSourceHash: 'current' } });
  else W.discardDropped(workspace, 'a.txt', 'Thai', candidate);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['later correction'] }, 'Thai', { source });
  const reloaded = structuredClone(workspace);
  W.initializeWorkspace(reloaded, { source: [source], sourceHash: 'current', game: 'poe1', language: 'Thai' });
  const state = W.workspaceFile(reloaded, source, 'Thai');
  assert.equal(state.hasChanges, true); assert.equal(state.isDropped, false); assert.equal(state.isRevised, false);
  assert.deepEqual(reloaded.droppedArchive.candidate.targetSourceHashes, ['current']);
});

test('resolved Dropped history excludes Revised only for matching source, game, language, file and recorded account', () => {
  const source = sourceDesc(), workspace = modern(source, 'current'); workspace.collaborationAccountId = 'current-user';
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  const record = { id: 'archived', status: 'discarded', game: 'poe1', language: 'Thai', filepath: 'a.txt', targetSourceHash: 'current' };
  const unrelated = [
    { ...record, targetSourceHash: 'previous' },
    { ...record, game: 'poe2' },
    { ...record, language: 'German' },
    { ...record, filepath: 'other.txt' },
    { ...record, collaborationAccountId: 'other-user' },
  ];
  for (const history of unrelated) {
    workspace.droppedArchive = { archived: history };
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  }
  workspace.droppedArchive = { archived: { ...record, collaborationAccountId: 'current-user' } };
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false, 'Legacy scalar target hashes remain valid scope evidence.');
  workspace.collaborationAccountId = 'other-user';
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true, 'Changing the account context invalidates the derived index.');
});

test('receiving an older-target copy cannot assign a browsed version; local advancement creates an independent local copy', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const remote = { id: 'shared', game: 'poe1', language: 'Thai', filepath: 'a.txt', originSourceHash: 'original',
    targetSourceHash: 'previous', status: 'dropped', revision: 2, snapshot: { english: ['Old English'], translations: ['old work'] } };
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  W.acceptDropped(workspace, [remote]);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
  assert.deepEqual(workspace.droppedArchive.shared.targetSourceHashes, ['previous']);
  assert.equal(workspace.droppedOutbox.length, 0);
  workspace.sourceHash = 'previous'; workspace.sourceBaseline.sourceHash = 'previous';
  W.acceptDropped(workspace, [remote]);
  W.upgradeSource(workspace, { previousSource: [source], source: [source], previousSourceHash: 'previous', sourceHash: 'current', game: 'poe1' });
  workspace.workspaceOrigin = 'local';
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  const local = W.droppedForFile(workspace, 'a.txt', 'Thai', 'local');
  assert.deepEqual(local.targetSourceHashes, ['current']);
  assert.deepEqual(workspace.droppedArchive.shared.targetSourceHashes, ['previous']);
  assert.notEqual(local.id, remote.id);
  assert.equal(workspace.droppedOutbox.length, 0);
  W.discardDropped(workspace, 'a.txt', 'Thai', local);
  const reloaded = structuredClone(workspace);
  assert.equal(W.workspaceFile(reloaded, source, 'Thai').isRevised, false);
  assert.deepEqual(reloaded.droppedArchive.shared.targetSourceHashes, ['previous']);
  assert.deepEqual(reloaded.droppedArchive[local.id].targetSourceHashes, ['current']);
});

test('named-version selection and another branch cannot add dropped assignments or change a complete saved correction', () => {
  const source = sourceDesc(), workspace = modern(source, 'older');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  const future = { id: 'future', game: 'poe1', language: 'Thai', filepath: 'a.txt', originSourceHash: 'older',
    targetSourceHash: 'future', targetSourceHashes: ['future'], status: 'dropped', revision: 1,
    snapshot: { english: ['One'], translations: ['future text'], name: '', variables: ['#'], remarks: [''], stats: ['stat'] } };
  W.acceptDropped(workspace, [future]);
  W.acceptDropped(workspace, [{ ...future, id: 'other-branch', branchId: 'release', targetSourceHashes: ['older'] }]);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, false);
  assert.equal(workspace.droppedArchive['other-branch'], undefined); assert.equal(workspace.droppedOutbox.length, 0);
  const before = structuredClone(workspace.droppedArchive.future);
  W.upgradeSource(workspace, { previousSource: [source], source: [source], previousSourceHash: 'older', sourceHash: 'successor', game: 'poe1' });
  assert.deepEqual(workspace.droppedArchive.future, before, 'A withdrawn/future-only candidate does not enter the predecessor lineage.');
  assert.equal(workspace.droppedOutbox.length, 0); assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, false);
});

test('a fresh peer derives ordinary Saved from resolved cloud Dropped provenance for this version', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  W.acceptDropped(workspace, [{ id: 'shared', game: 'poe1', language: 'Thai', filepath: 'a.txt', status: 'promoted', revision: 3,
    targetSourceHash: 'previous', targetSourceHashes: ['previous', 'current'], snapshot: null }]);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['peer accepted and corrected'], beforeTranslations: ['peer accepted'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, false);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  assert.equal(workspace.droppedOutbox.length, 0, 'Resolved records do not generate new candidate uploads.');
});

test('an old resolved tombstone with unavailable scope does not fabricate a current-version assignment', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  W.acceptDropped(workspace, [{ id: 'legacy-resolution', game: 'poe1', language: 'Thai', filepath: 'a.txt', status: 'discarded',
    targetSourceHash: '', targetSourceHashes: [], revision: 2, snapshot: null }]);
  assert.equal(workspace.droppedArchive['legacy-resolution'].targetSourceHash, '');
  assert.deepEqual(workspace.droppedArchive['legacy-resolution'].targetSourceHashes, []);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  assert.equal(workspace.droppedOutbox.length, 0);
});

test('a peer online resolution cannot consume advanced local recovery or import its assignments', () => {
  const source = sourceDesc(), workspace = modern(source, 'previous');
  const candidate = W.dropTranslation(workspace, sourceDesc('Old English'), 'Thai', { id: 'local', game: 'poe1',
    originSourceHash: 'old', targetSourceHash: 'previous' });
  W.upgradeSource(workspace, { previousSource: [source], source: [source], previousSourceHash: 'previous', sourceHash: 'current', game: 'poe1' });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['correction'] }, 'Thai', { source });
  const receipt = { id: 'server', game: 'poe1', language: 'Thai', filepath: 'a.txt', status: 'discarded', revision: 3,
    targetSourceHash: 'previous', targetSourceHashes: ['previous'], snapshot: null };
  W.acceptDropped(workspace, [receipt], { acknowledge: true, acknowledgeId: candidate.id, acknowledgeKind: 'put' });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, candidate.id);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  assert.deepEqual(workspace.droppedArchive.local.targetSourceHashes, ['previous', 'current']);
  assert.deepEqual(workspace.droppedArchive.server.targetSourceHashes, ['previous']);
  assert.equal(workspace.droppedArchive.server.status, 'discarded');
  assert.equal(workspace.droppedOutbox.length, 0);
  assert.equal(workspace.droppedAliases.local, undefined);
  workspace.workspaceOrigin = 'online';
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true,
    'Only the retained local chain assigned this current version; the online receipt cannot inherit it.');
  assert.equal(W.workspaceFile(workspace, source, 'Thai').hasLocalRecovery, true);
});

test('server scope provenance survives an explicit-recovery alias and a resolved receipt without payload', () => {
  const source = sourceDesc(), workspace = online(source, 'first');
  const candidate = W.dropTranslation(workspace, sourceDesc('Old English'), 'Thai', { id: 'local', recoveryId: 'local', ownership: 'online', game: 'poe1', originSourceHash: 'old' });
  workspace.sourceHash = 'current'; workspace.sourceBaseline.sourceHash = 'current';
  W.acceptDropped(workspace, [{ ...candidate, id: 'server', revision: 2, targetSourceHash: 'current', targetSourceHashes: ['first', 'current'] }],
    { acknowledge: true, acknowledgeId: 'local', acknowledgeKind: 'put' });
  assert.deepEqual(workspace.droppedArchive.server.targetSourceHashes, ['first', 'current']);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['accepted'] }, 'Thai',
    { source, promoteDropped: { id: 'server', revision: 2, targetSourceHash: 'current' } });
  W.acceptDropped(workspace, [{ id: 'server', game: 'poe1', language: 'Thai', filepath: 'a.txt', status: 'promoted', revision: 3,
    targetSourceHash: 'first', targetSourceHashes: ['first', 'current'], snapshot: null }]);
  const reloaded = structuredClone(workspace);
  assert.deepEqual(reloaded.droppedArchive.server.targetSourceHashes, ['first', 'current']);
  assert.deepEqual(reloaded.droppedArchive.server.snapshot.translations, ['one']);
  assert.equal(W.workspaceFile(reloaded, source, 'Thai').isRevised, false);
  reloaded.sourceHash = 'future'; reloaded.staged.Thai['a.txt'].sourceHash = 'future';
  assert.equal(W.workspaceFile(reloaded, source, 'Thai').isRevised, true, 'A resolved older-only assignment does not become Dropped in a new version.');
});

test('the derived Dropped indexes scan archived candidates once each across twenty thousand file queries', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const archive = {};
  for (let index = 0; index < 1000; index++) archive['dropped-' + index] = { id: 'dropped-' + index, ownership: 'online', game: 'poe1',
    language: 'Thai', filepath: 'a-' + index + '.txt', status: 'discarded', targetSourceHash: 'current' };
  let archiveScans = 0;
  workspace.droppedArchive = new Proxy(archive, { ownKeys(value) { archiveScans++; return Reflect.ownKeys(value); } });
  workspace.staged.Thai = {};
  for (let index = 0; index < 20000; index++) workspace.staged.Thai['a-' + index + '.txt'] = { sourceHash: 'current', translations: ['correction'] };
  for (let index = 0; index < 20000; index++) {
    const desc = { ...source, filepath: 'a-' + index + '.txt' };
    assert.equal(W.workspaceFile(workspace, desc, 'Thai').isRevised, index >= 1000);
  }
  assert.equal(archiveScans, 2, 'Candidate lookup and assignment eligibility each build one bounded derived index.');
  W.acceptDropped(workspace, [{ id: 'new-remote', game: 'poe1', language: 'Thai', filepath: 'a-19999.txt', status: 'promoted',
    targetSourceHashes: ['current'], revision: 2, snapshot: null }]);
  const beforeQuery = archiveScans;
  assert.equal(W.workspaceFile(workspace, { ...source, filepath: 'a-19999.txt' }, 'Thai').isRevised, false);
  assert.equal(archiveScans, beforeQuery + 2, 'A domain mutation rebuilds each derived index once.');
});

test('interleaved local attachments keep the first valid disposition and leave same-ID shared work alone', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const local = W.dropTranslation(modern(source, 'current'), source, 'Thai', { id: 'same', revision: 3 });
  const shared = { ...structuredClone(local), ownership: 'online' };
  W.acceptDropped(workspace, [shared]);
  const other = { ...local, id: 'other', filepath: 'b.txt' };
  W.attachLocalDroppedCandidates(workspace, [
    local, other, { ...local, status: 'promoted', revision: 2 },
    { ...other, status: 'discarded', snapshot: { ...other.snapshot, translations: ['different'] } },
    { ...local, status: 'discarded', resolvedAt: 10 }, other, local, { ...local, status: 'promoted', resolvedAt: 20 },
  ]);
  assert.equal(workspace.droppedArchive['local:same'].status, 'discarded');
  assert.equal(workspace.droppedArchive['local:same'].resolvedAt, 10);
  assert.deepEqual(W.droppedForFile(workspace, 'a.txt', 'Thai', 'online'), shared);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai', 'local'), null);
  assert.deepEqual(W.droppedForFile(workspace, 'b.txt', 'Thai', 'local'), other);
  W.attachLocalDroppedCandidates(workspace, [local, { ...other, status: 'promoted' }, other]);
  assert.equal(workspace.droppedArchive['local:same'].status, 'discarded');
  assert.equal(workspace.droppedArchive.other.status, 'promoted');
  assert.equal(W.droppedForFile(workspace, 'b.txt', 'Thai', 'local'), null);
  assert.deepEqual(workspace.droppedOutbox, []);
});

test('reattaching local copies scans the archive a bounded number of times per batch', () => {
  const workspace = online(sourceDesc(), 'current');
  const records = Array.from({ length: 500 }, (_, index) => ({
    id: 'local-' + index, ownership: 'local', game: 'poe1', language: 'Thai', filepath: 'a-' + index + '.txt',
    status: 'dropped', targetSourceHash: 'current', snapshot: { english: ['One'], translations: ['one'] },
  }));
  let scans = 0, idReads = 0;
  const archive = Object.fromEntries(records.map(record => [record.id, {
    ...record, get id() { idReads++; return record.id; },
  }]));
  workspace.droppedArchive = new Proxy(archive, { ownKeys(value) { scans++; return Reflect.ownKeys(value); } });
  W.attachLocalDroppedCandidates(workspace, records);
  assert.ok(scans <= 2, 'Only the local identity index and completeness check need to enumerate archived records. Saw ' + scans);
  assert.ok(idReads <= 10 * records.length, 'Matching IDs must scale linearly. Saw ' + idReads + ' reads');
  assert.equal(W.droppedForFile(workspace, 'a-499.txt', 'Thai', 'local').id, 'local-499');
});

test('source upgrade separates old authored translation and retains its full original context', () => {
  const previous = sourceDesc(), current = sourceDesc('Different English', { Thai: [''], German: ['neu'] });
  const workspace = modern(previous);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['authored Thai'] }, 'Thai', { source: previous });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const state = W.workspaceFile(workspace, current, 'Thai'), candidate = state.candidate;
  assert.deepEqual(state.translations, ['']); assert.equal(state.hasChanges, false); assert.equal(state.isMissing, true); assert.equal(state.needsReview, true);
  assert.equal(candidate.originSourceHash, 'old'); assert.equal(candidate.targetSourceHash, 'new');
  assert.deepEqual(candidate.snapshot.english, ['One']); assert.deepEqual(candidate.snapshot.translations, ['authored Thai']);
  assert.deepEqual(candidate.snapshot.variables, ['#']); assert.deepEqual(candidate.snapshot.remarks, ['remark']);
  assert.deepEqual(candidate.snapshot.stats, ['stat']); assert.equal(candidate.snapshot.name, 'stat');
  assert.deepEqual(previous.translations.Thai, ['one'], 'The immutable ZIP is unchanged.');
});

test('an untouched ZIP language block removed from a retained filepath becomes dropped even when English is unchanged', () => {
  const previous = sourceDesc(), current = sourceDesc('One', { Thai: [''], German: ['eins'] }), workspace = modern(previous);
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const state = W.workspaceFile(workspace, current, 'Thai');
  assert.deepEqual(state.translations, ['']); assert.equal(state.needsReview, true); assert.equal(state.hasChanges, false);
  assert.deepEqual(state.candidate.snapshot.translations, ['one']);
  assert.equal(W.workspaceFile(workspace, current, 'German').candidate, null);
});

test('authoritative filepath removal creates no recovery for untouched, authored or incomplete translations', () => {
  for (const kind of ['untouched', 'authored', 'incomplete']) {
    const previous = sourceDesc(), predecessor = modern(previous);
    if (kind === 'authored') W.stageTranslation(predecessor, { filepath: previous.filepath, translations: ['authored'] }, 'Thai', { source: previous });
    if (kind === 'incomplete') predecessor.staged.Thai = { [previous.filepath]: { sourceHash: 'old', translations: [''], before: ['one'] } };
    const before = structuredClone(predecessor), workspace = structuredClone(predecessor);
    W.upgradeSource(workspace, { previousSource: [previous], source: [], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
    assert.equal(workspace.staged.Thai?.[previous.filepath], undefined, kind);
    assert.equal(W.droppedForFile(workspace, previous.filepath, 'Thai'), null, kind);
    assert.deepEqual(workspace.droppedArchive, {}, kind);
    assert.deepEqual(workspace.invalidTranslationArchive || {}, {}, kind);
    assert.deepEqual(predecessor, before, 'Earlier-version work stays in its own snapshot.');
  }
  assert.equal(W.classifySourceCarry(null, null, 'Thai', ['retained']).action, 'remove');
});

test('removed paths delete destination recovery copies without changing the predecessor snapshot', () => {
  for (const ownership of ['local', 'online']) {
    const previous = sourceDesc(), workspace = modern(previous);
    const candidate = W.dropTranslation(workspace, previous, 'Thai', { game: 'poe1', translations: ['preserved'],
      originSourceHash: 'earlier', targetSourceHash: 'old' });
    candidate.ownership = ownership;
    workspace.droppedArchive[candidate.id] = structuredClone(candidate);
    workspace.droppedConflicts = { Thai: { [previous.filepath]: { targetSourceHash: 'old', yours: structuredClone(candidate) } } };
    const predecessor = structuredClone(workspace), before = structuredClone(predecessor);
    W.upgradeSource(workspace, { previousSource: [previous], source: [], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
    assert.equal(W.droppedForFile(workspace, previous.filepath, 'Thai'), null, ownership);
    assert.deepEqual(workspace.droppedArchive, {}, 'The destination retains no deleted-path recovery snapshot.');
    assert.deepEqual(workspace.droppedConflicts.Thai, {}, 'Deleted-path conflict copies are removed too.');
    assert.deepEqual(predecessor, before, 'The earlier version keeps its own snapshot.');
  }
});

test('unresolved candidates survive repeated source versions without duplicate generations', () => {
  const previous = sourceDesc(), current = sourceDesc('Two', { Thai: [''] }), next = sourceDesc('Three', { Thai: [''] });
  const workspace = modern(previous);
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'middle', game: 'poe1' });
  const id = W.droppedForFile(workspace, 'a.txt', 'Thai').id;
  W.upgradeSource(workspace, { previousSource: [current], source: [next], previousSourceHash: 'middle', sourceHash: 'latest', game: 'poe1' });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, id);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').originSourceHash, 'old');
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').targetSourceHash, 'latest');
  assert.equal(Object.values(workspace.droppedArchive).filter(record => record.language === 'Thai').length, 1);
});

test('a source-compatible staged translation advances scope without creating a dropped candidate', () => {
  const previous = sourceDesc(), workspace = modern(previous), current = structuredClone(previous);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['authored'] }, 'Thai', { source: previous });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  assert.equal(workspace.staged.Thai['a.txt'].sourceHash, 'new');
  assert.equal(W.workspaceFile(workspace, current, 'Thai').hasChanges, true);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
});

test('new ZIP translations that exactly include saved work remove inherited stages in every language', () => {
  const previous = sourceDesc(), workspace = modern(previous);
  for (const language of ['Thai', 'German']) W.stageTranslation(workspace,
    { filepath: 'a.txt', translations: [language + ' saved'] }, language, { source: previous, savedAt: 10 });
  const current = sourceDesc('One', { Thai: ['Thai saved'], German: ['German saved'] });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  for (const language of ['Thai', 'German']) {
    const state = W.workspaceFile(workspace, current, language);
    assert.deepEqual(state.translations, [language + ' saved']);
    assert.equal(state.hasChanges, false); assert.equal(state.isDropped, false); assert.equal(state.isRevised, false);
  }
});

test('source advancement archives invalid predecessors without creating Dropped generations', () => {
  for (const english of [['[DNT] Internal'], ['First', 'Second']]) for (const incoming of [undefined, [], ['']]) {
    const previous = sourceDesc(), current = sourceDesc(), workspace = modern(previous);
    for (const desc of [previous, current]) {
      desc.translations.English = english;
      delete desc.translations.Thai;
    }
    if (incoming !== undefined) current.translations.Thai = incoming;
    const blank = english.map(() => '');
    workspace.staged.Thai = { 'a.txt': { sourceHash: 'old', translations: blank, before: [], savedAt: 10, saveOrigin: 'save' } };
    assert.equal(W.workspaceFile(workspace, previous, 'Thai').hasChanges, false);
    W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
    assert.equal(workspace.staged.Thai?.['a.txt'], undefined);
    assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
    assert.deepEqual(Object.values(workspace.invalidTranslationArchive)[0].stage.translations, blank);
    assert.deepEqual(W.workspaceFile(workspace, current, 'Thai').translations, blank);
  }
  const previous = sourceDesc(), current = sourceDesc(); delete current.translations.Thai;
  assert.equal(W.classifySourceCarry(previous, current, 'Thai', [' ']).action, 'carry', 'Actual whitespace is not rewritten');
  assert.equal(W.classifySourceCarry(previous, current, 'Thai', ['', '']).action, 'carry', 'Extra entries are not truncated');
  current.remarks = ['corrected'];
  assert.ok(W.classifySourceCarry(previous, current, 'Thai', ['']).metadataCorrection);
});

test('blank or incomplete new ZIP translations require Dropped review instead of carrying saved text', () => {
  for (const translated of [[''], [], ['new line', '']]) {
    const previous = sourceDesc(), current = sourceDesc('One', { Thai: translated }), workspace = modern(previous);
    W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['saved text'] }, 'Thai', { source: previous });
    W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
    const state = W.workspaceFile(workspace, current, 'Thai');
    assert.equal(state.hasChanges, false); assert.equal(state.isMissing, true); assert.equal(state.isDropped, true);
    assert.equal(state.candidate.reason, 'Translation missing from new source');
    assert.deepEqual(state.candidate.snapshot.translations, ['saved text']);
  }
});

test('metadata-only source updates use current metadata and retain factual saved correction provenance', () => {
  const previous = sourceDesc(), current = sourceDesc(), workspace = modern(previous);
  current.variables = ['#new']; current.remarks = ['new remark']; current.stats = ['new stat']; current.name = 'new name';
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source: previous, savedAt: 10 });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const state = W.workspaceFile(workspace, current, 'Thai');
  assert.equal(state.hasChanges, true); assert.equal(state.isMetadataCorrection, true); assert.equal(state.isDropped, false);
  assert.deepEqual(state.staged.sourceCarry, { fromSourceHash: 'old', toSourceHash: 'new', fromSavedAt: 10,
    metadataCorrection: { before: W.sourceMetadata(previous), after: W.sourceMetadata(current) } });
  assert.deepEqual(current.translations.Thai, ['one']); assert.deepEqual(previous.variables, ['#']);
  const stale = structuredClone(state.staged); stale.sourceCarry.metadataCorrection.after.name = 'wrong';
  assert.equal(W.metadataCorrectionForSource(stale, current, 'new'), false, 'Correction facts must match the accepted current source.');
  const fromApi = structuredClone(state.staged);
  for (const side of ['before', 'after']) {
    const facts = fromApi.sourceCarry.metadataCorrection[side];
    fromApi.sourceCarry.metadataCorrection[side] = { name: facts.name, stats: facts.stats, variables: facts.variables, remarks: facts.remarks };
  }
  assert.equal(W.metadataCorrectionForSource(fromApi, current, 'new'), true, 'API metadata property order does not change correction facts.');
});

test('incomplete incoming translation still requires review when source metadata changes', () => {
  const previous = sourceDesc(), current = sourceDesc('One', { Thai: [''] }), workspace = modern(previous);
  current.remarks = ['new remark'];
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['saved text'] }, 'Thai', { source: previous });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const state = W.workspaceFile(workspace, current, 'Thai');
  assert.equal(state.hasChanges, false); assert.equal(state.isMetadataCorrection, false); assert.equal(state.isDropped, true);
  assert.deepEqual(state.candidate.snapshot.remarks, ['remark']);
});

test('baseline-identical carry removal preserves prior Dropped assignments and archives legacy blank intent', () => {
  const previous = sourceDesc(), current = sourceDesc(), workspace = modern(previous);
  const candidate = W.dropTranslation(workspace, sourceDesc('Older'), 'Thai', { id: 'preserved', originSourceHash: 'older' });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source: previous });
  W.upgradeSource(workspace, { previousSource: [previous], source: [current], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  assert.equal(W.workspaceFile(workspace, current, 'Thai').hasChanges, false);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, candidate.id);
  const blankWorkspace = modern(previous), blankSource = sourceDesc('One', { Thai: [''] });
  blankWorkspace.staged.Thai = { 'a.txt': { sourceHash: 'old', translations: [''], before: ['one'], savedAt: 10, saveOrigin: 'save' } };
  W.upgradeSource(blankWorkspace, { previousSource: [previous], source: [blankSource], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  assert.equal(W.workspaceFile(blankWorkspace, blankSource, 'Thai').hasChanges, false);
  assert.equal(W.droppedForFile(blankWorkspace, 'a.txt', 'Thai'), null);
  assert.deepEqual(Object.values(blankWorkspace.invalidTranslationArchive)[0].stage.translations, ['']);
});

test('missing historical source preserves staged text with honestly unavailable source context', () => {
  const workspace = modern(sourceDesc());
  workspace.staged.Thai = { 'orphan.txt': { sourceHash: 'old', translations: ['recover me'], before: [], savedAt: 1 } };
  W.upgradeSource(workspace, { previousSource: [], source: [sourceDesc(), { ...sourceDesc(), filepath: 'orphan.txt' }], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const candidate = W.droppedForFile(workspace, 'orphan.txt', 'Thai');
  assert.deepEqual(candidate.snapshot.translations, ['recover me']); assert.deepEqual(candidate.snapshot.english, []);
  assert.equal(candidate.originSourceAvailable, false);
});

test('redundant carry migration requires lineage evidence and preserves explicit same-version saves', () => {
  const source = sourceDesc(), previous = modern(source), current = modern(source, 'new');
  W.stageTranslation(previous, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source, savedAt: 10 });
  current.staged.Thai = { 'a.txt': { ...structuredClone(previous.staged.Thai['a.txt']), sourceHash: 'new' } };
  const options = { source: [source], previousSource: [source], previousWorkspace: previous, previousSourceHash: 'old' };
  const authored = structuredClone(current);
  assert.equal(W.repairRedundantCarriedStages(authored, { ...options,
    history: [{ filepath: 'a.txt', lang: 'Thai', sourceHash: 'new', translations: ['one'], savedAt: 20 }] }).changed, false);
  assert.equal(W.repairRedundantCarriedStages(structuredClone(current), { source: [source] }).changed, false);
  const result = W.repairRedundantCarriedStages(current, options);
  assert.equal(result.changed, true); assert.equal(result.removed.length, 1); assert.equal(current.staged.Thai['a.txt'], undefined);
  assert.equal(W.repairRedundantCarriedStages(current, options).changed, false, 'The repair is idempotent.');
});

test('carry migration restores proven metadata correction facts and rejects unrelated predecessor scopes', () => {
  const previousSource = sourceDesc(), source = sourceDesc(), previous = modern(previousSource), current = modern(source, 'new');
  source.remarks = ['corrected'];
  W.stageTranslation(previous, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source: previousSource, savedAt: 10 });
  current.staged.Thai = { 'a.txt': { ...structuredClone(previous.staged.Thai['a.txt']), sourceHash: 'new' } };
  const options = { source: [source], previousSource: [previousSource], previousWorkspace: previous };
  const other = structuredClone(previous); other.accountId = 'other';
  assert.equal(W.repairRedundantCarriedStages(structuredClone(current), { ...options, previousWorkspace: other }).changed, false);
  const grouped = structuredClone(previous); grouped.groupId = 'other-group'; grouped.versionId = 'version';
  assert.equal(W.repairRedundantCarriedStages(structuredClone(current), { ...options, previousWorkspace: grouped }).changed, false);
  const result = W.repairRedundantCarriedStages(current, options);
  assert.equal(result.changed, true); assert.equal(result.removed.length, 0); assert.equal(result.corrected.length, 1);
  assert.equal(W.workspaceFile(current, source, 'Thai').isMetadataCorrection, true);
  assert.equal(W.repairRedundantCarriedStages(current, options).changed, false);
});

test('explicit same-version saves clear inherited correction provenance while shared projection preserves it', () => {
  const previous = sourceDesc(), source = sourceDesc(), workspace = modern(previous); source.remarks = ['corrected'];
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['one'] }, 'Thai', { source: previous, savedAt: 10 });
  W.upgradeSource(workspace, { previousSource: [previous], source: [source], previousSourceHash: 'old', sourceHash: 'new', game: 'poe1' });
  const sourceCarry = structuredClone(workspace.staged.Thai['a.txt'].sourceCarry);
  const file = P.fileState({ filepath: 'a.txt', translations: ['one'], trackedForExport: true, revision: 1, sourceCarry });
  const projected = P.projectWorkspace(workspace, [file], 'Thai', [source]);
  assert.deepEqual(projected.staged.Thai['a.txt'].sourceCarry, sourceCarry);
  assert.equal(W.workspaceFile(projected, source, 'Thai').isMetadataCorrection, true);
  W.stageTranslation(projected, file, 'Thai', { source, savedAt: 20 });
  assert.equal(projected.staged.Thai['a.txt'].sourceCarry, undefined);
  assert.equal(W.workspaceFile(projected, source, 'Thai').hasChanges, true, 'An explicit unchanged save remains Saved.');
});

test('collaboration merge preserves local carry facts and explicit provenance clearing without text conflicts', () => {
  const sourceCarry = { fromSourceHash: 'old', toSourceHash: 'new', fromSavedAt: 10,
    metadataCorrection: { before: { remarks: ['old'] }, after: { remarks: ['new'] } } };
  const baseline = P.fileState({ filepath: 'a.txt', translations: ['one'], trackedForExport: false });
  const yours = P.fileState({ ...baseline, trackedForExport: true, sourceCarry });
  const carried = P.mergeFile(baseline, yours, baseline);
  assert.equal(carried.conflict, false); assert.deepEqual(carried.file.sourceCarry, sourceCarry);
  assert.equal(P.contentEqual(yours, { ...yours, sourceCarry: undefined }), false);
  const differentlyOrdered = { ...yours, sourceCarry: { metadataCorrection: sourceCarry.metadataCorrection,
    fromSavedAt: 10, toSourceHash: 'new', fromSourceHash: 'old' } };
  assert.equal(P.contentEqual(yours, differentlyOrdered), true);
  const explicit = P.mergeFile(yours, { ...yours, sourceCarry: undefined }, yours);
  assert.equal(explicit.conflict, false); assert.equal(explicit.file.sourceCarry, undefined);
});

test('source import merging preserves destination languages and separates competing carried text for review', () => {
  const source = sourceDesc(), incoming = modern(source, 'new'), existing = modern(source, 'new');
  W.stageTranslation(incoming, { filepath: 'a.txt', translations: ['older Thai'] }, 'Thai', { source, savedAt: 10,
    sourceCarry: { fromSourceHash: 'old', toSourceHash: 'new', fromSavedAt: 10 } });
  W.stageTranslation(existing, { filepath: 'a.txt', translations: ['newer Thai'] }, 'Thai', { source, savedAt: 20 });
  W.stageTranslation(existing, { filepath: 'a.txt', translations: ['newer German'] }, 'German', { source, savedAt: 20 });
  const before = structuredClone(existing), merged = W.mergeSourceImportWorkspace(existing, incoming, { source: [source], game: 'poe1' });
  assert.deepEqual(existing, before, 'The input destination remains detached.');
  assert.deepEqual(W.workspaceFile(merged, source, 'Thai').translations, ['newer Thai']);
  assert.deepEqual(W.workspaceFile(merged, source, 'German').translations, ['newer German']);
  assert.deepEqual(W.droppedForFile(merged, 'a.txt', 'Thai').snapshot.translations, ['older Thai']);
  assert.equal(W.droppedForFile(merged, 'a.txt', 'Thai').originSourceHash, 'old');
});

test('source import merging retains existing Dropped recovery and rejects different content-group scopes', () => {
  const source = sourceDesc(), incoming = modern(source, 'new'), existing = modern(source, 'new');
  W.stageTranslation(incoming, { filepath: 'a.txt', translations: ['older Thai'] }, 'Thai', { source });
  W.stageTranslation(existing, { filepath: 'a.txt', translations: ['newer Thai'] }, 'Thai', { source });
  const retained = W.dropTranslation(existing, sourceDesc('Older English'), 'Thai', { id: 'retained', originSourceHash: 'earliest' });
  const merged = W.mergeSourceImportWorkspace(existing, incoming, { source: [source], game: 'poe1' });
  assert.equal(W.droppedForFile(merged, 'a.txt', 'Thai').id, retained.id);
  assert.deepEqual(merged.droppedConflicts.Thai['a.txt'].yours.snapshot.translations, ['older Thai']);
  assert.equal(merged.droppedConflicts.Thai['a.txt'].shared.id, retained.id);
  assert.ok(Object.values(merged.droppedArchive).some(candidate => candidate.snapshot?.translations?.[0] === 'older Thai'));
  const grouped = structuredClone(existing); grouped.groupId = 'other'; grouped.versionId = 'version';
  assert.throws(() => W.mergeSourceImportWorkspace(grouped, incoming, { source: [source] }), /different scope/);
});

test('destination resolutions suppress imported retries of the same Dropped generation and its shared alias', () => {
  for (const status of ['promoted', 'discarded']) for (const aliased of [false, true]) {
    const source = sourceDesc(), incoming = modern(source, 'new'), existing = modern(source, 'new');
    const candidate = W.dropTranslation(incoming, source, 'Thai', { id: 'local-generation', originSourceHash: 'old', translations: ['preserved'] });
    const resolved = { ...structuredClone(candidate), id: aliased ? 'shared-generation' : candidate.id, status, revision: 1 };
    existing.droppedArchive[resolved.id] = resolved;
    if (aliased) {
      existing.droppedAliases = { [candidate.id]: { id: resolved.id, fromRevision: 0, revision: 1, targetSourceHash: 'new' } };
      W.recordDroppedConflict(incoming, { kind: 'upload', game: 'poe1', language: 'Thai', filepath: 'a.txt', targetSourceHash: 'new',
        yours: candidate, shared: { ...structuredClone(resolved), status: 'dropped', revision: 0 } });
    }
    W.stageTranslation(existing, { filepath: 'a.txt', translations: ['current saved text'] }, 'Thai', { source });
    const merged = W.mergeSourceImportWorkspace(existing, incoming, { source: [source], game: 'poe1' });
    assert.equal(W.droppedForFile(merged, 'a.txt', 'Thai'), null);
    assert.equal(merged.droppedArchive[resolved.id].status, status);
    assert.equal(merged.droppedOutbox.some(operation => operation.kind === 'put' && [candidate.id, resolved.id].includes(operation.id)), false);
    assert.equal(merged.droppedConflicts.Thai?.['a.txt'], undefined, 'Resolved aliases cannot retain a stale review gate.');
    assert.deepEqual(W.workspaceFile(merged, source, 'Thai').translations, ['current saved text']);
    assert.equal(incoming.dropped.Thai['a.txt'].status, 'dropped', 'Inputs retain their original version evidence.');
    const fresh = modern(source, 'new');
    W.dropTranslation(fresh, source, 'Thai', { id: 'fresh-recovery', recoveryId: 'fresh-recovery', originSourceHash: 'old', translations: ['preserved'] });
    const recovered = W.mergeSourceImportWorkspace(existing, fresh, { source: [source], game: 'poe1' });
    assert.equal(W.droppedForFile(recovered, 'a.txt', 'Thai').id, 'fresh-recovery', 'A deliberate new recovery generation is retained.');
  }
});

test('legacy private review text migrates to dropped without becoming staged or replacing current ZIP text', () => {
  const current = sourceDesc('New English', { Thai: [''] }), local = sourceDesc('Old English', { Thai: ['old translation'] });
  local.hasChanges = false;
  const workspace = { sourceHash: 'new', descs: [local], status: { 'a.txt': { needsReview: true } } };
  const original = structuredClone(local.translations);
  W.initializeWorkspace(workspace, { source: [current], sourceHash: 'new', game: 'poe1', language: 'Thai' });
  assert.deepEqual(local.translations, original);
  assert.equal(workspace.staged.Thai?.['a.txt'], undefined);
  assert.deepEqual(W.workspaceFile(workspace, current, 'Thai').translations, ['']);
  assert.deepEqual(W.droppedForFile(workspace, 'a.txt', 'Thai').snapshot.english, ['Old English']);
  const before = JSON.stringify(workspace);
  W.initializeWorkspace(workspace, { source: [sourceDesc('Different source')], language: 'German' });
  assert.equal(JSON.stringify(workspace), before, 'Migration runs once.');
});

test('candidate promotion rejects stale revision without changing staged work and retains its recovery archive', () => {
  const source = sourceDesc('New', { Thai: [''] }), old = sourceDesc(), workspace = modern(source, 'new');
  const candidate = W.dropTranslation(workspace, old, 'Thai', { id: 'candidate', game: 'poe1', originSourceHash: 'old', revision: 3 });
  const before = structuredClone(workspace);
  assert.throws(() => W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['reviewed'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: 2, targetSourceHash: 'new' } }), /changed before/);
  assert.deepEqual(workspace, before);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['reviewed'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: 3, targetSourceHash: 'new' } });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
  assert.equal(workspace.droppedArchive.candidate.status, 'promoted');
  assert.deepEqual(workspace.droppedArchive.candidate.snapshot.translations, ['one']);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').needsReview, false);
});

test('cloud upload acknowledgment maps a temporary online recovery without resurrecting an optimistic promotion', () => {
  const source = sourceDesc('New', { Thai: [''] }), old = sourceDesc(), workspace = online(source, 'new');
  const candidate = W.dropTranslation(workspace, old, 'Thai', { id: 'local', recoveryId: 'local', ownership: 'online', game: 'poe1', originSourceHash: 'old' });
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['reviewed'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: 0, targetSourceHash: 'new' } });
  W.acceptDropped(workspace, [{ ...structuredClone(candidate), id: 'server', revision: 1, status: 'dropped' }], { acknowledge: true });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
  assert.deepEqual(workspace.droppedAliases.local, { id: 'server', fromRevision: 0, revision: 1, targetSourceHash: 'new' });
  assert.equal(workspace.droppedOutbox.length, 0);
  W.acceptDropped(workspace, [{ ...candidate, id: 'server', revision: 2, status: 'promoted', snapshot: null }]);
  assert.deepEqual(workspace.droppedArchive.server.snapshot.translations, ['one']);
  assert.equal(workspace.droppedArchive.server.status, 'promoted');
});

test('discard is explicit and the same old translation is not resurrected by another import', () => {
  const old = sourceDesc(), source = sourceDesc('New', { Thai: [''] }), workspace = modern(source, 'new');
  const candidate = W.dropTranslation(workspace, old, 'Thai', { id: 'candidate', game: 'poe1', originSourceHash: 'old', revision: 2 });
  W.discardDropped(workspace, 'a.txt', 'Thai', { id: candidate.id, revision: 2 });
  W.dropTranslation(workspace, old, 'Thai', { game: 'poe1', originSourceHash: 'old', targetSourceHash: 'new' });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
  assert.equal(workspace.droppedArchive.candidate.status, 'discarded');
  assert.deepEqual(workspace.droppedOutbox, [], 'Local discard never queues a cloud lifecycle change.');
});

test('modern projection of a derived Review blank never overwrites the separate original candidate snapshot', () => {
  const source = sourceDesc('New', { Thai: [''] }), old = sourceDesc(), workspace = modern(source, 'new');
  W.dropTranslation(workspace, old, 'Thai', { id: 'candidate', game: 'poe1', originSourceHash: 'old' });
  const projected = P.projectWorkspace(workspace, [{ filepath: 'a.txt', translations: [''], needsReview: true, trackedForExport: false }], 'Thai', [source]);
  assert.equal(Object.keys(projected.droppedArchive).length, 1);
  assert.deepEqual(W.droppedForFile(projected, 'a.txt', 'Thai').snapshot.english, ['One']);
  assert.deepEqual(W.droppedForFile(projected, 'a.txt', 'Thai').snapshot.translations, ['one']);
  assert.equal(W.droppedForFile(projected, 'a.txt', 'Thai').originSourceHash, 'old');
  assert.equal(W.droppedForFile(projected, 'a.txt', 'Thai').originSourceAvailable, true);
  assert.deepEqual(W.workspaceFile(projected, source, 'Thai').translations, ['']);
});

test('legacy review projection retains committed text and honestly marks unavailable historical English', () => {
  const source = sourceDesc('Current English'), workspace = modern(source, 'current');
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['accepted current'] }, 'Thai', { source });
  const projected = P.projectWorkspace(workspace, [{ filepath: 'a.txt', translations: ['recovered old'], needsReview: true }], 'Thai', [source]);
  const candidate = W.droppedForFile(projected, 'a.txt', 'Thai');
  assert.equal(candidate.originSourceHash, ''); assert.equal(candidate.originSourceAvailable, false);
  assert.equal(candidate.targetSourceHash, 'current'); assert.deepEqual(candidate.snapshot.translations, ['recovered old']);
  assert.deepEqual(W.workspaceFile(projected, source, 'Thai').translations, ['accepted current']);
  assert.equal(W.workspaceFile(projected, source, 'Thai').hasChanges, true);
  assert.equal(W.workspaceFile(projected, source, 'Thai').isDropped, true);
});

test('legacy migration recovers the exact historical source baseline instead of current English', () => {
  const old = sourceDesc('Old English'), source = sourceDesc('Current English', { Thai: [''] });
  const local = sourceDesc('Current English', { Thai: ['old translation'] });
  const workspace = { sourceHash: 'new', descs: [local], status: { 'a.txt': { needsReview: true,
    reviewCandidates: { Thai: { sourceHash: 'old', translations: ['old translation'] } } } } };
  W.initializeWorkspace(workspace, { source: [source], game: 'poe1', language: 'Thai', originSources: { old: [old] } });
  const candidate = W.droppedForFile(workspace, 'a.txt', 'Thai');
  assert.equal(candidate.originSourceHash, 'old'); assert.equal(candidate.originSourceAvailable, true);
  assert.deepEqual(candidate.snapshot.english, ['Old English']); assert.deepEqual(candidate.snapshot.variables, ['#']);
});

test('unknown historical source is marked unavailable and unrelated account/source revisions are ignored', () => {
  const source = sourceDesc('Current English', { Thai: [''] }), local = sourceDesc('Current English', { Thai: ['old translation'] });
  const workspace = { sourceHash: 'new', collaborationAccountId: 'user', descs: [local], status: { 'a.txt': { needsReview: true,
    reviewCandidates: { Thai: { sourceHash: 'old', translations: ['old translation'] } } } } };
  W.initializeWorkspace(workspace, { source: [source], game: 'poe1', language: 'Thai', revisions: [
    { filepath: 'a.txt', lang: 'English', sourceHash: 'other', translations: ['Wrong source'] },
    { filepath: 'a.txt', lang: 'English', sourceHash: 'old', collaborationAccountId: 'other-user', translations: ['Wrong account'] },
  ] });
  const candidate = W.droppedForFile(workspace, 'a.txt', 'Thai');
  assert.equal(candidate.originSourceAvailable, false); assert.equal(candidate.originSourceHash, 'old');
  assert.deepEqual(candidate.snapshot.translations, ['old translation']);
});

test('a trusted resolved dedup receipt aliases and removes an online recovery retry while preserving its old snapshot', () => {
  const source = sourceDesc('New', { Thai: [''] }), workspace = online(source, 'new');
  const candidate = W.dropTranslation(workspace, sourceDesc(), 'Thai', { id: 'new-local', ownership: 'online', recoveryId: 'new-local', game: 'poe1', originSourceHash: 'old' });
  W.acceptDropped(workspace, [{ ...candidate, id: 'old-server', revision: 2, status: 'discarded', snapshot: null }],
    { acknowledge: true, acknowledgeId: candidate.id, acknowledgeKind: 'put' });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null); assert.equal(workspace.droppedOutbox.length, 0);
  assert.equal(workspace.droppedAliases['new-local'].id, 'old-server');
  assert.deepEqual(workspace.droppedArchive['old-server'].snapshot.translations, ['one']);
});

test('cloud source snapshots match structurally regardless property order and ISO receipt times', () => {
  const source = sourceDesc('New', { Thai: [''] }), workspace = online(source, 'new');
  const candidate = W.dropTranslation(workspace, sourceDesc(), 'Thai', { id: 'local', ownership: 'online', recoveryId: 'local', game: 'poe1', originSourceHash: 'old' });
  workspace.droppedOutbox = [];
  const { name, english, variables, remarks, stats, translations } = candidate.snapshot;
  W.acceptDropped(workspace, [{ ...candidate, id: 'shared', revision: 3, createdAt: new Date().toISOString(),
    snapshot: { name, english, variables, remarks, stats, translations } }]);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, 'shared');
  assert.equal(workspace.droppedAliases.local.revision, 3);
});

test('English-only source history preserves text without falsely claiming complete old source metadata', () => {
  const source = sourceDesc('Current', { Thai: [''] });
  const workspace = { sourceHash: 'new', descs: [sourceDesc('Current', { Thai: ['old text'] })], status: { 'a.txt': {
    needsReview: true, reviewCandidates: { Thai: { sourceHash: 'old', translations: ['old text'] } } } } };
  W.initializeWorkspace(workspace, { source: [source], game: 'poe1', language: 'Thai', revisions: [
    { filepath: 'a.txt', lang: 'English', sourceHash: 'old', savedAt: 2, translations: ['Actual old English'] },
  ] });
  const candidate = W.droppedForFile(workspace, 'a.txt', 'Thai');
  assert.equal(candidate.originSourceAvailable, false); assert.deepEqual(candidate.snapshot.english, ['Actual old English']);
  assert.deepEqual(candidate.snapshot.variables, []); assert.deepEqual(candidate.snapshot.translations, ['old text']);
});

for (const resolution of ['discarded', 'promoted']) test('explicit recovery creates a fresh generation after ' + resolution, () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  const options = { game: 'poe1', id: 'first-action', recoveryId: 'first-action', translations: ['historical'] };
  const first = W.dropTranslation(workspace, source, 'Thai', options);
  if (resolution === 'discarded') W.discardDropped(workspace, 'a.txt', 'Thai', first);
  else W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['historical'] }, 'Thai',
    { source, promoteDropped: { id: first.id, revision: first.revision, targetSourceHash: 'current' } });
  const stagedBefore = structuredClone(workspace.staged);
  const second = W.dropTranslation(workspace, source, 'Thai', { ...options, id: 'second-action', recoveryId: 'second-action' });
  assert.equal(second.id, 'second-action');
  assert.equal(second.status, 'dropped');
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, second.id);
  assert.equal(workspace.droppedArchive[first.id].status, resolution);
  assert.deepEqual(workspace.staged, stagedBefore, 'Recovery does not change committed translations.');
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false);
  const pending = workspace.droppedOutbox.length;
  assert.equal(W.dropTranslation(workspace, source, 'Thai', options).status, resolution);
  assert.equal(workspace.droppedOutbox.length, pending, 'A retry of the resolved first action must not queue another upload.');
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, second.id, 'A resolved action retry cannot replace the new generation.');
});

test('cloud generation aliases and tombstones cannot collapse separate explicit recoveries', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const first = W.dropTranslation(workspace, source, 'Thai', { id: 'first-action', recoveryId: 'first-action', ownership: 'online', translations: ['history'] });
  W.acceptDropped(workspace, [{ ...first, id: 'first-server', revision: 1 }],
    { acknowledge: true, acknowledgeId: first.id });
  W.discardDropped(workspace, 'a.txt', 'Thai', { id: 'first-server', revision: 1 });
  W.acceptDropped(workspace, [{ ...first, id: 'first-server', status: 'discarded', revision: 2, snapshot: null }],
    { acknowledge: true, acknowledgeKind: 'discard', acknowledgeId: 'first-server' });
  const second = W.dropTranslation(workspace, source, 'Thai', { id: 'second-action', recoveryId: 'second-action', ownership: 'online', translations: ['history'] });
  W.acceptDropped(workspace, [{ ...second, id: 'second-server', revision: 1 }],
    { acknowledge: true, acknowledgeId: second.id });
  W.acceptDropped(workspace, [{ ...first, id: 'first-server', status: 'discarded', revision: 2, snapshot: null }]);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, 'second-server');
  assert.equal(workspace.droppedArchive['first-server'].status, 'discarded');
  assert.equal(workspace.droppedArchive['second-server'].status, 'dropped');
  assert.equal(W.dropTranslation(workspace, source, 'Thai', { id: 'first-action', recoveryId: 'first-action', ownership: 'online', translations: ['history'] }).status, 'discarded');
  assert.equal(workspace.droppedOutbox.length, 0);
});

test('recovery action aliases remain idempotent when an identical active shared copy already exists', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const original = W.dropTranslation(workspace, source, 'Thai', { id: 'shared', recoveryId: 'other-action', ownership: 'online', translations: ['history'] });
  workspace.droppedOutbox = [];
  const requested = W.dropTranslation(workspace, source, 'Thai', { id: 'my-action', recoveryId: 'my-action', ownership: 'online', translations: ['history'] });
  W.acceptDropped(workspace, [{ ...original, revision: 1 }], { acknowledge: true, acknowledgeId: requested.id });
  W.discardDropped(workspace, 'a.txt', 'Thai', { id: 'shared', revision: 1 });
  const retry = W.dropTranslation(workspace, source, 'Thai', { id: 'my-action', recoveryId: 'my-action', ownership: 'online', translations: ['history'] });
  assert.equal(retry.id, 'shared');
  assert.equal(retry.status, 'discarded');
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
});

test('automatic recovery keeps resolved-content deduplication and rejects reused explicit action content', () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  const first = W.dropTranslation(workspace, source, 'Thai', { id: 'automatic', translations: ['history'] });
  W.discardDropped(workspace, 'a.txt', 'Thai', first);
  assert.equal(W.dropTranslation(workspace, source, 'Thai', { translations: ['history'] }).status, 'discarded');
  W.dropTranslation(workspace, source, 'Thai', { id: 'action', recoveryId: 'action', translations: ['history'] });
  assert.throws(() => W.dropTranslation(workspace, source, 'Thai', { id: 'action', recoveryId: 'action', translations: ['different'] }), /different translation/);
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai').id, 'action');
});

test('standalone work ignores grouped Dropped assignments and cannot reactivate their server IDs', () => {
  const source = sourceDesc(), grouped = modern(source, 'current'); grouped.groupId = 'old-group';
  const old = W.dropTranslation(grouped, source, 'Thai', { id: 'old-group-server', ownership: 'online', revision: 7, originSourceHash: 'origin' });
  old.groupId = grouped.groupId; grouped.droppedArchive[old.id] = structuredClone(old);
  const workspace = modern(source, 'current');
  workspace.dropped.Thai = { 'a.txt': structuredClone(old) };
  workspace.droppedArchive[old.id] = structuredClone(old);
  const preserved = structuredClone(workspace.droppedArchive[old.id]);
  W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['Standalone correction'] }, 'Thai', { source });
  assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), null);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true,
    'A grouped historical assignment cannot turn independent standalone corrections into ordinary Saved workload.');
  const carried = W.dropTranslation(workspace, source, 'Thai', { id: 'local-standalone', originSourceHash: old.originSourceHash });
  assert.equal(carried.id, 'local-standalone'); assert.equal(carried.revision, 0); assert.equal(carried.groupId, undefined);
  assert.deepEqual(workspace.droppedArchive[old.id], preserved, 'Historical grouped evidence retains its server revision and scope.');
  assert.equal(workspace.droppedOutbox.some(operation => operation.id === old.id), false);
});

test('Dropped projection and assignment cache follow both persisted and UI group identities', () => {
  for (const field of ['groupId', 'workspaceGroupId']) {
    const source = sourceDesc(), workspace = modern(source, 'current'); workspace[field] = 'accepted-group';
    const candidate = W.dropTranslation(workspace, source, 'Thai', { id: 'accepted-server', ownership: 'online', revision: 2 });
    candidate.groupId = 'accepted-group'; workspace.droppedArchive[candidate.id] = structuredClone(candidate);
    assert.equal(W.droppedForFile(workspace, 'a.txt', 'Thai'), candidate, field + ' admits matching group records.');
    W.discardDropped(workspace, 'a.txt', 'Thai', candidate);
    W.stageTranslation(workspace, { filepath: 'a.txt', translations: ['Saved correction'] }, 'Thai', { source });
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false,
      'The matching group assignment is retained after discard.');
    workspace[field] = 'other-group';
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true,
      'Changing group invalidates the cached assignment without replacing the archive.');
    workspace[field] = 'accepted-group';
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, false,
      'Returning to the original group restores its assignment.');
    delete workspace[field];
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true,
      'Leaving the group also invalidates the cached assignment.');
  }
});

test('an invalid StatDescription save rejects the whole file before resolving its Dropped copy', () => {
  const source = sourceDesc('One', { Thai: ['one', 'two'] }); source.translations.English = ['One', 'Two'];
  const workspace = modern(source, 'current');
  const candidate = W.dropTranslation(workspace, source, 'Thai', { id: 'protected', originSourceHash: 'older' });
  const before = structuredClone(workspace);
  for (const translations of [['translated', ''], ['translated', ' \t\n '], ['translated'], ['translated', 'two', 'extra']]) {
    assert.throws(() => W.stageTranslation(workspace, { filepath: 'a.txt', translations }, 'Thai', { source,
      promoteDropped: { id: candidate.id, revision: candidate.revision } }), { code: 'SD_TRANSLATION_INVALID' });
    assert.deepEqual(workspace, before, 'Rejected saves leave staged work, promotion state and metadata untouched.');
  }
});

test('invalid stage recovery preserves exact bytes and source while isolating managed content groups', () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  Object.assign(workspace, { accountId: 'owner', workspaceVersionId: 'release', workspaceGroupId: 'stats' });
  const stage = { sourceHash: 'current', translations: [' \r\n\t '], savedAt: 42, before: ['one'], saveOrigin: 'restore' };
  workspace.staged.Thai = { 'a.txt': structuredClone(stage) };
  const result = W.quarantineInvalidTranslations(workspace, { source: [source], archivedAt: 100 });
  const archived = result.removed[0].archive;
  assert.equal(workspace.staged.Thai['a.txt'], undefined); assert.deepEqual(archived.stage, stage);
  assert.deepEqual(archived.source.english, source.translations.English);
  assert.equal(archived.versionId, 'release'); assert.equal(archived.groupId, 'stats'); assert.equal(archived.accountId, 'owner');
  assert.equal(W.quarantineInvalidTranslations(workspace, { source: [source] }).changed, false);
  assert.deepEqual(source.translations.Thai, ['one']);
  const clientText = { ...modern(source, 'current'), contentMode: 'clienttext', staged: { Thai: { 'a.txt': structuredClone(stage) } } };
  assert.equal(W.quarantineInvalidTranslations(clientText, { source: [source] }).changed, false);
  assert.deepEqual(W.stageTranslation(clientText, { filepath: 'a.txt', translations: [''] }, 'Thai', { source }).translations, ['']);
});
test('a same-generation partial Dropped view preserves exact cached frozen source without uploading the partial snapshot', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const candidate = W.dropTranslation(workspace, source, 'Thai', { id: 'server-generation', ownership: 'online', revision: 2,
    originSourceHash: 'older', translations: ['  Last translation\\nnext  '] });
  workspace.droppedOutbox = [];
  workspace.droppedArchive[candidate.id].targetSourceHashes.push('another-assigned-version');
  const frozen = structuredClone(candidate.snapshot);
  const partial = { ...structuredClone(candidate), snapshot: { translations: structuredClone(frozen.translations) },
    sourceUnavailable: true, sourceError: 'The original ZIP is missing.',
    sourceRef: { kind: 'sd-baseline', game: 'poe1', baselineId: 'older', filepath: source.filepath, candidateId: candidate.id },
    targetSourceHashes: ['current'] };
  const input = structuredClone(partial);
  W.acceptDropped(workspace, [partial], { game: 'poe1', language: 'Thai' });
  const retained = W.droppedForFile(workspace, source.filepath, 'Thai');
  assert.deepEqual(retained.snapshot, frozen); assert.deepEqual(workspace.droppedArchive[candidate.id].snapshot, frozen);
  assert.equal(retained.sourceUnavailable, true); assert.equal(retained.sourceError, partial.sourceError);
  assert.deepEqual(retained.sourceRef, partial.sourceRef); assert.deepEqual(workspace.droppedOutbox, []);
  assert.deepEqual(partial, input, 'Receiving a view does not mutate the response or its partial snapshot.');
  W.acceptDropped(workspace, [structuredClone(candidate)], { game: 'poe1', language: 'Thai' });
  const recovered = W.droppedForFile(workspace, source.filepath, 'Thai');
  assert.equal(recovered.sourceUnavailable, undefined); assert.equal(recovered.sourceError, undefined);
  assert.deepEqual(recovered.snapshot, frozen, 'Only a relevant complete source response clears the unavailable marker.');
  workspace.droppedOutbox = [];
  const compact = { ...structuredClone(candidate), snapshot: { translations: structuredClone(frozen.translations), sourceFacts: { entryCount: frozen.translations.length } } };
  W.acceptDropped(workspace, [compact]);
  assert.deepEqual(W.droppedForFile(workspace, source.filepath, 'Thai').snapshot, frozen, 'Normal compact reads also preserve cached exact source evidence.');
  assert.deepEqual(workspace.droppedOutbox, [], 'A compact read never becomes a new source upload.');
});
test('a target-only Dropped view can be explicitly promoted against complete current source without old English', () => {
  const source = sourceDesc(), original = online(source, 'current');
  const candidate = W.dropTranslation(original, source, 'Thai', { id: 'partial-only', ownership: 'online', revision: 3, originSourceHash: 'older', translations: ['Last authored translation'] });
  const workspace = online(source, 'current');
  const partial = { ...structuredClone(candidate), snapshot: { translations: ['Last authored translation'] }, sourceUnavailable: true,
    sourceError: 'Import the missing original ZIP to compare source.', sourceRef: { kind: 'sd-baseline', game: 'poe1', baselineId: 'older', filepath: source.filepath, candidateId: candidate.id } };
  W.acceptDropped(workspace, [partial]);
  const retained = W.droppedForFile(workspace, source.filepath, 'Thai');
  assert.deepEqual(retained.snapshot.translations, partial.snapshot.translations); assert.equal(retained.snapshot.english, undefined);
  assert.deepEqual(retained.sourceRef, partial.sourceRef); assert.equal(retained.sourceUnavailable, true);
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, true);
  assert.deepEqual(W.workspaceFile(workspace, source, 'Thai').translations, source.translations.Thai, 'Partial recovery never becomes active committed text.');
  assert.deepEqual(workspace.droppedOutbox, []);
  const before = structuredClone(workspace);
  for (const translations of [[''], [], ['one', 'extra']]) {
    assert.throws(() => W.stageTranslation(workspace, { filepath: source.filepath, translations }, 'Thai',
      { source, promoteDropped: { id: candidate.id, revision: 3 } }), error => error.code === 'SD_TRANSLATION_INVALID');
    assert.deepEqual(workspace, before, 'Current source completeness is required before consuming recovery.');
  }
  assert.throws(() => W.stageTranslation(workspace, { filepath: source.filepath, translations: ['Last authored translation'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: 2 } }), error => error.code === 'DROPPED_PROMOTION_CHANGED');
  W.stageTranslation(workspace, { filepath: source.filepath, translations: ['Last authored translation'] }, 'Thai',
    { source, promoteDropped: { id: candidate.id, revision: 3 } });
  assert.deepEqual(workspace.staged.Thai[source.filepath].translations, ['Last authored translation']);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai'), null);
  assert.equal(workspace.droppedArchive[candidate.id].status, 'promoted');
  assert.deepEqual(workspace.droppedArchive[candidate.id].snapshot, partial.snapshot, 'Promotion does not invent historical English.');
});

test('explicit source-less recovery retains its authored target and source reference in the retry outbox', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const sourceRef = { kind: 'sd-baseline', baselineId: 'older', filepath: source.filepath };
  const candidate = W.dropTranslation(workspace, source, 'Thai', { id: 'explicit-target', recoveryId: 'explicit-target', ownership: 'online',
    originSourceHash: 'older', originSourceAvailable: false, sourceRef, snapshot: { translations: ['Exact retained target'] } });
  assert.deepEqual(candidate.sourceRef, sourceRef);
  assert.deepEqual(workspace.droppedOutbox[0].candidate.sourceRef, sourceRef);
  assert.deepEqual(workspace.droppedOutbox[0].candidate.snapshot, { translations: ['Exact retained target'] });
  assert.equal(candidate.originSourceAvailable, false);
});

test('compact accepted metadata correction hashes retain scoped source-carry status without retaining metadata text', () => {
  const desc = sourceDesc(), beforeHash = 'a'.repeat(64), afterHash = 'b'.repeat(64);
  const entry = { sourceCarry: { fromSourceHash: 'previous', toSourceHash: 'current', metadataCorrection: { beforeHash, afterHash } } };
  assert.equal(W.metadataCorrectionForSource(entry, desc, 'current'), true);
  assert.equal(W.metadataCorrectionForSource(entry, desc, 'other'), false);
  assert.equal(W.metadataCorrectionForSource(entry, { ...desc, sourceFacts: { metadataHash: afterHash } }, 'current'), true);
  assert.equal(W.metadataCorrectionForSource(entry, { ...desc, sourceFacts: { metadataHash: beforeHash } }, 'current'), false);
  assert.equal(W.metadataCorrectionForSource({ sourceCarry: { ...entry.sourceCarry, fromSourceHash: 'current' } }, desc, 'current'), false);
  assert.equal(W.metadataCorrectionForSource({ sourceCarry: { ...entry.sourceCarry, metadataCorrection: { beforeHash, afterHash: beforeHash } } }, desc, 'current'), false);
});

test('invalid Dropped creation archives exact targets without creating workload or changing saved text', () => {
  const source = sourceDesc(); source.translations.English = ['First', 'Second']; source.translations.Thai = ['first', 'second'];
  for (const translations of [[], ['', ''], ['first', ' '], ['first'], ['first', 'second', 'extra'], ['first', '@\\n\u200b']]) {
    const workspace = modern(source, 'current');
    W.stageTranslation(workspace, { filepath: source.filepath, translations: ['saved first', 'saved second'] }, 'Thai', { source, saveOrigin: 'save' });
    const before = structuredClone(workspace.staged);
    assert.equal(W.dropTranslation(workspace, source, 'Thai', { id: 'invalid-copy', translations, originSourceHash: 'old' }), null);
    assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai'), null);
    const archived = Object.values(workspace.invalidTranslationArchive);
    assert.equal(archived.length, 1);
    assert.deepEqual(archived[0].candidate.snapshot.translations, translations);
    assert.deepEqual(archived[0].stage.translations, translations);
    assert.deepEqual(workspace.staged, before);
    assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true);
  }
});

test('legacy blank review carries go to archives while nonblank unknown-origin targets survive', () => {
  const source = sourceDesc(); source.translations.English = ['First', 'Second']; source.translations.Thai = ['current', 'second'];
  for (const translations of [['', ''], ['first', ''], ['first'], ['first', 'second']]) {
    const workspace = { sourceHash: 'current', collaborationAccountId: 'a', descs: [], status: {} };
    W.initializeWorkspace(workspace, { source: [source], sourceHash: 'current', game: 'poe1', language: 'Thai', accountId: 'a',
      collaboration: { rooms: { legacy: { identity: { accountId: 'a', game: 'poe1', sourceHash: 'current', language: 'Thai' },
        carries: { old: { filepath: source.filepath, translations } } } } } });
    const valid = translations.length > 0 && translations.every(Boolean);
    assert.equal(!!W.droppedForFile(workspace, source.filepath, 'Thai'), valid);
    assert.equal(Object.keys(workspace.invalidTranslationArchive || {}).length, valid ? 0 : 1);
  }
});

test('repeated invalid automatic recovery does not create archive generations', () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  for (let index = 0; index < 3; index++) W.dropTranslation(workspace, source, 'Thai', { translations: [''], originSourceHash: 'old' });
  assert.equal(Object.keys(workspace.invalidTranslationArchive).length, 1);
});

test('existing invalid Dropped copies quarantine idempotently with conflicts and retry bytes preserved', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const valid = W.dropTranslation(workspace, source, 'Thai', { id: 'valid', ownership: 'local', originSourceHash: 'old' });
  const candidate = { ...structuredClone(valid), id: 'invalid', ownership: 'online', snapshot: { english: ['One', 'Two'], translations: ['kept', ''] }, revision: 4 };
  workspace.droppedArchive.invalid = structuredClone(candidate);
  workspace.dropped.Thai[source.filepath] = structuredClone(candidate);
  workspace.droppedOutbox.push({ id: 'invalid', kind: 'put', candidate: structuredClone(candidate), wire: '{exact legacy request}' });
  const operation = structuredClone(workspace.droppedOutbox[0]);
  const conflict = { game: 'poe1', language: 'Thai', filepath: source.filepath, yours: structuredClone(candidate), shared: structuredClone(valid) };
  workspace.droppedConflicts.Thai = { [source.filepath]: conflict };
  workspace.droppedAliases = { old: { id: 'invalid', fromRevision: 3, revision: 4 } };
  const aliases = structuredClone(workspace.droppedAliases), history = workspace.history = [{ translations: ['older'] }];
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isDropped, false, 'Invalid online work is filtered before durable repair.');
  const result = W.quarantineInvalidDroppedTranslations(workspace, { archivedAt: 20 });
  assert.equal(result.changed, true); assert.equal(result.removed.length, 1);
  assert.deepEqual(result.removed[0].archive.candidate, candidate);
  assert.deepEqual(result.removed[0].archive.operations, [operation]);
  assert.equal(workspace.droppedArchive.invalid.status, 'quarantined');
  assert.equal(workspace.droppedOutbox.length, 0);
  assert.equal(workspace.droppedConflicts.Thai[source.filepath], undefined);
  assert.deepEqual(Object.values(workspace.droppedConflictArchive), [conflict]);
  assert.deepEqual(workspace.droppedAliases, aliases); assert.equal(workspace.history, history);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai').id, 'valid');
  W.stageTranslation(workspace, { filepath: source.filepath, translations: ['corrected current'] }, 'Thai', { source });
  assert.equal(W.workspaceFile(workspace, source, 'Thai').isRevised, true, 'Quarantine is outside this version\'s Dropped workload.');
  assert.equal(W.quarantineInvalidDroppedTranslations(workspace).changed, false);
});

test('invalid remote copies cannot resurrect workload while complete historical layouts and source-less targets survive', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  for (const [id, snapshot] of [['blank', { translations: [' '] }], ['partial', { translations: ['one'], sourceFacts: { entryCount: 2 } }]]) {
    const incoming = { id, game: 'poe1', language: 'Thai', filepath: source.filepath, originSourceHash: 'old', targetSourceHash: 'current', status: 'dropped', snapshot };
    W.acceptDropped(workspace, [incoming]); W.acceptDropped(workspace, [incoming]);
    assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai'), null);
    assert.equal(workspace.droppedArchive[id].status, 'quarantined');
  }
  assert.equal(Object.keys(workspace.invalidTranslationArchive).length, 2);
  W.acceptDropped(workspace, [{ id: 'partial', game: 'poe1', language: 'Thai', filepath: source.filepath,
    originSourceHash: 'old', targetSourceHash: 'current', status: 'dropped', snapshot: { translations: ['one'] } }]);
  assert.equal(workspace.droppedArchive.partial.status, 'quarantined', 'A compact same-generation response cannot erase known invalid origin facts.');
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai'), null);
  const previous = { ...source, translations: { English: ['First', 'Second'], Thai: ['first', 'second'] } };
  const valid = W.dropTranslation(workspace, previous, 'Thai', { id: 'valid-layout', originSourceHash: 'old' });
  assert.equal(valid.snapshot.translations.length, 2);
  assert.equal(W.quarantineInvalidDroppedTranslations(workspace).changed, false);
  W.acceptDropped(workspace, [{ id: 'target-only', game: 'poe1', language: 'Thai', filepath: source.filepath,
    originSourceHash: 'lost', targetSourceHash: 'current', status: 'dropped', snapshot: { translations: ['one', 'two', 'three'] } }]);
  assert.ok(W.droppedCandidatesForFile(workspace, source.filepath, 'Thai').some(candidate => candidate.id === 'target-only'));
  const clientText = { contentMode: 'clienttext', dropped: { Thai: { [source.filepath]: { ...valid, snapshot: { translations: [''] } } } } };
  assert.equal(W.quarantineInvalidDroppedTranslations(clientText).changed, false);
});

test('quarantining an invalid shared conflict preserves and unblocks the complete recovery retry', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const valid = W.dropTranslation(workspace, source, 'Thai', { id: 'complete', recoveryId: 'complete', ownership: 'online', originSourceHash: 'old' });
  const invalid = { ...structuredClone(valid), id: 'invalid-shared', snapshot: { english: ['One'], translations: [''] } };
  const operation = workspace.droppedOutbox[0];
  operation.wire = { originalRequest: 'unchanged' };
  const request = structuredClone(operation.wire);
  W.recordDroppedConflict(workspace, { kind: 'upload', game: 'poe1', language: 'Thai', filepath: source.filepath,
    yours: structuredClone(valid), shared: invalid, targetSourceHash: 'current' });
  assert.equal(workspace.droppedConflicts.Thai[source.filepath], undefined);
  assert.equal(workspace.droppedOutbox.length, 1); assert.equal(workspace.droppedOutbox[0].conflict, undefined);
  assert.deepEqual(workspace.droppedOutbox[0].wire, request);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai').id, valid.id);
  assert.ok(Object.values(workspace.invalidTranslationArchive)[0].operations[0].conflict);
});

test('receiving shared revisions never suppresses an independent local copy with the same ID', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  W.dropTranslation(workspace, source, 'Thai', { id: 'same-id', ownership: 'local', revision: 8, originSourceHash: 'old' });
  W.acceptDropped(workspace, [{ id: 'same-id', game: 'poe1', language: 'Thai', filepath: source.filepath, originSourceHash: 'old',
    targetSourceHash: 'current', revision: 2, status: 'dropped', snapshot: { english: ['One'], translations: ['shared'] } }]);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai', 'local').revision, 8);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai', 'online').revision, 2);
});

test('an invalid active pointer cannot hide another complete shared recovery before repair', () => {
  const source = sourceDesc(), workspace = online(source, 'current');
  const valid = W.dropTranslation(workspace, source, 'Thai', { id: 'complete-shared', ownership: 'online', originSourceHash: 'old' });
  workspace.dropped.Thai[source.filepath] = { ...structuredClone(valid), id: 'invalid-active', snapshot: { translations: [''] } };
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai', 'online').id, valid.id);
  W.quarantineInvalidDroppedTranslations(workspace);
  assert.equal(W.droppedForFile(workspace, source.filepath, 'Thai', 'online').id, valid.id);
});

test('old keyed Dropped records retain their exact payload when language and filepath fields were omitted', () => {
  const source = sourceDesc(), workspace = modern(source, 'current');
  const candidate = { id: 'old-keyed', status: 'dropped', snapshot: { english: ['One'], translations: [''] }, targetSourceHash: 'current' };
  workspace.dropped.Thai = { [source.filepath]: structuredClone(candidate) };
  workspace.droppedArchive[candidate.id] = structuredClone(candidate);
  const result = W.quarantineInvalidDroppedTranslations(workspace);
  assert.equal(result.changed, true);
  assert.equal(result.removed[0].language, 'Thai'); assert.equal(result.removed[0].filepath, source.filepath);
  assert.deepEqual(result.removed[0].archive.candidate, candidate);
  assert.equal(workspace.dropped.Thai[source.filepath], undefined);
  assert.equal(W.quarantineInvalidDroppedTranslations(workspace).changed, false);
});

test('team-branch carry retains complete Saved alignments when upstream keeps the same excess or incomplete original', () => {
  const previous = sourceDesc('Bathed in the blood of # sacrificed in the name of Xibaqua', {
    'Traditional Chinese': ['old variant 1', 'old variant 2', 'old variant 3'],
  });
  const unchangedNext = structuredClone(previous);
  const aligned = ['在夏巴夸之名下獻祭 # 人的鮮血沐浴'];
  // Without blankOriginalCarry (regular offline ZIP import), incomplete baseline still drops:
  assert.equal(W.classifySourceCarry(previous, unchangedNext, 'Traditional Chinese', aligned).action, 'drop');
  // With blankOriginalCarry (team-branch advance) and unchanged English + unchanged excess original, complete alignment carries:
  const carried = W.classifySourceCarry(previous, unchangedNext, 'Traditional Chinese', aligned, { blankOriginalCarry: true });
  assert.equal(carried.action, 'carry');
  const workspace = modern(previous, 'prev-hash');
  W.stageTranslation(workspace, { filepath: previous.filepath, translations: aligned }, 'Traditional Chinese',
    { source: previous, sourceHash: 'prev-hash' });
  W.upgradeSource(workspace, { previousSource: [previous], source: [unchangedNext], previousSourceHash: 'prev-hash',
    sourceHash: 'next-hash', game: 'poe1', blankOriginalCarry: true });
  assert.deepEqual(workspace.staged['Traditional Chinese'][previous.filepath].translations, aligned);
  assert.equal(W.droppedForFile(workspace, previous.filepath, 'Traditional Chinese'), null);
  // If upstream changed the incomplete original, blankOriginalCarry still drops for review:
  const changedUpstream = structuredClone(previous);
  changedUpstream.translations['Traditional Chinese'] = ['different variant 1', 'different variant 2'];
  assert.equal(W.classifySourceCarry(previous, changedUpstream, 'Traditional Chinese', aligned, { blankOriginalCarry: true }).action, 'drop');
});
