/* Translation collaboration views. Mutations and session lifecycle live in the integration mixin. */
(() => {
  const emptyState = () => ({ status: 'local', error: '', roomId: '', sourceHash: '', peers: [], conflicts: [], pendingCount: 0, connected: false, disconnected: false, hashing: false });
  const colors = ['#17743b', '#3458b3', '#96408c', '#996015', '#087782', '#ac3f42'];
  const text = value => String(value ?? '');
  const decode = value => text(value).replaceAll('\\n', '\n');
  const encode = value => text(value).replace(/\r\n?/g, '\n').replaceAll('\n', '\\n');
  const lines = state => Array.isArray(state?.translations) ? state.translations : [];
  const fingerprint = conflict => conflict ? JSON.stringify([conflict.id, conflict.base, conflict.yours, conflict.shared, conflict.indexes, conflict.metadata]) : '';
  function peerColor(peer) {
    if (/^#[0-9a-f]{6}$/i.test(peer?.color || '')) return peer.color;
    const id = text(peer?.userId || peer?.name || peer?.sessionId);
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    return colors[hash % colors.length];
  }
  function conflictDraft(conflict) {
    const base = lines(conflict?.base), yours = lines(conflict?.yours), shared = lines(conflict?.shared);
    const indexes = Array.isArray(conflict?.indexes) ? conflict.indexes : [];
    return Array.from({ length: Math.max(yours.length, shared.length) }, (_, index) => {
      if (indexes.includes(index)) return decode(yours[index]);
      if (yours[index] === shared[index] || shared[index] === base[index]) return decode(yours[index]);
      return decode(shared[index]);
    });
  }
  const originLabels = { save: 'Save', edit: 'Save', seed: 'Initial shared workspace', baseline: 'Initial shared workspace', imported_baseline: 'Original imported version', merge: 'Automatic merge', auto_merge: 'Automatic merge', conflict_resolution: 'Conflict resolved', history_restore: 'History restore', restore: 'History restore', import: 'Import translated', import_translated: 'Import translated', review: 'Confirmed unchanged', confirm: 'Confirmed unchanged', confirm_unchanged: 'Confirmed unchanged', consistency: 'Compare & resolve', consistency_resolution: 'Compare & resolve', repair_placeholder: 'Corrected saved status', repair_source_carry: 'Corrected inherited saved status', delete_staged: 'Deleted staged translation' };
  const mixin = {
    data() { return {
      collaborationState: emptyState(), collaborationNotice: '',
      collaborationConflictVisible: false, collaborationConflictId: '', collaborationConflictDraft: [],
      collaborationConflictChoices: {}, collaborationConflictEdited: {}, collaborationConflictMetadataDraft: {}, collaborationConflictMetadataChoices: {}, collaborationConflictBusy: false, collaborationConflictError: '', collaborationConflictNotice: '',
      collaborationHistoryVisible: false, collaborationHistoryFilepath: '', collaborationHistoryItems: [],
      collaborationHistoryCursor: null, collaborationHistoryLoading: false, collaborationHistoryDetailLoading: false,
      collaborationHistoryError: '', collaborationHistoryNotice: '', collaborationHistoryEvent: null,
      collaborationHistoryRestoreVersion: '', collaborationHistoryRestoring: false,
    }; },
    computed: {
      editorDroppedChoices() {
        const filepath = this.editorCurrentEditingDesc?.filepath;
        if (!filepath || this.ctActive) return [];
        return window.WorkspaceState.droppedCandidatesForFile?.(this.localDescs, filepath, this.lang)
          || [window.WorkspaceState.droppedForFile(this.localDescs, filepath, this.lang)].filter(Boolean);
      },
      editorDroppedChoiceKey() { return this.droppedChoiceKey(this.editorDroppedCandidate); },
      collaborationConflicts() { return this.collaborationState.conflicts || []; },
      collaborationDroppedReviewPaths() {
        const state = this.collaborationState, workspace = this.localDescs || {};
        const source = this.sourceIdentity || workspace.sourceHash || '';
        const account = String(this.cloudUser?.id || '');
        const paths = new Set();
        if (source && workspace.sourceHash === source && (!workspace.game || workspace.game === this.gameVersion)
          && String(workspace.collaborationAccountId || '') === account) {
          for (const [filepath, conflict] of Object.entries(workspace.droppedConflicts?.[this.lang] || {})) {
            if (conflict.targetSourceHash === source) paths.add(filepath);
          }
        }
        const identity = state.identity;
        if (source && identity?.sourceHash === source && identity.game === this.gameVersion && identity.language === this.lang
          && String(identity.accountId || '') === account) {
          for (const filepath of state.droppedReviewPaths || []) if (typeof filepath === 'string') paths.add(filepath);
          for (const [filepath, conflict] of Object.entries(state.droppedConflicts || {})) {
            if (conflict.targetSourceHash === source) paths.add(filepath);
          }
        }
        // Presence also updates collaborationState on file selection and claim.
        // Only check membership for actual conflicts in this scope.
        if (!paths.size) return [];
        if (this.getDescByFilepath) return [...paths].filter(filepath => this.getDescByFilepath(filepath)).sort();
        const currentPaths = new Set((this.descs || []).map(desc => desc.filepath));
        return [...paths].filter(filepath => currentPaths.has(filepath)).sort();
      },
      collaborationDroppedReviewWarning() {
        return !!this.collaborationDroppedReviewPaths.length && (!this.collaborationState.error
          || /^Conflicting dropped copies need review/.test(this.collaborationState.error));
      },
      collaborationUnloadedDroppedConflicts() {
        if (!this.selectedFileFilters?.includes('droppedConflict') || !this.collaborationDroppedReviewPaths.length) return [];
        const loaded = new Set((this.descs || []).map(desc => desc.filepath));
        const search = this.searchText?.toLocaleLowerCase().trim() || '';
        return this.collaborationDroppedReviewPaths.filter(filepath => !loaded.has(filepath)).map(filepath => ({
          ...this.localDescs?.droppedConflicts?.[this.lang]?.[filepath], filepath,
        })).filter(conflict => conflict.yours && conflict.shared && conflict.targetSourceHash === this.sourceIdentity
          && (!search || [conflict.filepath, ...(conflict.yours.snapshot?.english || []), ...(conflict.yours.snapshot?.translations || []),
            ...(conflict.shared.snapshot?.english || []), ...(conflict.shared.snapshot?.translations || [])].join('\n').toLocaleLowerCase().includes(search)));
      },
      collaborationConflict() { return this.collaborationConflicts.find(item => item.id === this.collaborationConflictId) || null; },
      collaborationConflictIndexes() { return [...new Set([...(this.collaborationConflict?.indexes || []), ...Object.keys(this.collaborationConflictEdited).filter(key => this.collaborationConflictEdited[key]).map(Number)])].sort((a, b) => a - b); },
      collaborationConflictMetadata() { return this.collaborationConflict?.metadata || []; },
      collaborationConflictReady() { return !!this.collaborationConflict && this.collaborationConflictIndexes.every(index => !!this.collaborationConflictChoices[index]) && this.collaborationConflictMetadata.every(key => !!this.collaborationConflictMetadataChoices[key]); },
      collaborationPendingCount() { return Number(this.collaborationState.pendingCount ?? this.collaborationState.pending) || 0; },
      collaborationAvailable() { return !!this.collaborationState.roomId; },
      collaborationStatusLabel() {
        const state = this.collaborationState;
        if (this.collaborationConflicts.length) return `${this.collaborationConflicts.length} translation conflict${this.collaborationConflicts.length === 1 ? '' : 's'} to review`;
        if (state.error) return 'Collaboration needs attention';
        if (state.disconnected) return 'Collaboration disconnected · reconnecting automatically';
        return '';
      },
      collaborationNeedsAttention() {
        return !!(this.collaborationState.error || this.collaborationState.disconnected || this.collaborationConflicts.length
          || this.collaborationDroppedReviewPaths.length);
      },
      collaborationWarningMessage() {
        return JSON.stringify([this.collaborationState.error, this.collaborationStatusLabel, this.collaborationNeedsAttention]);
      },
      collaborationConnectionTone() {
        return this.collaborationState.error ? 'error' : this.collaborationNeedsAttention ? 'warning'
          : this.collaborationState.connected ? 'connected' : '';
      },
      collaborationUserNotice() {
        const notice = this.collaborationNotice || '';
        if (['Translation conflict resolved.', 'Marked as reviewed (unchanged).', 'Saved locally · Pending sync', 'Resolution saved locally · Pending sync'].includes(notice)
          || /^Imported \d+ translated files(?:\.| · Pending sync)$/.test(notice)) return '';
        return notice === this.collaborationState.error ? '' : notice;
      },
      collaborationEditorNotice() { return this.collaborationUserNotice; },
      collaborationContext() {
        const state = this.collaborationState, identity = state.identity || {};
        return [identity.accountId || this.cloudUser?.id || '', state.roomId, identity.game || this.gameVersion, identity.sourceHash || state.sourceHash, identity.language || this.lang].join('|');
      },
      collaborationHashing() { return !!(this.importBaselineHashing || this.collaborationState.hashing); },
      collaborationExportHash() { return text(this.importBaseline?.archive?.zipHash || this.sourceIdentity || this.collaborationState.identity?.sourceHash || this.collaborationState.sourceHash); },
      collaborationShortVersion() { return this.collaborationExportHash.slice(0, 12); },
      collaborationEditorPeers() { return this.collaborationPeersFor(this.editorCurrentEditingDesc?.filepath).filter(peer => peer.editing === this.editorCurrentEditingDesc?.filepath); },
      collaborationParticipants() {
        if (!this.collaborationState.connected) return [];
        const participants = new Map();
        for (const peer of this.collaborationState.peers || []) {
          const key = peer.userId ? 'user:' + peer.userId : 'session:' + peer.sessionId;
          const isSelf = peer.sessionId === this.collaborationState.sessionId || (!!peer.userId && peer.userId === this.collaborationState.identity?.accountId);
          const existing = participants.get(key);
          if (existing) { existing.away = existing.away && !!peer.away; existing.isSelf ||= isSelf; existing.sessionCount++; }
          else participants.set(key, { ...peer, key, away: !!peer.away, isSelf, sessionCount: 1 });
        }
        return [...participants.values()].sort((a, b) => Number(b.isSelf) - Number(a.isSelf)
          || this.collaborationPeerName(a).localeCompare(this.collaborationPeerName(b)) || a.key.localeCompare(b.key));
      },
      collaborationCanRetry() { return (this.collaborationAvailable || !!this.collaborationState.identity) && !!(this.collaborationState.disconnected || this.collaborationState.error); },
    },
    watch: {
      collaborationContext() { this.collaborationResetViews(); },
      collaborationConflicts: { deep: true, handler() { this.collaborationRefreshConflict(); } },
      collaborationDroppedReviewPaths(paths, previous) {
        if (this.selectedFileFilters?.includes('droppedConflict') && JSON.stringify(paths) !== JSON.stringify(previous)) this.filterDesc();
      },
    },
    methods: {
      droppedChoiceKey(candidate) { return candidate ? `${window.WorkspaceState.droppedOwnership(candidate)}:${candidate.id}` : ''; },
      droppedOwnershipLabel(candidate) { return window.WorkspaceState.droppedOwnership(candidate) === 'online' ? 'Shared Dropped' : 'Local recovery'; },
      selectEditorDroppedCandidate(choice) {
        if (!this.editorReady || this.editorSaving || this.editorCompareActive || this.entryAlignment) return false;
        const key = typeof choice === 'string' ? choice : this.droppedChoiceKey(choice);
        const candidate = this.editorDroppedChoices.find(item => this.droppedChoiceKey(item) === key);
        if (!candidate) return false;
        this.editorDroppedCandidate = this.toPlainForStorage(candidate);
        this.editorShowEnglishDiff = false;
        return true;
      },
      async useEditorDroppedCandidate() {
        const desc = this.editorCurrentEditingDesc, candidate = this.editorDroppedCandidate;
        if (!desc || !candidate || !this.editorReady || this.editorSaving || this.editorCompareActive || this.entryAlignment) return false;
        const context = this.captureCollaborationContext(), blocks = this.editorBlocks;
        const key = this.droppedChoiceKey(candidate);
        const current = () => this.collaborationContextCurrent(context) && this.editorCurrentEditingDesc === desc
          && this.editorBlocks === blocks && this.droppedChoiceKey(this.editorDroppedCandidate) === key;
        try {
          this.capturedDroppedPromotion(desc.filepath, candidate);
          if (this.editorHaveChanges() && !await this.appConfirm('Replace the text in this editor with the selected recovery copy? Your committed translation stays unchanged until Save.', {
            title: 'Use recovery copy?', confirmLabel: 'Use for editing',
          })) return false;
          if (!current()) return false;
          this.capturedDroppedPromotion(desc.filepath, candidate);
          const translations = candidate.snapshot?.translations;
          if (!Array.isArray(translations)) throw new Error('The selected recovery copy has no preserved translation.');
          const english = desc.translations?.English || [];
          const prepared = Array.from({ length: Math.max(english.length, translations.length) }, (_, index) =>
            this.makeEditorBlock(english[index] || '', translations[index] || '', true));
          this.applyPreparedEditorBlocks(prepared);
          this.editorShowEnglishDiff = true;
          this.refreshEditorDiagnostics(); this.refreshGamePreview();
          this.offerEntryAlignment?.();
          if (this.flushEditorDraft && !await this.flushEditorDraft({ force: true })) return false;
          if (current()) this.prepareEditorEnglishDiff?.();
          return true;
        } catch (error) {
          if (current()) this.collaborationNotice = 'Could not use the recovery copy: ' + error.message;
          return false;
        }
      },
      async collaborationOpenDroppedConflicts() {
        if (this.editorSaving || this.navigationBusy || !this.collaborationDroppedReviewPaths.length) return;
        const scope = () => [this.collaborationContext, this.cloudUser?.id || '', this.gameVersion, this.lang, this.sourceIdentity || ''].join('|');
        const context = scope();
        if (this._pendingSaves?.snapshot().jobs.length && !await this.waitForPendingSaves()) return;
        if (context !== scope()) return;
        if (this.inlineActive) await this.finishInlineSession?.({ promote: true });
        if (this.inlineActive || context !== scope()) return;
        if (this.editorVisible) await this.editorExit();
        if (this.editorVisible || context !== scope()) return;
        clearTimeout(this._fileSearchTimer);
        this._fileSearchTimer = null;
        this._fileSearchComposing = false;
        this.searchText = '';
        this.selectedFileFilters = ['droppedConflict'];
        this.currentPage = 1;
        this.filterDesc();
        await this.$nextTick();
        if (context === scope() && !this.editorVisible) this.$refs.searchInput?.focus();
      },
      collabReceiveState(state) {
        const previous = this.collaborationState;
        const next = { ...emptyState(), ...state, pendingCount: state?.pendingCount ?? state?.pending ?? 0 };
        const sameScope = (previous.roomId === next.roomId || !previous.roomId || !next.roomId)
          && ['accountId', 'game', 'sourceHash', 'language'].every(key => previous.identity?.[key] === next.identity?.[key]);
        if (sameScope) for (const key of ['status', 'error']) if (!Object.prototype.hasOwnProperty.call(state, key)) next[key] = previous[key];
        if (sameScope && previous.error && Object.prototype.hasOwnProperty.call(state, 'error') && !next.error
          && this.collaborationNotice === previous.error) this.collaborationNotice = '';
        // Keep unchanged nested values stable so presence/status updates do not
        // restart conflict watchers or redraw the editor for an identical tick.
        let changed = false;
        for (const key of Object.keys(next)) {
          if (Object.is(next[key], previous[key]) || (next[key] && typeof next[key] === 'object'
            && JSON.stringify(next[key]) === JSON.stringify(previous[key]))) next[key] = previous[key];
          else changed = true;
        }
        if (changed) this.collaborationState = next;
        this.clearDroppedResolutionFailure?.();
      },
      collaborationPeersFor(filepath) {
        if (!filepath || !this.collaborationState.connected) return [];
        return (this.collaborationState.peers || []).filter(peer => peer.sessionId !== this.collaborationState.sessionId && (peer.selected === filepath || peer.editing === filepath));
      },
      collaborationPeerColor(peer) { return peerColor(peer); },
      collaborationPeerName(peer) { return text(peer?.name) || 'Translator'; },
      collaborationParticipantLabel(participant) { return [this.collaborationPeerName(participant), participant.isSelf ? 'You' : '', participant.away ? 'Away' : 'Active'].filter(Boolean).join(' · '); },
      collaborationParticipantInitials(participant) {
        const words = this.collaborationPeerName(participant).trim().split(/\s+/).filter(Boolean);
        const first = word => typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word)][0]?.segment || '' : Array.from(word)[0] || '';
        return [first(words[0] || 'T'), words.length > 1 ? first(words[words.length - 1]) : ''].join('').toLocaleUpperCase();
      },
      collaborationPeerLabel(peer, filepath) { return this.collaborationPeerName(peer) + (peer.editing === filepath ? ' · Editing' : ''); },
      collaborationEditingPeersFor(filepath) { return this.collaborationPeersFor(filepath).filter(peer => peer.editing === filepath); },
      collaborationSelectionLabel(filepath) { return this.collaborationPeersFor(filepath).filter(peer => peer.editing !== filepath).map(peer => this.collaborationPeerName(peer)).join(', '); },
      collaborationEditing(filepath) { return this.collaborationPeersFor(filepath).some(peer => peer.editing === filepath); },
      collaborationCellStyle(filepath) { const peer = this.collaborationPeersFor(filepath)[0]; return peer ? { '--collaboration-color': peerColor(peer) } : {}; },
      collaborationResetViews() {
        this._collaborationConflictRequest = (this._collaborationConflictRequest || 0) + 1;
        this._collaborationRestoreRequest = (this._collaborationRestoreRequest || 0) + 1;
        this.collaborationCloseConflicts(); this.collaborationCloseHistory();
        this.collaborationConflictBusy = false; this.collaborationHistoryRestoring = false;
        this._collaborationDroppedResolutionFailure = null;
        this.collaborationNotice = ''; this.collaborationConflictId = ''; this.collaborationConflictDraft = []; this.collaborationConflictChoices = {};
        this.collaborationConflictEdited = {}; this.collaborationConflictMetadataChoices = {}; this.collaborationConflictMetadataDraft = {};
        this._collaborationConflictDrafts = new Map();
      },
      async collaborationOpenConflicts() {
        if (!this.collaborationConflicts.length) return;
        const context = this.collaborationContext;
        let targetId;
        if ((this.inlineEditor || this.inlineActive) && !this.editorVisible) {
          // The footer receives focus before its click, which can already be
          // finishing the inline row. Finish that write before reopening its
          // durable draft in the full editor for the shared comparison.
          if (this._inlineFinishing && !await this._inlineFinishing) return;
          if (context !== this.collaborationContext || !this.collaborationConflicts.length) return;
          const target = this.collaborationConflicts.find(conflict => conflict.filepath === this.selectedFilepath)
            || this.collaborationConflicts[0];
          targetId = target.id;
          if (!await this.openInlineFullEditor?.(target.filepath)) return;
        }
        if (context !== this.collaborationContext || !this.collaborationConflicts.length) return;
        this._collaborationConflictFocus = document.activeElement;
        this.collaborationConflictVisible = true;
        this.collaborationSelectConflict(this.collaborationConflicts.find(conflict => conflict.id === targetId)?.id
          || this.collaborationConflict?.id || this.collaborationConflicts[0].id);
        await this.$nextTick();
        if (!this.collaborationConflictVisible || context !== this.collaborationContext) return;
        const dialog = this.$refs.collaborationConflictDialog;
        if (dialog && !dialog.open) dialog.showModal();
        this.$refs.collaborationConflictClose?.focus();
      },
      collaborationCloseConflicts() {
        this.collaborationRememberDraft();
        this.collaborationConflictVisible = false;
        this.$refs.collaborationConflictDialog?.close();
        if (this._collaborationConflictFocus?.isConnected) this._collaborationConflictFocus.focus();
      },
      collaborationRememberDraft() {
        if (!this.collaborationConflict || !this._collaborationConflictFingerprint) return;
        (this._collaborationConflictDrafts ||= new Map()).set(this.collaborationConflictId, {
          fingerprint: this._collaborationConflictFingerprint,
          draft: this.collaborationConflictDraft.slice(), choices: { ...this.collaborationConflictChoices }, edited: { ...this.collaborationConflictEdited },
          metadata: { ...this.collaborationConflictMetadataDraft }, metadataChoices: { ...this.collaborationConflictMetadataChoices },
        });
      },
      collaborationSelectConflict(id) {
        if (this.collaborationConflictBusy) return;
        this.collaborationRememberDraft();
        const conflict = this.collaborationConflicts.find(item => item.id === id);
        const cached = this._collaborationConflictDrafts?.get(conflict?.id);
        this.collaborationConflictId = conflict?.id || '';
        this.collaborationConflictDraft = conflictDraft(conflict);
        this.collaborationConflictChoices = {}; this.collaborationConflictEdited = {};
        this.collaborationConflictMetadataChoices = {};
        this.collaborationConflictMetadataDraft = {};
        for (const key of ['needsReview', 'trackedForExport']) {
          const local = !!conflict?.yours?.[key], remote = !!conflict?.shared?.[key], base = !!conflict?.base?.[key];
          this.collaborationConflictMetadataDraft[key] = local === remote || (conflict?.base && remote === base) ? local : remote;
        }
        this.collaborationConflictError = ''; this.collaborationConflictNotice = '';
        this._collaborationConflictFingerprint = fingerprint(conflict);
        this._collaborationConflictSharedRevision = conflict?.shared?.revision;
        if (cached?.fingerprint === this._collaborationConflictFingerprint) {
          this.collaborationConflictDraft = cached.draft.slice(); this.collaborationConflictChoices = { ...cached.choices };
          this.collaborationConflictEdited = { ...cached.edited }; this.collaborationConflictMetadataDraft = { ...cached.metadata };
          this.collaborationConflictMetadataChoices = { ...cached.metadataChoices };
        } else if (cached) {
          // Keep authored proposals, including entries that now merge on the server,
          // but require a fresh confirmation against the newly displayed versions.
          for (let index = 0; index < this.collaborationConflictDraft.length; index++) {
            if (!cached.edited[index] || typeof cached.draft[index] !== 'string') continue;
            this.collaborationConflictDraft[index] = cached.draft[index]; this.collaborationConflictEdited[index] = true;
          }
          this.collaborationConflictNotice = 'The shared version changed. Review these entries again before saving. Your custom result text is retained.';
        }
      },
      collaborationRefreshConflict() {
        const active = new Set(this.collaborationConflicts.map(conflict => conflict.id));
        for (const id of this._collaborationConflictDrafts?.keys() || []) if (!active.has(id)) this._collaborationConflictDrafts.delete(id);
        if (!this.collaborationConflictVisible || this.collaborationConflictBusy) return;
        if (!this.collaborationConflict) {
          if (this.collaborationConflicts.length) this.collaborationSelectConflict(this.collaborationConflicts[0].id);
          else this.collaborationCloseConflicts();
        } else if (fingerprint(this.collaborationConflict) !== this._collaborationConflictFingerprint) {
          this.collaborationSelectConflict(this.collaborationConflictId);
        }
      },
      collaborationConflictText(index, side) {
        if (side === 'base' && !this.collaborationConflict?.base) return 'No shared base yet';
        if (this.collaborationConflict?.[side]?.valuesUnavailable) return 'Original translation unavailable';
        const value = lines(this.collaborationConflict?.[side])[index];
        return value === '' ? '(Empty translation)' : decode(value);
      },
      collaborationConflictEnglish(index) {
        const desc = (this.descs || []).find(item => item.filepath === this.collaborationConflict?.filepath);
        return decode(desc?.translations?.English?.[index]);
      },
      collaborationChooseConflict(index, side) {
        if (this.collaborationConflictBusy || !['yours', 'shared'].includes(side)) return;
        if (this.collaborationConflict?.[side]?.valuesUnavailable) return;
        this.collaborationConflictDraft[index] = decode(lines(this.collaborationConflict?.[side])[index]);
        this.collaborationConflictChoices[index] = side;
        this.collaborationConflictEdited[index] = false;
      },
      collaborationEditConflict(index) { this.collaborationConflictChoices[index] = 'edited'; this.collaborationConflictEdited[index] = true; },
      collaborationMetadataLabel(key) { return key === 'needsReview' ? 'Review required' : 'Tracked for export'; },
      collaborationChooseMetadata(key, side) {
        if (this.collaborationConflictBusy || !this.collaborationConflictMetadata.includes(key) || !['yours', 'shared'].includes(side)) return;
        this.collaborationConflictMetadataDraft[key] = !!this.collaborationConflict[side][key];
        this.collaborationConflictMetadataChoices[key] = side;
      },
      async collaborationSubmitConflict() {
        if (!this.collaborationConflictReady || this.collaborationConflictBusy) return;
        const context = this.collaborationContext, conflict = this.collaborationConflict;
        const sequence = this._collaborationConflictRequest = (this._collaborationConflictRequest || 0) + 1;
        this.collaborationConflictBusy = true; this.collaborationConflictError = '';
        try {
          const translations = this.collaborationConflictDraft.map(encode);
          const resolution = { ...conflict.shared, ...this.collaborationConflictMetadataDraft, translations };
          const result = await this.collabResolve(conflict.id, resolution, { sharedRevision: this._collaborationConflictSharedRevision });
          if (context !== this.collaborationContext || sequence !== this._collaborationConflictRequest) return;
          if (result?.status === 'conflict') this.collaborationConflictNotice = 'The shared version changed. Review the refreshed entries before saving again.';
        } catch (error) {
          if (context === this.collaborationContext && sequence === this._collaborationConflictRequest) this.collaborationConflictError = error.message || 'Could not save this resolution.';
        } finally {
          if (sequence === this._collaborationConflictRequest) {
            this.collaborationConflictBusy = false;
            if (context === this.collaborationContext) this.collaborationRefreshConflict();
          }
        }
      },
      async collaborationRetry() {
        const context = this.collaborationContext;
        try { await this.collabRetry(); }
        catch (error) { if (context === this.collaborationContext && !error?.stale) this.collaborationState = { ...this.collaborationState, error: error.message || 'Could not reconnect.' }; }
      },
      async collaborationOpenHistory(filepath) {
        if (!this.collaborationAvailable || !filepath) return;
        this._collaborationHistoryFocus = document.activeElement;
        const context = this.collaborationContext;
        this.collaborationHistoryVisible = true; this.collaborationHistoryFilepath = filepath;
        this.collaborationHistoryNotice = ''; this.collaborationHistoryError = '';
        await this.$nextTick();
        if (!this.collaborationHistoryVisible || context !== this.collaborationContext) return;
        const dialog = this.$refs.collaborationHistoryDialog;
        if (dialog && !dialog.open) dialog.showModal();
        this.$refs.collaborationHistoryClose?.focus();
        await this.collaborationRefreshHistory();
      },
      collaborationCloseHistory() {
        this._collaborationHistoryRequest = (this._collaborationHistoryRequest || 0) + 1;
        this._collaborationHistoryDetailRequest = (this._collaborationHistoryDetailRequest || 0) + 1;
        this.collaborationHistoryVisible = false; this.collaborationHistoryItems = []; this.collaborationHistoryEvent = null;
        this.collaborationHistoryCursor = null; this.collaborationHistoryRestoreVersion = '';
        this.collaborationHistoryLoading = false; this.collaborationHistoryDetailLoading = false;
        this.collaborationHistoryError = ''; this.collaborationHistoryNotice = '';
        this.$refs.collaborationHistoryDialog?.close();
        if (this._collaborationHistoryFocus?.isConnected) this._collaborationHistoryFocus.focus();
      },
      async collaborationRefreshHistory(append = false) {
        if (!this.collaborationHistoryVisible || !this.collaborationAvailable || (append && !this.collaborationHistoryCursor)) return;
        const context = this.collaborationContext;
        const sequence = this._collaborationHistoryRequest = (this._collaborationHistoryRequest || 0) + 1;
        this.collaborationHistoryLoading = true; this.collaborationHistoryError = '';
        if (!append) {
          this.collaborationHistoryItems = []; this.collaborationHistoryCursor = null; this.collaborationHistoryEvent = null;
          this.collaborationHistoryRestoreVersion = ''; this.collaborationHistoryDetailLoading = false;
          this._collaborationHistoryDetailRequest = (this._collaborationHistoryDetailRequest || 0) + 1;
        }
        try {
          const result = await this.collabLoadHistory(this.collaborationHistoryFilepath, append ? { cursor: this.collaborationHistoryCursor } : {});
          if (!this.collaborationHistoryVisible || context !== this.collaborationContext || sequence !== this._collaborationHistoryRequest) return;
          const items = Array.isArray(result) ? result : result.items || [];
          this.collaborationHistoryItems = append ? [...this.collaborationHistoryItems, ...items] : items;
          this.collaborationHistoryCursor = result.nextCursor ?? result.nextBefore ?? null;
        } catch (error) {
          if (context === this.collaborationContext && sequence === this._collaborationHistoryRequest) this.collaborationHistoryError = error.message || 'Could not load history.';
        } finally {
          if (context === this.collaborationContext && sequence === this._collaborationHistoryRequest) this.collaborationHistoryLoading = false;
        }
      },
      async collaborationSelectHistoryEvent(event) {
        if (this.collaborationHistoryRestoring) return;
        const context = this.collaborationContext;
        const sequence = this._collaborationHistoryDetailRequest = (this._collaborationHistoryDetailRequest || 0) + 1;
        this.collaborationHistoryDetailLoading = true; this.collaborationHistoryError = ''; this.collaborationHistoryNotice = '';
        this.collaborationHistoryEvent = null; this.collaborationHistoryRestoreVersion = '';
        try {
          const result = await this.collabLoadHistoryEntry(event.id);
          if (!this.collaborationHistoryVisible || context !== this.collaborationContext || sequence !== this._collaborationHistoryDetailRequest) return;
          this.collaborationHistoryEvent = result;
          if (this.hydrateSDHistorySource) {
            const current = () => this.collaborationHistoryVisible && context === this.collaborationContext && sequence === this._collaborationHistoryDetailRequest;
            const [before, after, detail] = await Promise.all([
              result.before ? this.hydrateSDHistorySource(result.before, { current }) : null,
              result.after ? this.hydrateSDHistorySource(result.after, { current }) : null,
              this.hydrateSDHistorySource(result, { current }),
            ]);
            if (!current()) return;
            this.collaborationHistoryEvent = { ...detail, before, after };
          }
          await this.$nextTick();
          this.$refs.collaborationHistoryDetail?.scrollIntoView({ block: 'nearest' });
        } catch (error) {
          if (context === this.collaborationContext && sequence === this._collaborationHistoryDetailRequest) this.collaborationHistoryError = error.message || 'Could not load this change.';
        } finally {
          if (context === this.collaborationContext && sequence === this._collaborationHistoryDetailRequest) this.collaborationHistoryDetailLoading = false;
        }
      },
      collaborationHistoryActor(event) { return text(event?.actor?.name || event?.actorName) || 'Translator'; },
      collaborationHistoryDate(event) {
        if (event?.local && event.origin === 'imported_baseline') return 'Saved in this browser';
        const value = event?.createdAt ?? event?.savedAt ?? event?.timestamp;
        if (!value) return 'Unknown date';
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString();
      },
      collaborationHistoryOrigin(event) { return originLabels[event?.origin] || text(event?.origin) || 'Translation change'; },
      collaborationHistoryText(state) {
        if (!state) return 'No earlier shared version is available.';
        if (state.valuesUnavailable || !Array.isArray(state.translations)) return 'The untouched original translation was not retained. No target text is available for this version.';
        return lines(state).map((line, index) => `Entry ${index + 1}\n${line === '' ? '(Empty translation)' : decode(line)}`).join('\n\n');
      },
      collaborationHistoryCanRestore(version) {
        const event = this.collaborationHistoryEvent;
        if (!event || !event[version] || this.collaborationHistoryRestoring) return false;
        if (event[version].valuesUnavailable || !Array.isArray(event[version].translations)) return false;
        return event[version === 'before' ? 'canRestoreBefore' : 'canRestoreAfter'] !== false;
      },
      collaborationPrepareRestore(version) {
        if (!this.collaborationHistoryCanRestore(version)) return;
        this.collaborationHistoryRestoreVersion = version;
        this.collaborationHistoryError = ''; this.collaborationHistoryNotice = '';
        this.$nextTick(() => this.$refs.collaborationRestorePreview?.scrollIntoView({ block: 'nearest' }));
      },
      async collaborationConfirmRestore() {
        const version = this.collaborationHistoryRestoreVersion, event = this.collaborationHistoryEvent;
        if (!this.collaborationHistoryCanRestore(version)) return;
        const context = this.collaborationContext;
        const sequence = this._collaborationRestoreRequest = (this._collaborationRestoreRequest || 0) + 1;
        this.collaborationHistoryRestoring = true; this.collaborationHistoryError = '';
        try {
          const result = await this.collabRestoreHistory(event.id, version, event.currentRevision ?? event.revision);
          if (context !== this.collaborationContext || sequence !== this._collaborationRestoreRequest || !this.collaborationHistoryVisible) return;
          this.collaborationHistoryRestoreVersion = '';
          await this.collaborationRefreshHistory();
          this.collaborationHistoryNotice = result?.status === 'conflict' ? 'Your restore is preserved. Resolve the translation conflict before sharing it.' : result?.status === 'pending' ? 'Restore saved in this browser and queued for sync.' : 'Restored as a new shared history event. Earlier history is unchanged.';
        } catch (error) {
          if (context !== this.collaborationContext || sequence !== this._collaborationRestoreRequest) return;
          this.collaborationHistoryError = error.message || 'Could not restore this version.';
          this.collaborationHistoryRestoreVersion = '';
          if (error.status === 409) this.collaborationHistoryEvent = null;
        } finally { if (sequence === this._collaborationRestoreRequest) this.collaborationHistoryRestoring = false; }
      },
    },
  };
  window.CollaborationUI = { mixin };
})();
