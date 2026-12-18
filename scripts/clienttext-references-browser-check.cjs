/* node scripts/clienttext-browser-fixture.cjs --version-compare-only
 * Real API, translator access, private workbook, worker and native IndexedDB. */
'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');

module.exports = async ({ page, api, bootstrap, normal, JSZip, Codec, ClientState: State, failures }) => {
    const content = api.locals.content, filename = 'Thai_PoE2.xlsm', role = 'normal';
    const parsed = await Codec.parseWorkbook(normal, { filename, role, language: 'Thai' });
    const originals = await State.buildDescriptors(parsed.units, [{ role, hash: parsed.artifactHash, parserVersion: parsed.parserVersion }]);
    async function release(name, expectedHeadId) {
        const { upload } = content.createUpload('fixture-admin', { game: 'poe2', name, logicalKey: name, expectedHeadId,
            contentMode: 'clienttext', language: 'Thai', storageProtocol: State.STORAGE_PROTOCOL, idempotencyKey: randomUUID() });
        await content.receiveAsset(upload.id, role, 'fixture-admin', Readable.from([normal]), filename);
        return content.finalize(upload.id, 'fixture-admin', { storageProtocol: State.STORAGE_PROTOCOL,
            descriptors: originals.descriptors, summaries: originals.summaries, idempotencyKey: randomUUID() });
    }
    const { group } = await release('Older team release');
    const save = (recordId, target, revision = 0) => {
        const unit = parsed.units.find(row => row.recordId === recordId);
        const values = State.valuesFor(unit);
        values[unit.fields[0].id] = target;
        return content.save(group.id, unit.id, 'Thai', 'fixture-admin', {
            storageProtocol: State.STORAGE_PROTOCOL, role, assetHash: parsed.artifactHash, parserVersion: parsed.parserVersion,
            mutationId: randomUUID(), baseRevision: revision, values, reviewed: {},
            clientFacts: State.clientFacts(unit), originalValues: State.originalValues(unit)
        });
    };
    // Cross a real API page boundary. Only the second page has the final
    // accepted value for the editor's field.
    for (let revision = 0; revision < 100; revision++)
        save('complete', revision === 99 ? 'Approved Shield' : 'Prior Shield ' + revision, revision);
    save('record', 'First approved');

    // The private copy has its own bytes, wording, draft and unrelated ID.
    const zip = await JSZip.loadAsync(normal), part = 'xl/worksheets/sheet1.xml';
    zip.file(part, (await zip.file(part).async('string')).replace('Sword', 'Private Sword')
        .replace('Shield', 'Private Shield').replace('>noaudio<', '>secret-id<'));
    const file = { name: filename, mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
        buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) };
    await bootstrap(page, 'translator');
    await page.evaluate(() => window.__clientFixtureApp.ctOpenOfflineTest());
    const dialog = page.locator('.ctUploadDialog');
    await dialog.locator('section[aria-label="Current workbooks"] input[type=file]').first().setInputFiles(file);
    await dialog.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForFunction(() => {
        const vm = window.__clientFixtureApp;
        return vm.ctActive && !vm.ctBusy && !vm.workspaceInitializationActive || vm.ctUploadError;
    });
    const current = await page.evaluate(async () => {
        const vm = window.__clientFixtureApp;
        if (vm.ctUploadError) throw Error(vm.ctUploadError);
        const unit = vm.ctUnits.find(item => item.recordId === 'record');
        await vm.ctSelect(unit, true);
        return { profile: vm.cloudProfileId, role: vm.cloudUser.role, scope: { ...vm.ctWorkspace.scope },
            online: vm.managedOnlineAvailable, teams: vm.managedVersions.flatMap(version => version.contentGroups || []).map(item => item.id) };
    });
    assert.equal(current.profile, 'fixture-translator');
    assert.equal(current.role, 'translator');
    assert.equal(current.scope.accountId, current.profile);
    assert.equal(current.scope.language, 'Thai');
    assert.match(current.scope.groupId, /^local:test:/);
    assert.equal(current.online, true);
    assert.ok(current.teams.includes(group.id));
    const requests = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.startsWith('/v1/') && request.method() !== 'OPTIONS')
            requests.push([request.method(), decodeURIComponent(url.pathname + url.search), request.postData()]);
    });
    const reads = () => requests.filter(row => row[1].includes('/content-groups/'));
    const viewer = page.locator('.ctVersionDialog[open]');
    const choose = async () => {
        const selector = viewer.locator('#ctVersionSelect');
        await selector.locator('option').nth(1).waitFor({ state: 'attached' });
        assert.match(await selector.locator('option').nth(1).textContent(), /Older team release.*Team/);
        await selector.selectOption({ index: 1 });
        return settled();
    };
    async function settled() {
        await page.waitForFunction(() => window.__clientFixtureApp.ctVersionView?.phase === '');
        const state = await page.evaluate(() => {
            const vm = window.__clientFixtureApp;
            return { error: vm.ctVersionView.error, result: vm.ctVersionView.result, label: vm.ctVersionView.currentLabel,
                rows: vm.ctVersionRows.map(row => [row.previous, row.value]), groupId: vm.ctWorkspace.scope.groupId };
        });
        assert.equal(state.error, '');
        assert.equal(state.groupId, current.scope.groupId);
        return state;
    }
    const input = page.locator('textarea[data-ct-target]:visible').first();
    await input.fill('secret draft');
    const trigger = page.locator('.ctCompareVersion:visible').first();
    await trigger.click();
    const cold = await choose();
    assert.equal(cold.result.status, 'unprepared');
    assert.equal(reads().length, 0);
    await viewer.getByRole('button', { name: 'Prepare', exact: true }).click();
    const ready = await settled();
    assert.equal(ready.result.status, 'ready');
    assert.equal(ready.label, 'Draft');
    assert.deepEqual(ready.rows, [['Sword', 'Private Sword'], ['First approved', 'secret draft']]);
    assert.equal(reads().filter(row => row[1].endsWith('/original')).length, 1);
    const count = reads().length;
    await viewer.getByRole('button', { name: 'Original', exact: true }).click();
    assert.deepEqual((await settled()).rows[1], ['', 'secret draft']);
    await viewer.getByRole('button', { name: 'Latest saved', exact: true }).click();
    assert.equal((await settled()).rows[1][0], 'First approved');
    assert.equal(reads().length, count);
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), 'secret draft');
    assert.ok(await trigger.evaluate(element => document.activeElement === element));

    await page.locator('.lookupTab:visible').click();
    await page.locator('#editorLookupSearch').fill('Private Shield');
    await page.locator('.lookupResult:visible').first().click();
    await page.getByRole('button', { name: 'Compare version', exact: true }).click();
    const hit = await choose();
    assert.deepEqual(hit.rows, [['Shield', 'Private Shield'], ['Approved Shield', 'Original']]);
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#editorLookupSearch').inputValue(), 'Private Shield');
    assert.equal(await input.inputValue(), 'secret draft');
    save('record', 'Second approved', 1);
    await trigger.click();
    const updated = await choose();
    assert.equal(updated.result.revision, 2);
    assert.equal(updated.result.translation, 'Second approved');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    await page.context().setOffline(true);
    try {
        await trigger.click();
        const offline = await choose();
        assert.equal(offline.result.cached, true);
        assert.match(offline.result.savedLabel, /Last known team revision.*2/);
        assert.equal(offline.result.translation, 'Second approved');
        await page.keyboard.press('Escape');
    } finally {
        await page.context().setOffline(false);
    }
    assert.equal(await input.inputValue(), 'secret draft');
    const sync = await page.evaluate(async () => {
        const vm = window.__clientFixtureApp;
        const metadata = (await vm._ctStore.listWorkspaces({ accountId: vm.cloudProfileId })).find(row => row.groupId === vm.managedVersions[0].contentGroups[0].id);
        return { sequence: metadata.sequence, active: !!vm._ctSync, cache: (await indexedDB.databases()).some(row => row.name === 'sdeditor-clienttext-references') };
    });
    assert.deepEqual(sync, { sequence: 0, active: false, cache: true });
    assert.doesNotMatch(JSON.stringify(requests), /secret draft|Private Shield|Private Sword|secret-id|local:test:|\/units\//);
    const paths = reads().map(row => row[1]);
    assert.ok(reads().every(row => row[0] === 'GET'));
    assert.equal(paths.filter(path => path.endsWith('/original')).length, 1);
    assert.ok(paths.some(path => path.endsWith('/changes?limit=100&cursor=100')));
    assert.ok(paths.some(path => path.endsWith('/changes?limit=100&cursor=101')));
    await trigger.click();
    await choose();
    await page.evaluate(()=>{window.__clientFixtureApp.managedVersions=[];});
    await viewer.waitFor({state:'detached', timeout:5000});
    assert.equal(await input.inputValue(), 'secret draft');
    assert.deepEqual(failures, []);
    console.log('PASS private editor + Lookup with translator access, explicit Prepare, native cached team changes and offline revision');

    // A team editor can use the keyed endpoint even if the same reference
    // was previously prepared from a private workbook in another tab.
    save('record', 'Third approved', 2);
    await content.collect(group.id, 'Thai', 'fixture-admin', { endWindow: true, idempotencyKey: randomUUID() });
    const next = await release('Open team release', group.versionId);
    const team = await page.context().newPage();
    team.on('pageerror', error => failures.push(error.message));
    try {
        await bootstrap(team, 'translator');
        await team.evaluate(async ({ version, group }) => {
            const vm = window.__clientFixtureApp;
            await vm.ctOpenGroup(version, group, 'Thai');
            await vm.ctSelect(vm.ctUnits.find(item => item.recordId === 'record'), true);
        }, next);
        const queries = [];
        team.on('request', request => {
            const url = new URL(request.url());
            if (request.method() === 'GET' && url.pathname.startsWith('/v1/content-groups/' + group.id + '/'))
                queries.push(decodeURIComponent(url.pathname + url.search));
        });
        await team.locator('.ctCompareVersion:visible').first().click();
        const select = team.locator('#ctVersionSelect');
        const option = select.locator('option').filter({ hasText: 'Older team release' });
        await select.selectOption({ value: await option.getAttribute('value') });
        await team.waitForFunction(() => window.__clientFixtureApp.ctVersionView?.phase === '');
        const result = await team.evaluate(() => window.__clientFixtureApp.ctVersionView.result);
        const id = parsed.units.find(unit => unit.recordId === 'record').id;
        assert.deepEqual(queries, ['/v1/content-groups/' + group.id + '/teams/Thai/units/' + id + '/history?limit=1']);
        assert.equal(result.translation, 'Third approved');
        assert.equal(result.revision, 3);
        assert.deepEqual(failures, []);
        console.log('PASS team comparison reads one latest history event through the authenticated API');
    } finally {
        await team.close();
    }
};
