const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../public/releaseBrowserGraph.js');

const scope = { game: 'poe2', branchId: 'default', language: 'Thai', logicalKey: 'statdescription', accountId: 'A' };
function origin(id, parentVersionId, time, overrides = {}) {
  return { id, name: id, game: 'poe2', branchId: 'default', status: 'published', createdAt: time, parentVersionId,
    contentGroups: [{ id: 'group-' + id, contentMode: 'statdescription', logicalKey: 'statdescription',
      teams: [{ language: 'Thai', roomId: 'origin-' + id }], assets: [{ role: 'source', descriptor: { zipHash: 'zip-' + id, baselineId: 'base-' + id } }] }], ...overrides };
}
function team(id, baseline, parentId, time, overrides = {}) {
  return { id, roomId: 'room-' + id, zipHash: 'zip-' + baseline, baselineId: 'base-' + baseline, parentId, createdAt: time, ...overrides };
}
function target(id, overrides = {}) {
  return { versionId: id, groupId: 'group-' + id, roomId: 'origin-' + id, zipHash: 'zip-' + id, baselineId: 'base-' + id, ...overrides };
}
function branch(history, extra = {}) {
  return { ...scope, history, head: history[0], ...extra };
}
function parent(key, kind, parentLane) { return { key, kind, parentLane }; }
function row(rows, key) { return rows.find(item => item.key === key); }

test('Team diverges from the recorded historical Origin room and rejoins at a promoted matching assignment', () => {
  const releases = [origin('new', 'old', 9, { isHead: true }), origin('old', null, 1)];
  const middle = team('middle', 'intermediate', null, 5, { parentRoomId: 'origin-old' });
  const head = team('head', 'new', 'middle', 8, { link: { linked: target('new', { sharedRoom: false }) } });
  const rows = build(releases, branch([head, middle]), [], { scope, headVersionId: 'new' });
  assert.deepEqual(rows.map(item => item.key), ['origin:new', 'team:middle', 'origin:old']);
  assert.deepEqual(rows[0].parents, [parent('origin:old', 'origin', 'origin'), parent('team:middle', 'team', 'team')]);
  assert.equal(rows[0].team.id, 'head');
  assert.equal(rows[0].origin, releases[0]);
  assert.equal(rows[0].originAssignment.sharedRoom, false);
  assert.equal(rows[0].teamParentKey, 'team:middle');
  assert.deepEqual(rows[1].parents, [parent('origin:old', 'team', 'origin')]);
  assert.equal(head.type, undefined);
});

test('pending work follows exact queued or accepted parents across a shared-room junction', () => {
  const release = origin('v', null, 10, { promotedAt: 12 });
  const head = team('v-team', 'v', null, 8, { roomId: 'origin-v', link: { linked: target('v', { sharedRoom: true }) } });
  const first = { id: 'first', parentHeadId: head.id, parentBaselineId: head.baselineId, baselineId: 'local-baseline', createdAt: 2 };
  const second = { id: 'second', parentCheckpointId: 'first', createdAt: 3 };
  const rows = build([release], branch([head]), [first, second, { id: 'already-accepted', baselineId: head.baselineId }], { scope });
  assert.deepEqual(rows.map(item => item.key), ['pending:second', 'pending:first', 'origin:v']);
  assert.deepEqual(rows[1].parents, [parent('origin:v', 'team', 'team')]);
  assert.deepEqual(rows[0].parents, [parent('pending:first', 'team', 'team')]);
  assert.equal(rows[0].team.type, 'pending');
  assert.equal(rows[2].originAssignment.sharedRoom, true);
});

test('a cached branch response cannot attach an obsolete assignment to current catalog metadata', () => {
  const release = origin('v', null, 10, { isHead: true });
  const stale = target('v', { roomId: 'old-room' });
  const head = team('entry', 'v', null, 8, { link: { linked: stale } });
  const rows = build([release], branch([head], { origin: stale }), [], { scope });
  const current = rows.find(row => row.origin);
  assert.equal(current.originAssignment, null);
  assert.equal(current.team, null);
  assert.equal(rows.length, 2);
});

