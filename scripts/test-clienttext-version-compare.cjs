'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const S=require('../public/clientTextState.js');
const CT=require('../public/clientTextStore.js');
const viewer=require('../public/clientTextVersionCompare.js');
const {fixture,scope,fieldId,unit,asset}=require('./clienttext-storage-fixture.cjs');

function target(versionId=scope.versionId,groupId=scope.groupId,count=1){
    const descriptor={assetHash:asset.hash,parserVersion:S.PARSER_VERSION,unitCount:count,role:'normal'};
    return [{...scope,versionId,groupId},{id:versionId,game:scope.game,branchId:scope.branchId},
        {versionId,id:groupId,contentMode:'clienttext',language:scope.language,assets:[{...asset,blob:undefined,descriptor}]}];
}
function batches(records){
    return async(descriptor,name,emit)=>{
        for(let i=0;i<records.length;i+=128)await emit(records.slice(i,i+128));
        return {blob:asset.blob,parsed:{unitCount:records.length,parserVersion:S.PARSER_VERSION,artifactHash:asset.hash}};
    };
}
test('Prepare publishes only after verifying all rows, reuses an original, and reads one selected save',async()=>{
    const f=fixture(),item=unit();
    const meta=await f.store.prepareReference(...target(),batches([item]));
    assert.equal(meta.state,'ready');
    assert.equal(meta.summaries.normal.loaded,1);
    assert.equal((await f.store.getUnit(scope,item.id)).fields[0].source,item.fields[0].source);
    const saved=await f.store.save(scope,item.id,{jobId:'scoped-save',values:{[fieldId]:''},reviewed:{}});
    const [sibling,...rest]=target('v2','g2');
    f.operations.length=0;
    await f.store.prepareReference(sibling,...rest,()=>assert.fail('Should reuse the original'));
    assert.deepEqual(await f.store.getSavedUnit(scope,item.id),saved.saved);
    assert.equal(await f.store.getSavedUnit(sibling,item.id),undefined);
    assert.ok(f.operations.every(op=>op.method!=='getAll'));
    assert.equal(f.operations.filter(op=>op.name===CT.stores.cacheUnits).length,0);
    const changed=target();changed[2].assets[0].descriptor.assetHash='b'.repeat(64);
    await assert.rejects(f.store.prepareReference(...changed,batches([item])),/existing/);
    assert.equal((await f.store.getMetadata(scope)).signature,meta.signature);
});
test('cancellation, changed context, hash and duplicate failures leave no visible partial reference',async()=>{
    const f=fixture(),item=unit(),other={...item,recordId:'two',id:JSON.stringify(['normal',item.sheet,'two'])};
    const dest=target('v1','group1',2);
    const abort=new AbortController();
    await assert.rejects(f.store.prepareReference(...dest,async(d,n,emit)=>{
        await emit([item]);assert.equal(await f.store.getMetadata(scope),undefined);
        abort.abort();await emit([other]);
    },{signal:abort.signal}),{name:'AbortError'});
    await assert.rejects(f.store.prepareReference(...dest,batches([item, item])),/duplicate/);
    await assert.rejects(f.store.prepareReference(...dest,async(...args)=>{
        const result=await batches([item,other])(...args);
        result.parsed.artifactHash='b'.repeat(64);
        return result;
    }),/differs/);
    await assert.rejects(f.store.prepareReference(...dest,batches([item,other]),{guard:()=>false}),/context changed/);
    assert.equal(await f.store.getMetadata(scope),undefined);
    assert.equal(f.tables.get(CT.stores.cacheUnits).size,0);
    await f.store.prepareReference(...dest,batches([item,other]));
    assert.equal((await f.store.getMetadata(scope)).unitCount,2);
});
test('a later preparation wins and an obsolete worker cannot discard its verified rows',async()=>{
    const f=fixture(),winner=target('v2','group2'),item=unit();
    await assert.rejects(f.store.prepareReference(...target(),async(d,n,emit)=>{
        await emit([item]);
        await f.store.prepareReference(...winner,batches([item]));
        throw Error('stale');
    }),/stale/);
    assert.equal(await f.store.getMetadata(scope),undefined);
    assert.equal((await f.store.getUnit(winner[0],item.id)).id,item.id);
});
test('cache reuse verifies the retained file and game without loading the workbook',async()=>{
    const f=fixture();
    await f.store.prepareReference(...target(),batches([unit()]));
    const destination=target('v2','other');
    f.operations.length=0;
    const original=[...f.tables.get(CT.stores.cacheAssets).values()][0].value;
    original.parsed.game='poe1';
    await assert.rejects(f.store.prepareReference(...destination,()=>assert.fail()),/different game/);
    f.tables.get(CT.stores.cacheAssets).clear();
    await assert.rejects(f.store.prepareReference(...destination,()=>assert.fail()),/missing or incomplete/);
    assert.equal(f.operations.filter(op=>op.name===CT.stores.cacheUnits).length,0);
    assert.equal(await f.store.getMetadata(destination[0]),undefined);
});
test('a reference scan reads bounded pages and associates only saves from the selected group',async()=>{
    const f=fixture(),records=Array.from({length:260},(_,i)=>{
        const recordId='row " '+i;
        return {...unit(),recordId,id:JSON.stringify(['normal','ClientStrings',recordId])};
    });
    await f.store.prepareReference(...target('v1','group1',records.length),batches(records));
    for(const index of [0,127,128,259])await f.store.save(scope,records[index].id,
        {jobId:'save'+index,values:{[fieldId]:String(index)},reviewed:{}});
    const pages=[],hits=[];
    await f.store.scanReference(scope,(units,saved)=>{
        pages.push(units.length);
        for(const u of units)if(saved[u.id])hits.push(saved[u.id].values[fieldId]);
    });
    assert.deepEqual(pages,[128,128,4]);assert.deepEqual(hits.sort(),['0','127','128','259']);
    await assert.rejects(f.store.scanReference({...scope,language:'French'},()=>assert.fail()),/finish/);
});
test('diff has hard input and output limits and preserves blank values',()=>{
    assert.deepEqual(viewer.differences('','',false),[]);
    assert.equal(viewer.differences('a','b'.repeat(12001),true),null);
    const old=global.Diff;
    try{
        global.Diff={diffChars(a,b,options){assert.ok(options.maxEditLength<=512);return new Array(1025);}};
        assert.equal(viewer.differences('a','b',true),null);
    }finally{global.Diff=old;}
});
