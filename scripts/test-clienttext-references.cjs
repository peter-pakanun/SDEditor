'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Reference = require('../public/clientTextReferences.js');
const State = require('../public/clientTextState.js');
const Storage = require('../public/clientTextStore.js');
const { fixture, scope, fieldId, unit, asset } = require('./clienttext-storage-fixture.cjs');

const privateScope = { ...scope, versionId: 'local:test:private', groupId: 'local:test:current' };
const local = { ...scope, versionId: 'local:test:other', groupId: 'local:test:other-group' };
const values = text => ({ [fieldId]: text });
function version(s = scope) {
    const group = { id: s.groupId, versionId: s.versionId, contentMode: 'clienttext', name: 'Quest workbook',
        language: s.language, roles: ['normal'], teams: [{ language: s.language }] };
    return { id: s.versionId, game: s.game, branchId: s.branchId, name: 'Release ' + s.versionId,
        createdAt: '2026-11-18T00:00:00Z', status: 'published', contentGroups: [group] };
}
async function harness() {
    const db = fixture(), changes = fixture();
    for (const table of ['sequences', 'accepted']) changes.tables.set(table, new Map());
    const calls = [];
    const host = { _ctStore: db.store, gameVersion: scope.game, branchId: scope.branchId, lang: scope.language,
        cloudProfileId: scope.accountId, cloudSignedIn: true, cloudCanAccessAllLanguages: false,
        cloudUser: { id: scope.accountId, language: 'Thai', assignmentVersion: 1, role: 'translator' },
        managedVersions: [version()], managedOnlineAvailable: true,
        _cloud: { async request(path, options) {
            calls.push({ path, options });
            return host.response(path);
        } },
        response() { return { sequence: 0, changes: [], nextCursor: null }; }
    };
    const current = unit('Current English', 'Private Thai');
    const context = { scope: privateScope, language: 'Thai', unit: current, field: current.fields[0] };
    async function prepare(s, original = unit('Earlier English', 'Original Thai')) {
        const blob = new Blob([s.groupId, JSON.stringify(original)]);
        const originalAsset = { ...asset, hash: State.sha256(await blob.arrayBuffer()), blob };
        const meta = await db.store.import(s, { units: [original], assets: [originalAsset],
            metadata: { version: version(s), group: version(s).contentGroups[0] } });
        db.operations.length = 0;
        return meta;
    }
    const service = Reference.create(host, { openDb: async () => changes.db });
    return { ...db, changes, service, host, context, calls, prepare,
        list: options => service.list(context, options), read: (choice, options) => service.read(context, choice, options) };
}
function accepted(sequence, text, properties = {}) {
    return { sequence, unit: { unitId: unit().id, id: unit().id, role: 'normal', revision: sequence,
        saved: true, reviewed: {}, values: values(text), ...properties } };
}
const currentTeam = { ...scope, versionId: 'v2', groupId: 'active-team' };
const teamPath = '/v1/content-groups/group1/teams/Thai';
const historyPath = teamPath + '/units/' + encodeURIComponent(unit().id) + '/history?limit=1';
function teamEditor(f) {
    f.context.scope = currentTeam;
    Object.assign(f.host, { ctActive: true, ctOfflineTest: false, ctWorkspace: { scope: currentTeam } });
    f.host.managedVersions.push(version(currentTeam));
}
const history = ({ sequence, unit }) => ({ history: [{ sequence, after: unit }], nextCursor: null });

test('selector reads only scoped metadata across 24 releases, distinguishes same-release workbooks and never prepares', async () => {
    const f = await harness();
    await f.prepare(local);
    await f.prepare(privateScope);
    f.host.managedVersions = Array.from({ length: 24 }, (_, index) => version({ ...scope, versionId: 'v' + index, groupId: 'ct' + index }));
    const first = f.host.managedVersions[0], group = first.contentGroups[0];
    first.contentGroups.push({ ...group, name: 'Another workbook', id: 'second' },
        { ...group, id: 'gender', roles: ['gender'] }, { ...group, id: 'staged:1' },
        { ...group, id: 'language', language: 'French' }, { ...group, id: 'roster', teams: [{ language: 'French' }] },
        { ...group, id: 'sd', contentMode: 'statdescription' });
    f.host.managedVersions.push(version({ ...scope, game: 'poe1' }), version({ ...scope, branchId: 'other' }),
        { ...version(), status: 'withdrawn' });
    const choices = await f.list();
    assert.equal(choices.length, 26);
    assert.match(choices.find(item => item.local).label, /Local.*Ready/);
    const cold = choices.find(item => item.scope.groupId === 'second');
    assert.match(cold.label, /Release v0.*Another workbook.*Team.*Prepare/);
    assert.equal(cold.prepared, false);
    assert.equal((await f.read(cold)).status, 'unprepared');
    assert.ok(f.operations.every(item => item.name === Storage.stores.meta && item.mode === 'readonly'));
    assert.deepEqual(f.calls, []);
    await f.prepare(cold.scope);
    assert.equal((await f.read(cold)).translation, 'Original Thai', 'the original and authorized access are rechecked after Prepare');
});

