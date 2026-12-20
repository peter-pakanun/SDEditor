const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const S=require('../public/clientTextState.js'),Store=require('../public/clientTextStore.js');
const {fixture,scope,fieldId,unit,asset}=require('./clienttext-storage-fixture.cjs');
const clone=value=>structuredClone(value),settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
// These focused UI tests use the store's transactional fixture. Native browser
// Web Lock acquisition/exclusion is covered by clienttext-local-browser-check.
const localAsset={...asset,hash:S.sha256(new TextEncoder().encode('original'))};
function mockOwnedStore(store){
    const leases=new Map();
    return {...store,_leases:leases,async acquire(captured){leases.set(Store.scopeKey(captured),true);},
        releaseCapturedExcept(keep){const retained=keep&&Store.scopeKey(keep),ids=[...leases.keys()].filter(id=>id!==retained);return()=>ids.forEach(id=>leases.delete(id));},
        releaseExcept(keep){const retained=keep&&Store.scopeKey(keep);for(const id of leases.keys())if(id!==retained)leases.delete(id);}};
}

function harness(changes={}){
    let nextId=0;
    const window={StatDescCodec:require('../public/statDescCodec.js'),SDClientPublication:require('../public/sdClientPublication.js'),ClientTextCodec:require('../public/clientTextCodec.js'),ClientTextExportProgress:require('../public/clientTextExportProgress.js'),ClientTextState:S,ClientTextStore:Store,TranslationDiagnostics:require('../public/translationDiagnostics.js'),
        ClientTextNpcIndex:require('../public/clientTextNpcIndex.js'),
        ClientTextConvoIndex:require('../public/clientTextConvoIndex.js'),
        ClientTextIdentities:require('../public/clientTextIdentities.js'),
        ContentAdapters:require('../public/contentAdapters.js'),
        TerminologyDiagnostics:require('../public/terminologyDiagnostics.js'),Vue:{markRaw:value=>value},crypto:{randomUUID:()=> 'save-'+(++nextId)}};
    const context=vm.createContext({window,console,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,Blob,File,TextEncoder});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/editorSession.js'),'utf8'),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/editorComponents.js'),'utf8'),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/clientTextFormatting.js'),'utf8'),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/clientTextComparisons.js'),'utf8'),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/clientTextUi.js'),'utf8'),context);
    const mixin=window.ClientTextUI.mixin,original=unit(),app={...mixin.data(),managedCatalogScope:'alice:poe2',cloudProfileId:scope.accountId,gameVersion:scope.game,branchId:scope.branchId,
        ctPolicy:{clientTextEnglishEligibility:S.ENGLISH_ELIGIBILITY_PROTOCOL,clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS,clientTextSaveOrigins:['save','restore']},ctWorkspace:{scope:clone(scope)},ctActive:true,ctSelection:original.id,ctUnits:[original],ctSaved:{},ctValues:S.valuesFor(original),ctReviewed:{},
        appConfirm:async()=>true,
        _ctUnitIndex:new Map([[original.id,original]]),_ctWorkUnits:new Map(),_ctEditRevision:0,_ctDraftRevision:null,...changes};
    for(const[name,method]of Object.entries(mixin.methods))app[name]=method.bind(app);
    Object.defineProperty(app,'ctCurrentUnit',{get:()=>app._ctUnitIndex.get(app.ctSelection)||null});
    Object.defineProperty(app,'ctOfflineTest',{get:()=>mixin.computed.ctOfflineTest.call(app)});
    Object.defineProperty(app,'ctPreviewField',{get:()=>mixin.computed.ctPreviewField.call(app)});
    for(const name of ['ctVersionWorkbookDropEnabled','ctHasScanSelection','ctScanScopeKey','ctScanPercent','ctScanResultFiles','ctScanResultPageCount','ctScanResultRangeLabel','ctScanVisibleResults','ctScanIssueCounts','ctDiagnosticScanController','ctDraftBlocked'])
        Object.defineProperty(app,name,{get:()=>mixin.computed[name].call(app)});
    for(const name of ['ctSheetSeverities','ctNpcGroups','ctNpcFilteredGroups','ctNpcBrowseTitle','ctNpcTotal','ctNpcKindOptions','ctNpcSeverities',
        'ctConvoParents','ctConvoTree','ctConvoBrowseTitle','ctConvoTotal','ctConvoSeverities'])
        Object.defineProperty(app,name,{get:()=>mixin.computed[name].call(app)});
    app.ctLoadHistory=()=>{};app.ctPresence=async()=>{};app.ctRefreshDiagnostics=()=>{};
    return {app,mixin,window,original};
}
test('Use English offer is optional, exact, text-only and carries an explicit conversion without mutating the live draft first',async()=>{
    const h=harness(),{app,original}=h,field=original.fields[0];app.ctPolicy.clientTextEnglishIntent=S.ENGLISH_INTENT_PROTOCOL;
    app.ctValues[field.id]=field.source;assert.equal(app.ctEnglishOffer(field),true);
    let submitted;app.ctSave=async(close,options)=>{submitted=options;return true;};
    assert.equal(await app.ctChooseEnglish(field),true);assert.equal(app.ctValues[field.id],field.source,'conversion failure can retain the original editor text');
    assert.equal(submitted.englishValues[field.id],'');assert.equal(submitted.englishActions[field.id].previousValue,field.source);
    app.ctValues[field.id]=field.source+' ';assert.equal(app.ctEnglishOffer(field),false);
    assert.equal(app.ctEnglishEligible({...field,kind:'form',form:'MS'}),false);
    app.gameVersion='poe1';assert.equal(app.ctEnglishOffer(field),false);
});
function englishDraftHarness(){
    const h=harness();h.app.ctPolicy.clientTextEnglishIntent=S.ENGLISH_INTENT_PROTOCOL;return h;
}

test('active Eng has display-only native/list placeholders and English preview while raw values and formatting stay blank',()=>{
    const {app,mixin,window,original}=englishDraftHarness(),field=original.fields[0];
    field.source='[Keyword|English] {0} <b>source</b>';field.target='';app.ctValues[field.id]='';
    app.buildGamePreviewSegments=(text,options)=>({segments:[{text}],keysOrder:[],options});
    const controller=app.ctFieldController(field);
    assert.equal(controller.field.placeholder,'Translation');assert.equal(app.ctPreviewValue(field),'');
    assert.deepEqual(Array.from(app.ctListTargetParts(original)),[]);
    app.ctSaved={[original.id]:{values:{[field.id]:''},reviewed:{[field.id]:S.sourceHash(field.source)},englishIntent:{[field.id]:{state:'active',sourceHash:S.sourceHash(field.source),decisionId:'approval'}}}};
    const before=JSON.stringify([original,app.ctValues,app.ctSaved]);
    assert.equal(controller.field.placeholder,'-- Use English --');assert.equal(controller.field.dataAttrs['data-ct-use-english'],true);
    assert.equal(controller.field.translation,'');assert.equal(controller.highlight,'');
    assert.equal(app.ctListTargetParts(original)[0].text,'-- Use English --');assert.equal(app.ctListTargetParts(original)[0].english,true);
    assert.equal(app.ctListText(original,'target'),'','Search/target access does not gain presentation text');
    const preview=mixin.computed.ctGamePreview.call(app);assert.equal(preview.target.segments[0].text,field.source);assert.equal(preview.target.options.contentMode,'clienttext');
    assert.equal(window.EditorSession.formatAdapter(app,'clienttext').fields[0].target,'');
    assert.equal(JSON.stringify([original,app.ctValues,app.ctSaved]),before,'Rendering does not mutate any source or durable/draft target');
    app.ctValues[field.id]=' \t\r\n';assert.match(controller.highlight,/<span class="ctEnglishPlaceholder" aria-hidden="true">-- Use English --<\/span>/);
    assert.equal(controller.field.translation,' \t\r\n');assert.equal(app.ctPreviewValue(field),field.source,'Approved whitespace still previews English without trimming stored text');
    app.ctValues[field.id]='New draft';assert.equal(controller.field.translation,'New draft');assert.equal(app.ctPreviewValue(field),'New draft','A real draft takes precedence while approval awaits ordinary-save revocation');
    assert.equal(controller.highlight.includes('-- Use English --'),false);
    app.ctValues[field.id]=field.source;assert.equal(app.ctPreviewValue(field),field.source);
    app.ctValues[field.id]='';app.ctSaved[original.id].englishIntent[field.id].state='revoked';
    assert.equal(controller.field.placeholder,'Translation');assert.equal(controller.field.dataAttrs['data-ct-use-english'],undefined);assert.equal(app.ctPreviewValue(field),'');assert.equal(app.ctListTargetParts(original).length,0);
});

test('Eng presentation never resolves stale, suspended, conflicted or ineligible approvals',()=>{
    for(const change of [
        (app,field,saved)=>{saved.englishIntent[field.id].state='needs_review';},
        (app,field,saved)=>{saved.englishIntent[field.id].sourceHash=S.sourceHash('Old English');},
        (app,field,saved)=>{saved.syncRecovery={state:'rejected'};},
        (app,field,saved)=>{saved.conflicts=[{fieldId:field.id}];},
        (app,field,saved)=>{field.outdated=true;saved.reviewed={};},
        (app,field)=>{field.kind='form';},(app,field)=>{field.kind='gender';},
        (app,field)=>{field.source='[DNT] Internal';},(app)=>{app.gameVersion='poe1';}
    ]){
        const {app,original}=englishDraftHarness(),field=original.fields[0];field.target='';app.ctValues[field.id]='';
        const saved={values:{[field.id]:''},reviewed:{[field.id]:S.sourceHash(field.source)},englishIntent:{[field.id]:{state:'active',sourceHash:S.sourceHash(field.source),decisionId:'approval'}}};
        app.ctSaved={[original.id]:saved};change(app,field,saved);
        assert.notEqual(app.ctFieldController(field).field.placeholder,'-- Use English --');
        assert.equal(app.ctPreviewValue(field),'');assert.equal(app.ctListTargetParts(original).length,0);
    }
});
test('Eng activation reads the live draft: blank or raw English equality, without broadening matching',async()=>{
    for(const [source,draft,allowed]of [
        ['English','',true],['English',' \t\r\n',true],['English','English',true],['English','Translation',false],
        ['English','English ',false],['English','english',false],['English',' English',false],
        ['English\r\nnext','English\nnext',false],['English\r\nnext','English\r\nnext',true],
        ['\u00e9','e\u0301',false],['[NOAUDIO] English','English',false],['[NOAUDIO] English','[NOAUDIO] English',true]
    ]){
        const {app,original}=englishDraftHarness(),field=original.fields[0];field.source=source;field.target='Immutable original translation';app.ctValues[field.id]=draft;
        const before=clone(app.ctSaved),toolbar=app.ctFieldToolbar(field,'translation');let submitted,calls=0;
        app.ctSave=async(close,input)=>{calls++;submitted=input;return true;};
        assert.equal(toolbar.englishDisabled,!allowed,JSON.stringify({source,draft}));
        assert.equal(await app.ctChooseEnglish(field),allowed);assert.equal(calls,allowed?1:0);assert.deepEqual(app.ctSaved,before);
        assert.equal(app.ctValues[field.id],draft,'enablement/failed conversion never changes the live draft');assert.equal(field.target,'Immutable original translation');
        if(allowed){assert.equal(submitted.englishValues[field.id],'');assert.equal(submitted.englishActions[field.id].previousValue,draft);}
        else{assert.match(toolbar.englishHint,/current translation is blank or exactly matches English/);assert.equal(toolbar.englishToggle(),false);assert.equal(calls,0);}
    }
});
test('the same Eng controller updates immediately with typing and rejects retained callbacks after scope or source replacement',async()=>{
    const {app,original}=englishDraftHarness(),field=original.fields[0],toolbar=app.ctFieldToolbar(field,'translation');let calls=0;app.ctSave=async()=>{calls++;return true;};
    for(const value of ['',field.source,'Translation','',field.source+' ']){app.ctValues[field.id]=value;assert.equal(toolbar.englishDisabled,!!value.trim() && value!==field.source);}
    assert.equal(calls,0);app.ctValues[field.id]='';app.managedCatalogScope='another-account:poe2';
    assert.equal(toolbar.englishDisabled,true);assert.match(toolbar.englishHint,/no longer active/);assert.equal(toolbar.englishToggle(),false);assert.equal(calls,0);
    app.managedCatalogScope='alice:poe2';const next={...original,fields:original.fields.map(f=>({...f,source:'New source'}))};app._ctUnitIndex.set(original.id,next);app.ctUnits=[next];
    assert.equal(toolbar.englishDisabled,true);assert.equal(toolbar.englishToggle(),false);assert.equal(await app.ctChooseEnglish(field),false);assert.equal(calls,0);
});
test('active Eng revocation and unsupported retained-decision removal keep the current different draft',async()=>{
    for(const unsupported of [false,true]){
        const {app,original}=englishDraftHarness(),field=original.fields[0];if(unsupported)field.kind='form';
        app.ctSaved[original.id]={values:{[field.id]:''},reviewed:{[field.id]:S.sourceHash(field.source)},englishIntent:{[field.id]:{state:'active',sourceHash:S.sourceHash(field.source),decisionId:'existing'}}};
        app.ctValues[field.id]='Current different draft';let submitted;app.ctSave=async(close,input)=>{submitted=input;return true;};
        const toolbar=app.ctFieldToolbar(field,'translation');assert.equal(toolbar.englishDisabled,false);assert.equal(await toolbar.englishToggle(),true);
        assert.equal(submitted.englishActions[field.id].action,'revoke');assert.equal(submitted.englishValues[field.id],'Current different draft');assert.equal(app.ctValues[field.id],'Current different draft');
    }
});
test('source-stale Eng decisions require an eligible draft and explicit approval of the current source',async()=>{
    const {app,original}=englishDraftHarness(),field=original.fields[0],oldHash=S.sourceHash('Old English');field.source='New English';
    app.ctSaved[original.id]={values:{[field.id]:''},englishIntent:{[field.id]:{state:'needs_review',sourceHash:oldHash,decisionId:'previous'}}};
    app.ctValues[field.id]='Old English';const toolbar=app.ctFieldToolbar(field,'translation');let submitted;app.ctSave=async(close,input)=>{submitted=input;return true;};
    assert.equal(toolbar.englishActive,false);assert.equal(toolbar.englishDisabled,true);assert.equal(await app.ctChooseEnglish(field),false);assert.equal(submitted,undefined);
    app.ctValues[field.id]='New English';assert.equal(toolbar.englishDisabled,false);assert.match(toolbar.englishHint,/previous decision needs review/);
    assert.equal(await toolbar.englishToggle(),true);assert.equal(submitted.englishActions[field.id].action,'set');assert.equal(submitted.englishActions[field.id].sourceHash,S.sourceHash('New English'));
    assert.equal(app.ctSaved[original.id].englishIntent[field.id].sourceHash,oldHash,'availability does not rewrite the stored approval');
});
test('Eng draft eligibility cannot bypass unsupported fields, source scope or operational save restrictions',async()=>{
    for(const [change,reason]of [
        [(app,f)=>{f.kind='form';},/grammatical/],[(app,f)=>{f.kind='gender';},/Gender/],[(app,f)=>{f.source='';},/active English/],
        [(app,f)=>{f.source='[NOAUDIO]';},/active English/],[(app,f)=>{f.source='[DNT] Internal';},/DNT/],
        [(app)=>{app.gameVersion='poe1';},/PoE1/],[(app)=>{app.ctPolicy=null;},/compatible/],
        [(app)=>{app.ctBusy=true;},/operation/],[(app)=>{app.ctBrowseBusy=true;},/operation/],[(app)=>{app._ctSaveJob={};},/pending save/],
        [(app)=>{app.ctRecoveryBusy=true;},/recovery/],[(app)=>{app.ctHistoryViewer=true;},/history viewer/],
        [(app)=>{app.ctMtlBusy=()=>true;},/machine translation/],[(app)=>{app.ctMtlCandidate=()=>({});},/candidate/],
        [(app)=>{app.mtlUiEnabled=false;app._ctMtlAcceptanceClaims={[app.ctSelection]:[{fieldId:'sibling'}]};},/Save this ID’s reviewed draft/],
        [(app)=>{app.ctChoices=[{}];},/alternatives/],[(app)=>{app.ctPendingSharedRecovery=()=>({});},/shared conflict/]
    ]){
        const {app,original}=englishDraftHarness(),field=original.fields[0];app.ctValues[field.id]='';change(app,field);let calls=0;app.ctSave=async()=>{calls++;};
        const toolbar=app.ctFieldToolbar(field,'translation');assert.equal(toolbar.englishDisabled,true);assert.match(toolbar.englishHint,reason);
        assert.equal(toolbar.englishToggle(),false);assert.equal(await app.ctChooseEnglish(field),false);assert.equal(calls,0);
    }
});
for(const revoke of [false,true])test('Eng '+(revoke?'revocation':'activation')+' aborts a draft change during its checkpoint without creating a save command',async()=>{
    const {app,original}=englishDraftHarness(),field=original.fields[0],entered=deferred(),gate=deferred();let saves=0;app.ctValues[field.id]='';
    if(revoke)app.ctSaved[original.id]={values:{[field.id]:''},englishIntent:{[field.id]:{state:'active',sourceHash:S.sourceHash(field.source),decisionId:'existing'}}};
    const before=clone(app.ctSaved);app._ctStore={async save(){saves++;throw Error('Must not submit stale draft');}};
    app.ctFlushDraft=async()=>{entered.resolve();await gate.promise;return true;};
    const saving=app.ctChooseEnglish(field,revoke);await entered.promise;app.ctValues[field.id]='Newer different translation';gate.resolve();
    assert.equal(await saving,false);assert.equal(saves,0);assert.equal(app.ctValues[field.id],'Newer different translation');assert.deepEqual(app.ctSaved,before);assert.ok(!app._ctSaveJob);assert.equal(app.ctBusy,false);assert.match(app.ctError,/draft changed/);
});

test('disabled Eng explanation is a row control: Enter, Space and navigation cannot open or change the record',async()=>{
    const {app,original}=englishDraftHarness();let selects=0;app.ctSelect=async()=>{selects++;return true;};
    const target={closest:selector=>selector.includes('.fieldEnglishTarget')?{}:null};
    for(const key of ['Enter',' ','ArrowDown','Home'])assert.equal(await app.ctRowKeydown(original,{key,target,preventDefault(){throw Error('Explanation must not navigate');}}),false);
    assert.equal(app.ctRowClick(original,{target}),false);assert.equal(app.ctRowDoubleClick(original,{target}),false);assert.equal(selects,0);assert.equal(app.ctEditor,false);
});
function assignmentHarness(changes={}){
    const managed=require('../public/managedVersions.js').mixin.methods,
        h=harness({managedCatalogAccess:true,cloudCanAccessAllLanguages:true,managedTeamSort:'language',managedTeamSortDir:'asc',
            managedSelectedVersion:{id:'v1',game:'poe2',branchId:'default'},managedSelectedDetails:{version:{id:'v1'},teams:[]},...changes});
    h.app.managedProgress=managed.managedProgress.bind(h.app);h.app.managedProgressTooltip=managed.managedProgressTooltip.bind(h.app);
    Object.defineProperty(h.app,'ctGroups',{get:()=>h.mixin.computed.ctGroups.call(h.app)});
    Object.defineProperty(h.app,'ctAssignmentRows',{get:()=>h.mixin.computed.ctAssignmentRows.call(h.app)});
    return h;
}

test('Use English decrements the normal Missing counter/filter and resolves field, sheet, diagnostics and progress until revoked',async()=>{
    const original=namedUnit('Approved','Source {0}',''),neutral=namedUnit('Neutral','Other','Complete'),f=fixture();
    await f.store.import(scope,{units:[original,neutral],assets:[asset]});
    const {app,mixin}=listHarness({ctUnits:[original,neutral],ctSelection:original.id,_ctUnitIndex:new Map([[original.id,original],[neutral.id,neutral]]),
        _ctWorkUnits:new Map([[original.id,original]]),ctValues:S.valuesFor(original),_ctStore:f.store});
    app.ctPolicy.clientTextEnglishIntent=S.ENGLISH_INTENT_PROTOCOL;app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctSelectedFilters=['missing'];
    const progress=()=>clone(mixin.computed.ctWorkProgress.call(app)),sheet=JSON.stringify(['normal',original.sheet]);
    assert.equal(app.ctCounts.missing,1);assert.equal(app.ctRows.length,1);assert.equal(app.ctSheetSeverities.get(sheet),'error');assert.equal(progress().resolved,0);
    assert.equal(await app.ctChooseEnglish(original.fields[0]),true);
    assert.equal(app.ctCounts.missing,0);assert.equal(app.ctRows.length,0);assert.equal(app.ctStatus(original).fields[fieldId].rawMissing,true);
    assert.equal(app.ctFieldStatus(original.fields[0]).missing,false);assert.equal(app.ctSheetSeverities.get(sheet),'filled');
    assert.deepEqual(progress(),{total:1,resolved:1,percent:100});assert.equal(app.ctNeedsAttention(original),false);
    assert.equal(app.ctFieldController(original.fields[0]).diagnosticPresentation.errorCount,0);assert.deepEqual(clone(app.ctAnalyzeScanUnit(original,{tagSyntax:true,variables:true,keywords:true,terminology:true},null)),[]);
    assert.equal(app.ctFieldController(original.fields[0]).field.placeholder,'-- Use English --');assert.equal(app.ctPreviewValue(original.fields[0]),original.fields[0].source);
    assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],'');
    assert.equal((await f.store.listHistory(scope,original.id)).at(-1).after.values[fieldId],'','Placeholder and English preview never enter actual save history');
    const approved=clone(app.ctSaved[original.id]);
    for(const changed of [
        {...approved,englishIntent:{[fieldId]:{...approved.englishIntent[fieldId],state:'needs_review'}}},
        {...approved,englishIntent:{[fieldId]:{...approved.englishIntent[fieldId],sourceHash:'a'.repeat(64)}}},
        {...approved,conflicts:[{fieldId,local:'',remote:'Peer'}]},
        {...approved,syncRecovery:{state:'conflict'}}
    ]){app.ctSaved={[original.id]:changed};assert.equal(app.ctCounts.missing,1);assert.equal(app.ctRows.length,1);assert.equal(app.ctSheetSeverities.get(sheet),'error');assert.equal(progress().resolved,0);}
    app.ctSaved={[original.id]:approved};assert.equal(await app.ctChooseEnglish(original.fields[0],true),true);
    assert.equal(app.ctCounts.missing,1);assert.equal(app.ctRows.length,1);assert.equal(progress().resolved,0);assert.equal(app.ctSheetSeverities.get(sheet),'error');
    assert.equal(app.ctFieldController(original.fields[0]).field.placeholder,'Translation');assert.equal(app.ctPreviewValue(original.fields[0]),'');
    const reopened=listHarness({ctUnits:[original,neutral],ctSaved:await f.store.getSaved(scope)}).app;assert.equal(reopened.ctCounts.missing,1);
    app.gameVersion='poe1';app.ctSaved={[original.id]:approved};assert.equal(app.ctCounts.missing,1,'ineligible game cannot inherit resolution');
});

test('known shared rejection refreshes actionable Missing immediately while preserving a newer private draft',async()=>{
    const original=namedUnit('Rejected','Source',''),f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app}=listHarness({ctUnits:[original],ctSelection:original.id,_ctUnitIndex:new Map([[original.id,original]]),ctValues:S.valuesFor(original),_ctStore:f.store});
    app.ctPolicy.clientTextEnglishIntent=S.ENGLISH_INTENT_PROTOCOL;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    assert.equal(await app.ctChooseEnglish(original.fields[0]),true);assert.equal(app.ctCounts.missing,0);
    const mutationId=(await f.store.getOutbox(scope))[0].mutationId;
    await f.store.rejectOperation(scope,original.id,mutationId,{code:'INVALID_REQUEST',status:400,message:'Rejected'},{});
    app.ctValues[fieldId]='Newer private draft';app.ctDraftDirty=true;
    app._ctSync={async flush(){throw Error('Rejected');},async pull(){throw Error('Must not pull after rejection');}};
    await require('../public/clientTextUi.js').mixin.methods.ctSync.call(app);
    assert.equal(app.ctCounts.missing,1);assert.ok(app.ctPendingSharedRecovery());assert.equal(app.ctValues[fieldId],'Newer private draft');assert.equal(app.ctDraftDirty,true);
});

test('marker-only audio fields do not manufacture assigned progress',()=>{
    const audio=namedUnit('Audio','[NOAUDIO]','');audio.fields[0].originalMissing=true;audio.fields[0].outdated=true;
    const {app,mixin}=listHarness({ctUnits:[audio],_ctWorkUnits:new Map([[audio.id,audio]])});
    assert.equal(mixin.computed.ctWorkProgress.call(app).total,0);assert.equal(app.ctCounts.missing,0);
});

test('a nonblank incoming translation remains truthful while its genuine conflict stays in attention navigation',()=>{
    const original=namedUnit('Incoming','English','Incoming target'),{app}=listHarness({ctUnits:[original],ctSaved:{[original.id]:{values:S.valuesFor(original),conflicts:[{fieldId,local:'',upstream:'Incoming target'}]}}});
    assert.equal(app.ctCounts.missing,0,'a real current translation is not mislabeled blank');assert.equal(app.ctNeedsAttention(original),true);
});
function cloudAccessHarness(h,language=null){
    h.window.CloudSync=require('../public/cloudSync.js');
    h.window.ManagedVersions=require('../public/managedVersions.js');
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/cloudUi.js'),'utf8'),{window:h.window});
    Object.assign(h.app,{cloudSignedIn:true,cloudUser:{id:scope.accountId,role:'manager',language},lang:'German'});
    const computed={cloudCanAccessAllLanguages:h.window.CloudUI.mixin.computed.cloudCanAccessAllLanguages,
        ...Object.fromEntries(['managedCatalogAccess','managedManagerAccess','managedOnlineAvailable','managedSingleLanguage','managedCatalogScope']
            .map(name=>[name,h.window.ManagedVersions.mixin.computed[name]]))};
    for(const[name,getter]of Object.entries(computed))Object.defineProperty(h.app,name,{configurable:true,get:()=>getter.call(h.app)});
    return h;
}
function listHarness(changes={}){
    // Mechanics fixtures deliberately show complete records; product defaults
    // are asserted separately from mixin.data() in the status-filter test.
    const h=harness({inlineEditor:false,pageSize:2,ctSelectedFilters:['missing','saved','revised','outdated','error','warning','unchanged'],$nextTick:async()=>{},$refs:{},...changes});
    for(const name of ['ctRows','ctPageRows','ctPageCount','ctEffectivePageSize','ctCounts','ctStatusFilterOptions','ctDiagnosticCounts','ctDraftUnitIds','ctDraftCount'])
        Object.defineProperty(h.app,name,{get:()=>h.mixin.computed[name].call(h.app)});
    return h;
}
function namedUnit(id,source='English',target='Translation',outdated=false){
    return {...unit(source,target,outdated),id:JSON.stringify(['normal','ClientStrings',id]),recordId:id};
}
const rowEvent=(key,control=false)=>({key,target:{closest:()=>control?{}:null},preventDefault(){this.defaultPrevented=true;},stopPropagation(){}});

function npcUiHarness(changes={}) {
    const row=(sheet,id,number,target='Translation',role='normal')=>{
        const result={...namedUnit(id,'English '+id,target),id:JSON.stringify([role,sheet,id]),role,sheet};
        result.fields=result.fields.map(field=>({...field,sourceCell:'B'+number,targetCell:'C'+number}));return result;
    };
    const names=row('NPCs','Metadata/NPC/Renly',2),topic=row('NPCTalk','Metadata/NPC/Renly::1',3),
        dialogue=row('NPCTextAudio','RenlyIntro',4),reply=row('NPCTalkDialogueTextAudio','RenlyIntro',5,''),
        gender=row('NPCTextAudio_Gender','RenlyIntro',6,'Gender translation','gender'),
        una=row('NPCTextAudio','UnaIntro',7),unassigned=row('NPCTextAudio','UnknownIntro',8),other=row('ClientStrings','Unrelated',9);
    const groups=[{key:'renly',label:'Renly',paths:['Metadata/NPC/Renly'],npcUnits:[names],units:[names,topic,dialogue,reply,gender]},
        {key:'una',label:'Una',paths:['Metadata/NPC/Una'],npcUnits:[],units:[una]}],memberships=new Map();
    for(const group of groups)for(const unit of group.units)memberships.set(unit.id,new Map([[group.key,{kind:require('../public/clientTextNpcIndex.js').kindFor(unit),
        aliases:['NPCs','NPCTalk'].includes(unit.sheet)?[]:[group.label]}]]));
    memberships.set(unassigned.id,new Map());names.fields[0].name='Name';
    const units=[names,topic,dialogue,reply,gender,una,unassigned,other],index={groups,groupByKey:new Map(groups.map(group=>[group.key,group])),
        units:units.slice(0,-1),unassigned:[unassigned],memberships};
    const h=listHarness({ctUnits:units,_ctUnitIndex:new Map(units.map(unit=>[unit.id,unit])),ctSelection:dialogue.id,
        ctValues:S.valuesFor(dialogue),_ctNpcIndex:index,...changes});
    h.app.ctFlushDraft=async()=>true;h.app.ctFlushCommentDraft=async()=>{};
    return {...h,index,names,topic,dialogue,reply,gender,una,unassigned,other};
}

function convoUiHarness(changes={}) {
    const h=npcUiHarness(),row=(id,number,target='Translation',role='normal')=>{
        const sheet='NPCTalkDialogueTextAudio'+(role==='gender'?'_Gender':''),result={...namedUnit(id,'English '+id,target),id:JSON.stringify([role,sheet,id]),role,sheet};
        result.fields=result.fields.map(field=>({...field,sourceCell:'B'+number,targetCell:'C'+number}));return result;
    };
    const cSin=row('RenlyP1_Intro_C_Sin',7),a=row('RenlyP1_Intro_A1',8),gender=row('RenlyP1_Intro_A1',9,'Gender translation','gender'),
        missing=row('RenlyP1_Intro_B1',10,''),c=row('RenlyP1_Intro_C',11),unassigned=row('Nameless_Story_A1',12),
        una=row('Una_Greeting_A1',16),bye=row('RenlyP1_Farewell_A1',20);
    const family=(key,parentKey,units)=>({key,stem:key,anchor:key.split('_')[0],label:parentKey==='unassigned'?key:key.slice(key.indexOf('_')+1),parentKey,units});
    const intro=family('RenlyP1_Intro','renly',[cSin,a,gender,missing,c]),farewell=family('RenlyP1_Farewell','renly',[bye]),
        unknown=family('Nameless_Story','unassigned',[unassigned]),greeting=family('Una_Greeting','una',[una]);
    const parents=[{key:'unassigned',label:'Unassigned',paths:[],npcUnits:[],families:[unknown],units:[unassigned]},
        {...h.index.groups[0],families:[farewell,intro],units:[cSin,a,gender,missing,c,bye]},
        {...h.index.groups[1],families:[greeting],units:[una]}],families=[unknown,farewell,intro,greeting],units=[cSin,a,gender,missing,c,unassigned,una,bye],memberships=new Map();
    for(const family of families)for(const unit of family.units)memberships.set(unit.id,{parentKey:family.parentKey,familyKey:family.key,anchor:family.anchor,
        turn:unit.recordId.slice(family.stem.length+1),aliases:family.parentKey==='unassigned'?[]:[family.parentKey==='renly'?'Renly':'Una'],aliasType:'name',ambiguous:false});
    const convoIndex={parents,parentByKey:new Map(parents.map(parent=>[parent.key,parent])),families,familyByKey:new Map(families.map(family=>[family.key,family])),memberships,units};
    h.app.ctUnits=[...h.app.ctUnits,...units];h.app._ctUnitIndex=new Map(h.app.ctUnits.map(unit=>[unit.id,unit]));h.app._ctConvoIndex=convoIndex;
    Object.assign(h.app,{ctSelection:a.id,ctValues:S.valuesFor(a)},changes);
    return {...h,convoIndex,cSin,a,gender,missing,c,unassigned,una,bye,intro,farewell,unknown,greeting};
}

test('Convo uses only its original conversation records, shared row order, all-status context and existing filters',async()=>{
    const {app,convoIndex,cSin,a,gender,missing,c,intro}=convoUiHarness({ctSheet:JSON.stringify(['normal','NPCs']),ctSelectedFilters:['saved']}),
        before=clone(app.ctUnits),counts=clone(app.ctCounts);
    assert.equal(await app.ctSetBrowseMode('convo'),true);assert.equal(app.ctSort,'row');assert.equal(app.ctSortDir,'asc');assert.ok(app.ctSelectedFilters.includes('unchanged'));
    assert.equal(app.ctConvoBrowseTitle,'All conversations');assert.equal(app.ctConvoTotal,convoIndex.units.length);
    assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),convoIndex.units.map(unit=>unit.id),'the inactive sheet filter cannot constrain Convo');
    assert.equal(await app.ctSetConvo('family',intro.key),true);assert.equal(app.ctConvoTotal,5);assert.equal(app.ctConvoBrowseTitle,'Renly / Intro (RenlyP1)');
    assert.deepEqual(Array.from(app.ctRows),[cSin,a,gender,missing,c]);assert.equal(app.ctRows[0],cSin,'worksheet rows place C_Sin before C');
    assert.equal(a.recordId,gender.recordId);assert.notEqual(a.id,gender.id);assert.equal(app.ctRows[2],gender);
    app.ctSelectedFilters=['missing'];assert.deepEqual(Array.from(app.ctRows),[missing]);app.ctSearch='No match';app.ctApplySearch();assert.equal(app.ctRows.length,0);
    app.ctResetFilters();assert.ok(app.ctSelectedFilters.includes('unchanged'));assert.equal(app.ctRows.length,5);
    assert.deepEqual(clone(app.ctCounts),counts);assert.deepEqual(app.ctUnits,before);
    assert.equal(app.ctConvoRelation(a).label,'ID match');assert.match(app.ctConvoRelation(a).tooltip,/RenlyP1/);assert.match(app.ctConvoRelation(a).tooltip,/Matched NPC aliases: Renly/);
    assert.match(app.ctConvoRelation(a).tooltip,/does not identify the speaker or conversation order/);assert.equal(app.ctConvoRelation(app.other).label,'');
});

test('Convo relationship labels describe shared family NPC evidence rather than each turn actor',()=>{
    const {app,convoIndex,intro,farewell,unknown,a,cSin,missing,bye,unassigned}=convoUiHarness(),renly='Metadata/NPC/Renly',una='Metadata/NPC/Una';
    const participants=[{key:'renly',label:'Renly',references:[renly]},{key:'una',label:'Una',references:[una]}],
        multi={reason:'npc-anchor',references:[renly,una],participants,unresolved:[],ambiguous:[]};
    intro.npcEvidence=multi;
    for(const row of intro.units)convoIndex.memberships.get(row.id).npcEvidence=multi;
    cSin.metadata={NPC:una};missing.metadata={NPC:'',Character:'Metadata/Characters/Dex/DexFour'};
    const relation=app.ctConvoRelation(a);assert.equal(relation.label,'NPC + ID match');assert.match(relation.tooltip,/ID anchor: RenlyP1/);
    assert.match(relation.tooltip,/Family NPCs: Renly, Una/);assert.ok(relation.tooltip.includes(renly));assert.ok(relation.tooltip.includes(una));
    assert.deepEqual(app.ctConvoRelation(cSin),relation);assert.deepEqual(app.ctConvoRelation(missing),relation,'Player and other-NPC turns use whole-family evidence');
    assert.match(app.ctConvoTooltip(intro),/Family NPCs: Renly, Una/);
    const single={...multi,reason:'npc',references:[renly],participants:participants.slice(0,1)};farewell.npcEvidence=single;
    Object.assign(convoIndex.memberships.get(bye.id),{npcEvidence:single,aliases:[],aliasType:''});
    assert.equal(app.ctConvoRelation(bye).label,'NPC reference');assert.doesNotMatch(app.ctConvoRelation(bye).tooltip,/Matched NPC aliases/);
    const unresolved={reason:'unresolved-references',references:['Metadata/NPC/Omitted'],participants:[],unresolved:['Metadata/NPC/Omitted'],ambiguous:[]};
    unknown.npcEvidence=unresolved;convoIndex.memberships.get(unassigned.id).npcEvidence=unresolved;
    assert.equal(app.ctConvoRelation(unassigned).label,'ID family');assert.match(app.ctConvoRelation(unassigned).tooltip,/Unresolved NPC references: Metadata\/NPC\/Omitted/);
    assert.match(app.ctConvoRelation(unassigned).tooltip,/complete family/);
});

test('hint-based Convo parents retain complete worklists, hidden severity and workspace totals',async()=>{
    const h=convoUiHarness(),{app,window,names,cSin,a,gender,missing,c,una,bye,unassigned}=h;names.fields[0].source='Renly';
    const unaName=clone(names);unaName.id=JSON.stringify(['normal','NPCs','Metadata/NPC/Una']);unaName.recordId='Metadata/NPC/Una';unaName.fields[0].source='Una';
    for(const row of [cSin,a,c,una])row.metadata={NPC:unaName.recordId};
    missing.metadata={NPC:'',Character:'Metadata/Characters/Dex/DexFour'};bye.metadata={NPC:names.recordId};unassigned.metadata={NPC:''};
    app.ctUnits=[...app.ctUnits.filter(row=>row!==h.reply),unaName];app._ctUnitIndex=new Map(app.ctUnits.map(row=>[row.id,row]));
    app._ctNpcIndex=await window.ClientTextNpcIndex.buildNpcIndex(app.ctUnits);
    app._ctConvoIndex=await window.ClientTextConvoIndex.buildConvoIndex(app.ctUnits,app._ctNpcIndex);app.ctRevision++;
    const index=app._ctConvoIndex,intro=index.familyByKey.get('RenlyP1_Intro'),parent=index.parentByKey.get(intro.parentKey),
        renly=index.parents.find(parent=>parent.label==='Renly'),counts=clone(app.ctCounts),identities=app.ctUnits.map(row=>row.id);
    assert.equal(parent.label,'Una');assert.equal(await app.ctSetBrowseMode('convo'),true);
    assert.equal(await app.ctSetConvo('family',intro.key),true);assert.deepEqual(Array.from(app.ctRows),[cSin,a,gender,missing,c]);
    assert.equal(app.ctConvoTotal,5);assert.equal(app.ctConvoBrowseTitle,'Una / Intro (RenlyP1)');
    assert.equal(await app.ctSetConvo('parent',parent.key),true);assert.deepEqual(Array.from(app.ctRows),[cSin,a,gender,missing,c,una]);
    app.ctSearch='no visible rows';app.ctApplySearch();assert.equal(app.ctRows.length,0);
    assert.equal(app.ctConvoSeverities.get(app.ctConvoNodeKey('parent',parent.key)),'error');
    assert.equal(app.ctConvoSeverities.get(app.ctConvoNodeKey('family',intro.key)),'error');
    assert.equal(app.ctConvoSeverities.get(app.ctConvoNodeKey('parent',renly.key)),'');
    assert.deepEqual(clone(app.ctCounts),counts);assert.deepEqual(app.ctUnits.map(row=>row.id),identities);
    app.ctSearch='';app.ctApplySearch();assert.equal(await app.ctSetConvo('all'),true);assert.equal(app.ctConvoTotal,index.units.length);
});

test('Convo tree search temporarily reveals matching children and preserves stored expansion and selection',async()=>{
    const {app,intro,farewell,unknown,names,unassigned}=convoUiHarness();await app.ctSetBrowseMode('convo');
    assert.deepEqual(Array.from(app.ctConvoTree,row=>row.type),['parent','parent','parent']);
    app.ctConvoToggle('renly');const expanded=app.ctConvoExpanded.slice();assert.equal(app.ctConvoTree.filter(row=>row.type==='family').length,2);
    await app.ctSetConvo('family',intro.key);app.ctConvoFilter='Intro';
    assert.deepEqual(Array.from(app.ctConvoTree,row=>[row.type,row.node.key]),[['parent','renly'],['family',intro.key]]);assert.equal(app.ctConvoToggle('renly'),false);
    app.ctConvoFilter='Renly';assert.deepEqual(Array.from(app.ctConvoTree.filter(row=>row.type==='family'),row=>row.node.key),[farewell.key,intro.key]);
    app.ctSaved={[names.id]:{values:{[fieldId]:'เรนลี'},reviewed:{},revision:1}};app.ctRevision++;app.ctConvoFilter='เรน';assert.equal(app.ctConvoTree.length,3);
    app.ctConvoFilter='Nameless_Story_A1';assert.deepEqual(Array.from(app.ctConvoTree,row=>row.node.key),['unassigned',unknown.key]);
    assert.equal(app.ctConvoRelation(unassigned).label,'ID family');assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('family',intro.key));
    app.ctConvoFilter='';assert.deepEqual(Array.from(app.ctConvoExpanded),Array.from(expanded));assert.equal(app.ctConvoTree.filter(row=>row.type==='family').length,2);
    app.ctConvoToggle('renly');assert.equal(app.ctConvoTree.filter(row=>row.type==='family').length,0);assert.equal(app.ctConvoTree.filter(row=>row.focused).length,1);
    assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('family',intro.key),'collapsing an NPC retains its selected family and current editor');
    app._ctConvoIndex={...app._ctConvoIndex,units:[]};app.ctRevision++;assert.equal(app.ctConvoTree.length,0);
});

test('Convo tree arrows, expansion and typeahead move focus separately from checkpointed activation',async()=>{
    const {app,intro,farewell}=convoUiHarness();await app.ctSetBrowseMode('convo');const focuses=[];let checkpoints=0;
    app.ctFlushDraft=async()=>{checkpoints++;return true;};app.ctConvoFocus=row=>{app.ctConvoFocusKey=row.key;focuses.push(row.key);return true;};
    const key=(value,targetKey=app.ctConvoFocusKey)=>({...rowEvent(value),target:{closest:selector=>selector==='[data-convo-key]'?{dataset:{convoKey:targetKey}}:null}});
    app.ctConvoFocusKey=app.ctConvoNodeKey('parent','renly');assert.equal(app.ctConvoTreeKeydown(key('ArrowRight')),true);assert.deepEqual(Array.from(app.ctConvoExpanded),['renly']);
    assert.equal(app.ctConvoTreeKeydown(key('ArrowRight')),true);assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('family',farewell.key));
    app.ctConvoTreeKeydown(key('ArrowDown'));assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('family',intro.key));assert.equal(checkpoints,0);assert.equal(app.ctConvoSelection,'all');
    await app.ctConvoTreeKeydown(key('Enter'));assert.equal(checkpoints,1);assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('family',intro.key));
    app.ctConvoTreeKeydown(key('ArrowLeft'));assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('parent','renly'));
    app.ctConvoTreeKeydown(key('ArrowLeft'));assert.equal(app.ctConvoExpanded.length,0);app.ctConvoTreeKeydown(key('Home'));assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('parent','unassigned'));
    app.ctConvoTreeKeydown(key('u'));assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('parent','una'));app.ctConvoTreeKeydown(key('End'));assert.equal(app.ctConvoFocusKey,app.ctConvoNodeKey('parent','una'));
    await app.ctConvoTreeKeydown(key(' '));assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('parent','una'));assert.equal(checkpoints,2);
    assert.ok(focuses.length>4);
});

test('Convo chevrons focus their parent and retain selected children without checkpointing or stealing hidden-view focus',async()=>{
    const {app,intro}=convoUiHarness();await app.ctSetBrowseMode('convo');app.ctConvoToggle('renly');await app.ctSetConvo('family',intro.key);
    const focused=[];let checkpoints=0;app.ctFlushDraft=async()=>{checkpoints++;return true;};
    app.$refs.ctConvoTree={querySelectorAll:()=>app.ctConvoTree.map(row=>({dataset:{convoKey:row.key},focus(){focused.push(row.key);}}))};
    const child=app.ctConvoTree.find(row=>row.node.key===intro.key);assert.equal(app.ctConvoFocus(child),true);
    assert.equal(app.ctConvoToggle('renly'),true);assert.equal(focused.at(-1),app.ctConvoNodeKey('parent','renly'));assert.equal(app.ctConvoExpanded.length,0);
    assert.equal(app.ctConvoSelection,child.key);assert.equal(checkpoints,0);
    const native={...rowEvent('Enter'),target:{closest:selector=>selector==='button'?{}:{dataset:{convoKey:app.ctConvoNodeKey('parent','renly')}}}};
    assert.equal(app.ctConvoTreeKeydown(native),false);assert.equal(native.defaultPrevented,undefined,'native chevron activation is retained');
    app.ctBrowseMode='npcs';const count=focused.length;app.ctConvoToggle('renly');assert.equal(focused.length,count);
});

test('three browse modes restore independent Convo state, query, filters, sorting, page and scroll',async()=>{
    const {app,intro}=convoUiHarness({ctSheet:'sheet',ctSearch:'sheet text',ctAppliedSearch:'sheet text',ctSelectedFilters:['saved'],ctPage:2}),
        region={scrollTop:0,scrollLeft:19,clientHeight:100,scrollHeight:100};app.$refs.ctFileTableRegion=region;
    await app.ctSetBrowseMode('npcs');await app.ctSetNpc('renly');app.ctSearch='npc text';app.ctAppliedSearch='npc text';
    await app.ctSetBrowseMode('convo');await app.ctSetConvo('family',intro.key);app.ctConvoToggle('renly');
    Object.assign(app,{ctConvoFilter:'Intro',ctConvoFocusKey:app.ctConvoNodeKey('family',intro.key),ctSearch:'convo text',ctAppliedSearch:'convo text',ctSelectedFilters:['missing'],ctSort:'filename',ctSortDir:'desc',ctPage:3});region.scrollLeft=72;
    await app.ctSetBrowseMode('sheets');assert.equal(app.ctSheet,'sheet');assert.equal(app.ctSearch,'sheet text');assert.deepEqual(Array.from(app.ctSelectedFilters),['saved']);assert.equal(region.scrollLeft,19);
    await app.ctSetBrowseMode('npcs');assert.equal(app.ctSearch,'npc text');assert.equal(app.ctNpcSelection,'renly');
    await app.ctSetBrowseMode('convo');assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('family',intro.key));assert.deepEqual(Array.from(app.ctConvoExpanded),['renly']);assert.equal(app.ctConvoFilter,'Intro');
    assert.equal(app.ctSearch,'convo text');assert.deepEqual(Array.from(app.ctSelectedFilters),['missing']);assert.equal(app.ctSort,'filename');assert.equal(app.ctSortDir,'desc');assert.equal(app.ctPage,3);assert.equal(region.scrollLeft,72);
    await app.ctShowAllLoaded();assert.equal(app.ctBrowseMode,'sheets');assert.equal(app.ctRows.length,app.ctUnits.length);
    app.ctFence();assert.equal(app._ctConvoIndex,null);assert.equal(app.ctConvoSelection,'all');assert.equal(app.ctConvoExpanded.length,0);assert.equal(app.ctConvoFocusKey,'');
});

test('all three navigation lists restore independent offsets after hidden panels clamp their scroll',async()=>{
    const {app}=convoUiHarness(),sheets={scrollTop:129,scrollLeft:5},npcs={scrollTop:0,scrollLeft:0},convo={scrollTop:0,scrollLeft:0},table={scrollTop:0,scrollLeft:0,clientHeight:100,scrollHeight:100};
    Object.assign(app.$refs,{ctSheetList:sheets,ctNpcList:npcs,ctConvoList:convo,ctFileTableRegion:table});
    // Simulate hidden panels losing overflow as another view's snapshot
    // restores its own filter and expansion fields.
    app.$nextTick=async()=>{for(const [mode,list] of [['sheets',sheets],['npcs',npcs],['convo',convo]])if(mode!==app.ctBrowseMode){list.scrollTop=0;list.scrollLeft=0;}};
    await app.ctSetBrowseMode('npcs');npcs.scrollTop=321;npcs.scrollLeft=2;
    await app.ctSetBrowseMode('convo');convo.scrollTop=777;convo.scrollLeft=8;
    await app.ctSetBrowseMode('sheets');assert.deepEqual([sheets.scrollTop,sheets.scrollLeft],[129,5]);assert.equal(convo.scrollTop,0);
    await app.ctSetBrowseMode('npcs');assert.deepEqual([npcs.scrollTop,npcs.scrollLeft],[321,2]);
    await app.ctSetBrowseMode('convo');assert.deepEqual([convo.scrollTop,convo.scrollLeft],[777,8]);assert.deepEqual([table.scrollTop,table.scrollLeft],[0,0]);
    assert.deepEqual(clone(app._ctBrowseViews.convo.scroll.navigation),{top:777,left:8});
});

test('Convo selection failures and delayed focus or navigation cannot alter a replacement family or scope',async()=>{
    const {app,intro,farewell,a,missing}=convoUiHarness({ctDraftDirty:true}),values=app.ctValues;await app.ctSetBrowseMode('convo');await app.ctSetConvo('family',intro.key);
    app.ctFlushDraft=async()=>false;assert.equal(await app.ctSetConvo('family',farewell.key),false);assert.equal(app.ctConvoSelection,app.ctConvoNodeKey('family',intro.key));assert.equal(app.ctValues,values);
    app.ctFlushDraft=async()=>true;app.ctEditor=true;app.ctSelectedFilters=['missing'];app.ctValues[fieldId]='Correction';app.ctSave=async()=>true;
    const selections=[];app.ctSelect=async unit=>{selections.push(unit.id);app.ctSelection=unit.id;return true;};
    assert.equal(await app.ctSaveAndNavigate(),true);assert.deepEqual(selections,[missing.id],'the filtered anchor navigates only within the selected family');
    app.ctSelection=a.id;const pending=deferred();app.ctSave=()=>pending.promise;const moving=app.ctSaveAndNavigate();await settle();await app.ctSetConvo('family',farewell.key);pending.resolve(true);
    assert.equal(await moving,false);assert.equal(app.ctSelection,a.id);assert.equal(selections.length,1);
    app.ctEditor=false;const callbacks=[];app.$nextTick=callback=>{if(callback)callbacks.push(callback);};app.$refs.ctConvoTree={querySelectorAll:()=>[]};
    const row={key:app.ctConvoNodeKey('parent','renly')};app.ctConvoFocus(row);let focus=0;
    app.$refs.ctConvoTree={querySelectorAll:()=>[{dataset:{convoKey:row.key},focus(){focus++;}}]};app.ctWorkspace={scope:{...scope,groupId:'new-convo-scope'}};
    callbacks.forEach(callback=>callback());assert.equal(focus,0);assert.equal(app.ctValues[fieldId],'Correction');
});

test('Convo parent and child severities include all committed members and never ordinary NPC name or audio rows',async()=>{
    const {app,intro,farewell,a,missing,names,dialogue,bye}=convoUiHarness();await app.ctSetBrowseMode('convo');await app.ctSetConvo('family',farewell.key);
    const before=clone(app.ctUnits),parent=app.ctConvoNodeKey('parent','renly'),child=app.ctConvoNodeKey('family',intro.key),other=app.ctConvoNodeKey('family',farewell.key);
    app.ctSearch='Hidden';app.ctApplySearch();app.ctSelectedFilters=['unchanged'];assert.equal(app.ctConvoSeverities.get(parent),'error');assert.equal(app.ctConvoSeverities.get(child),'error');assert.equal(app.ctConvoSeverities.get(other),'');
    app.ctSaved={[missing.id]:{values:{[fieldId]:'Complete reply'},reviewed:{},revision:1}};app.ctRevision++;
    app.ctDiagnostics={[a.id]:[{severity:'warning'}],[bye.id]:[{severity:'error'}],[names.id]:[{severity:'error'}],[dialogue.id]:[{severity:'error'}]};
    assert.equal(app.ctConvoSeverities.get(child),'warning');assert.equal(app.ctConvoSeverities.get(other),'error');assert.equal(app.ctConvoSeverities.get(parent),'error');
    app.ctDiagnostics={[names.id]:[{severity:'error'}],[dialogue.id]:[{severity:'error'}]};assert.equal(app.ctConvoSeverities.get(parent),'');
    assert.equal(app.ctNpcSeverities.get('renly'),'error','ordinary NPC severity remains independently derived');assert.deepEqual(app.ctUnits,before);
});

test('NPC sidebar severity uses red before yellow and clears only after its committed work or findings resolve',()=>{
    const {app,topic,dialogue,reply,gender,una}=npcUiHarness();topic.fields[0].outdated=true;
    const before=clone(app.ctUnits);app.ctDiagnostics={[dialogue.id]:[{severity:'warning'}],[gender.id]:[{severity:'error'}],[una.id]:[{severity:'warning'}]};
    assert.equal(app.ctNpcSeverities.get('renly'),'error');assert.equal(app.ctNpcSeverities.get('una'),'warning');
    app.ctSaved={[reply.id]:{values:{[fieldId]:'Completed reply'},reviewed:{},revision:1}};app.ctRevision++;
    assert.equal(app.ctStatus(reply).missing,false);assert.equal(app.ctNpcSeverities.get('renly'),'error','a retained error still outranks Outdated and Warning');
    app.ctDiagnostics={[dialogue.id]:[{severity:'warning'}],[una.id]:[{severity:'warning'}]};
    assert.equal(app.ctNpcSeverities.get('renly'),'warning');
    app.ctSaved={...app.ctSaved,[topic.id]:{values:S.valuesFor(topic),reviewed:{[fieldId]:S.sourceHash(topic.fields[0].source)},revision:1}};app.ctRevision++;
    assert.equal(app.ctStatus(topic).outdated,false);assert.equal(app.ctNpcSeverities.get('renly'),'warning','a retained warning survives an unrelated save or reviewed field');
    app.ctDiagnostics={[una.id]:[{severity:'warning'}]};assert.equal(app.ctNpcSeverities.get('renly'),'');assert.equal(app.ctNpcSeverities.get('una'),'warning');
    app.ctSaved={...app.ctSaved,[dialogue.id]:{values:{[fieldId]:'A saved correction'},reviewed:{},revision:1}};app.ctRevision++;
    assert.equal(app.ctStatus(reply).saved,true);assert.equal(app.ctStatus(dialogue).revised,true);assert.equal(app.ctNpcSeverities.get('renly'),'','Saved and Revised are neutral');
    app.ctDiagnostics={};assert.equal(app.ctNpcSeverities.get('una'),'');assert.deepEqual(app.ctUnits,before);
});

test('Sheet sidebar severity includes hidden committed work and findings, with errors above warnings and drafts excluded',()=>{
    const {app,dialogue,reply,topic}=npcUiHarness({ctSheet:'another sheet',ctSheetFilter:'No matching sheet',
        ctSearch:'No matching text',ctAppliedSearch:'No matching text',ctSelectedFilters:['unchanged']});
    topic.fields[0].outdated=true;
    const before=clone(app.ctUnits),key=unit=>JSON.stringify([unit.role,unit.sheet]);
    app.ctDiagnostics={[dialogue.id]:[{severity:'warning'}],[reply.id]:[{severity:'warning'}]};
    assert.equal(app.ctRows.length,0);assert.equal(app.ctSheetSeverities.get(key(reply)),'error');
    assert.equal(app.ctSheetSeverities.get(key(dialogue)),'warning');assert.equal(app.ctSheetSeverities.get(key(topic)),'warning');
    app.ctSelection=reply.id;app.ctValues={[fieldId]:'Only a draft'};app.ctDraftDirty=true;
    assert.equal(app.ctSheetSeverities.get(key(reply)),'error');
    app.ctSaved={[reply.id]:{values:{[fieldId]:'Saved complete'},reviewed:{},revision:1}};app.ctRevision++;
    assert.equal(app.ctSheetSeverities.get(key(reply)),'warning','saving leaves the retained scan warning visible');
    app.ctDiagnostics={[dialogue.id]:[{severity:'warning'},{severity:'error'}]};
    assert.equal(app.ctSheetSeverities.get(key(dialogue)),'error');assert.equal(app.ctSheetSeverities.get(key(reply)),'filled');
    app.ctDiagnostics={};app.ctSelection=dialogue.id;app.ctValues={[fieldId]:''};
    assert.equal(app.ctSheetSeverities.get(key(dialogue)),'','blank drafts do not change the sidebar');
    app.ctSaved={...app.ctSaved,[topic.id]:{values:S.valuesFor(topic),reviewed:{[fieldId]:S.sourceHash(topic.fields[0].source)},revision:1},
        [dialogue.id]:{values:{[fieldId]:'Saved correction'},reviewed:{},revision:1}};app.ctRevision++;
    assert.equal(app.ctSheetSeverities.get(key(topic)),'reviewed');assert.equal(app.ctSheetSeverities.get(key(dialogue)),'revised','Reviewed and Revised have their own sheet colours');
    assert.deepEqual(app.ctUnits,before);
});

test('offline imported completion fills drive filters and counters without creating authored records or changing the workload',()=>{
    const rows=['filled','reviewed','revised','unchanged','missing','outdated'].map(color=>{
        const original=namedUnit(color,'English',color==='missing'?'':'Imported',color==='outdated');
        original.fields[0].originalFill=S.FILLS[color] || null;return original;
    }),snapshot=JSON.stringify(rows),localScope={...scope,groupId:'local:test:colors',versionId:'local:test:colors'};
    const {app,mixin}=listHarness({ctWorkspace:{scope:localScope},ctUnits:rows,ctSaved:{},pageSize:20,
        _ctWorkUnits:new Map(rows.slice(4).map(unit=>[unit.id,unit]))});
    assert.deepEqual(clone(app.ctCounts),{total:6,missing:1,outdated:1,saved:3,revised:1,unchanged:1});
    for(const [filter,expected] of [['saved',['filled','reviewed','revised']],['revised',['revised']],['unchanged',['unchanged']]]){
        app.ctSelectedFilters=[filter];assert.deepEqual(Array.from(app.ctRows,unit=>unit.recordId),expected);
    }
    const purple=rows[2];app.ctSelection=purple.id;app.ctValues={[fieldId]:'Unsaved edit'};app.ctDraftDirty=true;
    assert.equal(app.ctStatus(purple).revised,true);assert.equal(app.ctCounts.saved,3,'Drafts do not change imported completion');
    assert.equal(app.ctRowStatusClasses(purple).isRevised,true);
    app.ctSaved={[purple.id]:{values:S.valuesFor(purple),reviewed:{}}};
    assert.equal(app.ctStatus(purple).revised,true,'An unchanged explicit Save retains imported purple');
    assert.deepEqual(clone(mixin.computed.ctWorkProgress.call(app)),{total:2,resolved:0,percent:0});
    assert.equal(JSON.stringify(rows),snapshot);
    app.ctSaved={};app.ctWorkspace={scope:clone(scope)};
    assert.equal(app.ctStatus(purple).saved,false,'Cached private interpretation cannot leak into an online workspace');
    assert.equal(app.ctCounts.saved,0);assert.equal(app.ctCounts.revised,0);
    app.ctWorkspace={scope:localScope};
    assert.equal(app.ctStatus(purple).saved,true,'Reopening a private workspace re-derives its imported completion');
    assert.deepEqual(clone(app.ctSaved),{});
});

test('Sheet sidebar keeps grey distinct from no colour, uses all six priorities, and labels completed work',()=>{
    const neutral=namedUnit('Neutral'),grey=namedUnit('Grey'),green=namedUnit('Green'),purple=namedUnit('Purple'),orange=namedUnit('Orange'),red=namedUnit('Red');
    for(const [index,current] of [neutral,grey,green,purple,orange,red].entries()){
        current.sheet='Sheet '+index;current.id=JSON.stringify([current.role,current.sheet,current.recordId]);
    }
    grey.fields[0].target='';grey.fields[0].originalMissing=true;grey.fields[0].required=true;
    green.fields[0].outdated=true;orange.fields[0].outdated=true;
    red.fields[0].target='';red.fields[0].required=true;red.fields[0].originalMissing=true;
    const saved={[neutral.id]:{values:S.valuesFor(neutral)},[grey.id]:{values:{[fieldId]:'Completed'}},
        [green.id]:{values:S.valuesFor(green),reviewed:{[fieldId]:S.sourceHash(green.fields[0].source)}},[purple.id]:{values:{[fieldId]:'Revised'}}};
    const {app}=listHarness({ctUnits:[neutral,grey,green,purple,orange,red],ctSaved:saved,ctDiagnostics:{}}),key=current=>JSON.stringify([current.role,current.sheet]);
    assert.deepEqual([red,orange,purple,green,grey,neutral].map(current=>app.ctSheetSeverities.get(key(current))),['error','warning','revised','reviewed','filled','']);
    assert.equal(app.ctSheetSeverityLabel({key:key(grey)}),'Completed Missing translation in this sheet');
    assert.equal(app.ctSheetSeverityLabel({key:key(neutral)}),'');
    // Combine records on a single sheet and remove the leading colour in turn.
    for(const current of app.ctUnits){current.sheet='Mixed';current.id=JSON.stringify([current.role,current.sheet,current.recordId]);}
    app.ctSaved={[neutral.id]:{values:S.valuesFor(neutral)},[grey.id]:{values:{[fieldId]:'Completed'}},
        [green.id]:{values:S.valuesFor(green),reviewed:{[fieldId]:S.sourceHash(green.fields[0].source)}},[purple.id]:{values:{[fieldId]:'Revised'}}};
    for(const [current,color] of [[red,'error'],[orange,'warning'],[purple,'revised'],[green,'reviewed'],[grey,'filled'],[neutral,'']]){
        assert.equal(app.ctSheetSeverities.get(key(current)),color);app.ctUnits=app.ctUnits.filter(unit=>unit!==current);
    }
});

test('Sheet sidebar keeps same-named workbook roles separate and resets severity on a workspace fence',()=>{
    const normal=namedUnit('Shared'),gender={...namedUnit('Shared'),id:JSON.stringify(['gender','ClientStrings','Shared']),role:'gender'},
        {app}=listHarness({ctUnits:[normal,gender],ctDiagnostics:{[normal.id]:[{severity:'warning'}],[gender.id]:[{severity:'error'}]}}),
        sheets=[{key:JSON.stringify(['normal','ClientStrings']),name:'ClientStrings',role:'normal'},
            {key:JSON.stringify(['gender','ClientStrings']),name:'ClientStrings',role:'gender'}];
    assert.equal(app.ctSheetSeverities.get(sheets[0].key),'warning');assert.equal(app.ctSheetSeverities.get(sheets[1].key),'error');
    assert.equal(app.ctSheetSeverityLabel(sheets[0]),'Outdated or Warning in this sheet');
    assert.equal(app.ctSheetTooltip(sheets[1]),'ClientStrings\nGender workbook\nMissing or Error in this sheet');
    app.ctDiagnostics={[normal.id]:[{severity:'error'}]};
    assert.equal(app.ctSheetSeverities.get(sheets[0].key),'error');assert.equal(app.ctSheetSeverities.get(sheets[1].key),'');
    app.ctFence();assert.equal(app.ctSheetSeverities.size,0);
    app.ctUnits=[gender];assert.equal(app.ctSheetSeverities.get(sheets[1].key),'','old findings cannot color a reopened workbook');
});

test('NPC sidebar severity includes related records hidden by every browsing filter and excludes draft-only changes',()=>{
    const {app,dialogue,reply}=npcUiHarness({ctBrowseMode:'npcs',ctNpcSelection:'renly',ctNpcKind:'names',ctNpcFilter:'No matching NPC',
        ctSearch:'No matching text',ctAppliedSearch:'No matching text',ctSelectedFilters:['unchanged']});
    const before=clone(app.ctUnits);assert.equal(app.ctRows.length,0);assert.equal(app.ctNpcFilteredGroups.length,0);
    assert.equal(app.ctNpcSeverities.get('renly'),'error','hidden missing conversation text still colors the NPC');
    app.ctSelection=reply.id;app.ctValues={[fieldId]:'Unsaved complete reply'};app.ctDraftDirty=true;
    assert.equal(app.ctNpcSeverities.get('renly'),'error','an unsaved completion does not resolve committed Missing');
    app.ctSaved={[reply.id]:{values:{[fieldId]:'Committed complete reply'},reviewed:{},revision:1}};app.ctRevision++;
    assert.equal(app.ctNpcSeverities.get('renly'),'');app.ctSelection=dialogue.id;app.ctValues={[fieldId]:''};
    assert.equal(app.ctNpcSeverities.get('renly'),'','a blank draft does not manufacture committed Missing');
    app.ctDiagnostics={[dialogue.id]:[{severity:'error'}]};assert.equal(app.ctNpcSeverities.get('renly'),'error','hidden scan errors also contribute');
    assert.deepEqual(app.ctUnits,before);
});

test('NPC sidebar severity preserves full cross-sheet identities and contributes shared records to every related group',()=>{
    const {app,index,topic,dialogue,reply,gender}=npcUiHarness();
    app.ctSaved={[reply.id]:{values:{[fieldId]:'Complete'},reviewed:{},revision:1}};
    index.groups[0].units=index.groups[0].units.filter(unit=>unit!==gender);index.groups[1].units.push(gender);
    index.memberships.set(gender.id,new Map([['una',{kind:'dialogue',aliases:['Una']}]]));
    const before=clone(app.ctUnits);assert.equal(dialogue.recordId,gender.recordId);assert.notEqual(dialogue.id,gender.id);
    app.ctDiagnostics={[dialogue.id]:[{severity:'error'}]};assert.equal(app.ctNpcSeverities.get('renly'),'error');assert.equal(app.ctNpcSeverities.get('una'),'');
    app.ctDiagnostics={[gender.id]:[{severity:'warning'}]};assert.equal(app.ctNpcSeverities.get('renly'),'');assert.equal(app.ctNpcSeverities.get('una'),'warning');
    index.groups[1].units.push(topic);index.memberships.get(topic.id).set('una',{kind:'topics',aliases:[]});app.ctRevision++;
    app.ctDiagnostics={[topic.id]:[{severity:'error'}]};assert.equal(app.ctNpcSeverities.get('renly'),'error');assert.equal(app.ctNpcSeverities.get('una'),'error');
    app.ctDiagnostics={[topic.id]:[{severity:'warning'}]};assert.equal(app.ctNpcSeverities.get('renly'),'warning');assert.equal(app.ctNpcSeverities.get('una'),'warning');
    assert.deepEqual(app.ctUnits,before);
});

test('NPC sidebar severity is discarded with its scoped index before another workspace reuses record IDs',()=>{
    const {app,dialogue}=npcUiHarness();app.ctDiagnostics={[dialogue.id]:[{severity:'error'}]};assert.equal(app.ctNpcSeverities.get('renly'),'error');
    app.ctFence();assert.equal(app.ctNpcSeverities.size,0);
    const replacement={...dialogue,fields:dialogue.fields.map(field=>({...field,target:'',originalMissing:true}))},group={key:'new-npc',label:'New NPC',paths:[],npcUnits:[],units:[replacement]};
    app.ctWorkspace={scope:{...scope,accountId:'other-account',game:'poe1',groupId:'other-group',language:'German'}};app.ctActive=true;
    app.ctUnits=[replacement];app._ctUnitIndex=new Map([[replacement.id,replacement]]);app._ctNpcIndex={groups:[group],groupByKey:new Map([[group.key,group]]),
        units:[replacement],unassigned:[],memberships:new Map([[replacement.id,new Map([[group.key,{kind:'dialogue',aliases:[]}]])]])};app.ctRevision++;
    assert.equal(app.ctNpcSeverities.has('renly'),false);assert.equal(app.ctNpcSeverities.get('new-npc'),'error');assert.equal(Object.keys(app.ctDiagnostics).length,0);
    assert.equal(Object.keys(app.ctSaved).length,0);
});

test('NPC browse preserves full record identity, all-status context, classifications and workspace counts',async()=>{
    const {app,index,names,topic,dialogue,reply,gender,una,unassigned,other}=npcUiHarness(),before=clone(app.ctUnits),counts=clone(app.ctCounts);
    app.ctSelectedFilters=['missing'];assert.equal(await app.ctSetBrowseMode('npcs'),true);
    assert.ok(app.ctSelectedFilters.includes('unchanged'));assert.equal(app.ctNpcTotal,7);assert.equal(app.ctNpcBrowseTitle,'All NPC text');
    assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),index.units.map(unit=>unit.id));assert.equal(app.ctRows.includes(other),false);
    assert.equal(await app.ctSetNpc('renly'),true);assert.equal(app.ctNpcTotal,5);assert.equal(app.ctNpcBrowseTitle,'Renly');
    assert.deepEqual(Array.from(app.ctNpcKindOptions,option=>[option.key,option.count]),[['',5],['names',1],['topics',1],['dialogue',2],['conversations',1]]);
    assert.equal(app.ctRows.find(unit=>unit.id===gender.id),gender);assert.equal(app.ctRows.find(unit=>unit.id===dialogue.id),dialogue);
    assert.equal(dialogue.recordId,reply.recordId);assert.notEqual(dialogue.id,reply.id);assert.notEqual(dialogue.id,gender.id);
    app.ctSelectedFilters=['missing'];assert.deepEqual(Array.from(app.ctRows),[reply]);
    app.ctSelectedFilters=['unchanged','missing'];app.ctSearch='RenlyIntro';app.ctApplySearch();assert.equal(app.ctRows.length,3);
    assert.equal(await app.ctSetNpcKind('conversations'),true);assert.deepEqual(Array.from(app.ctRows),[reply]);
    assert.equal(app.ctNpcTotal,5,'category/search/status filters do not change the total context count');
    assert.equal(app.ctSortValue(reply,'row'),5);assert.deepEqual(clone(app.ctCounts),counts);assert.deepEqual(app.ctUnits,before);
    assert.equal(app.ctNpcRelation(names).label,'Exact link');assert.equal(app.ctNpcRelation(topic).label,'Exact link');
    assert.equal(app.ctNpcRelation(dialogue).label,'ID match');assert.match(app.ctNpcRelation(reply).tooltip,/does not identify the speaker or conversation order/);
    app.ctNpcFilter='  meTADATA/npc/uNA  ';assert.deepEqual(Array.from(app.ctNpcFilteredGroups),[index.groups[1]]);
    assert.equal(await app.ctSetNpc('unassigned'),true);assert.equal(app.ctNpcBrowseTitle,'Unassigned dialogue');
    assert.equal(await app.ctSetNpcKind(''),true);app.ctSearch='';app.ctApplySearch();assert.deepEqual(Array.from(app.ctRows),[unassigned]);
    assert.equal(app.ctNpcRelation(unassigned).label,'Unassigned');assert.equal(app.ctNpcKindLabel(una),'Dialogue');
    assert.ok(app.ctNpcGroupTooltip(index.groups[0]).includes('Metadata/NPC/Renly'));
});

test('NPC relationship labels distinguish explicit references, partial matches and absent-hint ID fallback',()=>{
    const {app,index,dialogue,reply,gender,unassigned}=npcUiHarness(),renly='Metadata/NPC/Renly',una='Metadata/NPC/Una',
        missing='Metadata/NPC/Missing',ambiguous='Metadata/NPC/Ambiguous';
    index.referenceEvidence=new Map([
        [dialogue.id,{references:[renly,una,missing,ambiguous],unresolved:[missing],ambiguous:[ambiguous]}],
        [reply.id,{references:[],unresolved:[],ambiguous:[]}],
        [unassigned.id,{references:[missing,ambiguous],unresolved:[missing],ambiguous:[ambiguous]}]
    ]);
    index.memberships.set(dialogue.id,new Map([['renly',{kind:'dialogue',aliases:[],references:[renly]}],['una',{kind:'dialogue',aliases:[],references:[una]}]]));
    index.memberships.set(reply.id,new Map());app.ctNpcSelection='una';
    let relation=app.ctNpcRelation(dialogue);assert.equal(relation.label,'NPC reference');assert.match(relation.tooltip,/Linked to Una/);
    assert.ok(relation.tooltip.includes(una));assert.equal(relation.tooltip.includes(renly),false);
    assert.ok(relation.tooltip.includes('Unresolved NPC references: '+missing));assert.ok(relation.tooltip.includes('Ambiguous NPC references: '+ambiguous));
    app.ctNpcSelection='all';relation=app.ctNpcRelation(dialogue);assert.match(relation.tooltip,/Linked to Renly, Una/);
    assert.equal(app.ctNpcRelation(reply).label,'Unassigned');assert.match(app.ctNpcRelation(reply).tooltip,/NPC reference is blank/);
    assert.match(app.ctNpcRelation(unassigned).tooltip,/No unique NPC reference/);assert.ok(app.ctNpcRelation(unassigned).tooltip.includes(missing));
    assert.equal(app.ctNpcRelation(gender).label,'ID match');assert.match(app.ctNpcRelation(gender).tooltip,/by text ID/);
});

test('hinted NPC worklists and hidden-record severity use resolved memberships without changing workspace counts',async()=>{
    const {app,window,names,dialogue,reply,gender}=npcUiHarness();names.fields[0].source='Renly';
    const una=clone(names);una.id=JSON.stringify(['normal','NPCs','Metadata/NPC/Una']);una.recordId='Metadata/NPC/Una';una.fields[0].source='Una';
    dialogue.metadata={NPC:una.recordId};reply.metadata={NPC:'',Character:'Metadata/Characters/Dex/DexFour'};
    app.ctUnits=[...app.ctUnits,una];app._ctUnitIndex=new Map(app.ctUnits.map(unit=>[unit.id,unit]));
    app._ctNpcIndex=await window.ClientTextNpcIndex.buildNpcIndex(app.ctUnits);app.ctRevision++;
    app.ctDiagnostics={[dialogue.id]:[{severity:'error',message:'Existing diagnostic'}]};
    const counts=clone(app.ctCounts),renlyGroup=app._ctNpcIndex.groups.find(group=>group.label==='Renly'),unaGroup=app._ctNpcIndex.groups.find(group=>group.label==='Una');
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.equal(await app.ctSetNpc(renlyGroup.key),true);
    assert.ok(app.ctRows.includes(gender),'The older sheet without NPC hints retains its ID relationship');
    assert.equal(app.ctRows.includes(dialogue),false);assert.equal(app.ctRows.includes(reply),false);
    assert.equal(await app.ctSetNpc(unaGroup.key),true);assert.ok(app.ctRows.includes(dialogue));
    app.ctSearch='no visible rows';app.ctApplySearch();assert.equal(app.ctRows.length,0);
    assert.equal(app.ctNpcSeverities.get(unaGroup.key),'error');assert.equal(app.ctNpcSeverities.get(renlyGroup.key),'');
    assert.deepEqual(clone(app.ctCounts),counts,'Grouping and filtering never alter workspace progress');
    app.ctSearch='';app.ctApplySearch();assert.equal(await app.ctSetNpc('unassigned'),true);assert.ok(app.ctRows.includes(reply));
    assert.deepEqual(clone(app.ctCounts),counts);assert.equal(app.ctNpcTotal,app._ctNpcIndex.unassigned.length);
});

test('Sheets and NPCs restore independent session queries, filters, sorting, pages and selected context',async()=>{
    const {app,dialogue}=npcUiHarness({ctSheet:'sheet-selection',ctSheetFilter:'sheet query',ctSearch:'sheet text',ctAppliedSearch:'sheet text',
        ctFilter:'saved',ctSelectedFilters:['saved'],ctSort:'filename',ctSortDir:'desc',ctPage:3,ctTool:'history',ctHistory:[{key:'retained'}],ctDraftDirty:true}),
        values=app.ctValues,selection=app.ctSelection;
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.equal(app.ctSearch,'');assert.equal(app.ctPage,1);assert.equal(app.ctSort,'row');
    assert.equal(await app.ctSetNpc('renly'),true);assert.equal(await app.ctSetNpcKind('dialogue'),true);
    Object.assign(app,{ctNpcFilter:'Ren',ctSearch:'npc text',ctAppliedSearch:'npc text',ctFilter:'',ctSelectedFilters:['unchanged'],ctSort:'english',ctSortDir:'asc',ctPage:2});
    assert.equal(await app.ctSetBrowseMode('sheets'),true);
    assert.equal(app.ctSheet,'sheet-selection');assert.equal(app.ctSheetFilter,'sheet query');assert.equal(app.ctSearch,'sheet text');assert.equal(app.ctFilter,'saved');
    assert.deepEqual(Array.from(app.ctSelectedFilters),['saved']);assert.equal(app.ctSort,'filename');assert.equal(app.ctSortDir,'desc');assert.equal(app.ctPage,3);
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.equal(app.ctNpcSelection,'renly');assert.equal(app.ctNpcKind,'dialogue');assert.equal(app.ctNpcFilter,'Ren');
    assert.equal(app.ctSearch,'npc text');assert.equal(app.ctSort,'english');assert.equal(app.ctPage,2);
    assert.equal(app.ctSelection,selection);assert.equal(app.ctCurrentUnit,dialogue);assert.equal(app.ctValues,values);assert.equal(app.ctDraftDirty,true);
    assert.equal(app.ctTool,'history');assert.equal(app.ctHistory[0].key,'retained');
    assert.equal(await app.ctShowAllLoaded(),true);assert.equal(app.ctBrowseMode,'sheets');assert.equal(app.ctSheet,'');assert.equal(app.ctSearch,'');
    assert.equal(app.ctRows.length,app.ctUnits.length);assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.equal(app.ctNpcSelection,'renly');
    app.ctFence();assert.equal(app.ctBrowseMode,'sheets');assert.equal(app._ctNpcIndex,null);assert.equal(app._ctBrowseViews,null);assert.equal(app.ctNpcFilter,'');
});

test('Sheets and NPCs restore independent table and page scrolling without copying auxiliary keys into state',async()=>{
    const {app,window}=npcUiHarness(),region={scrollTop:0,scrollLeft:37,clientHeight:100,scrollHeight:100},scrolls=[];
    app.$refs.ctFileTableRegion=region;window.scrollX=0;window.scrollY=240;
    window.scrollTo=(left,top)=>{window.scrollX=left;window.scrollY=top;scrolls.push([left,top]);};
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.deepEqual([region.scrollTop,region.scrollLeft,window.scrollY],[0,0,0]);
    region.scrollLeft=81;window.scrollY=430;app.ctPage=2;
    assert.equal(await app.ctSetBrowseMode('sheets'),true);assert.deepEqual([region.scrollTop,region.scrollLeft,window.scrollY],[0,37,240]);
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.deepEqual([region.scrollTop,region.scrollLeft,window.scrollY],[0,81,430]);assert.equal(app.ctPage,2);
    assert.equal(Object.hasOwn(app,'state'),false);assert.equal(Object.hasOwn(app,'scroll'),false);
    assert.deepEqual(clone(app._ctBrowseViews.sheets.scroll),{top:0,left:37,windowTop:240});
    assert.equal(await app.ctSetNpc('renly'),true);assert.deepEqual([region.scrollTop,region.scrollLeft,window.scrollY],[0,81,0]);
    window.scrollY=430;const count=scrolls.length;assert.equal(await app.ctSetNpcKind('dialogue'),true);
    assert.deepEqual([region.scrollLeft,window.scrollY],[81,430]);assert.equal(scrolls.length,count,'category choices retain current scroll');
    region.scrollHeight=300;region.scrollTop=64;const snapshot=app.ctCaptureBrowseScroll();
    assert.deepEqual(clone(snapshot),{top:64,left:81},'a vertically scrolling table does not capture window scroll');
    await app.ctSetBrowseMode('sheets');region.scrollTop=12;window.scrollY=19;
    await app.ctSetBrowseMode('npcs');assert.equal(region.scrollTop,64);assert.equal(region.scrollLeft,81);assert.equal(window.scrollY,19);
});

test('late browse rendering cannot restore table or page scroll into a replacement scope or behind an overlay',async()=>{
    for(const changed of ['scope','overlay','generation']) {
        const {app,window}=npcUiHarness(),gate=deferred(),started=deferred(),region={scrollTop:8,scrollLeft:15,clientHeight:100,scrollHeight:100},scrolls=[];
        app.$refs.ctFileTableRegion=region;app.$refs.ctSheetList={scrollTop:60,scrollLeft:3};app.$refs.ctNpcList={scrollTop:77,scrollLeft:9};window.scrollY=120;window.scrollTo=(...args)=>scrolls.push(args);
        app.$nextTick=()=>{started.resolve();return gate.promise;};
        const switching=app.ctSetBrowseMode('npcs');await started.promise;
        const replacement={scrollTop:23,scrollLeft:42,clientHeight:100,scrollHeight:100};app.$refs.ctFileTableRegion=replacement;
        if(changed==='scope')app.ctWorkspace={scope:{...scope,groupId:'replacement-scope'}};
        if(changed==='overlay')app.settingsDialogVisible=true;
        if(changed==='generation')app._ctBrowseGeneration++;
        gate.resolve();assert.equal(await switching,false,changed);assert.deepEqual([replacement.scrollTop,replacement.scrollLeft],[23,42]);
        assert.deepEqual([app.$refs.ctNpcList.scrollTop,app.$refs.ctNpcList.scrollLeft],[77,9]);
        assert.deepEqual(scrolls,[]);assert.equal(app.ctBrowseBusy,false);
    }
});

test('browse checkpoint failures, duplicate clicks, overlays and scope changes preserve the previous view and draft',async()=>{
    for(const failure of ['draft','comment','comment-result','scope','overlay']) {
        const {app}=npcUiHarness({ctDraftDirty:true}),values=app.ctValues,gate=deferred();
        app.ctFlushDraft=failure==='draft'?async()=>false:failure.startsWith('comment')?async()=>true:()=>gate.promise;
        if(failure==='comment')app.ctFlushCommentDraft=async()=>{throw new Error('checkpoint failed');};
        if(failure==='comment-result')app.ctFlushCommentDraft=async()=>false;
        const changing=app.ctSetBrowseMode('npcs');
        assert.equal(await app.ctSetBrowseMode('npcs'),false,'duplicate transitions are blocked');
        if(failure==='scope')app.ctWorkspace={scope:{...scope,groupId:'replacement'}};
        if(failure==='overlay')app.settingsDialogVisible=true;
        gate.resolve(true);assert.equal(await changing,false,failure);assert.equal(app.ctBrowseMode,'sheets');
        assert.equal(app.ctValues,values);assert.equal(app.ctDraftDirty,true);assert.equal(app.ctBrowseBusy,false);
    }
});

test('NPC navigation searches committed translated names and arrow keys focus tabs without activating them',async()=>{
    const {app,names,index}=npcUiHarness();app.ctSaved={[names.id]:{values:{[fieldId]:'เรนลี'},revision:1,reviewed:{}}};app.ctRevision++;
    app.ctNpcFilter='เรน';assert.deepEqual(Array.from(app.ctNpcFilteredGroups),[index.groups[0]]);
    app.ctValues={[fieldId]:'Only a draft name'};app.ctNpcFilter='Only a draft name';assert.equal(app.ctNpcFilteredGroups.length,0);
    const focused=[],tabs=[{id:'ctSheetsTab',focus(){focused.push(this.id);}},{id:'ctNpcsTab',focus(){focused.push(this.id);}}];
    app.$refs.ctBrowseTabs={querySelectorAll(){return tabs;}};
    const event={...rowEvent('ArrowRight'),target:tabs[0]};assert.equal(app.ctBrowseTabKeydown(event),true);assert.equal(event.defaultPrevented,true);
    assert.deepEqual(focused,['ctNpcsTab']);assert.equal(app.ctBrowseMode,'sheets');assert.equal(app.ctBrowseBusy,false);
    assert.equal(await app.ctSetBrowseMode('npcs'),true);assert.equal(app.ctBrowseMode,'npcs');
});

test('opening a diagnostic or lookup record outside the selected NPC reports its actual relation',async()=>{
    const {app,una,unassigned}=npcUiHarness();await app.ctSetBrowseMode('npcs');await app.ctSetNpc('renly');
    app._ctStore={getDraft:async()=>null};app.ctLoadCommentDraft=()=>{};
    assert.equal(await app.ctSelect(una,true),true);assert.equal(app.ctNpcSelection,'renly');assert.equal(app.ctNpcBrowseTitle,'Renly');
    assert.equal(app.ctCurrentUnit,una);assert.equal(app.ctRows.includes(una),false);
    const relation=app.ctNpcRelation(una);assert.equal(relation.label,'ID match');assert.match(relation.tooltip,/Related to Una/);
    assert.doesNotMatch(relation.tooltip,/Related to Renly|Linked to\s+by/);assert.equal(app.ctNpcRelation(unassigned).label,'Unassigned');
});

test('list navigation enters the visible NPC rows at the proper edge when its retained selection is hidden',async()=>{
    for(const [key,expectedIndex] of [['ArrowDown',0],['ArrowUp',4],['Home',0],['End',4],['PageDown',2],['ArrowRight',2],['PageUp',0],['ArrowLeft',0]]){
        const {app,una,index}=npcUiHarness();await app.ctSetBrowseMode('npcs');await app.ctSetNpc('renly');
        app.ctSelection=una.id;app.ctValues=S.valuesFor(una);const visible=index.groups[0].units,calls=[];
        app.ctSelect=async(target,full,options)=>{assert.equal(full,false);assert.equal(options.focus,false);calls.push(target.id);app.ctSelection=target.id;return true;};
        app.ctFocusRow=id=>calls.push('focus:'+id);
        assert.equal(await app.ctRowKeydown(null,rowEvent(key)),true,key);assert.equal(app.ctSelection,visible[expectedIndex].id,key);
        assert.deepEqual(calls,[visible[expectedIndex].id,'focus:'+visible[expectedIndex].id]);assert.equal(app.ctPage,Math.floor(expectedIndex/2)+1);
    }
    const {app,una,index}=npcUiHarness();await app.ctSetBrowseMode('npcs');await app.ctSetNpc('renly');app.ctSelection=una.id;app.ctPage=3;
    app.ctSelect=async target=>{app.ctSelection=target.id;return true;};app.ctFocusRow=()=>{};
    assert.equal(await app.ctRowKeydown(null,rowEvent('PageUp')),true);assert.equal(app.ctSelection,index.groups[0].units[2].id,'page movement anchors to the current visible page');
});

test('queued pages and record navigation cannot complete in a replacement NPC browsing generation',async()=>{
    const {app,dialogue,reply}=npcUiHarness(),gate=deferred();let calls=0;
    app.ctFlushDraft=()=>++calls===1?gate.promise:Promise.resolve(true);
    const paging=app.ctSetPage(3);assert.equal(await app.ctSetBrowseMode('npcs'),true);gate.resolve(true);
    assert.equal(await paging,false);assert.equal(app.ctPage,1);
    await app.ctSetNpc('renly');app.ctEditor=true;app.ctSelectedFilters=['missing'];app.ctValues[fieldId]='Changed draft';
    const pending=deferred();app.ctSave=()=>pending.promise;let selections=0;app.ctSelect=async()=>{selections++;return true;};
    const navigating=app.ctSaveAndNavigate();await settle();assert.equal(await app.ctSetNpc('una'),true);pending.resolve(true);
    assert.equal(await navigating,false);assert.equal(selections,0);assert.equal(app.ctSelection,dialogue.id);assert.equal(app.ctValues[fieldId],'Changed draft');
    app.ctNpcSelection='renly';app.ctEditor=true;app.ctSave=async()=>true;
    app.ctSelect=async unit=>{app.ctSelection=unit.id;return true;};
    assert.equal(await app.ctSaveAndNavigate(),true);assert.equal(app.ctSelection,reply.id,'hidden active anchor stays inside the selected NPC candidate order');
});

test('a scoped save acknowledgement remains applied while obsolete browsing close and focus are suppressed',async()=>{
    const {app,dialogue}=npcUiHarness({ctEditor:true}),pending=deferred();let focus=0;
    app.ctValues[fieldId]='Accepted exact raw@text\\n';app.ctDraftDirty=true;
    app._ctStore={save:()=>pending.promise};app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctRefreshDraftSummaries=()=>{};app.ctFocusRow=()=>focus++;
    const saving=app.ctSave(true);await settle();assert.equal(app.ctBusy,true);
    app._ctBrowseGeneration=(app._ctBrowseGeneration || 0)+1;app.ctBrowseMode='npcs';app.ctNpcSelection='una';
    const saved={values:{[fieldId]:'Accepted exact raw@text\\n'},reviewed:{},revision:1};pending.resolve({saved});
    assert.equal(await saving,true);assert.equal(app.ctSaved[dialogue.id],saved);assert.equal(app.ctDraftDirty,false);
    assert.equal(app.ctEditor,true);assert.equal(focus,0);assert.equal(app.ctSelection,dialogue.id);
});

test('ClientText exposes selected record reference metadata separately from developer notes',()=>{
    const {app,original}=harness(),raw='Metadata/Characters/Dex/DexFourb\r\n raw\\n ';
    original.metadata={Character:raw,'Character Class':'Metadata/Characters/Str/StrFourb',Tags:'Retained privately'};
    original.developerNotes='Actual note';const before=clone(original);
    const references=clone(app.ctReferenceMetadata());
    assert.equal(references[0].display,'Huntress\r\n raw\\n ');assert.equal(references[0].value,raw);
    assert.match(references[0].parts[0].tooltip,/Static Character mapping \(poe2\)/);
    assert.equal(references[1].display,'Warrior');assert.equal(references[1].value,original.metadata['Character Class']);
    assert.deepEqual(references[2],{name:'Tags',value:'Retained privately',parts:[{text:'Retained privately'}]});
    assert.deepEqual(Array.from(app.ctNotes()),['Actual note']);assert.deepEqual(original,before);
    app.ctSelection='another record';assert.deepEqual(clone(app.ctReferenceMetadata()),[]);
});

test('context reference labels read a prepared scoped index without scanning originals during rendering',async()=>{
    const {app,original,window}=harness(),path='Metadata/Characters/Dex/DexFourb',
        character={...namedUnit(path),sheet:'Characters',recordId:path,fields:[{id:'Name',name:'Name',kind:'text',source:'Huntress',target:'Local translation',sourceCell:'B10'}]};
    original.metadata={Character:path};app.ctUnits=[original,character];const before=clone(original);
    const adapter=window.ContentAdapters.clienttext;
    assert.equal(app.ctReferenceMetadata()[0].display,'Huntress','unprepared rendering uses the exact static fallback');
    await adapter.contextReferenceIndex(app.ctUnits);
    const first=app.ctReferenceMetadata();assert.equal(first[0].display,'Huntress');assert.ok(first[0].parts[0].tooltip.includes(path));assert.ok(first[0].parts[0].tooltip.includes('Characters!B10'));
    const cached=app._ctReferenceIndexCache;app.ctReferenceMetadata();assert.equal(app._ctReferenceIndexCache,cached);
    app.ctUnits=[original,{...character,fields:[{...character.fields[0],source:'Different original'}]}];
    await adapter.contextReferenceIndex(app.ctUnits);
    assert.equal(app.ctReferenceMetadata()[0].display,'Different original');assert.notEqual(app._ctReferenceIndexCache,cached);
    const newCache=app._ctReferenceIndexCache;app.ctWorkspace={...app.ctWorkspace};app.ctReferenceMetadata();assert.notEqual(app._ctReferenceIndexCache,newCache);
    app.ctUnits=[original];assert.equal(app.ctReferenceMetadata()[0].display,'Huntress');assert.match(app.ctReferenceMetadata()[0].parts[0].tooltip,/Static Character mapping/);assert.deepEqual(original,before);
    const calls=[],component={host:{showTooltip(event,text){calls.push([event,text]);},hideTooltip(){calls.push('hide');}}},event={clientX:4};
    window.ClientTextUI.contextComponent.methods.showTooltip.call(component,event,'Character details');window.ClientTextUI.contextComponent.methods.hideTooltip.call(component);
    assert.deepEqual(calls,[[event,'Character details'],'hide']);
    await adapter.contextReferenceIndex(app.ctUnits);
    let preparedReads=0;window.ContentAdapters={...window.ContentAdapters,clienttext:{...adapter,
        cachedContextReferenceIndex(units){preparedReads++;return adapter.cachedContextReferenceIndex(units);},
        contextReferenceIndex(){assert.fail('Render must not scan originals');}}};
    app._ctReferenceIndexCache=null;app.ctReferenceMetadata();app.ctReferenceMetadata();assert.equal(preparedReads,1);
});

test('context shares one component under identity and leaves fields and inline keyboard blocks separate',async()=>{
    const {app,window,original}=listHarness({inlineEditor:true}),context=window.ClientTextUI.contextComponent,
        html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
    assert.match(context.template,/class="ctReferenceContext"[^>]*:tabindex="rowBounded \? 0 : -1"/);
    assert.match(context.template,/@click\.stop @dblclick\.stop/);
    assert.match(context.template,/v-tooltip="part\.tooltip"/);assert.match(context.template,/\{\{ part\.text \}\}/);
    assert.doesNotMatch(context.template,/v-html|data-inline-block|data-ct-target/);
    assert.doesNotMatch(window.ClientTextUI.fieldsComponent.template,/ctReferenceMetadata|ctReferenceContext/);
    assert.match(window.ClientTextUI.fieldsComponent.template,/ctDeveloperNotes/);
    const identity=html.slice(html.indexOf('<td class="fileIdentityCell"><button class="fileOpenButton ctID"'),html.indexOf('<td data-label="English"',html.indexOf('<td class="fileIdentityCell"><button class="fileOpenButton ctID"')));
    assert.match(identity,/<small class="ctFilePath">.*<ct-context :host="\$root" :items="ctReferenceMetadata\(unit\)" compact row-bounded><\/ct-context>/);
    const full=html.slice(html.indexOf('<editor-full-shell v-if="ctEditor"'),html.indexOf('</editor-full-shell>',html.indexOf('<editor-full-shell v-if="ctEditor"')));
    assert.ok(full.indexOf('editorFileIdentity')<full.indexOf('<ct-context'));
    assert.ok(full.indexOf('<ct-context')<full.indexOf('ctEditorNavigation'));
    let selections=0;app.ctSelect=()=>{selections++;return true;};
    const target={closest(selector){return selector.includes('.ctReferenceContext')?{}:null;}};
    assert.equal(app.ctRowClick(original,{target}),false);assert.equal(app.ctRowDoubleClick(original,{target}),false);
    for(const key of ['Enter','ArrowDown','Home'])assert.equal(await app.ctRowKeydown(original,{key,target,preventDefault(){assert.fail('Context text keeps native selection keys');}}),false);
    app.$refs.ctFileTableRegion={contains:()=>true};assert.equal(app.ctInlineNavigationTarget(target),false);assert.equal(selections,0);
});

function blankEnglishUnit(id='BlankThenEnglish',source='Visible English'){
    const original=namedUnit(id),base=original.fields[0];
    original.fields=[
        {...base,id:JSON.stringify(['Blank',null]),name:'Blank',source:'',target:'',required:false,sourceCell:'D2',targetCell:'E2'},
        {...base,source,target:source.trim()?'Visible translation':''},
        {...base,id:JSON.stringify(['Gender',null]),name:'Gender',kind:'gender',source:'',target:'F',required:false,sourceCell:'',targetCell:'F2'},
    ];return original;
}
function visibleFieldsHarness(original,changes={}){
    const h=listHarness({ctUnits:[original],ctSelection:original.id,_ctUnitIndex:new Map([[original.id,original]]),ctValues:S.valuesFor(original),...changes});
    for(const name of ['ctFieldGroups','ctLookupResults','ctMemoryResults'])
        Object.defineProperty(h.app,name,{get:()=>h.mixin.computed[name].call(h.app)});
    return {...h,original};
}
test('blank English fields hide without trimming nonempty English or removing its Gender metadata',()=>{
    const raw=' \tEnglish@literal\\n\nline \t',original=blankEnglishUnit('Whitespace',raw),before=clone(original),{app}=visibleFieldsHarness(original);
    original.fields.splice(1,0,{...original.fields[0],id:JSON.stringify(['Whitespace',null]),name:'Whitespace',source:' \t\r\n\u00a0\uFEFF',target:' \t'});
    const snapshot=clone(original),visible=app.ctFieldsFor(original);
    assert.deepEqual(Array.from(visible,field=>field.name),['Text','Gender']);assert.equal(visible[0],original.fields[2]);assert.equal(visible[0].source,raw);
    assert.deepEqual(Array.from(app.ctFieldGroups.flatMap(group=>group.fields),field=>field.name),['Text','Gender']);
    assert.deepEqual(original,snapshot,'view construction keeps every baseline field and raw whitespace');assert.equal(before.fields.length,3);
    assert.equal(original.fields[0].target,'');
});
test('blank-source review assignments remain accessible in the field groups and keyboard order through durable Save',async()=>{
    const original=blankEnglishUnit('atlas_domination_2_4'),hidden=original.fields[0],visible=original.fields[1];
    Object.assign(hidden,{id:JSON.stringify(['Hard Mode Display Name',null]),name:'Hard Mode Display Name',target:'',outdated:true,originalFill:S.FILLS.outdated});
    const snapshot=clone(original),f=fixture(),captured={...scope,game:'poe1'};
    await f.store.import(captured,{units:[original],assets:[asset]});
    const {app}=visibleFieldsHarness(original,{gameVersion:'poe1',ctWorkspace:{scope:captured}});
    app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    assert.equal(app.ctStatus(original).outdated,true);
    assert.equal(app.ctFieldsFor().includes(hidden),true);
    assert.equal(app.ctFieldGroups.some(group=>group.fields.includes(hidden)),true);
    assert.equal(app.ctTabFields().includes(hidden),true);
    // Saving the visible name cannot silently approve the blank source.
    app.ctValues[visible.id]='Changed name';app.ctEdited(visible);
    assert.equal(await app.ctSave(),true);assert.equal(app.ctStatus(original).outdated,true);
    app.ctMarkReviewed(hidden);
    assert.equal(app.ctStatus(original).outdated,true,'the review is a draft until Save');
    assert.equal(await app.ctSave(),true);
    const saved=(await f.store.getSaved(captured))[original.id],history=await f.store.listHistory(captured,original.id);
    assert.equal(saved.reviewed[hidden.id],S.sourceHash(''));assert.equal(saved.values[hidden.id],'');
    assert.equal(saved.values[visible.id],'Changed name');assert.equal(S.statusFor(original,saved).outdated,false);
    assert.equal(S.colorCountsFor(original,saved).reviewed,1);
    assert.equal(app.ctFieldsFor().includes(hidden),true,'the reviewed field stays accessible');
    assert.equal(history.find(entry=>entry.after.revision===saved.revision).after.reviewed[hidden.id],S.sourceHash(''));
    assert.deepEqual(S.normalizeUnit(await f.store.getUnit(captured,original.id)),S.normalizeUnit(snapshot));
    assert.deepEqual(original,snapshot);
});

test('blank-source inherited review visibility follows saved assignments without revealing unrelated blank fields',()=>{
    const original=blankEnglishUnit(),hidden=original.fields[0],{app}=visibleFieldsHarness(original);
    assert.equal(app.ctFieldsFor().includes(hidden),false);
    const values=S.valuesFor(original),hash=S.sourceHash(hidden.source);
    for(const assignment of [{outdated:[hidden.id]},{provenance:{requiredReview:{[hidden.id]:hash}}}]){
        app.ctSaved={[original.id]:{values,reviewed:{},...assignment}};
        assert.equal(app.ctFieldsFor().includes(hidden),true);
    }
    app.ctSaved={};assert.equal(app.ctFieldsFor().includes(hidden),false);
    hidden.outdated=true;hidden.source=' \t\r\n';original.fields[1].source='';
    // A reviewable row must remain discoverable even with no nonblank prose.
    const {app:blank}=visibleFieldsHarness(original);
    assert.equal(blank.ctFieldsFor().includes(hidden),true);assert.equal(blank.ctRows.length,1);
    blank.hideDNT=true;assert.equal(blank.ctFieldsFor().includes(hidden),true);
});

test('blank-English translations stay visible and searchable without an orange flag, including original and staged text',()=>{
    const original=blankEnglishUnit('TargetOnly',''),field=original.fields[0];field.target='Retained translation';
    const snapshot=clone(original),{app}=visibleFieldsHarness(original);
    assert.equal(app.ctRows.length,1);assert.equal(app.ctFieldsFor().includes(field),true);
    assert.equal(app.ctBlankSourceReview(field),false);
    app.ctSearch='Retained translation';app.ctApplySearch();assert.equal(app.ctRows.length,1);
    app.ctSaved={[original.id]:{values:{...S.valuesFor(original),[field.id]:''},reviewed:{},saved:true}};
    assert.equal(app.ctFieldsFor().includes(field),true,'clearing text does not hide the retained original');
    const staged=blankEnglishUnit('StagedOnly',''),{app:other}=visibleFieldsHarness(staged),id=staged.fields[0].id;
    assert.equal(other.ctFieldsFor().length,0);
    other.ctSaved={[staged.id]:{values:{...S.valuesFor(staged),[id]:'Saved target'},reviewed:{},saved:true}};
    assert.equal(other.ctRows.length,1);assert.equal(other.ctFieldsFor().includes(staged.fields[0]),true);
    other.hideDNT=true;assert.equal(other.ctFieldsFor().includes(staged.fields[0]),true);
    assert.deepEqual(original,snapshot);
});

test('retained blank-English translations can be cleared and saved empty with original text and history preserved',async()=>{
    const original=blankEnglishUnit('RemovedSource'),field=original.fields[0];field.target='Old translation';
    const f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app}=visibleFieldsHarness(original);app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    assert.equal(await app.ctSave(),true);
    app.ctValues[field.id]='';app.ctEdited(field);
    assert.equal(app.ctFieldsFor().includes(field),true);assert.equal(await app.ctSave(),true);
    const saved=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id);
    assert.equal(saved.values[field.id],'');assert.equal(saved.reviewed[field.id],S.sourceHash(''));
    assert.equal(history.find(entry=>entry.after.revision===saved.revision).before.values[field.id],'Old translation');
    assert.equal((await f.store.getUnit(scope,original.id)).fields[0].target,'Old translation');
    assert.equal(app.ctFieldsFor().includes(field),true,'non-orange text remains accessible after empty Save');
});

test('blank-English draft-only records remain discoverable before hydration and while clearing the active field',()=>{
    const original=blankEnglishUnit('DraftOnly',''),field=original.fields[0],{app}=visibleFieldsHarness(original);
    assert.equal(app.ctRows.length,0);app.ctDraftSummaries=[{unitId:original.id,revision:1}];
    assert.equal(app.ctRows.length,1);assert.equal(app.ctFieldsFor().includes(field),true);
    app.ctDraftSummaries=[];app.ctDraftDirty=true;app.ctValues[field.id]='Draft text';app.ctFocusedField=field.id;
    assert.equal(app.ctFieldsFor().includes(field),true);app.ctValues[field.id]='';
    assert.equal(app.ctFieldsFor().includes(field),true,'clearing cannot remove the focused cell before Save');
});

test('Sheets worklist visibility does not read live draft text for fields already visible',()=>{
    for(const game of ['poe1','poe2']){
        const original=blankEnglishUnit(),field=original.fields[1],hidden=original.fields[0],
            {app}=visibleFieldsHarness(original,{gameVersion:game,ctDraftDirty:true});
        let reads=0;
        app.ctValues=new Proxy(app.ctValues,{get(values,key){if(key===field.id)reads++;return values[key];}});
        for(const text of ['a','ab','abc']){
            app.ctValues[field.id]=text;
            assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[original.id]);
        }
        assert.equal(reads,0,game+': worklist filtering cannot subscribe to the edited field');
        assert.equal(app.ctFieldsFor().includes(hidden),false,'unused blank fields stay hidden');
        app.ctValues[hidden.id]='Retained draft';
        assert.equal(app.ctFieldsFor().includes(hidden),true,'draft-only fields still become visible');
        app.ctFocusedField=hidden.id;app.ctValues[hidden.id]='';
        assert.equal(app.ctFieldsFor().includes(hidden),true,'clearing keeps the focused draft field visible');
        let focusedReads=0;
        app.ctValues=new Proxy(app.ctValues,{get(values,key){if(key===hidden.id)focusedReads++;return values[key];}});
        assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[original.id]);
        assert.equal(focusedReads,0,'focused draft-only visibility cannot subscribe to each keystroke either');
    }
});

test('ClientText list omits entirely empty unused units and fields',()=>{
    const mixed=blankEnglishUnit(),blank=blankEnglishUnit('AllBlank',' \t\r\n'),snapshot=clone([mixed,blank]),
        {app}=visibleFieldsHarness(mixed,{ctUnits:[mixed,blank],_ctUnitIndex:new Map([[mixed.id,mixed],[blank.id,blank]])});
    assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[mixed.id]);assert.equal(app.ctFieldsFor(blank).length,0,'Gender alone cannot create a visible prose record');
    assert.equal(app.ctSortValue(mixed,'english').includes('Visible English'),true);assert.equal(app.ctSortValue(mixed,'translation').includes('Visible translation'),true);
    app.ctSearch='Visible translation';app.ctApplySearch();assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[mixed.id]);
    assert.deepEqual([mixed,blank],snapshot);assert.equal(app.ctCounts.total,2,'status totals continue to describe the retained originals');
});
test('DNT visibility matches case-insensitive whole words anywhere in English per field, never target text',()=>{
    const original=namedUnit('DntWords'),base=original.fields[0],hidden=['[DNT] hidden','[DNT: hidden','DNT] malformed','DNT hidden',
        'DNT','dnt hidden','[dnt] hidden',' [DNT] hidden','\tDNT hidden','Ordinary [DNT] hidden','Ordinary\n[DNT] hidden','DNT\thidden','[NOAUDIO] [DnT] hidden'],
        sources=[...hidden,'[DNTanything','ADNT visible','DNT2 visible','DNT_INTERNAL visible','D N T visible','Ordinary source'];
    original.fields=sources.map((source,index)=>({...base,id:'field-'+index,name:'Field '+index,source,target:'[DNT] target stays',targetCell:'D'+(index+2)}));
    original.fields.push({...base,id:'gender',name:'Gender',kind:'gender',source:'',target:'DNT raw metadata'});
    const snapshot=clone(original),{app}=visibleFieldsHarness(original,{hideDNT:true});
    const expected=original.fields.slice(hidden.length);
    assert.deepEqual(Array.from(app.ctFieldsFor()),expected);
    assert.deepEqual(Array.from(app.ctTabFields()).map(field=>field.id).sort(),expected.map(field=>field.id).sort());
    assert.deepEqual(original,snapshot);app.hideDNT=false;assert.equal(app.ctFieldsFor().length,original.fields.length);
});

test('DNT mixed rows retain ordinary siblings and Gender; all-DNT rows hide without changing status or progress',()=>{
    const mixed=worksheetUnit('MixedDnt'),all=namedUnit('AllDnt','[DNT] all',''),base=mixed.fields[0];
    mixed.fields[0].source='[DNT] Main';mixed.fields[1].source='DNT form';mixed.fields[2].source='DNT form';
    mixed.fields[0].outdated=true;mixed.fields[0].originalMissing=true;
    all.fields.push({...base,id:'all-gender',kind:'gender',source:'',target:'F'});
    const {app,mixin}=visibleFieldsHarness(mixed,{ctUnits:[mixed,all],_ctUnitIndex:new Map([[mixed.id,mixed],[all.id,all]]),
        _ctWorkUnits:new Map([[mixed.id,mixed],[all.id,all]])}),counts=clone(app.ctCounts),progress=clone(mixin.computed.ctWorkProgress.call(app));
    app.hideDNT=true;
    assert.deepEqual(Array.from(app.ctFieldsFor(),field=>field.name),['Later','Wide','Gender']);
    assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[mixed.id]);assert.equal(app.ctFieldsFor(all).length,0);
    assert.deepEqual(clone(app.ctCounts),counts);assert.deepEqual(clone(mixin.computed.ctWorkProgress.call(app)),progress);
    assert.equal(app.ctRowStatusClasses(mixed).isOutdated,true,'row status still describes all committed fields');
    app.hideDNT=false;assert.equal(app.ctRows.length,2);
});

test('ClientText style payloads and inline markers use the same whole-word DNT rule',()=>{
    const {isDNTSource}=require('../public/clientTextUi.js');
    for(const source of ['<b>{[DNT] internal}','<size:+5>{<augurypopuptitle>{[DNT] Title}}\\n\n<augurypopuptext>{[DNT] Advanced Description}',
        '<size:+5>{<augurypopuptitle>{Butcher}}\\n\n<augurypopuptext>{[DNT] Advanced Description}','<rgb:ff0000>{DNT internal}',
        'An ordinary title <custom>{<i>{[DNT: internal}}',
        '<b>{ [DNT] internal}','<b>{[dnt] internal}','<b>{DNT}','<b>{ordinary [DNT] mention}',
        '<b>[DNT] no payload','{[DNT] plain braces}','</b>{[DNT] closing tag}','<b>{ordinary}\n[DNT] later line',
        '<b:DNT marker>{ordinary}','[Key|DNT displayed text]'])assert.equal(isDNTSource(source),true,source);
    for(const source of ['<b>{[DNTanything}','<b>{DNT2}','<b>{ADNT}','<b>{DNT_INTERNAL}',
        '<b>{ordinary text}','D N T','D.N.T.'])assert.equal(isDNTSource(source),false,source);
});

test('DNT manual scans exclude marked fields while scanning ordinary siblings in the same row',async()=>{
    const mixed=worksheetUnit('DntScanMixed'),all=namedUnit('DntScanAll','[DNT] [Power]','[Broken');
    mixed.fields[0].source='<augurypopuptext>{[DNT] [Power]}';mixed.fields[0].target='[Broken';mixed.isDNT=true;
    const {app}=scanHarness([mixed,all],{hideDNT:true});
    assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanTotal,1);
    assert.equal((app.ctDiagnostics[mixed.id] || []).some(issue=>issue.fieldId===mixed.fields[0].id),false);
    assert.equal(Object.hasOwn(app.ctDiagnostics,all.id),false);
    app.hideDNT=false;assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanTotal,2);
    assert.equal(app.ctDiagnostics[mixed.id].some(issue=>issue.fieldId===mixed.fields[0].id),true);
});

test('DNT toggles invalidate English/target sort caches and search only visible field values',()=>{
    const original=worksheetUnit('DntSearch');original.fields[0].source='[DNT] ZZZ_HIDDEN_SOURCE';original.fields[0].target='ZZZ_HIDDEN_TARGET';
    const {app}=visibleFieldsHarness(original),snapshot=clone(original);
    for(let turn=0;turn<6;turn++){
        app.hideDNT=turn%2===1;
        for(const side of ['english','translation'])assert.equal(app.ctSortValue(original,side).includes('ZZZ_HIDDEN'),!app.hideDNT);
        for(const query of ['ZZZ_HIDDEN_SOURCE','ZZZ_HIDDEN_TARGET']){app.ctSearch=query;app.ctApplySearch();assert.equal(app.ctRows.length,app.hideDNT?0:1);}
        app.ctSearch='Later translation';app.ctApplySearch();assert.equal(app.ctRows.length,1);
        const other=namedUnit('Other','MMM','MMM');app.ctUnits=[original,other];app.ctSort='english';
        assert.equal(app.ctOrderedUnits()[0].id,app.hideDNT?other.id:original.id);app.ctUnits=[original];
    }
    assert.deepEqual(original,snapshot);
});

test('DNT variant toggle fences hidden focus/completion and retains raw drafts and form identities',()=>{
    const original=classVariantUnit(),hidden=original.fields.find(field=>field.form==='StrFourb');hidden.source='[DNT] class-specific';
    const {app,mixin}=keyboardHarness(original),before=clone(original),values=app.ctValues;
    app.scheduleClientTextDictionaryMatches=()=>{};app.ctInitializeVariants();app.ctFocusedField=hidden.id;
    app.ctValues[hidden.id]='  exact hidden draft\r\n@literal\\n  ';app.ctReviewed[hidden.id]=S.sourceHash(hidden.source);app.ctDraftDirty=true;
    const reviewed=clone(app.ctReviewed);app.ctCompletion={items:[{}]};app._ctFieldFocusRun={};app._ctInlineReturn={};
    for(let turn=0;turn<6;turn++){
        app.hideDNT=turn%2===0;mixin.watch.hideDNT.handler.call(app);
        assert.equal(app.ctFieldsFor().includes(hidden),!app.hideDNT);assert.equal(app.ctDisplayedFields().some(field=>field.id===app.ctFocusedField),true);
        assert.equal(app.ctCompletion,null);assert.equal(app._ctFieldFocusRun,null);assert.equal(app._ctInlineReturn,null);
        assert.equal(app.ctValues,values);assert.deepEqual(clone(app.ctReviewed),reviewed);assert.equal(app.ctDraftDirty,true);
    }
    assert.equal(app.ctValues[hidden.id],'  exact hidden draft\r\n@literal\\n  ');assert.deepEqual(original,before);
});

test('an all-DNT active draft survives toggle, failed navigation checkpoint, successful navigation and save',async()=>{
    const original=namedUnit('HiddenActive','[DNT] retained','Original'),next=namedUnit('VisibleNext'),f=fixture();
    await f.store.import(scope,{units:[original,next],assets:[asset]});
    const {app,mixin}=visibleFieldsHarness(original,{ctUnits:[original,next],_ctUnitIndex:new Map([[original.id,original],[next.id,next]]),ctEditor:true}),draft=' exact draft\r\n@raw\\n ';
    app._ctStore=f.store;app.ctValues[fieldId]=draft;app.ctDraftDirty=true;app.scheduleClientTextDictionaryMatches=()=>{};
    app.ctFlushCommentDraft=async()=>{};app.ctLoadCommentDraft=()=>{};app.ctRefreshLayout=()=>{};app.ctFocusTarget=()=>true;app.ctLoadMemory=()=>{};app.ctSync=()=>{};
    app.hideDNT=true;mixin.watch.hideDNT.handler.call(app);assert.equal(app.ctFocusedField,'');assert.equal(app.ctEditor,true);
    assert.equal(await app.ctSelect(original,true),false,'a hidden row cannot be reopened through a stale link');
    const put=f.store.putDraft;f.store.putDraft=async()=>{throw Error('held draft failure');};
    assert.equal(await app.ctSelect(next,true),false);assert.equal(app.ctSelection,original.id);assert.equal(app.ctValues[fieldId],draft);
    f.store.putDraft=put;assert.equal(await app.ctSelect(next,true),true);assert.equal((await f.store.getDraft(scope,original.id)).values[fieldId],draft);
    app.hideDNT=false;mixin.watch.hideDNT.handler.call(app);assert.equal(await app.ctSelect(original,true),true);assert.equal(app.ctValues[fieldId],draft);
    app.hideDNT=true;mixin.watch.hideDNT.handler.call(app);assert.equal(await app.ctSave(),true);
    assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],draft);assert.equal(await f.store.getDraft(scope,original.id),undefined);
});

test('DNT toggle during a held record read cannot install a newly hidden selection',async()=>{
    const original=namedUnit('Outgoing'),incoming=namedUnit('DntIncoming','DNT incoming','Target'),held=deferred(),
        {app,mixin}=visibleFieldsHarness(original,{ctUnits:[original,incoming],_ctUnitIndex:new Map([[original.id,original],[incoming.id,incoming]])});
    app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};app._ctStore={getDraft:()=>held.promise};app.scheduleClientTextDictionaryMatches=()=>{};
    const values=app.ctValues,opening=app.ctSelect(incoming,true);await settle();assert.equal(app.ctBusy,true);
    app.hideDNT=true;mixin.watch.hideDNT.handler.call(app);held.resolve({values:{[fieldId]:'Incoming draft'}});
    assert.equal(await opening,false);assert.equal(app.ctSelection,original.id);assert.equal(app.ctValues,values);assert.equal(app.ctBusy,false);
});

test('DNT toggle while TM replacement confirmation is pending cannot write a hidden field',async()=>{
    const original=worksheetUnit('DntPending');original.fields[0].source='[DNT] pending';
    const held=deferred(),{app,mixin}=visibleFieldsHarness(original,{ctFocusedField:original.fields[0].id,appConfirm:()=>held.promise});
    app.scheduleClientTextDictionaryMatches=()=>{};const before=clone(app.ctValues),pending=app.ctApplyMemory({target:'Replacement'});await settle();
    app.hideDNT=true;mixin.watch.hideDNT.handler.call(app);held.resolve(true);
    assert.equal(await pending,false);assert.deepEqual(clone(app.ctValues),before);assert.equal(app.ctDraftDirty,false);
});

test('blank-first-field preview, Lookup and TM fall back to real English while unused cells stay intact',async()=>{
    const original=blankEnglishUnit(),reference=blankEnglishUnit('Reference'),{app,window}=visibleFieldsHarness(original,{ctUnits:[original,reference],
        _ctUnitIndex:new Map([[original.id,original],[reference.id,reference]]),ctFocusedField:original.fields[0].id});
    reference.fields[1].target='Reference translation';const seen=[];
    window.ContentAdapters={clienttext:{findMemory(memory,unit,field){seen.push(field);return[{target:'TM@literal\\n\ntranslation'}];}}};
    assert.equal(app.ctPreviewField,original.fields[1]);assert.equal(app.ctMemoryResults.length,1);assert.equal(seen[0],original.fields[1]);
    assert.deepEqual(Array.from(app.ctLookupResults,match=>match.name),['Text']);assert.equal(app.ctLookupResults[0].target,'Reference translation');
    app.ctEdited=field=>{assert.equal(field,original.fields[1]);app.ctDraftDirty=true;};await app.ctApplyMemory({target:'TM@literal\\n\ntranslation'});
    assert.equal(app.ctValues[original.fields[1].id],'TM@literal\\n\ntranslation');assert.equal(app.ctValues[original.fields[0].id],'');
    app.ctFocusedField=original.fields[2].id;assert.equal(app.ctPreviewField,original.fields[1],'Gender focus retains a prose preview');
});
test('initial ClientText selection exposes and focuses retained draft text even without English',async()=>{
    const original=blankEnglishUnit(),hidden=original.fields[0],visible=original.fields[1],before=clone(original),{app}=visibleFieldsHarness(original,{ctSelection:'',ctValues:{}}),focus=[];
    app._ctStore={async getDraft(){return{revision:3,values:{[hidden.id]:'Hidden durable draft',[visible.id]:'Visible durable draft'},reviewed:{}};}};
    app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};app.ctLoadComments=()=>{};app.ctLoadCommentDraft=()=>{};app.ctFocusTarget=()=>focus.push(app.ctFocusedField);
    assert.equal(await app.ctSelect(original,true),true);assert.equal(app.ctFocusedField,visible.id);assert.deepEqual(focus,[visible.id]);
    assert.equal(app.ctFieldsFor().includes(hidden),true);
    assert.equal(app.ctValues[hidden.id],'Hidden durable draft');assert.equal(app.ctValues[visible.id],'Visible durable draft');assert.equal(app.ctValues[original.fields[2].id],'F');
    assert.deepEqual(original,before);
});

test('TM replacement cancellation and late confirmation preserve changed draft, field and scope',async()=>{
    for(const change of ['cancel','draft','field','account','group','unit','selection','history']){
        const {app,original}=harness(),held=deferred(),match={id:'memory-id',target:'Raw TM@literal\\n\r\ntranslation'};
        const second={...original.fields[0],id:JSON.stringify(['Other',null]),name:'Other',target:'Other draft'};
        original.fields.push(second);app.ctValues= S.valuesFor(original);app.ctFocusedField=fieldId;app.ctMemoryResults=[match];
        const values=app.ctValues,baseline=clone(original);let edits=0,focus=0;
        app.appConfirm=()=>held.promise;app.ctEdited=()=>edits++;app.ctFocusTarget=()=>focus++;
        const applying=app.ctApplyMemory(match);await settle();
        if(change==='draft')app.ctValues[fieldId]='New typing';
        else if(change==='field')app.ctFocusedField=second.id;
        else if(change==='unit')app.ctSelection='replacement';
        else if(change==='selection')app._ctSelectRun={unitId:original.id};
        else if(change==='history')app.ctHistoryViewer=true;
        else if(['account','group'].includes(change))app.ctWorkspace={scope:{...scope,[change==='account'?'accountId':'groupId']:'replacement'}};
        held.resolve(change!=='cancel');assert.equal(await applying,false,change);
        assert.equal(app.ctValues,values);assert.equal(app.ctValues[fieldId],change==='draft'?'New typing':baseline.fields[0].target);
        assert.equal(app.ctValues[second.id],'Other draft');assert.equal(edits,0);assert.equal(focus,0);assert.deepEqual(original,baseline);
    }
});

test('TM confirmation rejects changed and removed background matches but accepts an equivalent refreshed match',async()=>{
    for(const change of ['mutated','removed','replaced','equivalent']){
        const {app,original}=harness(),held=deferred(),match={id:'memory-id',target:'Raw TM@literal\\n\r\ntranslation'};
        app.ctFocusedField=fieldId;app.ctMemoryResults=[match];app.appConfirm=()=>held.promise;let edits=0,focus=0;
        app.ctEdited=field=>{assert.equal(field,original.fields[0]);edits++;};app.ctFocusTarget=(full,id)=>{assert.equal(id,fieldId);focus++;};
        const applying=app.ctApplyMemory(match);await settle();
        if(change==='mutated')match.target='Changed after confirmation';
        else if(change==='removed')app.ctMemoryResults=[];
        else app.ctMemoryResults=[{...match,target:change==='replaced'?'Replacement target':match.target}];
        held.resolve(true);assert.equal(await applying,change==='equivalent',change);
        assert.equal(app.ctValues[fieldId],change==='equivalent'?'Raw TM@literal\\n\r\ntranslation':original.fields[0].target);
        assert.equal(edits,change==='equivalent'?1:0);assert.equal(focus,change==='equivalent'?1:0);
    }
});

test('TM refuses stale match IDs and modal or busy editor before requesting replacement confirmation',async()=>{
    for(const state of ['stale','history','busy']){
        const {app,original}=harness(),match={id:'memory-id',target:'TM translation'};
        app.ctMemoryResults=state==='stale'?[]:[match];app.ctHistoryViewer=state==='history';app.ctBusy=state==='busy';
        app.appConfirm=()=>assert.fail('Ineligible TM insertion cannot ask to replace a draft');app.ctEdited=()=>assert.fail('Ineligible TM insertion cannot mutate');
        assert.equal(await app.ctApplyMemory(match),false);assert.equal(app.ctValues[fieldId],original.fields[0].target);
    }
});
test('blank-source authored text is visible and remains in real durable saves and recoverable history',async()=>{
    const original=blankEnglishUnit(),snapshot=clone(original),hidden=original.fields[0],visible=original.fields[1],f=fixture();
    await f.store.import(scope,{units:[original],assets:[asset]});const {app}=visibleFieldsHarness(original);
    app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctDraftDirty=true;
    app.ctValues[hidden.id]='Authored hidden@value\\n\nkept';app.ctValues[visible.id]='Authored visible';
    assert.deepEqual(Array.from(app.ctFieldsFor(original),field=>field.name),['Blank','Text','Gender']);assert.equal(await app.ctSave(),true);
    const saved=(await f.store.getSaved(scope))[original.id],retained=await f.store.getUnit(scope,original.id),history=await f.store.listHistory(scope,original.id);
    assert.equal(saved.values[hidden.id],'Authored hidden@value\\n\nkept');assert.equal(saved.values[visible.id],'Authored visible');assert.equal(saved.values[original.fields[2].id],'F');
    assert.deepEqual(S.normalizeUnit(retained),S.normalizeUnit(snapshot));assert.equal(history.at(-1).after.values[hidden.id],saved.values[hidden.id]);
    assert.deepEqual(original,snapshot);assert.equal(app.ctStatus(original).saved,true);
});
test('late same-ID hydration cannot publish old blank-field drafts or focus into a replacement content group',async()=>{
    const original=blankEnglishUnit(),replacement=blankEnglishUnit(),pending=deferred(),{app}=visibleFieldsHarness(original,{ctSelection:'',ctValues:{}});
    replacement.fields[1].source='Replacement visible English';const values=S.valuesFor(replacement);
    app._ctStore={getDraft:()=>pending.promise};app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};
    app.ctLoadComments=()=>{};app.ctLoadCommentDraft=()=>{};app.ctFocusTarget=()=>assert.fail('Old hydration must not steal focus');
    const selecting=app.ctSelect(original,true);await settle();
    app.ctWorkspace={scope:{...scope,versionId:'v2',groupId:'replacement-group'}};app.ctUnits=[replacement];app._ctUnitIndex=new Map([[replacement.id,replacement]]);
    app.ctSelection=replacement.id;app.ctValues=values;app.ctFocusedField=replacement.fields[1].id;
    pending.resolve({values:{[original.fields[0].id]:'Old hidden draft'},revision:4});assert.equal(await selecting,false);
    assert.equal(app.ctValues,values);assert.equal(app.ctWorkspace.scope.groupId,'replacement-group');assert.equal(app.ctPreviewField,replacement.fields[1]);
    assert.equal(app.ctValues[replacement.fields[0].id],'');
});

test('sheet filtering matches names without changing workbook identities, selection or record filters',()=>{
    const sheets=[{key:JSON.stringify(['normal','Shared']),role:'normal',name:'Shared'},
        {key:JSON.stringify(['gender','Shared']),role:'gender',name:'Shared'},
        {key:JSON.stringify(['normal','Quest Text']),role:'normal',name:'Quest Text'},
        {key:JSON.stringify(['gender','NPCDialogue']),role:'gender',name:'NPCDialogue'}],
        {app,mixin}=harness({_ctSheets:sheets,ctSheet:sheets[2].key,ctSearch:'retained record query',ctAppliedSearch:'retained record query',
            ctSelectedFilters:['missing','warning']});
    Object.defineProperty(app,'ctSheets',{get:()=>mixin.computed.ctSheets.call(app)});
    Object.defineProperty(app,'ctFilteredSheets',{get:()=>mixin.computed.ctFilteredSheets.call(app)});
    assert.equal(app.ctSheetFilter,'');assert.deepEqual(Array.from(app.ctFilteredSheets),sheets);
    app.ctSheetFilter='  sHaR  ';assert.deepEqual(Array.from(app.ctFilteredSheets),sheets.slice(0,2));
    assert.equal(app.ctFilteredSheets[0],sheets[0]);assert.equal(app.ctFilteredSheets[1],sheets[1]);
    assert.notEqual(app.ctFilteredSheets[0].key,app.ctFilteredSheets[1].key,'same-named workbook roles remain separate selectable sheets');
    app.ctSheetFilter='quest';assert.deepEqual(Array.from(app.ctFilteredSheets),[sheets[2]]);
    app.ctSheetFilter='gender';assert.equal(app.ctFilteredSheets.length,0,'role labels are not sheet names');
    app.ctSheetFilter=' \t ';assert.deepEqual(Array.from(app.ctFilteredSheets),sheets);
    assert.equal(app.ctSheet,sheets[2].key);assert.equal(app.ctSearch,'retained record query');assert.equal(app.ctAppliedSearch,'retained record query');
    assert.deepEqual(app.ctSelectedFilters,['missing','warning']);
    app.ctSheetFilter='stale sheet query';app.ctFence();assert.equal(app.ctSheetFilter,'');
});

test('ClientText status chips default Unchanged off and use OR matching with scoped diagnostic IDs',()=>{
    const complete=namedUnit('ID1'),missing=namedUnit('ID2','Blank',''),outdated=namedUnit('ID3','Review','Translation',true),
        {app,mixin}=listHarness({ctUnits:[complete,missing,outdated],ctSelection:complete.id,_ctUnitIndex:new Map([complete,missing,outdated].map(value=>[value.id,value]))});
    app.ctSelectedFilters=mixin.data().ctSelectedFilters;
    assert.deepEqual(Array.from(app.ctSelectedFilters),['missing','saved','revised','outdated','error','warning','mtl']);
    assert.deepEqual(Array.from(app.ctRows,row=>row.id),[missing.id,outdated.id]);
    app.ctSelectedFilters.push('unchanged');assert.deepEqual(Array.from(app.ctRows,row=>row.id),[complete.id,missing.id,outdated.id]);
    app.ctSelectedFilters=['unchanged'];assert.deepEqual(Array.from(app.ctRows,row=>row.id),[complete.id]);
    app.ctDiagnostics={[complete.id]:[{severity:'error'},{severity:'error'},{severity:'warning'}],[missing.id]:[{severity:'warning'}]};
    assert.equal(app.ctDiagnosticCounts.error,1);assert.equal(app.ctDiagnosticCounts.warning,2);
    app.ctSelectedFilters=['error','outdated'];assert.deepEqual(Array.from(app.ctRows,row=>row.id),[complete.id,outdated.id]);
    assert.equal(app.ctStatusFilterOptions.find(option=>option.key==='warning').count,2);
    app.ctSelectedFilters=[];assert.equal(app.ctRows.length,0);
    app.ctFilter='missing';assert.deepEqual(Array.from(app.ctRows,row=>row.id),[missing.id],'legacy scalar filters remain compatible');
});

test('ClientText internal draft tracking includes scoped durable and current drafts without exposing a status filter',async()=>{
    const first=namedUnit('DraftOne'),second=namedUnit('DraftTwo'),third=namedUnit('Clean'),
        {app}=listHarness({ctUnits:[first,second,third],_ctUnitIndex:new Map([first,second,third].map(unit=>[unit.id,unit])),ctSelection:second.id});
    app._ctStore={async getDraftSummaries(captured){assert.equal(captured.groupId,scope.groupId);return[{unitId:first.id,revision:3,updatedAt:1}];}};
    await app.ctRefreshDraftSummaries();app.ctDraftDirty=true;app.ctSelectedFilters=['draft'];
    assert.deepEqual(Array.from(app.ctRows,row=>row.id),[first.id,second.id]);assert.equal(app.ctDraftCount,2);
    assert.equal(app.ctStatusFilterOptions.some(option=>option.key==='draft'),false);
    assert.equal(app.ctStatus(first).saved,false);assert.equal(app.ctStatus(first).unchanged,true);
    app.ctSelection=first.id;assert.equal(app.ctDraftCount,1,'the selected private draft is not double-counted');
    const pending=deferred();app._ctStore.getDraftSummaries=()=>pending.promise;const loading=app.ctRefreshDraftSummaries();
    app.ctWorkspace={scope:{...scope,groupId:'replacement'}};const current=[{unitId:third.id,revision:1,updatedAt:2}];app.ctDraftSummaries=current;
    pending.resolve([{unitId:first.id,revision:9,updatedAt:3}]);await loading;assert.equal(app.ctDraftSummaries,current,'late old-group draft summaries cannot publish into the replacement group');
});
test('draft checkpoints preserve worklist membership identity while refreshing summary metadata',async()=>{
    const {app}=listHarness();let summaries=[{unitId:'first',revision:1,updatedAt:1},{unitId:'second',revision:1,updatedAt:2}];
    app._ctStore={async getDraftSummaries(){return clone(summaries);}};
    await app.ctRefreshDraftSummaries();const initial=app.ctDraftSummaries;
    summaries=[{unitId:'second',revision:2,updatedAt:3},{unitId:'first',revision:3,updatedAt:4}];
    await app.ctRefreshDraftSummaries();assert.equal(app.ctDraftSummaries,initial);
    assert.deepEqual(Array.from(app.ctDraftSummaries,summary=>[summary.unitId,summary.revision,summary.updatedAt]),[['first',3,4],['second',2,3]]);
    summaries=[{unitId:'replacement',revision:1,updatedAt:5},summaries[0]];
    await app.ctRefreshDraftSummaries();assert.notEqual(app.ctDraftSummaries,initial,'equal-sized membership changes must publish');
    assert.deepEqual(Array.from(app.ctDraftSummaries,summary=>summary.unitId),['replacement','second']);
    summaries=[];await app.ctRefreshDraftSummaries();assert.equal(app.ctDraftSummaries.length,0,'discarded drafts leave the worklist');
    const empty=app.ctDraftSummaries;await app.ctRefreshDraftSummaries();assert.equal(app.ctDraftSummaries,empty);
});
test('ClientText draft controls stay hidden for untouched rows, ordinary typing and unrelated errors',()=>{
    const {app,original}=listHarness();assert.equal(app.ctDraftBlocked,false);
    app.ctValues[fieldId]='Ordinary typing';app.ctDraftDirty=true;
    app.ctDraftSummaries=[{unitId:original.id,revision:2}];app.ctError='Could not load Dictionary';
    assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftCount,1);
    assert.equal(app.ctStatus(original).saved,false,'control visibility cannot stage a draft or change status');
    app.ctChoices=[{fieldId,local:'Ordinary typing',remote:'Incoming'}];assert.equal(app.ctDraftBlocked,true);
    app.ctQueueDraft=()=>{};app.ctChooseAlternative(app.ctChoices[0],'local');assert.equal(app.ctDraftBlocked,false);
    app.ctChoices=[{fieldId,local:'Older',remote:'Incoming'}];app.ctDraftDirty=false;
    assert.equal(app.ctDraftBlocked,false,'saved alternatives alone do not constitute a private draft');
});

test('ClientText checkpoint failures expose Discard only for the captured draft and clear after a successful retry',async()=>{
    const {app}=listHarness({ctDraftDirty:true}),pending=deferred();let failing=true;
    app._ctStore={async putDraft(){if(failing)throw Error('Draft storage unavailable');return{revision:3};}};
    assert.equal(await app.ctFlushDraft(),false);assert.equal(app.ctDraftBlocked,true);
    failing=false;assert.equal(await app.ctFlushDraft(),true);assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftStageFailure,null);
    app.ctValues[fieldId]='Pending old text';app._ctStore.putDraft=()=>pending.promise;
    const flushing=app.ctFlushDraft();await settle();app.ctValues[fieldId]='Newer typing';pending.reject(Error('Late checkpoint failure'));
    assert.equal(await flushing,false);assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftStageFailure,null);
});

test('ClientText save failures expose only the current failed draft and survive successful checkpoint writes until saved',async()=>{
    const {app}=listHarness({ctDraftDirty:true}),signature=JSON.stringify([app.ctValues,app.ctReviewed]);let failSave=true;
    app._ctStore={async putDraft(){return{revision:3};},async save(_scope,_unitId,command){if(failSave)throw Error('Save storage unavailable');return{saved:{values:command.values,reviewed:command.reviewed,revision:1}};}};
    app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    assert.equal(await app.ctSave(),false);assert.equal(app.ctDraftBlocked,true);assert.equal(app.ctDraftStageFailure.signature,signature);
    assert.equal(await app.ctFlushDraft(),true);assert.equal(app.ctDraftBlocked,true,'a private checkpoint does not resolve a failed staging attempt');
    failSave=false;assert.equal(await app.ctSave(),true);assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftStageFailure,null);
    app.ctDraftDirty=true;app.ctValues[fieldId]='Another draft';app.ctRememberDraftStageFailure(app.ctContext(),app.ctSelection,JSON.stringify([app.ctValues,app.ctReviewed]),'save');
    app.ctQueueDraft=()=>{};app.ctEdited(app.ctCurrentUnit.fields[0]);assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftStageFailure,null);
});

test('late ClientText save failures cannot expose draft controls after typing, unit or scope changes',async()=>{
    for(const changed of ['typing','review','unit','account','group','language','epoch']){
        const {app}=listHarness({ctDraftDirty:true}),pending=deferred();app.ctFlushDraft=async()=>true;app._ctStore={save:()=>pending.promise};
        const saving=app.ctSave();await settle();
        if(changed==='typing')app.ctValues[fieldId]='Newer typing';
        else if(changed==='review')app.ctReviewed[fieldId]='Newer review';
        else if(changed==='unit')app.ctSelection='other-unit';
        else if(changed==='epoch')app._ctEpoch=1;
        else app.ctWorkspace={scope:{...scope,[changed==='account'?'accountId':changed==='group'?'groupId':'language']:'other'}};
        pending.reject(Error('Late failed save'));assert.equal(await saving,false);assert.equal(app.ctDraftBlocked,false,changed);assert.equal(app.ctDraftStageFailure,null,changed);
    }
});

test('ClientText table sorting and search preserve raw @, literal escapes, newlines and committed values',()=>{
    const first=namedUnit('ID10','A@literal\\nactual\nline','Z'),second=namedUnit('ID2','B','A'),
        {app}=listHarness({ctUnits:[first,second],ctSelectedFilters:['unchanged','saved','revised']});
    first.fields[0].sourceCell='B2';first.fields[0].targetCell='C2';
    second.fields[0].sourceCell='B10';second.fields[0].targetCell='C10';
    assert.equal(app.ctSort,'row');assert.equal(app.ctSortDir,'asc');
    assert.deepEqual(Array.from(app.ctRows,row=>row.recordId),['ID10','ID2'],'default row sort uses numeric worksheet positions');
    app.ctSortBy('row');assert.deepEqual(Array.from(app.ctRows,row=>row.recordId),['ID2','ID10']);
    app.pageSize=1;app.ctPage=2;assert.equal(app.ctSortValue(app.ctPageRows[0],'row'),2,'pagination retains the original row number');
    app.ctAppliedSearch='B';assert.equal(app.ctSortValue(app.ctRows[0],'row'),10,'filtering retains the original row number');app.ctAppliedSearch='';
    app.ctSortBy('filename');
    assert.deepEqual(Array.from(app.ctRows,row=>row.recordId),['ID2','ID10']);
    app.ctSortBy('filename');assert.deepEqual(Array.from(app.ctRows,row=>row.recordId),['ID10','ID2']);
    app.ctSortBy('english');assert.equal(app.ctRows[0],first);
    const order=app._ctOrderCache.ascending;app.ctAppliedSearch='B';assert.equal(app.ctRows[0],second);assert.equal(app._ctOrderCache.ascending,order,'search filters reuse immutable source order');app.ctAppliedSearch='';
    app.ctSortBy('translation');assert.equal(app.ctRows[0],second);
    app.ctValues={[fieldId]:'0 draft'};assert.equal(app.ctRows[0],second,'drafts never change committed sort data');
    app.ctSaved={[first.id]:{values:{[fieldId]:'0 accepted'},revision:1,reviewed:{}}};assert.equal(app.ctRows[0],first,'saved identity invalidates target sort cache');
    app.ctSearch='literal\\n';app.ctApplySearch();assert.deepEqual(Array.from(app.ctRows,row=>row.id),[first.id]);
    app.ctSearch='literal\n';app.ctApplySearch();assert.equal(app.ctRows.length,0,'literal escape never becomes an actual newline');
    app.ctResetFilters();assert.equal(app.ctSearch,'');assert.equal(app.ctAppliedSearch,'');assert.equal(app.ctPage,1);
    assert.equal(first.fields[0].source,'A@literal\\nactual\nline');
});
test('row clicks follow inline preference and controls keep native editing and selection',async()=>{
    const {app,original}=listHarness(),calls=[];app.ctSelect=async(...args)=>{calls.push(args);return true;};
    for(const method of ['ctRowClick','ctRowDoubleClick'])assert.equal(app[method](original,rowEvent('',true)),false);
    const typing=rowEvent('Enter',true);assert.equal(await app.ctRowKeydown(original,typing),false);assert.equal(typing.defaultPrevented,undefined);
    await app.ctRowClick(original,rowEvent(''));assert.equal(calls.at(-1)[1],true);
    app.inlineEditor=true;await app.ctRowClick(original,rowEvent(''));assert.equal(calls.at(-1)[1],false);
    await app.ctRowDoubleClick(original,rowEvent(''));assert.equal(calls.at(-1)[1],true);
    for(const call of calls)assert.equal(call[2].saveInline,true,'Row activation carries the outgoing inline save intent.');
});
test('same-unit inline to full transitions preserve exact drafts, review choices, tool tab and history',async()=>{
    const {app,original}=listHarness({inlineEditor:true,ctTool:'history',ctHistory:[{key:'history'}],ctLookup:'retained lookup',ctDraftDirty:true}),
        values={[fieldId]:'@literal\\nactual\nไทย'},reviews={[fieldId]:'review'},choices=[{fieldId,local:'prior'}];
    app.ctValues=values;app.ctReviewed=reviews;app.ctChoices=choices;app.ctComments=[{text:'kept'}];let layouts=0,focus=0;
    app.ctFlushDraft=async()=>{throw Error('same-unit transition must not reload its draft');};
    app.observeInlineBlocks=()=>layouts++;app.ctFocusTarget=()=>focus++;
    assert.equal(await app.ctSelect(original,true),true);assert.equal(app.ctEditor,true);assert.equal(app.ctValues,values);assert.equal(app.ctReviewed,reviews);
    assert.equal(app.ctChoices,choices);assert.equal(app.ctTool,'history');assert.equal(app.ctHistory[0].key,'history');assert.equal(app.ctLookup,'retained lookup');
    assert.equal(app.ctComments[0].text,'kept');assert.equal(app.ctDraftDirty,true);assert.equal(layouts,1);assert.equal(focus,1);
});
test('a double-click during inline draft hydration keeps its full-editor intent without reloading the record',async()=>{
    const pending=deferred(),{app,original}=listHarness({inlineEditor:true,ctSelection:''});let reads=0;
    app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>true;
    app._ctStore={async getDraft(){reads++;return pending.promise;}};app.ctLoadComments=()=>{};app.ctLoadCommentDraft=()=>{};
    const selecting=app.ctRowClick(original,rowEvent(''));await settle();assert.equal(app.ctBusy,true);
    assert.equal(app.ctRowDoubleClick(original,rowEvent('')),true);pending.resolve({values:{[fieldId]:'preserved draft'},reviewed:{},revision:2});
    assert.equal(await selecting,true);assert.equal(reads,1);assert.equal(app.ctEditor,true);assert.equal(app.ctValues[fieldId],'preserved draft');assert.equal(app.ctDraftDirty,true);
});
test('a dirty inline row click waits for its save and a double-click upgrades the same pending selection',async()=>{
    const rows=[namedUnit('Before'),namedUnit('After')],pointer=deferred(),save=deferred(),calls=[],
        {app,window}=listHarness({inlineEditor:true,ctDraftDirty:true,ctUnits:rows,ctSelection:rows[0].id,
            ctValues:S.valuesFor(rows[0]),_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit]))});
    app.ctValues[fieldId]='Exact outgoing@draft\\n\nไทย';const values=app.ctValues;
    window.document={activeElement:{closest:()=>null},hidden:false,hasFocus:()=>true};
    app.waitForInlineRowPointer=()=>pointer.promise;
    app.ctHasEditorChanges=()=>true;
    app.ctSave=async()=>{calls.push(['save',app.ctSelection,app.ctValues]);app.ctBusy=true;try{return await save.promise;}finally{app.ctBusy=false;}};
    app.ctFlushDraft=async()=>{calls.push(['checkpoint',app.ctSelection]);return true;};app.ctFlushCommentDraft=async()=>{};
    app._ctStore={async getDraft(_scope,id){calls.push(['read',id]);return null;}};
    app.ctLoadCommentDraft=()=>{};app.ctRefreshDraftSummaries=()=>{};app.scheduleClientTextDictionaryMatches=()=>{};
    app.ctFocusTarget=()=>calls.push(['focus',app.ctSelection]);app.ctRefreshLayout=()=>calls.push(['layout',app.ctSelection]);
    app.ctInlineFocusOut({target:{},relatedTarget:null});await new Promise(resolve=>setTimeout(resolve,10));
    assert.deepEqual(calls,[]);assert.equal(app.ctInlineClosed,false,'Holding the mouse down keeps the outgoing row height stable.');
    const selecting=app.ctRowClick(rows[1],rowEvent(''));await settle();
    assert.equal(app.ctSelection,rows[0].id);assert.equal(app.ctValues,values);assert.equal(app.ctInlineClosed,false);
    assert.equal(calls.length,1);assert.equal(calls[0][0],'save');assert.equal(calls[0][1],rows[0].id);assert.equal(calls[0][2],values);
    assert.equal(app._ctSelectRun.pending,true);assert.equal(app.ctRowDoubleClick(rows[1],rowEvent('')),true);
    assert.equal(app._ctSelectRun.full,true,'The full-editor intent is retained while the previous row is saving.');
    pointer.resolve();await new Promise(resolve=>setTimeout(resolve,10));assert.equal(calls.length,1,'Deferred blur cannot race the click with another save.');
    save.resolve(true);assert.equal(await selecting,true);
    assert.equal(app.ctSelection,rows[1].id);assert.equal(app.ctEditor,true);assert.equal(app.ctInlineClosed,false);assert.equal(app._ctSelectRun.pending,false);
    assert.deepEqual(calls.map(call=>call[0]),['save','checkpoint','read','layout','focus']);
});
test('a failed outgoing inline save leaves the selected row and exact draft ready for retry',async()=>{
    const rows=[namedUnit('Before'),namedUnit('After')],{app}=listHarness({inlineEditor:true,ctDraftDirty:true,ctUnits:rows,ctSelection:rows[0].id,
        ctValues:S.valuesFor(rows[0]),_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit]))});
    app.ctValues[fieldId]='Retained@literal\\n\n';const values=app.ctValues;let saves=0;
    app.ctHasEditorChanges=()=>true;app.ctSave=async()=>{saves++;return false;};
    app.ctFlushDraft=()=>assert.fail('A failed save cannot move on to another draft.');
    app.ctFlushCommentDraft=()=>assert.fail('A failed save cannot flush another selection.');
    for(const method of ['ctRowClick','ctRowDoubleClick']){
        assert.equal(await app[method](rows[1],rowEvent('')),false);assert.equal(app._ctSelectRun.pending,false);
        assert.equal(app.ctSelection,rows[0].id);assert.equal(app.ctValues,values);assert.equal(app.ctDraftDirty,true);
        assert.equal(app.ctInlineClosed,false);assert.equal(app.ctEditor,false);
    }
    assert.equal(saves,2);
});
test('an outgoing inline save cannot select its destination after the workspace or browse generation changes',async()=>{
    for(const changed of ['account','group','language','generation']){
        const rows=[namedUnit('Before'),namedUnit('After')],save=deferred(),{app}=listHarness({inlineEditor:true,ctDraftDirty:true,ctUnits:rows,ctSelection:rows[0].id,
            ctValues:S.valuesFor(rows[0]),_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit]))});
        app.ctValues[fieldId]='Old scope@draft\\n\n';const values=app.ctValues;
        app.ctHasEditorChanges=()=>true;app.ctSave=()=>save.promise;
        app.ctFlushDraft=()=>assert.fail('A stale save cannot checkpoint the replacement workspace.');
        app.ctFlushCommentDraft=()=>assert.fail('A stale save cannot flush replacement comments.');
        const selecting=app.ctRowClick(rows[1],rowEvent(''));await settle();assert.equal(app._ctSelectRun.pending,true,changed);
        if(changed==='generation')app._ctBrowseGeneration=1;
        else app.ctWorkspace={scope:{...scope,[changed==='account'?'accountId':changed==='group'?'groupId':'language']:'replacement'}};
        save.resolve(true);assert.equal(await selecting,false,changed);assert.equal(app._ctSelectRun.pending,false,changed);
        assert.equal(app.ctSelection,rows[0].id,changed);assert.equal(app.ctValues,values,changed);assert.equal(app.ctInlineClosed,false,changed);
    }
});
test('keyboard list navigation uses the page-size preference, keeps row focus and fences late scope changes',async()=>{
    const rows=Array.from({length:5},(_,index)=>namedUnit('ID'+index)),{app}=listHarness({ctUnits:rows,ctSelectedFilters:['unchanged'],ctSelection:rows[0].id,
        _ctUnitIndex:new Map(rows.map(value=>[value.id,value]))}),focus=[];
    app.ctSelect=async(target,full,options)=>{assert.equal(full,false);assert.equal(options.focus,false);app.ctSelection=target.id;return true;};
    app.ctFocusRow=id=>focus.push(id);
    const next=rowEvent('PageDown');assert.equal(await app.ctRowKeydown(rows[0],next),true);assert.equal(next.defaultPrevented,true);
    assert.equal(app.ctSelection,rows[2].id);assert.equal(app.ctPage,2);assert.equal(focus.at(-1),rows[2].id);
    const end=rowEvent('End');await app.ctRowKeydown(null,end);assert.equal(app.ctSelection,rows[4].id);assert.equal(app.ctPage,3);
    const pending=deferred();app.ctSelect=()=>pending.promise;const moving=app.ctRowKeydown(rows[4],rowEvent('Home'));
    app.managedCatalogScope='bob:poe2';app.ctWorkspace={scope:{...scope,accountId:'bob'}};pending.resolve(true);
    assert.equal(await moving,false);assert.equal(focus.length,2,'late navigation never focuses another account workspace');
});
test('page changes and Close preserve durable drafts and cannot alter a replacement workspace',async()=>{
    const {app}=listHarness({ctUnits:[namedUnit('1'),namedUnit('2'),namedUnit('3')],ctSelectedFilters:['unchanged'],ctEditor:true}),pending=deferred();
    app.ctFlushDraft=()=>pending.promise;app.ctFlushCommentDraft=async()=>{};
    const turning=app.ctSetPage(2);app.ctWorkspace={scope:{...scope,groupId:'replacement'}};pending.resolve(true);
    assert.equal(await turning,false);assert.equal(app.ctPage,1);
    const closing=deferred();app.ctFlushDraft=()=>closing.promise;const close=app.ctCloseEditor();
    app.ctWorkspace={scope:{...scope,groupId:'newer'}};closing.resolve(true);assert.equal(await close,false);assert.equal(app.ctEditor,true);
    app.ctFlushDraft=async()=>true;let focused=0;app.ctFocusRow=()=>focused++;
    assert.equal(await app.ctCloseEditor(),true);assert.equal(app.ctEditor,false);assert.equal(focused,1);assert.ok(app.ctCurrentUnit);
});

test('ClientText page buttons reveal the directional edge without activating a record or moving button focus',async()=>{
    const rows=Array.from({length:5},(_,index)=>namedUnit('ID'+index)),{app,window}=listHarness({ctUnits:rows,
        _ctUnitIndex:new Map(rows.map(value=>[value.id,value])),ctSelection:rows[0].id}),reveals=[];
    app.ctFlushDraft=async()=>true;app.ctFocusRow=(id,moveFocus,block)=>reveals.push({id,moveFocus,block});
    const button={};window.document={activeElement:button};
    app.$refs.ctFileTableRegion={contains:()=>false};
    app.ctSelect=()=>assert.fail('Paging must not activate a record.');
    assert.equal(await app.ctSetPage(2),true);
    assert.equal(await app.ctSetPage(3),true);
    assert.equal(await app.ctSetPage(2),true);
    assert.deepEqual(reveals,[{id:rows[2].id,moveFocus:false,block:'start'},
        {id:rows[4].id,moveFocus:false,block:'start'},{id:rows[3].id,moveFocus:false,block:'end'}]);
    assert.equal(app.ctSelection,rows[0].id);assert.equal(window.document.activeElement,button);
    await app.ctSetPage(2);assert.equal(reveals.length,3,'A boundary/no-op does not move the page.');
    window.document.activeElement=app.$refs.ctFileTableRegion;
    await app.ctSetPage(1);assert.equal(reveals.at(-1).moveFocus,true);
});

test('a page render superseded by a scope change cannot scroll a replacement ClientText workspace',async()=>{
    const rows=Array.from({length:3},(_,index)=>namedUnit('ID'+index)),{app}=listHarness({ctUnits:rows}),paint=deferred();
    app.ctFlushDraft=async()=>true;app.$nextTick=()=>paint.promise;
    app.ctFocusRow=()=>assert.fail('A stale page render must not scroll.');
    const turning=app.ctSetPage(2);await settle();
    app.ctWorkspace={scope:{...scope,groupId:'replacement'}};paint.resolve();
    assert.equal(await turning,false);
});

test('leaving a ClientText inline row stages changed work through its save owner and closes only after success',async()=>{
    const {app,window}=listHarness({inlineEditor:true,ctDraftDirty:true}),calls=[];
    window.document={activeElement:{closest:()=>null},hidden:false,hasFocus:()=>true};
    app.ctHasEditorChanges=()=>true;app.ctSave=async()=>{calls.push('save');return true;};app.ctFlushDraft=async()=>{calls.push('checkpoint');return true;};app.ctRefreshLayout=()=>calls.push('layout');
    app.ctInlineFocusOut({target:{},relatedTarget:null});await new Promise(resolve=>setTimeout(resolve,10));
    assert.deepEqual(calls,['save','checkpoint','layout']);assert.equal(app.ctInlineClosed,true);
});

test('failed inline promotion and a replaced scope preserve the recoverable editor without a late close',async()=>{
    for(const replace of [false,true]){
        const {app,window}=listHarness({inlineEditor:true,ctDraftDirty:true}),held=deferred(),entered=deferred(),text=app.ctValues;
        window.document={activeElement:{closest:()=>null},hidden:false,hasFocus:()=>true};app.ctHasEditorChanges=()=>true;
        app.ctSave=async()=>{entered.resolve();return held.promise;};app.ctFlushDraft=()=>assert.fail('Failed or stale promotion cannot checkpoint another scope');app.ctRefreshLayout=()=>assert.fail('Failed or stale promotion cannot change layout');
        app.ctInlineFocusOut({target:{},relatedTarget:null});await entered.promise;
        if(replace)app.ctWorkspace={scope:{...scope,groupId:'replacement'}};
        held.resolve(replace);await new Promise(resolve=>setTimeout(resolve,10));assert.equal(app.ctInlineClosed,false);assert.equal(app.ctValues,text);assert.equal(app.ctDraftDirty,true);
    }
});

test('moving focus inside the selected row, shared tools or modal preserves ClientText inline editing',async()=>{
    const {app,window}=listHarness({inlineEditor:true});let saves=0;app.ctSave=async()=>{saves++;return true;};app.ctHasEditorChanges=()=>true;
    window.document={activeElement:null,hidden:false,hasFocus:()=>true};
    for(const surface of ['row','tools','dialog']){
        const target={closest:selector=>surface==='row'&&selector==='tr[data-unit-id]'?{dataset:{unitId:app.ctSelection}}
            :surface!=='row'&&selector.includes('data-inline-focus-surface')?{}:null};
        app.ctInlineFocusOut({target:{},relatedTarget:target});
    }
    await new Promise(resolve=>setTimeout(resolve,10));assert.equal(saves,0);assert.equal(app.ctInlineClosed,false);
});
test('Discard draft is revision-checked, preserves saved work and retains typing that arrived during deletion',async()=>{
    const f=fixture();await f.store.import(scope,{units:[unit()],assets:[asset]});
    const {app,original}=listHarness({ctDraftDirty:true,ctValues:{[fieldId]:'discard me'}});app._ctStore=f.store;
    const saved=await f.store.save(scope,original.id,{jobId:'accepted',values:{[fieldId]:'Saved exact@\\n'},reviewed:{}});
    app.ctSaved={[original.id]:saved.saved};app._ctEditRevision=saved.saved.revision;
    app.ctRememberDraftStageFailure(app.ctContext(),original.id,JSON.stringify([app.ctValues,app.ctReviewed]),'save');assert.equal(app.ctDraftBlocked,true);
    assert.equal(await app.ctDiscardDraft(),true);assert.ok(!await f.store.getDraft(scope,original.id));
    assert.equal(app.ctDraftBlocked,false);assert.equal(app.ctDraftStageFailure,null);
    assert.equal(app.ctValues[fieldId],'Saved exact@\\n');assert.equal(app.ctDraftDirty,false);assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],'Saved exact@\\n');
    const pending=deferred(),calls=[];app.ctValues={[fieldId]:'old draft'};app.ctDraftDirty=true;
    app.ctFlushDraft=async()=>{app._ctDraftRevision=8;return true;};app._ctStore={async discardDraft(captured,id,options){calls.push({captured,id,options});await pending.promise;}};
    app.ctQueueDraft=()=>calls.push('new draft queued');const removing=app.ctDiscardDraft();await settle();app.ctValues[fieldId]='newer typing';pending.resolve();
    assert.equal(await removing,false);assert.equal(app.ctValues[fieldId],'newer typing');assert.equal(app.ctDraftDirty,true);
    assert.equal(calls[0].options.expectedRevision,8);assert.equal(calls[0].captured.groupId,scope.groupId);assert.equal(calls[1],'new draft queued');
});
test('inline translation shortcuts respect autocomplete, raw text and read-only diagnostic modal boundaries',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields[0],first=inputFor(original,field);first.focus();
    const tab=event(field,'Tab');await app.ctTargetKeydown(field,tab);
    assert.equal(tab.defaultPrevented,true);assert.equal(focuses.at(-1).fieldId,original.fields[1].id);
    app.ctValues[field.id]='raw@literal\\nactual\nไทย';let selects=0;app.ctSelect=async(target,full)=>{assert.equal(target,original);assert.equal(full,true);selects++;};
    first.focus();const enter=event(field,'Enter',{ctrlKey:true});await app.ctTargetKeydown(field,enter);assert.equal(selects,1);assert.equal(app.ctValues[field.id],'raw@literal\\nactual\nไทย');
    app.ctCompletion={fieldId:field.id,items:[]};const escape=event(field,'Escape');app.ctTargetKeydown(field,escape);assert.equal(escape.defaultPrevented,true);assert.equal(app.ctCompletion,null);
    const composing=event(field,'Enter',{ctrlKey:true,isComposing:true});app.ctTargetKeydown(field,composing);assert.equal(selects,1);
    let saves=0;app.ctSave=async()=>saves++;app.$refs.ctDiagnosticDialog={open:true,close(){this.open=false;}};
    const save=rowEvent('F2');await app.ctKey(save);assert.equal(saves,0);
    let scanned=false;app.ctScan=()=>scanned=true;app.ctStartScan();assert.equal(scanned,true);assert.equal(app.$refs.ctDiagnosticDialog.open,true,'scan progress stays in the shared modal');
    const sideSave=rowEvent('F2',true);await app.ctKey(sideSave);assert.equal(saves,0,'sidebar controls never save the underlying translation');
});
test('ClientText target navigation uses numeric worksheet columns without changing immutable export coordinates',()=>{
    const {app,original,inputs}=keyboardHarness(),before=clone(original),fieldIds=original.fields.map(field=>field.id),
        expected=['D2','F2','H2','I2','Z2','AB2'];
    assert.deepEqual(Array.from(app.ctTabFields(),field=>field.targetCell),expected);
    assert.deepEqual(Array.from(app.ctTargetInputs(),input=>original.fields.find(field=>field.id===input.dataset.ctTarget).targetCell),expected);
    assert.deepEqual(Array.from(inputs(),input=>original.fields.find(field=>field.id===input.dataset.ctTarget).targetCell),['F2','H2','I2','Z2','AB2','D2'],
        'rendered grouped order deliberately differs from worksheet order');
    assert.deepEqual(original,before);assert.deepEqual(original.fields.map(field=>field.id),fieldIds);
    assert.equal(app.ctTabFields().find(field=>field.kind==='form' && !field.target).required,false,'optional blank forms stay in the navigation order');
});

for(const full of [false,true])test(`worksheet-order Tab and Shift+Tab ${full?'full':'inline'} traversal skips hidden English and includes Gender and optional forms`,async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(undefined,{ctEditor:full}),byCell=cell=>original.fields.find(field=>field.targetCell===cell);
    for(const [from,to,reverse] of [['D2','F2',false],['F2','H2',false],['H2','I2',false],['I2','Z2',false],['Z2','AB2',false],
        ['AB2','Z2',true],['Z2','I2',true],['I2','H2',true],['H2','F2',true],['F2','D2',true]]){
        const field=byCell(from),input=inputFor(original,field);input.focus();const key=event(field,'Tab',{shiftKey:reverse});
        await app.ctTargetKeydown(field,key);assert.equal(key.defaultPrevented,true,from+' to '+to);assert.equal(key.propagationStopped,true);
        assert.equal(focuses.at(-1).fieldId,byCell(to).id);assert.equal(app.ctFocusedField,byCell(to).id);
    }
    assert.equal(app.ctValues[byCell('K2').id],'');assert.equal(app.ctValues[byCell('I2').id],'');
});

test('inline worksheet boundaries save and navigate inline while full boundaries retain native surrounding controls',async()=>{
    const {app,original,inputFor,event}=keyboardHarness(),calls=[],first=original.fields.find(field=>field.targetCell==='D2'),last=original.fields.find(field=>field.targetCell==='AB2');
    app.ctSaveAndNavigate=async(...args)=>{calls.push(args);return true;};
    for(const [field,reverse] of [[last,false],[first,true]]){
        inputFor(original,field).focus();const key=event(field,'Tab',{shiftKey:reverse});await app.ctTargetKeydown(field,key);
        assert.equal(key.defaultPrevented,true);assert.equal(calls.at(-1)[0],reverse);assert.equal(calls.at(-1)[1].inline,true);assert.equal(calls.at(-1)[1].focusEnd,reverse);
    }
    const count=calls.length;app.ctEditor=true;
    for(const [field,reverse] of [[last,false],[first,true]]){
        inputFor(original,field).focus();const key=event(field,'Tab',{shiftKey:reverse});await app.ctTargetKeydown(field,key);assert.equal(key.defaultPrevented,undefined);
    }
    assert.equal(calls.length,count,'the full editor never moves to another ID on Tab');
});

test('full worksheet Tab reaches review and choice buttons before adjacent outside controls',async()=>{
    const {app,window,original,inputFor,event,focuses,controls,documentControls,inputs}=keyboardHarness(undefined,{ctEditor:true}),before=clone(app.ctValues);
    const control=(name,disabled=false)=>({dataset:{},tabIndex:0,isConnected:true,disabled,closest:()=>null,getClientRects:()=>[{}],
        focus(){window.document.activeElement=this;focuses.push({control:name});}});
    const prior=control('previous outside'),next=control('next outside'),disabled=control('disabled review',true),review=control('review'),choice=control('choice');
    controls.push(disabled,review,choice);documentControls.push(prior,...inputs(),...controls,next);
    const first=original.fields.find(field=>field.targetCell==='D2'),last=original.fields.find(field=>field.targetCell==='AB2');
    inputFor(original,last).focus();const toReview=event(last,'Tab');await app.ctTargetKeydown(last,toReview);
    assert.equal(toReview.defaultPrevented,true);assert.equal(focuses.at(-1).control,'review');
    const fromReview={...rowEvent('Tab'),target:review,shiftKey:true};app.ctFieldsKeydown(fromReview);assert.equal(fromReview.defaultPrevented,true);
    assert.equal(focuses.at(-1).fieldId,last.id,'reverse from the first auxiliary button reaches the last worksheet cell');
    const toChoice={...rowEvent('Tab'),target:review};app.ctFieldsKeydown(toChoice);assert.equal(toChoice.defaultPrevented,true);assert.equal(focuses.at(-1).control,'choice');
    const toNext={...rowEvent('Tab'),target:choice};app.ctFieldsKeydown(toNext);assert.equal(toNext.defaultPrevented,true);assert.equal(focuses.at(-1).control,'next outside');
    inputFor(original,first).focus();const toPrior=event(first,'Tab',{shiftKey:true});await app.ctTargetKeydown(first,toPrior);
    assert.equal(toPrior.defaultPrevented,true);assert.equal(focuses.at(-1).control,'previous outside');
    const count=focuses.length;
    for(const flags of [{isComposing:true},{keyCode:229},{ctrlKey:true},{metaKey:true},{altKey:true}])app.ctFieldsKeydown({...rowEvent('Tab'),target:review,...flags});
    assert.equal(focuses.length,count);assert.deepEqual(app.ctValues,before);assert.equal(app.ctEditor,true);assert.equal(app.ctSelection,original.id);
});

test('completion and whole-cell optional-form NONEXISTENT take precedence over worksheet traversal',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),form=original.fields.find(field=>field.form==='FS'),input=inputFor(original,form);
    input.focus();app.ctValues[form.id]='NON';input.setSelectionRange(3,3);let moves=0;app.ctSaveAndNavigate=async()=>{moves++;};
    const non=event(form,'Tab');await app.ctTargetKeydown(form,non);assert.equal(non.defaultPrevented,true);assert.equal(app.ctValues[form.id],'NONEXISTENT');assert.equal(moves,0);
    form.source='[First] [Second]';app.ctValues[form.id]='[';input.setSelectionRange(1,1);assert.equal(app.ctSuggest(form,{target:input}),true);
    const tab=event(form,'Tab');await app.ctTargetKeydown(form,tab);assert.equal(tab.defaultPrevented,true);
    assert.equal(app.ctValues[form.id],'[First]');assert.equal(focuses.at(-1).fieldId,form.id,'completion inserts into the current field rather than moving');
    app.ctValues[form.id]='[';input.setSelectionRange(1,1);app.ctSuggest(form,{target:input});const backward=event(form,'Tab',{shiftKey:true});
    await app.ctTargetKeydown(form,backward);assert.equal(app.ctCompletion,null);assert.equal(app.ctValues[form.id],'[');assert.equal(app.ctFocusedField,original.fields.find(field=>field.form==='MS').id);
});

test('inline Ctrl+Enter and Escape return to the exact worksheet field and caret without rehydrating or changing raw drafts',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),form=original.fields.find(field=>field.form==='FS'),input=inputFor(original,form),
        values=S.valuesFor(original),reviews={[form.id]:'retained review'},choices=[{fieldId:form.id,local:'retained alternative'}];
    values[form.id]='@raw\\nactual\nไทย';app.ctValues=values;app.ctReviewed=reviews;app.ctChoices=choices;app.ctDraftDirty=true;app.ctTool='history';
    app._ctStore.getDraft=()=>assert.fail('the same immutable record must not be rehydrated');input.focus();input.setSelectionRange(2,7,'backward');
    const enter=event(form,'Enter',{ctrlKey:true});await app.ctTargetKeydown(form,enter);
    assert.equal(enter.defaultPrevented,true);assert.equal(enter.propagationStopped,true);assert.equal(app.ctEditor,true);assert.equal(app.ctFocusedField,form.id);
    assert.equal(focuses.at(-1).fieldId,form.id);assert.equal(app.ctValues,values);assert.equal(app.ctReviewed,reviews);assert.equal(app.ctChoices,choices);
    app.ctValues[form.id]+=' edited';const escape=event(form,'Escape');await app.ctTargetKeydown(form,escape);if(!escape.defaultPrevented)await app.ctKey(escape);
    assert.equal(escape.defaultPrevented,true);assert.equal(app.ctEditor,false);assert.equal(app.ctFocusedField,form.id);assert.equal(focuses.at(-1).fieldId,form.id);
    assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,7);assert.equal(app.ctValues[form.id],'@raw\\nactual\nไทย edited');
    assert.equal(app.ctDraftDirty,true);assert.equal(app.ctTool,'history');assert.equal(app.ctValues,values);
});

test('worksheet keyboard navigation rejects IME, modifiers, busy work, overlays and pending selection',async()=>{
    const cases=[{isComposing:true},{keyCode:229},{ctrlKey:true},{metaKey:true},{altKey:true},{defaultPrevented:true},
        {state:{ctBusy:true}},{state:{ctActive:false}},{state:{ctHistoryViewer:true}},{state:{versionChooserVisible:true}},
        {state:{settingsDialogVisible:true}},{state:{showSetting:true}},{state:{ctUploadVisible:true}},
        {dialog:true},{pending:true}];
    for(const changed of cases){
        const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields[0],input=inputFor(original,field);input.focus();
        let moves=0,opens=0;app.ctSaveAndNavigate=async()=>moves++;app.ctOpenInlineFull=async()=>opens++;
        Object.assign(app,changed.state);if(changed.dialog)app.$refs.ctDiagnosticDialog={open:true};
        if(changed.pending)app._ctSelectRun={unitId:original.id,ctx:app.ctContext(),pending:true};
        const count=focuses.length,key=event(field,'Tab',Object.fromEntries(Object.entries(changed).filter(([key])=>!['state','dialog','pending'].includes(key))));
        await app.ctTargetKeydown(field,key);assert.equal(focuses.length,count,JSON.stringify(changed));assert.equal(moves,0);assert.equal(opens,0);
    }
});

test('worksheet keyboard events cannot navigate from detached, unrelated, hidden or obsolete same-ID fields',async()=>{
    const cases=['detached','wrong-field','foreign-input','hidden','old-source','same-id-group'];
    for(const changed of cases){
        const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields[0],input=inputFor(original,field);input.focus();
        const key=event(field,'Tab');let requestedField=field;
        if(changed==='detached')input.isConnected=false;
        if(changed==='wrong-field')input.dataset.ctTarget='not-this-field';
        if(changed==='foreign-input')key.target={...input,closest:()=>null};
        if(changed==='hidden'){requestedField=original.fields.find(field=>field.targetCell==='K2');key.target=inputFor(original,requestedField);}
        if(changed==='old-source')requestedField={...field,source:'Different historical English'};
        if(changed==='same-id-group'){
            const next=worksheetUnit();app.ctWorkspace={scope:{...scope,groupId:'replacement'}};app.ctUnits=[next];app._ctUnitIndex=new Map([[next.id,next]]);app.ctValues=S.valuesFor(next);
        }
        const count=focuses.length;await app.ctTargetKeydown(requestedField,key);assert.equal(focuses.length,count,changed);
        assert.equal(app.ctValues[field.id],'Main translation',changed+' preserves the current values');
    }
});

test('inline special shortcuts keep inline destinations while F1/F2 retain their full-editor behavior',async()=>{
    const {app,original,inputFor,event}=keyboardHarness(),field=original.fields[0],calls=[];inputFor(original,field).focus();
    app.ctSaveAndNavigate=async(...args)=>{calls.push(['navigate',...args]);return true;};app.ctSave=async(close=false)=>{calls.push(['save',close]);return true;};
    for(const [key,reverse] of [['ArrowUp',true],['ArrowDown',false]]){
        const arrow=event(field,key,{ctrlKey:true});await app.ctTargetKeydown(field,arrow);if(!arrow.defaultPrevented)await app.ctKey(arrow);
        assert.equal(arrow.defaultPrevented,true);assert.equal(calls.at(-1)[0],'navigate');assert.equal(calls.at(-1)[1],reverse);assert.equal(calls.at(-1)[2].inline,true);
    }
    const save=event(field,'s',{code:'KeyS',ctrlKey:true});await app.ctKey(save);assert.deepEqual(calls.at(-1),['save',false]);
    for(const [key,reverse] of [['F1',true],['F2',false]]){
        const next=event(field,key,{code:key});await app.ctKey(next);assert.equal(next.defaultPrevented,true);assert.equal(calls.at(-1)[1],reverse);
        assert.equal(calls.at(-1)[2]?.inline,undefined,'F1/F2 keep the established full-editor destination');
    }
    const count=calls.length;
    for(const modifiers of [{ctrlKey:true,shiftKey:true},{ctrlKey:true,altKey:true},{ctrlKey:true,metaKey:true},{ctrlKey:true,isComposing:true},{ctrlKey:true,keyCode:229}]){
        const ignored=event(field,'ArrowDown',modifiers);await app.ctTargetKeydown(field,ignored);if(!ignored.defaultPrevented)await app.ctKey(ignored);assert.equal(calls.length,count);
    }
});

test('Ctrl+Up/Down only navigate from current inline translations and selected row or table background',async()=>{
    const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3),worksheetUnit('ID3',4)],
        {app,inputFor}=keyboardHarness(rows[1],{ctUnits:rows,_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctDraftDirty:true});
    const field=rows[1].fields[0],input=inputFor(rows[1],field),tableMembers=new Set(),table={contains:target=>tableMembers.has(target),closest:()=>null},
        selectedRow={dataset:{unitId:rows[1].id}},otherRow={dataset:{unitId:rows[0].id}};
    app.$refs.ctFileTableRegion=table;app.ctValues[field.id]='Underlying raw@draft\\n\n';let saves=0,opens=0;
    app.ctSave=async()=>{saves++;return false;};app.ctSelect=async()=>{opens++;return true;};
    const target=(kind,row=null,inside=false)=>{const node={closest(selector){
        if(selector==='tr[data-unit-id]')return row;
        if(selector==='.ctTools')return kind==='sidebar'?{}:null;
        if(selector.startsWith('textarea,input,'))return ['search','navbar','source','sidebar','button','link','select'].includes(kind)?{}:null;
        return null;
    }};if(inside)tableMembers.add(node);return node;};
    const excluded=[['search',target('search')],['navbar',target('navbar')],['source',target('source',selectedRow,true)],
        ['other row',target('background',otherRow,true)],['sidebar',target('sidebar')],['row button',target('button',selectedRow,true)],
        ['row link',target('link',selectedRow,true)],['row select',target('select',selectedRow,true)],['unrelated background',target('background',selectedRow)]];
    for(const [name,node] of excluded)for(const key of ['ArrowUp','ArrowDown']){
        const arrow={...rowEvent(key),ctrlKey:true,target:node};await app.ctKey(arrow);
        assert.equal(arrow.defaultPrevented,undefined,name);assert.equal(saves,0,name+' cannot save the underlying draft');assert.equal(opens,0,name);
        assert.equal(app.ctSelection,rows[1].id);assert.equal(app.ctValues[field.id],'Underlying raw@draft\\n\n');
    }
    for(const node of [input,target('background',selectedRow,true),table])for(const key of ['ArrowUp','ArrowDown']){
        const before=saves,arrow={...rowEvent(key),ctrlKey:true,target:node};await app.ctKey(arrow);
        assert.equal(arrow.defaultPrevented,true);assert.equal(saves,before+1,'a current editing target routes through the save guard');
        assert.equal(opens,0,'failed save still preserves the current ID');assert.equal(app.ctSelection,rows[1].id);
    }
});

for(const full of [false,true])test('Shared Dictionary history blocks underlying '+(full?'full':'inline')+' save, navigation and Escape shortcuts',async()=>{
    const {app,original,event}=keyboardHarness(undefined,{ctEditor:full,cloudHistoryVisible:true,ctDraftDirty:true}),field=original.fields[0],
        values=app.ctValues,calls=[];app.ctValues[field.id]='Underlying raw@draft\\n\n';
    for(const name of ['ctSave','ctSaveAndNavigate','ctDownload','ctNavigate','ctCloseEditor','ctCloseInline','ctCloseHistoryViewer'])
        app[name]=async()=>calls.push(name);
    app.ctCompletion={fieldId:field.id,items:[{value:'[Retained]'}]};const completion=app.ctCompletion;
    for(const [key,flags] of [['ห',{ctrlKey:true,code:'KeyS'}],['s',{metaKey:true,code:'KeyS'}],['F1',{}],['F2',{}],
        [',',{ctrlKey:true,code:'Comma'}],['.',{ctrlKey:true,code:'Period'}]]){
        const keypress=event(field,key,flags);await app.ctKey(keypress);assert.equal(keypress.defaultPrevented,true);
    }
    const escape=event(field,'Escape');await app.ctKey(escape);assert.equal(escape.defaultPrevented,undefined,'the overlay keeps its own Escape handling');
    assert.deepEqual(calls,[]);assert.equal(app.ctCompletion,completion);assert.equal(app.ctValues,values);assert.equal(app.ctDraftDirty,true);
    assert.equal(app.ctValues[field.id],'Underlying raw@draft\\n\n');assert.equal(app.ctEditor,full);assert.equal(app.ctInlineClosed,false);assert.equal(app.cloudHistoryVisible,true);
    app.ctCompletion=null;app.cloudHistoryVisible=false;app.ctHistoryViewer=true;const ownHistoryEscape=event(field,'Escape');await app.ctKey(ownHistoryEscape);
    assert.equal(ownHistoryEscape.defaultPrevented,true);assert.deepEqual(calls,['ctCloseHistoryViewer'],'CT history retains its own Escape action');
});

for(const overlay of ['settingsDialogVisible','cloudHistoryVisible'])test('guarded selection cancels pending preparation/render behind '+overlay+' and releases busy/pending for retry',async()=>{
    for(const phase of ['draft','comment','hydrate','render']){
        const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3)],{app,focuses}=keyboardHarness(rows[0],{ctUnits:rows,
            _ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit]))}),pending=deferred(),values=app.ctValues;
        app.ctFlushDraft=phase==='draft'?()=>pending.promise:async()=>true;
        app.ctFlushCommentDraft=phase==='comment'?()=>pending.promise:async()=>{};
        app._ctStore.getDraft=phase==='hydrate'?()=>pending.promise:async()=>null;
        app.$nextTick=phase==='render'?()=>pending.promise:async()=>{};
        const selecting=app.ctSelect(rows[1],true,{guard:()=>!app.ctKeyboardOverlayOpen()});await settle();
        assert.equal(app._ctSelectRun.pending,true,phase);if(phase==='hydrate')assert.equal(app.ctBusy,true);
        app[overlay]=true;pending.resolve(phase==='hydrate'?{revision:2,values:{[rows[1].fields[0].id]:'Target durable draft'}}:true);
        assert.equal(await selecting,false,phase);assert.equal(app._ctSelectRun.pending,false,phase+' must release its pending selection');
        assert.equal(app.ctBusy,false,phase+' must release its owned busy state');assert.equal(focuses.length,0,phase+' cannot focus behind the overlay');
        if(phase!=='render'){assert.equal(app.ctSelection,rows[0].id);assert.equal(app.ctEditor,false);assert.equal(app.ctValues,values);}
        else{assert.equal(app.ctSelection,rows[1].id);assert.equal(app.ctEditor,true,'a transition committed before the overlay stays selected');}
        app[overlay]=false;app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};app._ctStore.getDraft=async()=>null;app.$nextTick=async()=>{};
        assert.equal(await app.ctSelect(rows[1],true,{guard:()=>!app.ctKeyboardOverlayOpen()}),true,phase+' must permit a later retry');
        assert.equal(app._ctSelectRun.pending,false);assert.equal(app.ctBusy,false);assert.equal(focuses.length,1);
    }
});

for(const overlay of ['settingsDialogVisible','cloudHistoryVisible'])test('deferred inline navigation cannot change records behind '+overlay,async()=>{
    for(const phase of ['save','hydrate','render']){
        const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3)],{app,focuses}=keyboardHarness(rows[0],{ctUnits:rows,
            _ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctDraftDirty:true}),pending=deferred(),reached=deferred(),values=app.ctValues;
        app.ctValues[rows[0].fields[0].id]='Pending raw@work\\n\n';
        const pause=()=>{reached.resolve();return pending.promise;};
        app.ctSave=phase==='save'?pause:async()=>true;
        app._ctStore.getDraft=phase==='hydrate'?pause:async()=>null;app.$nextTick=phase==='render'?pause:async()=>{};
        const moving=app.ctSaveAndNavigate(false,{inline:true});await reached.promise;app[overlay]=true;pending.resolve(phase==='hydrate'?null:true);
        assert.equal(await moving,false,phase);assert.equal(app._ctNavigationRun,null);assert.equal(app._ctSelectRun?.pending || false,false);assert.equal(app.ctBusy,false);
        assert.equal(focuses.length,0);assert.equal(app.ctEditor,false);
        if(phase!=='render'){assert.equal(app.ctSelection,rows[0].id);assert.equal(app.ctValues,values);assert.equal(app.ctValues[rows[0].fields[0].id],'Pending raw@work\\n\n');}
        else assert.equal(app.ctSelection,rows[1].id,'an already committed selection is retained without stealing overlay focus');
    }
});

for(const overlay of ['settingsDialogVisible','cloudHistoryVisible'])test('deferred inline/full handoff and closes cannot focus or toggle after '+overlay+' opens',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields.find(field=>field.form==='FS'),input=inputFor(original,field),pending=deferred();
    input.focus();input.setSelectionRange(0,0);app.$nextTick=()=>pending.promise;const focusCount=focuses.length;
    const opening=app.ctTargetKeydown(field,event(field,'Enter',{ctrlKey:true}));await settle();assert.equal(app.ctEditor,true);
    app[overlay]=true;pending.resolve();assert.equal(await opening,false);assert.equal(focuses.length,focusCount);assert.equal(app._ctInlineReturn,null);
    assert.equal(app._ctSelectRun.pending,false);assert.equal(app.ctBusy,false);
    app[overlay]=false;app.ctEditor=false;app.$nextTick=async()=>{};input.focus();assert.equal(await app.ctOpenInlineFull(field,input),true,'handoff retry succeeds after the overlay closes');
    for(const full of [true,false])for(const phase of ['draft','comment','render']){
        app.ctEditor=full;app.ctInlineClosed=false;const closePending=deferred(),count=focuses.length;
        app.ctFlushDraft=phase==='draft'?()=>closePending.promise:async()=>true;app.ctFlushCommentDraft=phase==='comment'?()=>closePending.promise:async()=>{};
        app.$nextTick=phase==='render'?()=>closePending.promise:async()=>{};
        const closing=full?app.ctCloseEditor():app.ctCloseInline();await settle();
        const editorBefore=app.ctEditor,inlineBefore=app.ctInlineClosed;app[overlay]=true;closePending.resolve(true);
        assert.equal(await closing,false);assert.equal(focuses.length,count);assert.equal(app._ctCloseRun,null);
        assert.equal(app.ctEditor,editorBefore);assert.equal(app.ctInlineClosed,inlineBefore,'cancellation never introduces a new close toggle behind the overlay');
        if(phase!=='render'){assert.equal(app.ctEditor,full);assert.equal(app.ctInlineClosed,false);}
        app[overlay]=false;app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};app.$nextTick=async()=>{};
        assert.equal(await (full?app.ctCloseEditor():app.ctCloseInline()),true,'close can be retried after the overlay closes');assert.equal(app._ctCloseRun,null);
    }
});

test('ClientText multi-cell editing uses localized shortcuts for save, copy and undo without intercepting AltGr',()=>{
    const {window}=harness(),calls=[];
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/clientTextFieldFill.js'),'utf8'),{window});
    const app={...window.ClientTextFieldFill.mixin.methods,ctBulkSession:{},ctKeyboardOverlayOpen:()=>false,
        ctSave:(_,options)=>calls.push(options?.bulk?'fill':'direct'),ctBulkWriteCopy:()=>calls.push('copy'),
        ctBulkUndoStep:redo=>{calls.push(redo?'redo':'undo');return true;}};
    const target={closest:selector=>selector.startsWith('.ctCellFill')?target:null};
    function press(key,code,flags={}){
        const event={ctrlKey:true,key,code,target,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},...flags};
        app.ctBulkKey(event);return !!event.defaultPrevented;
    }
    assert.equal(press('ห','KeyS',{altKey:true}),false);
    assert.equal(press('ห','KeyS'),true);
    assert.equal(press('ผ','KeyZ'),true);
    assert.equal(press('ั','KeyY'),true);
    assert.equal(press('z','KeyY'),true,'QWERTZ uses the printed Z for undo');
    app.ctBulkSession=null;app.ctDirectPending=true;
    assert.equal(press('ы','KeyS'),true);
    app.ctDirectPending=false;app.ctDirectSelection={};app.ctBulkMarked=()=>true;
    const handle={dataset:{ctBulkField:'name'},closest:selector=>selector.startsWith('[data-ct-bulk-field]')?handle:null};
    assert.equal(press('แ','KeyC',{target:handle}),true);
    assert.deepEqual(calls,['fill','undo','redo','undo','direct','copy']);
});

for(const full of [false,true])test(`Escape closes the ${full?'full':'inline'} editor before clearing recently pasted cells`,async()=>{
    const {app,original,event}=keyboardHarness(),field=original.fields[0];
    const bulk=require('../public/clientTextFieldFill.js').mixin;
    app.ctBulkKey=bulk.methods.ctBulkKey.bind(app);app.ctBulkUndoKey=()=>false;
    app.ctBulkSession=null;app.ctEditor=full;
    app.ctDirectSelection={rows:[{unitId:original.id,fieldId:field.id}]};
    app.ctBulkCopiedRange={side:'target'};app.ctDirectValues={pasted:'kept'};
    let cleared=0;
    app.ctBulkResetCopy=()=>{cleared++;app.ctBulkCopiedRange=null;};
    app.ctBulkCancel=()=>{};
    const selection=app.ctDirectSelection,pasted=app.ctDirectValues;
    const escape=event(field,'Escape');await app.ctKey(escape);
    assert.equal(escape.defaultPrevented,true);
    assert.equal(full?app.ctEditor:!app.ctInlineClosed,false);
    assert.equal(app.ctDirectSelection,selection);assert.equal(app.ctDirectValues,pasted);assert.equal(cleared,0);
    if(full){await app.ctKey(event(field,'Escape'));assert.equal(app.ctInlineClosed,true);assert.equal(cleared,0);}
    await app.ctKey(event(field,'Escape'));
    assert.equal(app.ctDirectSelection,null);assert.equal(cleared,1);assert.equal(app.ctDirectValues,pasted);
});

test('inline Escape closes completion first then closes only the inline session after its draft is durable',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields[0],input=inputFor(original,field);field.source='[First]';
    app.ctValues[field.id]='[';input.focus();input.setSelectionRange(1,1);assert.equal(app.ctSuggest(field,{target:input}),true);
    const first=event(field,'Escape');await app.ctTargetKeydown(field,first);if(!first.defaultPrevented)await app.ctKey(first);
    assert.equal(first.defaultPrevented,true);assert.equal(app.ctCompletion,null);assert.equal(app.ctInlineClosed,false);assert.equal(app.ctEditor,false);
    const pending=deferred();app.ctFlushDraft=()=>pending.promise;const second=event(field,'Escape'),closing=app.ctTargetKeydown(field,second);
    await settle();assert.equal(app.ctInlineClosed,false,'an unresolved draft write keeps the inline editor visible');pending.resolve(true);
    await closing;if(!second.defaultPrevented)await app.ctKey(second);assert.equal(second.defaultPrevented,true);assert.equal(app.ctInlineClosed,true);
    assert.equal(app.ctSelection,original.id);assert.equal(app.ctValues[field.id],'[');assert.equal(focuses.at(-1).row,true);
});

for(const changed of ['account','group','unit','run'])test(`late inline-full field focus and return ignore replacement ${changed}`,async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields.find(field=>field.form==='FS'),input=inputFor(original,field),pending=deferred();
    input.focus();input.setSelectionRange(0,0);app.$nextTick=()=>pending.promise;const count=focuses.length;
    const opening=app.ctTargetKeydown(field,event(field,'Enter',{ctrlKey:true}));await settle();
    if(changed==='account')app.ctWorkspace={scope:{...scope,accountId:'other-account'}};
    if(changed==='group')app.ctWorkspace={scope:{...scope,groupId:'other-group'}};
    if(changed==='unit'){const next=worksheetUnit();app.ctUnits=[next];app._ctUnitIndex=new Map([[next.id,next]]);}
    if(changed==='run')app._ctSelectRun={ctx:app.ctContext(),unitId:original.id,pending:false};
    pending.resolve();await opening;assert.equal(focuses.length,count,'delayed opening never focuses replacement content');
    app.ctEditor=true;app.$nextTick=async()=>{};app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};
    await app.ctCloseEditor();assert.equal(focuses.at(-1).row,true,'obsolete return evidence falls back to the current row');
});

test('late full-to-inline return keeps a replacement same-ID group and newer drafts intact',async()=>{
    const {app,original,inputFor,event,focuses}=keyboardHarness(),field=original.fields.find(field=>field.form==='FS'),input=inputFor(original,field);
    input.focus();await app.ctTargetKeydown(field,event(field,'Enter',{ctrlKey:true}));assert.equal(app.ctEditor,true);
    const pending=deferred();app.ctFlushDraft=()=>pending.promise;const count=focuses.length,closing=app.ctCloseEditor();await settle();
    const next=worksheetUnit();app.ctWorkspace={scope:{...scope,groupId:'new-group'}};app.ctUnits=[next];app._ctUnitIndex=new Map([[next.id,next]]);
    const values={...S.valuesFor(next),[field.id]:'New group raw@draft\\n\n'};app.ctValues=values;app.ctFocusedField=next.fields[0].id;app.ctDraftDirty=true;
    pending.resolve(true);assert.equal(await closing,false);assert.equal(app.ctEditor,true);assert.equal(app.ctValues,values);assert.equal(app.ctFocusedField,next.fields[0].id);
    assert.equal(focuses.length,count);assert.equal(app.ctDraftDirty,true);
});

test('dirty inline drafts at a worksheet boundary or before only occupied IDs are retained without saving',async()=>{
    for(const scenario of ['next-boundary','previous-boundary','all-occupied']){
        const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3),worksheetUnit('ID3',4)],index=scenario==='next-boundary'?2:0,
            {app,focuses}=keyboardHarness(rows[index],{ctUnits:rows,_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),
                ctDraftDirty:true,ctPage:Math.floor(index/2)+1,instanceTabId:'our-session'}),original=rows[index],field=original.fields[0];let saves=0,opens=0;
        app.ctValues[field.id]='Unsaved@draft\\n\nstill recoverable';app.ctSave=async()=>{saves++;return true;};app.ctSelect=async()=>{opens++;return true;};
        if(scenario==='all-occupied')app.ctPeers=rows.slice(1).map(unit=>({unitId:unit.id,sessionId:'other-session',away:false}));
        assert.equal(await app.ctSaveAndNavigate(scenario==='previous-boundary',{inline:true,focusEnd:scenario==='previous-boundary'}),false);
        assert.equal(saves,0,scenario);assert.equal(opens,0,scenario);assert.equal(focuses.length,0);assert.equal(app.ctSelection,original.id);
        assert.equal(app.ctValues[field.id],'Unsaved@draft\\n\nstill recoverable');assert.equal(app.ctDraftDirty,true);
    }
});

test('inline cross-ID navigation saves exact raw work, skips all-blank and occupied IDs and focuses the worksheet edge',async()=>{
    const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3),worksheetUnit('ID3',4),worksheetUnit('ID4',5)];
    for(const field of rows[1].fields)if(field.kind!=='gender'){field.source=' \t\n';field.target='';}
    const f=fixture();await f.store.import(scope,{units:rows,assets:[asset]});
    const {app,focuses}=keyboardHarness(rows[0],{ctUnits:rows,_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctDraftDirty:true,
        instanceTabId:'our-session',ctPeers:[{unitId:rows[2].id,sessionId:'other-session',away:false}]});
    app._ctStore=f.store;app.ctLoadMemory=()=>{};app.ctSync=()=>{};const first=rows[0].fields[0],last=rows[3].fields.find(field=>field.targetCell==='AB5');
    app.ctValues[first.id]='Raw@translated\\n\nline';assert.equal(await app.ctSaveAndNavigate(false,{inline:true,focusEnd:false}),true);
    assert.equal((await f.store.getSaved(scope))[rows[0].id].values[first.id],'Raw@translated\\n\nline');assert.equal(app.ctSelection,rows[3].id);
    assert.equal(app.ctEditor,false);assert.equal(app.ctFocusedField,rows[3].fields.find(field=>field.targetCell==='D5').id);assert.equal(app.ctPage,2);
    assert.equal(focuses.at(-1).unitId,rows[3].id);assert.equal(await app.ctSaveAndNavigate(true,{inline:true,focusEnd:true}),true);
    assert.equal(app.ctSelection,rows[0].id);assert.equal(app.ctEditor,false);assert.equal(app.ctFocusedField,last.id,'backward traversal focuses the last visible worksheet column');
    assert.equal((await f.store.getSaved(scope))[rows[3].id],undefined,'an untouched optional-form record does not manufacture a save');
});

test('full save navigation keeps the current physical sort anchor when a filter hides the active ID',async()=>{
    const rows=[namedUnit('ID1','Earlier',''),namedUnit('ID2','Current','Complete'),namedUnit('ID3','Later','')],
        {app}=listHarness({ctUnits:rows,_ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctSelection:rows[1].id,ctEditor:true,
            ctSelectedFilters:['missing'],ctValues:S.valuesFor(rows[1])}),calls=[];
    app.ctValues[fieldId]='Corrected@translation\\n\n';app.ctSave=async()=>{calls.push('save');return true;};
    app.ctSelect=async(target,full)=>{calls.push(target.id);app.ctSelection=target.id;app.ctEditor=full;return true;};
    assert.deepEqual(Array.from(app.ctRows,unit=>unit.id),[rows[0].id,rows[2].id]);assert.equal(await app.ctSaveAndNavigate(),true);
    assert.deepEqual(calls,['save',rows[2].id]);assert.equal(app.ctSelection,rows[2].id);assert.equal(app.ctEditor,true);
});

test('failed or late inline boundary saves cannot select a different ID or steal replacement focus',async()=>{
    for(const changed of ['failure','account','group','same-id-unit','selection-run']){
        const rows=[worksheetUnit('ID1'),worksheetUnit('ID2',3)],{app,focuses}=keyboardHarness(rows[0],{ctUnits:rows,
            _ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctDraftDirty:true}),pending=deferred();let opens=0;
        app.ctValues[rows[0].fields[0].id]='Retained draft';app.ctSave=()=>pending.promise;app.ctSelect=async()=>{opens++;return true;};
        const moving=app.ctSaveAndNavigate(false,{inline:true});await settle();
        if(changed==='account')app.ctWorkspace={scope:{...scope,accountId:'replacement-account'}};
        if(changed==='group')app.ctWorkspace={scope:{...scope,groupId:'replacement-group'}};
        if(changed==='same-id-unit'){const replacement=worksheetUnit('ID1');app._ctUnitIndex=new Map([[replacement.id,replacement],[rows[1].id,rows[1]]]);}
        if(changed==='selection-run')app._ctSelectRun={unitId:rows[0].id,ctx:app.ctContext(),pending:false};
        pending.resolve(changed!=='failure');assert.equal(await moving,false,changed);assert.equal(opens,0);assert.equal(focuses.length,0);
        assert.equal(app.ctValues[rows[0].fields[0].id],'Retained draft');assert.equal(app.ctDraftDirty,true);
    }
});
function completionHarness(source,text='',kind='text',changes={}){
    const h=listHarness({inlineEditor:true,$nextTick:fn=>{fn?.();return Promise.resolve();},...changes}),field=h.original.fields[0];
    for(const name of ['ctDictionaryMatches','ctDictionaryReady','ctDictionaryScopeKey','ctDictionaryMatchedDefinitions','ctDictionaryFiltered',
        'ctDictionaryPageSize','ctDictionaryPageCount','ctDictionaryVisible','ctDictionaryRangeLabel','ctDictionaryController'])
        Object.defineProperty(h.app,name,{get:()=>h.mixin.computed[name].call(h.app)});
    field.source=source;field.kind=kind;h.app.ctValues[field.id]=text;h.app.ctFocusedField=field.id;
    let edits=0;h.app.ctEdited=()=>edits++;
    const input={value:text,selectionStart:text.length,selectionEnd:text.length,isConnected:true,dataset:{ctTarget:field.id},tagName:'TEXTAREA',
        focus(){this.focused=true;},setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
        setRangeText(value,start,end){this.value=this.value.slice(0,start)+value+this.value.slice(end);this.setSelectionRange(start+value.length,start+value.length);},
        closest(selector){return selector==='tr[data-unit-id]'?{dataset:{unitId:h.original.id}}:null;}};
    h.app.$refs.ctEditorRegion={contains:target=>target===input,querySelectorAll:selector=>selector==='[data-ct-target]'?[input]:[]};
    const event=(key,modifiers={})=>({...rowEvent(key),target:input,...modifiers});
    return {...h,field,input,event,edits:()=>edits};
}

function activeSourceText(controller){
    return Array.from(controller.highlight.matchAll(/<span\b(?=[^>]*class="[^"]*\bhlPopupActive\b)[^>]*>([\s\S]*?)<\/span>/g),match=>match[1]);
}

function completionDictionaryHarness(source,text='[',dictionary=[],options={}){
    const callbacks=[],h=completionHarness(source,text,'text',{dictionary,dictionaryDefaultGameScope:'poe2',...options,$nextTick:fn=>{if(fn)callbacks.push(fn);return Promise.resolve();}}),{app,window,input}=h;
    window.DictionaryScope=require('../public/dictionaryScope.js');
    const code=fs.readFileSync(path.join(__dirname,'../public/index.js'),'utf8'),section=(first,last)=>{
        const start=code.indexOf('    '+first),end=code.indexOf('    '+last,start);assert.ok(start>=0 && end>start);return code.slice(start,end);};
    const context=vm.createContext({window,Vue:window.Vue,setTimeout,clearTimeout});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/regexEngine.js'),'utf8'),context);
    const shared=vm.runInContext('({'+[
        section('getDictionaryDefinitionPairs(entry)','addDictionaryAltRow(word)'),section('addDictionaryAltPair(word','computeTextStats(text)'),
        section('createDictionaryEntry(fields','setDictionaryEntryScope(word'),section('ensureDictionaryKeywordTag(tagName','canCreateDictionaryEntryFromHlPopupItem(item)'),
        section('getDictionaryEntryById(dictId)','createDictionaryEntry(fields'),section('getActiveDictionaryEntries()','getPreparedEditorDictionaryIndex()'),
        section('findActiveDictionaryKeywordEntry(tagName)','isDictionaryHighlightActive(highlight)'),
        section('getDictionaryAssistanceEntry(dictId','resetDictionaryAssistanceScope()'),
    ].join('\n')+'})',context);
    for(const [name,method]of Object.entries(shared))if(name!=='getDictionaryAssistanceEntry')app[name]=method.bind(app);
    window.getKeywordPopupLookupName=vm.runInContext('getKeywordPopupLookupName',context);
    const scopeView=vm.runInContext('({'+section('dictionaryScopeView()','editorConsistencyDiagnostics()')+'})',context);
    for(const [name,compute]of Object.entries(scopeView))Object.defineProperty(app,name,{get:()=>compute.call(app)});
    const changes=[],focuses=[],body={};window.document={body,documentElement:{},activeElement:input};
    app.dictionaryEntryInput=word=>changes.push({kind:'input',id:word._id});app.markDictionarySnapshotDirty=id=>changes.push({kind:'dirty',id});
    app.invalidateEditorDictionaryIndex=(id,options)=>changes.push({kind:'invalidate',id,options});app.syncEditorHlterWithDictionaryNow=id=>changes.push({kind:'matches',id});
    app.beginDictionaryEdit=(id,options)=>app.ctDictionaryBeginEdit(id,options);
    const nativeFocus=input.focus.bind(input);input.focus=()=>{nativeFocus();focuses.push({kind:'target'});window.document.activeElement=input;};
    let replace;
    window.document.querySelectorAll=()=>app.ctDictionaryVisible.flatMap(word=>[word,...(word.alts || [])].map(pair=>{
        const alt=pair===word?null:pair,row={getAttribute:name=>name==='data-dict-id'?String(word._id):name==='data-dict-alt-id'?String(alt?._id || ''):null};
        const control={value:String(pair.replace || '').replace(/[\r\n]/g,''),isConnected:true,closest:()=>row,
            focus(){replace=this;window.document.activeElement=this;focuses.push({kind:'dictionary',id:word._id,altId:alt?._id});},select(){this.selected=true;}};
        row.querySelector=()=>control;return row;
    }));
    const flush=()=>{for(let guard=0;callbacks.length && guard<30;guard++)callbacks.shift()();clearTimeout(app._dictFlashTimer);assert.equal(callbacks.length,0);};
    const dictionaryEvent=(value,options={})=>{replace.value=value;return{key:'Enter',target:replace,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...options};};
    return {...h,changes,focuses,flush,dictionaryEvent,sharedDictionaryMethods:shared,replace:()=>replace};
}

test('ClientText autocomplete lights the selected source token across target arrows, popup selection, filtering and close',()=>{
    const h=completionHarness('Before [First] then [Second] and {0}','['),{app,field,input,event}=h,
        source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source});
    app.ctSuggest(field,{target:input});assert.deepEqual(activeSourceText(source),['[First]']);
    app.ctTargetKeydown(field,event('ArrowDown'));assert.deepEqual(activeSourceText(source),['[Second]']);
    app.ctTargetKeydown(field,event('ArrowUp'));assert.deepEqual(activeSourceText(source),['[First]']);
    const popup=app.clientTextPopupController();popup.hlPopup.selectedIndex=1;assert.deepEqual(activeSourceText(source),['[Second]'],'pointer/hover selection uses the same source activation');
    popup.hlPopup.filter='First';popup.applyHlPopupFilter();assert.deepEqual(activeSourceText(source),['[First]']);
    popup.hlPopup.filter='No matching source';popup.applyHlPopupFilter();assert.deepEqual(activeSourceText(source),[],'an empty filtered popup clears the source activation');
    app.ctCloseCompletion();assert.deepEqual(activeSourceText(source),[]);
    app.ctValues[field.id]='{';input.value='{';input.setSelectionRange(1,1);app.ctSuggest(field,{target:input});
    assert.deepEqual(activeSourceText(source),['{0}'],'variables use the exact same selection highlight');
});

test('translated and alternate completion rows light exact original keyword ranges without crossing field or scope',()=>{
    const dictionary=[{_id:'fire',find:'Fire',replace:'Feu',alts:[{_id:'burning',find:'Burning damage',replace:'Brûlure'}]}],
        h=completionHarness('[Fire<gemlevel={2}>|Burning damage] [Fire<gemlevel={3}>|Other]','[','text',{dictionary}),{app,field,input}=h;
    const other={...field,id:JSON.stringify(['Other',null]),name:'Other',source:'[Fire<gemlevel={2}>|Burning damage]'};h.original.fields.push(other);
    const source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source}),otherSource=app.ctSourceFieldController({fields:[other]},{key:other.id,text:other.source});
    app.ctSuggest(field,{target:input});assert.match(app.ctCompletion.items[0].value,/Brûlure/);
    assert.deepEqual(activeSourceText(source),['[Fire&lt;gemlevel={2}&gt;|Burning damage]']);assert.deepEqual(activeSourceText(otherSource),[]);
    const selected=app.ctCompletion.items.findIndex(item=>item.value==='[Fire<gemlevel={3}>|Feu]');assert.ok(selected>=0);
    app.clientTextPopupController().hlPopup.selectedIndex=selected;
    assert.deepEqual(activeSourceText(source),['[Fire&lt;gemlevel={3}&gt;|Other]'],'metadata distinguishes source tokens sharing a Dictionary Find name');
    app.ctWorkspace={scope:{...scope,groupId:'replacement'}};assert.deepEqual(activeSourceText(source),[],'stale popup selection cannot light a replacement group');
});

test('one ClientText completion lights every duplicate original token without merging different tokens',()=>{
    const h=completionHarness('[Fire] then [Fire] and [Cold] {0} then {0}','['),{app,field,input}=h,
        source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source});
    app.ctSuggest(field,{target:input});assert.deepEqual(activeSourceText(source),['[Fire]','[Fire]']);
    assert.equal(app.ctCompletion.items.filter(item=>item.value==='[Fire]').length,1);
    app.ctValues[field.id]='{';input.value='{';input.setSelectionRange(1,1);app.ctSuggest(field,{target:input});
    assert.deepEqual(activeSourceText(source),['{0}','{0}']);assert.equal(app.ctCompletion.items.length,1);
});

test('ClientText variable selection lights its containing source keyword and other exact occurrences',()=>{
    const h=completionHarness('[Fire|Damage {0}] then {0} and {1}','{'),{app,field,input,event}=h,
        source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source});
    app.ctSuggest(field,{target:input});assert.deepEqual(activeSourceText(source),['[Fire|Damage {0}]','{0}']);
    app.ctTargetKeydown(field,event('ArrowDown'));assert.deepEqual(activeSourceText(source),['{1}']);
    app.ctCloseCompletion();assert.deepEqual(activeSourceText(source),[]);
});

test('a stale ClientText popup cannot light or insert into a same-ID replacement record or field',()=>{
    for(const change of ['record','field','composing']){
        const h=completionHarness('[Fire]','['),{app,field,input}=h,
            source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source});
        app.ctSuggest(field,{target:input});const item=app.ctCompletion.items[0];assert.deepEqual(activeSourceText(source),['[Fire]']);
        if(change==='record'){const replacement=clone(h.original);app._ctUnitIndex=new Map([[replacement.id,replacement]]);app.ctUnits=[replacement];}
        else if(change==='field')h.original.fields[0]={...field};
        else input.composing=true;
        assert.deepEqual(activeSourceText(source),[],change);assert.equal(app.ctApplyCompletion(field,item,input),false,change);
        assert.equal(app.ctValues[field.id],'[',change);assert.equal(h.edits(),0,change);assert.equal(input.focused,undefined,change);
    }
});

test('ClientText popup identity survives Vue proxy reads while retaining the exact source and target',()=>{
    const h=completionHarness('[Fire]','['),{app,window,field,input}=h,
        source=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source}),rawValues=app.ctValues;
    app.ctSuggest(field,{target:input});const completion=app.ctCompletion,fieldProxy=new Proxy(field,{}),unitProxy=new Proxy(h.original,{}),
        rawObjects=new WeakMap([[fieldProxy,field],[unitProxy,h.original]]);
    window.Vue.toRaw=value=>rawObjects.get(value) || value;
    app.ctCompletion=new Proxy(completion,{get(target,name){return name==='field'?fieldProxy:name==='unit'?unitProxy:Reflect.get(target,name);}});
    assert.deepEqual(activeSourceText(source),['[Fire]'],'a reactive completion references the same raw source field');
    assert.equal(app.ctApplyCompletion(field,completion.items[0],input),true);assert.equal(app.ctValues,rawValues);
    assert.equal(app.ctValues[field.id],'[Fire]');assert.equal(h.edits(),1);assert.equal(input.focused,true);
});

test('missing ClientText keyword Enter creates the SD main/alternate rows, then Replace Enter inserts exact raw text and returns its caret',()=>{
    const prefix='head@literal\\n\r\n',initial=prefix+'[TAIL',h=completionDictionaryHarness('[Fire<gemlevel={2}>|Burning damage]',initial),{app,field,input,event}=h;
    input.value=initial.replace(/\r\n/g,'\n');input.setSelectionRange((prefix+'[').replace(/\r\n/g,'\n').length,(prefix+'[').replace(/\r\n/g,'\n').length);
    const retained=clone(h.original),saved=app.ctSaved;assert.equal(app.ctSuggest(field,{target:input}),true);assert.equal(app.ctCompletion.items[0].mustCreate,true);
    const enter=event('Enter');app.ctTargetKeydown(field,enter);assert.equal(enter.defaultPrevented,true);h.flush();
    const word=app.dictionary[0],alt=word?.alts?.[0];assert.equal(app.dictionary.length,1);assert.equal(word.find,'Fire');assert.equal(word.gameScope,'poe2');
    assert.equal(alt.find,'Burning damage');assert.equal(app.ctCompletion,null);assert.equal(app.ctValues[field.id],initial,'creation leaves the typed bracket and suffix in place');assert.equal(h.edits(),0);
    assert.equal(h.focuses.at(-1).kind,'dictionary');assert.equal(h.focuses.at(-1).altId,alt._id);assert.equal(app.ctDictionaryEditingId,word._id);
    const replacement='Feu@literal\\n exact',replacementEvent=h.dictionaryEvent(replacement);alt.replace=replacement;
    app.ctDictionaryController.onDictionaryReplaceEnter(replacementEvent,word,alt);h.flush();
    const inserted='[Fire<gemlevel={2}>|'+replacement+']',expected=prefix+inserted+'TAIL',caret=(prefix+inserted).replace(/\r\n/g,'\n').length;
    assert.equal(replacementEvent.defaultPrevented,true);assert.equal(app.ctValues[field.id],expected);assert.equal(input.value,expected.replace(/\r\n/g,'\n'));
    assert.deepEqual([input.selectionStart,input.selectionEnd],[caret,caret]);assert.equal(h.window.document.activeElement,input);assert.equal(h.edits(),1);
    app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Duplicate'),word,alt);h.flush();assert.equal(app.ctValues[field.id],expected,'return intent is consumed once');
    assert.equal(h.edits(),1);assert.equal(app.ctSaved,saved);assert.deepEqual(h.original,retained,'Dictionary creation and insertion leave immutable source metadata intact');
});

test('ClientText popup Enter adds a missing dynamic alternate and Ctrl+Enter edits an existing alternate without duplicate Dictionary rows',()=>{
    for(const existing of [false,true]){
        const word={_id:'fire',find:'Fire',replace:'Feu',alts:existing?[{_id:'burning',find:'Burning damage',replace:'Brûlure'}]:[]},
            h=completionDictionaryHarness('[Fire|Burning damage]','[',[word]),{app,field,input}=h;
        app.ctSuggest(field,{target:input});const popup=app.clientTextPopupController();
        const item=app.ctCompletion.items.find(item=>existing?item.dictAltId==='burning':item.mustCreate);assert.ok(item);
        popup.hlPopup.selectedIndex=app.ctCompletion.items.indexOf(item);
        const enter={key:'Enter',ctrlKey:existing,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};
        popup.hlPopupFilterKeydown(enter);h.flush();assert.equal(enter.defaultPrevented,true);assert.equal(app.ctValues[field.id],'[');assert.equal(app.dictionary.length,1);assert.equal(word.alts.length,1);
        const alt=word.alts[0];assert.equal(alt.find,'Burning damage');assert.equal(h.focuses.at(-1).altId,alt._id);
        alt.replace='Edited flame';app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent(alt.replace),word,alt);h.flush();
        assert.equal(app.ctValues[field.id],'[Fire|Edited flame]');assert.equal(h.window.document.activeElement,input);assert.equal(word.alts.length,1);assert.equal(h.edits(),1);
    }
});

test('an existing ClientText main keyword inserts on Enter and edits that same main row on Ctrl+Enter',()=>{
    for(const edit of [false,true]){
        const word={_id:'fire',find:'Fire',replace:'Feu',alts:[]},h=completionDictionaryHarness('[Fire]','[',[word]),{app,field,input,event}=h;
        app.ctSuggest(field,{target:input});assert.equal(app.ctCompletion.items[0].mustCreate,undefined);
        app.ctTargetKeydown(field,event('Enter',{ctrlKey:edit}));h.flush();
        if(edit){assert.equal(app.ctValues[field.id],'[');assert.equal(h.focuses.at(-1).id,'fire');assert.equal(h.focuses.at(-1).altId,undefined);
            app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Edited fire'),word);h.flush();}
        assert.equal(app.ctValues[field.id],edit?'[Fire|Edited fire]':'[Fire|Feu]');assert.equal(h.window.document.activeElement,input);
        assert.equal(h.edits(),1);assert.equal(app.dictionary.length,1);assert.equal(word.alts.length,0);
    }
});

test('ClientText direct Dictionary completion rejects removed or inactive parents but retains its pinned translation text',()=>{
    for(const change of ['removed','foreign','shadowed','replacement-text']){
        const word={_id:'fire',find:'Fire',replace:'Captured flame',alts:[]},h=completionDictionaryHarness('[Fire]','[',[word]),{app,field,input}=h;
        app.ctSuggest(field,{target:input});const item=app.ctCompletion.items[0];assert.equal(item.value,'[Fire|Captured flame]');
        if(change==='removed')app.dictionary.splice(0,1);
        else if(change==='foreign')word.gameScope='poe1';
        else if(change==='shadowed')app.dictionary.push({_id:'poe2-fire',gameScope:'poe2',find:'Fire',replace:'Override flame',alts:[]});
        else word.replace='New shared flame';
        const accepted=change==='replacement-text';assert.equal(app.ctApplyCompletion(field,item,input),accepted,change);h.flush();
        assert.equal(app.ctValues[field.id],accepted?'[Fire|Captured flame]':'[',change);assert.equal(h.edits(),accepted?1:0,change);
        if(!accepted)assert.equal(input.focused,undefined,change);assert.equal(app.ctCompletion,null);
    }
});

test('ClientText Dictionary completion works on the shared app when its SD-only assistance cache is empty',()=>{
    const word={_id:'fire',find:'Fire',replace:'Captured flame',alts:[]},h=completionDictionaryHarness('[Fire]','[',[word]),{app,field,input,event}=h;
    app.getEditorDictionaryMatchPack=()=>null;app.getDictionaryAssistanceEntry=h.sharedDictionaryMethods.getDictionaryAssistanceEntry.bind(app);
    assert.equal(app.getDictionaryAssistanceEntry('fire',true),undefined,'the actual SD accessor has no ClientText entry');
    app.ctDictionaryPack={units:[{key:field.id,english:field.source,HLs:[]}],entriesById:{fire:clone(word)}};
    app.ctSuggest(field,{target:input});word.replace='New shared flame';app.ctTargetKeydown(field,event('Enter'));h.flush();
    assert.equal(app.ctValues[field.id],'[Fire|Captured flame]');assert.equal(h.edits(),1);assert.equal(h.window.document.activeElement,input);
});

test('ClientText keeps separate main and alternate Dictionary actions when their displayed translation is identical',()=>{
    for(const editAlt of [false,true]){
        const word={_id:'fire',find:'Fire',replace:'Feu',alts:[{_id:'burning',find:'Burning damage',replace:'Feu'}]},
            h=completionDictionaryHarness('[Fire|Burning damage] then [Fire|Burning damage]','[',[word]),{app,field,input,event}=h;
        app.ctSuggest(field,{target:input});const candidates=app.ctCompletion.items.filter(item=>item.value==='[Fire|Feu]');
        assert.equal(candidates.length,2);assert.equal(candidates.every(item=>item.sourceRanges.length===2),true,'each definition retains every original occurrence');
        const selected=candidates.find(item=>editAlt?item.dictAltId==='burning':!item.dictAltId);assert.ok(selected);
        app.clientTextPopupController().hlPopup.selectedIndex=app.ctCompletion.items.indexOf(selected);
        app.ctTargetKeydown(field,event('Enter',{ctrlKey:true}));h.flush();assert.equal(h.focuses.at(-1).altId,editAlt?'burning':undefined);
        const alt=editAlt?word.alts[0]:undefined;app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Edited flame'),word,alt);h.flush();
        assert.equal(app.ctValues[field.id],'[Fire|Edited flame]');assert.equal(app.dictionary.length,1);assert.equal(word.alts.length,1);assert.equal(h.edits(),1);
    }
});

test('ClientText explicit keyword creation uses the configured foreign-game SD row without allowing its automatic translation',()=>{
    for(const dynamic of ['', '|Burning damage']){
        const foreign={_id:'foreign-fire',find:'Fire',replace:'PoE1 flame',gameScope:'poe1',alts:[]},
            h=completionDictionaryHarness('[Fire<gemlevel={2}>'+dynamic+']','[',[foreign],{dictionaryDefaultGameScope:'poe1'}),{app,field,input,event}=h;
        app.ctSuggest(field,{target:input});assert.equal(app.ctCompletion.items.length,1);assert.equal(app.ctCompletion.items[0].mustCreate,true);
        assert.equal(app.ctCompletion.items.some(item=>item.value.includes('PoE1 flame')),false,'foreign definitions stay outside automatic completion');
        app.ctTargetKeydown(field,event('Enter'));h.flush();assert.equal(app.dictionary.length,1);assert.equal(app.dictionary[0],foreign);
        assert.equal(foreign.alts.length,dynamic?1:0);assert.equal(h.focuses.at(-1).id,'foreign-fire');assert.equal(foreign.gameScope,'poe1');
        const alt=dynamic?foreign.alts[0]:undefined;if(alt)assert.equal(alt.find,'Burning damage');
        const replace=h.dictionaryEvent('Foreign edited flame');app.ctDictionaryController.onDictionaryReplaceEnter(replace,foreign,alt);h.flush();
        assert.equal(app.ctValues[field.id],'[','SD allows explicit foreign-game editing but refuses translation insertion');
        assert.equal(replace.defaultPrevented,undefined);assert.equal(h.edits(),0);
    }
    for(const defaultScope of ['poe2','all']){
        const foreign={_id:'foreign-fire',find:'Fire',replace:'PoE1 flame',gameScope:'poe1',alts:[]},before=clone(foreign),
            h=completionDictionaryHarness('[Fire]','[',[foreign],{dictionaryDefaultGameScope:defaultScope}),{app,field,input,event}=h;
        app.ctSuggest(field,{target:input});app.ctTargetKeydown(field,event('Enter'));h.flush();
        assert.equal(app.dictionary.length,2);const created=app.dictionary[0];assert.notEqual(created,foreign);
        assert.equal(h.window.DictionaryScope.normalize(created),defaultScope);assert.deepEqual(foreign,before);
        app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Current flame'),created);h.flush();
        assert.equal(app.ctValues[field.id],'[Fire|Current flame]');assert.equal(h.edits(),1);
    }
});

test('ClientText keyword Add/Edit prefers the current active SD definition over its configured foreign-game fallback',()=>{
    const foreign={_id:'foreign-fire',find:'Fire',replace:'PoE1 flame',gameScope:'poe1',alts:[]},
        active={_id:'current-fire',find:'Fire',replace:'PoE2 flame',gameScope:'poe2',alts:[]},before=clone(foreign),
        h=completionDictionaryHarness('[Fire]','[',[foreign,active],{dictionaryDefaultGameScope:'poe1'}),{app,field,input,event}=h;
    app.ctSuggest(field,{target:input});assert.equal(app.ctCompletion.items[0].value,'[Fire|PoE2 flame]');
    app.ctTargetKeydown(field,event('Enter',{ctrlKey:true}));h.flush();assert.equal(h.focuses.at(-1).id,'current-fire');
    assert.equal(app.dictionary.length,2);app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Edited PoE2 flame'),active);h.flush();
    assert.equal(app.ctValues[field.id],'[Fire|Edited PoE2 flame]');assert.deepEqual(foreign,before);assert.equal(h.edits(),1);
});

test('ClientText keyword creation follows SD markup display handling without changing the original token',()=>{
    const source='[Fire|<i>Fire</i>]',h=completionDictionaryHarness(source),{app,field,input,event}=h;
    app.ctSuggest(field,{target:input});assert.equal(app.ctCompletion.items[0].value,source);
    const controller=app.ctSourceFieldController({fields:[field]},{key:field.id,text:field.source});
    assert.deepEqual(activeSourceText(controller),['[Fire|&lt;i&gt;Fire&lt;/i&gt;]']);
    app.ctTargetKeydown(field,event('Enter'));h.flush();const word=app.dictionary[0];
    assert.equal(word.find,'Fire');assert.equal(word.alts.length,0,'SD does not turn markup display content into an alternate Find');
    assert.equal(h.focuses.at(-1).altId,undefined);assert.equal(field.source,source);assert.equal(app.ctValues[field.id],'[');
    app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Feu'),word);h.flush();assert.equal(app.ctValues[field.id],'[Fire|Feu]');
});

test('manual ClientText keyword creation seeds selected translation and replaces only its captured raw range',()=>{
    const prefix='before\r\n',selected='  selected@literal\\n  ',suffix='\r\nafter',h=completionDictionaryHarness('[Fire]',prefix+selected+suffix),{app,field,input,event}=h;
    input.value=app.ctValues[field.id].replace(/\r\n/g,'\n');input.setSelectionRange(prefix.replace(/\r\n/g,'\n').length,(prefix+selected).replace(/\r\n/g,'\n').length);
    assert.equal(app.ctSuggest(field,{target:input},{manual:true}),true);app.ctTargetKeydown(field,event('Enter'));h.flush();
    const word=app.dictionary[0];assert.equal(word.replace,selected,'SD creation starts from the selected translation');assert.equal(app.ctValues[field.id],prefix+selected+suffix);
    const replacement=h.dictionaryEvent('Feu');app.ctDictionaryController.onDictionaryReplaceEnter(replacement,word);h.flush();
    assert.equal(app.ctValues[field.id],prefix+'[Fire|Feu]'+suffix);assert.deepEqual([input.selectionStart,input.selectionEnd],[(prefix+'[Fire|Feu]').replace(/\r\n/g,'\n').length,(prefix+'[Fire|Feu]').replace(/\r\n/g,'\n').length]);
});

test('ClientText Dictionary completion return rejects stale field, caret, native input, scope and removed entry callbacks',()=>{
    for(const change of ['text','caret','native-text','field','unit','same-id-unit','source','account','group','branch','language','dictionary','removed','entry-scope','alternate','detached','composing','busy']){
        const h=completionDictionaryHarness('[Fire|Burning damage]'),{app,field,input,event}=h;
        app.ctSuggest(field,{target:input});app.ctTargetKeydown(field,event('Enter'));h.flush();
        const word=app.dictionary[0],alt=word.alts[0],controller=app.ctDictionaryController,replaceEvent=h.dictionaryEvent('Edited flame'),values=app.ctValues;
        const focus=h.focuses.length,changes=h.changes.length;
        if(change==='text'){app.ctValues[field.id]='New target';input.value='New target';}
        else if(change==='caret')input.setSelectionRange(0,0);
        else if(change==='native-text')input.value='Unsynchronized input';
        else if(change==='field')app.ctFocusedField='another-field';
        else if(change==='unit')app.ctSelection='another-unit';
        else if(change==='same-id-unit'){const replacement=clone(h.original);app._ctUnitIndex=new Map([[replacement.id,replacement]]);app.ctUnits=[replacement];}
        else if(change==='source')field.source='[Changed source]';
        else if(change==='account')app.managedCatalogScope='other-account:poe2';
        else if(['group','branch','language'].includes(change))app.ctWorkspace={scope:{...scope,[{group:'groupId',branch:'branchId',language:'language'}[change]]:'replacement'}};
        else if(change==='dictionary')app.dictionary=[...app.dictionary];
        else if(change==='removed')app.dictionary.splice(0,1);
        else if(change==='entry-scope')word.gameScope='poe1';
        else if(change==='alternate')word.alts=[];
        else if(change==='detached')input.isConnected=false;
        else if(change==='composing')input.composing=true;
        else if(change==='busy')app.ctBusy=true;
        controller.onDictionaryReplaceEnter(replaceEvent,word,alt);h.flush();
        assert.equal(app.ctValues,values,change);assert.equal(app.ctValues[field.id],change==='text'?'New target':'[',change);
        assert.equal(h.edits(),0,change);assert.equal(h.focuses.length,focus,change);assert.equal(h.changes.length,changes,change);
    }
});

test('ClientText Dictionary return stays with its captured row until another explicit insertion consumes it',()=>{
    const other={_id:'cold',find:'Cold',replace:'Froid',alts:[]},h=completionDictionaryHarness('[Fire]','[',[other]),{app,field,input,event}=h;
    app.ctSuggest(field,{target:input});app.ctTargetKeydown(field,event('Enter'));h.flush();const created=app.dictionary[0],info=app._ctDictionaryReturn;
    const otherRow=h.window.document.querySelectorAll().find(row=>row.getAttribute('data-dict-id')==='cold'),otherInput=otherRow.querySelector();otherInput.focus();
    const keydown=modifiers=>({key:'Enter',target:otherInput,preventDefault(){this.defaultPrevented=true;},...modifiers});
    app.ctDictionaryController.onDictionaryReplaceEnter(keydown({}),other);h.flush();
    assert.equal(app._ctDictionaryReturn,info,'plain Enter in another Dictionary row cannot consume the pending return');assert.equal(app.ctValues[field.id],'[');assert.equal(h.edits(),0);
    app.ctDictionaryController.onDictionaryReplaceEnter(keydown({ctrlKey:true,isComposing:true}),other);h.flush();
    assert.equal(app._ctDictionaryReturn,info);assert.equal(h.edits(),0);
    const use=keydown({ctrlKey:true});app.ctDictionaryController.onDictionaryReplaceEnter(use,other);h.flush();
    assert.equal(use.defaultPrevented,true);assert.equal(app._ctDictionaryReturn,null);assert.equal(app.ctValues[field.id],'[Froid');assert.equal(h.edits(),1);
    app.ctDictionaryController.onDictionaryReplaceEnter(h.dictionaryEvent('Fire replacement'),created);h.flush();
    assert.equal(app.ctValues[field.id],'[Froid','the older keyword return cannot replace the later explicit insertion');assert.equal(h.edits(),1);
});

test('ClientText completion and Dictionary return ignore IME Enter while preserving the later committed action',()=>{
    for(const ime of [{isComposing:true},{keyCode:229}]){
        const h=completionDictionaryHarness('[Fire]'),{app,field,input,event}=h;
        assert.equal(app.ctSuggest(field,{target:input,...ime}),false);assert.equal(app.dictionary.length,0);
        app.ctSuggest(field,{target:input});const completion=app.ctCompletion;
        const composing=event('Enter',ime);app.ctTargetKeydown(field,composing);
        assert.equal(composing.defaultPrevented,undefined);assert.equal(app.ctCompletion,completion);assert.equal(app.dictionary.length,0);
        const popupEvent={key:'Enter',...ime,preventDefault(){this.defaultPrevented=true;}};app.clientTextPopupController().hlPopupFilterKeydown(popupEvent);
        assert.equal(popupEvent.defaultPrevented,undefined);assert.equal(app.ctCompletion,completion);assert.equal(app.dictionary.length,0);
        app.ctTargetKeydown(field,event('Enter'));h.flush();const word=app.dictionary[0];
        const replacement=h.dictionaryEvent('Feu',ime);app.ctDictionaryController.onDictionaryReplaceEnter(replacement,word);h.flush();
        assert.equal(replacement.defaultPrevented,undefined);assert.equal(app.ctValues[field.id],'[');assert.equal(h.edits(),0);
        const committed=h.dictionaryEvent('Feu');app.ctDictionaryController.onDictionaryReplaceEnter(committed,word);h.flush();
        assert.equal(committed.defaultPrevented,true);assert.equal(app.ctValues[field.id],'[Fire|Feu]');assert.equal(h.edits(),1);
    }
});

test('queued ClientText Dictionary focus and translation-caret callbacks cannot steal focus after a scope change',()=>{
    for(const change of ['group','entry-scope','disabled','removed','field','target']){
        const creating=completionDictionaryHarness('[Fire]');creating.app.ctSuggest(creating.field,{target:creating.input});creating.app.ctTargetKeydown(creating.field,creating.event('Enter'));
        const focusedBeforeCreation=creating.focuses.length;
        if(change==='group')creating.app.ctWorkspace={scope:{...scope,groupId:'replacement'}};
        else if(change==='entry-scope')creating.app.dictionary[0].gameScope='poe1';
        else if(change==='disabled')creating.app.dictionary[0].disabled=true;
        else if(change==='removed')creating.app.dictionary.splice(0,1);
        else if(change==='field')creating.app.ctFocusedField='another-field';
        else creating.app.ctValues[creating.field.id]='New typing';
        creating.flush();assert.equal(creating.focuses.length,focusedBeforeCreation,'queued Replace focus is fenced after '+change);
    }
    const returning=completionDictionaryHarness('[Fire]');returning.app.ctSuggest(returning.field,{target:returning.input});returning.app.ctTargetKeydown(returning.field,returning.event('Enter'));returning.flush();
    const word=returning.app.dictionary[0];returning.app.ctDictionaryController.onDictionaryReplaceEnter(returning.dictionaryEvent('Feu'),word);
    assert.equal(returning.app.ctValues[returning.field.id],'[Fire|Feu]');const focusedBeforeReturn=returning.focuses.length;
    returning.app.managedCatalogScope='replacement-account:poe2';returning.window.document.activeElement={replacement:true};returning.flush();
    assert.equal(returning.focuses.length,focusedBeforeReturn,'a completed insertion cannot restore a caret into a different account');
    assert.deepEqual(returning.window.document.activeElement,{replacement:true});
});
test('ClientText completion arrows choose a source token and preserve raw workbook text',()=>{
    const prefix='@literal\\nactual\n',h=completionHarness('{0} {1}',prefix+'{'),{app,field,input,event}=h;
    assert.equal(app.ctSuggest(field,{target:input}),true);assert.equal(app.ctCompletion.selectedIndex,0);
    const down=event('ArrowDown');app.ctTargetKeydown(field,down);assert.equal(down.defaultPrevented,true);assert.equal(app.ctCompletion.selectedIndex,1);
    const enter=event('Enter');app.ctTargetKeydown(field,enter);assert.equal(enter.defaultPrevented,true);
    assert.equal(app.ctValues[field.id],prefix+'{1}');assert.equal(h.edits(),1);assert.equal(app.ctCompletion,null);assert.equal(input.focused,true);
    app.ctValues[field.id]='{';input.value='{';input.selectionStart=input.selectionEnd=1;app.ctSuggest(field,{target:input});
    app.ctTargetKeydown(field,event('ArrowUp'));assert.equal(app.ctCompletion.selectedIndex,1,'up wraps to the final source variable');
    const escape=event('Escape');app.ctTargetKeydown(field,escape);assert.equal(escape.defaultPrevented,true);assert.equal(app.ctCompletion,null);
});
test('ClientText configured completion shortcuts replace only the selected raw text',()=>{
    const {app,field,input,event}=completionHarness('[Keyword] {0}','@literal\\n\ntext','text',{autocompleteShortcut:'ctrl-space'});
    input.selectionStart=1;input.selectionEnd=8;
    const trigger=event(' ',{ctrlKey:true,code:'Space'});app.ctTargetKeydown(field,trigger);
    assert.equal(trigger.defaultPrevented,true);assert.equal(app.ctCompletion.items.some(item=>item.value==='[Keyword]'),true);
    app.ctTargetKeydown(field,event('ArrowDown'));app.ctTargetKeydown(field,event('Tab'));
    assert.equal(app.ctValues[field.id],'@{0}\\n\ntext');
    input.value=app.ctValues[field.id];input.selectionStart=input.selectionEnd=input.value.length;
    app.autocompleteShortcut='ctrl-i';const alternate=event('i',{ctrlKey:true,code:'KeyI'});app.ctTargetKeydown(field,alternate);assert.equal(alternate.defaultPrevented,true);
    assert.equal(app.ctValues[field.id],'@{0}\\n\ntext<i>{}','Ctrl+I formats the translation even with the legacy completion preference');assert.equal(app.ctCompletion,null);
    const legacyFallback=event(' ',{ctrlKey:true,code:'Space'});app.ctTargetKeydown(field,legacyFallback);assert.equal(legacyFallback.defaultPrevented,true);assert.ok(app.ctCompletion,'Ctrl+Space remains available for ClientText completion');
    app.ctCloseCompletion();app.autocompleteShortcut='disabled';const disabled=event(' ',{ctrlKey:true,code:'Space'});app.ctTargetKeydown(field,disabled);
    assert.equal(disabled.defaultPrevented,undefined);assert.equal(app.ctCompletion,null);
});
test('ClientText Shift+Tab traverses fields and variable-popup Ctrl+Enter closes before a later editor handoff',async()=>{
    const {app,field,input,event}=completionHarness('{0}','{');let opened=0;const moves=[];
    app.ctSaveAndNavigate=async(...args)=>{moves.push(args);return false;};
    app.ctSuggest(field,{target:input});const previous=event('Tab',{shiftKey:true});await app.ctTargetKeydown(field,previous);
    assert.equal(previous.defaultPrevented,true);assert.equal(moves[0][0],true);assert.equal(moves[0][1].inline,true);
    assert.equal(app.ctValues[field.id],'{');assert.equal(app.ctCompletion,null);
    app.ctSuggest(field,{target:input});app.ctSelect=(unit,full)=>{assert.equal(unit,app.ctCurrentUnit);assert.equal(full,true);opened++;};
    const popupEnter=event('Enter',{ctrlKey:true});await app.ctTargetKeydown(field,popupEnter);assert.equal(opened,0);assert.equal(app.ctCompletion,null);assert.equal(app.ctValues[field.id],'{');
    const full=event('Enter',{ctrlKey:true});await app.ctTargetKeydown(field,full);assert.equal(opened,1);assert.equal(app.ctValues[field.id],'{');
    app.ctSuggest(field,{target:input});const composing=event('Enter',{isComposing:true});app.ctTargetKeydown(field,composing);
    assert.equal(composing.defaultPrevented,undefined);assert.equal(app.ctValues[field.id],'{');
});
test('ClientText completion rejects moved selection, replaced text, field, unit, group and account scopes',()=>{
    const variations=[
        h=>{h.input.selectionStart=h.input.selectionEnd=0;},
        h=>{h.input.selectionEnd=0;},
        h=>{h.app.ctValues[h.field.id]='new typing';},
        h=>{h.app.ctFocusedField='another field';},
        h=>{h.app.ctSelection='another unit';},
        h=>{h.app.ctWorkspace.scope.groupId='replacement-group';},
        h=>{h.app.managedCatalogScope='other-account:poe2';},
        h=>{h.field.source='replacement source';},
        h=>{h.input.isConnected=false;},
        h=>{h.app.ctBusy=true;},
    ];
    for(const change of variations){
        const h=completionHarness('[Keyword]','[');h.app.ctSuggest(h.field,{target:h.input});const item=h.app.ctCompletion.items[0];change(h);
        const before=h.app.ctValues[h.field.id];assert.equal(h.app.ctApplyCompletion(h.field,item,h.input),false);
        assert.equal(h.app.ctValues[h.field.id],before);assert.equal(h.edits(),0);assert.equal(h.app.ctCompletion,null);
    }
    const h=completionHarness('[Keyword]','[');h.app.ctSuggest(h.field,{target:h.input});h.input.selectionStart=h.input.selectionEnd=0;
    h.app.ctCompletionSelectionChanged(h.field,{target:h.input});assert.equal(h.app.ctCompletion,null);
    h.app.ctSuggest(h.field,{target:h.input});assert.equal(h.app.ctCompletion,null,'no automatic menu at an unrelated caret');
});
test('ClientText Dictionary completions preserve keyword metadata and exact translated display text',()=>{
    const display='Dégâts@feu\\n\ntexte',dictionary=[{_id:'fire',find:'FireDamage',replace:'Dégâts de feu',alts:[{_id:'burning',find:'Burning damage',replace:display}]},
        {_id:'disabled',find:'FireDamage',replace:'Inactive',disabled:true},{_id:'invalid',find:'FireDamage',replace:'Broken] token'}];
    const {app,field,input,event}=completionHarness('[FireDamage<gemlevel={2}>|Burning damage] [Other]','[','text',{dictionary,isDictionaryEntryActive:entry=>!entry.disabled});
    app.ctSuggest(field,{target:input});assert.equal(app.ctCompletion.items[0].value,'[FireDamage<gemlevel={2}>|'+display+']');
    assert.equal(app.ctCompletion.items.some(item=>item.value.includes('Inactive') || item.value.includes('Broken]')),false);
    app.ctTargetKeydown(field,event('Enter'));assert.equal(app.ctValues[field.id],'[FireDamage<gemlevel={2}>|'+display+']');
    const malformed=completionHarness('[FireDamage<gemlevel=oops>|Burning damage]','[','text',{dictionary});
    malformed.app.ctSuggest(malformed.field,{target:malformed.input});assert.equal(malformed.app.ctCompletion.items.length,1);
    assert.equal(malformed.app.ctCompletion.items[0].value,'[FireDamage<gemlevel=oops>|Burning damage]');
    const held=completionHarness('[FireDamage|Burning damage]','[','text',{dictionary:clone(dictionary)});
    held.app.ctSuggest(held.field,{target:held.input});const item=held.app.ctCompletion.items[0],selected=item.value;
    held.app.dictionary[0].alts[0].replace='New shared display';
    assert.equal(held.app.ctApplyCompletion(held.field,item,held.input),true);assert.equal(held.app.ctValues[held.field.id],selected,'an open popup inserts its captured exact result');
    held.app.ctValues[held.field.id]='[';held.input.value='[';held.input.selectionStart=held.input.selectionEnd=1;
    held.app.ctSuggest(held.field,{target:held.input});assert.ok(held.app.ctCompletion.items.some(item=>item.value==='[FireDamage|New shared display]'),'the next popup uses the updated Dictionary');
});

test('Dictionary background preparation pins open completion and highlights until close, then applies the newest scoped pack',async()=>{
    const h=completionHarness('[Fire|Burning]','[','text',{dictionary:[{_id:'fire',find:'Fire',replace:'Captured flame'}],highlightDict:true}),{app,field,input}=h;
    const first={units:[{key:field.id,HLs:[]}],entriesById:{fire:{find:'Fire',replace:'Captured flame'}}},
        next={units:[{key:field.id,HLs:[{rawStart:0,rawEnd:14,dictId:'fire',replace:'New flame'}]}],entriesById:{fire:{find:'Fire',replace:'New flame'}}};
    app.ctDictionaryPack=first;app.ctSuggest(field,{target:input});const popup=app.ctCompletion,values=app.ctValues,caret=[input.selectionStart,input.selectionEnd],
        captured=popup.items.find(item=>item.value==='[Fire|Captured flame]');assert.ok(captured);
    popup.selectedIndex=popup.items.indexOf(captured);
    app.ensureDictionarySnapshot=async()=>{};app.ensureDictionaryWorker=()=>({match(fields,options){assert.equal(fields[0].english,field.source);assert.equal(options.contentMode,'clienttext');return Promise.resolve(next);}});
    app.dictionary[0].replace='New flame';await app.scheduleClientTextDictionaryMatches();
    assert.equal(app.ctCompletion,popup);assert.equal(app.ctDictionaryPack,first);assert.equal(app._ctPendingDictionaryPack,next);
    assert.equal(app.ctValues,values);assert.deepEqual([input.selectionStart,input.selectionEnd],caret);assert.equal(h.edits(),0);
    assert.equal(app.ctApplyCompletion(field,captured,input),true);assert.equal(app.ctValues[field.id],'[Fire|Captured flame]');assert.equal(app.ctDictionaryPack,next);
    const held=deferred();app.ensureDictionaryWorker=()=>({match:()=>held.promise});const preparing=app.scheduleClientTextDictionaryMatches();await settle();
    app.ctWorkspace={scope:{...scope,groupId:'new-group'}};const replacement={units:[],entriesById:{}};app.ctDictionaryPack=replacement;
    held.resolve(first);await preparing;assert.equal(app.ctDictionaryPack,replacement,'late same-ID match preparation is scope fenced');
});
test('NONEXISTENT completion is form-only, whole-cell and never consumes backward traversal',()=>{
    const h=completionHarness('{0}','NON','form');h.app.ctSuggest(h.field,{target:h.input});h.app.ctTargetKeydown(h.field,h.event('Tab'));
    assert.equal(h.app.ctValues[h.field.id],'NONEXISTENT');
    const blank=completionHarness('[Keyword] {0}','','form');
    blank.app.ctTargetKeydown(blank.field,blank.event(' ',{ctrlKey:true,code:'Space'}));
    assert.ok(blank.app.ctCompletion.items.some(item=>item.replaceWholeField && item.value==='NONEXISTENT'));
    assert.ok(blank.app.ctCompletion.items.some(item=>item.value==='[Keyword]'));
    assert.ok(blank.app.ctCompletion.items.some(item=>item.value==='{0}'));
    for(const [kind,text]of [['text','NON'],['form','prefix NON']]){
        const h=completionHarness('{0}',text,kind);assert.equal(h.app.ctSuggest(h.field,{target:h.input}),false);
        h.app.ctTargetKeydown(h.field,h.event('Tab'));assert.equal(h.app.ctValues[h.field.id],text);
        h.app.ctTargetKeydown(h.field,h.event(' ',{ctrlKey:true,code:'Space'}));assert.equal(h.app.ctCompletion.items.some(item=>item.replaceWholeField),false);
    }
    const backward=completionHarness('{0}','NON','form');backward.app.ctSuggest(backward.field,{target:backward.input});
    backward.app.ctTargetKeydown(backward.field,backward.event('Tab',{shiftKey:true}));assert.equal(backward.app.ctValues[backward.field.id],'NON');
    const moved=completionHarness('{0}','NON','form');moved.input.selectionStart=moved.input.selectionEnd=0;
    moved.app.ctTargetKeydown(moved.field,moved.event('Tab'));assert.equal(moved.app.ctValues[moved.field.id],'NON');
});
test('ClientText completion options use escaped bindings and expose keyboard selection to assistive technology',()=>{
    const {window}=harness(),template=window.EditorComponents.Autocomplete.template,native=window.EditorComponents.NativeField.template;
    assert.match(template,/role="listbox"/);assert.match(template,/role="option"/);assert.match(template,/:aria-selected=/);
    assert.match(template,/:aria-activedescendant=/);
    assert.match(template,/\{\{ item.label \}\}/);assert.doesNotMatch(template,/v-html/);
    assert.match(native,/v-bind="field.dataAttrs"/,'both native modes expose the field controller accessibility attributes');
});
function dictionaryHarness(source,dictionary,changes={}){
    const h=listHarness({dictionary,dictionaryPageSize:2,$nextTick:fn=>{fn?.();return Promise.resolve();},...changes});
    h.original.fields[0].source=source;h.app.ctFocusedField=h.original.fields[0].id;
    h.window.DictionaryScope=require('../public/dictionaryScope.js');
    for(const name of ['ctDictionaryMatches','ctDictionaryReady','ctDictionaryScopeKey','ctDictionaryMatchedDefinitions','ctDictionaryFiltered',
        'ctDictionaryPageSize','ctDictionaryPageCount','ctDictionaryVisible','ctDictionaryRangeLabel','ctDictionaryController'])
        Object.defineProperty(h.app,name,{get:()=>h.mixin.computed[name].call(h.app)});
    return h;
}
function worksheetUnit(id='WorksheetOrder',row=2){
    const original=namedUnit(id),base=original.fields[0];
    const field=(name,kind,source,target,column,extra={})=>({...base,id:JSON.stringify([name,extra.form || null]),name,kind,source,target,
        sourceCell:kind==='gender'?'':column+row,targetCell:column+row,required:kind==='text',...extra});
    // The codec appends Gender after prose definitions; rendered groups need
    // not have the same order as the immutable worksheet coordinates.
    original.fields=[field('Text','text','Main English','Main translation','F'),
        field('Word','form','Shared form English','Form MS','H',{form:'MS',group:'Word',required:false}),
        field('Word','form','Shared form English','','I',{form:'FS',group:'Word',required:false}),
        field('Blank','text',' \t\r\n','','K',{required:false}),
        field('Later','text','Later English','Later translation','Z'),
        field('Wide','text','Wide English','Wide translation','AB'),
        field('Gender','gender','','F','D',{required:false})];
    return original;
}
function keyboardHarness(original=worksheetUnit(),changes={}){
    const h=visibleFieldsHarness(original,{inlineEditor:true,...changes}),app=h.app,focuses=[],nodes=new WeakMap(),controls=[],documentControls=[];
    const row={dataset:{unitId:original.id}},region={contains:input=>inputs().includes(input) || controls.includes(input),querySelectorAll:selector=>selector==='[data-ct-target]'?inputs()
        :selector==='textarea'?inputs().filter(input=>input.tagName==='TEXTAREA'):selector.startsWith('button,')?[...inputs(),...controls]:[]};
    function inputFor(unit,field){
        const key=JSON.stringify([field.id,!!app.ctEditor]);let fields=nodes.get(unit);if(!fields){fields=new Map();nodes.set(unit,fields);}if(fields.has(key))return fields.get(key);
        const input={dataset:{ctTarget:field.id},tagName:field.kind==='gender'&&!app.ctGenderMultiline(field)?'INPUT':'TEXTAREA',tabIndex:0,isConnected:true,disabled:false,readOnly:false,
            selectionStart:0,selectionEnd:0,selectionDirection:'none',style:{},scrollHeight:12,scrollTop:0,
            get value(){return app.ctValues[field.id] ?? '';},set value(value){app.ctValues[field.id]=value;},
            getAttribute(name){return name==='data-ct-target'?field.id:null;},
            closest(selector){return selector.includes('tr[data-unit-id]')?{dataset:{unitId:unit.id}}:selector.includes('.ctFields')?region:null;},
            focus(){h.window.document.activeElement=this;app.ctFocusedField=field.id;focuses.push({unitId:unit.id,fieldId:field.id});},
            setSelectionRange(start,end,direction='none'){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;},scrollIntoView(){}};
        fields.set(key,input);return input;
    }
    function inputs(){
        const unit=app.ctCurrentUnit;if(!unit)return [];
        return Array.from(app.ctFieldGroups.flatMap(group=>group.fields),field=>inputFor(unit,field));
    }
    h.window.document={activeElement:null,querySelectorAll:()=>documentControls.length?documentControls:[...inputs(),...controls]};app.$refs.ctEditorRegion=region;app.$refs.ctFileTableRegion={focus(){focuses.push({row:true});}};
    app.$nextTick=async callback=>{callback?.();};app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};
    app._ctStore={getDraft:async()=>null};app.ctLoadComments=()=>{};app.ctLoadCommentDraft=()=>{};
    app.ctRefreshLayout=()=>{};app.ctFocusRow=unitId=>focuses.push({row:true,unitId});
    const event=(field,key,modifiers={})=>({...rowEvent(key),target:inputFor(app.ctCurrentUnit,field),...modifiers,
        stopPropagation(){this.propagationStopped=true;}});
    return {...h,inputFor,inputs,event,focuses,row,region,controls,documentControls};
}

function namedFormUnit(id='NamedForms',row=2){
    const original=namedUnit(id),base=original.fields[0];
    original.sheet='BaseItemTypes';original.id=JSON.stringify(['normal',original.sheet,id]);
    original.fields=['Normal Translation','Possessive Translation'].map((form,index)=>({...base,id:JSON.stringify(['Display Name',form]),name:'Display Name',kind:'form',form,
        group:'Display Name',source:'Exalted Orb {0}',target:index?'Yüce Küresi {0}':'Yüce Küre {0}',sourceCell:'B'+row,targetCell:(index?'D':'C')+row,required:true}));
    return original;
}

for(const full of [false,true])test(`named Normal/Possessive forms retain worksheet navigation and literal NONEXISTENT in ${full?'full':'inline'} mode`,async()=>{
    const original=namedFormUnit(),{app,inputFor,event,focuses,window}=keyboardHarness(original,{ctEditor:full}),[normal,possessive]=original.fields;
    assert.deepEqual(Array.from(app.ctNamedForms(app.ctFieldGroups[0]),field=>app.ctNamedFormLabel(field)),['Normal','Possessive']);
    assert.equal(app.ctDefaultForms(app.ctFieldGroups[0]).length,0);assert.equal(app.ctGroupSources(app.ctFieldGroups[0]).length,1);
    assert.match(window.ClientTextUI.fieldsComponent.template,/ctNamedFormGrid/);assert.match(window.ClientTextUI.fieldsComponent.template,/<th>Form<\/th><th>Translation<\/th>/);
    app.ctValues[normal.id]='NON';const input=inputFor(original,normal);input.focus();input.setSelectionRange(3,3);
    assert.equal(app.ctSuggest(normal,{target:input}),false);assert.equal(app.ctSuggest(normal,{target:input},{manual:true}),true);
    assert.equal(app.ctCompletion.items.some(item=>item.replaceWholeField),false);
    const injected={value:'NONEXISTENT',replaceWholeField:true};app.ctCompletion.items.push(injected);app.ctCompletion.start=0;app.ctCompletion.end=3;
    assert.equal(app.ctApplyCompletion(normal,injected,input),false,'stale/manual whole-field sentinel items cannot expand named forms');assert.equal(app.ctValues[normal.id],'NON');
    app.ctCloseCompletion();
    await app.ctTargetKeydown(normal,event(normal,'Tab'));assert.equal(focuses.at(-1).fieldId,possessive.id);assert.equal(app.ctValues[normal.id],'NON');
    await app.ctTargetKeydown(possessive,event(possessive,'Tab',{shiftKey:true}));assert.equal(focuses.at(-1).fieldId,normal.id);
    app.ctValues[normal.id]='NONEXISTENT';app.ctSaved={[original.id]:{values:{...app.ctValues}}};
    assert.ok(app.ctAnalyzeScanUnit(original,{variables:true}).some(issue=>issue.fieldId===normal.id),'named forms still compare required variables in committed values');
});

test('possessive preview parameters survive editor handoff, reset on entry selection and clear on scope fencing',async()=>{
    const original=namedFormUnit(),emerald=namedFormUnit('Emerald',3);
    for(const field of emerald.fields)field.source='Emerald';
    const {app}=keyboardHarness(original,{ctWorkspace:{scope:{...scope,language:'Turkish'}}});
    app._ctUnitIndex.set(emerald.id,emerald);app.ctUnits.push(emerald);
    app.ctPreviewAffixes.prefix='Custom prefix';app.ctPreviewAffixes.suffix='Custom suffix';app.ctPreviewGggVars={'0':'37'};
    const parameters=app.ctPreviewAffixes;
    await app.ctSelect(original,true);assert.equal(app.ctPreviewAffixes,parameters);assert.equal(app.ctPreviewGggVars['0'],'37');
    await app.ctSelect(original,false);assert.equal(app.ctPreviewAffixes,parameters);
    await app.ctSelect(emerald,false);
    assert.deepEqual(clone(app.ctPreviewAffixes),{example:'emerald',prefix:'Korkusuz',suffix:'Ölümsüzlük'});
    assert.deepEqual(clone(app.ctPreviewGggVars),{});
    app.ctFence();assert.deepEqual(clone(app.ctPreviewAffixes),{example:'sword',prefix:'Dayanıklı',suffix:'Alev'});
});

test('named forms save independently without changing immutable originals and learn separate Translation Memory contexts',async()=>{
    const original=namedFormUnit(),before=clone(original),[normal,possessive]=original.fields,f=fixture();
    await f.store.import(scope,{units:[original],assets:[asset]});const retainedBefore=await f.store.getUnit(scope,original.id);
    const {app}=visibleFieldsHarness(original,{ctDraftDirty:true});app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    app.ctValues[normal.id]='Authored normal {0}';assert.equal(await app.ctSave(),true);
    const saved=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id);
    assert.equal(saved.values[normal.id],'Authored normal {0}');assert.equal(saved.values[possessive.id],before.fields[1].target);
    assert.equal(history.at(-1).after.values[possessive.id],before.fields[1].target);assert.deepEqual(await f.store.getUnit(scope,original.id),retainedBefore);assert.deepEqual(original,before);
    const adapter=require('../public/contentAdapters.js'),memory=adapter.clienttext.memoryUnits(original,saved.values,scope.language,{game:scope.game,saved});
    assert.deepEqual(memory.map(match=>match.context.form),['Normal Translation','Possessive Translation']);assert.notEqual(memory[0].id,memory[1].id);
    assert.deepEqual(adapter.clienttext.findMemory(memory,original,normal,{game:scope.game}).map(match=>match.target),['Authored normal {0}']);
    assert.deepEqual(adapter.clienttext.findMemory(memory,original,possessive,{game:scope.game}).map(match=>match.target),[before.fields[1].target]);
});

test('Russian Gender suggestions use observed codes and retain raw custom originals in both editor modes',()=>{
    for(const full of [false,true])for(const value of ['M','MS','F','  custom\tvalue  ',' ',' first\r\nsecond\n ']){
        const original=worksheetUnit(),gender=original.fields.find(field=>field.kind==='gender');gender.target=value;
        const {app}=keyboardHarness(original,{ctEditor:full,lang:'Thai',ctWorkspace:{scope:{...scope,language:'Russian'}}});
        const suggestions=Array.from(app.ctGenderSuggestions(gender));assert.deepEqual(suggestions.slice(0,7),['MS','FS','NS','MP','FP','NP','M']);
        assert.equal(app.ctValues[gender.id],value);if(!/[\r\n]/.test(value))assert.ok(suggestions.includes(value));
        if(value===' ')assert.equal(app.ctGenderSuggestionLabel(value,gender),'Original value (1 space)');
        if(value==='F')assert.equal(app.ctGenderSuggestionLabel(value,gender),'Original value: F');
    }
});

test('named literal NONEXISTENT participates in Lookup and consistency while legacy text sentinels stay excluded',async()=>{
    const first=namedFormUnit('First'),second=namedFormUnit('Second');
    for(const original of [first,second])for(const field of original.fields)field.source='Exalted Orb';
    second.fields[0].target='NONEXISTENT';
    const {app}=visibleFieldsHarness(first,{ctUnits:[first,second],_ctUnitIndex:new Map([[first.id,first],[second.id,second]]),ctLookup:'Exalted',ctFocusedField:first.fields[0].id});
    assert.deepEqual(Array.from(app.ctLookupResults,result=>result.target),['NONEXISTENT']);
    assert.equal(await app.ctScan({consistency:true,variables:false,whitespace:false,dash:false,tagSyntax:false,keywords:false,decorations:false,substitutions:false,controls:false,terminology:false}),true);
    assert.ok(app.ctDiagnostics[first.id].some(issue=>issue.code==='clienttext-consistency' && issue.fieldId===first.fields[0].id));
    assert.ok(app.ctDiagnostics[second.id].some(issue=>issue.code==='clienttext-consistency' && issue.fieldId===second.fields[0].id));
    for(const original of [first,second])for(const field of original.fields){field.kind='text';field.form=null;}
    app._ctVisibleFields=null;assert.equal(app.ctLookupResults.some(result=>result.target==='NONEXISTENT'),false);
});

const CLASS_VARIANT_FORMS=['StrFour','IntFour','DexFour','StrDexFour','DexIntFour','StrIntFour',
    'StrFourb','IntFourb','DexFourb','StrDexFourb','DexIntFourb','StrIntFourb'];
function classVariantUnit(id='ClassVariants',row=2){
    const original=namedUnit(id),base=original.fields[0],source='English [Keyword] {0}\nraw@literal\\n';
    original.role='gender';original.id=JSON.stringify(['gender','NPCTextAudio_Gender',id]);original.sheet='NPCTextAudio_Gender';
    original.fields=['MS','FS',...CLASS_VARIANT_FORMS].map((form,index)=>({...base,id:JSON.stringify(['Text',form]),name:'Text',kind:'form',form,group:'Text',
        source,target:form==='MS'?'Default [Keyword] {0}':form==='FS'?'Default feminine [Keyword] {0}':form==='StrFourb'?'Populated [Keyword] {0}':form==='DexFourb'?'Other [Keyword] {0}':'',
        required:form==='MS'||form==='FS'||form==='IntFourb',originalMissing:form==='IntFourb',outdated:form==='StrFourb',sourceCell:'C'+row,
        targetCell:String.fromCharCode(68+index)+row}));return original;
}

function dialogueVariantUnit(generic='',sheet='NPCTalkDialogueTextAudio'){
    const original=classVariantUnit('DialogueVariants'),base=original.fields[0];
    original.role='normal';original.sheet=sheet;original.id=JSON.stringify([original.role,original.sheet,original.recordId]);
    original.fields=[{...base,id:JSON.stringify(['Text',null]),kind:'text',form:undefined,group:undefined,target:generic,originalMissing:!generic.trim()},
        ...original.fields.filter(field=>CLASS_VARIANT_FORMS.includes(field.form)).map(field=>({...field,required:!!field.target.trim(),originalMissing:false}))];
    for(const field of original.fields)field.outdated=true;
    return original;
}

test('dialogue class blanks show English fallback in fields, picker, grouped list and preview without changing raw text or Eng eligibility',()=>{
    const original=dialogueVariantUnit(),{app,window}=keyboardHarness(original),group=app.ctFieldGroups[0],
        blank=app.ctClassFields(group).find(field=>app.ctClassUsesEnglish(field)),translated=app.ctPopulatedVariants(group)[0];
    app.ctValues[blank.id]=' \t\r\n';const before=JSON.stringify([original,app.ctValues,app.ctReviewed,app.ctSaved]);
    const controller=app.ctFieldController(blank);
    assert.equal(controller.field.placeholder,'-- Use English --');assert.equal(controller.field.dataAttrs['data-ct-use-english'],true);
    assert.match(controller.highlight,/ctEnglishPlaceholder/);assert.equal(controller.field.translation,' \t\r\n');
    assert.equal(app.ctPreviewValue(blank),blank.source);assert.equal(app.ctPreviewValue(translated),translated.target);
    assert.equal(app.ctClassVariantCounts(group),'2 translated · 10 use English');
    assert.match(app.ctVariantLabel(blank),/\(Use English\) · Outdated$/);
    assert.equal(app.ctListTargetParts(original).filter(part=>part.english).length,1,'collapsed rows summarize blanks instead of adding twelve duplicate lines');
    assert.equal(app.ctListTargetParts(original).find(part=>part.english).text,'-- Use English -- (10 class variants)');
    assert.equal(app.ctListText(original,'target').includes('-- Use English --'),false);
    assert.equal(app.ctEnglishEligible(blank),false,'inherent fallback does not broaden explicit Eng decisions to forms');
    assert.equal(window.EditorSession.formatAdapter(app,'clienttext').fields.find(field=>field.id===blank.id).target,' \t\r\n');
    assert.equal(JSON.stringify([original,app.ctValues,app.ctReviewed,app.ctSaved]),before);
    app.ctValues[blank.id]='NONEXISTENT';assert.equal(app.ctClassUsesEnglish(blank),false);assert.equal(app.ctPreviewValue(blank),'NONEXISTENT');
    assert.equal(controller.field.placeholder,'Optional translation');assert.equal(app.ctClassVariantCounts(group),'3 translated · 9 use English');
    const gender=dialogueVariantUnit();gender.role='gender';gender.sheet+='_Gender';const genderHost=keyboardHarness(gender).app;
    assert.equal(gender.fields.filter(field=>genderHost.ctClassUsesEnglish(field)).length,10,'the matching Gender worksheet retains the same class fallback');
    for(const change of [unit=>unit.sheet='NPCs',unit=>unit.sheet='NPCTalk',
        unit=>unit.fields.forEach(field=>field.form='MS'),unit=>unit.fields.forEach(field=>field.source=''),
        unit=>unit.fields.forEach(field=>field.source='[NOAUDIO]'),unit=>unit.fields.forEach(field=>field.source='[DNT] internal')]){
        const other=dialogueVariantUnit();change(other);const host=keyboardHarness(other).app;
        assert.equal(other.fields.filter(field=>host.ctClassUsesEnglish(field)).length,0);
    }
    app.gameVersion='poe1';assert.equal(app.ctClassUsesEnglish(blank,original,''),false);
});

for(const sheet of ['NPCTalkDialogueTextAudio','CharacterTextAudio'])test(sheet+' bulk review saves only blank Outdated variants and preserves exact targets',async()=>{
    const original=dialogueVariantUnit('',sheet),f=fixture(),[whitespace,unmarked,missingOnly]=original.fields.filter(field=>field.kind==='form' && !field.target);
    whitespace.target=' \t\r\n';unmarked.outdated=false;
    Object.assign(missingOnly,{outdated:false,required:true,originalMissing:true});
    await f.store.import(scope,{units:[original],assets:[asset]});
    const {app,mixin}=keyboardHarness(original);app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    app.ctFlushDraft=mixin.methods.ctFlushDraft.bind(app);
    const group=app.ctFieldGroups[0],blanks=original.fields.filter(field=>field.kind==='form' && field.outdated && !field.target.trim()),
        translated=app.ctPopulatedVariants(group),values=clone(app.ctValues);
    assert.deepEqual(Array.from(app.ctBlankVariantsToReview(group)),blanks);
    let checkpoints=0;app.ctQueueDraft=()=>{checkpoints++;};
    assert.equal(app.ctReviewBlankVariants(group),true);assert.equal(checkpoints,1);assert.equal(app.ctDraftDirty,true);
    assert.deepEqual(Object.keys(app.ctReviewed),blanks.map(field=>field.id));assert.deepEqual(app.ctValues,values);
    assert.equal(app.ctBlankVariantsToReview(group).length,0);assert.equal(app.ctReviewBlankVariants(group),false);
    for(const field of blanks)assert.equal(app.ctReviewed[field.id],S.sourceHash(field.source));
    for(const field of translated)assert.equal(app.ctReviewed[field.id],undefined);
    assert.equal(app.ctStatus().outdated,true);assert.equal(Object.keys(await f.store.getSaved(scope)).length,0);
    assert.equal((await f.store.listHistory(scope,original.id)).length,0,'bulk review does not save or upload');
    assert.equal(await app.ctFlushDraft(),true);const draft=await f.store.getDraft(scope,original.id);
    assert.deepEqual(draft.values,values);assert.deepEqual(draft.reviewed,clone(app.ctReviewed));
    assert.equal(await app.ctSave(),true);const saved=(await f.store.getSaved(scope))[original.id];
    assert.deepEqual(saved.values,values);assert.equal(app.ctStatus().outdated,true);
    for(const field of blanks)assert.equal(app.ctStatus().fields[field.id].outdated,false);
    for(const field of translated)assert.equal(app.ctStatus().fields[field.id].outdated,true);
    assert.equal(app.ctStatus().fields[missingOnly.id].missing,true);
    const fresh=keyboardHarness(original,{ctSaved:{[original.id]:saved}}).app;
    assert.equal(fresh.ctBlankVariantsToReview(fresh.ctFieldGroups[0]).length,0,'saved reviews survive reopening');
    for(const field of [original.fields[0],...translated])app.ctMarkReviewed(field);
    assert.equal(await app.ctSave(),true);assert.equal(app.ctStatus().outdated,false);
    const current=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id);
    assert.deepEqual(history[0].after.reviewed,current.reviewed);assert.deepEqual(current.values,values);
    assert.equal(current.values[whitespace.id],' \t\r\n');
    assert.equal(S.statusFor({...original,fields:original.fields.map(field=>({...field,source:'Changed English'}))},current).outdated,true,'review cannot approve a later source');
});

for(const sheet of ['CharacterTextAudio','OtherClassVariantSheet'])test(sheet+' can save a new base draft and complete blank class cells together',async()=>{
    const original=dialogueVariantUnit('',sheet),[base,blank,otherBlank]=original.fields,f=fixture();
    for(const field of [blank,otherBlank])Object.assign(field,{required:true,originalMissing:true,outdated:false});
    blank.target=' \t';
    await f.store.import(scope,{units:[original],assets:[asset]});
    const {app,mixin}=keyboardHarness(original,{ctPolicy:{clientTextBaseVariant:S.BASE_VARIANT_PROTOCOL}});
    app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctFlushDraft=mixin.methods.ctFlushDraft.bind(app);
    const group=app.ctFieldGroups[0];
    assert.deepEqual(Array.from(app.ctBaseVariantCandidates(group)),[blank,otherBlank]);
    assert.match(app.ctBaseVariantActionReason(group,[blank,otherBlank]),/Complete the base translation/);
    assert.equal(await app.ctChooseBaseVariants(group),false);
    app.ctValues[base.id]='New base [Keyword] {0}';app.ctEdited(base);
    assert.equal(app.ctBaseVariantActionReason(group,[blank,otherBlank]),'');
    assert.deepEqual(await f.store.getSaved(scope),{});
    assert.equal(await app.ctChooseBaseVariants(group),true);
    const saved=(await f.store.getSaved(scope))[original.id],approval=saved.englishIntent[blank.id];
    assert.equal(saved.values[base.id],'New base [Keyword] {0}');assert.equal(saved.values[blank.id],' \t');assert.equal(saved.values[otherBlank.id],'');
    assert.equal(approval.reason,S.BASE_VARIANT_REASON);
    assert.equal(app.ctFieldStatus(blank).missing,false);assert.equal(app.ctFieldStatus(blank).baseVariant,true);assert.equal(app.ctUsesEnglish(blank),false);
    assert.equal(app.ctClassFallback(blank).label,'Use base translation');
    assert.equal(app.ctFieldStatus(app.ctPopulatedVariants(group)[0]).outdated,true,'populated class translations keep their own review');
    assert.equal(S.fillFor(blank,saved.values[blank.id],saved,app.ctFieldStatus(blank)),'D9D9D9');
    assert.equal(S.statusFor(original,{...saved,values:{...saved.values,[base.id]:''}}).fields[blank.id].missing,true);
    assert.equal((await f.store.getOutbox(scope))[0].englishEligibility.fields[blank.id].eligible,true);
    assert.equal(await app.ctChooseBaseVariants(group,true),true);
    assert.equal(app.ctFieldStatus(blank).missing,true);
    assert.equal((await f.store.getSaved(scope))[original.id].values[blank.id],' \t');
});

test('bulk dialogue review fences stale groups and blocks conflicts, pending saves, history and MTL without partial review',()=>{
    for(const block of [app=>app.ctBusy=true,app=>app.ctBrowseBusy=true,app=>app.ctHistoryViewer={},app=>app._ctSaveJob={},
        app=>app.ctRecoveryBusy=true,app=>app.ctChoices=[{fieldId:app.ctCurrentUnit.fields[1].id}],
        app=>app.ctSaved={[app.ctSelection]:{syncRecovery:{state:'rejected'}}},
        app=>app.ctMtlBusy=field=>field===app.ctCurrentUnit.fields[2],app=>app.ctMtlCandidate=field=>field===app.ctCurrentUnit.fields[2]]){
        const {app}=keyboardHarness(dialogueVariantUnit()),group=app.ctFieldGroups[0];block(app);
        assert.equal(app.ctReviewBlankVariants(group),false);assert.deepEqual(app.ctReviewed,{});assert.equal(app.ctDraftDirty,false);
    }
    const {app}=keyboardHarness(dialogueVariantUnit()),old=app.ctFieldGroups[0];
    app._ctUnitIndex.set(app.ctSelection,clone(app.ctCurrentUnit));assert.equal(app.ctReviewBlankVariants(old),false);assert.deepEqual(app.ctReviewed,{});
    const group=app.ctFieldGroups[0],blank=app.ctBlankVariantsToReview(group)[0];blank.required=true;
    assert.equal(app.ctReviewBlankVariants(group),true);
    assert.equal(S.statusFor(app.ctCurrentUnit,{values:app.ctValues,reviewed:app.ctReviewed}).fields[blank.id].missing,true,'reviewing a blank does not erase separately required translation workload');
});

for(const sheet of ['NPCTextAudio','NPCTalkDialogueTextAudio'])for(const required of [false,true])test(sheet+' committed generic dialogue covers '+(required?'Missing':'optional')+' blank overrides without approving populated variants; draft generic edits only change presentation',async()=>{
    const original=dialogueVariantUnit('Generic [Keyword] {0}',sheet);
    for(const field of original.fields.filter(field=>field.kind==='form'&&!field.target)){field.required=required;field.originalMissing=required;}
    const f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app}=keyboardHarness(original);app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    const group=app.ctFieldGroups[0],blank=original.fields.find(field=>field.kind==='form'&&!field.target),generic=original.fields[0],
        populated=app.ctPopulatedVariants(group),before=clone(original);
    assert.equal(app.ctClassFallback(blank).label,'Use generic');assert.equal(app.ctClassVariantCounts(group),'2 translated · 10 use generic');
    assert.equal(app.ctFieldController(blank).field.placeholder,'-- Use generic --');assert.equal(app.ctPreviewValue(blank),generic.target);
    assert.equal(app.ctBlankVariantsToReview(group).length,0);assert.equal(app.ctGenericVariantsToSave(group).length,0);
    assert.equal(app.ctStatus().fields[blank.id].outdated,false,'committed workbook defaults cover blank variants before any Save');
    assert.equal(app.ctStatus().missing,false);assert.equal(app.ctStatus().saved,false);
    app.ctMarkReviewed(generic);assert.equal(await app.ctSave(),true);
    assert.equal(app.ctStatus().fields[blank.id].outdated,false);assert.equal(app.ctStatus().fields[blank.id].generic,true);
    assert.equal(app.ctStatus().missing,false);assert.equal(app.ctFieldStatus(blank).missing,false);
    assert.equal(app.ctStatus().outdated,true);assert.equal(app.ctGenericVariantsToSave(group).length,0);
    for(const field of populated)assert.equal(app.ctStatus().fields[field.id].outdated,true);
    for(const field of populated)app.ctMarkReviewed(field);
    assert.equal(await app.ctSave(),true);assert.equal(app.ctRowStatusClasses(original).hasChanges,true);
    assert.equal(app.ctStatusLabel(original),'Saved');assert.equal(app.ctCounts.missing,0);
    const saved=(await f.store.getSaved(scope))[original.id];
    assert.deepEqual(Object.keys(saved.reviewed).sort(),[generic,...populated].map(field=>field.id).sort());
    assert.equal(app.ctListTargetParts(original).find(part=>part.english).text,'-- Use generic -- (10 class variants)');
    app.ctValues[generic.id]='';assert.equal(app.ctClassFallback(blank).label,'Use English');
    assert.equal(app.ctStatus().fields[blank.id].outdated,false,'clearing a draft does not rewrite committed completion');
    app.ctDraftDirty=true;assert.equal(await app.ctSave(),true);assert.equal(app.ctStatus().fields[blank.id].outdated,true);
    assert.equal(app.ctStatus().fields[blank.id].missing,required);
    app.ctValues[generic.id]='A new generic draft';assert.equal(app.ctPreviewValue(blank),'A new generic draft');
    assert.equal(app.ctStatus().fields[blank.id].outdated,true,'typing a generic draft cannot clear review');assert.deepEqual(original,before);
});

test('reopening imported and historical saved dialogue resolves generic blanks without writing saves, drafts, history or outbox',async()=>{
    for(const sourceState of ['original','saved','source-only','sparse-saved']){
        const original=dialogueVariantUnit('Existing workbook translation');
        original.fields=original.fields.filter(field=>field.kind==='text' || !field.target.trim());
        original.fields[0].outdated=false;
        for(const field of original.fields.slice(1)){field.required=true;field.originalMissing=true;}
        const f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
        const values=S.valuesFor(original);
        if(sourceState!=='original'){
            const id=Store.scopeKey(scope),key=JSON.stringify([id,original.id]);
            f.tables.get(Store.stores.saved).set(key,{key,scope:id,value:{unitId:original.id,revision:7,saved:sourceState!=='source-only',
                values:sourceState==='sparse-saved'?{}:values,reviewed:{},...(sourceState==='source-only'?{provenance:{sourceOnly:true}}:{})}});
        }
        const before=JSON.stringify([...f.tables].map(([name,rows])=>[name,[...rows]])),saved=await f.store.getSaved(scope),
            fresh=keyboardHarness((await f.store.getUnits(scope))[0],{ctSaved:saved}).app;
        assert.equal(fresh.ctStatus().missing,false,sourceState);assert.equal(fresh.ctStatus().outdated,false,sourceState);
        assert.equal(fresh.ctStatus().saved,['saved','sparse-saved'].includes(sourceState));assert.equal(fresh.ctNeedsAttention(original),false);
        assert.equal(fresh.ctCounts.missing,0);assert.equal(fresh.ctCounts.outdated,0);
        assert.equal(fresh.ctGenericVariantsToSave(fresh.ctFieldGroups[0]).length,0);
        assert.equal(JSON.stringify([...f.tables].map(([name,rows])=>[name,[...rows]])),before,sourceState+' is a derived read');
    }
});

for(const sheet of ['NPCTextAudio','NPCTalkDialogueTextAudio'])test(sheet+' Gender dialogue fallbacks require every generic form and preview each form separately without choosing a gender',()=>{
    const original=dialogueVariantUnit('',sheet);original.role='gender';original.sheet+='_Gender';original.id=JSON.stringify([original.role,original.sheet,original.recordId]);
    const base=original.fields[0];original.fields=[...['MS','FS','NS','MP','FP','NP'].map((form,index)=>({...base,id:JSON.stringify(['Text',form]),kind:'form',group:'Text',form,
        target:form==='NS'?'NONEXISTENT':'Generic '+form,required:true,originalMissing:false,targetCell:'GEN'+index})),...original.fields.slice(1)];
    const {app,mixin}=keyboardHarness(original),blank=original.fields.find(field=>field.form==='StrFour');app.ctFocusedField=blank.id;
    app.buildGamePreviewSegments=text=>({segments:[{text}],keysOrder:[]});
    assert.equal(app.ctClassFallback(blank).kind,'generic');assert.equal(app.ctPreviewValue(blank),'','multiple defaults never collapse to an arbitrary generic');
    let variants=mixin.computed.ctGamePreviewVariants.call(app);
    assert.deepEqual(Array.from(variants,variant=>variant.label),['MS · Generic','FS · Generic','MP · Generic','FP · Generic','NP · Generic']);
    assert.equal(variants[1].segments[0].text,'Generic FS');
    const saved={values:clone(app.ctValues),reviewed:{}};app.ctSaved={[original.id]:saved};
    assert.equal(app.ctStatus().fields[blank.id].outdated,false);
    app.ctValues[original.fields[1].id]='';assert.equal(app.ctClassFallback(blank).kind,'mixed');
    assert.equal(app.ctFieldController(blank).field.placeholder,'-- Use generic / English --');
    variants=mixin.computed.ctGamePreviewVariants.call(app);assert.equal(variants[1].label,'FS · English');assert.equal(variants[1].segments[0].text,base.source);
    assert.equal(app.ctStatus().fields[blank.id].outdated,false,'draft changes are display only');
    app.ctSaved={[original.id]:{values:clone(app.ctValues),reviewed:{}}};assert.equal(app.ctStatus().fields[blank.id].outdated,true,'one saved missing generic restores blank review');
});

test('a regular translation and class variants share one English group without merging unrelated source fields',()=>{
    const original=classVariantUnit(),base=original.fields[0];
    original.role='normal';original.id=JSON.stringify(['normal','NPCTextAudio',original.recordId]);original.sheet='NPCTextAudio';
    original.fields=[{...base,id:JSON.stringify(['Text',null]),kind:'text',form:undefined,group:undefined,targetCell:'D2'},
        ...original.fields.filter(field=>CLASS_VARIANT_FORMS.includes(field.form))];
    const unrelated={...original.fields[0],id:JSON.stringify(['Other Text',null]),name:'Other Text',sourceCell:'AA2',targetCell:'AB2'};
    original.fields.push(unrelated);const snapshot=clone(original),{app}=keyboardHarness(original);
    const groups=app.ctFieldGroups,group=groups[0];
    assert.equal(groups.length,2,'only targets belonging to the same worksheet source share a section');
    assert.equal(group.key,'Text');assert.equal(group.forms,true);
    assert.equal(group.fields[0],original.fields[0]);assert.equal(group.fields.length,13);
    assert.equal(app.ctGroupSources(group).length,1);assert.equal(app.ctGroupSources(group)[0].text,base.source);
    assert.deepEqual(Array.from(app.ctClassFields(group),field=>field.form),CLASS_VARIANT_FORMS);
    assert.equal(app.ctDefaultForms(group).length,0,'class variants do not create Gender forms');
    app.ctInitializeVariants();
    assert.ok(app.ctDisplayedFields().includes(original.fields[0]),'the regular translation stays visible beside the selected class variant');
    assert.equal(app.ctSelectVariant(group,app.ctClassFields(group)[1].id,{focus:false}),true);
    assert.ok(app.ctDisplayedFields().includes(original.fields[0]));
    assert.equal(groups[1].fields[0],unrelated);assert.deepEqual(original,snapshot,'grouping never rewrites workbook fields or values');
});

test('Gender defaults and class variants retain their existing group and every worksheet target',()=>{
    const original=classVariantUnit(),snapshot=clone(original),{app}=keyboardHarness(original),groups=app.ctFieldGroups;
    assert.equal(groups.length,1);assert.equal(groups[0].key,'Text');assert.equal(groups[0].forms,true);
    assert.deepEqual(Array.from(app.ctDefaultForms(groups[0]),field=>field.form),['MS','FS']);
    assert.equal(app.ctGroupSources(groups[0]).length,1);assert.equal(groups[0].fields.length,14);
    assert.deepEqual(original,snapshot);
});

function characterNameUnit(form,source,options={}){
    const role=options.role || 'normal',sheet=options.sheet || 'Characters',attribute=form.replace(/Fourb?$/,''),
        recordId=options.recordId || 'Metadata/Characters/'+attribute+'/'+form,
        original=namedUnit(recordId,source,'Localized class text');
    original.role=role;original.sheet=sheet;original.recordId=recordId;original.id=JSON.stringify([role,sheet,recordId]);
    original.fields=[{...original.fields[0],id:JSON.stringify(['Name',role==='gender'?'MS':null]),name:'Name',
        kind:role==='gender'?'form':'text',form:role==='gender'?'MS':undefined,group:'Name',source}];
    return original;
}

test('class variant names default to English Characters Name source and preserve every raw worksheet identity',()=>{
    const original=classVariantUnit(),ranger=characterNameUnit('DexFour','Ranger'),huntress=characterNameUnit('DexFourb','Huntress'),
        {app}=keyboardHarness(original,{ctUnits:[original,ranger,huntress]});app.ctInitializeVariants();
    const group=app.ctFieldGroups[0],dex=group.fields.find(field=>field.form==='DexFour'),dexb=group.fields.find(field=>field.form==='DexFourb');
    assert.notEqual(app.mapClientTextClassNames,false,'an absent legacy setting keeps class name mapping enabled');
    assert.equal(app.ctClassVariantName(dex),'Ranger');assert.equal(app.ctClassVariantName(dexb),'Huntress');
    assert.equal(app.ctClassVariantLabel(dex),'Ranger (DexFour)');assert.equal(app.ctVariantLabel(dex),'Ranger (DexFour) (Use generic)');
    assert.equal(app.ctVariantLabel(dexb),'Huntress (DexFourb)');
    assert.equal(app.ctHistoryFieldLabel(dex),'Text · Ranger (DexFour)');
    assert.equal(app.ctHistoryFieldLabel(dexb),'Text · Huntress (DexFourb)');
    assert.equal(app.ctFieldController(dex).field.dataAttrs['aria-label'],'Text Ranger (DexFour)');
    assert.equal(app.ctScanIssueLocation({fieldName:'Text',form:'DexFour',line:0}),'Text · Ranger (DexFour) · line 1');
    assert.ok(app.ctGroupSources(group)[0].names.includes('Ranger (DexFour)'));
    assert.notEqual(dex.id,dexb.id);assert.equal(app.ctSelectVariant(group,dex.id,{focus:false}),true);
    assert.equal(app.ctSelectedVariant(group),dex);assert.equal(app.ctSelectVariant(group,dexb.id,{focus:false}),true);
    assert.equal(app.ctSelectedVariant(group),dexb,'mapped names never coalesce Four and Fourb worksheet fields');
});

test('partial workbook class controls share exact Character labels without changing raw forms or filter artwork',()=>{
    const original=classVariantUnit(),{app,window}=keyboardHarness(original),catalog=require('../public/clientTextPortraitCatalog.js').games.poe2;
    original.metadata={'Character Filter':'Metadata/Characters/Int/IntFour, Metadata/Characters/Int/IntFourb'};
    const before=clone({original,values:app.ctValues});
    for(const [path,[,name]]of Object.entries(catalog.characters)){
        const form=path.split('/').at(-1),field=original.fields.find(field=>field.form===form);
        assert.equal(app.ctClassVariantName(field),name);assert.equal(app.ctClassVariantLabel(field),name+' ('+form+')');
        assert.equal(window.ClientTextIdentities.characterForm(form,'poe2').label,window.ClientTextIdentities.reference(path,'poe2').label);
    }
    assert.match(app.ctReferenceMetadata()[0].display,/Witch, Sorceress/);
    assert.deepEqual(require('../public/clientTextPortraits.js').createResolver({game:'poe2'})(original),[],'class filters do not add portraits');
    app.ctUnits=[original,characterNameUnit('IntFourb','Workbook Sorceress')];
    assert.equal(app.ctClassVariantName(original.fields.find(field=>field.form==='IntFourb')),'Workbook Sorceress','immutable workbook name stays primary over the static short-ID fallback');
    app.ctWorkspace={scope:{...scope,game:'poe1'}};
    assert.equal(app.ctClassVariantName(original.fields.find(field=>field.form==='IntFour')),'IntFour','no cross-game class fallback');
    assert.equal(app.ctClassVariantName({kind:'form',form:'IntFourFuture'}),'IntFourFuture');
    assert.equal(app.ctClassVariantName({kind:'form',form:'Metadata/Characters/Int/IntFour'}),'Metadata/Characters/Int/IntFour','unknown worksheet form identities stay raw');
    const identities=window.ClientTextIdentities;window.ClientTextIdentities={reference:identities.reference};app.ctUnits=[original];app.ctWorkspace={scope};
    assert.equal(app.ctClassVariantName(original.fields.find(field=>field.form==='IntFourb')),'IntFourb','an unavailable new helper retains the existing raw label');
    window.ClientTextIdentities=identities;
    app.ctWorkspace={scope};app.mapClientTextClassNames=false;
    assert.equal(app.ctClassVariantName(original.fields.find(field=>field.form==='IntFourb')),'IntFourb');
    assert.deepEqual(clone({original,values:app.ctValues}),before);
});

test('class name display setting toggles without changing immutable originals, saved values, drafts, diagnostics or selection',()=>{
    const original=classVariantUnit(),ranger=characterNameUnit('DexFour','Ranger'),units=[original,ranger],snapshot=clone(units),
        {app,inputFor}=keyboardHarness(original,{ctUnits:units,mapClientTextClassNames:true});app.ctInitializeVariants();
    const group=app.ctFieldGroups[0],dex=group.fields.find(field=>field.form==='DexFour');app.ctSelectVariant(group,dex.id,{focus:false});
    app.ctValues[dex.id]='Draft @ raw\\n\nvalue';app.ctDraftDirty=true;
    app.ctSaved={[original.id]:{values:{[dex.id]:'Committed raw text'},revision:4},[ranger.id]:{values:{[ranger.fields[0].id]:'Edited class label'},revision:3}};
    app.ctDiagnostics={[original.id]:[{fieldId:dex.id,severity:'warning',message:'Preserved finding'}]};
    const input=inputFor(original,dex);input.focus();input.setSelectionRange(3,8,'backward');
    const saved=app.ctSaved,values=app.ctValues,diagnostics=app.ctDiagnostics,selections=app.ctVariantSelections,
        before=clone({saved,values,diagnostics,selections,focused:app.ctFocusedField,selected:app.ctSelection,dirty:app.ctDraftDirty});
    assert.equal(app.ctVariantLabel(dex),'Ranger (DexFour) · Warning');
    app.mapClientTextClassNames=false;assert.equal(app.ctClassVariantName(dex),'DexFour');
    assert.equal(app.ctVariantLabel(dex),'DexFour · Warning');assert.equal(app.ctHistoryFieldLabel(dex),'Text · DexFour');
    assert.equal(app.ctFieldController(dex).field.dataAttrs['aria-label'],'Text DexFour');
    app.mapClientTextClassNames=true;assert.equal(app.ctVariantLabel(dex),'Ranger (DexFour) · Warning');
    assert.deepEqual(units,snapshot);assert.equal(app.ctSaved,saved);assert.equal(app.ctValues,values);
    assert.equal(app.ctDiagnostics,diagnostics);assert.equal(app.ctVariantSelections,selections);
    assert.deepEqual(clone({saved:app.ctSaved,values:app.ctValues,diagnostics:app.ctDiagnostics,selections:app.ctVariantSelections,
        focused:app.ctFocusedField,selected:app.ctSelection,dirty:app.ctDraftDirty}),before);
    assert.deepEqual({start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection},{start:3,end:8,direction:'backward'});
});

test('class name mapping safely falls back for unavailable, blank and unrelated Characters records',()=>{
    const original=classVariantUnit(),dex=original.fields.find(field=>field.form==='DexFour'),blank=characterNameUnit('DexFour',' \t\n'),
        otherSheet=characterNameUnit('DexFour','Wrong sheet',{sheet:'CharacterNames'}),
        otherPath=characterNameUnit('DexFour','Wrong metadata',{recordId:'Metadata/Other/DexFour'}),
        {app}=keyboardHarness(original,{ctUnits:[original,blank,otherSheet,otherPath]});
    assert.equal(app.ctClassVariantName(dex),'Ranger');assert.equal(app.ctClassVariantLabel(dex),'Ranger (DexFour)');
    const wrongField=characterNameUnit('DexFour','Wrong field');wrongField.fields[0].name='Description';
    app.ctUnits=[original,otherSheet,otherPath,wrongField];assert.equal(app.ctClassVariantName(dex),'Ranger');
    app.ctUnits=[original,characterNameUnit('DexFour','Wrong attribute',{recordId:'Metadata/Characters/Int/DexFour'})];
    assert.equal(app.ctClassVariantName(dex),'Ranger');
    app.ctUnits=[original,characterNameUnit('DexFour','NONEXISTENT')];assert.equal(app.ctClassVariantName(dex),'Ranger');
    const duplicate=characterNameUnit('DexFour','Duplicate field');duplicate.fields.push({...duplicate.fields[0],source:'Other class'});
    app.ctUnits=[original,duplicate];assert.equal(app.ctClassVariantName(dex),'Ranger');
    app.ctUnits=[original];assert.equal(app.ctClassVariantName(dex),'Ranger');
    assert.equal(app.ctClassVariantName(original.fields[0]),'MS','ordinary gender forms keep their raw label');
});

test('class name mapping prefers normal Characters names and can use an explicit gender MS source',()=>{
    const original=classVariantUnit(),dex=original.fields.find(field=>field.form==='DexFour'),normal=characterNameUnit('DexFour','Ranger'),
        gender=characterNameUnit('DexFour','Gender Ranger',{role:'gender'}),{app}=keyboardHarness(original,{ctUnits:[original,gender,normal]});
    assert.equal(app.ctClassVariantName(dex),'Ranger');app.ctUnits=[original,gender];assert.equal(app.ctClassVariantName(dex),'Gender Ranger');
    app.ctUnits=[original,characterNameUnit('DexFour',''),gender];
    assert.equal(app.ctClassVariantName(dex),'Ranger','a present normal Characters row with no name cannot borrow the gender fallback');
    const feminine=characterNameUnit('DexFour','Feminine only',{role:'gender'});feminine.fields[0].form='FS';
    app.ctUnits=[original,feminine];assert.equal(app.ctClassVariantName(dex),'Ranger','static fallback does not borrow an unsupported gender form');
});

test('class name mapping rejects conflicting Characters names and rebuilds for replacement units and workspace scope',()=>{
    const original=classVariantUnit(),dex=original.fields.find(field=>field.form==='DexFour'),ranger=characterNameUnit('DexFour','Ranger'),
        conflict=characterNameUnit('DexFour','Conflicting class'),{app}=keyboardHarness(original,{ctUnits:[original,ranger,conflict]});
    assert.equal(app.ctClassVariantName(dex),'Ranger','an ambiguous workbook label uses the verified static fallback');
    app.ctUnits=[original,ranger];assert.equal(app.ctClassVariantName(dex),'Ranger');
    const units=app.ctUnits;units[1]=characterNameUnit('DexFour','Next source class');
    app.ctWorkspace={scope:{...scope,versionId:'next-version'}};
    assert.equal(app.ctClassVariantName(dex),'Next source class','a new workspace rebuilds its class lookup even when units retain their array identity');
    app.ctFence();app.ctActive=true;app.ctUnits=[original,characterNameUnit('DexFour','Reopened class')];
    assert.equal(app.ctClassVariantName(dex),'Reopened class');
});

test('class variants use one raw English group, populated tabs and always-visible defaults without changing standard forms',async()=>{
    const original=classVariantUnit(),snapshot=clone(original),{app}=keyboardHarness(original,{ctSelection:'',ctValues:{}});
    assert.equal(await app.ctSelect(original,false,{focus:false}),true);const group=app.ctFieldGroups[0];
    assert.equal(app.ctGroupSources(group).length,1);assert.equal(app.ctGroupSources(group)[0].text,original.fields[0].source);
    assert.deepEqual(Array.from(app.ctClassFields(group),field=>field.form),CLASS_VARIANT_FORMS);
    assert.deepEqual(Array.from(app.ctDefaultForms(group),field=>field.form),['MS','FS']);
    assert.deepEqual(Array.from(app.ctPopulatedVariants(group),field=>field.form),['StrFourb','DexFourb']);
    assert.equal(app.ctSelectedVariant(group).form,'StrFourb');assert.equal(app.ctFocusedField,original.fields[0].id);
    assert.equal(app.ctVariantsOpen(group),false);
    assert.deepEqual(Array.from(app.ctTargetInputs(),input=>input.dataset.ctTarget),[original.fields[0].id,original.fields[1].id]);
    app.ctToggleVariants(group);
    assert.deepEqual(Array.from(app.ctTargetInputs(),input=>input.dataset.ctTarget),[original.fields[0].id,original.fields[1].id,app.ctSelectedVariant(group).id]);
    app.ctSelectVariant(group,app.ctSelectedVariant(group).id,{focus:false});app.ctToggleVariants(group);
    assert.equal(app.ctVariantsOpen(group),false);assert.equal(app.ctFocusedField,original.fields[0].id);
    assert.equal(app.ctDraftDirty,false);assert.deepEqual(original,snapshot);
    const standard=keyboardHarness();
    assert.equal(standard.app.ctDisplayedFields().length,standard.app.ctFieldsFor().length);
});

test('CharacterTextAudio list shows one variant shortcut for populated and required blank overrides',async()=>{
    const original=classVariantUnit();original.sheet='CharacterTextAudio';
    const variants=original.fields.filter(field=>CLASS_VARIANT_FORMS.includes(field.form));
    for(const field of variants)field.required=true;
    const {app,focuses}=keyboardHarness(original,{ctSelection:'',ctValues:{}}),compact={collapseVariants:true};
    const parts=app.ctListTargetParts(original,true,compact);
    assert.deepEqual(Array.from(parts.filter(part=>part.variantGroup),part=>[part.variantGroup,part.count]),[['Text',12]]);
    assert.deepEqual(Array.from(parts.filter(part=>part.field),part=>part.field.form),['MS','FS']);
    const active=variants[1];
    assert.deepEqual(Array.from(app.ctListTargetParts(original,true,{...compact,activeVariant:active.id})
        .filter(part=>part.field),part=>part.field.form),['MS','FS',active.form]);
    await app.ctOpenRowVariants(original,'Text');
    const group=app.ctFieldGroups[0];
    assert.equal(app.ctVariantsOpen(group),true);assert.equal(focuses.at(-1).fieldId,app.ctSelectedVariant(group).id);
    assert.equal(app.ctDraftDirty,false);
});

for(const opening of ['inline click','full click','row Enter','double-click'])for(const reopening of [false,true])
test(`${opening} ${reopening?'reopens':'opens'} visible defaults at the first worksheet form`,async()=>{
    const original=classVariantUnit(),snapshot=clone(original),full=opening!=='inline click',
        {app,focuses,inputFor}=keyboardHarness(original,{inlineEditor:opening!=='full click'});
    app.ctInitializeVariants(original);
    const group=app.ctFieldGroups[0],selected=app.ctSelectedVariant(group),first=original.fields[0];
    if(reopening){inputFor(original,selected).focus();app.ctInlineClosed=true;}
    else app.ctSelection='';
    if(reopening)assert.equal(app.ctDisplayedFields().includes(first),true);
    const values=app.ctValues,reviewed=app.ctReviewed,choices=app.ctChoices,saved=app.ctSaved;
    const opened=opening==='row Enter'?await app.ctRowKeydown(original,rowEvent('Enter'))
        :await app[opening==='double-click'?'ctRowDoubleClick':'ctRowClick'](original,rowEvent(''));
    assert.equal(opened,true);assert.equal(app.ctEditor,full);assert.equal(app.ctInlineClosed,false);
    assert.equal(app.ctDisplayedFields().includes(first),true);assert.equal(app.ctFocusedField,first.id);
    assert.equal(focuses.at(-1).fieldId,first.id);assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]),selected);
    assert.equal(app.ctTargetInputs()[0].dataset.ctTarget,first.id);assert.equal(app.ctDraftDirty,false);
    if(reopening){assert.equal(app.ctValues,values);assert.equal(app.ctReviewed,reviewed);assert.equal(app.ctChoices,choices);}
    assert.equal(app.ctSaved,saved);assert.deepEqual(original,snapshot);
});

test('per-ID variant selections retain exact blank choices and visible defaults across full/inline and revisit, then fence by scope',async()=>{
    const first=classVariantUnit('First'),second=classVariantUnit('Second',3),{app}=keyboardHarness(first,{ctUnits:[first,second],
        _ctUnitIndex:new Map([[first.id,first],[second.id,second]])});app.ctInitializeVariants();
    const group=app.ctFieldGroups[0],blank=group.fields.find(field=>field.form==='IntFour');
    assert.equal(app.ctSelectVariant(group,blank.id,{focus:false}),true);assert.equal(app.ctSelectedVariant(group),blank);
    assert.equal(app.ctDefaultForms(group).every(field=>app.ctDisplayedFields().includes(field)),true);
    assert.equal(await app.ctSelect(first,true,{focus:false}),true);assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]),blank);
    assert.equal(await app.ctSelect(second,false,{focus:false}),true);
    assert.equal(app.ctDefaultForms(app.ctFieldGroups[0]).every(field=>app.ctDisplayedFields().includes(field)),true);
    assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]).form,'StrFourb');
    assert.equal(await app.ctSelect(first,false,{focus:false}),true);assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]),blank);
    assert.equal(app.ctDefaultForms(app.ctFieldGroups[0]).every(field=>app.ctDisplayedFields().includes(field)),true);app.ctValues[blank.id]='\tcustom@literal\\n\n';app.ctValues[blank.id]='';
    assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]),blank,'clearing the selected cell never silently changes its variant');
    const obsolete=app.ctFieldGroups[0];app.ctFence();assert.equal(Object.keys(app.ctVariantSelections).length,0);
    assert.equal(Object.keys(app.ctOpenVariantGroups).length,0);
    assert.equal(app.ctSelectVariant(obsolete,blank.id),false);
});

test('hidden blank variants expose committed workload, missing/outdated facts and manual diagnostics through picker labels and summaries',()=>{
    const {app}=keyboardHarness(classVariantUnit());app.ctInitializeVariants();const group=app.ctFieldGroups[0],
        missing=group.fields.find(field=>field.form==='IntFourb'),optional=group.fields.find(field=>field.form==='IntFour'),
        outdated=group.fields.find(field=>field.form==='StrFourb');
    app.ctDiagnostics={[app.ctSelection]:[{fieldId:optional.id,severity:'warning',message:'Preserved manual finding'}]};
    assert.equal(app.ctVariantLabel(missing),'Sorceress (IntFourb) (Use generic)');
    assert.equal(app.ctVariantLabel(optional),'Witch (IntFour) (Use generic) · Warning');assert.equal(app.ctVariantFacts(optional).missing,false);
    assert.equal(app.ctVariantLabel(outdated),'Warrior (StrFourb) · Outdated');
    assert.equal(app.ctVariantSummary(app.ctClassFields(group)),'2 Workload · 1 Outdated · 1 Warning');
    const diagnostics=app.ctDiagnostics;app.ctSelectVariant(group,optional.id,{focus:false});
    assert.equal(app.ctDiagnostics,diagnostics,'display changes do not rerun or clear completed diagnostics');
    app.ctFocusSource(group,app.ctGroupSources(group)[0]);
    assert.equal(app.ctPreviewField,optional,'English focus preserves the current class variant');
    app.ctFocusedField=group.fields[0].id;app.ctFocusSource(group,app.ctGroupSources(group)[0]);
    assert.equal(app.ctPreviewField,group.fields[0],'English focus preserves the current visible default form');
});

test('class-field translation choices identify the exact form instead of repeating only the English heading',()=>{
    const {app,window}=keyboardHarness(classVariantUnit()),group=app.ctFieldGroups[0],str=group.fields.find(field=>field.form==='StrFourb'),
        dex=group.fields.find(field=>field.form==='DexFourb');
    assert.equal(app.ctHistoryFieldLabel(str),'Text · Warrior (StrFourb)');assert.equal(app.ctHistoryFieldLabel(dex),'Text · Huntress (DexFourb)');
    assert.match(window.ClientTextUI.fieldsComponent.template,/Translation choice · \{\{ host\.ctHistoryFieldLabel\(/);
});

for(const full of [false,true])test(`class variant ${full?'full':'inline'} Tab reveals every worksheet field in order and never focuses a hidden target`,async()=>{
    const original=classVariantUnit(),{app,inputFor,event,focuses}=keyboardHarness(original,{ctEditor:full});app.ctInitializeVariants();
    const group=app.ctFieldGroups[0],firstClass=app.ctClassFields(group)[0];let saves=0;app.ctSaveAndNavigate=()=>saves++;
    app.ctSelectVariant(group,firstClass.id,{focus:false});inputFor(original,firstClass).focus();
    const back=event(firstClass,'Tab',{shiftKey:true});await app.ctTargetKeydown(firstClass,back);
    assert.equal(app.ctDisplayedFields().includes(original.fields[1]),true);assert.equal(focuses.at(-1).fieldId,original.fields[1].id);
    for(let index=1;index<original.fields.length-1;index++){
        const field=original.fields[index],next=original.fields[index+1];inputFor(original,field).focus();
        const key=event(field,'Tab');await app.ctTargetKeydown(field,key);assert.equal(key.defaultPrevented,true);
        assert.equal(focuses.at(-1).fieldId,next.id);assert.equal(app.ctDisplayedFields().includes(next),true);
        assert.equal(app.ctTargetInputs().includes(inputFor(original,next)),true);
        if(CLASS_VARIANT_FORMS.includes(next.form))assert.equal(app.ctSelectedVariant(group),next);
    }
    const hidden=firstClass,key=event(hidden,'Tab'),count=focuses.length;app.ctTargetKeydown(hidden,key);
    assert.equal(key.defaultPrevented,undefined);assert.equal(focuses.length,count,'an obsolete hidden input cannot navigate the current editor');
    assert.equal(saves,0);assert.equal(app.ctSelection,original.id);
});

test('delayed hidden-variant focus is fenced by scope, unit, selection run, overlay and newer focus',async()=>{
    for(const changed of ['account','group','unit','run','overlay','focus']){
        const original=classVariantUnit(),{app,window,inputFor,focuses}=keyboardHarness(original);app.ctInitializeVariants();
        const callbacks=[];app.$nextTick=callback=>{callbacks.push(callback);return Promise.resolve();};
        const group=app.ctFieldGroups[0],field=app.ctClassFields(group)[0],source=inputFor(original,app.ctSelectedVariant(group));source.focus();
        assert.equal(app.ctSelectVariant(group,field.id),true);const before=focuses.length;
        if(changed==='account')app.ctWorkspace={scope:{...scope,accountId:'other'}};
        if(changed==='group')app.ctWorkspace={scope:{...scope,groupId:'other'}};
        if(changed==='unit'){const next=classVariantUnit();app._ctUnitIndex=new Map([[next.id,next]]);}
        if(changed==='run')app._ctSelectRun={};if(changed==='overlay')app.cloudHistoryVisible=true;
        if(changed==='focus')window.document.activeElement={dataset:{},focus(){}};
        for(const callback of callbacks)callback?.();assert.equal(focuses.length,before,changed);
    }
});

test('class variant inline/full handoff keeps the selected raw field and exact caret while hidden values save atomically',async()=>{
    const original=classVariantUnit(),f=fixture();await f.store.import(scope,{units:[original],assets:[{...asset,role:'gender'}]});
    const {app,inputFor,event,focuses}=keyboardHarness(original);app._ctStore=f.store;app.ctInitializeVariants();app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    const group=app.ctFieldGroups[0],selected=group.fields.find(field=>field.form==='DexFourb'),hidden=group.fields.find(field=>field.form==='IntFour');
    app.ctSelectVariant(group,selected.id,{focus:false});app.ctValues[selected.id]='raw@literal\\n\n[Keyword] {0}';
    app.ctValues[hidden.id]='hidden@literal\\n\n[Keyword] {0}';app.ctDraftDirty=true;
    const input=inputFor(original,selected);input.focus();input.setSelectionRange(2,6,'backward');
    await app.ctTargetKeydown(selected,event(selected,'Enter',{ctrlKey:true}));assert.equal(app.ctEditor,true);
    assert.equal(app.ctSelectedVariant(app.ctFieldGroups[0]),selected);assert.equal(focuses.at(-1).fieldId,selected.id);
    assert.equal(await app.ctCloseEditor(),true);assert.equal(app.ctEditor,false);assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,6);
    assert.equal(await app.ctSave(),true);const saved=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id);
    assert.equal(saved.values[selected.id],'raw@literal\\n\n[Keyword] {0}');assert.equal(saved.values[hidden.id],'hidden@literal\\n\n[Keyword] {0}');
    assert.equal(Object.keys(saved.values).length,14);assert.deepEqual(history.at(-1).after.values,saved.values);
    assert.equal((await f.store.getUnit(scope,original.id)).fields.find(field=>field.id===hidden.id).target,'');
});

test('selected class variants keep the existing keyword/variable completion, NONEXISTENT and preview context',async()=>{
    const {app,inputFor,event}=keyboardHarness(classVariantUnit());app.ctInitializeVariants();
    const group=app.ctFieldGroups[0],field=group.fields.find(field=>field.form==='IntFour');app.ctSelectVariant(group,field.id,{focus:false});
    const input=inputFor(app.ctCurrentUnit,field);input.focus();app.ctQueueDraft=()=>{};
    app.ctValues[field.id]='@literal\\n\n[';input.setSelectionRange(app.ctValues[field.id].length,app.ctValues[field.id].length);
    assert.equal(app.ctSuggest(field,{target:input}),true);app.ctTargetKeydown(field,event(field,'Tab'));
    assert.equal(app.ctValues[field.id],'@literal\\n\n[Keyword]');assert.equal(app.ctPreviewField,field);
    assert.equal(app.ctReviewed[field.id],S.sourceHash(field.source));
    app.ctValues[field.id]='NON';input.setSelectionRange(3,3);app.ctTargetKeydown(field,event(field,'Tab'));
    assert.equal(app.ctValues[field.id],'NONEXISTENT');assert.equal(app.ctSelectedVariant(group),field);
    assert.equal(app.ctPreviewField,field);assert.equal(app.ctDraftDirty,true);
});
test('Gender suggestions retain exact originals and opening inline/full editors never normalizes arbitrary metadata',async()=>{
    for(const value of ['-', ' ', '  custom\tvalue  ', 'NONEXISTENT', ' first\r\nsecond\n '])for(const full of [false,true]){
        const original=worksheetUnit('RawGender'),gender=original.fields.find(field=>field.kind==='gender');gender.target=value;
        const snapshot=clone(original),{app,inputFor}=keyboardHarness(original,{ctSelection:'',ctValues:{}});
        assert.equal(await app.ctSelect(original,full),true);assert.equal(app.ctValues[gender.id],value);assert.equal(inputFor(original,gender).value,value);
        const suggestions=Array.from(app.ctGenderSuggestions(gender));assert.deepEqual(suggestions.slice(0,6),['M','F','N','MP','FP','NP']);
        assert.equal(suggestions.includes(value),!/[\r\n]/.test(value),'Native datalist offers one-line original metadata without trimming it');
        assert.equal(app.ctGenderMultiline(gender),/[\r\n]/.test(value));
        assert.equal(inputFor(original,gender).tagName,/[\r\n]/.test(value)?'TEXTAREA':'INPUT');
        if(value===' ')assert.equal(app.ctGenderSuggestionLabel(value,gender),'Original value (1 space)');
        assert.deepEqual(original,snapshot);assert.equal(app.ctDraftDirty,false,'Mount/focus creates no authored draft');
    }
});

test('editing another field saves raw Gender values through actual CT save, immutable originals and history',async()=>{
    for(const value of ['-', ' ', ' custom\t@literal\\n ', 'NONEXISTENT', ' first\r\nsecond\n ']){
        const original=worksheetUnit('SaveRawGender'),gender=original.fields.find(field=>field.kind==='gender'),prose=original.fields[0];gender.target=value;
        const f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
        const {app}=visibleFieldsHarness(original,{ctDraftDirty:true});app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
        app.ctValues[prose.id]='Authored prose';assert.equal(await app.ctSave(),true);
        const saved=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id),retained=await f.store.getUnit(scope,original.id);
        assert.equal(saved.values[gender.id],value);assert.equal(history.at(-1).after.values[gender.id],value);
        assert.equal(retained.fields.find(field=>field.kind==='gender').target,value);assert.equal(saved.values[prose.id],'Authored prose');
    }
});

test('Gender input keeps authored strings verbatim and ignores IME, stale targets and blocked scopes',()=>{
    const {app,original,inputFor}=keyboardHarness(),gender=original.fields.find(field=>field.kind==='gender'),input=inputFor(original,gender),edited=[];
    app.ctQueueDraft=()=>edited.push(app.ctValues[gender.id]);app.ctResizeField=()=>{};
    Object.defineProperty(input,'value',{value:'  custom\t@literal\\n  ',writable:true,configurable:true});
    assert.equal(app.ctGenderEdited(gender,{target:input}),true);assert.equal(app.ctValues[gender.id],input.value);assert.deepEqual(edited,[input.value]);
    input.value='NONEXISTENT';assert.equal(app.ctGenderEdited(gender,{target:input}),true);assert.equal(app.ctValues[gender.id],'NONEXISTENT');
    const accepted=app.ctValues[gender.id],drafts=edited.length;
    for(const value of [null,0,false,[],{}]){input.value=value;assert.equal(app.ctGenderEdited(gender,{target:input}),false);assert.equal(app.ctValues[gender.id],accepted);}
    input.value='Uncommitted IME';assert.equal(app.ctGenderEdited(gender,{target:input,isComposing:true}),false);
    input.composing=true;assert.equal(app.ctGenderEdited(gender,{target:input}),false);input.composing=false;
    assert.equal(app.ctGenderEdited(gender,{target:{...input,value:'Stale element'}}),false);
    app.ctBusy=true;assert.equal(app.ctGenderEdited(gender,{target:input}),false);app.ctBusy=false;
    app.cloudHistoryVisible=true;assert.equal(app.ctGenderEdited(gender,{target:input}),false);app.cloudHistoryVisible=false;
    app.ctActive=false;assert.equal(app.ctGenderEdited(gender,{target:input}),false);
    assert.equal(app.ctValues[gender.id],accepted);assert.equal(edited.length,drafts);
});

test('editable Gender input keeps worksheet Tab order and Ctrl+S saves its raw value in inline/full mode',async()=>{
    for(const full of [false,true]){
        const original=worksheetUnit('GenderKeyboard'),gender=original.fields.find(field=>field.kind==='gender');gender.target='  arbitrary value  ';
        const f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
        const {app,inputFor,event,focuses}=keyboardHarness(original,{ctEditor:full,ctDraftDirty:true,autoOpenNextFile:false});
        app._ctStore=f.store;app.ctLoadMemory=()=>{};app.ctSync=()=>{};
        const input=inputFor(original,gender);assert.equal(input.tagName,'INPUT');input.focus();
        const forward=event(gender,'Tab');await app.ctTargetKeydown(gender,forward);assert.equal(forward.defaultPrevented,true);assert.equal(focuses.at(-1).fieldId,original.fields[0].id);
        const reverse=event(original.fields[0],'Tab',{shiftKey:true});await app.ctTargetKeydown(original.fields[0],reverse);assert.equal(reverse.defaultPrevented,true);assert.equal(focuses.at(-1).fieldId,gender.id);
        for(const key of ['ArrowUp','ArrowDown']){const native=event(gender,key);app.ctTargetKeydown(gender,native);assert.equal(native.defaultPrevented,undefined,'Datalist arrows keep their native behavior');}
        const save=event(gender,'s',{ctrlKey:true,code:'KeyS'});await app.ctKey(save);assert.equal(save.defaultPrevented,true);
        const saved=(await f.store.getSaved(scope))[original.id];assert.equal(saved.values[gender.id],gender.target);assert.equal(app.ctValues[gender.id],gender.target);
    }
});

test('ordinary Gender textarea edits retain untouched raw CRLF and distinguish intentional newline replacement',()=>{
    const original=worksheetUnit('CRLFGender'),gender=original.fields.find(field=>field.kind==='gender');gender.target='head-one\r\ntwo\rthree\n ';
    const {app,inputFor}=keyboardHarness(original),input=inputFor(original,gender);app.ctQueueDraft=()=>{};app.ctResizeField=()=>{};
    Object.defineProperty(input,'value',{value:'head-one\ntwo\nthree\n X',writable:true,configurable:true});
    assert.equal(app.ctGenderEdited(gender,{target:input}),true);assert.equal(app.ctValues[gender.id],'head-one\r\ntwo\rthree\n X');
    input.value='head-one\nTWO\nthree\n X';assert.equal(app.ctGenderEdited(gender,{target:input}),true);
    assert.equal(app.ctValues[gender.id],'head-one\r\nTWO\rthree\n X','Only edited characters are replaced inside the original raw string');
    input.value='head-oneTWO\nthree\n X';assert.equal(app.ctGenderEdited(gender,{target:input}),true);
    assert.equal(app.ctValues[gender.id],'head-oneTWO\rthree\n X','Deleting a displayed newline removes its complete original CRLF');
});

test('Gender multiline paste and Shift+Enter preserve raw selection and fence delayed focus across scope changes',async()=>{
    const original=worksheetUnit('PasteGender'),gender=original.fields.find(field=>field.kind==='gender');gender.target='head-one\r\ntwo\n ';
    const {app,inputFor,event,focuses,window}=keyboardHarness(original),input=inputFor(original,gender);app.ctQueueDraft=()=>{};app.ctResizeField=()=>{};
    Object.defineProperty(input,'value',{get:()=>app.ctValues[gender.id].replace(/\r\n?/g,'\n'),configurable:true});input.focus();input.setSelectionRange(9,12);
    const paste={...event(gender,'paste'),clipboardData:{getData:()=> 'TH\r\nREE'}};
    assert.equal(await app.ctGenderPaste(gender,paste),true);assert.equal(paste.defaultPrevented,true);
    assert.equal(app.ctValues[gender.id],'head-one\r\nTH\r\nREE\n ');assert.deepEqual([input.selectionStart,input.selectionEnd],[15,15]);
    const oneLine={...event(gender,'paste'),clipboardData:{getData:()=> 'native paste'}};assert.equal(app.ctGenderPaste(gender,oneLine),false);assert.equal(oneLine.defaultPrevented,undefined);
    input.setSelectionRange(0,0);const enter=event(gender,'Enter',{shiftKey:true});assert.equal(await app.ctGenderKeydown(gender,enter),true);
    assert.equal(app.ctValues[gender.id],'\nhead-one\r\nTH\r\nREE\n ');assert.deepEqual([input.selectionStart,input.selectionEnd],[1,1]);
    const before=app.ctValues[gender.id];for(const changes of [{isComposing:true},{keyCode:229},{ctrlKey:true},{metaKey:true},{altKey:true}]){
        const key=event(gender,'Enter',{shiftKey:true,...changes});await app.ctGenderKeydown(gender,key);assert.equal(app.ctValues[gender.id],before);assert.equal(key.defaultPrevented,undefined);}
    const pending=deferred();app.$nextTick=()=>pending.promise;const held=event(gender,'Enter',{shiftKey:true}),inserting=app.ctGenderKeydown(gender,held);await settle();
    const old=app.ctValues[gender.id],priorFocus=focuses.length;app.ctWorkspace={scope:{...scope,groupId:'replacement'}};app.ctValues={[gender.id]:'Replacement raw text'};
    window.document.activeElement={tagName:'INPUT'};pending.resolve();await inserting;
    assert.notEqual(old,'Replacement raw text');assert.equal(app.ctValues[gender.id],'Replacement raw text');assert.equal(focuses.length,priorFocus,'Late insertion cannot steal focus or publish text into a replacement group');
});

test('Gender controls bind raw values explicitly with native suggestions and composition-safe input events',()=>{
    const {window}=harness(),template=window.ClientTextUI.targetComponent.template;
    assert.match(template,/<input type="text"[^>]*:list="'ctgender-'\+field.targetCell"[^>]*:value="host.ctValues\[field.id\]"/);
    assert.match(template,/<datalist[^>]*><option[^>]*ctGenderSuggestions\(field\)/);
    assert.match(template,/@compositionend="host.ctGenderEdited\(field,\$event\)"/);
    assert.match(template,/<textarea[^>]*:value="host.ctValues\[field.id\]"[^>]*@input="host.ctGenderEdited\(field,\$event\)"/);
    assert.doesNotMatch(template,/<select[^>]*aria-label="Gender"/);
    assert.doesNotMatch(template,/<(?:input|textarea)[^>]*v-model[^>]*aria-label="Gender"/,'Mounting a control cannot feed sanitized browser text back into metadata');
});

test('ClientText Dictionary lists all entries with game-scoped matches first and searches notes and alternates',()=>{
    const unrelated={_id:'unrelated',find:'Unrelated',replace:'Autre',alts:[],tlnote:'Note to search'},
        matched={_id:'matched',find:'FireDamage',replace:'Feu',alts:[{_id:'alt',find:'Burning damage',replace:'Flammes'}]},
        foreign={_id:'foreign',find:'FireDamage',replace:'PoE1',gameScope:'poe1',alts:[]};
    const {app}=dictionaryHarness('[FireDamage<gemlevel={2}>|Burning damage]',[unrelated,foreign,matched]);
    assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['matched','unrelated','foreign']);
    assert.equal(app.ctDictionaryController.isDictionaryEntryFindMatched(matched),true);assert.equal(app.ctDictionaryController.isDictionaryAltFindMatched(matched,matched.alts[0]),true);
    assert.equal(app.ctDictionaryController.isDictionaryEntryFound(foreign),false);assert.equal(app.ctDictionaryPageCount,2);assert.equal(app.ctDictionaryRangeLabel,'1–2 of 3');
    app.ctSetDictionaryPage(2);assert.deepEqual(Array.from(app.ctDictionaryVisible,word=>word._id),['foreign']);assert.equal(app.ctDictionaryRangeLabel,'3–3 of 3');
    app.ctDictionaryFilter='flammes';assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['matched']);
    app.ctDictionaryFilter='note to search';assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['unrelated']);
    app.ctDictionaryFilter='not present';assert.equal(app.ctDictionaryFiltered.length,0);assert.equal(app.ctDictionaryRangeLabel,'0–0 of 0');
});
test('ClientText Dictionary keeps the edited row and order stable while definitions stop matching',()=>{
    const matched={_id:'first',find:'Fire',replace:'Feu',alts:[]},other={_id:'second',find:'Cold',replace:'Froid',alts:[]},
        {app}=dictionaryHarness('Fire',[other,matched]);
    app.ctDictionaryBeginEdit(matched._id);matched.find='Changed definition';app.ctDictionaryFilter='Fire';
    assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['first'],'editing row stays visible after the Find changes');
    app.ctDictionaryFilter='';assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['first','second']);
    app.ctDictionaryEndEdit();assert.deepEqual(Array.from(app.ctDictionaryFiltered,word=>word._id),['second','first']);
});
test('ClientText Dictionary reuses guarded shared CRUD and cannot mutate a replacement group or account',async()=>{
    const word={_id:'fire',find:'Fire',replace:'Feu',alts:[{_id:'alt',find:'Flame',replace:'Flamme'}]},h=dictionaryHarness('Fire',[word]),{app}=h;
    const code=fs.readFileSync(path.join(__dirname,'../public/index.js'),'utf8'),sections=[
        code.slice(code.indexOf('    addDictionaryAltRow(word)'),code.indexOf('    addDictionaryAltPair(word')),
        code.slice(code.indexOf('    createDictionaryEntry(fields'),code.indexOf('    findActiveDictionaryKeywordEntry(tagName)')),
        code.slice(code.indexOf('    async removeVocab(word'),code.indexOf('    async exportZip(doFullExport)')),
    ];
    const shared=vm.runInNewContext('({'+sections.join('\n')+'})',{window:{DictionaryScope:h.window.DictionaryScope}});
    for(const [name,method]of Object.entries(shared))app[name]=method.bind(app);
    const dirty=[];app.markDictionarySnapshotDirty=(...args)=>dirty.push(args);app.invalidateEditorDictionaryIndex=(...args)=>dirty.push(args);
    app.dictionaryEntryScope=h.window.DictionaryScope.normalize;app.beginDictionaryEdit=()=>{};app.endDictionaryEdit=()=>{};app.saveSettings=()=>dirty.push('saved');
    const controller=app.ctDictionaryController;controller.addDictionaryAltRow(word);assert.equal(word.alts.length,2);assert.equal(word.alts[1].replace,'Feu');
    controller.setDictionaryEntryScope(word,'poe2');assert.equal(word.gameScope,'poe2');
    const confirmation=deferred();app.appConfirm=()=>confirmation.promise;const removal=controller.removeVocab(word);
    app.ctWorkspace.scope.groupId='new-group';confirmation.resolve(true);await removal;assert.equal(app.dictionary.includes(word),true);
    const newer=app.ctDictionaryController,alternateConfirmation=deferred();app.appConfirm=()=>alternateConfirmation.promise;
    const alternateRemoval=newer.removeDictionaryAltRow(word,word.alts[0]);app.managedCatalogScope='new-account:poe2';alternateConfirmation.resolve(true);await alternateRemoval;
    assert.equal(word.alts.length,2);const count=dirty.length;controller.dictionaryEntryInput(word);controller.setDictionaryEntryScope(word,'poe1');
    assert.equal(dirty.length,count);assert.equal(word.gameScope,'poe2');
    app.appConfirm=async()=>true;await app.removeVocab(word);assert.equal(app.dictionary.length,0,'default SD deletion remains available without a CT context guard');
});
test('ClientText Dictionary Add shares creation and persistence without changing translation drafts or scanning',()=>{
    const word={_id:'existing',find:'Fire',replace:'Feu',alts:[]},h=dictionaryHarness('Fire',[word]),{app}=h;
    const before=clone(app.ctValues),events=[];app.createDictionaryEntry=()=>({_id:'new',find:'',replace:'',alts:[],tlnote:'',gameScope:'poe2'});
    app.invalidateEditorDictionaryIndex=(id,options)=>events.push({id,options});app.ctDictionaryFilter='Fire';
    app.ctScan=()=>assert.fail('Dictionary controls must not run an optional translation scan');
    const entry=app.ctDictionaryAdd();assert.equal(app.dictionary[0],entry);assert.equal(app.ctDictionaryEditingId,'new');
    assert.equal(app.ctDictionaryVisible[0],entry);assert.equal(app.ctDictionaryFilter,'');assert.equal(app.ctDictionaryPage,1);
    assert.deepEqual(app.ctValues,before);assert.equal(events[0].id,'new');assert.equal(events[0].options.membership,true);
    app.ctBusy=true;assert.equal(app.ctDictionaryAdd(),false);
});
test('ClientText Dictionary inserts exact multiline text at the focused translation selection',()=>{
    const word={_id:'raw',find:'Fire\nSecond line',replace:'Dégâts@feu\\n\nligne',alts:[{_id:'alt',find:'Flame',replace:'Autre\ntexte'}]},
        h=dictionaryHarness('Fire',[word]),{app}=h,field=h.original.fields[0],input={value:'Before selected after',selectionStart:7,selectionEnd:15,isConnected:true,
            focus(){this.focused=true;},setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}};
    app.ctValues[field.id]=input.value;app.ctDictionaryTarget=()=>input;app.ctEdited=changed=>{assert.equal(changed,field);app.ctDraftDirty=true;};
    const controller=app.ctDictionaryController;assert.equal(controller.dictionaryCanUse,true);
    const plainEnter=rowEvent('Enter');controller.onDictionaryReplaceEnter(plainEnter,word);
    assert.equal(plainEnter.defaultPrevented,undefined);assert.equal(app.ctValues[field.id],input.value,'plain Enter in Replace does not insert a translation');
    for(const composing of [{isComposing:true},{keyCode:229}]){
        const event={...rowEvent('Enter'),ctrlKey:true,...composing};assert.equal(controller.onDictionaryReplaceEnter(event,word),false);
        assert.equal(event.defaultPrevented,undefined);assert.equal(app.ctValues[field.id],input.value);
    }
    assert.equal(controller.useDictionaryTranslation(word),true);assert.equal(app.ctValues[field.id],'Before '+word.replace+' after');assert.equal(input.focused,true);assert.equal(app.ctDraftDirty,true);
    input.value=app.ctValues[field.id];input.selectionStart=0;input.selectionEnd=input.value.length;
    const controlEnter={...rowEvent('Enter'),ctrlKey:true};
    assert.equal(controller.onDictionaryReplaceEnter(controlEnter,word,word.alts[0]),true);assert.equal(controlEnter.defaultPrevented,true);assert.equal(app.ctValues[field.id],'Autre\ntexte');
    input.value=app.ctValues[field.id];input.selectionStart=0;input.selectionEnd=input.value.length;
    const commandEnter={...rowEvent('Enter'),metaKey:true};
    assert.equal(controller.onDictionaryReplaceEnter(commandEnter,word),true);assert.equal(commandEnter.defaultPrevented,true);assert.equal(app.ctValues[field.id],word.replace);
    input.value=app.ctValues[field.id];input.selectionStart=input.selectionEnd=0;
    app.ctWorkspace.scope.groupId='replacement-group';assert.equal(controller.onDictionaryReplaceEnter(controlEnter,word),false);assert.equal(app.ctValues[field.id],word.replace);
    const gender=app.ctDictionaryController;field.kind='gender';assert.equal(gender.dictionaryCanUse,false);assert.equal(gender.useDictionaryTranslation(word),false);
});
test('SD and ClientText share single-line Dictionary inputs and retain multiline TL notes',()=>{
    const {window}=harness(),shared=window.EditorComponents.DictionaryEntries.template,tools=window.ClientTextUI.toolsComponent,
        html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
    assert.equal(tools,window.EditorComponents.Tools,'both content modes use the same tools component');
    assert.match(tools.template,/<editor-dictionary-entries v-if="sideTab === 'dictionary'" :controller="\$props.controller">/);
    assert.match(html,/<editor-tools v-if="sharedEditorToolsMounted" :target="sharedEditorToolsTarget" :controller="sharedEditorController">/);
    for(const feature of ['dictRow','dictScopeSelect','dictHistoryBtn','dictAltRow','dictTlnote','dictDeleteBtn'])assert.equal(shared.includes(feature),true);
    for(const value of ['word.find','word.replace','alt.find','alt.replace'])assert.ok(shared.includes('<input type="text" v-model="'+value+'"'),'both modes share input geometry for '+value);
    assert.match(shared,/@keydown.enter="controller.onDictionaryReplaceEnter\(\$event,word\)"/);
    assert.match(shared,/@keydown.enter="controller.onDictionaryReplaceEnter\(\$event,word,alt\)"/);
    assert.match(shared,/<textarea rows="3" v-model="word.tlnote"/);
    assert.equal((shared.match(/<textarea\b/g) || []).length,1,'only TL note remains a textarea');
    assert.doesNotMatch(shared,/dictionaryMultiline|v-html/);
    for(const feature of ['Search dictionary entries','Add entry','Previous dictionary page','Next dictionary page','Matches in this file first'])assert.equal(tools.template.includes(feature),true);
});
test('shared field components preserve distinct form sources and autosizing changes layout only',()=>{
    const {app,window}=listHarness(),rawText='@literal\\nactual\nไทย',field={value:rawText,scrollHeight:96,scrollTop:15,selectionStart:3,selectionEnd:7,style:{}};
    app.ctResizeField(field);assert.equal(field.style.height,'98px');assert.equal(field.value,rawText);assert.equal(field.selectionStart,3);assert.equal(field.selectionEnd,7);assert.equal(field.scrollTop,15);
    const groups=app.ctGroupSources({name:'Text',fields:[{id:'m',form:'MS',source:'Masculine'},{id:'f',form:'FS',source:'Feminine'}]});
    assert.deepEqual(Array.from(groups,entry=>entry.text),['Masculine','Feminine']);assert.deepEqual(Array.from(groups,entry=>entry.label),['MS','FS']);
    const fields=window.ClientTextUI.fieldsComponent,target=window.ClientTextUI.targetComponent,tools=window.ClientTextUI.toolsComponent;
    assert.equal(fields.props.side.default,'both');assert.match(fields.template,/side !== 'translation'/);assert.match(fields.template,/side !== 'source'/);
    assert.match(fields.template,/<editor-native-field v-else :controller="host.ctSourceFieldController\(group,source\)" kind="english"/);
    assert.match(fields.template,/field.kind !== 'gender' \|\| field.source/,'blank enum metadata has no fake English textarea');
    assert.match(target.template,/<editor-native-field v-else :controller="host.ctFieldController\(field\)" kind="translation"/);
    const raw='Masculine@literal\\n\r\nraw',rawField={...app.ctCurrentUnit.fields[0],source:raw};app.ctCurrentUnit.fields=[rawField];app.ctValues=S.valuesFor(app.ctCurrentUnit);app.ctDisplayedFields=()=>[rawField];
    const controller=app.ctSourceFieldController({fields:[rawField]},{key:rawField.id,text:raw});assert.equal(controller.field.english,raw);assert.equal(controller.field.readonly,true);
    assert.match(window.EditorComponents.NativeField.template,/:value="nativeValue"[^>]* readonly/);
    assert.match(window.EditorComponents.NativeField.template,/class="HLter"/);
    assert.match(tools.template,/side sharedEditorSidebar/);assert.match(tools.template,/ctTools: historyClientText/);assert.match(tools.template,/sideHeader/);assert.match(tools.template,/sideTabs/);assert.match(tools.template,/aria-controls="tmResultsPanel"/);
    assert.match(tools.template,/<editor-lookup-panel :controller="\$props.controller"/);assert.match(window.EditorComponents.Lookup.template,/class="lookupResults"/,'Lookup follows the shared scroll layout');
});
test('save navigation captures candidates before current work disappears from Missing filters',async()=>{
    const rows=[namedUnit('ID1','First',''),namedUnit('ID2','Second',''),namedUnit('ID3','Third','')],
        {app}=listHarness({ctUnits:rows,ctSelection:rows[0].id,ctEditor:true,ctSelectedFilters:['missing'],ctValues:{[fieldId]:'Translated first'},
            _ctUnitIndex:new Map(rows.map(value=>[value.id,value]))}),calls=[];
    app.ctSave=async()=>{calls.push('save');app.ctSaved={[rows[0].id]:{values:{[fieldId]:'Translated first'},reviewed:{},revision:1}};return true;};
    app.ctSelect=async(value,full)=>{calls.push(value.id);assert.equal(full,true);app.ctSelection=value.id;return true;};
    assert.equal(await app.ctSaveAndNavigate(),true);assert.deepEqual(calls,['save',rows[1].id]);assert.equal(app.ctSelection,rows[1].id);assert.equal(app.ctPage,1);
});
test('F-key navigation avoids untouched and reverted saves, retains the editor at bounds and saves Outdated reviews',async()=>{
    const rows=[namedUnit('ID1'),namedUnit('ID2')],{app}=listHarness({ctUnits:rows,ctSelection:rows[0].id,ctEditor:true,
        ctValues:S.valuesFor(rows[0]),_ctUnitIndex:new Map(rows.map(value=>[value.id,value]))});let saves=0;
    app.ctSave=async()=>{saves++;return true;};app.ctSelect=async(value,full)=>{app.ctSelection=value.id;app.ctValues=S.valuesFor(value);app.ctEditor=full;return true;};
    app.ctDraftDirty=true;app.ctReviewed={[fieldId]:S.sourceHash(rows[0].fields[0].source)};
    assert.equal(await app.ctSaveAndNavigate(),true);assert.equal(saves,0,'reverted text with no review workload does not fabricate Saved');
    assert.equal(await app.ctSaveAndNavigate(),false);assert.equal(saves,0);assert.equal(app.ctEditor,true);assert.equal(app.ctSelection,rows[1].id);
    assert.equal(await app.ctSaveAndNavigate(true),true);assert.equal(app.ctSelection,rows[0].id);assert.equal(saves,0);
    rows[0].fields[0].outdated=true;app._ctStatusCache=new WeakMap();app.ctReviewed={[fieldId]:S.sourceHash(rows[0].fields[0].source)};
    assert.equal(app.ctHasEditorChanges(),true,'review-only work resolves Outdated without changing text');
    assert.equal(await app.ctSaveAndNavigate(),true);assert.equal(saves,1);
});
test('save navigation fences changed selection/account while awaiting save, and retains failed work',async()=>{
    const rows=[namedUnit('ID1'),namedUnit('ID2')];
    for(const change of ['account','unit','failed']){
        const {app}=listHarness({ctUnits:rows,ctSelection:rows[0].id,ctEditor:true,ctValues:{[fieldId]:'changed'},
            _ctUnitIndex:new Map(rows.map(value=>[value.id,value]))}),pending=deferred();let opens=0;
        app.ctSave=()=>pending.promise;app.ctSelect=async()=>{opens++;return true;};const moving=app.ctSaveAndNavigate();
        if(change==='account'){app.managedCatalogScope='bob:poe2';app.ctWorkspace={scope:{...scope,accountId:'bob'}};}
        if(change==='unit')app.ctSelection=rows[1].id;
        pending.resolve(change!=='failed');assert.equal(await moving,false);assert.equal(opens,0);assert.equal(app.ctEditor,true);
    }
});
test('F2 replays a matching uncertain intentional unchanged save before navigating and ignores another scope job',async()=>{
    const rows=[namedUnit('ID1'),namedUnit('ID2')],{app}=listHarness({ctUnits:rows,ctSelection:rows[0].id,ctEditor:true,
        ctValues:S.valuesFor(rows[0]),_ctUnitIndex:new Map(rows.map(value=>[value.id,value]))}),calls=[];
    app._ctSaveJob={unitId:rows[0].id,scopeKey:Store.scopeKey(scope),id:'uncertain-unchanged',command:{values:S.valuesFor(rows[0])}};
    app.ctSave=async()=>{calls.push('replay');return true;};app.ctSelect=async value=>{calls.push(value.id);app.ctSelection=value.id;return true;};
    assert.equal(app.ctHasEditorChanges(),false);assert.equal(await app.ctSaveAndNavigate(),true);assert.deepEqual(calls,['replay',rows[1].id]);
    app.ctSelection=rows[0].id;app._ctSaveJob.scopeKey=Store.scopeKey({...scope,groupId:'other'});calls.length=0;
    assert.equal(await app.ctSaveAndNavigate(),true);assert.deepEqual(calls,[rows[1].id],'another group receipt is never replayed for this unit');
});
test('SD-style keyboard aliases route F1/F2, full Ctrl+S, inline staging and table export through CT actions',async()=>{
    const {app}=listHarness(),calls=[];app.ctSaveAndNavigate=async(...args)=>calls.push(['navigate',...args]);
    app.ctSave=async(close=false)=>calls.push(['save',close]);app.ctDownload=async()=>calls.push(['download']);
    const press=async(key,code,ctrlKey=false)=>{const event=rowEvent(key);event.code=code;event.ctrlKey=ctrlKey;await app.ctKey(event);assert.equal(event.defaultPrevented,true);};
    app.ctEditor=true;await press('F2','F2');await press('F1','F1');await press('.','Period',true);await press(',','Comma',true);
    assert.deepEqual(calls.splice(0),[['navigate',false],['navigate',true],['navigate',false],['navigate',true]]);
    app.autoOpenNextFile=true;await press('s','KeyS',true);assert.equal(calls[0][0],'navigate');assert.equal(calls[0][2].saveUnchanged,true);calls.length=0;
    app.autoOpenNextFile=false;await press('s','KeyS',true);assert.deepEqual(calls.splice(0),[['save',true]]);
    app.ctEditor=false;app.inlineEditor=true;await press('ห','KeyS',true);assert.deepEqual(calls.splice(0),[['save',false]]);
    app.inlineEditor=false;await press('s','KeyS',true);assert.deepEqual(calls.splice(0),[['download']]);
});

for(const full of [false,true])test('ClientText attention navigation skips complete context and occupied rows across pages '+(full?'full':'inline'),async()=>{
    const rows=Array.from({length:6},(_,index)=>worksheetUnit('Attention'+index,index+2));
    rows[1].fields[0].target='';rows[1].fields[0].required=true;rows[3].fields[0].outdated=true;
    const {app,focuses}=keyboardHarness(rows[0],{ctUnits:rows,ctEditor:full,pageSize:2,
        _ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit])),ctPeers:[{unitId:rows[1].id,sessionId:'other'}],
        ctDiagnostics:{[rows[4].id]:[{severity:'warning'}],[rows[5].id]:[{severity:'error'}]}}),filters=app.ctSelectedFilters;
    const reveals=[];app.ctFocusRow=(id,moveFocus,block)=>reveals.push({id,moveFocus,block});
    app.ctSave=async()=>true;
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),true);
    assert.equal(app.ctSelection,rows[3].id);assert.equal(app.ctPage,2);assert.equal(app.ctEditor,full);
    assert.equal(app.ctNavigationBusy,false);
    assert.deepEqual(reveals,full?[]:[{id:rows[3].id,moveFocus:false,block:'start'}]);
    assert.equal(focuses.at(-1).unitId,rows[3].id);assert.equal(app.ctSelectedFilters,filters);
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,rows[4].id);
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,rows[5].id);
    let saves=0;app.ctSave=async()=>{saves++;return true;};app.ctValues[rows[5].fields[0].id]='unsaved at boundary';
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),false);assert.equal(saves,0);assert.equal(app.ctNavigationBusy,false);
    assert.equal(await app.ctSaveAndNavigate(true,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,rows[4].id);
});

for(const full of [false,true])test('ClientText attention navigation includes partial Saved records and exact-source review work '+(full?'full':'inline'),async()=>{
    const rows=Array.from({length:4},(_,index)=>worksheetUnit('PartialAttention'+index,index+2)),partial=rows[1],complete=rows[2],stale=rows[3];
    partial.fields.find(field=>field.name==='Later').target='';
    const staleField=stale.fields.find(field=>field.name==='Later'),saved={
        [partial.id]:{values:S.valuesFor(partial),reviewed:{},saved:true},
        [complete.id]:{values:S.valuesFor(complete),reviewed:{},saved:true},
        [stale.id]:{values:S.valuesFor(stale),outdated:[staleField.id],reviewed:{[staleField.id]:S.sourceHash('Previous English')},saved:true}
    };
    const {app}=keyboardHarness(rows[0],{ctUnits:rows,ctEditor:full,pageSize:2,ctSaved:saved,
        _ctUnitIndex:new Map(rows.map(unit=>[unit.id,unit]))});
    app.ctSave=async()=>true;
    assert.equal(app.ctRowStatusClasses(partial).hasChanges,false);assert.equal(app.ctRowStatusClasses(complete).hasChanges,true);
    assert.equal(app.ctRowStatusClasses(stale).hasChanges,false,'a review for a previous source cannot complete the row');
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,partial.id);
    assert.equal(await app.ctSaveAndNavigate(false,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,stale.id);
    assert.equal(app.ctPage,2);assert.equal(await app.ctSaveAndNavigate(true,{attentionOnly:true,inline:!full}),true);assert.equal(app.ctSelection,partial.id);
    app.ctSaved={...app.ctSaved,[stale.id]:{...saved[stale.id],reviewed:{[staleField.id]:S.sourceHash(staleField.source)}}};
    assert.equal(app.ctNeedsAttention(stale),false);assert.equal(app.ctRowStatusClasses(stale).hasChanges,true);
    app.ctDiagnostics={[complete.id]:[{severity:'warning'}]};assert.equal(app.ctNeedsAttention(complete),true,'manual findings remain independent');
    app.ctDiagnostics={};app.ctMtlUnitIds=new Set([complete.id]);assert.equal(app.ctNeedsAttention(complete),true,'MTL review remains independent');
});

test('ClientText attention navigation stays inside NPC and Convo groups with unchanged context selected',async()=>{
    for(const mode of ['npcs','convo']){
        const h=mode==='npcs'?npcUiHarness():convoUiHarness(),{app,window}=h;
        app.ctBrowseMode=mode;app.ctSelection='';app.inlineEditor=false;app.ctPage=1;
        const candidates=window.EditorSession.attentionCandidates(app,1);
        assert.ok(candidates.length);assert.ok(candidates.every(unit=>app.ctBrowseOrderedUnits().includes(unit) && app.ctNeedsAttention(unit)));
        if(mode==='npcs')app.ctNpcSelection='renly';else app.ctConvoSelection=app.ctConvoNodeKey('family','RenlyP1_Intro');
        const grouped=window.EditorSession.attentionCandidates(app,1);
        assert.ok(grouped.length);assert.ok(grouped.every(unit=>app.ctBrowseOrderedUnits().includes(unit)));
        assert.ok(app.ctSelectedFilters.includes('unchanged'));
    }
});

test('ClientText attention hotkeys work in either editor and retain IME, tool and overlay isolation',async()=>{
    const {app}=listHarness(),calls=[];app.navigateAttention=async direction=>calls.push(direction);
    for(const code of ['Comma','Period']){
        const press=overrides=>app.ctKey({...rowEvent(code==='Comma'?'<':'>'),code,ctrlKey:true,shiftKey:true,...overrides});
        await press();assert.equal(calls.pop(),code==='Comma'?-1:1);
        await press({isComposing:true});app.settingsDialogVisible=true;await press();app.settingsDialogVisible=false;
        await press({target:{closest:()=>({})}});assert.equal(calls.length,0);
    }
});
test('Save and close retains the acknowledged row and uses the real SD layout measurement methods',async()=>{
    const f=fixture();await f.store.import(scope,{units:[unit()],assets:[asset]});
    const {app,original}=listHarness({ctEditor:true,ctDraftDirty:true,ctValues:{[fieldId]:'saved@literal\\nactual\nไทย'}}),calls=[];
    app._ctStore=f.store;app.ctLoadMemory=()=>{};app.ctSync=()=>{};app.observeInlineBlocks=()=>calls.push('observe');app.measureWorkspaceChrome=()=>calls.push('measure');app.ctFocusRow=id=>calls.push(id);
    assert.equal(await app.ctSave(true),true);assert.equal(app.ctEditor,false);assert.equal(app.ctSelection,original.id);assert.equal(app.ctDraftDirty,false);
    assert.deepEqual(calls,['observe','measure',original.id]);assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],'saved@literal\\nactual\nไทย');
});
test('filter-panel changes register the real shared chrome observer after render',async()=>{
    const {app,mixin}=listHarness(),calls=[];app.$nextTick=fn=>{calls.push('render');fn?.();};app.observeInlineBlocks=()=>calls.push('observe');app.measureWorkspaceChrome=()=>calls.push('measure');
    mixin.watch.ctFiltersVisible.call(app);assert.deepEqual(calls,['render','observe','measure']);
});
test('closing the version chooser rebinds shared chrome observers after CT table remount',()=>{
    const {app,mixin}=listHarness({versionChooserVisible:false}),calls=[];app.$nextTick=fn=>{calls.push('render');fn?.();};
    app.observeInlineBlocks=()=>calls.push('observe');app.measureWorkspaceChrome=()=>calls.push('measure');
    mixin.watch.versionChooserVisible.call(app,false);assert.deepEqual(calls,['render','observe','measure']);
    calls.length=0;app.ctActive=false;mixin.watch.versionChooserVisible.call(app,false);assert.deepEqual(calls,[]);
});
test('Versions preserves translation and comment drafts before opening, and stays closed after either failure',async()=>{
    const {app}=listHarness({versionChooserVisible:false}),calls=[];
    app.ctFlushDraft=async()=>{calls.push('translation');return true;};app.ctFlushCommentDraft=async()=>calls.push('comment');
    assert.equal(await app.ctShowVersionChooser(),true);assert.deepEqual(calls,['translation','comment']);assert.equal(app.versionChooserVisible,true);
    app.versionChooserVisible=false;calls.length=0;app.ctFlushDraft=async()=>false;
    assert.equal(await app.ctShowVersionChooser(),false);assert.equal(app.versionChooserVisible,false);assert.deepEqual(calls,[]);
    app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{throw Error('Comment storage failed');};
    assert.equal(await app.ctShowVersionChooser(),false);assert.equal(app.versionChooserVisible,false);assert.match(app.ctError,/Comment storage failed/);
});
test('a delayed Versions action cannot open or store comments after account, group or record replacement',async()=>{
    for(const change of ['account','group','unit']){
        const {app}=listHarness({versionChooserVisible:false}),pending=deferred();let comments=0;
        app.ctFlushDraft=()=>pending.promise;app.ctFlushCommentDraft=async()=>comments++;
        const opening=app.ctShowVersionChooser();
        if(change==='account'){app.managedCatalogScope='bob:poe2';app.ctWorkspace={scope:{...scope,accountId:'bob'}};}
        if(change==='group')app.ctWorkspace={scope:{...scope,groupId:'newer'}};
        if(change==='unit')app.ctSelection='newer record';
        pending.resolve(true);assert.equal(await opening,false);assert.equal(comments,0);assert.equal(app.versionChooserVisible,false);
    }
    const {app}=listHarness({versionChooserVisible:false}),comment=deferred();app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=()=>comment.promise;
    const opening=app.ctShowVersionChooser();await settle();app.ctSelection='newer record';comment.resolve();
    assert.equal(await opening,false);assert.equal(app.versionChooserVisible,false);
});

test('the unified Assignment table retains legacy API teams and their exact progress/actions data',()=>{
    const thai={language:'Thai',ended:true,latestCollection:{id:'collection'},collections:[{id:'collection'}],presence:[{name:'Peer'}],counts:{saved:3,missing:2,revised:1}},
        french={language:'French',counts:{saved:1,missing:0,revised:0}},
        {app}=assignmentHarness({managedSelectedDetails:{version:{id:'v1'},teams:[thai,french]}});
    const rows=app.ctAssignmentRows;assert.deepEqual(Array.from(rows,row=>row.label),['French — StatDescription','Thai — StatDescription']);
    assert.ok(rows.every(row=>row.legacy&&row.group===null&&row.contentMode==='statdescription'));
    const row=rows.find(row=>row.team===thai);assert.ok(row);assert.equal(row.team.latestCollection.id,'collection');
    const progress=app.ctAssignmentProgress(row),legacy=app.managedProgress(thai);
    for(const name of Object.keys(legacy))assert.equal(progress[name],legacy[name]);
    assert.equal(app.ctAssignmentProgressTooltip(row),app.managedProgressTooltip(thai));
});
test('mixed assignments deduplicate each legacy team and preserve independent modern content-group rows',()=>{
    const thai={language:'Thai',counts:{saved:1,missing:0}},french={language:'French',counts:{saved:0,missing:1}},
        legacy={id:'legacy',versionId:'v1',legacyVersionId:'v1',contentMode:'statdescription',teams:[{...thai},french]},
        sd={id:'sd',versionId:'v1',contentMode:'StatDescription',teams:[thai]},ct={id:'ct',versionId:'v1',contentMode:'clienttext',teams:[thai]},
        {app}=assignmentHarness({managedSelectedDetails:{version:{id:'v1'},teams:[thai],contentGroups:[legacy,sd,ct,ct]}});
    const rows=app.ctAssignmentRows;assert.equal(rows.length,4);assert.equal(new Set(rows.map(row=>row.key)).size,4);
    assert.equal(rows.find(row=>row.legacy&&row.team.language==='Thai').team,thai);
    assert.equal(rows.find(row=>row.legacy&&row.team.language==='French').group,legacy,'a legacy group supplies a team absent from old top-level details');
    assert.equal(rows.find(row=>row.group===ct).legacy,false);assert.equal(rows.find(row=>row.group===sd).legacy,false);
    app.managedSelectedDetails={version:{id:'v1'},contentGroups:[legacy]};assert.equal(app.ctAssignmentRows.length,2,'legacy group fallback works without top-level teams');
});
test('cached modern group team details do not manufacture an extra legacy StatDescription assignment',()=>{
    const team={language:'Thai',counts:{saved:1,missing:0},latestCollection:{id:'modern-collection'}},
        sd={id:'modern-sd',versionId:'v1',contentMode:'statdescription',teams:[team]},
        ct={id:'modern-ct',versionId:'v1',contentMode:'clienttext',teams:[{language:'Thai',counts:{workloadFields:1,resolvedFields:0}}]},
        {app}=assignmentHarness({managedSelectedDetails:{version:{id:'v1'},teams:[team],contentGroups:[sd,ct]}});
    const rows=app.ctAssignmentRows;assert.equal(rows.length,2);assert.ok(rows.every(row=>!row.legacy));
    const sdRow=rows.find(row=>row.contentMode==='statdescription');assert.equal(sdRow.group,sd);assert.equal(sdRow.team,team);
    assert.equal(sdRow.team.latestCollection.id,'modern-collection','modern actions retain the original group/team facts');
    app.managedSelectedDetails.contentGroups=[ct];assert.equal(app.ctAssignmentRows.length,1);assert.equal(app.ctAssignmentRows[0].group,ct);
    app.managedSelectedDetails.contentGroups=[sd];assert.equal(app.ctAssignmentRows.length,1);assert.equal(app.ctAssignmentRows[0].group,sd);
});
test('assignment rows use assigned access and selected game/branch/version rather than editor language',()=>{
    const team=language=>({language,counts:{}}),ct={id:'ct',versionId:'v1',contentMode:'clienttext',teams:[team('French'),team('Thai')]},
        legacy={id:'legacy',versionId:'v1',legacyVersionId:'v1',contentMode:'statdescription',teams:[team('French'),team('Thai')]},
        foreign={id:'other',versionId:'other',contentMode:'clienttext',teams:[team('French')]},
        {app}=assignmentHarness({cloudCanAccessAllLanguages:false,cloudUser:{language:'French'},lang:'Thai',
            managedSelectedDetails:{version:{id:'v1'},teams:[team('French'),team('Thai')],contentGroups:[legacy,ct,foreign]}});
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.label),['French — ClientText','French — StatDescription']);
    app.cloudCanAccessAllLanguages=true;assert.equal(app.ctAssignmentRows.length,4);
    app.managedCatalogAccess=false;assert.equal(app.ctAssignmentRows.length,0);app.managedCatalogAccess=true;
    app.gameVersion='poe1';assert.equal(app.ctAssignmentRows.length,0);app.gameVersion='poe2';
    app.branchId='another';assert.equal(app.ctAssignmentRows.length,0);app.branchId='default';
    app.managedSelectedDetails={version:{id:'stale'},teams:[team('German')],contentGroups:[ct]};
    app.managedSelectedVersion.contentGroups=[ct];assert.equal(app.ctAssignmentRows.length,2);assert.ok(app.ctAssignmentRows.every(row=>row.group===ct));
});

test('manager role exposes every ClientText language with or without an account assignment',()=>{
    for(const assigned of [null,'Thai']){
        const {app}=cloudAccessHarness(assignmentHarness(),assigned),languages=Array.from(app.ctTeamOptions);
        app.managedSelectedDetails.contentGroups=languages.map(language=>({id:'ct-'+language,versionId:'v1',contentMode:'clienttext',language,
            teams:[{language,counts:{}}]}));
        assert.equal(app.cloudCanAccessAllLanguages,true);assert.equal(app.managedManagerAccess,true);
        assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.team.language).sort(),languages.sort());
        assert.equal(app.ctAssignmentRows.every(row=>row.group.language===row.team.language),true);
        app.cloudUser={...app.cloudUser,role:'translator',language:'Thai'};
        assert.equal(app.managedManagerAccess,false);
        assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.label),['Thai — ClientText']);
        app.cloudUser={...app.cloudUser,language:null};assert.equal(app.ctAssignmentRows.length,0);
    }
});

test('a Manager catalog restores assignments hidden by a cached translator details snapshot',()=>{
    const {app}=cloudAccessHarness(assignmentHarness(),'Thai'),languages=Array.from(app.ctTeamOptions),
        groups=languages.map(language=>({id:'ct-'+language,versionId:'v1',contentMode:'clienttext',language,teams:[{language,counts:{}}]}));
    app.managedVersions=[{id:'v1',game:'poe2',branchId:'default',membershipRevision:12,contentGroups:groups}];
    app.managedSelectedDetails={version:{id:'v1',membershipRevision:12},teams:[],contentGroups:groups.filter(group=>group.language==='Thai')};
    assert.equal(app.cloudCanAccessAllLanguages,true);
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.team.language).sort(),languages.sort(),
        'the full catalog must remain visible while the previously assigned team details are cached');
    app.cloudUser={...app.cloudUser,role:'translator'};
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.team.language),['Thai']);
});

test('Manager assignments reconcile legacy team details and respect newer membership removals',()=>{
    const {app}=cloudAccessHarness(assignmentHarness(),'Thai'),thai={language:'Thai',counts:{saved:2}},french={language:'French',counts:{saved:1}},
        legacy={id:'legacy',versionId:'v1',legacyVersionId:'v1',contentMode:'statdescription',teams:[thai,french]},
        ct={id:'ct-French',versionId:'v1',contentMode:'clienttext',language:'French',teams:[french]};
    app.managedVersions=[{id:'v1',game:'poe2',branchId:'default',membershipRevision:2,contentGroups:[legacy,ct]}];
    app.managedSelectedDetails={version:{id:'v1',membershipRevision:2},teams:[thai],contentGroups:[{...legacy,teams:[thai]}]};
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.label),['French — ClientText','French — StatDescription','Thai — StatDescription']);
    assert.equal(app.ctAssignmentRows.find(row=>row.label==='Thai — StatDescription').team,thai,'rich details for the previously assigned team remain intact');
    app.managedSelectedDetails={version:{id:'v1',membershipRevision:3},teams:[],contentGroups:[]};
    assert.equal(app.ctAssignmentRows.length,0,'newer detail membership removes old catalog groups');
    app.managedSelectedDetails={version:{id:'v1',membershipRevision:1},teams:[thai],contentGroups:[ct]};
    app.managedVersions[0]={...app.managedVersions[0],contentGroups:[]};
    assert.equal(app.ctAssignmentRows.length,0,'newer catalog membership removes old cached groups');
    app.managedVersions=[{id:'v1',game:'poe1',branchId:'default',membershipRevision:2,contentGroups:[legacy]}];
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.label),['French — ClientText'],'another game cannot supplement the selected assignments');
});

test('manager opens every ClientText language under its own workspace scope and translator access stays assigned',async()=>{
    for(const assigned of [null,'Thai']){
        const {app}=cloudAccessHarness(harness(),assigned),opened=[],reads=[],version={id:scope.versionId,game:scope.game,branchId:scope.branchId};
        app.ctFlushDraft=async()=>true;app.ctFlushCommentDraft=async()=>{};
        app._ctStore={async getMetadata(selected){reads.push(clone(selected));return{state:'ready'};}};
        app.ctActivate=async selected=>{opened.push(clone(selected));return true;};
        for(const language of app.ctTeamOptions){
            const group={id:'ct-'+language,versionId:version.id,contentMode:'clienttext',language,teams:[{language}]};
            assert.equal(await app.ctOpenGroup(version,group,language),true);
        }
        assert.equal(opened.length,12);assert.deepEqual(reads,opened);
        assert.equal(opened.every(selected=>selected.accountId===scope.accountId && selected.versionId===version.id
            && selected.groupId==='ct-'+selected.language && selected.game===scope.game && selected.branchId===scope.branchId),true);
        app.cloudUser={...app.cloudUser,role:'translator',language:'Thai'};
        await app.ctOpenGroup(version,{id:'ct-German',contentMode:'clienttext',language:'German'},'German');
        assert.equal(reads.length,12,'a translator cannot open another language even when it is cached');
    }
});

test('manager upload offers every ClientText language independently of assignment and selected editor language',async()=>{
    for(const assigned of [null,'Thai']){
        const {app}=cloudAccessHarness(harness(),assigned),requests=[],policy={clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS,
            clientTextRoles:{default:['normal'],French:['normal','gender'],German:['normal','gender']}};
        app._cloud={async request(route){requests.push(route);return policy;}};
        await app.ctOpenUpload({id:'v1',name:'All language release'});
        assert.equal(app.ctUploadVisible,true);assert.equal(app.ctUploadError,'');
        assert.equal(app.ctTeamOptions.length,12);assert.deepEqual(Array.from(app.ctUploadAssignments).sort(),Array.from(app.ctTeamOptions).sort());
        app.ctChooseFiles({target:{files:app.ctTeamOptions.map(language=>new File(['original'],language+'.xlsx'))}});
        assert.deepEqual(Array.from(app.ctUploadFiles,candidate=>candidate.language),Array.from(app.ctTeamOptions));
        assert.equal(app.ctPolicy.clientTextRoles.French.length,2);assert.equal(app.ctPolicy.clientTextRoles.German.length,2);
        app.ctUploadVisible=false;app.cloudUser={...app.cloudUser,role:'translator',language:'Thai'};
        await app.ctOpenUpload({id:'v1',name:'Forbidden upload'});
        assert.equal(app.ctUploadVisible,false);assert.deepEqual(requests,['/v1/content-policy']);
    }
});
test('the shared assignment sort compares SD progress against full CT assigned workload',()=>{
    const thai={language:'Thai',counts:{saved:2,missing:2,revised:1}},ctThai={language:'Thai',counts:{saved:200,missing:100,workloadFields:40,resolvedFields:3,outdatedFields:1}},
        german={language:'German',counts:{saved:500,missing:500,workloadFields:0,resolvedFields:0}},
        {app}=assignmentHarness({managedTeamSort:'progress',managedTeamSortDir:'desc',managedSelectedDetails:{version:{id:'v1'},teams:[thai],
            contentGroups:[{id:'legacy',legacyVersionId:'v1',contentMode:'statdescription',teams:[thai]},
                {id:'ct-thai',contentMode:'clienttext',teams:[ctThai]},{id:'ct-german',contentMode:'clienttext',teams:[german]}]}});
    assert.deepEqual(Array.from(app.ctAssignmentRows,row=>[row.label,app.ctAssignmentProgress(row).percent]),
        [['Thai — StatDescription',50],['Thai — ClientText',8],['German — ClientText',0]]);
    app.managedTeamSortDir='asc';assert.equal(app.ctAssignmentRows[0].team,german);
    app.managedTeamSort='language';app.managedTeamSortDir='desc';assert.deepEqual(Array.from(app.ctAssignmentRows,row=>row.label),
        ['Thai — StatDescription','Thai — ClientText','German — ClientText']);
});
test('ClientText meters retain Missing-only workload and separate Outdated overlap from resolved work',()=>{
    const {app}=assignmentHarness(),row={contentMode:'clienttext',label:'French — ClientText',team:{language:'French',counts:{
        loaded:100,fields:400,workloadFields:10,resolvedFields:4,outdatedFields:3,missingFields:8,
        saved:30,revised:2,missing:5,outdated:3,savedFields:120,revisedFields:12}}},progress=app.ctAssignmentProgress(row);
    assert.equal(progress.total,10);assert.equal(progress.saved,4);assert.equal(progress.percent,40);
    assert.equal(progress.missing,3);assert.equal(progress.outdated,3);assert.equal(progress.excludedMissing,0);
    assert.equal(progress.savedWidth,'40%');
    assert.equal(progress.missingWidth,'30%');assert.equal(progress.outdatedWidth,'30%');assert.equal(progress.revisedWidth,'0%');
    assert.equal(progress.saved+progress.missing+progress.outdated,progress.total);assert.equal(progress.savedIds,30);assert.equal(progress.revisedFields,12);
    const tooltip=app.ctAssignmentProgressTooltip(row);
    assert.match(tooltip,/Resolved workload fields: 4 \/ 10 \(40%\)/);assert.match(tooltip,/Saved: 30 · Revised: 2/);
    assert.match(tooltip,/Revised corrections: 12 · Missing: 8 · Outdated: 3/);
    assert.match(tooltip,/Remaining Missing-only fields: 3/);assert.match(tooltip,/valid active Use English decision resolves its field/);
    assert.match(tooltip,/Unmarked blanks and unreviewed source changes remain work/);
    assert.match(tooltip,/outside the initial workload and are excluded from the progress bar/);
    assert.match(tooltip,/unsaved drafts and pending offline saves are excluded/);
    row.team.counts.outdatedFields=100;row.team.counts.resolvedFields=100;
    assert.equal(app.ctAssignmentProgress(row).savedWidth,'100%');assert.equal(app.ctAssignmentProgress(row).outdatedWidth,'0%');
});
test('ClientText Missing-only workload remains unresolved while unavailable workload stays neutral',()=>{
    const {app}=assignmentHarness(),row={contentMode:'clienttext',label:'Thai — ClientText',team:{language:'Thai',counts:{loaded:149550,saved:1000,missing:100,workloadFields:100,resolvedFields:0,outdatedFields:0}}},
        progress=app.ctAssignmentProgress(row);
    assert.equal(progress.total,100);assert.equal(progress.saved,0);assert.equal(progress.percent,0);assert.equal(progress.empty,false);assert.equal(progress.known,true);
    for(const name of ['savedWidth','revisedWidth','outdatedWidth'])assert.equal(progress[name],'0%');assert.equal(progress.missingWidth,'100%');
    assert.equal(progress.excludedMissing,0);assert.match(app.ctAssignmentProgressTooltip(row),/Remaining Missing-only fields: 100/);
    row.team.counts.workloadFields=0;assert.equal(app.ctAssignmentProgress(row).empty,true);
    delete row.team.counts.workloadFields;assert.equal(app.ctAssignmentProgress(row).known,false);
    assert.match(app.ctAssignmentProgressTooltip(row),/workload counts are unavailable/);
});

test('ClientText editor progress retains unmarked blanks and review work, using committed resolution only',()=>{
    const blank=namedUnit('fallback','English',''),whitespace=namedUnit('whitespace','English',' \t\n'),
        outdated=namedUnit('review','English','Old translation',true),overlap=namedUnit('blank-review','English','',true),
        correction=namedUnit('correction','English','Complete'),carried=namedUnit('carried','Changed English','Carried translation');
    whitespace.fields[0].originalMissing=true;
    const originals=[blank,whitespace,outdated,overlap,correction,carried],before=clone(originals),
        {app,mixin}=harness({ctUnits:originals,_ctWorkUnits:new Map(originals.map(unit=>[unit.id,unit])),
            ctSaved:{[carried.id]:{values:S.valuesFor(carried),outdated:[fieldId],saved:false}}}),
        progress=()=>clone(mixin.computed.ctWorkProgress.call(app));
    assert.deepEqual(progress(),{total:5,resolved:0,percent:0},'Missing and Outdated fields count before any saves');
    app.ctValues={[fieldId]:'Unsaved fallback translation'};app.ctReviewed={[fieldId]:S.sourceHash('English')};
    assert.deepEqual(progress(),{total:5,resolved:0,percent:0},'Private drafts cannot change committed progress');
    app.ctSaved[blank.id]={values:{[fieldId]:'Saved translation'}};
    app.ctSaved[whitespace.id]={values:S.valuesFor(whitespace)};
    app.ctSaved[correction.id]={values:{[fieldId]:'Correction'}};
    assert.deepEqual(progress(),{total:5,resolved:1,percent:20},'Filled Missing work resolves; ordinary blanks stay unresolved');
    app.ctSaved[overlap.id]={values:S.valuesFor(overlap),reviewed:{[fieldId]:S.sourceHash('English')}};
    assert.deepEqual(progress(),{total:5,resolved:1,percent:20},'Reviewed blanks remain Missing without an explicit English decision');
    app.ctSaved[outdated.id]={values:S.valuesFor(outdated),reviewed:{[fieldId]:S.sourceHash('English')}};
    app.ctSaved[carried.id]={...app.ctSaved[carried.id],reviewed:{[fieldId]:S.sourceHash('Changed English')}};
    assert.deepEqual(progress(),{total:5,resolved:3,percent:60});
    app.ctSaved[blank.id]={values:{[fieldId]:' \t\n'}};
    assert.deepEqual(progress(),{total:5,resolved:2,percent:40},'Ordinary blank saved work is unresolved without approval');
    app._ctWorkUnits=new Map([[blank.id,blank],[whitespace.id,whitespace],[overlap.id,overlap]]);
    assert.deepEqual(progress(),{total:3,resolved:0,percent:0});
    assert.equal(app.ctStatus(blank).missing,true);assert.equal(app.ctStatus(blank).saved,true);
    assert.deepEqual(originals,before,'Progress never mutates original field facts');
});
test('partial ClientText saves retain Missing work without painting the row complete through reloads and scoped saves',async()=>{
    const original=namedUnit('PartialSave','English first',''),second={...original.fields[0],id:'second',source:'English second'},
        optional={...second,id:'optional',kind:'form',form:'DexFour',required:false,originalMissing:false},
        hidden={...second,id:'hidden',source:'',required:false,originalMissing:false};
    original.fields.push(second,optional,hidden);
    const before=clone(original),f=fixture();await f.store.import(scope,{units:[original],assets:[asset]});
    const open=async captured=>listHarness({ctUnits:[original],_ctUnitIndex:new Map([[original.id,original]]),ctSelection:original.id,
        ctWorkspace:{scope:clone(captured)},ctSaved:await f.store.getSaved(captured),_ctStore:f.store}).app;
    const app=await open(scope);app.ctValues=S.valuesFor(original);app.ctValues[fieldId]='First translation';
    app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    assert.equal(await app.ctSave(),true);
    const partial=app.ctStatus(original);
    assert.equal(partial.fields[fieldId].saved,true);assert.equal(partial.fields.second.saved,true,'an explicit blank save remains durable');
    assert.equal(partial.fields.second.missing,true);assert.equal(partial.saved,true,'Saved counts durable work even when Missing overlaps');
    assert.equal(app.ctRowStatusClasses(original).hasChanges,false,'a partial save cannot paint the record green');
    assert.equal(app.ctRowStatusClasses(original).isMissing,true);assert.equal(app.ctNeedsAttention(original),true);
    assert.equal(app.ctCounts.missing,1);assert.equal(app.ctCounts.saved,1);assert.equal(app.ctTone(original),'missing');
    app.ctSelectedFilters=['missing'];assert.equal(app.ctRows[0],original);
    app.ctSelectedFilters=['saved'];assert.equal(app.ctRows[0],original,'Saved remains a durable-work filter');
    app.ctValues.second='Unsaved second translation';assert.equal(app.ctCounts.missing,1,'drafts do not complete the row');
    const reloaded=await open(scope);assert.equal(reloaded.ctNeedsAttention(original),true);assert.equal(reloaded.ctRowStatusClasses(original).hasChanges,false);
    assert.equal(await app.ctSave(),true);assert.equal(app.ctCounts.missing,0);assert.equal(app.ctNeedsAttention(original),false);
    assert.equal(app.ctRowStatusClasses(original).hasChanges,true,'all required fields are complete; unused optional and empty-source fields may remain blank');
    app.ctValues.second=' \t\n';assert.equal(await app.ctSave(),true);
    const cleared=await open(scope);assert.equal(cleared.ctCounts.missing,1);assert.equal(cleared.ctNeedsAttention(original),true);
    assert.equal(cleared.ctRowStatusClasses(original).hasChanges,false);assert.equal(cleared.ctStatus(original).fields.second.saved,true);
    for(const changed of [{accountId:'bob'},{game:'poe1'},{branchId:'other'},{versionId:'v2'},{groupId:'other'},{language:'French'}]){
        const isolated=await open({...scope,...changed});assert.equal(isolated.ctCounts.saved,0);assert.equal(isolated.ctCounts.missing,1);
        assert.equal(isolated.ctStatus(original).fields[fieldId].missing,true);assert.equal(isolated.ctRowStatusClasses(original).hasChanges,false);
    }
    assert.deepEqual(await f.store.getUnit(scope,original.id),S.normalizeUnit(before),'saving never changes immutable field requirements');
});
test('draft queues capture unit/scope revisions and serialize subsequent edits against their own head',async()=>{
    const first=deferred(),calls=[],{app}=harness();app.ctDraftDirty=true;
    app._ctStore={async putDraft(captured,id,input,options){calls.push({captured,id,input,options});if(calls.length===1)await first.promise;return {revision:calls.length};}};
    app.ctValues={[fieldId]:'First'};const a=app.ctFlushDraft();
    app.ctValues={[fieldId]:'Second'};const b=app.ctFlushDraft();await settle();
    assert.equal(calls.length,1);assert.equal(calls[0].options.expectedRevision,null);
    first.resolve();assert.equal(await a,true);assert.equal(await b,true);
    assert.equal(calls[1].options.expectedRevision,1);assert.equal(app._ctDraftRevision,2);
    await app.ctFlushDraft();assert.equal(calls.length,2,'Identical text and reviews do not rewrite a checkpoint');
    app.ctValues={[fieldId]:'Captured old group'};const c=app.ctFlushDraft();
    app.ctWorkspace={scope:{...scope,groupId:'other'}};app._ctDraftRevision=99;await c;
    assert.equal(calls[2].captured.groupId,'group1');assert.equal(calls[2].options.expectedRevision,2);
    assert.equal(app._ctDraftRevision,99,'Late old-unit checkpoint cannot publish into the new selection');
});

function enableHistory(h) {
    h.app.ctLoadHistory=h.mixin.methods.ctLoadHistory.bind(h.app);
    Object.defineProperty(h.app,'ctHistoryChoices',{get:()=>h.mixin.computed.ctHistoryChoices.call(h.app)});
    Object.defineProperty(h.app,'ctHistoryComparison',{get:()=>h.mixin.computed.ctHistoryComparison.call(h.app)});
    Object.defineProperty(h.app,'ctHistoryPreviousProvenance',{get:()=>h.mixin.computed.ctHistoryPreviousProvenance.call(h.app)});
    return h;
}
test('history normalizes local and shared before/after values with verified raw field context',async()=>{
    const h=enableHistory(harness({ctHistoryCharacters:true})),{app,window,original}=h,requests=[],calls=[];
    original.fields[0].source='Thai ไทย@literal\\nactual\n<script>alert(1)</script>';
    original.fields.push({id:'gender',name:'Gender',kind:'gender',source:'',target:'M',required:false},
        {id:'form-ms',name:'Name',kind:'form',form:'MS',source:'Male {0}',target:'Old MS',required:false});
    original.developerNotes='Developer <img src=x onerror=alert(1)> note';
    app.ctValues=S.valuesFor(original);app.ctValues[fieldId]='Current draft';
    app.managedOnlineAvailable=true;app.cloudCanAccessAllLanguages=true;
    app._ctStore={async listHistory(){return[{id:'job-1',unitId:original.id,createdAt:10,before:null,
        after:{values:{[fieldId]:'Literal \\n and real\n@<img>',gender:'F','form-ms':'New MS'},reviewed:{}}}];}};
    app._cloud={async request(route){requests.push(route);return{history:[{id:7,createdAt:'2026-10-10T00:00:00Z',actor:{name:'Translator'},
        before:{id:original.id,values:{[fieldId]:'Shared before'}},after:{id:original.id,values:{[fieldId]:'Shared after'}}}],nextCursor:null};}};
    window.Diff={diffChars(before,after){calls.push({before,after});return before===after?[{value:before}]:[{value:before,removed:true},{value:after,added:true}];}};
    assert.equal(await app.ctLoadHistory(),true);assert.equal(app.ctHistory.length,2);
    assert.match(requests[0],new RegExp('/units/'+encodeURIComponent(original.id)+'/history\\?language=Thai&limit=50'));
    const local=app.ctHistory.find(entry=>entry.origin==='local'),shared=app.ctHistory.find(entry=>entry.origin==='shared');
    assert.equal(local.before.values[fieldId],original.fields[0].target);
    assert.equal(shared.before.values[fieldId],'Shared before');assert.equal(shared.after.values[fieldId],'Shared after');
    assert.equal(app.ctPickHistory(local),true);
    const diff=app.ctHistoryComparison;
    assert.equal(diff.rows[0].beforeSource,original.fields[0].source);assert.equal(diff.rows[0].afterSource,original.fields[0].source);
    assert.equal(diff.rows[0].afterTarget,'Literal \\n and real\n@<img>');
    assert.equal(diff.rows.find(row=>row.kind==='gender').afterTarget,'F');
    assert.equal(diff.rows.find(row=>row.form==='MS').afterTarget,'New MS');assert.equal(diff.notes[0].value,original.developerNotes);
    assert.ok(calls.some(call=>call.after==='Literal \\n and real\n@<img>'));
    app.ctHistoryWhitespace=true;
    assert.equal(app.ctHistoryDisplay('x@\\n y\nz'),'x@\\n·y↵\nz');
    const ctHistory=window.EditorComponents.FieldToolbar.template;
    assert.ok(ctHistory.includes('{{ controller.display(part.value) }}'));assert.equal(ctHistory.includes('v-html'),false,'CT history uses Vue text interpolation to escape source, notes and target HTML');
    app.ctHistoryCompareA=shared.key+':before';app.ctHistoryCompareB=local.key+':after';
    assert.equal(app.ctHistoryComparison.rows[0].beforeTarget,'Shared before');
    assert.equal(app.ctHistoryComparison.rows[0].afterTarget,local.after.values[fieldId]);
});
test('older history expands local rows and follows the shared cursor without duplicate or empty-page loss',async()=>{
    const {app,original}=enableHistory(harness()),limits=[],routes=[];
    app.managedOnlineAvailable=true;app.cloudCanAccessAllLanguages=true;
    const local=Array.from({length:101},(_,index)=>({id:'local-'+index,unitId:original.id,createdAt:index+1,after:{values:{[fieldId]:'Text '+index}}}));
    app._ctStore={async listHistory(_scope,_id,options){limits.push(options.limit);return local.slice(0,options.limit);}};
    app._cloud={async request(route){routes.push(route);return routes.length===1
        ?{history:[{id:11,createdAt:1000,after:{id:original.id,values:{[fieldId]:'Remote'}}}],nextCursor:'11'}
        :{history:[],nextCursor:null};}};
    await app.ctLoadHistory();assert.equal(app.ctHistory.length,101);assert.equal(app.ctHistoryLocalMore,true);assert.equal(app.ctHistoryCursor,'11');
    await app.ctLoadOlderHistory();assert.equal(app.ctHistory.length,102);assert.equal(app.ctHistoryLocalMore,false);assert.equal(app.ctHistoryCursor,null);
    assert.deepEqual(limits,[101,201]);assert.match(routes[1],/&cursor=11$/);
    assert.equal(app.ctHistory.filter(entry=>entry.key==='shared:11').length,1);
});
test('late history loads cannot replace another unit, account or group timeline',async()=>{
    for(const changed of ['unit','account','group']){
        const {app,original}=enableHistory(harness()),pending=deferred(),entered=deferred();
        app._ctStore={async listHistory(){entered.resolve();return pending.promise;}};
        const loading=app.ctLoadHistory();await entered.promise;
        if(changed==='unit')app.ctSelection='other-unit';
        else {app.ctWorkspace={scope:{...scope,[changed==='account'?'accountId':'groupId']:'other'}};if(changed==='account')app.managedCatalogScope='bob:poe2';}
        const current=[{key:'current-scope-history'}];app.ctHistory=current;app.ctHistoryLoading=true;
        pending.resolve([{id:'old',unitId:original.id,after:{values:{[fieldId]:'Old'}}}]);
        assert.equal(await loading,false);assert.equal(app.ctHistory,current);assert.equal(app.ctHistoryLoading,true);
    }
});
test('confirmed history restore creates an exact durable saved revision and retains only current field review hashes',async()=>{
    const f=fixture(),{app,original}=enableHistory(harness());await f.store.import(scope,{units:[original],assets:[asset]});
    const saved=await f.store.save(scope,original.id,{jobId:'saved',values:{[fieldId]:'Committed'},reviewed:{}});
    app.ctSaved={[original.id]:saved.saved};app.ctValues={...saved.saved.values};app._ctEditRevision=saved.saved.revision;app._ctStore=f.store;app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    const confirmations=[];app.appConfirm=async(message,options)=>{confirmations.push({message,options});return true;};
    const raw='Restored @literal\\nreal\n<script>x</script>';
    app._ctStore={...f.store,async listHistory(){return[{id:'valid',unitId:original.id,createdAt:1,after:{values:{[fieldId]:raw,removed:'Do not restore'},reviewed:{[fieldId]:S.sourceHash(original.fields[0].source),removed:'hash'}}},
        {id:'stale',unitId:original.id,createdAt:2,after:{values:{[fieldId]:'Older'},reviewed:{[fieldId]:'f'.repeat(64)}}}];}};
    await app.ctLoadHistory();const valid=app.ctHistory.find(entry=>entry.id==='valid');
    assert.equal(await app.ctRestoreHistory(valid),true);
    assert.equal(app.ctValues[fieldId],raw);assert.equal(app.ctValues.removed,undefined);
    assert.equal(app.ctReviewed[fieldId],S.sourceHash(original.fields[0].source));assert.equal(app.ctReviewed.removed,undefined);
    assert.match(confirmations[0].message,/new saved revision/);assert.equal(confirmations[0].options.confirmLabel,'Restore revision');
    assert.equal(await f.store.getDraft(scope,original.id),undefined,'confirmed successful restore consumes its own checkpoint');
    const restored=(await f.store.getSaved(scope))[original.id],history=await f.store.listHistory(scope,original.id),outbox=await f.store.getOutbox(scope);
    assert.equal(restored.values[fieldId],raw);assert.equal(restored.origin,'restore');assert.equal(restored.revision,saved.saved.revision+1);
    const restoreEvent=history.find(entry=>entry.origin==='restore');assert.ok(restoreEvent);assert.equal(restoreEvent.before.values[fieldId],'Committed');assert.equal(restoreEvent.after.values[fieldId],raw);
    assert.equal(outbox.at(-1).origin,'restore');assert.equal((await f.store.getUnit(scope,original.id)).fields[0].target,original.fields[0].target,'restore keeps the workbook baseline immutable');
    await settle();
    assert.equal(await app.ctRestoreHistory(app.ctHistory.find(entry=>entry.id==='stale')),true);
    assert.deepEqual(clone(app.ctReviewed),{});
});

test('confirmed history restores hidden class variants in one saved revision without changing display selections',async()=>{
    const original=classVariantUnit(),hidden=original.fields.find(field=>field.form==='IntFour'),f=fixture(),
        {app,mixin}=enableHistory(keyboardHarness(original));await f.store.import(scope,{units:[original],assets:[{...asset,role:'gender'}]});
    const oldValues={...S.valuesFor(original),[hidden.id]:'Old@literal\\n\n[Keyword] {0}'},newValues={...oldValues,[hidden.id]:'New@literal\\n\n[Keyword] {0}'};
    await f.store.save(scope,original.id,{jobId:'old',values:oldValues,reviewed:{[hidden.id]:S.sourceHash(hidden.source)}});
    const saved=await f.store.save(scope,original.id,{jobId:'new',values:newValues,reviewed:{}});
    app._ctStore=f.store;
    // keyboardHarness substitutes a no-op checkpoint for navigation tests;
    // restore exercises the actual durable command instead.
    app.ctFlushDraft=mixin.methods.ctFlushDraft.bind(app);
    app.ctSaved={[original.id]:saved.saved};app._ctEditRevision=saved.saved.revision;app.ctValues=newValues;app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctInitializeVariants();
    const group=app.ctFieldGroups[0];app.ctSelectVariant(group,group.fields.find(field=>field.form==='StrFourb').id,{focus:false});
    const selected=app.ctSelectedVariant(group);assert.notEqual(selected.id,hidden.id);
    const outbox=clone(await f.store.getOutbox(scope)),history=clone(await f.store.listHistory(scope,original.id));
    await app.ctLoadHistory();const entry=app.ctHistory.find(entry=>entry.after.values[hidden.id]===oldValues[hidden.id]);assert.ok(entry);
    assert.equal(await app.ctRestoreHistory(entry),true);const restored=(await f.store.getSaved(scope))[original.id];
    assert.equal(restored.values[hidden.id],oldValues[hidden.id]);assert.equal(restored.reviewed[hidden.id],S.sourceHash(hidden.source));
    assert.equal(Object.keys(restored.values).length,original.fields.length);assert.equal(app.ctSelectedVariant(group).id,selected.id);
    assert.equal(app.ctDefaultForms(group).every(field=>app.ctDisplayedFields().includes(field)),true);assert.equal(app.ctDisplayedFields().includes(hidden),false);
    assert.equal(await f.store.getDraft(scope,original.id),undefined);assert.equal(restored.origin,'restore');
    const queued=await f.store.getOutbox(scope);assert.equal(queued.length,outbox.length,'unclaimed sparse work coalesces per ID');assert.equal(queued[0].origin,'restore');
    assert.equal(queued[0].values[hidden.id],oldValues[hidden.id]);assert.equal((await f.store.listHistory(scope,original.id)).length,history.length+1);
});
test('history restore cancellation and late confirmation cannot replace a newer draft or scoped editor',async()=>{
    for(const change of ['cancel','text','account','group','unit']){
        const {app,original}=enableHistory(harness()),held=deferred();
        app._ctStore={async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Historical'}}}];}};
        await app.ctLoadHistory();const entry=app.ctHistory[0],before=app.ctValues;let checkpoints=0,saves=0;
        app.appConfirm=()=>held.promise;app.ctFlushDraft=async()=>{checkpoints++;return true;};app.ctSave=async()=>{saves++;return true;};
        const restoring=app.ctRestoreHistory(entry);await settle();
        if(change==='text')app.ctValues[fieldId]='New typing';
        else if(change==='unit')app.ctSelection='other';
        else if(['account','group'].includes(change))app.ctWorkspace={scope:{...scope,[change==='account'?'accountId':'groupId']:'replacement'}};
        held.resolve(change!=='cancel');assert.equal(await restoring,false,change);assert.equal(app.ctValues,before);assert.equal(checkpoints,0);assert.equal(saves,0);
        assert.equal(app.ctValues[fieldId],change==='text'?'New typing':original.fields[0].target);
    }
});

test('explicit choices and source review are blocked only for the generating field; record restores block on any field',()=>{
    const {app,original}=harness(),active=original.fields[0],other={...active,id:'other-field',name:'Other',sourceCell:'B3',targetCell:'C3'};
    original.fields.push(other);app.ctValues[other.id]='Other draft';let queued=0;app.ctQueueDraft=()=>queued++;
    app.ctMtlBusy=field=>field?.id===active.id;
    const blocked={fieldId:active.id,local:'Previous',upstream:'Incoming'},available={fieldId:other.id,local:'Other previous',upstream:'Other incoming'};
    app.ctChoices=[blocked,available];const values=clone(app.ctValues),reviews=clone(app.ctReviewed);
    assert.equal(app.ctChoiceDisabled(blocked),true);assert.equal(app.ctChoiceDisabled(available),false);
    for(const side of ['local','remote'])assert.equal(app.ctChooseAlternative(blocked,side),false);
    assert.equal(app.ctMarkReviewed(active),false);assert.deepEqual(clone(app.ctValues),values);assert.deepEqual(clone(app.ctReviewed),reviews);
    assert.equal(app.ctChoices.length,2);assert.equal(queued,0);assert.equal(app.ctDraftDirty,false);
    assert.equal(app.ctHistoryRestoreBlocked(),true);assert.equal(app.ctFieldToolbar(other,'translation').restoreDisabled,true);
    assert.equal(app.ctChooseAlternative(available,'local'),true);assert.equal(app.ctValues[other.id],'Other previous');assert.equal(app.ctChoices.length,1);
    assert.equal(app.ctValues[active.id],values[active.id]);assert.equal(queued,1);
    other.kind='form';other.form='StrFourb';app.ctMtlBusy=field=>field?.id===other.id;
    assert.equal(app.ctChoiceDisabled(blocked),false,'An unaffected field stays editable');
    assert.equal(app.ctFieldToolbar(active,'translation').restoreDisabled,true,'A hidden variant request still blocks whole-record restore');
});

test('history restore cannot alter drafts, choices or Saved work when MTL starts before or during its awaits',async()=>{
    for(const stage of ['before','confirm','confirm-completed','checkpoint','detach']){
        const f=fixture(),{app,original}=enableHistory(harness()),mtl=require('../public/clientTextMtlUi.js').mixin.methods,
            entered=deferred(),held=deferred();let busy=false,confirmed=0,checkpoints=0,replaced=0,saves=0;
        await f.store.import(scope,{units:[original],assets:[asset]});
        const saved=await f.store.save(scope,original.id,{jobId:'before-history-'+stage,values:{[fieldId]:'Committed before restore'},reviewed:{}});
        app.ctSaved={[original.id]:saved.saved};app.ctValues={[fieldId]:'Original ordinary draft'};app.ctReviewed={};app.ctDraftDirty=true;
        app.ctChoices=[{fieldId,local:'Preserved choice',upstream:'Incoming choice'}];
        app._ctStore={...f.store,async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Historical replacement'},reviewed:{}}}];}};
        await app.ctLoadHistory();const entry=app.ctHistory[0];app.ctMtlBusy=()=>busy;
        app.ctMtlUnitRequestVersion=mtl.ctMtlUnitRequestVersion.bind(app);app.ctMtlNoteRequest=mtl.ctMtlNoteRequest.bind(app);
        app.appConfirm=async()=>{confirmed++;if(stage.startsWith('confirm')){entered.resolve();return held.promise;}return true;};
        app.ctFlushDraft=async()=>{checkpoints++;if(stage==='checkpoint'){entered.resolve();return held.promise;}return true;};
        app.ctMtlUnderlyingReplaced=async()=>{replaced++;if(stage==='detach'){entered.resolve();return held.promise;}};
        app.ctSave=async()=>{saves++;return true;};
        const before=JSON.stringify([app.ctValues,app.ctReviewed,app.ctChoices,app.ctSaved,app.ctDraftDirty]),
            durable=JSON.stringify([await f.store.getSaved(scope),await f.store.listHistory(scope,original.id),await f.store.getOutbox(scope)]);
        if(stage==='before')busy=true;
        const pending=app.ctRestoreHistory(entry);
        if(stage!=='before'){
            await entered.promise;busy=true;app.ctMtlNoteRequest(original);
            if(stage==='confirm-completed')busy=false;
            held.resolve(true);
        }
        assert.equal(await pending,false,stage);assert.equal(saves,0,stage+': restore never saves while generation intervenes');
        assert.equal(JSON.stringify([app.ctValues,app.ctReviewed,app.ctChoices,app.ctSaved,app.ctDraftDirty]),before,stage+': editor snapshot is unchanged');
        assert.equal(JSON.stringify([await f.store.getSaved(scope),await f.store.listHistory(scope,original.id),await f.store.getOutbox(scope)]),durable,stage+': durable Saved/history/outbox are unchanged');
        if(stage==='before'){assert.equal(confirmed,0);assert.equal(checkpoints,0);assert.equal(replaced,0);}
        if(stage.startsWith('confirm')){assert.equal(checkpoints,0);assert.equal(replaced,0);}
        if(stage==='checkpoint')assert.equal(replaced,0);
    }
});

test('history restore requires the shared API capability but local restore uses the same confirmed save command',async()=>{
    for(const policy of [{}, {clientTextSaveOrigins:['save']}]){
        const {app,original}=enableHistory(harness({ctPolicy:policy}));
        app._ctStore={async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Historical'}}}];}};
        await app.ctLoadHistory();let confirmed=0;app.appConfirm=async()=>{confirmed++;return true;};
        const values=app.ctValues;assert.equal(await app.ctRestoreHistory(app.ctHistory[0]),false);assert.equal(app.ctValues,values);
        assert.equal(confirmed,0);assert.match(app.ctHistoryError,/API.*support.*restore/);
    }
    const {app,original}=enableHistory(harness({ctPolicy:{},ctWorkspace:{scope:{...scope,groupId:'local:group'}}}));
    app._ctStore={async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Local raw@value\\n\r\nrestored'}}}];}};
    await app.ctLoadHistory();app.ctFlushDraft=async()=>true;const calls=[];
    app.ctSave=async(close,options)=>{calls.push({close,options,values:clone(app.ctValues)});return true;};
    assert.equal(await app.ctRestoreHistory(app.ctHistory[0]),true);assert.deepEqual(clone(calls[0].options),{origin:'restore'});
    assert.equal(calls[0].close,false);assert.equal(calls[0].values[fieldId],'Local raw@value\\n\r\nrestored');
});

test('a failed confirmed restore retains its exact recoverable checkpoint and retry command',async()=>{
    const f=fixture(),{app,original}=enableHistory(harness());await f.store.import(scope,{units:[original],assets:[asset]});
    const raw='Recoverable@raw\\n\r\nrestore';app.ctSync=()=>{};app.ctLoadMemory=()=>{};
    app._ctStore={...f.store,async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:raw}}}];},async save(){throw Error('Storage unavailable');}};
    await app.ctLoadHistory();assert.equal(await app.ctRestoreHistory(app.ctHistory[0]),false);
    assert.equal(app.ctValues[fieldId],raw);assert.equal(app.ctDraftDirty,true);assert.equal((await f.store.getDraft(scope,original.id)).values[fieldId],raw);
    assert.equal(app._ctSaveJob.command.origin,'restore');assert.match(app.ctError,/Storage unavailable/);
    const command=clone(app._ctSaveJob.command);app._ctStore.save=async(captured,id,input)=>{assert.deepEqual(clone(input),command);return f.store.save(captured,id,input);};
    assert.equal(await app.ctSave(),true,'retry resolves the captured restore command even when ordinary Save is chosen');
    assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],raw);assert.equal((await f.store.listHistory(scope,original.id)).at(-1).origin,'restore');
});

test('history restore refuses stale rows and rechecks unit/account/group after draft preservation',async()=>{
    for(const changed of ['unit','account','group']){
        const {app,original}=enableHistory(harness()),held=deferred(),entered=deferred();
        app._ctStore={async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Historical'}}}];}};
        await app.ctLoadHistory();const entry=app.ctHistory[0];
        app.ctFlushDraft=async()=>{entered.resolve();return held.promise;};
        const restoring=app.ctRestoreHistory(entry);await entered.promise;
        if(changed==='unit')app.ctSelection='other-unit';else app.ctWorkspace={scope:{...scope,[changed==='account'?'accountId':'groupId']:'other'}};
        app.ctValues={[fieldId]:'Current scoped text'};held.resolve(true);
        assert.equal(await restoring,false);assert.equal(app.ctValues[fieldId],'Current scoped text');
        assert.equal(app.ctPickHistory(entry),false);assert.equal(await app.ctRestoreHistory(entry),false);
    }
});
test('history restore preserves text typed while an earlier draft checkpoint is pending',async()=>{
    const {app,original}=enableHistory(harness()),held=deferred(),entered=deferred();
    app._ctStore={async listHistory(){return[{id:'entry',unitId:original.id,after:{values:{[fieldId]:'Historical'}}}];}};
    await app.ctLoadHistory();app.ctFlushDraft=async()=>{entered.resolve();return held.promise;};
    const restoring=app.ctRestoreHistory(app.ctHistory[0]);await entered.promise;
    app.ctValues[fieldId]='Newly typed text';held.resolve(true);
    assert.equal(await restoring,false);assert.equal(app.ctValues[fieldId],'Newly typed text');
});
test('Save clears both review acceptance claims before newer typing can checkpoint while review refreshes are pending',async()=>{
    const {app,original}=harness(),entered=deferred(),commit=deferred(),refresh=deferred(),checkpoint=deferred();
    app.ctValues[fieldId]='Submitted text';app.ctDraftDirty=true;app.ctFlushDraft=async()=>true;
    app._ctMtlAcceptanceClaims={[original.id]:[{candidateId:'old-mtl'}]};app._ctTmClaims={[original.id]:[{candidateId:'old-tm'}]};
    app._ctStore={async save(_scope,_id,command){entered.resolve();await commit.promise;return{saved:{unitId:original.id,values:clone(command.values),reviewed:{},saved:true,revision:1}};}};
    app.ctMtlSaved=async()=>{delete app._ctMtlAcceptanceClaims[original.id];await refresh.promise;};
    app.ctTmSaved=async()=>{delete app._ctTmClaims[original.id];await refresh.promise;};
    app.ctQueueDraft=()=>setTimeout(()=>checkpoint.resolve({text:app.ctValues[fieldId],mtl:app._ctMtlAcceptanceClaims[original.id]||[],tm:app._ctTmClaims[original.id]||[]}),0);
    app.ctSync=()=>{};app.ctLoadMemory=()=>{};app.ctRefreshDraftSummaries=()=>{};
    const saving=app.ctSave();await entered.promise;app.ctValues[fieldId]='Newer typing';commit.resolve();
    const captured=await checkpoint.promise;
    assert.deepEqual(captured,{text:'Newer typing',mtl:[],tm:[]});
    refresh.resolve();assert.equal(await saving,false);assert.equal(app.ctValues[fieldId],'Newer typing');
});

test('uncertain saves replay the exact receipt command and retain subsequently typed text',async()=>{
    const f=fixture();await f.store.import(scope,{units:[unit()],assets:[asset]});const {app,original}=harness();
    const commands=[];let fail=true;app._ctStore={...f.store,async save(captured,id,command){commands.push(clone(command));const result=await f.store.save(captured,id,command);if(fail){fail=false;throw new Error('Uncertain completion');}return result;}};
    app.ctSync=()=>{};app.ctValues={[fieldId]:'First authored text'};app.ctDraftDirty=true;
    assert.equal(await app.ctSave(),false);const pending=app._ctSaveJob;assert.ok(pending.command);
    app.ctValues={[fieldId]:'Newer unsaved editor text'};app.ctDraftDirty=true;
    assert.equal(await app.ctSave(true),false);assert.deepEqual(commands[1],commands[0]);
    assert.equal(app.ctValues[fieldId],'Newer unsaved editor text');assert.equal(app.ctDraftDirty,true);assert.equal(app.ctSelection,original.id);
    assert.equal(app.ctSaved[original.id].values[fieldId],'First authored text');assert.equal(app._ctSaveJob,null);
    assert.equal(await app.ctFlushDraft(),true);assert.equal((await f.store.getDraft(scope,original.id)).values[fieldId],'Newer unsaved editor text');
    assert.equal(await app.ctSave(),true);assert.notEqual(commands[2].jobId,commands[0].jobId);
    assert.equal((await f.store.getSaved(scope))[original.id].values[fieldId],'Newer unsaved editor text');
});
test('a known shared recovery rejection clears the Save job and normal blocked Save creates none',async()=>{
    const {app,original}=harness();app.ctFlushDraft=async()=>true;app.ctSync=()=>{};
    app._ctStore={async save(){throw Object.assign(new Error('Explicit shared recovery required'),{code:'CLIENTTEXT_PENDING_RESOLUTION_REQUIRED'});}};
    assert.equal(await app.ctSave(),false);assert.equal(app._ctSaveJob,null);assert.equal(app.ctBusy,false);
    app.ctSaved={[original.id]:{syncRecovery:{state:'rejected'}}};
    assert.equal(await app.ctSave(),false);assert.equal(app._ctSaveJob,null);assert.match(app.ctError,/explicitly reapply/);
});

test('explicit reapply archives editor text typed while its draft checkpoint is still pending',async()=>{
    const {app,original}=harness(),gate=deferred(),entered=deferred();let command;
    app.ctSync=()=>{};app.ctFlushDraft=async()=>{entered.resolve();await gate.promise;return true;};
    app._ctStore={async save(captured,id,input){command=clone(input);return{saved:{unitId:id,values:input.values,reviewed:{},revision:1}};}};
    const saving=app.ctSave(false,{englishValues:{[fieldId]:'Retained work'},pendingResolution:{mode:'reapply',mutationId:'old',editorBeforeValues:clone(app.ctValues)}});
    await entered.promise;app.ctValues[fieldId]='Typed during checkpoint';gate.resolve();assert.equal(await saving,true);
    assert.equal(command.pendingResolution.editorBeforeValues[fieldId],'Typed during checkpoint');assert.equal(app.ctValues[fieldId],'Retained work');
});

test('a lost local approval acknowledgement retries its exact receipt through a newer shared conflict before accepting peer',async()=>{
    const f=fixture(),original=unit('Source','');await f.store.import(scope,{units:[original],assets:[asset]});
    const {app}=harness({_ctUnitIndex:new Map([[original.id,original]]),ctUnits:[original],ctValues:S.valuesFor(original)});
    app.ctPolicy.clientTextEnglishIntent=S.ENGLISH_INTENT_PROTOCOL;app.ctSync=()=>{};const commands=[];let fail=true;
    app._ctStore={...f.store,async save(captured,id,command){commands.push(clone(command));const result=await f.store.save(captured,id,command);if(fail){fail=false;throw Error('Lost approval completion');}return result;}};
    assert.equal(await app.ctChooseEnglish(original.fields[0]),false);assert.ok(app._ctSaveJob);
    await f.store.applyRemote(scope,{events:[{unit:{unitId:original.id,revision:1,values:{[fieldId]:''},reviewed:{},saved:false,englishIntent:{[fieldId]:{state:'active',sourceHash:S.sourceHash('Source'),decisionId:'peer'}}}}],sequence:1});
    app.ctSaved=await f.store.getSaved(scope);app.ctChoices=[{fieldId,local:'',remote:''}];
    assert.equal(await app.ctSave(),true);assert.deepEqual(commands[1],commands[0]);assert.equal(app._ctSaveJob,null);
    assert.equal(app.ctSaved[original.id].englishIntent[fieldId].decisionId,'peer');assert.ok(app.ctPendingSharedRecovery());
    assert.equal(await app.ctResolveSharedPending('accept-peer'),true);assert.equal(app._ctRecoveryJob,null);assert.equal(app.ctRecoveryBusy,false);
    assert.equal(app.ctPendingSharedRecovery(),null);assert.deepEqual(await f.store.getOutbox(scope),[]);
});

test('fencing clears pending job identities before another group opens the same sheet ID',async()=>{
    const {app,original}=harness();app._ctSaveJob={unitId:original.id,scopeKey:Store.scopeKey(scope),id:'old-job',command:{jobId:'old-job'}};
    app.ctFence();assert.equal(app._ctSaveJob,null);assert.equal(app.ctSelection,'');assert.equal(app._ctDraftRevision,null);
    assert.equal(app._ctUnitIndex.size,0);assert.equal(app._ctWorkUnits.size,0);
    const next={...scope,groupId:'other'};app.ctWorkspace={scope:next};app.ctSelection=original.id;app.ctActive=true;app.ctBusy=false;app.ctChoices=[];app.ctUnits=[original];app._ctUnitIndex=new Map([[original.id,original]]);
    app._ctStore={async save(captured,id,command){assert.equal(captured.groupId,'other');assert.notEqual(command.jobId,'old-job');return{saved:{unitId:id,values:command.values,reviewed:command.reviewed,revision:1}};}};
    app.ctSync=()=>{};assert.equal(await app.ctSave(),true);
});
test('cached status rows re-evaluate only changed saved objects and distinguish source groups',()=>{
    const {app,mixin,window,original}=harness();let evaluated=0;
    window.ClientTextState={...S,statusFor(...args){evaluated++;return S.statusFor(...args);}};
    const one=app.ctStatus(original);assert.equal(app.ctStatus(original),one);assert.equal(evaluated,1);
    assert.equal(mixin.computed.ctCounts.call(app).total,1);assert.equal(evaluated,1);
    app.ctSaved={[original.id]:{values:{[fieldId]:'Correction'},reviewed:{}}};
    assert.equal(app.ctStatus(original).revised,true);assert.equal(evaluated,2);
    const next=clone(original);next.fields[0].target='Different original';app.ctStatus(next);assert.equal(evaluated,3);
});
test('coverage refresh failure does not block saved translation synchronization or clear its warning',async()=>{
    const {app}=harness(),calls=[];
    app.ctPolicy={clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextGenericCoverage:S.GENERIC_COVERAGE_PROTOCOL};
    app.ctRefreshSharedSaved=async()=>true;app.ctPresence=async()=>{};app.ctMtlSync=async()=>{};
    app._ctSync={async refreshCoverage(){calls.push('coverage');throw new Error('Completion projection failed');},
        async flush(){calls.push('flush');return{};},async pull(){calls.push('pull');},snapshot(){return {error:'Completion projection failed'};}};
    await app.ctSync();assert.deepEqual(calls,['coverage','flush','pull']);assert.equal(app.ctError,'Completion projection failed');
});

test('unchanged sync remains silent, retains saved identity and actionable conflicts, and fences late requests',async()=>{
    const {app,original}=harness(),saved={unitId:original.id,values:{[fieldId]:'Saved'},reviewed:{},revision:1,serverRevision:1};
    app.ctSaved={[original.id]:saved};app.ctRevision=3;app._ctStore={async getSaved(){return{[original.id]:clone(saved)};}};
    let flushes=0,diagnostics=0;app.ctRefreshDiagnostics=()=>diagnostics++;
    app._ctSync={async flush(){flushes++;return{conflicts:0};},async pull(){},snapshot(){return{error:''};}};
    const before=app.ctSaved;app.ctError='A manual export error';await app.ctSync();
    assert.equal(app.ctSaved,before);assert.equal(app.ctSaved[original.id],saved);assert.equal(app.ctRevision,3);assert.equal(diagnostics,0);assert.equal(app.ctError,'A manual export error');
    app._ctSync.flush=async()=>({conflicts:1});app._ctSync.snapshot=()=>({error:'Choose the conflicting translation'});await app.ctSync();
    assert.equal(app.ctError,'Choose the conflicting translation');assert.equal(app.ctRevision,3);
    const pending=deferred();let pulls=0;app._ctSync={async flush(){flushes++;await pending.promise;return{};},async pull(){pulls++;}};
    const a=app.ctSync(),b=app.ctSync();await settle();assert.equal(flushes,2,'Concurrent polls share one in-flight operation');
    app.ctFence();pending.resolve();await Promise.all([a,b]);assert.equal(pulls,0);assert.equal(Object.keys(app.ctSaved).length,0);assert.equal(app.ctUnits.length,0);assert.equal(app.ctWorkspace,null);assert.equal(app.ctRevision,3);
});

function scanHarness(rows=[namedUnit('Scan','English','Translation')],changes={}) {
    const h=harness({ctUnits:rows,_ctUnitIndex:new Map(rows.map(row=>[row.id,row])),ctSelection:rows[0]?.id || '',lang:scope.language,
        $refs:{},$nextTick:async()=>{},dictionary:[],editorDictionaryRevision:0,...changes});
    h.app.ctRefreshDiagnostics=h.mixin.methods.ctRefreshDiagnostics.bind(h.app);
    return h;
}
function onlyScanChecks(app,...keys) {app.ctScanChecks=Object.fromEntries(app.ctScanTypes.map(type=>[type.key,keys.includes(type.key)]));}

test('ClientText scanner forwards the SD dialog contract and exposes supported CT checks without saving drafts',async()=>{
    const {app,window}=scanHarness(),refs={},unrefs={},controller=app.ctDiagnosticScanController;
    app.sharedEditorController={registerRefs:refs,unregisterRefs:unrefs};
    assert.equal(controller.registerRefs,refs);assert.equal(controller.unregisterRefs,unrefs);
    assert.equal(controller,app.ctDiagnosticScanController);assert.equal(controller.diagnosticScanTypes,app.ctScanTypes);
    assert.deepEqual(Array.from(app.ctScanTypes,type=>type.key),['whitespace','dash','tagSyntax','variables','keywords','decorations','consistency','terminology','substitutions','controls']);
    assert.equal(controller.diagnosticScanChecks.terminology,false);assert.equal(controller.diagnosticScanChecks.consistency,true);
    assert.match(controller.diagnosticScanDescription,/all loaded records.*Local drafts are excluded/);assert.equal(controller.openDiagnosticResultLabel,'Open record');
    assert.equal(controller.diagnosticScanProgressLabel,'Records scanned');assert.equal('diagnosticScanProgressLabel' in controller,true);
    assert.equal(controller.diagnosticScanUnitLabel(1),'record');assert.equal(controller.diagnosticScanUnitLabel(0),'records');
    controller.diagnosticScanResultsPage=3;assert.equal(app.ctScanResultsPage,3);
    app.ctSave=()=>assert.fail('a diagnostic scan cannot save');app.ctFlushDraft=()=>assert.fail('a diagnostic scan cannot stage drafts');
    app.ctValues[fieldId]='unsaved [Broken';app.ctDraftDirty=true;const before=clone(app.ctUnits);
    assert.equal(await controller.startDiagnosticScan(),true);assert.equal(app.ctBusy,false);assert.equal(app.ctScanDone,true);
    assert.deepEqual(app.ctUnits,before);assert.equal(app.ctValues[fieldId],'unsaved [Broken');assert.equal(app.ctDraftDirty,true);
    assert.equal(controller.diagnosticScanResultFiles.length,0);assert.equal(controller.diagnosticScanPercent,100);
    assert.match(window.EditorComponents.DiagnosticScan.template,/entry.label \|\| entry.filepath/);
});
test('ClientText scan categories reuse SD whitespace and dash checks and select precise CT token kinds',async()=>{
    const row=namedUnit('Categories','[Power] {0} <red> <<button_x>> <continue>','  Incorrect -text  '),{app}=scanHarness([row]);
    for(const [key,kind] of [['variables','variable'],['keywords','keyword'],['decorations','format'],['substitutions','substitution'],['controls','control']]) {
        onlyScanChecks(app,key);assert.equal(await app.ctStartScan(),true);
        assert.deepEqual(Array.from(app.ctDiagnostics[row.id],issue=>issue.kind),[kind],key+' excludes every other token identity category');
        assert.equal(app.ctDiagnostics[row.id][0].severity,kind==='format'?'warning':'error');
    }
    onlyScanChecks(app,'whitespace');await app.ctStartScan();assert.ok(app.ctDiagnostics[row.id].length);assert.ok(app.ctDiagnostics[row.id].every(issue=>!issue.kind && /space/.test(issue.code)));
    onlyScanChecks(app,'dash');await app.ctStartScan();assert.ok(app.ctDiagnostics[row.id].some(issue=>/dash/.test(issue.code)));assert.ok(app.ctDiagnostics[row.id].every(issue=>!issue.kind));
    row.fields[0].target='[Broken';onlyScanChecks(app,'tagSyntax');await app.ctStartScan();assert.ok(app.ctDiagnostics[row.id].some(issue=>issue.code==='missing-closing-tag'));
    onlyScanChecks(app);assert.equal(app.ctHasScanSelection,false);assert.equal(await app.ctStartScan(),undefined);
});
test('ClientText scans count styling differences as warnings and refresh them after a committed correction',async()=>{
    const row=namedUnit('Styling','Dialogue','<b>{Texte}'),{app}=scanHarness([row]);
    onlyScanChecks(app,'tagSyntax','variables','keywords','decorations','substitutions','controls');
    assert.equal(await app.ctStartScan(),true);
    assert.equal(app.ctScanErrorFileCount,0);assert.equal(app.ctScanWarningFileCount,1);
    assert.equal(app.ctScanIssueCounts.errors,0);assert.equal(app.ctScanIssueCounts.warnings,1);
    const result=app.ctScanResultFiles[0].result;
    assert.equal(result.errorCount,0);assert.equal(result.warningCount,1);
    const issue=app.ctDiagnostics[row.id][0];assert.equal(issue.kind,'format');assert.equal(issue.level,'warning');assert.equal(issue.severity,'warning');
    row.fields[0].target='Texte';await app.ctRefreshDiagnostics([row.id]);
    assert.equal(app.ctScanDone,true);assert.equal(app.ctScanErrorFileCount,0);assert.equal(app.ctScanWarningFileCount,0);
});

test('ClientText scans ignore optional audio metadata while checking real keywords, variables and Dictionary terms',async()=>{
    const markers=['[NOAUDIO]','[NO AUDIO]','[OLD AUDIO]','[AUDIOTEST]'];
    const rows=markers.flatMap((marker,index)=>[
        namedUnit('Prefix'+index,marker+' Dialogue [Power] {0}','Dialogue [Power|Force] {0}'),
        namedUnit('Embedded'+index,'Dialogue '+marker+' [Power] {0}','Dialogue [Power|Force] {0}'),
        namedUnit('Retained'+index,marker+' Dialogue [Power] {0}',marker+' Dialogue [Power|Force] {0}')]);
    const broken=namedUnit('ActualMismatch','[AUDIOTEST] Dialogue [Power] {0}','Dialogue [Wrong] {1}'),
        ordinary=namedUnit('OrdinaryAudioWord','[OLD AUDIO] Audio [Power]','Audio [Power|Force]'),
        lookalike=namedUnit('RealKeyword','[AUDIOTEST|Visible] Dialogue','Dialogue');
    rows.push(broken,ordinary,lookalike);
    const {app}=scanHarness(rows),before=clone(rows);
    app.getActiveDictionaryEntries=()=>[...markers.map(marker=>({find:marker.slice(1,-1),replace:'Should never be required'})),
        {find:'Power',replace:'Force'},{find:'Audio',replace:'Son'}];
    onlyScanChecks(app,'tagSyntax','keywords','variables','terminology');
    assert.equal(await app.ctStartScan(),true);
    for(const row of rows.slice(0,markers.length*3))assert.equal(app.ctDiagnostics[row.id].length,0,row.recordId);
    assert.deepEqual(Array.from(app.ctDiagnostics[broken.id].filter(issue=>issue.code==='clienttext-token-identity'),issue=>issue.kind).sort(),['keyword','variable']);
    assert.ok(app.ctDiagnostics[ordinary.id].some(issue=>issue.code==='dictionary-terminology' && issue.sourceTerm==='Audio'));
    assert.ok(app.ctDiagnostics[lookalike.id].some(issue=>issue.code==='clienttext-token-identity' && issue.kind==='keyword'));
    assert.deepEqual(rows,before,'diagnostic exclusions never rewrite raw workbook source or translation');
    const raw='🦁 [AUDIOTEST] Dialogue\r\n[Power|Force] {0}',masked=S.maskAudioMarkers(raw);
    assert.equal(masked.length,raw.length);assert.equal(masked.indexOf('[Power|Force]'),raw.indexOf('[Power|Force]'));
    assert.equal(masked,'🦁 '+ ' '.repeat('[AUDIOTEST]'.length)+' Dialogue\r\n[Power|Force] {0}');
});

test('ClientText consistency compares dialogue independently of one exact audio prefix',async()=>{
    const rows=['','[NOAUDIO] ','[NO AUDIO] ','[OLD AUDIO] ','[AUDIOTEST] '].map((prefix,index)=>namedUnit('Equivalent'+index,prefix+'Dialogue','Same translation')),
        different=namedUnit('Different','[AUDIOTEST] Changed dialogue','Other translation'),
        strict=namedUnit('Repeated','[AUDIOTEST] [NOAUDIO] Dialogue','Other translation');
    const {app}=scanHarness([...rows,different,strict]);onlyScanChecks(app,'consistency');
    await app.ctStartScan();assert.equal(app.ctScanIssueCounts.warnings,0);
    rows[0].fields[0].target='Conflicting translation';await app.ctStartScan();
    for(const row of rows)assert.ok(app.ctDiagnostics[row.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.equal(app.ctDiagnostics[different.id].length,0);assert.equal(app.ctDiagnostics[strict.id].length,0);
});

test('scanner reads exact committed raw values across hidden worklist records and excludes hidden English, audio, Gender and NONEXISTENT forms',async()=>{
    const first=namedUnit('First','[Power]@literal\\n\r\n{0}','original [Power] {0}'),hidden=namedUnit('Hidden','[Power] {0}','saved without tags'),
        excluded=blankEnglishUnit('Excluded','[Power] {0}'),{app,window}=scanHarness([first,hidden,excluded],{ctSearch:'no matching records',ctSheet:'not a sheet',ctSelectedFilters:[],ctFilter:'missing'});
    excluded.fields[1].kind='form';excluded.fields[1].target='NONEXISTENT';excluded.fields[1].form='M';
    excluded.fields.push({...excluded.fields[0],id:'audio',source:'[NOAUDIO]',target:'[Broken',kind:'text'},
        {...excluded.fields[0],id:'gender',source:'[Power]',target:'[Broken',kind:'gender'});
    const accepted=' raw@literal\\n\r\n[Power|คำ] {0} ',draft='unsaved [Broken';app.ctSaved={[first.id]:{values:{[fieldId]:accepted}}};app.ctValues={[fieldId]:draft};app.ctDraftDirty=true;
    let inputs=[];const analyze=window.TranslationDiagnostics.analyze;window.TranslationDiagnostics={...window.TranslationDiagnostics,analyze(text,options){inputs.push(text);return analyze(text,options);}};
    onlyScanChecks(app,'whitespace','tagSyntax','variables','keywords');const original=clone(app.ctUnits),saved=clone(app.ctSaved);
    assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanTotal,3);assert.deepEqual(inputs,[accepted,hidden.fields[0].target]);
    assert.equal(app.ctDiagnostics[excluded.id].length,0);assert.ok(app.ctDiagnostics[hidden.id].some(issue=>issue.code==='clienttext-token-identity'));
    assert.deepEqual(app.ctUnits,original);assert.deepEqual(app.ctSaved,saved);assert.equal(app.ctValues[fieldId],draft);
});
test('optional ClientText consistency and terminology stay manual and preserve results across Dictionary edits',async()=>{
    const first=namedUnit('One','Power','Incorrect'),second=namedUnit('Two','Power','Force'),{app,mixin}=scanHarness([first,second]);
    let entries=[{find:'Power',replace:'Force'}];
    app.getActiveDictionaryEntries=()=>entries;let runs=0;const scan=app.ctScan;app.ctScan=(...args)=>{runs++;return scan(...args);};
    onlyScanChecks(app,'consistency');await app.ctStartScan();assert.equal(app.ctScanWarningFileCount,2);assert.equal(app.ctScanDictionaryStale,false);
    app.editorDictionaryRevision++;mixin.watch.editorDictionaryRevision.call(app);
    assert.equal(runs,1);assert.equal(app.ctScanDone,true);assert.equal(app.ctScanWarningFileCount,2);assert.equal(app.ctScanDictionaryStale,false,'non-terminology scans are unaffected by Dictionary edits');
    app.ctScanChecks.terminology=true;assert.equal(runs,1,'checking optional boxes does not run them');
    await app.ctStartScan();assert.equal(runs,2);assert.ok(app.ctDiagnostics[first.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.ok(app.ctDiagnostics[first.id].some(issue=>issue.code==='dictionary-terminology'));assert.ok(!app.ctDiagnostics[second.id].some(issue=>issue.code==='dictionary-terminology'));
    app.ctScanResultsPage=2;entries=[{find:'Power',replace:'Force',alts:[{find:'Power',replace:'Incorrect'}]}];app.editorDictionaryRevision++;mixin.watch.editorDictionaryRevision.call(app);
    assert.equal(runs,2,'Dictionary edits must not trigger an automatic scan');assert.equal(app.ctScanDone,true);assert.equal(app.ctScanResultsPage,2);
    assert.equal(app.ctScanDictionaryStale,true);assert.equal(app.ctDiagnosticScanController.diagnosticScanDictionaryStale,true);
    assert.ok(app.ctDiagnostics[first.id].some(issue=>issue.code==='dictionary-terminology'),'existing findings stay visible until refreshed or rescanned');
    let opened=null;app.ctSelect=async(row,full)=>{opened={row,full};return true;};
    assert.equal(await app.ctOpenDiagnosticResult(first.id),true,'opening a finding still works after Dictionary edits');assert.equal(opened.row.id,first.id);
    app.ctRefreshDiagnostics([first.id]);assert.equal(app.ctScanDone,true);
    assert.ok(!app.ctDiagnostics[first.id].some(issue=>issue.code==='dictionary-terminology'),'saving a record checks it against the updated Dictionary');
    await app.ctStartScan();assert.equal(app.ctScanDictionaryStale,false,'a new scan clears the stale Dictionary notice');
});
test('ClientText consistency results identify grammatical forms and exclude other forms from the comparison',async()=>{
    const first=namedUnit('MasculineOne','Power','Force'),second=namedUnit('MasculineTwo','Power','Strength'),other=namedUnit('Feminine','Power','Different'),
        rows=[first,second,other];
    for(const row of rows){row.fields[0].kind='form';row.fields[0].form=row===other ? 'FS' : 'MS';}
    const {app}=scanHarness(rows);onlyScanChecks(app,'consistency');
    assert.equal(await app.ctStartScan(),true);
    for(const row of [first,second]){
        const issue=app.ctDiagnostics[row.id].find(item=>item.code==='clienttext-consistency');
        assert.equal(issue.form,'MS');assert.equal(app.ctScanIssueLocation(issue),issue.fieldName+' · MS');
    }
    assert.equal(app.ctDiagnostics[other.id].length,0,'A different grammatical form is an independent consistency group');
});

test('ClientText scanner keeps shared modal progress and completed results when closed and reopened',async()=>{
    const pending=deferred(),returnFocus={isConnected:true,focusCalls:[],focus(options){this.focusCalls.push(options);}},
        dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}},heading={count:0,focus(){this.count++;}},
        {app,window}=scanHarness(undefined,{$nextTick:callback=>pending.promise.then(()=>callback?.())});
    window.document={activeElement:returnFocus};app.getEditorComponentRef=name=>name==='diagnosticScanDialog'?dialog:heading;
    app.$refs.ctDiagnosticDialog={open:false,showModal:()=>assert.fail('shared ref should win')};
    assert.equal(app.ctOpenScanDialog(),true);assert.equal(dialog.open,true);const scanning=app.ctStartScan();assert.equal(app.ctScanRunning,true);assert.equal(app.ctBusy,false);
    app.ctCloseScanDialog();app.ctScanDialogClosed();assert.equal(dialog.open,false);assert.equal(app.ctScanRunning,true);assert.equal(returnFocus.focusCalls.length,1);
    assert.equal(app.ctOpenScanDialog(),true);pending.resolve();assert.equal(await scanning,true);assert.equal(app.ctScanDone,true);assert.ok(heading.count);
    app.ctCloseScanDialog();app.ctOpenScanDialog();assert.equal(app.ctScanDone,true);assert.equal(app.ctScanProcessed,1);
    const event={ctrlKey:true,code:'KeyS',preventDefault(){this.prevented=true;}};app.ctDiagnosticScanController.diagnosticScanDialogKeydown(event);assert.equal(event.prevented,true);
    app.ctCloseScanDialog(false);app.ctScanDialogClosed();assert.equal(returnFocus.focusCalls.length,1,'Open record does not restore the old focus');
});
test('ClientText Stop discards partial output without aborting workspace requests and a second scan can complete',async()=>{
    const rows=Array.from({length:75},(_,i)=>namedUnit('Row'+i,'{0}','Wrong')),{app}=scanHarness(rows),abort=new AbortController();app._ctAbort=abort;
    const analyze=app.ctAnalyzeScanUnit;app.ctAnalyzeScanUnit=(...args)=>{const result=analyze(...args);if(app.ctScanProcessed===24)app.ctStopScan();return result;};
    assert.equal(await app.ctStartScan(),false);assert.equal(app.ctScanRunning,false);assert.equal(app.ctScanStopped,true);assert.equal(app.ctScanDone,false);
    assert.equal(Object.keys(app.ctDiagnostics).length,0);assert.equal(app.ctScanErrorFileCount,0);assert.equal(app._ctScanCache,null);assert.equal(abort.signal.aborted,false);
    app.ctAnalyzeScanUnit=analyze;assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanProcessed,75);assert.equal(app.ctScanErrorFileCount,75);
});
test('shared ClientText scanner scope transitions close the modal and stale focus cannot enter a replacement account',async()=>{
    const pending=deferred(),focus={isConnected:true,count:0,focus(){this.count++;}},heading={count:0,focus(){this.count++;}},
        dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}},{app,mixin,window}=scanHarness(undefined,{$nextTick:callback=>pending.promise.then(()=>callback?.())});
    window.document={activeElement:focus};app.getEditorComponentRef=name=>name==='diagnosticScanDialog'?dialog:heading;
    const scopeKey=app.ctScanScopeKey;app.ctWorkspace={scope:clone(scope)};assert.equal(app.ctScanScopeKey,scopeKey,'equivalent scope refresh keeps settled results');
    app.ctOpenScanDialog();app.cloudProfileId='other';pending.resolve();await settle();assert.equal(heading.count,0);
    app.ctCloseScanDialog();app.ctScanDialogClosed();assert.equal(focus.count,0);
    app.ctOpenScanDialog();app.ctActive=false;mixin.watch.ctScanScopeKey.call(app);assert.equal(dialog.open,false);assert.equal(app.ctScanDone,false);
});
for(const change of ['Stop','account change'])test('ClientText consistency phase yields for '+change+' without publishing partial findings',async()=>{
    const rows=Array.from({length:60},(_,i)=>namedUnit('Peer'+i,'English '+Math.floor(i/2),i%2?'First translation':'Second translation')),
        {app}=scanHarness(rows),abort=new AbortController();app._ctAbort=abort;onlyScanChecks(app,'consistency');
    let groups=0,seenPhase='',liveWarnings=0;const add=app.ctAddConsistency;
    app.ctAddConsistency=(...args)=>{
        const output=add(...args);groups++;
        if(groups===1)setTimeout(()=>{seenPhase=app.ctScanPhase;liveWarnings=app.ctScanWarningFileCount;if(change==='Stop')app.ctStopScan();else app.cloudProfileId='other';},0);
        return output;
    };
    assert.equal(await app.ctStartScan(),false);assert.equal(seenPhase,'Checking consistency…');assert.equal(groups,25);assert.equal(liveWarnings,50);
    assert.equal(app.ctScanRunning,false);assert.equal(app.ctScanDone,false);assert.equal(Object.keys(app.ctDiagnostics).length,0);assert.equal(app.ctScanWarningFileCount,0);
    assert.equal(abort.signal.aborted,false);assert.equal(app._ctScanCache,null);
});
for(const changed of ['account','game','branch','language','group','version','mode','units','saved','hideDNT'])
test('ClientText scanner rejects a late '+changed+' scope without publishing partial results',async()=>{
    const pending=deferred(),{app}=scanHarness(undefined,{$nextTick:()=>pending.promise});const scanning=app.ctStartScan();
    if(changed==='account')app.cloudProfileId='other';else if(changed==='game')app.gameVersion='poe1';else if(changed==='branch')app.branchId='other';
    else if(changed==='language')app.lang='German';else if(changed==='group')app.ctWorkspace={scope:{...scope,groupId:'other'}};
    else if(changed==='version')app.ctWorkspace={scope:{...scope,versionId:'other'}};else if(changed==='mode')app.ctActive=false;
    else if(changed==='units')app.ctUnits=app.ctUnits.slice();else if(changed==='saved')app.ctSaved={};else app.hideDNT=true;
    pending.resolve();assert.equal(await scanning,false);assert.equal(app.ctScanRunning,false);assert.equal(app.ctScanDone,false);assert.equal(Object.keys(app.ctDiagnostics).length,0);
});
for(const includeTerminology of [false,true])
test('ClientText scanner finishes across mid-scan Dictionary changes and marks stale only when terminology=' + includeTerminology,async()=>{
    const rows=Array.from({length:26},(_,i)=>namedUnit('Row'+i,'Power','Incorrect')),{app,mixin}=scanHarness(rows);
    app.getActiveDictionaryEntries=()=>[{find:'Power',replace:'Force'}];
    onlyScanChecks(app,includeTerminology?'terminology':'variables');
    let mutated=false;const analyze=app.ctAnalyzeScanUnit;
    app.ctAnalyzeScanUnit=(...args)=>{
        const result=analyze(...args);
        if(!mutated && app.ctScanProcessed===24){mutated=true;app.dictionary=[{find:'Power',replace:'Incorrect'}];app.editorDictionaryRevision++;mixin.watch.editorDictionaryRevision.call(app);}
        return result;
    };
    assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanDone,true);assert.equal(app.ctScanProcessed,26);
    assert.equal(app.ctScanDictionaryStale,includeTerminology);
    if(includeTerminology)assert.equal(app.ctScanWarningFileCount,26,'mid-scan Dictionary edits keep the captured terminology snapshot consistent');
});
test('ClientText result cards keep exact issue counts, bounded details, pages and guarded record identities',async()=>{
    const rows=Array.from({length:23},(_,i)=>namedUnit('Row'+i,'{0}','Wrong')),{app}=scanHarness(rows);
    onlyScanChecks(app,'variables');await app.ctStartScan();const controller=app.ctDiagnosticScanController;
    assert.equal(controller.diagnosticScanIssueCounts.errors,23);assert.equal(controller.diagnosticScanResultPageCount,2);assert.equal(controller.diagnosticScanVisibleResults.length,20);
    controller.diagnosticScanResultsPage=2;assert.equal(controller.diagnosticScanResultRangeLabel,'21–23 of 23');assert.equal(controller.diagnosticScanVisibleResults.length,3);
    const card=controller.diagnosticScanVisibleResults[0];assert.equal(card.filepath,rows.find(row=>[row.role,row.sheet,row.recordId].join(' / ')===card.label).id);
    let opened;app.ctSelect=async(row,full)=>{opened={row,full};return true;};assert.equal(await controller.openDiagnosticResult(card.filepath),true);assert.equal(opened.full,true);assert.equal(opened.row.id,card.filepath);
    app.ctWorkspace={scope:{...scope,groupId:'other'}};opened=null;assert.equal(await controller.openDiagnosticResult(card.filepath),false);assert.equal(opened,null);
    const diagnostic={severity:'warning',fieldId:fieldId,fieldName:'Text',message:'Finding'};app.ctDiagnostics={[rows[0].id]:Array.from({length:61},()=>diagnostic)};
    const result=app.ctScanResultFiles[0].result;assert.equal(result.warningCount,61);assert.equal(result.diagnostics.length,40);assert.equal(result.diagnosticsTruncated,21);
});
test('completed ClientText scans retain applied checks and page while refreshing one saved record',async()=>{
    const rows=Array.from({length:24},(_,i)=>namedUnit('Row'+i,'{0}','Wrong')),{app}=scanHarness(rows);onlyScanChecks(app,'variables');await app.ctStartScan();
    app.ctScanResultsPage=2;const unrelated=app.ctDiagnostics[rows[1].id];onlyScanChecks(app,'whitespace');
    app.ctSaved={[rows[0].id]:{values:{[fieldId]:'{0}'}}};app.ctRefreshDiagnostics([rows[0].id]);
    assert.equal(app.ctScanDone,true);assert.equal(app.ctScanAppliedChecks.variables,true);assert.equal(app.ctDiagnostics[rows[0].id].length,0);
    assert.equal(app.ctDiagnostics[rows[1].id],unrelated);assert.equal(app.ctScanResultsPage,2);assert.equal(app.ctScanErrorFileCount,23);
});
test('a saved update cancels an unfinished ClientText scan and fencing closes the shared dialog',async()=>{
    const pending=deferred(),dialog={open:true,close(){this.open=false;}},{app}=scanHarness(undefined,{$nextTick:()=>pending.promise});
    app.getEditorComponentRef=()=>dialog;const scanning=app.ctStartScan();app.ctRefreshDiagnostics([app.ctUnits[0].id]);
    pending.resolve();assert.equal(await scanning,false);assert.equal(app.ctScanRunning,false);assert.equal(app.ctScanDone,false);
    app.ctFence();assert.equal(dialog.open,false);assert.equal(app.ctScanTotal,0);assert.equal(app.ctScanAppliedChecks,null);
});

test('completed consistency scans refresh changed rows and their peers without clearing unrelated diagnostics',async()=>{
    const {app,mixin}=harness();
    const first=unit({recordId:'first'}),second=unit({recordId:'second'}),unrelated=unit({recordId:'third'});
    first.id=JSON.stringify(['normal','Sheet','first']);second.id=JSON.stringify(['normal','Sheet','second']);unrelated.id=JSON.stringify(['normal','Sheet','third']);
    first.fields[0].source=second.fields[0].source='Power {0}';first.fields[0].target='Force {0}';second.fields[0].target='Strength {0}';
    unrelated.fields[0].source='Icon <<button_x>>';unrelated.fields[0].target='Without icon';
    app.ctUnits=[first,second,unrelated];app._ctUnitIndex=new Map(app.ctUnits.map(value=>[value.id,value]));
    app.ctRefreshDiagnostics=mixin.methods.ctRefreshDiagnostics.bind(app);
    await app.ctScan(true);
    assert.ok(app.ctDiagnostics[first.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.ok(app.ctDiagnostics[second.id].some(issue=>issue.code==='clienttext-consistency'));
    const third=app.ctDiagnostics[unrelated.id];assert.ok(third.some(issue=>issue.severity==='error'));
    app.ctSaved={[first.id]:{values:{[fieldId]:'Strength {0}'},reviewed:{}}};app.ctRefreshDiagnostics([first.id]);
    assert.ok(!app.ctDiagnostics[first.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.ok(!app.ctDiagnostics[second.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.equal(app.ctDiagnostics[unrelated.id],third);
});

for(const mode of ['ordinary Save','received shared edit'])test('completed consistency scan refreshes a former English approval after '+mode,async()=>{
    const first=namedUnit('ApprovedConsistency','Power',''),peer=namedUnit('ConsistencyPeer','Power','Peer translation'),unrelated=namedUnit('UnrelatedDiagnostic','Other {0}','Missing variable');
    const rows=[first,peer,unrelated],f=fixture();await f.store.import(scope,{units:rows,assets:[asset]});
    await f.store.save(scope,first.id,{jobId:'approved-before-scan',intentProtocol:S.ENGLISH_INTENT_PROTOCOL,values:S.valuesFor(first),reviewed:{[fieldId]:S.sourceHash('Power')},
        englishActions:{[fieldId]:{action:'set',sourceHash:S.sourceHash('Power')}}},{sync:false});
    const {app,mixin}=scanHarness(rows,{_ctStore:f.store,ctSaved:await f.store.getSaved(scope),ctValues:S.valuesFor(first),_ctEditRevision:1});
    app.ctLoadMemory=()=>{};onlyScanChecks(app,'variables','consistency');
    assert.equal(await app.ctStartScan(),true);assert.equal(app.ctScanWarningFileCount,0);assert.equal(app.ctScanErrorFileCount,1);
    assert.equal(app.ctDiagnostics[first.id].length,0,'approved blank has no actionable finding');
    const retained=app.ctDiagnostics[unrelated.id],key=app.ctConsistencyKey(first.fields[0]);let incoming='Different saved translation',revision=0;
    if(mode==='ordinary Save')app.ctSync=()=>{};
    else app._ctSync={async flush(){return{uploaded:0,conflicts:0};},async pull(){revision++;return f.store.applyRemote(scope,{events:[{unit:{unitId:first.id,revision,values:{[fieldId]:incoming},reviewed:{},saved:true,
        englishIntent:{[fieldId]:{state:'revoked',sourceHash:S.sourceHash('Power'),decisionId:'peer-'+revision}}}}],sequence:revision});}};
    const change=async text=>{if(mode==='ordinary Save'){app.ctValues[fieldId]=text;app.ctDraftDirty=true;assert.equal(await app.ctSave(),true);}else{incoming=text;await mixin.methods.ctSync.call(app);}};
    await change('Different saved translation');
    assert.equal(app.ctSaved[first.id].englishIntent[fieldId].state,'revoked');assert.equal(app.ctScanDone,true);assert.equal(app.ctScanWarningFileCount,2);
    for(const row of [first,peer])assert.ok(app.ctDiagnostics[row.id].some(issue=>issue.code==='clienttext-consistency'));
    assert.equal(app.ctDiagnostics[unrelated.id],retained,'unrelated findings keep their identity');
    assert.ok(app._ctConsistencyIndex.get(key).some(entry=>entry.unitId===first.id));assert.ok(app._ctConsistencyByUnit.get(first.id).has(key));
    await change('Peer translation');assert.equal(app.ctScanWarningFileCount,0);assert.equal(app.ctScanErrorFileCount,1);assert.equal(app.ctDiagnostics[unrelated.id],retained);
    assert.equal(app.ctScanDone,true,'automatic refresh preserves the completed scan');
});

test('comment drafts retain their captured account/group while late loads cannot replace the current composer',async()=>{
    const f=fixture(),{app,original}=harness(),pending=deferred();let first=true;
    app.ctCommentText='Old group draft';app.ctCommentGlobal=true;app._ctStore={...f.store,async getRequest(...args){if(first){first=false;await pending.promise;}return f.store.getRequest(...args);}};
    const ctx=app.ctContext(),oldKey=app.ctCommentKey(ctx,original.id),writing=app.ctFlushCommentDraft();await settle();
    app.managedCatalogScope='bob:poe2';app.ctWorkspace={scope:{...scope,accountId:'bob',groupId:'other'}};app.ctCommentText='Current composer';
    pending.resolve();await writing;
    const saved=await f.store.getRequest({accountId:scope.accountId,game:scope.game,branchId:scope.branchId},oldKey);
    assert.equal(saved.payload.text,'Old group draft');assert.equal(saved.payload.groupId,scope.groupId);assert.equal(saved.payload.audience,'global');
    assert.equal((await f.store.listRequests({accountId:'bob',game:scope.game,branchId:scope.branchId})).length,0);
    await app.ctLoadCommentDraft(ctx,original.id);assert.equal(app.ctCommentText,'Current composer');
});

test('selection interrupted during draft flush cannot open an old record in a different group',async()=>{
    const {app,original}=harness({ctSelection:''}),pending=deferred();let reads=0;
    app.ctFlushDraft=()=>pending.promise;app.ctFlushCommentDraft=async()=>{};app._ctStore={async getDraft(){reads++;return null;}};
    app.$nextTick=async()=>{};app.$refs={};app.ctLoadComments=()=>{};app.ctLoadCommentDraft=()=>{};
    const selecting=app.ctSelect(original);await settle();
    app.managedCatalogScope='bob:poe2';app.ctWorkspace={scope:{...scope,accountId:'bob',groupId:'other'}};
    app.ctSelection='current-group-record';app.ctValues={[fieldId]:'Current translation'};
    pending.resolve(true);await selecting;
    assert.equal(reads,0);assert.equal(app.ctSelection,'current-group-record');assert.equal(app.ctValues[fieldId],'Current translation');
});

test('comment posting stops before network after its account changes during journal preparation',async()=>{
    const {app}=harness(),pending=deferred(),requests=[];let first=true;
    app.cloudProfileId=scope.accountId;app.ctCommentText='Authorized old comment';
    const payload={kind:'comment',text:app.ctCommentText,audience:'language',idempotencyKey:'comment-id'};
    app._ctStore={async getRequest(){if(first){first=false;await pending.promise;}return {payload};},async putRequest(){},async deleteRequest(){}};
    app._cloud={async request(...args){requests.push(args);return{};}};
    const posting=app.ctPostComment();await settle();
    app.managedCatalogScope='bob:poe2';app.cloudProfileId='bob';app.ctWorkspace={scope:{...scope,accountId:'bob',groupId:'other'}};
    pending.resolve();await posting;assert.equal(requests.length,0);
});

test('collection creation stops before network after account changes during journal read',async()=>{
    const {app}=harness(),pending=deferred(),requests=[];
    app.cloudProfileId=scope.accountId;app._ctStore={async getRequest(){await pending.promise;return {payload:{idempotencyKey:'collection-id'}};},async putRequest(){}};
    app._cloud={async request(...args){requests.push(args);return{collection:{id:'frozen'}};}};
    const collecting=app.ctCollect({id:scope.versionId},{id:scope.groupId,contentMode:'clienttext'},{language:scope.language});await settle();
    app.managedCatalogScope='bob:poe2';app.cloudProfileId='bob';pending.resolve();await collecting;
    assert.equal(requests.length,0);
});

test('new upload refreshes and captures its predecessor while an open HEAD prevents opening',async()=>{
    const head={id:'head-v1',name:'Finished release',game:'poe2',branchId:'default'},errors=[];
    const {app,window}=harness({managedManagerAccess:true,managedHeadVersion:head,managedVersions:[head],managedNextVersionBlockedReason:'End every team in HEAD first.'});
    window.ManagedVersions=require('../public/managedVersions.js');
    let refreshes=0;app.refreshManagedVersions=async()=>{refreshes++;};app.managedSetOperationError=(key,error)=>errors.push({key,error});
    app.ctRequireTrustedProtocol=async()=>{app.ctPolicy={clientTextRoles:{default:['normal'],French:['normal']}};};
    assert.equal(await app.ctOpenUpload(),false);assert.equal(app.ctUploadVisible,false);assert.equal(refreshes,1);
    assert.match(errors[0].error,/End every team/);
    app.managedNextVersionBlockedReason='';assert.equal(await app.ctOpenUpload(),true);
    assert.deepEqual(app.ctPolicy.clientTextRoles.French,['normal'],'The predecessor field preserves the server grouping policy');
    assert.equal(app.ctUploadPredecessor.name,head.name);head.name='Renamed after opening';
    assert.equal(app.ctUploadPredecessor.name,'Finished release','The displayed predecessor is captured, not a live catalog object');
    app.ctCloseUpload();app.managedNextVersionBlockedReason='End every team in HEAD first.';
    assert.equal(await app.ctOpenUpload({id:'existing',name:'Existing release',parentVersionId:'head-v1'}),true,'Adding an existing version group remains available');
});

test('a closed predecessor lookup cannot overwrite a newer upload dialog',async()=>{
    const pending=deferred(),{app,window}=harness({managedManagerAccess:true,managedVersions:[]});
    window.ManagedVersions=require('../public/managedVersions.js');
    app.ctRequireTrustedProtocol=async()=>{app.ctPolicy={clientTextRoles:{default:['normal']}};};
    app._cloud={async request(){return pending.promise;}};
    const opening=app.ctOpenUpload({id:'existing',name:'Existing',parentVersionId:'old-parent'});await settle();
    app.ctCloseUpload();await app.ctOpenUpload(null,true);
    pending.resolve({version:{id:'old-parent',name:'Old predecessor'}});await opening;
    assert.equal(app.ctUploadLocal,true);assert.equal(app.ctUploadPredecessor,null);
});

test('uncertain metadata creation retries its immutable journal body even after form edits',async()=>{
    const {app,window}=harness(),journal=new Map(),bodies=[];let fail=true;
    window.ManagedVersions={parseDeadline:value=>Number(value)};
    app.cloudProfileId=scope.accountId;app.gameVersion=scope.game;app.branchId=scope.branchId;app.ctUploadVersion=null;app.ctUploadLocal=false;app.ctUploadName='First name';app.ctUploadDeadline='10';app.ctUploadPredecessor={id:'captured-head',name:'Captured predecessor'};
    app._ctStore={async putRequest(_,id,payload){journal.set(id,clone(payload));},async getRequest(_,id){return journal.has(id)?{requestId:id,payload:clone(journal.get(id))}:null;},async deleteRequest(_,id){journal.delete(id);}};
    app._cloud={async request(_,options){bodies.push(clone(options.body));if(fail){fail=false;throw new Error('Reply lost after acceptance');}return{version:{id:'created-once'}};}};
    app.refreshManagedVersions=async()=>{};
    await app.ctSaveMetadataDraft();assert.equal(app.ctUploadVersion,null);assert.equal(journal.size,1);
    app.ctUploadName='Changed after uncertainty';app.ctUploadDeadline='20';app.ctUploadPredecessor={id:'new-head',name:'New predecessor'};await app.ctSaveMetadataDraft();
    assert.equal(bodies[0].expectedHeadId,'captured-head');
    assert.deepEqual(bodies[1],bodies[0]);assert.equal(app.ctUploadVersion.id,'created-once');assert.equal(journal.size,0);
});

test('publication resume hydrates the durable journal instead of using its compact list header',async()=>{
    const {app}=harness(),opened=[],payload={kind:'publication',name:'Release',deadline:'10',releaseRequest:'release-id',predecessor:{id:'captured',name:'Captured release'},
        groups:[{contentMode:'statdescription',carry:[{id:'unit',values:{field:'Exact carried text'}}],uploadId:'staged-upload'}]};
    app._ctStore={async getRequest(captured,id,options){assert.equal(captured.accountId,scope.accountId);assert.equal(id,'publication-id');assert.equal(options.guard(),true);return{requestId:id,payload};}};
    app.ctOpenUpload=async(version,local,test,options)=>opened.push({version,local,options});
    await app.ctResumePublication({requestId:'publication-id',payload:{...payload,groups:[{contentMode:'statdescription',carry:[]}]},storage:{format:1}});
    assert.equal(opened.length,1);assert.equal(app.ctUploadName,'Release');assert.equal(app._ctPublicationRequest,'publication-id');
    assert.equal(opened[0].options.resume,true);assert.deepEqual(opened[0].options.predecessor,payload.predecessor);
    assert.equal(app._ctReleaseRequest,'release-id');assert.equal(app.ctPrepared[0].carry[0].values.field,'Exact carried text');
    assert.equal(app.ctPrepared[0].uploadId,'staged-upload');
});

test('late journal hydration cannot open publication controls after an account change',async()=>{
    const {app}=harness(),pending=deferred();let opens=0;
    app._ctStore={async getRequest(){await pending.promise;return{payload:{kind:'publication',name:'Old private release',groups:[]}};}};
    app.ctOpenUpload=async()=>{opens++;};
    const resuming=app.ctResumePublication({requestId:'publication-id',payload:{kind:'publication'}});await settle();
    app.managedCatalogScope='bob:poe2';app.cloudProfileId='bob';pending.resolve();await resuming;
    assert.equal(opens,0);assert.equal(app._ctPublicationRequest,undefined);
});

test('cached publication resume reuses small accepted descriptors without compact reads or proof trees',async()=>{
    const {app,window,original}=harness(),compact=S.compactUnit(original),metadata={descriptors:[{...asset,baselineId:'accepted',root:'accepted-root'}]},tree={ids:[original.id],levels:[['leaf']]};let compactReads=0;
    const payload={kind:'publication',name:'Release',groups:[{contentMode:'clienttext',language:scope.language,cacheScope:scope,carry:[]}]};
    window.ClientTextState={...S,compactUnit(){throw new Error('Resume must not rehash originals on the UI thread.');}};
    app._ctStore={async getRequest(){return{payload};},async getUnits(captured,options){assert.equal(options.guard(),true);assert.equal(captured.groupId,scope.groupId);return[original];},
        async getMetadata(){return metadata;},async getAsset(){return{...asset,name:'Thai_PoE2.xlsm',blob:new Blob(['original bytes']),parsed:{sheets:[]},descriptor:metadata.descriptors[0],tree};},
        async getCompactUnits(captured,options){assert.equal(options.guard(),true);assert.equal(captured.groupId,scope.groupId);compactReads++;return[compact];}};
    app.ctOpenUpload=async()=>{};
    await app.ctResumePublication({requestId:'publication-id',payload:{kind:'publication'}});
    assert.equal(compactReads,0);assert.equal(app.ctPrepared[0].originals.descriptors[0].baselineId,'accepted');
    assert.equal(app.ctPrepared[0].originals.units,undefined);assert.equal(app.ctPrepared[0].originals.trees,undefined);
    assert.equal(await app.ctPrepared[0].candidates[0].file.text(),'original bytes');assert.equal(app.ctUploadError,'');
});

test('comment acknowledgement preserves a newer composer draft and its durable journal',async()=>{
    const f=fixture(),{app,original}=harness(),posted=deferred(),started=deferred();
    app.cloudProfileId=scope.accountId;app._ctStore=f.store;app.ctCommentText='First posted comment';app.ctLoadComments=async()=>{};
    app._cloud={async request(_,options){assert.equal(options.body.text,'First posted comment');started.resolve();await posted.promise;return{};}};
    const posting=app.ctPostComment();await started.promise;
    app.ctCommentText='Newer unsent draft';app.ctCommentGlobal=true;await app.ctFlushCommentDraft();
    posted.resolve();await posting;
    const request=await f.store.getRequest({accountId:scope.accountId,game:scope.game,branchId:scope.branchId},app.ctCommentKey(app.ctContext(),original.id));
    assert.ok(request,'The sent command must not consume a newer queued draft');assert.equal(request.payload.text,'Newer unsent draft');
    assert.equal(app.ctCommentText,'Newer unsent draft');assert.equal(app.ctCommentGlobal,true);
});

test('late activation after draft preservation cannot replace a newer account workspace',async()=>{
    const {app}=harness(),pending=deferred();let reads=0;
    app.ctFlushDraft=()=>pending.promise;app._ctStore={async getUnits(){reads++;return[];},async getSaved(){reads++;return{};}};
    const activating=app.ctActivate(scope,{name:'Old account'});await settle();
    app.managedCatalogScope='bob:poe2';const current={scope:{...scope,accountId:'bob',groupId:'other'}};app.ctWorkspace=current;
    pending.resolve(true);assert.equal(await activating,false);assert.equal(reads,0);assert.equal(app.ctWorkspace,current);
});

test('cached activation refuses a foreign account, game or branch before reading its private data',async()=>{
    for(const changes of [{accountId:'bob'},{game:'poe1'},{branchId:'other-release'}]){
        const {app}=harness();let reads=0;app._ctStore={async getUnits(){reads++;return[];},async getSaved(){reads++;return{};}};
        assert.equal(await app.ctActivate({...scope,...changes},{name:'Wrong workspace'}),false);assert.equal(reads,0);
    }
});

test('opening a workbook group refuses a different game or branch before cache/network work',async()=>{
    for(const changes of [{game:'poe1'},{branchId:'other-release'}]){
        const {app}=harness();let reads=0;app.cloudCanAccessAllLanguages=true;app._ctStore={async listWorkspaces(){reads++;return[];}};
        app._cloud={async request(){reads++;return{group:{assets:[]}};}};app._ctWorker={async buildManifest(){return{descriptors:[]};}};
        await app.ctOpenGroup({id:scope.versionId,game:scope.game,branchId:scope.branchId,...changes},{id:scope.groupId,contentMode:'clienttext'},scope.language);
        assert.equal(reads,0);
    }
});

test('published originals replay each accepted parser version instead of reinterpreting legacy manifests as class fields',async()=>{
    for(const parserVersion of [undefined,'clienttext-v1','clienttext-v2']){
        const {app,original}=harness(),version={id:scope.versionId,game:scope.game,branchId:scope.branchId},parsedWith=[],imports=[];
        const descriptor={role:'normal',baselineId:'accepted-baseline',artifactHash:'verified',...(parserVersion?{parserVersion}:{})},
            group={id:scope.groupId,versionId:scope.versionId,contentMode:'clienttext',language:scope.language,
                assets:[{filename:'Thai_PoE2.xlsx',descriptor}]};
        app.cloudCanAccessAllLanguages=true;app._ctStore={async getMetadata(){return null;},async import(captured,payload){imports.push({captured,payload});}};
        app._cloud={async request(route){return route==='/v1/content-policy'?{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS}:route.endsWith('/original')?new Blob(['original bytes']):{group};}};
        app._ctWorker={async parseWorkbook(bytes,options){parsedWith.push(options.parserVersion);return{units:[original],artifactHash:'verified',
            filename:'Thai_PoE2.xlsx',parserVersion:options.parserVersion,sheets:[]};},async buildManifest(units,assets){return{descriptors:[descriptor]};}};
        await app.ctOpenGroup(version,group,scope.language,false);
        assert.deepEqual(parsedWith,[parserVersion || 'clienttext-v1']);assert.equal(imports.length,1);
        assert.equal(imports[0].payload.assets[0].parsed.parserVersion,parserVersion || 'clienttext-v1');assert.equal(app.ctError,'');
        assert.equal(app.ctWorkspace.scope.groupId,scope.groupId,'verification without activation keeps the current workspace');
    }
});

test('frozen collection export excludes local work and carries source-only review facts without fabricating Saved',async()=>{
    const {app,window,original}=harness(),sourceOnly=clone(original),untouched=clone(original),exported=[],downloads=[],artifactHash='a'.repeat(64);
    sourceOnly.id=JSON.stringify(['normal',original.sheet,'source-only']);sourceOnly.recordId='source-only';
    untouched.id=JSON.stringify(['normal',original.sheet,'untouched']);untouched.recordId='untouched';
    const group={id:scope.groupId,contentMode:'clienttext'},version={id:scope.versionId,name:'Snapshot'},collection={id:'cutoff'};
    const local={values:{[fieldId]:'Unaccepted local edit'},reviewed:{},revision:2};app.ctSaved={[original.id]:local};const savedView=app.ctSaved;
    app._ctStore={async getMetadata(){return{state:'ready',descriptors:[{role:'normal'}]};},async getSaved(){throw Error('Collection export must not read local Saved work');},async getUnits(){throw Error('Export must not scan the complete original catalog');},async getUnitsByIds(captured,ids){assert.deepEqual(Array.from(ids),[original.id,sourceOnly.id]);return[original,sourceOnly];},async getAsset(){return{role:'normal',name:'Thai_PoE2.xlsx',blob:new Blob(['original']),parsed:{artifactHash,parserVersion:'clienttext-v3'}};}};
    app._cloud={async request(){return{collection,manifest:{groupId:group.id,versionId:version.id,language:scope.language,
      assets:[{role:'normal',artifactHash,descriptor:{role:'normal',assetHash:artifactHash,parserVersion:'clienttext-v3'}}],
      units:[{id:original.id,values:{[fieldId]:'Accepted cutoff'},reviewed:{},saved:true}],sourceReviews:[{id:sourceOnly.id,outdated:[fieldId],reviewed:{}}]}};}};
    app._ctWorker={async exportWorkbook(bytes,parsed,saved){exported.push({bytes,parsed,saved});return new Uint8Array([1,2,3]);}};
    window.saveAs=(...args)=>downloads.push(args);
    assert.equal(await app.ctDownload(collection,group,scope.language,version),true);
    assert.equal(exported[0].saved[original.id].values[fieldId],'Accepted cutoff');
    assert.equal(exported[0].saved[sourceOnly.id].saved,false);assert.deepEqual(Array.from(exported[0].saved[sourceOnly.id].outdated),[fieldId]);
    assert.deepEqual(Array.from(exported[0].parsed.units,unit=>unit.id),[original.id,sourceOnly.id],'worker receives Saved and source-review units without the untouched catalog');
    assert.equal(S.valuesFor(sourceOnly,exported[0].saved[sourceOnly.id])[fieldId],sourceOnly.fields[0].target);
    assert.equal(app.ctSaved,savedView);assert.equal(app.ctSaved[original.id],local);assert.equal(downloads[0][1],'Thai_PoE2_Translated.xlsx');
});

test('collection export verifies snapshot original and parser bindings before generating a workbook',async()=>{
    for(const mismatch of ['hash','parser','roles','missing-assets','changed-page']){
        const {app,window,original}=harness(),artifactHash='a'.repeat(64),group={id:scope.groupId,contentMode:'clienttext'},version={id:scope.versionId},collection={id:'frozen'};
        let exports=0,downloads=0,pages=0;
        app._ctStore={async getMetadata(){return{state:'ready',descriptors:[{role:'normal'}]};},async getUnitsByIds(){return[];},async getAsset(){return{role:'normal',blob:new Blob(['original']),parsed:{artifactHash:mismatch==='hash'?'b'.repeat(64):artifactHash,parserVersion:mismatch==='parser'?'clienttext-v2':'clienttext-v3'}};}};
        app._cloud={async request(){pages++;const role=mismatch==='roles'?'gender':'normal',hash=mismatch==='changed-page' && pages>1?'b'.repeat(64):artifactHash;
            return{collection,manifest:{groupId:group.id,versionId:version.id,language:scope.language,units:[],assets:mismatch==='missing-assets'?undefined:[{role,artifactHash:hash,descriptor:{role,assetHash:hash,parserVersion:'clienttext-v3'}}]},nextCursor:mismatch==='changed-page'&&pages===1?'next':''};}};
        app._ctWorker={async exportWorkbook(){exports++;return new Uint8Array([1]);}};window.saveAs=()=>downloads++;
        assert.notEqual(await app.ctDownload(collection,group,scope.language,version),true,mismatch);
        assert.equal(exports,0,mismatch);assert.equal(downloads,0,mismatch);assert.match(app.ctError,/original|parser|roles/i,mismatch);
    }
});

test('a fetched workbook group must belong to the selected version before parser or cache writes run',async()=>{
    for(const changes of [{id:'other-group'},{versionId:'other-version'}]){
        const {app}=harness();let work=0;app.cloudCanAccessAllLanguages=true;
        app._ctStore={async listWorkspaces(){return[];},async import(){work++;}};
        app._cloud={async request(){return{group:{id:scope.groupId,versionId:scope.versionId,game:scope.game,branchId:scope.branchId,assets:[],...changes}};}};
        app._ctWorker={async buildManifest(){work++;return{descriptors:[]};}};
        await app.ctOpenGroup({id:scope.versionId,game:scope.game,branchId:scope.branchId},{id:scope.groupId,contentMode:'clienttext'},scope.language,false);
        assert.equal(work,0);
    }
});

test('local multi-team imports retain complete content membership in every cached workspace',async()=>{
    const {app}=harness(),imports=[];
    app.ctUploadLocal=true;app.ctUploadName='Local release';app.ctPrepared=['Thai','French'].map(language=>({language,units:[],assets:[{role:'normal'}],originals:{descriptors:[],summaries:{}}}));
    app._ctStore={async import(captured,payload){imports.push({captured:clone(captured),metadata:clone(payload.metadata)});}};app.ctRefreshLocal=async()=>{};
    await app.ctPublishPrepared();
    assert.equal(app.ctUploadError,'');assert.equal(imports.length,2);
    for(const item of imports){
        assert.deepEqual(item.metadata.version.contentGroups.map(group=>group.language),['Thai','French']);
        assert.equal(item.metadata.group.versionId,item.captured.versionId);
        assert.equal(item.metadata.group.id,item.captured.groupId);
    }
    assert.notEqual(imports[0].captured.groupId,imports[1].captured.groupId);
});

function uploadPreparationHarness(names,game='poe2'){
    const h=harness({gameVersion:game,ctUploadVersion:{id:'selected-release',game,branchId:scope.branchId},ctUploadLocal:false,
        ctPolicy:{clientTextRoles:{default:['normal'],German:['normal','gender'],French:['normal','gender']}}}),
        parseCalls=[],manifestCalls=[],requests=[],storeCalls=[],files=names.map(name=>new File(['Exact original bytes: '+name],name));
    h.app.ctReport=()=>{};
    h.app._ctWorker={
        async parseWorkbook(bytes,options){
            parseCalls.push({bytes:Buffer.from(bytes).toString('utf8'),filename:options.filename,role:options.role,language:options.language,game:options.game,signal:options.signal});
            const original={...unit(),role:options.role,id:JSON.stringify([options.role,'ClientStrings','ID/1'])},artifactHash=S.sha256(bytes);
            return{units:[original],artifactHash,assetHash:artifactHash,sheets:[{name:'ClientStrings',headers:[]}],warnings:[]};
        },
        async buildDescriptors(units,assets,options){
            manifestCalls.push({units:units.slice(),assets:assets.slice(),signal:options.signal});return S.buildDescriptors(units,assets);
        }
    };
    h.app._ctStore=new Proxy({}, {get(_target,name){return async()=>{if(name==='getCachedOriginal')return null;storeCalls.push(String(name));throw Error('Preparation must not write to storage: '+String(name));};}});
    h.app._cloud={async request(url,options){if(url==='/v1/content-policy')return{...h.app.ctPolicy,clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS};requests.push({url,options});assert.match(url,/^\/v1\/content-predecessor\?/);
        assert.equal(options?.method,undefined,'preparation only reads predecessor metadata');return{version:null,group:null};}};
    h.app.ctChooseFiles({target:{files}});return{...h,files,parseCalls,manifestCalls,requests,storeCalls};
}
test('workbook preparation retains owned byte snapshots after selected files become unreadable, for parsed and cached originals',async()=>{
    for(const cached of [false,true]){
        const h=uploadPreparationHarness(['Thai.xlsx']),{app,files}=h;
        if(cached){const parsed=await app._ctWorker.parseWorkbook(await files[0].arrayBuffer(),{filename:files[0].name,role:'normal',language:'Thai'});app._ctStore={async getCachedOriginal(){return{units:parsed.units,asset:{hash:parsed.artifactHash,parsed}};}};}
        await app.ctPrepareUpload();assert.equal(app.ctUploadError,'');
        files[0].arrayBuffer=async()=>{throw Object.assign(new Error('A requested file or directory could not be found at the time an operation was processed.'),{name:'NotFoundError'});};
        const snapshot=app.ctPrepared[0].assets[0].blob;
        assert.notEqual(snapshot,files[0]);assert.equal(Buffer.from(await snapshot.arrayBuffer()).toString(),'Exact original bytes: Thai.xlsx');
        assert.equal(S.sha256(await snapshot.arrayBuffer()),app.ctPrepared[0].assets[0].hash);
    }
});

test('fresh and cached workbook preparation reject internal markers from the other game before descriptors or carry requests',async()=>{
    for(const game of ['poe1','poe2'])for(const cached of [false,true]){
        const h=uploadPreparationHarness(['Thai.xlsx'],game),{app,parseCalls,manifestCalls,requests}=h;
        const foreign={...unit(),sheet:'Characters',recordId:game==='poe1'?'Metadata/Characters/Str/StrFour':'Metadata/Characters/Str/Str'};
        if(cached)app._ctStore={async getCachedOriginal(){return{units:[foreign],asset:{parsed:{}}};}};
        else{const parse=app._ctWorker.parseWorkbook;app._ctWorker.parseWorkbook=async(bytes,options)=>({...await parse(bytes,options),units:[foreign]});}
        await app.ctPrepareUpload();assert.match(app.ctUploadError,/workbook\. Select that game/);
        assert.equal(app.ctPrepared.length,0);assert.equal(manifestCalls.length,0);assert.equal(requests.length,0);
        if(!cached)assert.equal(parseCalls[0].game,game);
    }
});

test('new ClientText v4 preparation stops before parsing on an older trusted API with an actionable error',async()=>{
    for(const names of [['Thai.xlsx'],['Polish.xlsx','Polish_Gender.xlsx']]){
        const {app,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness(names);
        app._cloud={async request(route){assert.equal(route,'/v1/content-policy');return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL]};}};
        await app.ctPrepareUpload();assert.match(app.ctUploadError,/ClientText v4 API update/);assert.match(app.ctUploadError,/Update the API first, then retry/);
        assert.equal(app.ctPrepared.length,0);assert.equal(app.ctUploading,false);assert.equal(parseCalls.length,0);assert.equal(manifestCalls.length,0);assert.equal(requests.length,0);assert.equal(storeCalls.length,0);
    }
});

test('new ClientText v3 publication stops before journaling or requests on an older trusted API',async()=>{
    const {app}=harness(),calls=[];app.ctPrepared=[{contentMode:'clienttext',originals:{descriptors:[{parserVersion:'clienttext-v3'}]}}];
    app._cloud={async request(route){calls.push(route);return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL]};}};
    app.ctRememberPublication=()=>assert.fail('Unsupported v3 must not write a publication request');
    await app.ctPublishPrepared();assert.match(app.ctUploadError,/ClientText v3 API update/);assert.deepEqual(calls,['/v1/content-policy']);assert.equal(app.ctUploading,false);
});

test('parser capability checks retain v1/v2 replay and require advertised v3/v4 support independently',async()=>{
    const {app}=harness();app._cloud={async request(){return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL]};}};
    assert.ok(await app.ctRequireTrustedProtocol(undefined,['clienttext-v1','clienttext-v2']));
    await assert.rejects(app.ctRequireTrustedProtocol(undefined,['clienttext-v2','clienttext-v3']),/ClientText v3 API update/);
    app._cloud={async request(){return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:['clienttext-v1','clienttext-v2','clienttext-v3']};}};
    assert.ok(await app.ctRequireTrustedProtocol(undefined,['clienttext-v3']));
    await assert.rejects(app.ctRequireTrustedProtocol(undefined,['clienttext-v3','clienttext-v4']),/ClientText v4 API update/);
    app._cloud={async request(){return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS};}};
    assert.ok(await app.ctRequireTrustedProtocol(undefined,['clienttext-v1','clienttext-v2','clienttext-v3','clienttext-v4']));
});

test('new ClientText v4 publication does not journal or upload to a v3-only API',async()=>{
    const {app}=harness(),calls=[];app.ctPrepared=[{contentMode:'clienttext',originals:{descriptors:[{parserVersion:'clienttext-v4'}]}}];
    app._cloud={async request(route){calls.push(route);return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:['clienttext-v1','clienttext-v2','clienttext-v3']};}};
    app.ctRememberPublication=()=>assert.fail('Unsupported v4 must not write a publication request');
    await app.ctPublishPrepared();assert.match(app.ctUploadError,/ClientText v4 API update/);assert.deepEqual(calls,['/v1/content-policy']);assert.equal(app.ctUploading,false);
});

test('local ClientText defaults require normal and Gender roles for all six observed paired languages',async()=>{
    const {app,window}=harness();window.ManagedVersions={defaults:()=>({name:'Local ClientText'}),deadlineInput:()=>''};
    await app.ctOpenUpload(null,true);
    for(const language of ['French','German','Polish','Portuguese','Russian','Spanish'])assert.deepEqual(Array.from(app.ctPolicy.clientTextRoles[language]),['normal','gender']);
    assert.deepEqual(Array.from(app.ctPolicy.clientTextRoles.default),['normal']);
});

for(const game of ['poe1','poe2'])test('neutral German normal/Gender filenames prepare in the explicitly selected '+game+' version',async()=>{
    const {app,files,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness(['German_Gender.xlsm','German.xlsm'],game);
    assert.deepEqual(Array.from(app.ctUploadFiles,candidate=>[candidate.file.name,candidate.language,candidate.role]),
        [['German_Gender.xlsm','German','gender'],['German.xlsm','German','normal']]);
    await app.ctPrepareUpload();assert.equal(app.ctUploadError,'');assert.equal(app.ctPrepared.length,1);assert.equal(app.ctUploading,false);
    const group=app.ctPrepared[0];assert.equal(group.contentMode,'clienttext');assert.equal(group.language,'German');assert.deepEqual(Array.from(group.assignments),['German']);
    assert.deepEqual(Array.from(group.assets,asset=>[asset.role,asset.name]),[['normal','German.xlsm'],['gender','German_Gender.xlsm']]);
    assert.deepEqual(parseCalls.map(call=>[call.filename,call.role,call.language]),[['German.xlsm','normal','German'],['German_Gender.xlsm','gender','German']]);
    for(const asset of group.assets){const original=files.find(file=>file.name===asset.name);assert.notEqual(asset.blob,original);assert.equal(await asset.blob.text(),'Exact original bytes: '+asset.name);}
    assert.equal(manifestCalls.length,1);assert.equal(group.originals.descriptors.length,2);assert.equal(storeCalls.length,0);assert.equal(requests.length,1);
    assert.ok(requests[0].url.includes('game='+game));assert.ok(requests[0].url.includes('versionId=selected-release'));
});

for(const game of ['poe1','poe2'])test('workbook PoE filename markers are informational under the explicitly selected '+game+' release',async()=>{
    const other=game==='poe2'?'PoE1':'PoE2';
    for(const names of [['German_'+other+'.xlsm','German_Gender.xlsm'],['German.xlsm','German_Gender_'+other+'.xlsm'],['German_PoE1.xlsm','German_Gender_PoE2.xlsm']]){
        const {app,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness(names,game);await app.ctPrepareUpload();
        assert.equal(app.ctUploadError,'');assert.equal(app.ctPrepared.length,1);assert.equal(app.ctUploading,false);
        assert.equal(parseCalls.length,2);assert.equal(manifestCalls.length,1);assert.equal(requests.length,1);assert.equal(storeCalls.length,0);
        assert.deepEqual(Array.from(app.ctPrepared[0].assets,asset=>asset.name),names);assert.deepEqual(Array.from(app.ctUploadFiles,candidate=>candidate.file.name),names);
        assert.ok(requests[0].url.includes('game='+game),'the selected release remains the preparation context');
    }
});

test('bounded workbook game markers preserve neutral PoE20 names and case-insensitive explicit game names',async()=>{
    for(const game of ['poe1','poe2'])for(const marker of ['PoE20','NotPoE2','PoE2copy']){
        const names=['German_'+marker+'.xlsm','German_Gender_'+marker+'.xlsm'],{app,parseCalls}=uploadPreparationHarness(names,game);
        await app.ctPrepareUpload();assert.equal(app.ctUploadError,'',game+' '+marker);assert.equal(parseCalls.length,2);
        assert.deepEqual(Array.from(app.ctPrepared[0].assets,asset=>asset.name),names);
    }
    const names=['gErMaN_pOe2.XlSm','GERMAN_gEnDeR_pOe2.XLSM'],correct=uploadPreparationHarness(names,'poe2');await correct.app.ctPrepareUpload();
    assert.equal(correct.app.ctUploadError,'');assert.deepEqual(correct.parseCalls.map(call=>[call.filename,call.language,call.role]),
        [[names[0],'German','normal'],[names[1],'German','gender']]);assert.deepEqual(Array.from(correct.app.ctPrepared[0].assets,asset=>asset.name),names);
    const other=uploadPreparationHarness(names,'poe1');await other.app.ctPrepareUpload();assert.equal(other.app.ctUploadError,'');assert.equal(other.parseCalls.length,2);
    assert.deepEqual(Array.from(other.app.ctPrepared[0].assets,asset=>asset.name),names);
});

test('existing explicitly marked French originals continue to prepare their paired group unchanged',async()=>{
    for(const game of ['poe1','poe2']){
        const marker=game==='poe2'?'PoE2':'PoE1',names=['French_'+marker+'.xlsm','French_Gender_'+marker+'.xlsm'],
            {app,parseCalls}=uploadPreparationHarness(names,game);await app.ctPrepareUpload();
        assert.equal(app.ctUploadError,'');assert.deepEqual(parseCalls.map(call=>[call.filename,call.role,call.language]),
            [[names[0],'normal','French'],[names[1],'gender','French']]);assert.deepEqual(Array.from(app.ctPrepared[0].assignments),['French']);
        assert.deepEqual(Array.from(app.ctPrepared[0].assets,asset=>asset.name),names);
    }
});

test('relaxed workbook filename handling still rejects missing, duplicate and unsupported roles before parsing',async()=>{
    const cases=[{names:['German.xlsm'],error:/requires exactly.*normal.*gender/i},
        {names:['German_Gender.xlsm'],error:/requires exactly.*normal.*gender/i},
        {names:['German.xlsm','German.xlsm'],error:/Duplicate normal workbook/i},
        {names:['German.xlsm','German_Gendered.xlsm'],error:/Duplicate normal workbook/i},
        {names:['German.xlsm','German_Gender.xlsm'],role:'unexpected',error:/requires exactly.*normal.*gender/i},
        {names:['French_PoE1.xlsm'],error:/requires exactly.*normal.*gender/i}];
    for(const changed of cases){
        const {app,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness(changed.names);if(changed.role)app.ctUploadFiles[0].role=changed.role;
        await app.ctPrepareUpload();assert.match(app.ctUploadError,changed.error);assert.equal(app.ctPrepared.length,0);assert.equal(app.ctUploading,false);
        assert.equal(parseCalls.length,0);assert.equal(manifestCalls.length,0);assert.equal(requests.length,0);assert.equal(storeCalls.length,0);
    }
});

test('language-team detection requires a bounded name and still asks for confirmation instead of guessing',async()=>{
    for(const filename of ['Germanium.xlsm','German2.xlsm','Frenchman.xlsm']){
        const {app,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness([filename]);assert.equal(app.ctUploadFiles[0].language,'');
        await app.ctPrepareUpload();assert.match(app.ctUploadError,/Confirm the language team/i);assert.ok(app.ctUploadError.includes(filename));
        assert.equal(app.ctPrepared.length,0);assert.equal(parseCalls.length,0);assert.equal(manifestCalls.length,0);assert.equal(requests.length,0);assert.equal(storeCalls.length,0);
    }
});

test('structural workbook parser failure prevents prepared publication while retaining exact selected originals',async()=>{
    const {app,files,parseCalls,manifestCalls,requests,storeCalls}=uploadPreparationHarness(['German.xlsm','German_Gender.xlsm']),
        parse=app._ctWorker.parseWorkbook,attempts=[];
    app._ctWorker.parseWorkbook=async(bytes,options)=>{attempts.push(options.filename);if(options.role==='gender')throw Error('Unsupported gender-form columns in sheet Words_Gender.');
        return parse(bytes,options);};
    await app.ctPrepareUpload();assert.match(app.ctUploadError,/Unsupported gender-form columns/i);assert.equal(app.ctPrepared.length,0);assert.equal(app.ctUploading,false);
    assert.deepEqual(attempts,['German.xlsm','German_Gender.xlsm']);assert.equal(parseCalls.length,1);assert.equal(manifestCalls.length,0);assert.equal(requests.length,0);assert.equal(storeCalls.length,0);
    assert.equal(app.ctProgress,null);
    for(let index=0;index<files.length;index++){assert.equal(app.ctUploadFiles[index].file,files[index]);assert.equal(await files[index].text(),'Exact original bytes: '+files[index].name);}
});

test('paired neutral originals prepare while Missing text files are ignored without renaming assets',async()=>{
    const {app,parseCalls}=uploadPreparationHarness(['German.xlsm','German_Gender.xlsm','Missing_German.txt']);
    assert.deepEqual(Array.from(app.ctUploadFiles,candidate=>candidate.file.name),['German.xlsm','German_Gender.xlsm']);
    await app.ctPrepareUpload();assert.equal(app.ctUploadError,'');assert.equal(parseCalls.length,2);
    assert.deepEqual(Array.from(app.ctPrepared[0].assets,asset=>asset.name),['German.xlsm','German_Gender.xlsm']);
});


function initializationHarness(changes={}){
    const initialization=require('../public/workspaceInitialization.js').mixin,h=harness({managedOnlineAvailable:false,$nextTick:async()=>{},...changes});
    Object.assign(h.app,initialization.data());
    for(const[name,method]of Object.entries(initialization.methods))h.app[name]=method.bind(h.app);
    for(const[name,getter]of Object.entries(initialization.computed))Object.defineProperty(h.app,name,{get:()=>getter.call(h.app)});
    h.app.ctFlushDraft=async()=>true;h.app.ctFlushCommentDraft=async()=>{};h.app.ctRefreshLayout=()=>{};h.app.ctLoadMemory=async()=>{};
    return h;
}
for(const initialHideDNT of [true,false])test('all-DNT sheet navigation follows repeated toggles after activation; drafts and selection stay intact: '+initialHideDNT,async()=>{
    const visible=unit(),hidden={...unit(),sheet:'OnlyDntSheet'},gender={...unit(),role:'gender',sheet:'OnlyDntGender'},blank={...unit(),sheet:'OnlyBlank'};
    for(const original of [hidden,gender,blank])original.id=JSON.stringify([original.role,original.sheet,original.recordId]);
    hidden.fields[0].source='<augurypopuptext>{[DNT] hidden sheet}';gender.fields[0].source='DNT hidden Gender sheet';blank.fields[0].source='';blank.fields[0].target='';
    const units=[visible,hidden,gender,blank],before=clone(units),store={getUnits:async()=>units,getSaved:async()=>({}),getDraftSummaries:async()=>[],
        getDraft:async()=>null,listHistory:async()=>[],listWorkspaces:async()=>[],listRequests:async()=>[]},
        {app,mixin}=initializationHarness({hideDNT:initialHideDNT,_ctStore:store});
    Object.defineProperty(app,'ctSheets',{get:()=>mixin.computed.ctSheets.call(app)});
    Object.defineProperty(app,'ctFilteredSheets',{get:()=>mixin.computed.ctFilteredSheets.call(app)});
    assert.equal(await app.ctActivate(scope,{}),true,app.ctError);
    app.ctSelection=hidden.id;app.ctSheet=JSON.stringify([hidden.role,hidden.sheet]);app.ctSheetFilter='OnlyDnt';
    app.ctValues={[fieldId]:'  Hidden sheet draft\r\n@raw\\n '};app.ctReviewed={[fieldId]:S.sourceHash(hidden.fields[0].source)};app.ctDraftDirty=true;
    const values=app.ctValues,reviewed=app.ctReviewed,selected=app.ctSelection;
    for(const enabled of [false,true,false,true,false]){
        app.hideDNT=enabled;mixin.watch.hideDNT.handler.call(app);
        assert.deepEqual(Array.from(app.ctSheets,sheet=>sheet.name),enabled?[visible.sheet]:[visible.sheet,hidden.sheet,gender.sheet]);
        assert.equal(app.ctFilteredSheets.length,enabled?0:2);
        assert.equal(app.ctSelection,selected);assert.equal(app.ctSheet,JSON.stringify([hidden.role,hidden.sheet]));
        assert.equal(app.ctValues,values);assert.equal(app.ctReviewed,reviewed);assert.equal(app.ctDraftDirty,true);
    }
    assert.deepEqual(units,before);assert.equal(app.ctValues[fieldId],'  Hidden sheet draft\r\n@raw\\n ');
});

test('activation rejects internally wrong-game units from an old workspace cache before publishing them',async()=>{
    for(const game of ['poe1','poe2']){
        const foreign={...unit(),sheet:'Characters',recordId:game==='poe1'?'Metadata/Characters/Int/IntFour':'Metadata/Characters/Int/Int'};
        const store={async getUnits(){return[foreign];},async getSaved(){return{};},async getDraftSummaries(){return[];}};
        const {app}=initializationHarness({gameVersion:game,_ctStore:store});let prepared=0;app.ensureDictionarySnapshot=async()=>prepared++;
        assert.equal(await app.ctActivate({...scope,game},{}),false);assert.match(app.ctError,/workbook\. Select that game/);
        assert.equal(prepared,0);assert.equal(app.ctUnits.includes(foreign),false);assert.equal(app.ctActive,false);
    }
});

test('group preparation rejects a wrong-game reusable original before importing its workspace',async()=>{
    let imported=false;
    const foreign={...unit(),sheet:'Characters',recordId:'Metadata/Characters/Str/Str'};
    const {app}=initializationHarness({_ctStore:{async getCachedOriginal(){return{units:[foreign],asset:{parsed:{sheets:[]}}};},async import(){imported=true;}}});
    await assert.rejects(app.ctCacheGroup({game:'poe2'},{assets:[{role:'normal',assetHash:'a'.repeat(64),unitCount:1,parserVersion:S.PARSER_VERSION}]},scope),
        {code:'CLIENTTEXT_GAME_MISMATCH'});
    assert.equal(imported,false);
});

test('cached ClientText opening uses the shared initialization owner and skips workbook parsing and downloads',async()=>{
    const f=fixture(),original=unit();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app}=initializationHarness({_ctStore:f.store,ctSheetFilter:'previous workspace sheet query'}),dictionary=[];
    app.ensureDictionarySnapshot=async()=>dictionary.push('ready');
    app._ctWorker={parseWorkbook(){throw Error('Cache hit must not parse');}};
    assert.equal(await app.ctActivate(scope,await f.store.getMetadata(scope)),true);
    assert.equal(dictionary.length,1);assert.equal(app.workspaceInitializationActive,false);assert.equal(app.ctInitializing,false);assert.equal(app.ctSheetFilter,'');
    assert.deepEqual(app.workspaceInitializationRows.map(row=>row.label),['Preserving unsaved edits','Selecting workbook language','Loading cached translations','Preparing context references','Preparing Dictionary matches','Opening ClientText workspace']);
    assert.equal(app.workspaceInitializationRows.every(row=>row.status==='done'),true);assert.equal(app.ctUnits[0].id,original.id);
});
test('cached and private local workbooks select their language and settle watchers before incoming reads or activation',async()=>{
    for(const local of [false,true]){
        const selected={...scope,...(local?{groupId:'local:test:language',versionId:'local:test:version'}:{})},f=fixture(),started=deferred(),pending=deferred();
        await f.store.import(selected,{units:[unit()],assets:[local?localAsset:asset]});let reads=0,settled=false,language='German',watch=false;
        const store={...f.store,async seedMemory(){assert.equal(settled,true);assert.equal(language,selected.language);},async getUnits(captured,options){reads++;assert.equal(language,selected.language);assert.equal(settled,true);assert.equal(app.ctActive,false);return f.store.getUnits(captured,options);}},
            {app,mixin}=initializationHarness({_ctStore:store,_ctLocalStore:local?mockOwnedStore(store):undefined});
        Object.defineProperty(app,'lang',{get:()=>language,set:value=>{language=value;watch=true;}});
        app.$nextTick=async()=>{if(watch){watch=false;mixin.watch.lang.call(app);assert.equal(app.ctActive,false);app._cloudLanguageSwitch=pending.promise;started.resolve();}};
        const opening=app.ctActivate(selected,{});await started.promise;
        assert.equal(app.lang,'Thai');assert.equal(app.ctActive,false);assert.equal(app.ctWorkspace.scope.language,'Thai');assert.equal(app.ctUnits.length,0);assert.equal(reads,0);
        settled=true;pending.resolve(true);assert.equal(await opening,true);assert.equal(reads,1);assert.equal(app.ctActive,true);assert.equal(app.lang,'Thai');
        assert.equal(app.ctWorkspace.scope.language,'Thai');assert.equal(app.ctBusy,false);
    }
});
test('language selection failure prevents workspace reads and preserves its rolled-back preference',async()=>{
    const {app,mixin}=initializationHarness({lang:'German'});let reads=0;
    app._ctStore={async getUnits(){reads++;return[];},async getSaved(){reads++;return{};}};
    app.$nextTick=async()=>{if(app.lang==='Thai'){mixin.watch.lang.call(app);app.lang='German';app._cloudLanguageSwitch=Promise.resolve(false);}};
    assert.equal(await app.ctActivate(scope,{}),false);assert.equal(reads,0);assert.equal(app.lang,'German');assert.equal(app.ctWorkspace.scope.language,'Thai');
    assert.equal(app.ctActive,false);assert.equal(app.ctBusy,false);assert.match(app.ctError,/Could not select the workbook language/);
    assert.equal(app.workspaceInitializationActive,false);
});
test('draft preservation failure leaves the outgoing language and workspace intact',async()=>{
    const {app}=initializationHarness({lang:'German'}),outgoing=app.ctWorkspace;let reads=0;
    app.ctFlushDraft=async()=>false;app._ctStore={async getUnits(){reads++;return[];}};
    assert.equal(await app.ctActivate(scope,{}),false);assert.equal(app.lang,'German');assert.equal(app.ctWorkspace,outgoing);
    assert.equal(app.ctActive,true);assert.equal(reads,0);
});
test('cancellation during language selection cannot overwrite a newer account, preference or workspace',async()=>{
    const {app}=initializationHarness({lang:'German'}),started=deferred(),pending=deferred();let reads=0;
    app._ctStore={async getUnits(){reads++;return[];},async getSaved(){reads++;return{};}};
    app.$nextTick=async()=>{if(app.ctBusy&&app.lang===scope.language){app._cloudLanguageSwitch=pending.promise;started.resolve();}};
    const opening=app.ctActivate(scope,{});await started.promise;app.ctFence();app.managedCatalogScope='new-account';app.lang='Polish';
    const replacement=app.ctWorkspace={scope:{...scope,accountId:'new-account',language:'Polish'}};app.ctBusy=true;
    pending.resolve(true);assert.equal(await opening,false);assert.equal(reads,0);assert.equal(app.lang,'Polish');assert.equal(app.ctWorkspace,replacement);
    assert.equal(app.ctBusy,true);assert.equal(app.ctError,'');
});
test('Cancel during language selection releases its own busy state without reading or activating the workbook',async()=>{
    for(const local of [false,true]){
        const selected={...scope,...(local?{groupId:'local:test:cancel-language',versionId:'local:test:version'}:{})},
            store={async getUnits(){reads++;return[];},async getSaved(){reads++;return{};}},
            {app}=initializationHarness({lang:'German',_ctStore:store,_ctLocalStore:local?mockOwnedStore(store):undefined}),
            started=deferred(),pending=deferred();let reads=0;
        app.$nextTick=async()=>{if(app.ctBusy&&app.lang===scope.language){app._cloudLanguageSwitch=pending.promise;started.resolve();}};
        const opening=app.ctActivate(selected,{});await started.promise;assert.equal(app.ctBusy,true);app.ctCancel();
        pending.resolve(true);assert.equal(await opening,false);assert.equal(reads,0);assert.equal(app.ctBusy,false);assert.equal(app.ctActive,false);
        assert.equal(app.workspaceInitializationActive,false);assert.equal(app.ctInitializing,false);assert.equal(app.ctError,'');assert.match(app.ctNotice,/Cancelled/);
    }
});
test('a superseding controller retains its busy state when the old language selection completes',async()=>{
    const {app}=initializationHarness({lang:'German'}),started=deferred(),pending=deferred();let reads=0;
    app._ctStore={async getUnits(){reads++;return[];}};app.$nextTick=async()=>{if(app.ctBusy&&app.lang===scope.language){app._cloudLanguageSwitch=pending.promise;started.resolve();}};
    const opening=app.ctActivate(scope,{});await started.promise;app._ctAbort=new AbortController();app.ctBusy=true;
    pending.resolve(true);assert.equal(await opening,false);assert.equal(reads,0);assert.equal(app.ctBusy,true);assert.equal(app.ctError,'');
});
test('a superseding controller also blocks old cached reads from publishing or clearing its busy state',async()=>{
    const {app}=initializationHarness({lang:scope.language}),started=deferred(),pending=deferred();
    app._ctStore={async getUnits(){started.resolve();await pending.promise;return[unit()];},async getSaved(){return{};}};
    const opening=app.ctActivate(scope,{});await started.promise;app._ctAbort=new AbortController();app.ctBusy=true;pending.resolve();
    assert.equal(await opening,false);assert.equal(app.ctActive,false);assert.equal(app.ctUnits.length,0);assert.equal(app.ctBusy,true);assert.equal(app.ctError,'');
});
test('an assigned Translator cannot select another language by activating an online cached workbook',async()=>{
    const {app}=initializationHarness({lang:'German',cloudSignedIn:true,cloudCanAccessAllLanguages:false,cloudUser:{id:scope.accountId,role:'translator',language:'German'}});let reads=0;
    app._ctStore={async getUnits(){reads++;return[];}};const outgoing=app.ctWorkspace;
    assert.equal(await app.ctActivate(scope,{}),false);assert.equal(app.lang,'German');assert.equal(app.ctWorkspace,outgoing);assert.equal(reads,0);
});
test('late context reference preparation cannot publish an index into a replacement workspace',async()=>{
    const f=fixture(),original=unit();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app,window}=initializationHarness({_ctStore:f.store}),adapter=window.ContentAdapters.clienttext,
        started=deferred(),pending=deferred();
    window.ContentAdapters={...window.ContentAdapters,clienttext:{...adapter,async contextReferenceIndex(units,options){
        started.resolve();await pending.promise;return adapter.contextReferenceIndex(units,options);
    }}};
    const opening=app.ctActivate(scope,await f.store.getMetadata(scope));await started.promise;
    app.ctFence();const replacement=namedUnit('Replacement');app.ctUnits=[replacement];
    app.ctWorkspace={scope:{...scope,groupId:'another-group'}};
    const cache=app._ctReferenceIndexCache={units:app.ctUnits,workspace:app.ctWorkspace,index:new Map()};
    pending.resolve();assert.equal(await opening,false);assert.equal(app.ctActive,false);
    assert.equal(app.ctUnits[0],replacement);assert.equal(app._ctReferenceIndexCache,cache);assert.equal(app.ctError,'');
});
test('late shared NPC index preparation cannot replace the index or units of a new workspace',async()=>{
    const f=fixture(),original=unit();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app,window}=initializationHarness({_ctStore:f.store}),actual=window.ClientTextNpcIndex,started=deferred(),pending=deferred();
    window.ClientTextNpcIndex={...actual,async buildNpcIndex(units,options){started.resolve();await pending.promise;return actual.buildNpcIndex(units,options);}};
    const opening=app.ctActivate(scope,await f.store.getMetadata(scope));await started.promise;
    const oldUnits=app.ctUnits;app.ctFence();const replacement=namedUnit('Replacement');app.ctUnits=[replacement];app.ctWorkspace={scope:{...scope,groupId:'new-index-scope'}};
    const index=app._ctNpcIndex={groups:[],groupByKey:new Map(),units:[],unassigned:[],memberships:new Map()};
    pending.resolve();assert.equal(await opening,false);assert.equal(app._ctNpcIndex,index);assert.equal(app.ctUnits[0],replacement);assert.notEqual(app.ctUnits,oldUnits);
    assert.equal(app.ctError,'');
});
test('late conversation preparation publishes neither derived index into a replacement workspace',async()=>{
    const f=fixture(),original=unit();await f.store.import(scope,{units:[original],assets:[asset]});
    const {app,window}=initializationHarness({_ctStore:f.store}),actual=window.ClientTextConvoIndex,started=deferred(),pending=deferred();
    window.ClientTextConvoIndex={...actual,async buildConvoIndex(units,npcIndex,options){started.resolve();await pending.promise;return actual.buildConvoIndex(units,npcIndex,options);}};
    const opening=app.ctActivate(scope,await f.store.getMetadata(scope));await started.promise;assert.equal(app._ctNpcIndex,null);assert.equal(app._ctConvoIndex,null);
    app.ctFence();app.ctWorkspace={scope:{...scope,groupId:'replacement-index-scope'}};
    const npc=app._ctNpcIndex={groups:[]},convo=app._ctConvoIndex={parents:[]};pending.resolve();
    assert.equal(await opening,false);assert.equal(app._ctNpcIndex,npc);assert.equal(app._ctConvoIndex,convo);assert.equal(app.ctError,'');
});
test('a nested cached ClientText owner cannot release the shared foreground preparation gate',async()=>{
    const f=fixture();await f.store.import(scope,{units:[unit()],assets:[asset]});const {app}=initializationHarness({_ctStore:f.store});
    const outer=app.beginWorkspaceInitialization({label:'Outer selected workspace',plan:['Outer preparation']});
    assert.equal(await app.ctActivate(scope,await f.store.getMetadata(scope),outer),true);assert.equal(app.workspaceInitializationActive,true);
    assert.deepEqual(Array.from(app.workspaceInitializationPlan,step=>step.label),['Outer preparation']);app.finishWorkspaceInitialization(outer);
    assert.equal(app.workspaceInitializationActive,false);
});
function coldOpeningHarness({cache=false}={}){
    const {app,original}=initializationHarness({cloudCanAccessAllLanguages:true}),f=fixture(),calls=[],parse=[];
    const descriptor={format:S.TRUSTED_FORMAT,role:'normal',assetHash:asset.hash,parserVersion:S.PARSER_VERSION,unitCount:1,baselineId:S.hash('small')},
        version={id:scope.versionId,game:scope.game,branchId:scope.branchId,name:'Cold version'},group={id:scope.groupId,versionId:scope.versionId,contentMode:'clienttext',language:scope.language,assets:[{role:'normal',filename:'Thai.xlsx',artifactHash:asset.hash,descriptor}]};
    const originalAsset={...asset,parserVersion:S.PARSER_VERSION,parsed:{parserVersion:S.PARSER_VERSION,sheets:[]}};
    app._ctStore={...f.store,async getCachedOriginal(...args){return cache?{units:[original],asset:originalAsset,summary:S.emptySummary()}:null;}};
    app._cloud={async request(route,options){calls.push(route);if(route==='/v1/content-policy')return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS};if(route.endsWith('/original')){options.onDownloadProgress(8,8);return asset.blob;}return{group};}};
    app._ctWorker={async parseWorkbook(bytes,options){parse.push(options);options.onProgress({phase:'Parsing sheet',processed:1,total:1,sheet:'ClientStrings'});return{...originalAsset.parsed,artifactHash:asset.hash,filename:'Thai.xlsx',units:[original]};},buildManifest(){throw Error('Trusted openings must not build manifests');}};
    return{app,original,f,calls,parse,version,group};
}
test('cold ClientText preparation reports real workbook/sheet context and imports small accepted descriptors',async()=>{
    const {app,calls,parse,version,group}=coldOpeningHarness();assert.equal(await app.ctOpenGroup(version,group,scope.language),true);
    assert.equal(parse.length,1);assert.equal(app.ctActive,true);assert.equal(app.workspaceInitializationActive,false);
    assert.match(app.workspaceInitializationLogText,/Parsing sheet · Thai.xlsx · ClientStrings/);
    assert.equal(app.workspaceInitializationRows.some(row=>row.label==='Downloading original: Thai.xlsx'),true);
    assert.equal(calls.some(route=>route.includes('/manifests/')),false);
});
test('reusable originals skip cold parse/download phases while keeping selected group descriptor authority',async()=>{
    const {app,calls,parse,version,group}=coldOpeningHarness({cache:true});assert.equal(await app.ctOpenGroup(version,group,scope.language),true);
    assert.equal(parse.length,0);assert.equal(calls.some(route=>route.endsWith('/original')),false);
    assert.equal(app.workspaceInitializationRows.some(row=>/^Downloading original|^Parsing original/.test(row.label)),false);
    assert.equal((await app._ctStore.getMetadata(scope)).descriptors[0].baselineId,group.assets[0].descriptor.baselineId);
});
test('cancelled cold parsing keeps a stopped shared log and never activates or commits a partial workspace',async()=>{
    const {app,version,group}=coldOpeningHarness(),pending=deferred(),started=deferred();
    app._ctWorker.parseWorkbook=async()=>{started.resolve();await pending.promise;return{artifactHash:asset.hash,filename:'Thai.xlsx',units:[unit()],parserVersion:S.PARSER_VERSION};};
    const opening=app.ctOpenGroup(version,group,scope.language);await started.promise;
    assert.equal(app.workspaceInitializationActive,true);app.ctCancel();pending.resolve();assert.equal(await opening,false);
    assert.equal(app.workspaceInitializationActive,false);assert.equal(app.workspaceInitializationRows.at(-1).status,'cancelled');assert.equal(await app._ctStore.getMetadata(scope),undefined);
});
test('old API capability blocks a cold ClientText import before original download and leaves cached work readable',async()=>{
    const {app,version,group}=coldOpeningHarness();let requests=0;
    app._cloud={async request(route){requests++;assert.equal(route,'/v1/content-policy');return{};}};
    assert.equal(await app.ctOpenGroup(version,group,scope.language),false);assert.match(app.ctError,/trusted ClientText API update/);assert.equal(requests,1);
    assert.equal(await app._ctStore.getMetadata(scope),undefined);
});
test('trusted publication sends only original assets, small descriptors and sparse work without manifest endpoints',async()=>{
    const f=fixture(),original=unit(),originalAsset={...asset,parsed:{parserVersion:S.PARSER_VERSION,sheets:[]}},originals=await S.buildDescriptors([original],[originalAsset]),
        {app}=harness({_ctStore:f.store,ctUploadVersion:{id:'v1',game:'poe2',branchId:'default',membershipRevision:0},ctUploadName:'Trusted release'}),requests=[];
    app.ctPrepared=[{contentMode:'clienttext',storageProtocol:S.STORAGE_PROTOCOL,language:'Thai',assignments:['Thai'],units:[original],assets:[originalAsset],originals,
        candidates:[{file:new File(['original'],'Thai.xlsx'),role:'normal',language:'Thai'}],carry:[],warnings:[]}];
    app._cloud={async request(route,options){requests.push({route,body:clone(options?.body)});if(route==='/v1/content-policy')return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL],clientTextParserVersions:S.PARSER_VERSIONS};
        if(route==='/v1/content-uploads' || route==='/v1/content-uploads/upload')return{upload:{id:'upload',status:'awaiting_assets'}};
        if(route.endsWith('/finalize'))return{version:{...app.ctUploadVersion,membershipRevision:1},group:{id:'published-group',contentMode:'clienttext',language:'Thai'}};return{};}};
    app.refreshManagedVersions=async()=>{};app.managedReadDetails=async()=>{};await app.ctPublishPrepared();assert.equal(app.ctUploadError,'');
    assert.equal(requests.some(request=>request.route.includes('/manifests/')),false);
    const create=requests.find(request=>request.route==='/v1/content-uploads'),finalize=requests.find(request=>request.route.endsWith('/finalize'));
    assert.equal(create.body.storageProtocol,S.STORAGE_PROTOCOL);assert.deepEqual(finalize.body.descriptors,originals.descriptors);
    assert.deepEqual(finalize.body.summaries,originals.summaries);assert.equal(finalize.body.storageProtocol,S.STORAGE_PROTOCOL);
    assert.equal(finalize.body.descriptors[0].root,undefined);assert.equal(await f.store.getRequest(app.ctRequestScope(),app._ctPublicationRequest || 'unused'),undefined);
});

function interruptedStatPublication(failure){
    const f=fixture(),version={id:'v1',game:'poe2',branchId:'default',membershipRevision:0},
        {app}=harness({_ctStore:f.store,ctUploadVersion:version,ctUploadName:'Stats release'}),calls=[];
    app.ctPrepared=[{contentMode:'statdescription',assignments:['Thai'],candidates:[{file:new File(['original ZIP'],'StatDescriptions.zip')}],duplicateGroups:[]}];
    app._cloud={async request(route,options){
        calls.push({route,body:clone(options?.body)});
        if(route==='/v1/content-uploads' || route==='/v1/content-uploads/upload')return{upload:{id:'upload',status:'uploading'}};
        if(route.includes('/assets/'))return{};
        if(route.endsWith('/finalize')){assert.equal(app.ctProgress.phase,'Finalizing content group');throw failure;}
        throw Error('Unexpected publication request '+route);
    }};
    app.refreshManagedVersions=async()=>{};app.managedReadDetails=async()=>{};
    return{app,calls,store:f.store,version};
}

test('uncertain StatDescription finalization retains its journal and retries the same IDs without repeating accepted publication',async()=>{
    const {app,calls,store,version}=interruptedStatPublication(Object.assign(Error('Cloud request could not reach the server.'),{code:'NETWORK_ERROR'}));
    app.ctPolicy.statDescriptionPublicationProtocols=[require('../public/sdClientPublication.js').STORAGE_PROTOCOL];
    await app.ctPublishPrepared();
    assert.match(app.ctUploadError,/Finalizing content group:.*may still have accepted/);
    assert.match(app.ctUploadError,/Retry Publish complete groups.*do not prepare it again/);
    assert.doesNotMatch(app.ctUploadError,/disk|storage/i);
    const warning=app.ctUploadError,prepared=app.ctPrepared[0],journalId=app._ctPublicationRequest,
        journal=await store.getRequest(app.ctRequestScope(),journalId),firstCreate=calls.find(call=>call.route==='/v1/content-uploads'),firstFinalize=calls.find(call=>call.route.endsWith('/finalize'));
    assert.equal(firstCreate.body.storageProtocol,undefined,'An older prepared SD upload keeps its legacy body even after new capability appears');
    assert.equal(firstFinalize.body.storageProtocol,undefined);
    assert.deepEqual(journal.payload.groups[0].createBody,firstCreate.body);assert.deepEqual(journal.payload.groups[0].finalizeBody,firstFinalize.body);
    assert.equal(prepared.published,undefined);assert.equal(app.ctUploading,false);assert.equal(app.ctProgress,null);
    const retryStarted=deferred(),release=deferred(),retryCalls=[];
    app._cloud.request=async(route,options)=>{
        retryCalls.push({route,body:clone(options?.body)});
        if(route==='/v1/content-uploads'){retryStarted.resolve();await release.promise;return{upload:{id:'upload',status:'uploading'}};}
        if(route==='/v1/content-uploads/upload')return{upload:{id:'upload',status:'accepted',groupId:'accepted-group'}};
        if(route==='/v1/content-groups/accepted-group')return{group:{version:{...version,membershipRevision:1}}};
        throw Error('An accepted upload must not be uploaded or finalized again');
    };
    const retry=app.ctPublishPrepared();await retryStarted.promise;
    assert.equal(app.ctUploadError,warning,'The actionable failure stays visible until this publication succeeds');
    release.resolve();await retry;
    assert.deepEqual(retryCalls[0].body,firstCreate.body);assert.equal(retryCalls.some(call=>/assets|finalize/.test(call.route)),false);
    assert.equal(app.ctUploadError,'');assert.equal(await store.getRequest(app.ctRequestScope(),journalId),undefined);
});

test('publication timeouts and proxy errors show actionable uncertainty instead of disappearing',async()=>{
    for(const failure of [Object.assign(Error('The server did not respond in time.'),{code:'REQUEST_TIMEOUT'}),
        Object.assign(Error('The server returned HTTP 502 without a readable error response.'),{code:'HTTP_ERROR',status:502})]){
        const {app}=interruptedStatPublication(failure);await app.ctPublishPrepared();
        assert.match(app.ctUploadError,/Finalizing content group:.*may still have accepted/);
        assert.match(app.ctUploadError,/Retry Publish complete groups/);assert.equal(app.ctPrepared.length,1);
    }
});

test('browser-prepared SD publication sends bounded frozen dispositions and journals exact new-protocol retries',async()=>{
    const SD=require('../public/sdClientPublication.js'),P=require('../public/collaborationProtocol.js'),f=fixture(),
        desc={filepath:'specific_skill_stat_descriptions/test/test.txt',name:'test',stats:['stat'],variables:['#'],remarks:[''],translations:{English:['Fire'],Thai:['Original']}},
        facts=await SD.sourceFacts(desc),file=new File(['ZIP'],'StatDescriptions.zip'),
        parsed={rawSource:[desc],identity:{zipHash:await P.zipHash(file),zipSize:file.size,fileCount:1}},
        {app}=harness({_ctStore:f.store,ctUploadVersion:{id:'v1',game:'poe2',branchId:'default',membershipRevision:0},ctUploadName:'Client SD'}),calls=[];
    app.ctPrepared=[{contentMode:'statdescription',storageProtocol:SD.STORAGE_PROTOCOL,_sdParsed:parsed,assignments:['Thai'],candidates:[{file}],duplicateGroups:[]}];
    app._cloud={async request(route,options){
        calls.push({route,body:clone(options?.body)});
        if(route==='/v1/content-uploads' || route==='/v1/content-uploads/upload')return{upload:{id:'upload',status:'uploading'}};
        if(route.includes('/assets/'))return{};
        if(route.endsWith('/sd-snapshot'))return{snapshot:{id:'snapshot',recordCount:1,teams:[{language:'Thai',recordCount:1}]}};
        if(route.includes('/sd-snapshot/records?'))return{snapshotId:'snapshot',language:'Thai',total:1,records:[{id:'frozen-save',kind:'saved',filepath:desc.filepath,translations:['Authored'],sourceFacts:facts}],nextCursor:null};
        if(route.endsWith('/sd-dispositions/chunks'))return{received:true};
        if(route.endsWith('/finalize'))throw Object.assign(Error('Acknowledgement lost'),{code:'NETWORK_ERROR'});
        throw Error('Unexpected route '+route);
    }};
    app.refreshManagedVersions=async()=>{};app.managedReadDetails=async()=>{};await app.ctPublishPrepared();
    assert.match(app.ctUploadError,/may still have accepted/);
    const firstCreate=calls.find(call=>call.route==='/v1/content-uploads'),chunks=calls.filter(call=>call.route.endsWith('/sd-dispositions/chunks')),finalize=calls.find(call=>call.route.endsWith('/finalize')),
        journal=await f.store.getRequest(app.ctRequestScope(),app._ctPublicationRequest),retained=journal.payload.groups[0];
    assert.equal(firstCreate.body.storageProtocol,SD.STORAGE_PROTOCOL);assert.equal(finalize.body.snapshotId,'snapshot');assert.equal(finalize.body.decisions,undefined);
    assert.equal(finalize.body.descriptors[0].role,'source');assert.equal(finalize.body.summaries.source.format,'sd-baseline-summary-v1');
    assert.equal(chunks.length,1);assert.equal(chunks[0].body.records[0].action,'carry');assert.equal(chunks[0].body.records[0].translations,undefined);
    assert.equal(retained._sdParsed,undefined);assert.deepEqual(retained.sdDispositions,[chunks[0].body]);assert.deepEqual(retained.finalizeBody,finalize.body);
    const replay=[],resumed={...retained,candidates:[{file}]};app.ctPrepared=[resumed];
    app._cloud.request=async(route,options)=>{
        replay.push({route,body:clone(options?.body)});
        if(route==='/v1/content-uploads' || route==='/v1/content-uploads/upload')return{upload:{id:'upload',status:'uploading'}};
        if(route.includes('/assets/') || route.endsWith('/sd-dispositions/chunks'))return{};
        if(route.endsWith('/finalize'))return{version:{...app.ctUploadVersion,membershipRevision:1}};
        throw Error('A retained snapshot/disposition retry must not reparse source or refetch predecessor pages');
    };
    await app.ctPublishPrepared();assert.equal(app.ctUploadError,'');
    assert.deepEqual(replay.find(call=>call.route==='/v1/content-uploads').body,firstCreate.body);
    assert.deepEqual(replay.find(call=>call.route.endsWith('/sd-dispositions/chunks')).body,chunks[0].body);
    assert.deepEqual(replay.find(call=>call.route.endsWith('/finalize')).body,finalize.body);
});

test('publication creation failures identify their phase without claiming finalization was accepted',async()=>{
    const {app}=interruptedStatPublication();app._cloud.request=async()=>{throw Object.assign(Error('Could not reach the server.'),{code:'NETWORK_ERROR'});};
    await app.ctPublishPrepared();assert.match(app.ctUploadError,/Creating content upload:/);
    assert.match(app.ctUploadError,/Retry Publish complete groups/);assert.doesNotMatch(app.ctUploadError,/may still have accepted/);
});

test('a version-list failure after confirmed publication is reported without asking to republish a cleared upload',async()=>{
    const {app,version}=interruptedStatPublication();
    const request=app._cloud.request;app._cloud.request=async(route,options)=>route.endsWith('/finalize')?{version:{...version,membershipRevision:1}}:request(route,options);
    app.refreshManagedVersions=async()=>{throw Object.assign(Error('Could not reach the server.'),{code:'NETWORK_ERROR'});};
    await app.ctPublishPrepared();assert.match(app.ctError,/were published, but the version details could not be refreshed/);
    assert.doesNotMatch(app.ctError,/Retry Publish|may still/);assert.equal(app.ctUploadError,'');assert.equal(app.ctPrepared.length,0);
});

test('explicit cancellation and obsolete publication scopes do not display a late transport warning',async()=>{
    for(const change of ['cancel','scope','epoch']){
        const {app}=interruptedStatPublication(),gate=deferred(),started=deferred();
        const request=app._cloud.request;app._cloud.request=async(route,options)=>{
            if(route.endsWith('/finalize')){started.resolve();await gate.promise;throw Object.assign(Error('Late failure'),{code:'NETWORK_ERROR'});}
            return request(route,options);
        };
        const pending=app.ctPublishPrepared();await started.promise;
        if(change==='cancel')app._ctAbort.abort();else if(change==='scope')app.managedCatalogScope='another-account:poe2';else app._ctEpoch=(app._ctEpoch || 0)+1;
        gate.resolve();await pending;assert.equal(app.ctUploadError,'');
    }
});
test('unfinished legacy publication conversion retains exact old bodies and creates new trusted request identities',async()=>{
    const {app}=harness(),createBody={idempotencyKey:'old-group-command',contentMode:'clienttext'},finalizeBody={idempotencyKey:'old-group-command',descriptors:[{root:'retained-root'}]},
        prepared={contentMode:'clienttext',language:'Thai',assignments:['Thai'],units:[unit()],assets:[{...asset,parsed:{parserVersion:'clienttext-v1'}}],candidates:[{role:'normal'}],requestId:'old-group-command',createBody:clone(createBody),finalizeBody:clone(finalizeBody)},writes=[];
    app._ctPublicationRequest='old-publication';app._ctAbort=new AbortController();app._ctStore={async getRequest(){return{payload:{kind:'publication',groups:[{createBody,finalizeBody}]}};},async putRequest(scope,id,payload){writes.push({id,payload:clone(payload)});}};
    app.ctPrepareCarry=async group=>{group.carry=[];};app.ctRememberPublication=async()=>{};
    await app.ctConvertLegacyPublication(prepared,{id:'v1',membershipRevision:2});
    assert.equal(writes[0].id,'old-publication');assert.equal(writes[0].payload.kind,'publication-recovery');assert.deepEqual(writes[0].payload.groups[0],{createBody,finalizeBody});
    assert.notEqual(prepared.requestId,'old-group-command');assert.notEqual(app._ctPublicationRequest,'old-publication');assert.equal(prepared.createBody.storageProtocol,S.STORAGE_PROTOCOL);
    assert.equal(prepared.finalizeBody,null);assert.equal(prepared.originals.descriptors[0].parserVersion,'clienttext-v1');
});


test('opening another language preserves the current translator draft before changing selected language',async()=>{
    const {app,version,group}=coldOpeningHarness({cache:true}),order=[];app.lang='German';app.ctWorkspace.scope.language='German';app.ctDraftDirty=true;
    app.ctFlushDraft=async()=>{order.push(app.lang);app.ctDraftDirty=false;return true;};app.ctFlushCommentDraft=async()=>order.push('comment:'+app.lang);app.ensureDictionarySnapshot=async()=>{assert.equal(app.lang,'Thai');};
    assert.equal(await app.ctOpenGroup(version,group,'Thai'),true);
    assert.equal(order[0],'German');assert.equal(order[1],'comment:German');assert.equal(app.lang,'Thai');assert.equal(app.ctWorkspace.scope.language,'Thai');
});
test('uncertain legacy finalization uses live accepted upload state before any conversion or original reupload',async()=>{
    const {app}=harness(),calls=[],create={contentMode:'clienttext',idempotencyKey:'old-command'},version={id:'accepted-version',membershipRevision:1};
    app.ctPrepared=[{contentMode:'clienttext',language:'Thai',assignments:['Thai'],requestId:'old-command',createBody:clone(create),published:false}];
    app.ctUploadVersion={id:'accepted-version',membershipRevision:0};app._ctPublicationRequest='old-journal';app.ctRememberPublication=async()=>{};app._ctStore={async deleteRequest(){}};
    app._cloud={async request(route,options){calls.push({route,body:clone(options?.body)});if(route==='/v1/content-policy')return{clientTextStorageProtocols:[S.STORAGE_PROTOCOL]};
        if(route==='/v1/content-uploads')return{upload:{id:'old-upload',status:'uploading'}};
        if(route==='/v1/content-uploads/old-upload')return{upload:{id:'old-upload',status:'accepted',groupId:'accepted-group'}};
        if(route==='/v1/content-groups/accepted-group')return{group:{id:'accepted-group',version}};throw Error('Must not convert or reupload');}};
    app.ctConvertLegacyPublication=()=>{throw Error('Already accepted');};app.refreshManagedVersions=async()=>{};app.managedReadDetails=async()=>{};
    await app.ctPublishPrepared();assert.equal(app.ctUploadError,'');assert.deepEqual(calls.find(call=>call.route==='/v1/content-uploads').body,create);
    assert.equal(calls.some(call=>/assets|finalize|manifest/.test(call.route)),false);assert.equal(app.ctUploadVersion.id,version.id);
});


test('ClientText field comparisons replace the dedicated sidebar and modal while preserving SD history',()=>{
    const {window}=harness(),template=window.EditorComponents.History.template;
    assert.equal(window.ClientTextUI.toolsComponent,window.EditorComponents.Tools);
    assert.equal(template.includes('ctHistoryViewer'),false);assert.match(template,/!historyClientText/);
    assert.match(window.EditorComponents.Tools.template,/editorVisible && !historyClientText/);
    assert.match(window.EditorComponents.FieldToolbar.template,/>Latest<\/span>/);assert.match(window.EditorComponents.FieldToolbar.template,/controller\.formattingDisabled/);
});

test('field comparisons auto-open meaningful Outdated source changes and retain manual closure through refresh and editor transitions',async()=>{
    const {app,original}=enableHistory(harness()),previous=clone(original);
    original.fields[0].source='Latest English';previous.fields[0].source='Earlier English';
    app.ctSaved={[original.id]:{saved:false,outdated:[fieldId],values:S.valuesFor(original)}};
    app.ctComparisonVersions=[{key:'v0',version:{name:'Version zero'},scope:{groupId:'old'},snapshot:{unit:previous,values:S.valuesFor(previous),available:true}}];
    app.ctAutoOpenComparisons();assert.equal(app.ctComparisonState(original.fields[0],'source').open,true);
    await app.ctToggleFieldComparison(original.fields[0],'source');app.ctMergeHistory();app.ctAutoOpenComparisons();
    assert.equal(app.ctComparisonState(original.fields[0],'source').open,false);
    app.$nextTick=async()=>{};app.ctRefreshLayout=()=>{};app.ctFocusTarget=()=>{};
    await app.ctSelect(original,true);assert.equal(app.ctComparisonState(original.fields[0],'source').open,false);
    app.ctResetHistory();assert.deepEqual(clone(app.ctFieldComparisons),{});
    for(const [before,after,outdated] of [['Dialogue','[NOAUDIO] Dialogue',true],['[OLD AUDIO] Dialogue','[AUDIOTEST] Dialogue',true],['Old','New',false]]){
        previous.fields[0].source=before;original.fields[0].source=after;app.ctSaved={[original.id]:{saved:false,outdated:outdated?[fieldId]:[],values:S.valuesFor(original)}};
        app.ctComparisonVersions=[{key:'v0',snapshot:{unit:previous,available:true}}];app.ctAutoOpenComparisons();
        assert.equal(app.ctComparisonState(original.fields[0],'source').open,false,'missing and marker-only sources stay closed');
    }
});

test('translation diff follows live draft text, labels collaborator revisions, preserves all field identities and retains removed-field recovery',()=>{
    const {app,window,original}=enableHistory(harness()),previous=clone(original),calls=[];
    previous.fields.push({id:'removed',name:'Old field',kind:'text',source:'Removed English',target:'Removed target'});
    app.ctWorkspace.metadata={version:{name:'Latest release'}};app.ctValues[fieldId]='Live unsaved text';
    app.ctComparisonVersions=[{key:'old',version:{name:'Previous release'},scope:{groupId:'old-group'},snapshot:{unit:previous,values:S.valuesFor(previous),available:true}}];
    const entry=app.ctComparisonHistoryEntry({id:5,createdAt:100,actor:{name:'Alice'},after:{revision:3,values:{[fieldId]:'Alice correction'}}},app.ctComparisonVersions[0],'shared',0);
    app.ctHistory=[entry];window.Diff={diffWordsWithSpace(a,b){calls.push([a,b]);return[{value:a,removed:true},{value:b,added:true}];}};
    const choices=app.ctComparisonChoices(original.fields[0],'translation');assert.ok(choices.some(choice=>choice.group==='Previous release' && choice.label.includes('Alice · r3')));
    app.ctSetComparisonState(original.fields[0],'translation',{reference:entry.key+':after',open:true});app.ctComparisonParts(original.fields[0],'translation');
    assert.deepEqual(calls.at(-1),['Alice correction','Live unsaved text']);app.ctValues[fieldId]='Typed again';app.ctComparisonParts(original.fields[0],'translation');
    assert.equal(calls.at(-1)[1],'Typed again');assert.ok(app.ctComparisonDetailRows('old').some(row=>row.id==='removed' && row.removed));
    assert.equal(app.ctFieldToolbar(original.fields[0],'source').formattingDisabled,true);assert.equal(app.ctFieldToolbar(original.fields[0],'translation').formattingDisabled,false);
});

test('shared form English separates only when verified old source differs, preserving exact grammatical identities',()=>{
    const {app}=enableHistory(harness()),fields=['MS','FS'].map(form=>({id:form,name:'Text',form,kind:'form',source:'Shared latest'})),previous={fields:fields.map(field=>({...field,source:field.id==='MS'?'Old masculine':'Old feminine'}))};
    app.ctComparisonVersions=[{key:'old',snapshot:{unit:previous,available:true}}];
    assert.equal(app.ctSourceGroups({name:'Text',fields}).length,2);
    previous.fields[1].source='Old masculine';assert.equal(app.ctSourceGroups({name:'Text',fields}).length,1);
    assert.deepEqual(Array.from(app.ctSourceGroups({name:'Text',fields})[0].fieldIds),['MS','FS']);
});

test('older source discovery walks authorized release ancestry past versions without ClientText and leaves workspace and drafts active',async()=>{
    const {app,original}=enableHistory(harness()),previous=clone(original),routes=[];
    app.ctWorkspace={scope:clone(scope),metadata:{version:{id:scope.versionId,parentVersionId:'gap',name:'Current'},group:{logicalKey:'clienttext:Thai'}}};
    previous.fields[0].source='Earlier English';app.ctValues[fieldId]='Private draft';app.managedOnlineAvailable=true;
    app._ctStore={async listWorkspaces(){return[];},async getMetadata(captured){return{state:'ready'};},async getUnit(){return previous;},async listHistory(){return[];}};
    app._cloud={async request(route){routes.push(route);if(route.includes('/units/'))return{history:[]};const id=route.includes('/gap/')?'gap':'old-version';return{version:{id,game:scope.game,branchId:scope.branchId,parentVersionId:id==='gap'?'old-version':null,name:id},contentGroups:id==='gap'?[]:[{id:'old-group',versionId:id,contentMode:'clienttext',language:scope.language,logicalKey:'clienttext:Thai'}]};}};
    assert.equal(await app.ctLoadOlderComparisonVersion(),true);assert.ok(routes[0].includes('/versions/gap/content-groups'));assert.ok(routes[1].includes('/versions/old-version/content-groups'));
    assert.ok(routes.every(route=>!route.includes('content-predecessor')));assert.equal(app.ctComparisonVersions[0].snapshot.unit.fields[0].source,'Earlier English');
    assert.equal(app.ctWorkspace.scope.groupId,scope.groupId);assert.equal(app.ctValues[fieldId],'Private draft');assert.equal(app.ctComparisonMore,false);
    const controller=app._ctComparisonAbort;app.ctResetHistory();assert.equal(controller.signal.aborted,true);
    assert.equal(await app.ctLoadOlderComparisonVersion(),true,'new selections receive a fresh, usable cancellation controller');
});

test('automatic source comparisons wait for explicit Prepare before loading an uncached workbook',async()=>{
    const {app,original}=enableHistory(harness());
    const version={id:'older',game:scope.game,branchId:scope.branchId,parentVersionId:null};
    const group={id:'uncached',versionId:version.id,contentMode:'clienttext',language:scope.language};
    app.ctWorkspace={scope:clone(scope),metadata:{version:{id:scope.versionId,parentVersionId:version.id}}};
    app.managedOnlineAvailable=true;
    let prepared=0;
    app._ctStore={async listWorkspaces(){return[];},async getMetadata(row){return row.groupId===group.id && !prepared?null:{state:'ready'};},
        async getUnit(){assert.equal(prepared,1);return clone(original);},async listHistory(){return[];}};
    app._cloud={async request(path){
        if(path.includes('/units/'))return{history:[]};
        assert.ok(path.includes('/versions/older/content-groups'));
        return {version,contentGroups:[group]};
    }};
    app.ctRequireTrustedProtocol=async()=>{};
    app.ctPrepareLookupGroup=async args=>{assert.equal(args.scope.groupId,group.id);assert.ok(args.current());prepared++;};
    assert.equal(await app.ctPrepareComparisons(app.ctContext(),original.id,true),false);
    assert.equal(prepared,0);
    const toolbar=app.ctFieldToolbar(original.fields[0],'source');
    assert.equal(toolbar.needsPrepare,true);
    assert.equal(await toolbar.olderVersions(),true);
    assert.equal(prepared,1);
    assert.equal(toolbar.needsPrepare,false);
});
test('late original discovery cannot publish comparisons into another selection or account',async()=>{
    for(const changed of ['unit','account']){
        const {app}=enableHistory(harness()),held=deferred(),started=deferred();app.ctWorkspace.metadata={version:{parentVersionId:'old'}};
        app._ctStore={async listWorkspaces(){started.resolve();return held.promise;}};
        const loading=app.ctLoadOlderComparisonVersion();await started.promise;
        if(changed==='unit')app.ctSelection='different';else app.ctWorkspace={scope:{...scope,accountId:'other'}};
        held.resolve([]);assert.equal(await loading,false);assert.equal(app.ctComparisonVersions.length,0);
    }
});

test('source comparison follows the nearest release ancestor instead of older translation provenance',async()=>{
    const {app,original}=enableHistory(harness()),previous=clone(original),routes=[];
    app.ctWorkspace.metadata={version:{id:scope.versionId,parentVersionId:'nearest'},group:{logicalKey:'clienttext:Thai'}};
    app.ctSaved={[original.id]:{provenance:{groupId:'older-group'}}};app.managedOnlineAvailable=true;
    app._ctStore={async listWorkspaces(){return[{...scope,versionId:'older',groupId:'older-group',state:'ready',version:{id:'older',game:scope.game,branchId:scope.branchId}}];},
        async getMetadata(){return{state:'ready'};},async getUnit(){return previous;},async listHistory(){return[];}};
    app._cloud={async request(route){routes.push(route);if(route.includes('/units/'))return{history:[]};return{version:{id:'nearest',game:scope.game,branchId:scope.branchId,parentVersionId:'older'},
        contentGroups:[{id:'nearest-group',versionId:'nearest',contentMode:'clienttext',language:scope.language,logicalKey:'clienttext:Thai'}]};}};
    assert.equal(await app.ctLoadOlderComparisonVersion(),true);assert.equal(app.ctComparisonVersions[0].scope.groupId,'nearest-group');
    assert.ok(routes[0].includes('/versions/nearest/content-groups'));assert.equal(app.ctComparisonMore,true);
});

test('missing revision payloads stay unavailable while originals and local/offline revision labels remain explicit',()=>{
    const {app,original}=enableHistory(harness()),version={scope:{groupId:'old'},version:{name:'Earlier'},snapshot:{unit:original,values:S.valuesFor(original),available:true}},
        entry=app.ctComparisonHistoryEntry({id:'missing',actor:{name:'Alice'},before:null},version,'shared',0);
    assert.equal(entry.before.available,true);assert.equal(entry.after.available,false);assert.deepEqual(clone(entry.after.values),{});
    app.ctComparisonVersions=[version];app.ctHistory=[entry];
    assert.equal(app.ctComparisonSnapshot(entry.key+':after'),null);
    assert.equal(app.ctComparisonChoices(original.fields[0],'translation').some(choice=>choice.key===entry.key+':after'),false);
    entry.origin='local';entry.action='save';entry.after={...entry.before,revision:2};
    assert.ok(app.ctComparisonChoices(original.fields[0],'translation').some(choice=>choice.label.includes('Local save · Alice · r2')));
    app.ctWorkspace.scope.groupId='local:test:example';entry.action='version_import';
    assert.ok(app.ctComparisonChoices(original.fields[0],'translation').some(choice=>choice.label.includes('Offline sample · Alice · r2')));
});

test('format buttons and Ctrl+B/I/U preserve raw selection/newlines, toggle wrappers and reject stale or metadata selections',()=>{
    for(const style of ['b','i','u']){
        const {app,original}=harness({$nextTick:callback=>callback?.()}),field=original.fields[0],raw='First\r\nSelected {0}\n@tail';
        app.ctValues[fieldId]=raw;app.ctEdited=()=>{app.ctDraftDirty=true;};app.ctCloseCompletion=()=>{};
        const input={value:raw.replace(/\r\n/g,'\n'),selectionStart:6,selectionEnd:18,isConnected:true,dataset:{ctTarget:fieldId},
            focus(){},setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;},setRangeText(text,a,b){this.value=this.value.slice(0,a)+text+this.value.slice(b);}};
        app.ctDictionaryTarget=()=>input;app.ctCaptureToolbarSelection(field);assert.equal(app.ctFormatSelection(field,style),true);
        assert.equal(app.ctValues[fieldId],'First\r\n<'+style+'>{Selected {0}}\n@tail');assert.equal(app.ctDraftDirty,true);
        app.ctCaptureToolbarSelection(field);assert.equal(app.ctFormatSelection(field,style),true);assert.equal(app.ctValues[fieldId],raw);
        input.setSelectionRange(0,0);app.ctCaptureToolbarSelection(field);assert.equal(app.ctFormatSelection(field,style),true);assert.ok(app.ctValues[fieldId].startsWith('<'+style+'>{}'));
        assert.equal(input.selectionStart,4);assert.equal(input.selectionEnd,4);
        app.ctCaptureToolbarSelection(field);app.ctWorkspace={scope:{...scope,language:'German'}};assert.equal(app.ctFormatSelection(field,style),false);
    }
    const {app,original}=harness(),event={ctrlKey:true,key:'b',target:{dataset:{ctTarget:fieldId}},preventDefault(){this.prevented=true;},stopPropagation(){}};
    let applied;app.ctCaptureToolbarSelection=()=>{};app.ctFormatSelection=(_field,style)=>{applied=style;};app.ctKeyboardOverlayOpen=()=>false;
    assert.equal(app.ctFormattingKeydown(event),true);assert.equal(applied,'b');assert.equal(event.prevented,true);
    event.isComposing=true;assert.equal(app.ctFormattingKeydown(event),false);
    const metadata=harness();assert.equal(metadata.app.ctFormatSelection({...metadata.original.fields[0],kind:'gender'},'b'),false);
    assert.equal(metadata.app.ctFieldToolbar(metadata.original.fields[0],'source').format('b'),false);
});

test('formatting handles nested tags and only unwraps an exactly enclosing tag',()=>{
    const {app,original}=harness({$nextTick:callback=>callback?.()}),field=original.fields[0];app.ctEdited=()=>{};
    let input;app.ctDictionaryTarget=()=>input;
    const format=(value,start,end)=>{
        app.ctValues[fieldId]=value;input={value,selectionStart:start,selectionEnd:end,isConnected:true,focus(){},
            setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;},setRangeText(text,a,b){this.value=this.value.slice(0,a)+text+this.value.slice(b);}};
        app.ctCaptureToolbarSelection(field);assert.equal(app.ctFormatSelection(field,'b'),true);return app.ctValues[fieldId];
    };
    const nested='<b>{<i>{nested}}';assert.equal(format(nested,0,nested.length),'<i>{nested}');
    assert.equal(format('<b>{one} two}',4,12),'<b>{<b>{one} two}}','a selection spanning beyond the enclosing tag is wrapped');
});

function formattingHarness(text) {
    const h=harness({$nextTick:callback=>callback?.()}),{app,original,window}=h,field=original.fields[0];app.ctValues[field.id]=text;
    app.ctEdited=()=>{app.ctDraftDirty=true;};app.ctCloseCompletion=()=>{};app.ctResizeField=()=>{};app.ctSuggest=()=>{};
    const input={value:text.replace(/\r\n?/g,'\n'),selectionStart:0,selectionEnd:0,isConnected:true,dataset:{ctTarget:field.id},
        focus(){app.ctFocusedField=field.id;},setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;},
        setRangeText(value,a,b){this.value=this.value.slice(0,a)+value+this.value.slice(b);this.selectionStart=this.selectionEnd=a+value.length;}};
    app.ctDictionaryTarget=()=>input;app.ctKeyboardBlocked=()=>false;app.ctKeyboardTarget=()=>true;
    const controller=window.EditorSession.fieldController(app,field),select=(start,end=start)=>{input.setSelectionRange(start,end);controller.focus({target:input});controller.selection({target:input});};
    const shortcut=style=>app.ctTargetKeydown(field,{key:style,ctrlKey:true,target:input,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}});
    return {...h,field,input,controller,select,shortcut};
}

test('ClientText formatting shortcuts toggle Thai text with a non-Latin layout even with Ctrl+I completion enabled',()=>{
    const {app,field,input,select}=formattingHarness('ไทย');
    app.autocompleteShortcut='ctrl-i';
    for(const [style,key] of [['b','ิ'],['i','ร'],['u','г']]){
        select(0,input.value.length);
        for(const expected of ['<'+style+'>{ไทย}','ไทย']){
            const event={key,code:'Key'+style.toUpperCase(),ctrlKey:true,target:input,preventDefault(){this.defaultPrevented=true;}};
            app.ctTargetKeydown(field,event);
            assert.equal(event.defaultPrevented,true);assert.equal(app.ctValues[field.id],expected);
            assert.equal(input.value.slice(input.selectionStart,input.selectionEnd),'ไทย');
        }
    }
});

test('caret-aware style buttons unwrap the affected text, retain other nested tags, and reapply with all three shortcuts',()=>{
    for(const style of ['b','i','u']){
        const other=style==='i'?'u':'i',inner='First\r\n<'+other+'>{Nested {0}}\nlast',raw='Before <'+style+'>{'+inner+'} after',
            {app,field,input,controller,select,shortcut}=formattingHarness(raw),toolbar=app.ctFieldToolbar(field,'translation');
        select(input.value.indexOf('Nested')+2);assert.equal(toolbar.styleActive(style),true);assert.equal(toolbar.styleActive(other),true);
        shortcut(style);assert.equal(app.ctValues[field.id],'Before '+inner+' after');assert.equal(toolbar.styleActive(style),false);
        assert.equal(input.value.slice(input.selectionStart,input.selectionEnd),inner.replace(/\r\n/g,'\n'),'whole affected content is selected');
        shortcut(style);assert.equal(app.ctValues[field.id],raw);assert.equal(toolbar.styleActive(style),true);
        const without='Before '+inner+' after';input.value=without.replace(/\r\n/g,'\n');input.setSelectionRange(7,7+inner.replace(/\r\n/g,'\n').length);
        controller.input({target:input,inputType:'historyUndo'});assert.equal(app.ctValues[field.id],without);assert.equal(toolbar.styleActive(style),false);
        input.value=raw.replace(/\r\n/g,'\n');input.setSelectionRange(11,11+inner.replace(/\r\n/g,'\n').length);
        controller.input({target:input,inputType:'historyRedo'});assert.equal(app.ctValues[field.id],raw);assert.equal(toolbar.styleActive(style),true);
        select(0);assert.equal(toolbar.styleActive(style),false);assert.equal(toolbar.styleActive(other),false);
        assert.equal(app.ctFieldToolbar(field,'source').styleActive(style),false);
    }
});

test('repeated nested styles remove only the innermost wrapper while accurately retaining the outer style',()=>{
    const {app,field,input,select}=formattingHarness('<b>{outer <bold>{inner} rest}');
    select(input.value.indexOf('inner')+2);app.ctCaptureToolbarSelection(field);assert.equal(app.ctFormatSelection(field,'b'),true);
    assert.equal(app.ctValues[field.id],'<b>{outer inner rest}');assert.equal(input.value.slice(input.selectionStart,input.selectionEnd),'inner');
    assert.equal(app.ctFieldToolbar(field,'translation').styleActive('b'),true,'the surviving outer Bold still applies');
});

test('caret tracking rejects stale selections, source focus and scope changes without leaking active formatting',()=>{
    const {app,field,input,controller,select,window}=formattingHarness('<b>{inside} outside'),toolbar=app.ctFieldToolbar(field,'translation');
    select(6);app.ctCaptureToolbarSelection(field);assert.equal(toolbar.styleActive('b'),true);
    select(input.value.length);assert.equal(app._ctToolbarSelection,null);app.ctFormatSelection(field,'b');
    assert.equal(app.ctValues[field.id],'<b>{inside} outside<b>{}','a later keyboard action uses the current caret');
    input.composing=true;assert.equal(app.ctFormattingKeydown({key:'b',ctrlKey:true,target:input}),false);input.composing=false;
    select(6);assert.equal(toolbar.styleActive('b'),true);
    app.ctValues[field.id]+=' changed';assert.equal(toolbar.styleActive('b'),false,'background text changes invalidate the captured range');
    input.value=app.ctValues[field.id];select(6);const source=window.EditorSession.fieldController(app,field,field.source);source.focus({target:{dataset:{ctSource:field.id}}});
    assert.equal(toolbar.styleActive('b'),false);assert.equal(app.ctStyleSelection,null);
    select(6);app.ctWorkspace.scope.language='German';assert.equal(toolbar.styleActive('b'),false);app.ctResetHistory();assert.equal(app.ctStyleSelection,null);
});

test('failed earlier-original reads retry the same version and rejected foreign groups never expose source text',async()=>{
    const {app,original}=enableHistory(harness()),oldScope={...scope,versionId:'old',groupId:'old-group'},previous=clone(original);let reads=0;
    app.ctWorkspace.metadata={version:{parentVersionId:'old'}};
    app._ctStore={async listWorkspaces(){return[{...oldScope,state:'ready',version:{id:'old',game:scope.game,branchId:scope.branchId}}];},
        async getMetadata(){return{state:'ready'};},async getUnit(){if(++reads===1)throw Error('Previous original read failed');return previous;},async listHistory(){return[];}};
    assert.equal(await app.ctLoadOlderComparisonVersion(),false);assert.match(app.ctComparisonError,/read failed/);assert.equal(app.ctComparisonVersions.length,0);
    assert.equal(await app.ctLoadOlderComparisonVersion(),true);assert.equal(app.ctComparisonVersions.length,1);assert.equal(app.ctComparisonError,'');
    app.ctResetHistory();app.managedOnlineAvailable=true;app._ctStore={async listWorkspaces(){return[];},async getMetadata(){return{};}};
    app._cloud={async request(){return{version:{id:'old',game:'poe1',branchId:scope.branchId},contentGroups:[]};}};
    assert.equal(await app.ctLoadOlderComparisonVersion(),false);assert.match(app.ctComparisonError,/game and branch/);assert.equal(app.ctComparisonVersions.length,0);
});

test('earlier history failures retain verified originals and provide a scoped retry without losing existing entries',async()=>{
    const {app,original}=enableHistory(harness()),oldScope={...scope,versionId:'old',groupId:'old-group'},previous=clone(original);let fail=true;
    app.ctWorkspace.metadata={version:{parentVersionId:'old'}};
    app._ctStore={async listWorkspaces(){return[{...oldScope,state:'ready',version:{id:'old',game:scope.game,branchId:scope.branchId}}];},
        async getMetadata(){return{state:'ready'};},async getUnit(){return previous;},async listHistory(){if(fail)throw Error('History unavailable');return[{id:'old-save',after:{values:S.valuesFor(previous)},createdAt:5}];}};
    assert.equal(await app.ctLoadOlderComparisonVersion(),true);assert.equal(app.ctComparisonVersions.length,1);assert.equal(app.ctHistory.length,1);
    assert.match(app.ctComparisonError,/History unavailable/);assert.equal(app.ctFieldToolbar(original.fields[0],'translation').moreHistory,true);
    fail=false;assert.equal(await app.ctLoadComparisonHistory(),true);assert.equal(app.ctHistory.length,2);assert.equal(app.ctComparisonError,'');
});

test('offline sheet testing is available to every role including guests and does not request publication policy',async()=>{
    for(const role of ['manager','admin','translator','guest']){
        const {app}=cloudAccessHarness(harness(), 'Thai');
        app.cloudUser.role=role;app.ctActive=false;
        if(role==='guest'){app.cloudSignedIn=false;app.cloudProfileId='guest';app.cloudUser=null;}
        app._cloud={request(){assert.fail('Opening a test must stay local');}};
        assert.equal(await app.ctOpenOfflineTest(),true);
        assert.equal(app.ctUploadVisible,true);
        assert.equal(app.ctUploadTest,true);assert.equal(app.ctUploadLocal,true);assert.equal(app.ctUploadHistory,false);
        assert.equal(app.ctUploadHistoryFiles.length,0);app.ctCloseUpload();
    }
});

function workbookDropEvent(files=[],type='drop',types=['Files']) {
    return {type,dataTransfer:{files,types},preventDefault(){this.defaultPrevented=true;}};
}
function workbookDropHarness(changes={}) {
    return cloudAccessHarness(harness({versionChooserVisible:true,gameVersionSelected:true,ctActive:false,...changes}), 'Thai');
}

test('dropping workbooks on the version screen opens offline Current workbooks for every role without parsing, storage or requests',async()=>{
    for(const role of ['manager','admin','translator','guest']){
        const {app}=workbookDropHarness();app.cloudUser.role=role;
        if(role==='guest'){app.cloudSignedIn=false;app.cloudProfileId='guest';app.cloudUser=null;}
        app._cloud={request(){assert.fail('Workbook drops stay offline');}};
        app._ctStore=new Proxy({},{get(){assert.fail('Workbook drops must not access durable storage');}});
        app.ctPrepareUpload=()=>assert.fail('Open remains an explicit action');
        const normal=new File(['original normal'],'French.xlsx'),gender=new File(['original gender'],'French_Gender.XLSM'),
            unknown=new File(['original unknown'],'custom.xlsx'),zip=new File(['ignored'],'StatDescriptions.zip');
        const event=workbookDropEvent([normal,gender,unknown,zip]);
        assert.equal(await app.ctDropVersionWorkbooks(event),true);assert.equal(event.defaultPrevented,true);
        assert.equal(app.ctUploadVisible,true);assert.equal(app.ctUploadTest,true);assert.equal(app.ctUploadLocal,true);assert.equal(app.ctUploadVersion,null);
        assert.equal(app.ctActive,false);assert.equal(app.ctPrepared.length,0);assert.equal(app.ctUploadHistory,false);assert.equal(app.ctUploadHistoryFiles.length,0);
        assert.deepEqual(Array.from(app.ctUploadFiles,item=>[item.file.name,item.language,item.role,item.testVersion]),[
            ['French.xlsx','French','normal','current'],['French_Gender.XLSM','French','gender','current'],['custom.xlsx','','normal','current']]);
        assert.strictEqual(app.ctUploadFiles[0].file,normal);assert.strictEqual(app.ctUploadFiles[1].file,gender);assert.strictEqual(app.ctUploadFiles[2].file,unknown);
    }
});

test('version workbook drops ignore nonfiles and unsupported files and preserve selections while unavailable',async()=>{
    const file=new File(['original'],'Thai.xlsx');
    for(const changes of [{ctBusy:true},{ctUploading:true},{managedVersionBusy:true},{ctUploadVisible:true},{showSetting:true},
        {settingsDialogVisible:true},{workspaceInitializationActive:true},{needsInitialSettings:true},{versionChooserVisible:false},{gameVersionSelected:false},{testMode:true}]){
        const {app}=workbookDropHarness(changes),current=[{file}],previous=[{file}];app.ctUploadFiles=current;app.ctUploadHistoryFiles=previous;
        app.ctOpenOfflineTest=()=>assert.fail('An unavailable screen cannot open a test');app.ctWorkbookDragDepth=2;
        const event=workbookDropEvent([file]);assert.equal(await app.ctDropVersionWorkbooks(event),false);assert.equal(event.defaultPrevented,true);
        assert.strictEqual(app.ctUploadFiles,current);assert.strictEqual(app.ctUploadHistoryFiles,previous);assert.equal(app.ctWorkbookDragDepth,0);
    }
    const {app}=workbookDropHarness();
    for(const files of [[],[new File(['zip'],'StatDescriptions.zip')],[new File(['text'],'Thai.txt')]]){
        const event=workbookDropEvent(files);assert.equal(await app.ctDropVersionWorkbooks(event),false);assert.equal(event.defaultPrevented,true);assert.equal(app.ctUploadVisible,false);
    }
    const text=workbookDropEvent([],'drop',['text/plain']);assert.equal(await app.ctDropVersionWorkbooks(text),false);assert.equal(text.defaultPrevented,undefined);
});

test('version workbook drag feedback survives child transitions and clears on leave or a blocked drag',()=>{
    const {app}=workbookDropHarness(),enter=workbookDropEvent([],'dragenter');
    app.ctVersionWorkbookDrag(enter);assert.equal(enter.defaultPrevented,true);assert.equal(enter.dataTransfer.dropEffect,'copy');assert.equal(app.ctWorkbookDragDepth,1);
    app.ctVersionWorkbookDrag(enter);app.ctVersionWorkbookDragLeave();assert.equal(app.ctWorkbookDragDepth,1);
    app.ctVersionWorkbookDrag(workbookDropEvent([],'dragover'));assert.equal(app.ctWorkbookDragDepth,1);
    app.ctVersionWorkbookDragLeave();app.ctVersionWorkbookDragLeave();assert.equal(app.ctWorkbookDragDepth,0);
    const text=workbookDropEvent([],'dragenter',['text/plain']);app.ctVersionWorkbookDrag(text);assert.equal(text.defaultPrevented,undefined);assert.equal(app.ctWorkbookDragDepth,0);
    app.ctBusy=true;app.ctWorkbookDragDepth=2;app.ctVersionWorkbookDrag(enter);assert.equal(enter.dataTransfer.dropEffect,'none');assert.equal(app.ctWorkbookDragDepth,0);
});

test('a workbook drop cannot populate a closed, replaced or differently scoped dialog after opening',async()=>{
    for(const change of [app=>app.ctCloseUpload(),app=>{app.ctCloseUpload();app.ctOpenOfflineTest();},app=>{app.gameVersion='poe1';}]){
        const {app}=workbookDropHarness(),opening=app.ctDropVersionWorkbooks(workbookDropEvent([new File(['original'],'Thai.xlsx')]));
        change(app);assert.equal(await opening,false);assert.equal(app.ctUploadFiles.length,0);
    }
});

test('offline test preparation accepts individual paired-language roles without cache reads or requests',async()=>{
    for(const name of ['French.xlsm','French_Gender.xlsm']){
        const {app,parseCalls,requests,storeCalls}=uploadPreparationHarness([name]);
        Object.assign(app,{ctUploadTest:true,ctUploadLocal:true,managedManagerAccess:true});
        app._ctStore=new Proxy({}, {get(){assert.fail('Test preparation must not use durable caches');}});
        await app.ctPrepareUpload();assert.equal(app.ctUploadError,'');assert.equal(app.ctPrepared.length,1);
        assert.equal(parseCalls.length,1);assert.deepEqual(requests,[]);assert.deepEqual(storeCalls,[]);
    }
    const h=uploadPreparationHarness(['French.xlsm','Thai.xlsm']);
    Object.assign(h.app,{ctUploadTest:true,ctUploadLocal:true,managedManagerAccess:true});
    await h.app.ctPrepareUpload();assert.match(h.app.ctUploadError,/one language at a time/);assert.equal(h.parseCalls.length,0);
});

test('private local activation, drafts, save/history and exit retain durable work and restore normal filters',async()=>{
    const f=fixture(),store=f.store,original=unit(),
        testScope={...scope,versionId:'local:test:version',groupId:'local:test:group',language:'French'},
        metadata={version:{id:testScope.versionId,name:'Local workbook'},group:{id:testScope.groupId,versionId:testScope.versionId,contentMode:'clienttext',language:'French'}};
    await store.import(testScope,{units:[original],assets:[localAsset],metadata});
    let memoryReads=0,dictionarySnapshots=0;
    const h=initializationHarness({lang:'Thai',managedManagerAccess:true,ctTool:'history',ctSelectedFilters:['saved'],dictionary:[{_id:'term',find:'Term',replace:'Normal',alts:[]}],
        _ctLocalStore:mockOwnedStore(store),_ctStore:new Proxy({}, {get(_target,name){if(name==='getMemory')return async captured=>{memoryReads++;assert.equal(captured.language,'French');return {units:[]};};assert.fail('Private workbook authoring must use its owned local adapter: '+String(name));}})}),{app,mixin}=h;
    app.ensureDictionarySnapshot=async()=>{dictionarySnapshots++;};
    app.managedOnlineAvailable=true;app.cloudCanAccessAllLanguages=true;app._cloud={request(){assert.fail('Test operation must not request cloud data');}};
    assert.equal(await app.ctActivate(testScope,metadata),true);assert.equal(app.lang,'French');assert.equal(app.ctOfflineTest,true);assert.ok(app._ctNpcIndex);assert.ok(app._ctConvoIndex);
    assert.ok(app.ctSelectedFilters.includes('unchanged'));assert.equal(mixin.computed.ctDictionaryReady.call(app),true);
    assert.equal(memoryReads,1);assert.equal(dictionarySnapshots,1);app.dictionary[0].replace='Temporary';
    for(const method of ['ctFlushDraft','ctLoadHistory','ctLoadMemory','ctFlushCommentDraft'])app[method]=mixin.methods[method].bind(app);
    await app.ctSelect(app.ctUnits[0],true);app.ctValues[fieldId]='Exact @ text\\n\r\n';app.ctDraftDirty=true;
    assert.equal(await app.ctSave(),true);await app.ctLoadHistory();await settle();
    assert.equal(app.ctSaved[original.id].values[fieldId],'Exact @ text\\n\r\n');assert.equal(app.ctHistory.length,1);
    app.ctCommentText='Private test text';assert.equal(await app.ctPostComment(),false);
    assert.equal(await app.ctLoadReplyCommentDraft(original.id),null);await app.ctFlushCommentDraft();
    const oldScope=clone(testScope);assert.equal(await app.ctShowVersionChooser(),true);
    assert.equal(app.ctActive,false);assert.deepEqual(clone(app.ctValues),{});assert.deepEqual(clone(app.ctReviewed),{});
    assert.deepEqual(Array.from(app.ctSelectedFilters),['saved']);assert.equal(app.ctTool,'history');assert.equal(app._ctDraftHeads.size,0);
    assert.equal(app.dictionary[0].replace,'Normal');assert.equal(app._ctTestDictionary,null);
    assert.strictEqual(app.ctStorage(oldScope),app._ctLocalStore);assert.equal((await store.getSaved(oldScope))[original.id].values[fieldId],'Exact @ text\\n\r\n');assert.equal((await store.listHistory(oldScope,original.id)).length,1);
    assert.equal(await app.ctActivate(oldScope,await store.getMetadata(oldScope)),true);assert.equal(app.ctSaved[original.id].values[fieldId],'Exact @ text\\n\r\n');
});

test('failed or cancelled test Dictionary preparation restores normal rows without ending another session',async()=>{
    for(const cancelled of [false,true]){
        const f=fixture(),store=f.store,selected={...scope,versionId:'local:test:dictionary-version',groupId:'local:test:dictionary-setup'},pending=deferred(),started=deferred();
        await store.import(selected,{units:[unit()],assets:[localAsset]});
        const {app}=initializationHarness({lang:scope.language,dictionary:[{_id:'normal',find:'Term',replace:'Original',alts:[]}],
            _ctLocalStore:mockOwnedStore(store),_ctStore:{async getMemory(){return {units:[]};}}});
        app.ensureDictionarySnapshot=async()=>{app.dictionary[0].replace='Preparation-only';started.resolve();await pending.promise;if(!cancelled)throw new Error('Snapshot failed');};
        const opening=app.ctActivate(selected,{});await started.promise;
        if(cancelled)app.ctCancel();pending.resolve();assert.equal(await opening,false);
        assert.equal(app._ctTestDictionary,null);assert.equal(app.dictionary[0].replace,'Original');assert.equal(app.ctActive,false);assert.equal(app.ctBusy,false);
    }
});

function offlinePreparationHarness(currentNames,previousNames=[],enabled=previousNames.length>0){
    const h=uploadPreparationHarness(currentNames);Object.assign(h.app,{ctUploadTest:true,ctUploadLocal:true});
    h.app.ctSetHistoryComparison(true);
    if(previousNames.length)h.app.ctChooseFiles({target:{files:previousNames.map(name=>new File(['Exact original bytes: '+name],name))}},true);
    h.app.ctSetHistoryComparison(enabled);return h;
}

test('offline version pairs parse separate current/history lists and reject ambiguous language or role choices before reading files',async()=>{
    const h=offlinePreparationHarness(['French.xlsm','French_Gender.xlsm'],['French_previous.xlsm','French_Gender_previous.xlsm']);
    await h.app.ctPrepareUpload();assert.equal(h.app.ctUploadError,'');assert.equal(h.parseCalls.length,4);
    const prepared=h.app.ctPrepared[0];assert.equal(h.app.ctPrepared.length,1);assert.equal(prepared.units.length,2);assert.equal(prepared.previous.units.length,2);
    assert.deepEqual(Array.from(prepared.assets,asset=>asset.name),['French.xlsm','French_Gender.xlsm']);
    assert.deepEqual(Array.from(prepared.previous.assets,asset=>asset.name),['French_previous.xlsm','French_Gender_previous.xlsm']);
    assert.deepEqual(h.requests,[]);assert.deepEqual(h.storeCalls,[]);
    for(const [currentNames,previousNames,enabled,message] of [
        [['Thai.xlsx','Thai_current_copy.xlsx'],[],false,/Duplicate.*Current/i],
        [['Thai.xlsx'],['Thai_old.xlsx','Thai_previous_copy.xlsx'],true,/Duplicate.*Previous/i],
        [[],['Thai.xlsx'],true,/at least one Current/i],
        [['Thai.xlsx'],[],true,/previous.*workbook|history.*workbook/i],
        [['French.xlsx'],['French_Gender.xlsx'],true,/same role/],
        [['Thai.xlsx'],['French.xlsx'],true,/one language/]
    ]) {
        const {app,parseCalls}=offlinePreparationHarness(currentNames,previousNames,enabled);
        await app.ctPrepareUpload();assert.match(app.ctUploadError,message);assert.equal(parseCalls.length,0);
    }
});

test('test sheet selectors append independently, isolate same names and remove only from their own list',()=>{
    const {app}=harness({ctUploadTest:true}),oldFile=new File(['old'],'Thai.xlsx'),currentFile=new File(['new'],'Thai.xlsx'),
        anotherCurrent=new File(['other current'],'Thai_Gender.xlsx'),anotherPrevious=new File(['other previous'],'Thai_Gender.xlsx');
    assert.equal(app.ctUploadHistory,false);app.ctSetHistoryComparison(true);
    app.ctChooseFiles({target:{files:[oldFile]}},true);app.ctChooseFiles({target:{files:[currentFile]}});
    app.ctChooseFiles({target:{files:[anotherCurrent]}});app.ctChooseFiles({target:{files:[anotherPrevious]}},true);
    assert.deepEqual(Array.from(app.ctUploadFiles,candidate=>candidate.testVersion),['current','current']);
    assert.deepEqual(Array.from(app.ctUploadHistoryFiles,candidate=>candidate.testVersion),['previous','previous']);
    assert.strictEqual(app.ctUploadHistoryFiles[0].file,oldFile);assert.strictEqual(app.ctUploadFiles[0].file,currentFile);
    app.ctRemoveTestFile(0,true);assert.equal(app.ctUploadHistoryFiles.length,1);assert.strictEqual(app.ctUploadHistoryFiles[0].file,anotherPrevious);
    assert.equal(app.ctUploadFiles.length,2);assert.strictEqual(app.ctUploadFiles[0].file,currentFile);
    app.ctRemoveTestFile(1);assert.equal(app.ctUploadFiles.length,1);assert.strictEqual(app.ctUploadFiles[0].file,currentFile);
    assert.equal(app.ctUploadHistoryFiles.length,1);assert.strictEqual(app.ctUploadHistoryFiles[0].file,anotherPrevious);
    app.ctUploadTest=false;app.ctChooseFiles({target:{files:[oldFile]}});assert.equal(app.ctUploadFiles.length,1);assert.strictEqual(app.ctUploadFiles[0].file,oldFile);
});

test('optional history toggle clears prepared state while retaining hidden selections and excluding them from preparation',async()=>{
    const {app,parseCalls}=offlinePreparationHarness(['Thai.xlsx'],['French.xlsx']);
    const previous=app.ctUploadHistoryFiles[0];app.ctPrepared=[{stale:true}];app.ctUploadError='Old validation failure';
    app.ctSetHistoryComparison(false);assert.equal(app.ctUploadHistory,false);assert.equal(app.ctPrepared.length,0);assert.equal(app.ctUploadError,'');
    assert.equal(app.ctUploadHistoryFiles.length,1);assert.strictEqual(app.ctUploadHistoryFiles[0],previous);
    app.ctChooseFiles({target:{files:[new File(['ignored'],'German.xlsx')]}},true);
    assert.equal(app.ctUploadHistoryFiles.length,1,'A hidden history selector cannot add a workbook');
    await app.ctPrepareUpload();assert.equal(app.ctUploadError,'');assert.equal(parseCalls.length,1);assert.equal(parseCalls[0].filename,'Thai.xlsx');
    assert.equal(app.ctPrepared[0].previous,undefined,'Unchecked history is excluded from the prepared local version');
    app.ctSetHistoryComparison(true);assert.equal(app.ctUploadHistory,true);assert.equal(app.ctPrepared.length,0);assert.strictEqual(app.ctUploadHistoryFiles[0],previous);
    app.ctUploadTest=false;app.ctChooseFiles({target:{files:[new File(['ignored'],'German.xlsx')]}},true);
    assert.equal(app.ctUploadHistoryFiles.length,1,'Ordinary importers cannot add to test history');
});

test('offline importer markup separates current and optional history selectors without per-file version choices',()=>{
    const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
    for(const label of ['Current workbooks','Previous workbooks','Add history workbook for comparison'])assert.equal(html.includes(label),true);
    assert.equal(html.includes("'Version for '"),false);
    assert.match(html,/ctUploadHistoryFiles/);assert.match(html,/ctSetHistoryComparison/);
});

test('local Outdated import history exposes retained old English and removed fields without cloud access',async()=>{
    const f=fixture(),store=f.store,previous=unit('Previous English','Previous translation'),current=unit('Current English','Current translation'),
        testScope={...scope,versionId:'local:test:v2',groupId:'local:test:g2'},previousScope={...scope,versionId:'local:test:v1',groupId:'local:test:g1'};
    previous.developerNotes='Old developer note';previous.fields.push({id:'removed',name:'Removed field',source:'Old removed English',target:'Old removed translation',kind:'text',sourceCell:'D2',targetCell:'E2'});
    await store.import(previousScope,{units:[previous],assets:[localAsset]});await store.import(testScope,{units:[current],assets:[{...localAsset,hash:S.sha256(new TextEncoder().encode('current')),blob:new Blob(['current'])}],previousScope});
    const {app}=enableHistory(harness({ctWorkspace:{scope:testScope},ctUnits:[current],ctSelection:current.id,_ctUnitIndex:new Map([[current.id,current]]),
        ctValues:S.valuesFor(current),ctSaved:await store.getSaved(testScope),_ctLocalStore:mockOwnedStore(store),
        managedOnlineAvailable:true,cloudCanAccessAllLanguages:true}));
    app._ctStore=new Proxy({}, {get(){assert.fail('Private comparison must use its local store adapter');}});
    app._cloud={request(){assert.fail('A test comparison must never reach the API');}};
    assert.equal(app.ctStatus(current).outdated,true);assert.equal(app.ctStatus(current).saved,false);
    assert.equal(await app.ctLoadHistory(),true);assert.equal(app.ctHistory.length,1);assert.equal(app.ctHistory[0].action,'version_import');
    assert.equal(await app.ctPrepareComparisons(app.ctContext(),current.id,true),true);assert.equal(app.ctComparisonError,'');
    const toolbar=app.ctFieldToolbar(current.fields[0],'translation'),reference=toolbar.entries.find(entry=>entry.origin==='reference' && entry.previousScope.groupId===previousScope.groupId);
    assert.ok(reference);toolbar.details(reference,'after');
    const rows=toolbar.detailRows,oldText=parts=>parts.filter(part=>!part.added).map(part=>part.value).join(''),newText=parts=>parts.filter(part=>!part.removed).map(part=>part.value).join('');
    assert.equal(oldText(rows[0].source),'Previous English');assert.equal(newText(rows[0].source),'Current English');
    assert.equal(oldText(rows[0].target),'Previous translation');assert.equal(newText(rows[0].target),'Current translation');
    assert.equal(rows.find(field=>field.id==='removed').removed,true);assert.equal(oldText(toolbar.detailNotes),'Old developer note');
    assert.equal(app.ctWorkspace.scope.groupId,testScope.groupId);assert.equal(app.ctValues[fieldId],'Current translation');
    app.ctFence();await settle();assert.equal((await store.getUnit(previousScope,previous.id)).fields[0].source,'Previous English');assert.equal((await store.listHistory(testScope,current.id)).length,1);
});

test('context fencing waits for an in-flight local draft before releasing ownership and retains its old scope',async()=>{
    const pending=deferred(),started=deferred(),testScope={...scope,versionId:'local:test:v',groupId:'local:test:g'},
        {app}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true});
    let released=false,writes=0;
    const local={async putDraft(captured,id,input){assert.equal(released,false);assert.deepEqual(clone(captured),testScope);writes++;started.resolve();await pending.promise;return{revision:1};},
        releaseCapturedExcept(){return()=>{released=true;};}};
    app._ctLocalStore=local;app._ctStore=new Proxy({}, {get(){assert.fail('A captured private draft must never fall back to another store');}});
    const saving=app.ctFlushDraft();await started.promise;app.ctFence();assert.equal(released,false);
    pending.resolve();assert.equal(await saving,true);await settle();
    assert.equal(released,true);assert.equal(writes,1);assert.equal(app.ctActive,false);assert.deepEqual(clone(app.ctValues),{});
});

test('local checkpoint indication waits for transaction completion and preserves failed editor text',async()=>{
    const pending=deferred(),started=deferred(),testScope={...scope,versionId:'local:test:pending-v',groupId:'local:test:pending-g'},
        {app,original}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true,ctValues:{[fieldId]:'active local text'}});
    app._ctLocalStore={async putDraft(){started.resolve();await pending.promise;return{revision:1};}};
    app.ctRefreshDraftSummaries=async()=>{};app.ctQueueDraft();assert.equal(app.ctLocalDraftState,'pending');
    await started.promise;assert.equal(app.ctLocalDraftState,'pending');assert.equal(app.ctSaved[original.id],undefined);
    pending.resolve();await app._ctDraftQueue;await settle();assert.equal(app.ctLocalDraftState,'checkpointed');assert.equal(app.ctDraftDirty,true);
    app._ctLocalStore.putDraft=async()=>{throw Error('Quota exceeded');};app.ctValues[fieldId]='new text that failed';app.ctQueueDraft();
    assert.equal(await app.ctFlushDraft(),false);assert.equal(app.ctLocalDraftState,'failed');assert.equal(app.ctSaved[original.id],undefined);
    assert.equal(app.ctValues[fieldId],'new text that failed');assert.match(app.ctError,/Draft was not stored/);clearTimeout(app._ctDraftTimer);
});

test('successful durable retry clears its own checkpoint warning and keeps the unsaved draft/history boundary',async()=>{
    const testScope={...scope,versionId:'local:test:warning-v',groupId:'local:test:warning-g'},
        {app,original}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true,ctValues:{[fieldId]:'Exact failed draft\r\n'}}),pending=deferred(),started=deferred();
    app.ctRefreshDraftSummaries=async()=>{};app._ctLocalStore={async putDraft(){throw Error('Transient quota');}};
    assert.equal(await app.ctFlushDraft(),false);const warning=app.ctError;assert.match(warning,/Draft was not stored/);
    app._ctLocalStore.putDraft=async()=>{started.resolve();await pending.promise;return{revision:1};};
    const retry=app.ctFlushDraft();await started.promise;assert.equal(app.ctError,warning,'pending retry is not confirmation');
    pending.resolve();assert.equal(await retry,true);assert.equal(app.ctError,'');assert.equal(app.ctCheckpointWarning,null);
    assert.equal(app.ctLocalDraftState,'checkpointed');assert.equal(app.ctDraftDirty,true);assert.equal(app.ctSaved[original.id],undefined);
});

test('a checkpoint retry cannot clear an unrelated error or another scope/unit warning',async()=>{
    for(const change of ['error','unit','scope']){
        const testScope={...scope,versionId:'local:test:warning-v',groupId:'local:test:warning-g'},
            {app}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true}),pending=deferred(),started=deferred();
        app.ctRefreshDraftSummaries=async()=>{};app._ctLocalStore={async putDraft(){throw Error('Transient quota');}};
        assert.equal(await app.ctFlushDraft(),false);
        app._ctLocalStore.putDraft=async()=>{started.resolve();await pending.promise;return{revision:1};};
        const retry=app.ctFlushDraft();await started.promise;
        if(change==='error')app.ctError='Unrelated export failure';
        if(change==='unit')app.ctCheckpointWarning.unitId='another-ID';
        if(change==='scope')app.ctCheckpointWarning.context.scope.groupId='local:test:another';
        const before=app.ctError;pending.resolve();assert.equal(await retry,true);assert.equal(app.ctError,before,change);
    }
});

test('a successful newer checkpoint resolves a superseded same-unit warning but an older completion cannot clear a newer failure',async()=>{
    const testScope={...scope,versionId:'local:test:warning-v',groupId:'local:test:warning-g'},
        {app}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true}),pending=deferred(),started=deferred();
    app.ctRefreshDraftSummaries=async()=>{};app._ctLocalStore={async putDraft(){throw Error('Transient quota');}};
    assert.equal(await app.ctFlushDraft(),false);app.ctValues[fieldId]='Newer complete draft';
    app._ctLocalStore.putDraft=async()=>({revision:1});assert.equal(await app.ctFlushDraft(),true);assert.equal(app.ctError,'');
    app.ctValues[fieldId]='In-flight draft';app._ctLocalStore.putDraft=async()=>{started.resolve();await pending.promise;return{revision:2};};
    const retry=app.ctFlushDraft();await started.promise;
    const head=[...app._ctDraftHeads.values()][0];app.ctError='Newer checkpoint failure';app.ctCheckpointWarning={head,attempt:head.attempts+1,unitId:app.ctSelection,context:app.ctContext(),message:app.ctError};
    pending.resolve();assert.equal(await retry,true);assert.equal(app.ctError,'Newer checkpoint failure');assert.ok(app.ctCheckpointWarning);
});

test('local draft discard requires explicit confirmation scoped to the selected ID',async()=>{
    const testScope={...scope,versionId:'local:test:discard-v',groupId:'local:test:discard-g'},
        {app}=harness({ctWorkspace:{scope:testScope},ctDraftDirty:true,ctValues:{[fieldId]:'keep local draft'}});
    let confirms=0;app.appConfirm=async(message,options)=>{confirms++;assert.match(message,/this ID/);assert.equal(options.confirmLabel,'Discard draft');return false;};
    app.ctFlushDraft=async()=>assert.fail('Rejected discard cannot checkpoint or delete work');
    app._ctLocalStore=new Proxy({}, {get(){assert.fail('Rejected discard cannot touch storage');}});
    assert.equal(await app.ctDiscardDraft(),false);assert.equal(confirms,1);assert.equal(app.ctValues[fieldId],'keep local draft');assert.equal(app.ctDraftDirty,true);
});

test('changing Settings to the workbook language closes its editor without deleting durable work',()=>{
    const {app,mixin}=harness({lang:'French',ctWorkspace:{scope:{...scope,versionId:'local:test:v',groupId:'local:test:g',language:'French'}}});
    app._ctStore={};mixin.watch.lang.call(app);
    assert.equal(app.ctActive,false);assert.equal(app.ctWorkspace,null);assert.deepEqual(clone(app.ctValues),{});
});

test('combined offline Open waits for validation, rejects duplicate clicks and leaves normal uploads alone',async()=>{
    const {app}=harness({ctUploadTest:true,ctUploadVisible:true,managedManagerAccess:true,ctUploadFiles:[{}]}),gate=deferred(),calls=[];
    app.ctPrepareUpload=async()=>{calls.push('prepare');app._ctAbort=new AbortController();await gate.promise;app.ctPrepared=[{}];};
    app.ctPublishPrepared=async()=>{calls.push('open');return true;};
    const opening=app.ctOpenTestSheet();assert.deepEqual(calls,['prepare']);
    assert.equal(await app.ctOpenTestSheet(),false,'duplicate click cannot prepare or open twice');
    gate.resolve();assert.equal(await opening,true);assert.deepEqual(calls,['prepare','open']);
    assert.equal(app._ctTestOpenRun,null);
    app.ctUploadTest=false;assert.equal(await app.ctOpenTestSheet(),false);assert.deepEqual(calls,['prepare','open']);
});

test('combined offline Open never opens failed, cancelled or superseded preparation',async()=>{
    for(const change of [app=>{app.ctUploadError='Invalid workbook';},app=>{app._ctAbort.abort();},
        app=>{app.managedCatalogScope='another-account';},app=>{app._ctEpoch=1;},app=>{app.ctUploadVisible=false;},app=>{app.ctUploadTest=false;}]){
        const {app}=harness({ctUploadTest:true,ctUploadVisible:true,managedManagerAccess:true,ctUploadFiles:[{}],ctPrepared:[{old:true}]}),gate=deferred();
        app.ctPrepareUpload=async()=>{app._ctAbort=new AbortController();await gate.promise;};
        app.ctPublishPrepared=()=>assert.fail('A failed or stale preparation cannot open old prepared work');
        const opening=app.ctOpenTestSheet();change(app);gate.resolve();
        assert.equal(await opening,false);assert.equal(app._ctTestOpenRun,null);
    }
});

// Explicit export lifecycle: held boundaries exercise real cancellation and durable collection receipts.
function exportHarness() {
    const h=harness(),{app,window,original}=h,hash='a'.repeat(64),journals=new Map(),workers=[],requests=[],downloads=[];
    const version={id:scope.versionId,name:'Timing fixture'},group={id:scope.groupId,contentMode:'clienttext'},team={language:scope.language},collection={id:'timed-collection'};
    const asset={role:'normal',name:'Fixture.xlsx',blob:new Blob(['immutable original']),parsed:{artifactHash:hash,parserVersion:'clienttext-v3'}};
    const manifest={groupId:group.id,versionId:version.id,language:team.language,assets:[{role:'normal',artifactHash:hash,descriptor:{role:'normal',assetHash:hash,parserVersion:'clienttext-v3'}}],units:[{id:original.id,values:{[fieldId]:'PRIVATE TARGET @ secret'}}]};
    app._ctStore={async getMetadata(){return{state:'ready',descriptors:[{role:'normal'}]};},async getSaved(){return{[original.id]:{values:{[fieldId]:'Local'}}};},async getUnitsByIds(){return[original];},async getAsset(){return asset;},
        async getRequest(s,k){return journals.get(k);},async putRequest(s,k,payload){journals.set(k,{payload:clone(payload)});},async deleteRequest(s,k){journals.delete(k);}};
    app.ctFlushDraft=async()=>true;app.managedReadDetails=async()=>{};
    app._cloud={async request(route,options={}){requests.push({route,options});return route.endsWith('/collections')?{collection}:{collection,manifest};}};
    window.saveAs=(blob,name)=>downloads.push({blob,name});
    window.ClientTextWorkerClient={create(){const worker={disposed:0,async exportWorkbook(bytes,parsed,saved,options){worker.options=options;options.onProgress({phase:'patching'});options.onProgress({phase:'packing'});return new Uint8Array([1,2,3]);},async packageWorkbooks(){return new Uint8Array([4]);},dispose(){this.disposed++;}};workers.push(worker);return worker;}};
    return{...h,version,group,team,collection,manifest,journals,workers,requests,downloads,asset,download:()=>app.ctDownload(collection,group,team.language,version),collect:()=>app.ctCollect(version,group,team,true)};
}
const flushExport=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
test('single local and frozen exports add the filename marker without changing original metadata',async()=>{
    for(const frozen of [false,true])for(const [input,expected]of [['Thai.xlsm','Thai_Translated.xlsm'],['Thai_Translated.XLSX','Thai_Translated.XLSX'],['Thai_Translated (1).xlsx','Thai (1)_Translated.xlsx']]){
        const h=exportHarness();h.asset.name=input;h.asset.parsed.filename=input;
        let parsedName;const create=h.window.ClientTextWorkerClient.create;
        h.window.ClientTextWorkerClient.create=()=>{const worker=create(),exportWorkbook=worker.exportWorkbook;worker.exportWorkbook=(bytes,parsed,...rest)=>{parsedName=parsed.filename;return exportWorkbook(bytes,parsed,...rest);};return worker;};
        assert.equal(await h.app.ctDownload(frozen?h.collection:null,h.group,h.team.language,h.version),true);
        assert.equal(h.downloads[0].name,expected);assert.equal(parsedName,input);assert.equal(h.asset.name,input);assert.equal(h.asset.parsed.filename,input);
    }
});
test('local and frozen paired exports keep colliding names distinct and preserve the matching workbook bytes',async()=>{
    for(const frozen of [false,true]){
        const h=exportHarness(),gender={...h.original,role:'gender',id:JSON.stringify(['gender','ClientStrings','ID/1'])},genderAsset={...h.asset,role:'gender',name:'Fixture_Translated.xlsx'};
        h.app._ctStore.getMetadata=async()=>({state:'ready',descriptors:[{role:'gender'},{role:'normal'}]});
        h.app._ctStore.getUnitsByIds=async()=>[h.original,gender];h.app._ctStore.getAsset=async(scope,role)=>role==='gender'?genderAsset:h.asset;
        h.app._ctStore.getSaved=async()=>({[h.original.id]:{values:{[fieldId]:'normal'}},[gender.id]:{values:{[fieldId]:'gender'}}});
        h.manifest.assets.push({...h.manifest.assets[0],role:'gender',descriptor:{...h.manifest.assets[0].descriptor,role:'gender'}});
        h.manifest.units.push({id:gender.id,values:{[fieldId]:'Frozen gender'}});
        let packaged;h.window.ClientTextWorkerClient.create=()=>({async exportWorkbook(bytes,parsed){return new Uint8Array([parsed.units[0].role==='gender'?2:1]);},async packageWorkbooks(files){packaged=files;return new Uint8Array([3]);},dispose(){}});
        assert.equal(await h.app.ctDownload(frozen?h.collection:null,h.group,h.team.language,h.version),true);
        assert.deepEqual(Array.from(packaged,file=>[file.name,Array.from(file.bytes)]),[['Fixture_Gender_Translated.xlsx',[2]],['Fixture_Translated.xlsx',[1]]]);
        assert.equal(h.downloads[0].name,'Timing fixture_Thai_ClientText_Translated.zip');
        assert.equal(h.asset.name,'Fixture.xlsx');assert.equal(genderAsset.name,'Fixture_Translated.xlsx');
    }
});
test('timed collection success retains measured report, uses subset originals and releases each dedicated worker on repeated runs',async()=>{
    const h=exportHarness(),{app}=h;
    for(let i=0;i<3;i++){
        assert.equal(await h.collect(),true);assert.equal(app.ctBusy,false);assert.equal(app._ctExportRun,null);
        assert.equal(app.ctExportTiming.status,'done');assert.equal(app.ctExportTiming.downloadStarted,true);assert.equal(h.journals.size,0);
        const labels=app.ctExportTiming.rows.map(row=>row.label);
        for(const label of ['Checkpoint / preparation','Collection request (network + server)','Manifest retrieval (network + server)','Indexed original lookup','Worker verification','Worker patching','Worker compression','Packaging','Download initiation'])assert(labels.includes(label),label);
        assert(app.ctExportTiming.rows.every(row=>row.status==='done' && row.elapsed>=0));assert(app.ctExportTiming.elapsed>=app.ctExportTiming.rows.reduce((sum,row)=>sum+row.elapsed,0));
        const report=h.mixin.computed.ctExportLogText.call(app);assert(!report.includes('PRIVATE'));assert(!report.includes(scope.accountId));assert.match(report,/not server CPU/);
    }
    assert.equal(h.workers.length,3);assert(h.workers.every(worker=>worker.disposed===1));assert.equal(h.downloads.length,3);
});
test('timed export reserves busy before checkpoint and rejects a simultaneous collection or export',async()=>{
    const h=exportHarness(),gate=deferred();h.app.ctFlushDraft=()=>gate.promise;
    const running=h.download();await settle();assert.equal(h.app.ctBusy,true);assert.equal(await h.download(),false);assert.equal(await h.collect(),false);
    h.app.ctAbortExport();assert.equal(await running,false);gate.resolve(true);await flushExport();assert.equal(h.requests.length,0);assert.equal(h.app.ctBusy,false);
});
for(const boundary of ['manifest','worker','packaging'])test('Abort during '+boundary+' suppresses download, terminates worker and ignores late progress/results',async()=>{
    const h=exportHarness(),gate=deferred();let options;
    if(boundary==='manifest')h.app._cloud.request=async(route,opts)=>{options=opts;return gate.promise;};
    else h.window.ClientTextWorkerClient.create=()=>{const worker={disposed:0,dispose(){this.disposed++;},async exportWorkbook(b,p,s,opts){options=opts;return boundary==='worker'?gate.promise:new Uint8Array([1]);},async packageWorkbooks(files,opts){options=opts;return gate.promise;}};h.workers.push(worker);return worker;};
    if(boundary==='packaging'){h.app._ctStore.getMetadata=async()=>({state:'ready',descriptors:[{role:'normal'},{role:'gender'}]});h.manifest.assets.push({...h.manifest.assets[0],role:'gender',descriptor:{...h.manifest.assets[0].descriptor,role:'gender'}});}
    const running=h.download();await flushExport();assert(options);const run=h.app._ctExportRun;
    h.app.ctAbortExport();
    if(boundary==='manifest')gate.reject(Object.assign(new Error('cancelled'),{name:'AbortError'}));
    assert.equal(await running,false);assert.equal(options.signal.aborted,true);assert.equal(h.app.ctBusy,false);assert.equal(run.timer,null);assert.equal(h.app.ctExportTiming.status,'aborted');
    const report=clone(h.app.ctExportTiming);options.onProgress?.({phase:'packing'});gate.resolve(new Uint8Array([9]));await flushExport();
    assert.deepEqual(clone(h.app.ctExportTiming),report);assert.equal(h.downloads.length,0);assert(h.workers.every(worker=>worker.disposed>=1));
});
test('Abort of in-flight collection reports uncertainty and retry reuses exact durable end request ID',async()=>{
    const h=exportHarness(),posted=deferred(),ids=[];let first=true;
    const normal=h.app._cloud.request;
    h.app._cloud.request=async(route,options)=>{
        if(!route.endsWith('/collections'))return normal(route,options);
        ids.push(options.body.idempotencyKey);
        if(first){first=false;options.signal.addEventListener('abort',()=>posted.reject(Object.assign(new Error('cancelled'),{name:'AbortError'})),{once:true});return posted.promise;}
        return{collection:h.collection};
    };
    const running=h.collect();await flushExport();h.app.ctAbortExport();assert.equal(await running,false);
    assert.equal(h.app.ctExportTiming.collection,'uncertain');assert.equal(h.journals.size,1);assert.equal(h.downloads.length,0);
    assert.equal(await h.collect(),true);assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
});
test('Abort after collection response waits for receipt persistence and retries that collection without another end POST',async()=>{
    const h=exportHarness(),gate=deferred(),put=h.app._ctStore.putRequest;let writes=0;
    h.app._ctStore.putRequest=async(...args)=>{if(++writes===2)await gate.promise;return put(...args);};
    const running=h.collect();await flushExport();assert.equal(h.app.ctExportTiming.collection,'accepted');h.app.ctAbortExport();
    assert.equal(await h.collect(),false,'durable receipt checkpoint prevents overlap');gate.resolve();assert.equal(await running,false);
    assert.equal([...h.journals.values()][0].payload.collection.id,h.collection.id);assert.equal(h.downloads.length,0);
    assert.equal(await h.collect(),true);assert.equal(h.requests.filter(request=>request.route.endsWith('/collections')).length,1);
});
for(const failure of ['collection','manifest','worker','saveAs'])test('timed '+failure+' failure retains report and receipt for safe retry without exposing error payloads',async()=>{
    const h=exportHarness(),normal=h.app._cloud.request;
    if(['collection','manifest'].includes(failure))h.app._cloud.request=async(route,opts)=>{if(route.endsWith(failure==='collection'?'/collections':'/manifest'))throw new Error('PRIVATE token=abc');return normal(route,opts);};
    if(failure==='worker')h.window.ClientTextWorkerClient.create=()=>({async exportWorkbook(){throw new Error('PRIVATE cell text');},dispose(){}});
    if(failure==='saveAs')h.window.saveAs=()=>{throw new Error('PRIVATE filename');};
    assert.equal(await h.collect(),false);assert.equal(h.app.ctBusy,false);assert.equal(h.app._ctExportRun,null);assert.equal(h.app.ctExportTiming.status,'failed');
    assert.equal(h.journals.size,1);assert.equal(h.downloads.length,0);assert(!h.mixin.computed.ctExportLogText.call(h.app).includes('PRIVATE'));
});
for(const lookup of ['metadata','units','asset'])test('local export identifies '+lookup+' lookup failure without copying raw errors or changing saved data',async()=>{
    const h=exportHarness(),before=clone(h.app.ctSaved),method={metadata:'getMetadata',units:'getUnitsByIds',asset:'getAsset'}[lookup],
        detail={metadata:'Workspace metadata',units:'Original records for saved values',asset:'Original workbook package'}[lookup];
    h.app._ctStore[method]=async()=>{throw Object.assign(new Error('PRIVATE workbook target token=secret'),{name:'InvalidStateError'});};
    assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),false);
    assert.equal(h.requests.length,0);assert.equal(h.downloads.length,0);assert.equal(h.app.ctBusy,false);
    assert.equal(h.app.ctExportTiming.status,'failed');assert.equal(h.app.ctExportTiming.failure.name,'InvalidStateError');
    assert.equal(h.app.ctExportTiming.failure.step,detail);assert.equal(h.app.ctExportTiming.rows.at(-1).detail,detail);
    const report=h.mixin.computed.ctExportLogText.call(h.app);
    assert.match(report,/Error type: InvalidStateError/);assert(report.includes('Failure step: '+detail));assert.match(report,/Reopen the same content group/);
    assert(!report.includes('PRIVATE'));assert(!report.includes('secret'));assert.match(h.app.ctError,/PRIVATE/,'exact error remains available in the workspace');
    assert.deepEqual(h.app.ctSaved,before);
});
test('missing original failure keeps only its allowlisted code while retry replaces the failed report',async()=>{
    const h=exportHarness(),lookup=h.app._ctStore.getUnitsByIds;
    h.app._ctStore.getUnitsByIds=async()=>{throw Object.assign(new Error('PRIVATE record ID'),{code:'CLIENTTEXT_ORIGINAL_UNIT_MISSING'});};
    assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),false);
    const report=h.mixin.computed.ctExportLogText.call(h.app);
    assert.match(report,/Failure code: CLIENTTEXT_ORIGINAL_UNIT_MISSING/);assert(!report.includes('PRIVATE'));assert.equal(h.downloads.length,0);
    assert.equal(h.app.ctExportTiming.rows.length,4);assert.equal(h.app.ctExportTiming.rows.at(-1).status,'failed');
    h.app._ctStore.getUnitsByIds=lookup;
    assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),true);
    assert.equal(h.app.ctExportTiming.failure,undefined);assert(!h.mixin.computed.ctExportLogText.call(h.app).includes('Failure code:'));assert.equal(h.downloads.length,1);
});
test('unknown error names and codes cannot enter the copyable export report',async()=>{
    const h=exportHarness();h.app._ctStore.getUnitsByIds=async()=>{throw {name:'PRIVATE-NAME',code:'PRIVATE-CODE',message:'PRIVATE-MESSAGE'};};
    assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),false);
    assert.equal(h.app.ctExportTiming.failure.name,'Error');assert.equal(h.app.ctExportTiming.failure.code,'CLIENTTEXT_EXPORT_FAILED');
    assert(!h.mixin.computed.ctExportLogText.call(h.app).includes('PRIVATE'));
});
test('private local workbook export failure retains its workspace and reports durable recovery truthfully',async()=>{
    const h=exportHarness();h.group.id='local:test:group';h.version.id='local:test:version';
    h.app.ctWorkspace={scope:{...scope,groupId:h.group.id,versionId:h.version.id}};h.app._ctLocalStore=mockOwnedStore(h.app._ctStore);
    h.app._ctLocalStore.getUnitsByIds=async()=>{throw Error('Synthetic lookup failure');};
    assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),false);
    const report=h.mixin.computed.ctExportLogText.call(h.app);
    assert.equal(h.app.ctExportTiming.localOnly,true);assert(!report.includes('only in this open tab'));assert(!report.includes('clears this session'));assert.match(report,/Local workbook/);
    assert.equal(h.downloads.length,0);assert.ok(h.app._ctLocalStore);
});
test('unavailable file backing is reported at workbook byte read before any export worker starts',async()=>{
    for(const name of ['NotFoundError','NotReadableError']){
        const h=exportHarness();h.asset.blob=new class extends Blob {async arrayBuffer(){throw Object.assign(new Error('PRIVATE file path'),{name});}}(['original']);
        assert.equal(await h.app.ctDownload(null,h.group,h.team.language,h.version),false);
        assert.equal(h.app.ctExportTiming.failure.code,'CLIENTTEXT_ORIGINAL_FILE_UNAVAILABLE');assert.equal(h.app.ctExportTiming.failure.name,name);
        assert.equal(h.app.ctExportTiming.failure.step,'Reading original workbook bytes');assert.match(h.app.ctError,/no longer readable from its disk location/);
        assert.equal(h.workers.length,0);assert.equal(h.downloads.length,0);assert.equal(h.requests.length,0);
        assert(!h.mixin.computed.ctExportLogText.call(h.app).includes('PRIVATE'));
    }
});
test('receipt cleanup failure after download initiation remains visible and retryable',async()=>{
    const h=exportHarness();h.app._ctStore.deleteRequest=async()=>{throw Error('Synthetic receipt cleanup failure');};
    assert.equal(await h.collect(),false);assert.equal(h.downloads.length,1);assert.equal(h.journals.size,1);
    assert.equal(h.app.ctExportTiming.downloadStarted,true);assert.equal(h.app.ctExportTiming.status,'failed');
    assert.equal(h.app.ctExportTiming.rows.at(-1).label,'Collection receipt cleanup');assert.equal(h.app.ctExportTiming.rows.at(-1).status,'failed');
    assert.equal(h.app.ctBusy,false);assert.equal(h.app._ctExportRun,null);assert.match(h.app.ctError,/receipt cleanup failure/);
});
test('scope change during indexed lookup cannot start worker or clear a newer scope busy flag',async()=>{
    const h=exportHarness(),gate=deferred();h.app._ctStore.getUnitsByIds=()=>gate.promise;
    const running=h.download();await flushExport();h.app.managedCatalogScope='new-account';h.app.ctBusy=true;gate.resolve([]);
    assert.equal(await running,false);assert.equal(h.app.ctBusy,true);assert.equal(h.downloads.length,0);assert.equal(h.workers.length,0);assert.equal(h.app.ctExportTiming.status,'aborted');
});

test('export setup failures release busy state and timer before any workbook request',async()=>{
    for(const setup of ['ctStorage','ctRequestScope']){
        const h=exportHarness();h.app[setup]=()=>{throw Error('Fixture setup failure');};
        assert.equal(await (setup==='ctStorage'?h.download():h.collect()),false);assert.equal(h.app.ctBusy,false);assert.equal(h.app._ctExportRun,null);assert.equal(h.app.ctExportTiming.status,'failed');assert.equal(h.requests.length,0);
    }
});
function exportClipboardHarness(writeText){
    const window={navigator:{clipboard:{writeText}}};vm.runInNewContext(fs.readFileSync(require.resolve('../public/clientTextExportProgress.js'),'utf8'),{window,AbortController,setInterval,clearInterval});
    const mixin=window.ClientTextExportProgress.mixin,app={...mixin.data(),ctExportLogText:'Phase-only timings',_ctExportReportId:{},$refs:{}};
    for(const [name,method]of Object.entries(mixin.methods))app[name]=method.bind(app);return app;
}
test('export clipboard acknowledgement cannot update a replacement report or duplicate a pending copy',async()=>{
    const gate=deferred();let writes=0;const app=exportClipboardHarness(async()=>{writes++;await gate.promise;});
    const copying=app.ctCopyExportLog();await app.ctCopyExportLog();assert.equal(writes,1);assert.equal(app.ctExportCopyMessage,'');
    app._ctExportReportId={};app._ctExportCopyRequest={};app.ctExportCopyBusy=true;gate.resolve();await copying;
    assert.equal(app.ctExportCopyMessage,'');assert.equal(app.ctExportCopyBusy,true);
});
test('export clipboard rejection expands and selects the retained timing report for manual copy',async()=>{
    const app=exportClipboardHarness(async()=>{throw Error('Clipboard unavailable');});let focused=0,selected=0;
    const details={open:false};app.$refs.ctExportLog={parentElement:details,focus(){focused++;},select(){selected++;}};
    await app.ctCopyExportLog();assert.equal(details.open,true);assert.equal(focused,1);assert.equal(selected,1);assert.match(app.ctExportCopyMessage,/Ctrl.C/);assert.equal(app.ctExportCopyBusy,false);
});

test('manual preparation retains the captured absence of a predecessor so later matching assignments cannot silently replace it',async()=>{
    const {app}=harness(),prepared={contentMode:'clienttext',language:'Thai'},cutoffs=[{language:'Thai',parentGroupId:null}];
    app.ctPolicy.versionPromotionProtocols=['manual-v1'];app.ctUploadVersion=null;app.ctUploadPredecessor={id:'head'};
    app._cloud={async request(path){assert.match(path,/promotion=manual/);return{version:null,group:null,predecessorCutoffs:cutoffs};}};
    assert.equal(await app.ctFindPreviousGroup(prepared),null);
    assert.deepEqual(prepared.predecessorCutoffs,cutoffs);
});

test('cancelling publication recovers a lost upload-creation receipt and cancels the whole batch before removing its journal',async()=>{
    const {app}=harness({managedManagerAccess:true}),body={versionId:'candidate',game:'poe2',promotion:'manual',idempotencyKey:'exact-create'},calls=[];
    app.managedBeginOperation=()=>({});app.managedFinishOperation=()=>{};app.managedSetOperationError=()=>{};app.ctRefreshLocal=async()=>{};
    app._ctStore={async getRequest(){return{payload:{groups:[{createBody:body},{uploadId:'known-upload'}]}};},async deleteRequest(){calls.push('delete');}};
    app._cloud={async request(path,options){calls.push({path,body:clone(options.body)});if(path==='/v1/content-uploads')return{upload:{id:'recovered-upload'}};return{};}};
    await app.ctCancelPublication({requestId:'pending-publication',payload:{kind:'publication'}});
    assert.deepEqual(calls[0].body,body);
    assert.deepEqual(calls[1].body.uploadIds,['recovered-upload','known-upload']);assert.equal(calls[2],'delete');
});
