'use strict';
// Run via clienttext-local-browser-check.cjs --lookup-versions [--limited-heap].
// Use CLIENTTEXT_LOCAL_POE2 for the open workbook. Optionally specify a distinct
// Thai .xlsx in CLIENTTEXT_REFERENCE_POE2 + CLIENTTEXT_REFERENCE_COUNT for cold Prepare.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');

module.exports=async({page,context,bootstrap,importReal,temp,reports,errors,networkWrites,profile,hash})=>{
    console.log('Disposable profile',profile);
    page.on('crash',()=>errors.push('Renderer crashed'));
    page.on('pageerror',error=>console.error(error.message));
    const cdp=await context.newCDPSession(page);
    const heap=async()=>Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize/1048576);
    let peak=0, sampling=false;
    const timer=setInterval(async()=>{
        if(sampling)return;
        sampling=true;
        try{peak=Math.max(peak,await heap());}catch{}finally{sampling=false;}
    },150);
    const measure=async(label,start=Date.now(),extras={})=>{
        const ms=Date.now()-start,before=await heap();
        await cdp.send('HeapProfiler.collectGarbage');
        const retained=await heap();
        reports.push({case:label,ms,peakMiB:Math.max(peak,before),retainedMiB:retained,when:Date.now(),...extras});
        peak=retained;
        return retained;
    };
    try{
        const workbook=await importReal('poe2');
        await page.reload();await bootstrap();
        const current=await page.evaluate(async scope=>{
            const vm=window.__localApp;vm.inlineEditor=false;
            if(!await vm.ctOpenCached(await vm._ctStore.getMetadata(scope)))throw Error(vm.ctError);
            const unit=vm.ctUnits.find(u=>vm.ctFieldsFor(u).length===1 && vm.ctFieldsFor(u)[0].kind==='text' && vm.ctFieldsFor(u)[0].source);
            await vm.ctSelect(unit,true);vm.ctEditor=true;
            const field=vm.ctFieldsFor(unit)[0];
            return {limit:performance.memory.jsHeapSizeLimit,units:vm.ctUnits.length,id:unit.id,fieldId:field.id,original:field.target};
        },workbook.scope);
        await measure('Ready',Date.now(),{units:current.units,limit:current.limit});
        const target=page.locator('[data-ct-target]:visible').first();
        const draft='Thai draft · comparison fixture';
        await target.fill(draft);
        const lookup=page.locator('.lookupTab:visible').first(), dictionary=page.locator('.sideTabs:visible button').filter({hasText:'Dictionary'}).first();
        const search=page.locator('#editorLookupSearch:visible');
        const waitCatalog=()=>page.waitForFunction(()=>window.__localApp.lookupCatalogKey===window.__localApp.lookupSessionKey);
        await lookup.click();await waitCatalog();
        const query=async q=>{
            await search.fill(q);
            await page.waitForFunction(value=>window.__localApp.lookupAppliedQuery===value,q);
        };
        let start=Date.now();await query('Vorana');
        await page.locator('.lookupResult:visible').first().click();
        await measure('Vorana',start,{groups:await page.evaluate(()=>window.__localApp.lookupResultCount)});
        await page.evaluate(()=>window.sameResults=new WeakRef(window.__localApp.lookupResults));
        const times=[];
        for(let i=0;i<10;i++){
            await dictionary.click();
            start=Date.now();await lookup.click();await waitCatalog();
            times.push(Date.now()-start);
            assert.equal(await page.evaluate(()=>window.sameResults.deref()===window.__localApp.lookupResults),true);
        }
        await measure('10 returns to unchanged Lookup',Date.now(),{times});
        for(const term of ['Una','ไฟ','v']){
            start=Date.now();await query(term);
            await measure('Search '+term,start,{groups:await page.evaluate(()=>window.__localApp.lookupResultCount)});
        }
        // Exercise the real parser and storage with a second workbook. The
        // download is local and isolated from the actual team service.
        const source=process.env.CLIENTTEXT_REFERENCE_POE2;
        if(source){
            const count=Number(process.env.CLIENTTEXT_REFERENCE_COUNT);
            assert.ok(Number.isSafeInteger(count)&&count>0);
            await page.route('**/fixture/reference.xlsx',route=>route.fulfill({path:source}));
            start=Date.now();
            const result=await page.evaluate(async({count,assetHash,testCancel})=>{
                const vm=window.__localApp;
                const scope={...vm.ctWorkspace.scope,accountId:'test',versionId:'version-test',groupId:'group-test'};
                const version={id:scope.versionId,game:scope.game,branchId:scope.branchId};
                const descriptor={assetHash,role:'normal',parserVersion:ClientTextState.PARSER_VERSION,unitCount:count};
                const group={id:scope.groupId,versionId:version.id,language:scope.language,contentMode:'clienttext',
                    assets:[{role:'normal',name:'Thai.xlsx',descriptor}]};
                let downloads=0;
                const host={ctActive:true,ctWorkspace:{scope},activeContentGroup:group,managedOnlineAvailable:true,cloudUser:{id:'test',role:'admin'},
                    gameVersion:scope.game,cloudProfileId:'test',cloudSignedIn:true,cloudCanAccessAllLanguages:true,
                    _ctStore:vm._ctStore,_cloud:{request:async (path,{signal})=>{
                        if(!path.endsWith('/normal/original'))throw Error('Unexpected request');
                        downloads++;return (await fetch('/fixture/reference.xlsx',{signal})).blob();
                    }}};
                const prep=options=>ClientTextVersionCompare.prepare(host,{scope,version,group,current:()=>true,...options});
                if(testCancel){
                    for(const phase of ['Downloading workbook','opening','parsing']){
                        const controller=new AbortController();
                        let interrupted=false;
                        try {
                            await prep({signal:controller.signal, progress:event=>{
                                if(event.phase===phase && (phase!=='parsing' || event.rows>=1024))controller.abort();
                            }});
                        } catch(error) {
                            if(!controller.signal.aborted || error.name!=='AbortError')throw error;
                            interrupted=true;
                        }
                        if(!interrupted || await vm._ctStore.getMetadata(scope) || host._ctReferencePreparation)
                            throw Error('Partial reference or pending preparation after cancellation during '+phase);
                    }
                    downloads=0;
                }
                await prep(); await prep();
                const meta=await vm._ctStore.getMetadata(scope);
                if(meta.state!=='ready')throw Error('Incomplete reference');
                return {downloads,count:meta.unitCount};
            },{count,assetHash:hash(source),testCancel:process.argv.includes('--cancel-prepare')});
            assert.deepEqual(result,{count,downloads:1});
            await measure(process.argv.includes('--cancel-prepare')?'Cancel download, opening and batch parsing, retry and reuse':'Cold Prepare and reuse during broad search',start,result);
        }

        // Separate scoped versions share exactly one immutable original. Seed
        // metadata only, then write one correction through the normal store.
        await page.evaluate(async({id,fieldId})=>{
            const vm=window.__localApp,scope=vm.ctWorkspace.scope,store=vm._ctStore;
            const metadata=await store.getMetadata(scope),db=await OfflineStore.openClientTextDb();
            window.addReferences=async(first,last)=>{
                const tx=db.transaction([ClientTextStore.stores.meta],'readwrite');
                const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
                for(let i=first;i<=last;i++){
                    const versionId='local:test:fixture-'+i,groupId='local:test:group-'+i;
                    const item={...metadata,versionId,groupId,localWorkspaceId:versionId,
                        version:{...metadata.version,id:versionId,name:'Fixture '+i},
                        group:{...metadata.group,id:groupId,versionId}};
                    const key=store.scopeKey(item);
                    tx.objectStore(ClientTextStore.stores.meta).put({key:JSON.stringify([key,'meta']),scope:key,accountId:item.accountId,value:item});
                }
                await done;
            };
            await window.addReferences(1,1);
            const other={...scope,versionId:'local:test:fixture-1',groupId:'local:test:group-1'};
            const unit=await store.getUnit(other,id);
            await store.save(other,id,{jobId:'reference-correction',values:{...ClientTextState.originalValues(unit),[fieldId]:'Saved wording'},reviewed:{}});
            window.fatReads=0;
            for(const name of ['getUnits','getSaved','getCachedOriginal','listHistory']){
                const read=store[name].bind(store);
                store[name]=(...args)=>{window.fatReads++;return read(...args);};
            }
        },current);
        await query('Vorana');
        const compare=page.locator('[data-comparison-side="translation"] .ctCompareVersion:visible').first();
        const dialog=page.locator('.ctVersionDialog[open]'), select=dialog.locator('select');
        const choose=async n=>{
            const value=await select.locator('option').filter({hasText:new RegExp('^Fixture '+n+' ·')}).getAttribute('value');
            await select.selectOption(value);
            await page.waitForFunction(key=>{const vm=window.__localApp.ctVersionView;return vm?.selected===key && !vm.phase;},value);
            const outcome=await page.evaluate(()=>{const vm=window.__localApp.ctVersionView;return vm.error || vm.result?.status;});
            assert.equal(outcome,'ready');
        };
        await compare.click(); await choose(1);
        await page.screenshot({path:path.join(temp,'ct-compare-draft.png')});
        const changes=await page.evaluate(()=>window.__localApp.ctVersionRows[1].parts);
        assert.equal(changes.filter(p=>!p.added).map(p=>p.value).join(''),'Saved wording');
        assert.equal(changes.filter(p=>!p.removed).map(p=>p.value).join(''),draft);
        await dialog.getByRole('checkbox',{name:'Compare characters'}).check();
        await dialog.getByRole('checkbox',{name:'Show whitespace'}).check();
        assert.ok((await dialog.innerText()).includes('·'));
        await dialog.getByRole('checkbox',{name:'Show whitespace'}).uncheck();
        await dialog.getByRole('button',{name:'Original',exact:true}).click();
        assert.equal(await page.evaluate(()=>window.__localApp.ctVersionRows[1].previous),current.original);
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
        const one=await measure('Single prepared version');
        await page.evaluate(()=>window.addReferences(2,24));
        await page.locator('.lookupResult:visible').first().click();
        await page.getByRole('button',{name:'Compare version',exact:true}).first().click();
        await select.locator('option').nth(24).waitFor({state:'attached'});
        await page.evaluate(async()=>{
            const vm=window.__localApp,choices=vm.ctVersionView.choices;
            await Promise.all(choices.slice(0,6).map(choice=>vm.ctSelectReferenceVersion(choice.key)));
            if(vm.ctVersionView.selected!==choices[5].key || vm.ctVersionView.result?.status!=='ready')throw Error('Late comparison won');
        });
        start=Date.now();
        for(let i=1;i<=24;i++){
            await choose(i);
            if(i<=4){
                const theme=['light','grey','dark','modern-dark'][i-1];
                await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);
                assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
                await page.screenshot({path:path.join(temp,'ct-compare-'+theme+'.png')});
            }
        }
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
        const many=await measure('Lookup through 24 prepared versions',start);
        assert.ok(many<one+60,'Historical originals must not accumulate');
        assert.equal(await search.inputValue(),'Vorana');
        assert.equal(await target.inputValue(),draft);
        assert.equal(await page.evaluate(()=>window.fatReads),0);
        assert.deepEqual(errors,[]);assert.deepEqual(networkWrites,[]);
        fs.writeFileSync(path.join(temp,'ct-versions-check.json'),JSON.stringify(reports,null,2));
    } catch(error){
        console.log(await page.evaluate(()=>{const vm=window.__localApp;return {error:vm?.ctError,lookup:vm?.lookupPreparationError,
            copy:vm?.lookupCopyStatus,compare:vm?.ctVersionView?.error,choices:vm?.ctVersionView?.choices?.length};}).catch(()=>null));
        await page.screenshot({path:path.join(temp,'ct-compare-failure.png')}).catch(()=>{});
        throw error;
    } finally {clearInterval(timer);}
};