test('local references read one moved record, respect saved blanks and leave unsaved text and the search untouched', async () => {
    const f = await harness();
    const source = unit('Moved and changed', 'Original');
    source.fields[0].sourceCell = 'C942';
    await f.prepare(local, source);
    const choice = (await f.list()).find(item => item.local);
    const first = await f.read(choice);
    assert.deepEqual([first.source, first.translation, first.savedLabel], ['Moved and changed', 'Original', 'Original · No save yet']);
    await f.store.save(local, source.id, { jobId: 'private-save', values: values(''), reviewed: {}, expectedRevision: 0 });
    await f.store.putDraft(local, source.id, { values: values('unsaved'), reviewed: {} }, { expectedRevision: null });
    f.operations.length = 0;
    const result = await f.read(choice);
    assert.equal(result.saved, true);
    assert.equal(result.translation, '');
    assert.equal(result.original, 'Original');
    assert.equal(result.revision, 1);
    assert.equal(f.operations.filter(item => item.name === Storage.stores.saved && item.method === 'get').length, 1);
    assert.ok(f.operations.every(item => item.mode === 'readonly' && item.method === 'get'
        && [Storage.stores.meta, Storage.stores.cacheUnits, Storage.stores.saved].includes(item.name)));
    assert.deepEqual(f.calls, []);
    assert.equal(f.context.field.target, 'Private Thai');
});

test('never substitute identical English from a different record ID or a different form', async () => {
    for (const renamed of [true, false]) {
        const f = await harness();
        const source = unit('Current English', 'Other Thai');
        if (renamed) {
            source.recordId = 'renamed';
            source.id = JSON.stringify([source.role, source.sheet, source.recordId]);
        } else {
            Object.assign(source.fields[0], { id: JSON.stringify(['Text', 'MS']), kind: 'form', form: 'MS' });
        }
        await f.prepare(scope, source);
        const result = await f.read((await f.list())[0]);
        assert.equal(result.status, renamed ? 'absent-unit' : 'absent-field');
        assert.equal(result.translation, null);
        assert.equal(f.operations.some(item => item.name === Storage.stores.saved), false);
        assert.deepEqual(f.calls, []);
    }
});

test('private → team streams only server cursors, reuses accepted revisions offline and leaves live sync untouched', async () => {
    const f = await harness();
    await f.prepare(scope);
    const choice = (await f.list())[0];
    const staged = await f.store.save(scope, unit().id, { jobId: 'pending', values: values('unpublished'), reviewed: {} });
    const before = await f.store.getMetadata(scope);
    assert.equal(staged.saved.values[fieldId], 'unpublished');
    f.host.response = path => {
        if (path.endsWith('cursor=2')) return { sequence: 2, changes: [], nextCursor: null };
        if (path.endsWith('cursor=1')) return { sequence: 2, changes: [accepted(2, '')], nextCursor: null };
        return { sequence: 2, changes: [accepted(1, 'first')], nextCursor: '1' };
    };
    const result = await f.read(choice);
    assert.equal(result.translation, '');
    assert.equal(result.original, 'Original Thai');
    assert.equal(result.revision, 2);
    assert.equal(result.cached, false);
    assert.equal((await f.read(choice)).revision, 2);
    const base = '/v1/content-groups/group1/teams/Thai/changes?limit=100';
    assert.deepEqual(f.calls.map(call => call.path), [base, base + '&cursor=1', base + '&cursor=2']);
    assert.ok(f.calls.every(call => Object.keys(call.options).every(name => name === 'signal')));
    assert.deepEqual(await f.store.getMetadata(scope), before);
    assert.deepEqual(await f.store.getSavedUnit(scope, unit().id), staged.saved);
    assert.ok(f.changes.operations.every(op => ['sequences', 'accepted'].includes(op.name) && ['get', 'put'].includes(op.method)));
    f.host.managedOnlineAvailable = false;
    const cached = await f.read(choice);
    assert.equal(cached.translation, '');
    assert.equal(cached.cached, true);
    assert.match(cached.savedLabel, /Last known team revision.*2/);
    assert.equal(f.calls.length, 3);
});

