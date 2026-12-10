/* Display model for the two StatDescription release history lanes. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SDReleaseBrowserGraph = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';

  function inScope(record, scope) {
    return !!record && ['game', 'branchId', 'language', 'logicalKey', 'accountId'].every(field =>
      scope[field] == null || record[field] == null || record[field] === scope[field]);
  }

  function instant(value) {
    const ms = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }

  function matchesAssignment(assignment, target) {
    return assignment.groupId === target.groupId && (!assignment.roomId || assignment.roomId === target.roomId)
      && (!assignment.baselineId || assignment.baselineId === target.baselineId) && (!assignment.zipHash || assignment.zipHash === target.zipHash);
  }

  function hasPath(rows, from, to) {
    const pending = [from], visited = new Set();
    while (pending.length) {
      const key = pending.pop();
      if (key === to) return true;
      if (!visited.has(key)) {
        visited.add(key);
        for (const edge of rows.get(key).parents) pending.push(edge.key);
      }
    }
    return false;
  }

  function newestFirst(rows) {
    const childCount = new Map(Array.from(rows.keys(), key => [key, 0]));
    for (const row of rows.values()) {
      for (const edge of row.parents) childCount.set(edge.key, childCount.get(edge.key) + 1);
    }
    const date = row => Math.max(instant(row.origin?.createdAt), instant(row.origin?.promotedAt), instant(row.team?.createdAt));
    const compare = (a, b) => date(b) - date(a) || a.key.localeCompare(b.key);
    const ready = [...rows.values()].filter(row => !childCount.get(row.key)).sort(compare);
    const ordered = [];
    while (ready.length) {
      const row = ready.shift();
      ordered.push(row);
      for (const edge of row.parents) {
        const left = childCount.get(edge.key) - 1;
        childCount.set(edge.key, left);
        if (!left) {
          ready.push(rows.get(edge.key));
          ready.sort(compare);
        }
      }
    }
    return ordered;
  }

  function build(versions = [], branch = null, checkpoints = [], options = {}) {
    const scope = options.scope || branch || {};
    if (!inScope(branch, scope)) branch = null;
    const rows = new Map(), assignments = new Map();
    const catalog = new Map((versions || []).filter(version => version.id && inScope(version, scope)).map(version => [version.id, version]));
    const hidden = new Map((options.hiddenWithdrawn || []).filter(version => version.id && version.status === 'withdrawn' && inScope(version, scope))
      .map(version => [version.id, version]));
    const originById = id => catalog.get(id) || hidden.get(id);
    const current = inScope(branch?.origin, scope) ? branch.origin : null;
    const promoted = new Set();
    const headId = options.headVersionId === undefined ? [...catalog.values()].find(version => version.isHead)?.id : options.headVersionId;
    for (let entry = originById(headId); entry && !promoted.has(entry.id); entry = originById(entry.parentVersionId)) promoted.add(entry.id);

    function insert(key, origin, team) {
      const row = { key, origin, team, parents: [], originParentKey: null, teamParentKey: null,
        originAssignment: null, originAssignmentOnly: false, promoted: false };
      rows.set(key, row);
      return row;
    }

    function indexAssignment(id, assignment) {
      if (!assignments.has(id)) assignments.set(id, []);
      assignments.get(id).push(assignment);
    }
    for (const version of catalog.values()) {
      const row = insert('origin:' + version.id, version, null);
      row.promoted = promoted.has(version.id) || !!version.promotedAt;
      for (const group of version.contentGroups || []) {
        if (group.contentMode !== 'statdescription' || group.logicalKey !== (scope.logicalKey || 'statdescription')) continue;
        const asset = group.assets?.find(item => item.role === 'source');
        for (const team of group.teams || []) {
          if (!inScope(team, scope)) continue;
          indexAssignment(version.id, { groupId: group.id, roomId: team.roomId, baselineId: asset?.descriptor?.baselineId, zipHash: asset?.descriptor?.zipHash });
        }
      }
    }
    const currentVersion = originById(current?.versionId);
    const mayShowCurrent = currentVersion
      ? (currentVersion.status == null || currentVersion.status === 'published') && (!Array.isArray(currentVersion.contentGroups)
        || assignments.get(current.versionId)?.some(assignment => matchesAssignment(assignment, current)))
      : options.allowAssignmentOnly !== false;
    if (current?.versionId && mayShowCurrent) {
      const key = 'origin:' + current.versionId;
      const row = rows.get(key) || insert(key, { ...current, id: current.versionId }, null);
      row.originAssignmentOnly = !currentVersion;
      row.originAssignment = current;
      if (row.originAssignmentOnly) row.promoted = true;
      indexAssignment(current.versionId, current);
    }
    const accepted = new Map();
    for (const node of [...(branch?.history || []), branch?.head]) {
      if (node?.id && inScope(node, scope)) accepted.set(node.id, node);
    }
    for (const node of accepted.values()) insert('team:' + node.id, null, { ...node, type: 'team' });
    for (const checkpoint of checkpoints || []) {
      if (!checkpoint.id || !inScope(checkpoint, scope)) continue;
      if (checkpoint.baselineId && checkpoint.baselineId === branch?.head?.baselineId) continue;
      insert('pending:' + checkpoint.id, null, { ...checkpoint, type: 'pending' });
    }

    function connect(row, key, kind, parentLane) {
      if (rows.has(key) && !hasPath(rows, key, row.key)) row.parents.push({ key, kind, parentLane });
    }
    function originParent(origin) {
      let id = origin.parentVersionId;
      // A withdrawn pin retains its exact predecessor. The Origin rail
      // connects through withdrawn ancestors regardless of their visibility.
      if (origin.status === 'withdrawn') return id;
      const visited = new Set([origin.id]);
      while (originById(id)?.status === 'withdrawn') {
        if (visited.has(id)) return null;
        visited.add(id);
        id = originById(id).parentVersionId;
      }
      return visited.has(id) ? null : id;
    }
    function originWithRoom(roomId) {
      const matches = [...assignments].filter(([, list]) => list.some(assignment => assignment.roomId === roomId));
      return matches.length === 1 ? 'origin:' + matches[0][0] : null;
    }
    function queuedParent(row) {
      const node = row.team;
      const references = [
        [node.parentHeadId, 'team:', 'team'], [node.parentCheckpointId, 'pending:', 'team'],
        [node.parentOriginVersionId, 'origin:', 'origin'],
      ].filter(([id]) => id);
      if (references.length) {
        for (const [id, prefix, lane] of references) {
          if (rows.has(prefix + id)) { connect(row, prefix + id, 'team', lane); break; }
        }
        return;
      }
      // Older checkpoints only captured a baseline. More than one workspace
      // can share it; show the relationship only if the owner is unambiguous.
      if (!node.parentBaselineId) return;
      const matches = [...rows.values()].filter(candidate => candidate !== row && (candidate.team?.baselineId === node.parentBaselineId
        || assignments.get(candidate.origin?.id)?.some(assignment => assignment.baselineId === node.parentBaselineId)));
      if (matches.length === 1) connect(row, matches[0].key, 'team', matches[0].team ? 'team' : 'origin');
    }
    for (const row of rows.values()) {
      const { origin, team } = row;
      if (origin?.parentVersionId) {
        const id = originParent(origin);
        if (id) connect(row, 'origin:' + id, 'origin', 'origin');
      }
      if (!team || team.adoptExisting || team.adoptedExisting) continue;
      if (team.type === 'pending') queuedParent(row);
      else if (team.parentId) connect(row, 'team:' + team.parentId, 'team', 'team');
      else if (team.parentRoomId) connect(row, originWithRoom(team.parentRoomId), 'team', 'origin');
    }

    // A selected link identifies the scoped assignment. Publication alone can
    // produce a link before promotion; both conditions are needed for a junction.
    for (const node of accepted.values()) {
      const isHead = branch.head?.id === node.id;
      const link = node.link || (isHead && branch.link);
      const linked = link ? link.linked : isHead && branch.linked;
      if (!linked?.groupId || !inScope(linked, scope) || link?.mode === 'detached' || link?.requiresChoice
        || (link?.entryId && link.entryId !== node.id)) continue;
      const origin = rows.get('origin:' + linked.versionId), team = rows.get('team:' + node.id);
      if (!origin?.promoted || origin.team || origin.origin.status && origin.origin.status !== 'published') continue;
      if (!node.zipHash || node.zipHash !== linked.zipHash || !node.baselineId || node.baselineId !== linked.baselineId) continue;
      const evidence = assignments.get(linked.versionId) || [];
      const matches = evidence.some(assignment => matchesAssignment(assignment, linked));
      if (!matches && (evidence.length || Array.isArray(origin.origin.contentGroups))) continue;
      // Contracting related nodes would fold the branch back on its own
      // predecessor. Retain both entries if historical links contradict ancestry.
      if (hasPath(rows, team.key, origin.key) || hasPath(rows, origin.key, team.key)) continue;
      origin.team = team.team;
      origin.originAssignment = linked;
      origin.parents.push(...team.parents);
      rows.delete(team.key);
      for (const item of rows.values()) {
        for (const edge of item.parents) if (edge.key === team.key) edge.key = origin.key;
      }
    }
    for (const row of rows.values()) {
      row.originParentKey = row.parents.find(edge => edge.kind === 'origin')?.key || null;
      row.teamParentKey = row.parents.find(edge => edge.kind === 'team')?.key || null;
    }
    return newestFirst(rows);
  }

  return { build };
});