test('candidates, detached or ambiguous links, mismatched identity, and unselected choices never form junctions', () => {
  const published = origin('v', null, 10, { isHead: true });
  const destination = target('v');
  for (const [release, link] of [
    [origin('v', null, 10), { linked: destination }],
    [{ ...published, status: 'withdrawn' }, { linked: destination }],
    [published, { choices: [destination] }],
    [published, { linked: destination, requiresChoice: true }],
    [published, { mode: 'detached', linked: destination }],
    [published, { linked: { ...destination, baselineId: 'different parser decisions' } }],
    [published, { linked: { ...destination, groupId: 'other group' } }],
    [published, { linked: { ...destination, roomId: 'different assignment' } }],
    [published, { linked: { ...destination, language: 'German' } }],
    [published, { entryId: 'another entry', linked: destination }],
  ]) {
    const node = team('team', 'v', null, 1, { link });
    const rows = build([release], branch([node]), [], { scope });
    assert.equal(rows.length, 2);
    assert.equal(row(rows, 'origin:v').team, null);
    assert.equal(row(rows, 'team:team').team.id, node.id);
  }
});

test('loaded catalog entries stay visible, including ClientText-only releases and drafts', () => {
  const catalog = [origin('ct', null, 4, { contentGroups: [{ contentMode: 'clienttext', teams: [] }] }),
    origin('draft', 'ct', 1, { status: 'draft', contentGroups: [] })];
  const rows = build(catalog, null);
  assert.deepEqual(rows.map(item => item.key), ['origin:draft', 'origin:ct']);
  assert.equal(rows[0].originAssignmentOnly, false);
  assert.deepEqual(rows[0].parents, [parent('origin:ct', 'origin', 'origin')]);
});

test('scoped cached Origin can stand alone or join an exact accepted Team link, without creating an editable catalog version', () => {
  const assignment = target('cached', { name: 'Cached release' });
  const state = branch([], { origin: assignment });
  const [fallback] = build([], state, [], { scope });
  assert.equal(fallback.originAssignmentOnly, true);
  assert.equal(fallback.origin.id, 'cached');
  assert.equal(fallback.originAssignment, assignment);
  const head = team('h', 'cached', null, 5);
  const [joined] = build([], { ...state, head, linked: assignment }, [], { scope });
  assert.equal(joined.team.id, 'h');
  assert.deepEqual(build([], { ...state, language: 'German' }, [], { scope }), []);
  assert.deepEqual(build([], { ...state, origin: { ...assignment, game: 'poe1' } }, [], { scope }), []);
});

test('selected scope excludes other games, branches and devices’ queued account data', () => {
  const catalog = [origin('ok', null, 4), origin('other-game', null, 4, { game: 'poe1' }), origin('other-branch', null, 2, { branchId: 'alt' })];
  const queue = [{ id: 'mine', ...scope }, { id: 'other', ...scope, accountId: 'B' }, { id: 'german', ...scope, language: 'German' }];
  const rows = build(catalog, null, queue, { scope });
  assert.deepEqual(rows.map(item => item.key), ['origin:ok', 'pending:mine']);
});

test('a stale assignment cannot reintroduce a filtered Origin or expose its actions on a draft or withdrawn row', () => {
  const assignment = target('earlier', { name: 'Earlier release' });
  const head = team('advance', 'earlier', null, 5, { link: { linked: assignment } });
  const state = branch([head], { origin: assignment });
  const current = origin('current', 'earlier', 9, { isHead: true });
  const options = { scope, headVersionId: 'current', allowAssignmentOnly: false };
  const filtered = build([current], state, [], options);
  assert.equal(row(filtered, 'origin:earlier'), undefined);
  assert.equal(row(filtered, 'team:advance').team.id, head.id);
  for (const status of ['draft', 'withdrawn']) {
    const earlier = origin('earlier', null, 1, { status });
    const rows = build([current, earlier], state, [], options);
    const entry = row(rows, 'origin:earlier');
    assert.equal(entry.origin, earlier);
    assert.equal(entry.originAssignment, null);
    assert.equal(entry.team, null);
  }
  const live = build([current, origin('earlier', null, 1)], state, [], options);
  assert.equal(row(live, 'origin:earlier').team.id, head.id);
});