test('managed editor reads just one latest accepted history row after matching the original, including an untouched ID', async () => {
    const f = await harness();
    teamEditor(f);
    f.host.managedVersions[0].contentGroups[0].teams[0].sequence = 82001;
    const choice = (await f.list())[0];
    assert.equal((await f.read(choice)).status, 'unprepared');
    assert.deepEqual(f.calls, []);
    await f.prepare(scope);
    f.host.response = () => ({ history: [], nextCursor: null });
    assert.equal((await f.read(choice)).savedLabel, 'Original · No save yet');
    const pending = await f.store.save(scope, unit().id, { jobId: 'unpublished', values: values('pending'), reviewed: {} });
    f.host.response = () => ({ ...history(accepted(60, '', { revision: 3 })), nextCursor: '88' });
    const result = await f.read(choice);
    assert.equal(result.translation, '');
    assert.equal(result.saved, true);
    assert.equal(result.revision, 3);
    assert.equal(result.cached, false);
    assert.deepEqual(f.calls.map(call => call.path), [historyPath, historyPath]);
    assert.equal(f.changes.tables.get('sequences').size, 0);
    assert.deepEqual(await f.store.getSavedUnit(scope, unit().id), pending.saved);
    f.host.managedOnlineAvailable = false;
    const cached = await f.read(choice);
    assert.match(cached.savedLabel, /Last known team revision.*3/);
    assert.equal(cached.translation, '');
    f.host.managedOnlineAvailable = true;
    f.host.response = () => { throw Object.assign(new Error('Offline'), { code: 'NETWORK_ERROR' }); };
    assert.deepEqual(await f.read(choice), cached);
    f.host.response = () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };
    await assert.rejects(f.read(choice), /no longer available/);
});

test('a private editor never sends a selected ID, even with team Lookup scope and a cached history row', async () => {
    const f = await harness();
    teamEditor(f);
    await f.prepare(scope);
    const first = accepted(1, 'first'), second = accepted(2, 'updated');
    f.host.response = () => history(first);
    assert.equal((await f.read((await f.list())[0])).translation, 'first');
    f.host.ctWorkspace.scope = privateScope;
    f.host.response = () => ({ sequence: 2, changes: [first, second] });
    assert.equal((await f.read((await f.list())[0])).translation, 'updated');
    f.host.ctOfflineTest = true;
    f.context.scope = privateScope;
    f.host.response = () => ({ sequence: 2, changes: [] });
    assert.equal((await f.read((await f.list())[0])).translation, 'updated');
    assert.deepEqual(f.calls.map(call => call.path), [historyPath, teamPath + '/changes?limit=100',
        teamPath + '/changes?limit=100&cursor=2']);
    f.host.ctWorkspace.scope = currentTeam;
    f.host.ctOfflineTest = false;
    f.context.scope = currentTeam;
    const choice = (await f.list())[0];
    f.host.response = () => history(first);
    assert.equal((await f.read(choice)).translation, null, 'history must catch up to what the replay has verified');
    f.host.managedOnlineAvailable = false;
    assert.equal((await f.read(choice)).translation, 'updated');
});

test('invalid or stale history cannot replace verified wording or advance the replay cursor', async () => {
    const f = await harness();
    teamEditor(f);
    await f.prepare(scope);
    const choice = (await f.list())[0];
    f.host.response = () => history(accepted(5, 'verified', { revision: 3 }));
    assert.equal((await f.read(choice)).translation, 'verified');
    for (const response of [
        { history: [] }, { history: [{}] }, { history: [null] }, { changes: [] },
        history(accepted(6, 'wrong id', { id: 'another' })),
        history(accepted(6, 'wrong unit', { unitId: 'another' })),
        history(accepted(6, 'wrong role', { role: 'gender' })),
        history(accepted(6, 'missing field', { values: {} })),
        history(accepted(6, 'old revision', { revision: 2 })),
        history(accepted(4, 'old sequence', { revision: 4 })),
        history(accepted(5, 'different text', { revision: 3 }))
    ]) {
        f.host.response = () => response;
        const result = await f.read(choice);
        assert.equal(result.translation, null);
        assert.equal(result.original, 'Original Thai');
        assert.equal(result.savedLabel, 'Saved unavailable');
    }
    assert.equal(f.changes.tables.get('sequences').size, 0);
    f.host.managedOnlineAvailable = false;
    assert.equal((await f.read(choice)).translation, 'verified');
});

