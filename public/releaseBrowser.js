/* Vue adapter for the release chooser. Graph edges follow their measured row headers. */
(function (root) {
  'use strict';

  const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const icon = (name, label) => ({ icon: name, label });
  const nodeLane = row => row.origin?.status === 'withdrawn' ? 'withdrawn' : row.origin ? 'origin' : 'team';

  function successor(row, rows, previous) {
    if (!row) return null;
    const same = rows.find(item => item.key === row.key || (row.team && item.team?.id === row.team.id));
    if (same || row.team?.type !== 'pending' || !row.team.baselineId || !row.team.zipHash) return same;
    // An acknowledged checkpoint gets a server entry ID. A pre-existing duplicate
    // is a different workspace and must not take over the user's selection.
    const accepted = rows.filter(item => item.team?.type === 'team' && item.team.baselineId === row.team.baselineId
      && item.team.zipHash === row.team.zipHash && !previous.some(old => old.team?.id === item.team.id));
    return accepted.length === 1 ? accepted[0] : null;
  }

  function edgePath(from, to, bypass) {
    if (from.x === to.x && !bypass) return `M ${from.x} ${from.y} V ${to.y}`;
    const bend = Math.sign(to.y - from.y) * Math.min(20, Math.abs(to.y - from.y) / 3);
    const rail = from.x + (bypass ? 6 : 0);
    const start = `M ${from.x} ${from.y}`;
    const leave = bypass ? ` Q ${rail} ${from.y} ${rail} ${from.y + bend}` : '';
    return start + leave + ` V ${to.y - bend} Q ${rail} ${to.y} ${to.x} ${to.y}`;
  }

  function geometry(graph, rows, withdrawnWidth = 0) {
    const top = graph.getBoundingClientRect().top + graph.clientTop;
    const laneX = { withdrawn: 12, origin: 12 + withdrawnWidth, team: 32 + withdrawnWidth };
    const points = new Map(), paths = [], dots = [];
    for (const element of graph.querySelectorAll('[data-release-key]')) {
      const anchor = element.querySelector('[data-release-anchor]');
      if (!anchor) continue;
      const { top: anchorTop, height } = anchor.getBoundingClientRect();
      if (height) points.set(element.dataset.releaseKey, { y: anchorTop + height / 2 - top });
    }
    for (const row of rows) {
      const point = points.get(row.key);
      if (!point) continue;
      const kind = nodeLane(row);
      Object.assign(point, { key: row.key, x: laneX[kind], kind, joined: !!(row.origin && row.team), pending: row.team?.type === 'pending' });
      dots.push(point);
    }
    for (const row of rows) {
      const from = points.get(row.key);
      if (!from) continue;
      for (const parent of row.parents) {
        const to = points.get(parent.key);
        if (!to) continue;
        const kind = from.kind === 'withdrawn' ? 'withdrawn' : parent.kind;
        const bypass = dots.some(dot => dot.kind === kind && dot.y > Math.min(from.y, to.y) && dot.y < Math.max(from.y, to.y));
        let d;
        if (kind === 'team' && from.kind !== 'team' && to.kind !== 'team') {
          // A single Team import caught up by Origin still has a visible fork
          // and junction, even when neither pin sits on the Team rail.
          const rail = laneX.team + (bypass ? 6 : 0);
          const bend = Math.sign(to.y - from.y) * Math.min(20, Math.abs(to.y - from.y) / 3);
          d = `M ${from.x} ${from.y} Q ${rail} ${from.y} ${rail} ${from.y + bend} V ${to.y - bend} Q ${rail} ${to.y} ${to.x} ${to.y}`;
        } else {
          // Follow the Team rail up to a junction with a newer Origin.
          d = kind === 'team' && from.kind !== 'team' ? edgePath(to, from, bypass) : edgePath(from, to, bypass);
        }
        paths.push({ key: JSON.stringify([row.key, kind, parent.key]), kind,
          pending: kind === 'withdrawn' || from.pending || (kind === 'origin' && !row.promoted), d });
      }
    }
    return { dots, paths };
  }

  const ReleaseIcon = {
    props: { name: { type: String, required: true } },
    template: '<svg class="releaseIcon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><use :href="\'vendor/release-icons.svg#\' + name"></use></svg>',
  };

  const ReleaseTeamName = {
    components: { ReleaseIcon },
    props: { node: Object, name: String, heading: Boolean, disabled: Boolean, rename: Function },
    data: () => ({ editing: false, saving: false, draft: '', error: '', nameRevision: 0 }),
    methods: {
      start() {
        this.draft = this.name;
        this.nameRevision = this.node.nameRevision;
        this.error = '';
        this.editing = true;
        this.$nextTick(() => {
          this.$refs.input?.focus();
          this.$refs.input?.select();
        });
      },
      finish() {
        if (this.saving) return;
        this.editing = false;
        this.$nextTick(() => this.$refs.pencil?.focus({ preventScroll: true }));
      },
      async save() {
        if (this.saving || this.disabled) return;
        const name = this.draft.trim();
        if (name === this.name && this.nameRevision === this.node.nameRevision) return this.finish();
        this.saving = true;
        try {
          await this.rename(this.node.id, name, this.nameRevision);
          this.saving = false;
          this.finish();
        } catch (error) {
          this.saving = false;
          this.error = error.message || String(error);
          this.$nextTick(() => this.$refs.input?.focus({ preventScroll: true }));
        }
      },
    },
    template: `
      <div v-if="!editing" class="releaseNameLine">
        <component :is="heading ? 'h3' : 'strong'">{{ heading ? 'Team · ' : '' }}{{ name }}</component>
        <button v-if="node.type === 'team' && Number.isInteger(node.nameRevision)" type="button" ref="pencil"
          class="releaseRename" :disabled="disabled" :aria-label="'Rename team version ' + name" title="Rename team version"
          @click.stop="start"><release-icon name="pencil"></release-icon></button>
      </div>
      <form v-else class="releaseNameEditor" @click.stop @submit.prevent="save" @keydown.esc.stop.prevent="finish">
        <div class="releaseNameLine">
          <input ref="input" v-model="draft" type="text" maxlength="120" aria-label="Team version name" :readonly="saving">
          <button type="submit" :disabled="saving || disabled">Save</button>
          <button type="button" :disabled="saving" @click="finish">Cancel</button>
        </div>
        <small v-if="error" class="releaseNameError" role="alert">{{ error }}</small>
      </form>`,
  };

  const mixin = {
    components: {
      ReleaseIcon,
      ReleaseTeamName,
    },
    directives: {
      releaseGraph: {
        mounted(element, { instance }) {
          const observer = new ResizeObserver(() => instance.releaseQueueMeasure());
          observer.observe(element);
          element._releaseObserver = observer;
          instance.releaseQueueMeasure();
        },
        unmounted(element) { element._releaseObserver?.disconnect(); },
      },
    },
    data: () => ({ releaseLocalSelection: '', releaseGeometry: { paths: [], dots: [] } }),
    computed: {
      releaseRows() {
        const team = this.sdTeamBranchVisible;
        const fallbackId = team && this.sdTeamBranch?.origin?.versionId;
        const allowAssignmentOnly = !this.managedBranch && !this.managedVersions.some(version => version.id === fallbackId);
        const hiddenWithdrawn = this.managedCatalogAccess && !this.managedShowWithdrawn
          ? this.managedVersions.filter(version => version.status === 'withdrawn') : [];
        return root.SDReleaseBrowserGraph.build(this.managedVisibleVersions, team ? this.sdTeamBranch : null,
          team ? this.sdTeamCheckpoints : [], { scope: this.sdTeamScope, headVersionId: this.managedBranch?.headVersionId, allowAssignmentOnly, hiddenWithdrawn });
      },
      releaseWithdrawnWidth() { return this.managedShowWithdrawn ? 20 : 0; },
      releaseDisplay() {
        const display = {};
        for (const row of this.releaseRows) display[row.key] = {
          name: this.releaseName(row), timing: this.releaseTiming(row), lane: nodeLane(row),
          branchState: this.releaseBranchState(row), versionState: this.releaseVersionState(row),
        };
        return display;
      },
      releaseToggleBusy() { return this.managedVersionBusy || this.sdTeamBusy || this.ctBusy; },
      releaseExpandedKey() {
        const id = this.selectedManagedVersionId;
        if (id) return this.releaseRows.find(row => row.origin?.id === id)?.key || '';
        return this.releaseLocalSelection;
      },
    },
    watch: {
      sdTeamScopeKey() {
        this.releaseLocalSelection = '';
        if (this.selectedManagedVersionId) this.releaseClearOrigin();
      },
      releaseExpandedKey() { this.$nextTick(this.releaseQueueMeasure); },
      releaseRows(rows, oldRows) {
        const focused = root.document?.activeElement;
        const detail = focused?.closest('.releaseDetailRow');
        const header = detail?.previousElementSibling || focused?.closest('[data-release-key]');
        const oldKey = header?.dataset.releaseKey;
        const nextFocus = successor(oldRows.find(row => row.key === oldKey), rows, oldRows);
        if (nextFocus && (nextFocus.key !== oldKey || detail)) this.$nextTick(() => {
          if (focused.isConnected || root.document.activeElement !== root.document.body) return;
          const elements = this.$refs.releaseGraph?.querySelectorAll('[data-release-key]') || [];
          const header = Array.from(elements).find(item => item.dataset.releaseKey === nextFocus.key);
          const actions = detail && header?.nextElementSibling?.matches('.releaseDetailRow')
            ? Array.from(header.nextElementSibling.querySelectorAll('button:not(:disabled)')) : [];
          const action = actions.find(button => focused.tagName === 'BUTTON' && button.textContent.trim() === focused.textContent.trim());
          (action || header?.querySelector('button[aria-expanded]'))?.focus({ preventScroll: true });
        });
        const selected = successor(oldRows.find(row => row.key === this.releaseLocalSelection), rows, oldRows);
        this.releaseLocalSelection = selected?.key || '';
        if (!this.selectedManagedVersionId && selected?.origin && !selected.originAssignmentOnly) {
          this.releaseLocalSelection = '';
          this.managedReadDetails(selected.origin.id);
        } else if (this.selectedManagedVersionId && oldRows.some(row => row.origin?.id === this.selectedManagedVersionId)
          && !rows.some(row => row.origin?.id === this.selectedManagedVersionId)) this.releaseClearOrigin();
        this.$nextTick(this.releaseQueueMeasure);
      },
    },
    beforeUnmount() { if (this._releaseFrame) root.cancelAnimationFrame(this._releaseFrame); },
    methods: {
      releaseQueueMeasure() {
        if (this._releaseFrame || !this.$refs.releaseGraph) return;
        this._releaseFrame = root.requestAnimationFrame(() => {
          this._releaseFrame = 0;
          if (this.$refs.releaseGraph) this.releaseGeometry = geometry(this.$refs.releaseGraph, this.releaseRows, this.releaseWithdrawnWidth);
        });
      },
      releaseClearOrigin() {
        this.closeManagedPresence();
        this.selectedManagedVersionId = '';
        this.managedVersionDetails = null;
        this.managedDetailsLoaded = this.managedDetailsLoading = false;
        this._managedDetailPending = null;
        this._managedDetailRun = (this._managedDetailRun || 0) + 1;
      },
      releaseToggle(row) {
        if (this.releaseToggleBusy) return;
        if (this.releaseExpandedKey === row.key) {
          this.releaseLocalSelection = '';
          this.releaseClearOrigin();
        } else if (row.origin && !row.originAssignmentOnly) {
          this.releaseLocalSelection = '';
          return this.managedReadDetails(row.origin.id);
        } else {
          this.releaseClearOrigin();
          this.releaseLocalSelection = row.key;
        }
      },
      releaseName(row) { return row.origin?.name || this.sdTeamNodeName(row.team); },
      releaseTeamParentName(row) {
        const edge = row.parents.find(parent => parent.kind === 'team');
        const parent = edge && this.releaseRows.find(candidate => candidate.key === edge.key);
        if (parent) return edge.parentLane === 'team' && parent.team ? this.sdTeamNodeName(parent.team) : this.releaseName(parent);
        const node = row.team;
        if (node.adoptedExisting || node.adoptExisting) return 'Independent import';
        if (node.parentId || node.parentHeadId) return 'Team entry ' + (node.parentId || node.parentHeadId);
        if (node.parentOriginVersionId) return 'Origin release ' + node.parentOriginVersionId;
        if (node.parentCheckpointId) return 'Queued import ' + node.parentCheckpointId;
        if (node.parentRoomId) return 'Workspace ' + node.parentRoomId;
        return node.parentBaselineId || '';
      },
      releaseBranchState(row) {
        const originHead = row.origin && this.managedVersionIsHead(row.origin);
        const teamHead = !!row.team && row.team.id === this.sdTeamBranch?.head?.id;
        if (originHead || teamHead) return icon('line-dot-top-vertical', (originHead && teamHead ? 'Origin and Team' : originHead ? 'Origin' : 'Team') + ' HEAD');
        if (row.team?.type === 'pending') return icon('cloud-upload', 'Queued Team import');
        if (row.origin && !row.originAssignmentOnly && !row.promoted && this.managedPromotionCandidate(row.origin)) return icon('git-pull-request-draft', 'Awaiting promotion');
        return null;
      },
      releaseVersionState(row) {
        if (row.origin?.status === 'withdrawn') return icon('archive', 'Withdrawn');
        if (row.origin?.status === 'draft') return icon('file-pen-line', 'Draft');
        if (row.origin && (row.originAssignmentOnly ? row.originAssignment?.ended : this.managedVersionEnded(row.origin))) {
          return { ...icon('folder-lock', 'Ended'), ended: true };
        }
        if (row.team?.type === 'pending') {
          const blocked = this.sdTeamDuplicateVersion?.baselineId === row.team.baselineId
            || this.sdTeamSyncConflict && row.team.id === this.sdTeamCheckpoints[0]?.id;
          return blocked ? icon('cloud-off', 'Team sync blocked') : icon('hard-drive', 'On this device · awaiting team sync');
        }
        return icon('folder-open', 'Open');
      },
      releaseTiming(row) {
        if (row.origin) {
          const instant = row.origin.deadlineAt;
          if (!instant || !Number.isFinite(Date.parse(instant))) return null;
          return { instant, text: this.managedReminder(instant), title: this.managedDeadlineTooltip(instant) };
        }
        const date = this.sdTeamNodeDates(row.team).at(-1);
        if (!date) return null;
        const label = date.label === 'Last edited' ? 'Edited' : 'Imported';
        return { text: label + ' ' + shortDate.format(new Date(date.instant)), title: date.label + ' ' + this.managedTimestampTooltip(date.instant), instant: date.instant };
      },
    },
  };

  if (typeof module === 'object' && module.exports) module.exports = { mixin, geometry, successor };
  else root.SDReleaseBrowser = { mixin };
})(typeof window === 'object' ? window : globalThis);