test('the Origin rail crosses withdrawn ancestors with either visibility setting', () => {
  const first = origin('first', null, 1);
  const older = origin('older', first.id, 2, { status: 'withdrawn' });
  const newer = origin('newer', older.id, 3, { status: 'withdrawn' });
  const head = origin('head', newer.id, 4, { isHead: true });
  const withdrawn = [newer, older];
  const visible = build([head, ...withdrawn, first], null, [], { scope });
  assert.deepEqual(visible.map(entry => entry.origin.id), ['head', 'newer', 'older', 'first']);
  assert.deepEqual(row(visible, 'origin:newer').parents, [parent('origin:older', 'origin', 'origin')]);
  assert.deepEqual(row(visible, 'origin:older').parents, [parent('origin:first', 'origin', 'origin')]);

  const hidden = build([head, first], null, [], { scope, hiddenWithdrawn: withdrawn });
  assert.deepEqual(hidden.map(entry => entry.origin.id), ['head', 'first']);
  for (const rows of [visible, hidden]) {
    assert.deepEqual(row(rows, 'origin:head').parents, [parent('origin:first', 'origin', 'origin')]);
    assert.equal(row(rows, 'origin:first').promoted, true);
  }
  assert.deepEqual(row(build([head, first], null, [], { scope }), 'origin:head').parents, []);
});

test('truncated, adopted, or ambiguous parents do not produce inferred forks', () => {
  const first = origin('first', null, 1), second = origin('second', null, 2);
  second.contentGroups[0].teams[0].roomId = 'origin-first';
  const nodes = [team('truncated', 'unknown', 'outside-window', 4, { parentRoomId: 'origin-first' }),
    team('adopted', 'other', null, 5, { parentRoomId: 'origin-first', adoptedExisting: true }),
    team('ambiguous', 'first', null, 6, { parentRoomId: 'origin-first' })];
  const checkpoints = [{ id: 'old', parentBaselineId: 'base-first' }, { id: 'stale', parentBaselineId: 'base-first', parentHeadId: 'outside-window' }];
  const rows = build([first, second], branch(nodes), checkpoints, { scope });
  for (const item of rows) assert.deepEqual(item.parents, []);
});

test('cycles in partial snapshots retain every row and only draw parents below children', () => {
  const releases = [origin('a', 'b', 1, { isHead: true }), origin('b', 'a', 2)];
  const nodes = [team('x', 'x', 'y', 3), team('y', 'y', 'x', 4)];
  const rows = build(releases, branch(nodes), [], { scope });
  assert.equal(rows.length, 4);
  rows.forEach((item, index) => item.parents.forEach(edge => assert.ok(rows.findIndex(candidate => candidate.key === edge.key) > index)));
});

test('opposite-order linked histories do not contract into a cycle', () => {
  const releases = [origin('new', 'old', 5, { isHead: true }), origin('old', null, 1)];
  const oldTeam = team('old-team', 'new', null, 3, { link: { linked: target('new') } });
  const newTeam = team('new-team', 'old', 'old-team', 4, { link: { linked: target('old') } });
  const rows = build(releases, branch([newTeam, oldTeam]), [], { scope });
  assert.equal(rows.length, 3);
  assert.equal(rows.filter(item => item.team && item.origin).length, 1);
  rows.forEach((item, index) => item.parents.forEach(edge => assert.ok(rows.findIndex(candidate => candidate.key === edge.key) > index)));
});