test('managed history checks the active editor before sending a request and before storing the response', async () => {
    const f = await harness();
    teamEditor(f);
    await f.prepare(scope);
    const choice = (await f.list())[0];
    const getSavedUnit = f.store.getSavedUnit;
    f.store.getSavedUnit = async () => { f.host.ctWorkspace.scope = privateScope; };
    await assert.rejects(f.read(choice), error => error.stale);
    assert.deepEqual(f.calls, []);
    f.store.getSavedUnit = getSavedUnit;
    f.host.ctWorkspace.scope = currentTeam;
    f.host.response = () => {
        f.host.ctOfflineTest = true;
        return history(accepted(1, 'obsolete'));
    };
    await assert.rejects(f.read(choice), error => error.stale);
    assert.deepEqual(f.calls.map(call => call.path), [historyPath]);
    assert.equal(f.changes.tables.get('accepted').size, 0);
});

test('managed sibling Lookup ignores a delayed history response older than another completed read', async () => {
    const f = await harness();
    teamEditor(f);
    await f.prepare(scope);
    const sibling = { ...currentTeam, groupId: 'same-release-sibling' };
    f.host.managedVersions.at(-1).contentGroups.push(version(sibling).contentGroups[0]);
    f.context.scope = sibling;
    const choice = (await f.list()).find(item => item.scope.groupId === scope.groupId);
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    f.host.response = () => new Promise(resolve => { release = resolve; started(); });
    const older = f.read(choice);
    await waiting;
    f.host.response = () => history(accepted(2, 'newer'));
    assert.equal((await f.read(choice)).translation, 'newer');
    release(history(accepted(1, 'older')));
    assert.equal((await older).translation, null);
    assert.deepEqual(f.calls.map(call => call.path), [historyPath, historyPath]);
    f.host.managedOnlineAvailable = false;
    assert.equal((await f.read(choice)).translation, 'newer');
});

test('offline unknown, server-confirmed no save, review-only, explicit Use English and conflict stay distinct', async () => {
    const f = await harness();
    await f.prepare(scope);
    const choice = (await f.list())[0];
    f.host.managedOnlineAvailable = false;
    assert.equal((await f.read(choice)).translation, null);
    f.host.managedOnlineAvailable = true;
    assert.equal((await f.read(choice)).savedLabel, 'Original · No save yet');
    f.host.response = () => ({ sequence: 1, changes: [accepted(1, 'not a save', { saved: false, provenance: { sourceOnly: true } })] });
    assert.equal((await f.read(choice)).translation, 'Original Thai');
    const englishIntent = { [fieldId]: { state: 'active', decisionId: 'one', sourceHash: State.sourceHash('Earlier English') } };
    f.host.response = () => ({ sequence: 2, changes: [accepted(2, '', { englishIntent })] });
    const saved = await f.read(choice);
    assert.equal(saved.decision, 'Use English');
    assert.equal(saved.translation, '');
    f.host.response = () => ({ sequence: 3, changes: [accepted(3, 'conflict', { conflicts: [{ fieldId }] })] });
    const conflict = await f.read(choice);
    assert.equal(conflict.translation, null);
    assert.equal(conflict.savedLabel, 'Saved unavailable');
    assert.equal(conflict.original, 'Original Thai');
});

test('invalid change pages and failed durable writes never certify freshness or advance the comparison cursor', async () => {
    const f = await harness();
    await f.prepare(scope);
    const choice = (await f.list())[0];
    for (const response of [
        { sequence: 2, changes: [accepted(2, 'gap')] },
        { sequence: 2, changes: [accepted(1, 'incomplete')] },
        { sequence: 2, changes: [accepted(1, 'repeat')], nextCursor: '0' },
        { sequence: 1, changes: [accepted(1, 'missing', { values: null })] }
    ]) {
        f.host.response = () => response;
        assert.equal((await f.read(choice)).translation, null);
        assert.equal(f.changes.tables.get('sequences').size, 0);
    }
    f.changes.fail('accepted');
    f.host.response = () => ({ sequence: 1, changes: [accepted(1, 'not durable')] });
    assert.equal((await f.read(choice)).translation, null);
    assert.equal(f.changes.tables.get('sequences').size, 0);
    f.changes.fail(null);
    assert.equal((await f.read(choice)).translation, 'not durable');
});

