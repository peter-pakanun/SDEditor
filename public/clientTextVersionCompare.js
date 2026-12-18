/* Read-only comparison. Do not share selection, snapshots or restore actions with revision history. */
(function(root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ClientTextVersionCompare = api;
})(typeof globalThis === 'object' ? globalThis : self, function(root) {
    'use strict';
    const raw = value => root.Vue?.markRaw ? root.Vue.markRaw(value) : value;
    const cancelled = () => Object.assign(new Error('Comparison cancelled.'), {name:'AbortError', stale:true});
    const copy = value => JSON.parse(JSON.stringify(value));
    const session = host => root.EditorReferenceCatalog.contextKey(host);
    const comparable = (host, scope) => !String(scope.groupId).startsWith('local:') &&
        root.ClientTextReferences.teamAccess(host, scope);
    const listed = (host, scope) => host.managedVersions?.some(v => v.id===scope.versionId &&
        v.game===scope.game && (v.branchId || 'default')===scope.branchId &&
        (v.status!=='withdrawn' || host.cloudCanAccessAllLanguages) &&
        v.contentGroups?.some(g=>g.id===scope.groupId && g.versionId===scope.versionId &&
            g.contentMode==='clienttext' && g.language===scope.language &&
            (!g.teams || g.teams.some(t=>t.language===scope.language))));

    // One short-lived worker per explicit Prepare, isolated from saves, imports
    // and the active workbook. Reuse ready originals without reading their rows.
    async function prepare(host, {version, group, scope, signal, current, progress}) {
        scope = copy(scope);
        const key = session(host), managed = host.managedVersions?.some(v=>v.id===scope.versionId);
        const guard = () => !signal?.aborted && current() && session(host) === key && comparable(host, scope) && (!managed || listed(host,scope));
        const check = () => { if (!guard()) throw cancelled(); };
        if (!comparable(host, scope)) throw new Error('You no longer have access to this workbook.');
        if (!host.managedOnlineAvailable) throw new Error('Connect to prepare this team workbook.');
        check();
        const base = '/v1/content-groups/' + encodeURIComponent(scope.groupId);
        const task = {}, state = host._ctReferencePreparation;
        if (state) throw new Error('Finish or cancel the current reference preparation first.');
        host._ctReferencePreparation = task;
        host.setBrowserWork?.('ctReference', {key:'prepare', label:'Preparing workbook reference', active:true, immediate:true});
        let worker;
        try {
            const response = group?.assets?.length && group.assets.every(asset => asset.descriptor?.assetHash)
                ? {group,version} : await host._cloud.request(base,{signal});
            check();
            const full = response.group || response.contentGroup;
            const release = response.version || full?.version || version;
            await host._ctStore.prepareReference(scope, release, full, async (descriptor,name,onBatch) => {
                check();
                const {role,parserVersion,assetHash} = descriptor;
                const notify = value => { if (guard()) progress?.(value); };
                const maxBytes = 64*1024*1024;
                notify({phase:'Downloading workbook'});
                const blob = await host._cloud.request(base+'/assets/'+encodeURIComponent(role)+'/original',{
                    signal, responseType:'blob', timeout:180000,
                    onDownloadProgress:(processed,total) => notify({phase:'Downloading workbook',processed,total})
                });
                check();
                if (blob.size > maxBytes) throw new Error('This workbook exceeds the 64 MiB reference download limit. Your current workbook is unchanged.');
                worker ||= root.ClientTextWorkerClient.create();
                const parsed = await worker.parseReference(blob,{
                    filename:name, role, language:scope.language, game:scope.game, parserVersion,
                    expectedHash:assetHash, signal, onProgress:notify, onBatch
                });
                check();
                root.ClientTextCodec.assertGame(parsed,scope.game);
                return {parsed,blob};
            },{guard,signal});
            check();
            return true;
        } finally {
            worker?.dispose();
            if (host._ctReferencePreparation === task) {
                host._ctReferencePreparation = null;
                host.setBrowserWork?.('ctReference',{key:'prepare',active:false});
            }
        }
    }

    function differences(before, after, characters) {
        if (before == null || after == null || before === after) return [];
        // Bound both input and worst-case edit distance. Keep the two verbatim
        // values when highlighting would require an excessive edit script.
        if (before.length + after.length > 12000) return null;
        const diff = characters ? root.Diff?.diffChars : root.Diff?.diffWordsWithSpace;
        if (diff) {
            try {
                const parts = diff(before,after,{maxEditLength:512,timeout:100});
                return parts && parts.length <= 1024 ? parts : null;
            } catch (_) { /* The CDN is optional. Preserve the raw wording. */ }
        }
        return [{value:before,removed:true},{value:after,added:true}];
    }
    function viewRow(name, previous, value, vm) {
        const parts = differences(previous, value, vm.characters);
        const display = text => vm.whitespace ? text.replace(/ /g,'·').replace(/\t/g,'⇥\t').replace(/\n/g,'↵\n') : text;
        return {name, previous:previous==null ? null : display(previous), value:display(value),
            parts:parts?.map(p=>({...p,value:display(p.value)})), unchanged:previous===value};
    }
    function begin(host, state, phase) {
        const run = host._ctVersionRun;
        run.request?.abort();
        const request = run.request = new AbortController();
        const guard = () => host._ctVersionRun === run && !request.signal.aborted &&
            session(host) === run.session && host.ctSelection === run.selection &&
            (!run.lookup || host.lookupSelectedKey === run.reference && host.lookupActiveLanguage === run.language);
        state.phase = phase;
        state.error = '';
        state.result = null;
        return {signal:request.signal,guard};
    }
    function failure(host, state, options, error) {
        if (!options.guard()) return;
        state.phase = '';
        if (error.stale || error.name === 'AbortError') {
            state.error = 'The available versions changed. Reopen the comparison to check access.';
            state.choices = [];
            state.selected = '';
        } else state.error = error.message || 'This version could not be opened.';
    }

    const mixin = {
        data() { return {ctVersionView:null}; },
        computed: {
            ctVersionAccessLost() {
                const vm=this.ctVersionView;
                const item=vm?.choices.find(choice=>choice.key===vm.selected);
                if (!item || item.local) return false;
                return !comparable(this,item.scope) || !!(vm.managed || this.managedVersions?.length) && !listed(this,item.scope);
            },
            ctVersionContext() {
                if (!this.ctVersionView) return '';
                return JSON.stringify([session(this),this.ctSelection,this.cloudSignedIn,this.cloudProfileId,this.managedCatalogAccess,
                    this.ctVersionView.lookup && [this.lookupSelectedKey,this.lookupActiveLanguage,this.lookupGroupFilter]]);
            },
            ctVersionRows() {
                const vm = this.ctVersionView;
                if (!vm) return [];
                const hit = vm.result?.status==='ready' ? vm.result : null;
                const historical = vm.original ? hit?.original : hit?.translation;
                return [viewRow('English',hit?.source,vm.source,vm),
                    viewRow(vm.language,historical,vm.value,vm)];
            }
        },
        watch: {
            ctVersionAccessLost(lost) { if (lost) this.ctCloseVersionCompare(false); },
            ctVersionContext(next,previous) {
                if (previous && next && previous!==next) this.ctCloseVersionCompare(false);
            }
        },
        beforeUnmount() { this.ctCloseVersionCompare(false); },
        methods: {
            ctPrepareLookupGroup(input) { return prepare(this,input); },
            async ctOpenVersionCompare({unit,field,value,scope,language,editor=false}, event) {
                if (!unit || !field || !scope?.groupId || !this.ctWorkspace) return;
                this.ctCloseVersionCompare(false);
                const run = this._ctVersionRun = {
                    opener:event?.currentTarget || root.document?.activeElement,
                    session:session(this),selection:this.ctSelection,lookup:!editor,
                    reference:this.lookupSelectedKey,language,reader:root.ClientTextReferences.create(this),
                    context:{scope:copy(scope),unit,field,language}
                };
                this.ctVersionView = {
                    lookup:!editor,language,recordId:unit.recordId,sheet:unit.sheet,
                    fieldLabel:this.ctHistoryFieldLabel(field), source:field.source,
                    value:String(value ?? ''), currentLabel:editor && this.ctDraftDirty ? 'Draft' : editor ? 'Current field' : 'Lookup result',
                    selected:'',choices:[],managed:false,result:null,original:false,characters:false,whitespace:false,
                    phase:'',error:'',progress:''
                };
                const vm = this.ctVersionView, options = begin(this,vm,'list');
                this.$nextTick(()=>{
                    if (this._ctVersionRun!==run) return;
                    const dialog=this.$refs.ctVersionDialog;
                    if (!dialog.open) dialog.showModal();
                    this.$refs.ctVersionSelect.focus();
                });
                try {
                    const choices = await run.reader.list(run.context, options);
                    if (!options.guard()) return;
                    vm.managed = !!this.managedVersions?.length;
                    vm.choices = raw(choices);
                    vm.phase = '';
                } catch(error) { failure(this,vm,options,error); }
            },
            async ctSelectReferenceVersion(key, shouldPrepare=false) {
                const vm = this.ctVersionView, run = this._ctVersionRun;
                if (!vm || !run) return;
                const choice = vm.choices.find(item=>item.key===key);
                const options = begin(this,vm,shouldPrepare?'prepare':'read');
                vm.selected=key; vm.progress='';
                if (!choice) { vm.phase=''; return; }
                try {
                    if (shouldPrepare) {
                        if (choice.local || choice.prepared) throw new Error('This reference does not need preparation.');
                        await prepare(this,{...choice,signal:options.signal,current:options.guard,progress:value=>{
                            const n = value.processed ?? value.completed;
                            vm.progress = (value.phase || 'Preparing') + (value.sheet ? ' · '+value.sheet : '') +
                                (value.total && n!=null ? ' · '+Math.min(100,Math.round(n*100/value.total))+'%' : '');
                        }});
                        if (!options.guard()) return;
                        const refreshed=await run.reader.list(run.context, options);
                        if (!options.guard()) return;
                        vm.choices=raw(refreshed);
                        vm.phase='read';
                    }
                    const selected = vm.choices.find(item=>item.key===key);
                    if (!selected) throw new Error('This version is no longer available.');
                    const result=await run.reader.read(run.context,selected,options);
                    if (!options.guard()) return;
                    vm.result=raw(result);
                    vm.phase='';
                } catch(error) {
                    failure(this,vm,options,error);
                    if (shouldPrepare && options.guard() && vm.selected && !vm.choices.find(item=>item.key===key)?.prepared)
                        vm.result={status:'unprepared'};
                }
            },
            ctCancelVersionPrepare() {
                const vm=this.ctVersionView;
                if (!vm || vm.phase!=='prepare') return;
                this._ctVersionRun?.request?.abort();
                vm.phase='';vm.progress='';vm.result={status:'unprepared',message:'Preparation cancelled. You can try again.'};
            },
            ctCloseVersionCompare(restore=true) {
                const run=this._ctVersionRun;
                if (!run) return;
                this._ctVersionRun=null;
                run.request?.abort();
                this.$refs?.ctVersionDialog?.close();
                this.ctVersionView=null;
                if (restore) this.$nextTick(()=>{if (run.opener?.isConnected) run.opener.focus({preventScroll:true});});
            }
        }
    };
    return { mixin, differences, prepare };
});
