const assert = require('node:assert/strict');
const test = require('node:test');
const { geometry, successor, mixin } = require('../public/releaseBrowser.js');

test('a single Team import caught by Origin still draws the right rail between their common endpoints', () => {
  const rows = [
    { key: 'junction', origin: {}, team: {}, promoted: true,
      parents: [{ key: 'fork', kind: 'origin' }, { key: 'fork', kind: 'team' }] },
    { key: 'fork', origin: {}, parents: [] },
  ];
  let expansion = 0;
  const graph = {
    clientTop: 0,
    getBoundingClientRect: () => ({ top: 60 }),
    querySelectorAll: () => rows.map((row, index) => ({
      dataset: { releaseKey: row.key },
      querySelector: () => ({ getBoundingClientRect: () => ({ top: 80 + index * (40 + expansion), height: 20 }) }),
    })),
  };
  const collapsed = geometry(graph, rows);
  assert.deepEqual(collapsed.paths.map(path => path.kind), ['origin', 'team']);
  assert.equal(collapsed.paths[0].d, 'M 12 30 V 70');
  assert.match(collapsed.paths[1].d, /^M 12 30 Q 32 30 .*Q 32 70 12 70$/);
  assert.equal(collapsed.dots[0].joined, true);
  expansion = 180;
  assert.match(geometry(graph, rows).paths[1].d, /Q 32 250 12 250$/);
});

test('withdrawn pins and edges share the far-left rail while the primary Origin edge is vertical', () => {
  const rows = [
    { key: 'head', origin: {}, promoted: true, parents: [{ key: 'first', kind: 'origin' }] },
    { key: 'withdrawn', origin: { status: 'withdrawn' }, promoted: true, parents: [{ key: 'first', kind: 'origin' }] },
    { key: 'first', origin: {}, parents: [] },
  ];
  const graph = {
    clientTop: 0,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => rows.map((row, index) => ({
      dataset: { releaseKey: row.key },
      querySelector: () => ({ getBoundingClientRect: () => ({ top: 20 + index * 40, height: 20 }) }),
    })),
  };
  const { dots, paths } = geometry(graph, rows, 20);
  assert.deepEqual(dots.map(({ kind, x }) => [kind, x]), [['origin', 32], ['withdrawn', 12], ['origin', 32]]);
  assert.equal(paths[0].d, 'M 32 30 V 110');
  assert.equal(paths[0].pending, false);
  assert.equal(paths[1].kind, 'withdrawn');
  assert.equal(paths[1].pending, true);
  assert.match(paths[1].d, /^M 12 70 V .* Q 12 110 32 110$/);
});

test('selection follows a queued import through acknowledgement without selecting an old duplicate', () => {
  const pending = { key: 'pending:local', team: { id: 'local', type: 'pending', baselineId: 'b', zipHash: 'z' } };
  const joined = { key: 'origin:release', origin: {}, team: { id: 'accepted', type: 'team', baselineId: 'b', zipHash: 'z' } };
  assert.equal(successor(pending, [joined], [pending]), joined);
  assert.equal(successor(pending, [joined], [joined, pending]), null);
  assert.equal(successor(pending, [{ ...joined, team: { ...joined.team, zipHash: 'other' } }], [pending]), null);
});

test('the summary names each branch that holds HEAD and retains an Origin deadline at a junction', () => {
  const vm = { sdTeamBranch: { head: { id: 'current' } }, managedVersionIsHead: version => version.isHead,
    managedReminder: () => '1 day until import deadline', managedDeadlineTooltip: () => 'Full deadline' };
  const { releaseTiming, releaseBranchState } = mixin.methods;
  const row = { origin: { isHead: true, deadlineAt: '2026-12-11T00:00:00Z' }, team: { id: 'current' } };
  assert.equal(releaseBranchState.call(vm, row).label, 'Origin and Team HEAD');
  row.origin.isHead = false;
  assert.equal(releaseBranchState.call(vm, row).label, 'Team HEAD');
  assert.equal(releaseTiming.call(vm, row).text, '1 day until import deadline');
  delete row.origin.deadlineAt;
  assert.equal(releaseTiming.call(vm, row), null);
});