test('stale results, reassignment and authorization failures cannot reveal a prior team snapshot', async () => {
    const f = await harness();
    await f.prepare(scope);
    const choice = (await f.list())[0];
    await assert.rejects(f.read(choice, { signal: AbortSignal.abort() }), error => error.stale);
    await assert.rejects(f.read({ ...choice, scope: { ...choice.scope, accountId: 'other' } }), /no longer available/);
    assert.equal(f.calls.length, 0);
    f.host.response = () => { throw Object.assign(new Error('Access revoked'), { status: 403 }); };
    await assert.rejects(f.read(choice), /no longer available/);
    f.host.response = () => {
        f.host.cloudUser.language = 'French';
        return { sequence: 1, changes: [accepted(1, 'hidden')] };
    };
    await assert.rejects(f.read(choice), error => error.stale);
    assert.equal(f.changes.tables.get('sequences').size, 0);
    assert.deepEqual(await f.list(), []);
    f.host.cloudUser.language = 'Thai';
    const current = (await f.list())[0];
    f.host.managedVersions[0].contentGroups.length = 0;
    await assert.rejects(f.read(current), error => error.stale);
});

test('manager references honor selected language and immutable descriptor identity even without an assignment', async () => {
    const f = await harness();
    const meta = await f.prepare(scope);
    f.host.cloudUser.role = 'manager';
    f.host.cloudUser.language = null;
    f.host.cloudCanAccessAllLanguages = true;
    f.host.lang = 'French';
    const group = f.host.managedVersions[0].contentGroups[0];
    group.assets = [{ role: 'normal', descriptor: { ...meta.descriptors[0] } }];
    assert.equal(Reference.teamAccess(f.host, scope), true);
    assert.equal(Reference.teamAccess(f.host, { ...scope, game: 'poe1' }), false);
    assert.equal(Reference.teamAccess(f.host, { ...scope, branchId: 'other' }), false);
    assert.equal(Reference.teamAccess(f.host, { ...scope, accountId: 'another' }), false);
    assert.equal(Reference.matchesOriginal(meta, group), true);
    assert.equal(Reference.matchesOriginal(meta, group, 'gender'), false);
    assert.equal(Reference.matchesOriginal({ ...meta, signature: 'corrupt' }, group), false);
    assert.equal(Reference.matchesOriginal({ ...meta, cacheMigration: 'incomplete' }, group), false);
    const choice = (await f.list())[0];
    assert.equal(choice.prepared, true);
    group.assets[0].descriptor.assetHash = 'b'.repeat(64);
    assert.equal(Reference.matchesOriginal(meta, group), false);
    assert.equal((await f.read(choice)).status, 'unavailable');
    assert.equal(f.calls.length, 0);
});

test('private workbook can list compatible team metadata when the regular release catalog has not loaded', async () => {
    const f = await harness();
    f.host.managedVersions = [];
    f.host.response = () => ({ versions: [version()] });
    const choice = (await f.list())[0];
    assert.equal(choice.scope.groupId, scope.groupId);
    assert.equal((await f.read(choice)).status, 'unprepared');
    assert.deepEqual(f.calls.map(item => item.path), ['/v1/versions?game=poe2&branchId=default']);
});

test('in-flight team changes are discarded when switching versions or cancelling', async () => {
    const f = await harness();
    await f.prepare(scope);
    await f.prepare(local);
    const choices = await f.list();
    const signal = new AbortController();
    let release, entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    f.host.response = () => new Promise(resolve => { release = resolve; entered(); });
    const pending = f.read(choices.find(item => !item.local), { signal: signal.signal });
    await waiting;
    signal.abort();
    const selected = await f.read(choices.find(item => item.local));
    assert.equal(selected.savedLabel, 'Original · No save yet');
    release({ sequence: 1, changes: [accepted(1, 'obsolete')] });
    await assert.rejects(pending, error => error.stale);
    assert.equal(f.changes.tables.get('sequences').size, 0);
    assert.equal(f.changes.tables.get('accepted').size, 0);
});
