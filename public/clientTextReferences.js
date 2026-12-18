/* Read-only ClientText comparisons. The catalog is metadata only. A team
 * reference has its own derived cache, never the live workspace's sync cursor. */
(function (root, factory) {
    const api = factory(root, typeof module === 'object' && module.exports ? require('./clientTextState.js') : null);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ClientTextReferences = api;
})(typeof globalThis === 'object' ? globalThis : self, function (root, State) {
    'use strict';
    const key = (...values) => JSON.stringify(values);
    const local = id => typeof id === 'string' && id.startsWith('local:test:');
    const scoped = row => ({ accountId: row.accountId, game: row.game, branchId: row.branchId || 'default',
        versionId: row.versionId, groupId: row.groupId, language: row.language });
    const identity = scope => key(scope.accountId, scope.game, scope.branchId || 'default', scope.versionId, scope.groupId, scope.language);
    const stale = () => Object.assign(new Error('The workbook or comparison changed.'), { stale: true, name: 'AbortError' });
    const denied = () => new Error('This workbook is no longer available to this account. Reopen the version selector.');
    const invalid = () => new Error('Could not verify the team revision. Reconnect and select this version again.');
    const offline = error => ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error?.code);
    const canConnect = host => !!host.managedOnlineAvailable && !!host._cloud?.request && root.navigator?.onLine !== false;
    const profile = host => host.cloudProfileId || host.cloudUser?.id || 'guest';
    function teamAccess(host, scope) {
        const user = host.cloudUser;
        return !!(host.cloudSignedIn && user && scope && user.id === scope.accountId && user.id !== 'guest'
            && profile(host) === user.id && host.gameVersion === scope.game
            && (host.branchId || 'default') === (scope.branchId || 'default') && scope.language && scope.language !== 'all'
            && host.managedCatalogAccess !== false && !host._cloud?.destroyed
            && (['admin', 'manager'].includes(user.role) || user.role === 'translator' && user.language === scope.language && user.language !== 'all'));
    }
    function contextKey(host, context) {
        const user = host.cloudUser, scope = context.scope;
        return key(identity(scope), context.language, context.unit?.id, context.field?.id,
            host.ctActive, host.ctOfflineTest, host.ctWorkspace?.scope && identity(host.ctWorkspace.scope),
            profile(host), host.gameVersion, host.branchId, host.lang, host._ctEpoch, host.cloudSignedIn,
            user?.id, user?.role, user?.language, user?.assignmentVersion, host.cloudCanAccessAllLanguages, host.managedCatalogScope);
    }
    function capture(host, context, options) {
        const owner = contextKey(host, context), scope = scoped(context.scope), client = host._cloud;
        if (!scope.accountId || profile(host) !== scope.accountId || !['poe1', 'poe2'].includes(scope.game)
            || host.gameVersion !== scope.game || (host.branchId || 'default') !== scope.branchId
            || !scope.language || scope.language === 'all' || context.language && context.language !== scope.language
            || !scope.groupId || !scope.versionId || !local(scope.groupId) && !teamAccess(host, scope)) throw denied();
        const guard = () => !options.signal?.aborted && client === host._cloud && owner === contextKey(host, context)
            && (!options.guard || options.guard());
        const check = () => { if (!guard()) throw stale(); };
        check();
        return { scope, client, owner, guard, check };
    }
    function versionMatches(version, scope) {
        return version?.id && version.game === scope.game && (version.branchId || 'default') === scope.branchId;
    }
    function groupMatches(group, version, language, role) {
        return group?.id && group.versionId === version.id && group.contentMode === 'clienttext' && group.language === language
            && (!group.teams || group.teams.some(team => team.language === language))
            && (!group.roles?.length || group.roles.includes(role))
            && (!group.assets?.length || group.assets.some(asset => asset.role === role));
    }
    function canReadUnitHistory(host, source, role) {
        // Lookup can point at a sibling group. Check the actual editor too,
        // before putting an ID into a request, even if Lookup reports a team.
        const active = host.ctWorkspace?.scope;
        if (!host.ctActive || host.ctOfflineTest || !teamAccess(host, active) || !teamAccess(host, source)
            || source.versionId !== active.versionId || !active.groupId
            || [active.versionId, active.groupId, source.groupId].some(id => /^(local|staged):/.test(id))) return false;
        if (identity(active) === identity(source)) return true;
        const release = host.managedVersions?.find(version => version.id === active.versionId);
        return versionMatches(release, source) && release.contentGroups?.some(group => group.id === source.groupId
            && groupMatches(group, release, source.language, role));
    }
    function matchesOriginal(metadata, group, role) {
        const descriptors = metadata?.descriptors;
        if (!group || metadata?.state !== 'ready' || !metadata.signature || metadata.localRestorePending
            || metadata.cacheMigration !== 'complete' || !Array.isArray(descriptors) || !descriptors.length || descriptors.length > 2
            || new Set(descriptors.map(item => item?.role)).size !== descriptors.length
            || role && !descriptors.some(item => item?.role === role)) return false;
        const state = State || root.ClientTextState;
        try {
            if (descriptors.some(item => metadata.originalCaches?.[item.role] !==
                state.originalCacheKey(item.assetHash, item.parserVersion, item.role, item))
                || descriptors.reduce((count, item) => count + item.unitCount, 0) !== metadata.unitCount
                || state.hash({ descriptors, unitCount: metadata.unitCount }) !== metadata.signature) return false;
        } catch (_) { return false; }
        // An immutable group may be known before its originals are prepared.
        // Bind any cached copy to the release's actual hashes and parser settings.
        if (!group.assets?.length) return true;
        if (group.assets.length !== descriptors.length) return false;
        return descriptors.every(found => {
            const asset = group.assets.find(item => item?.role === found.role);
            if (!asset) return false;
            const expected = asset.descriptor || asset;
            return (!expected.role || expected.role === asset.role) && (!asset.artifactHash || found.assetHash === asset.artifactHash)
                && ['assetHash', 'parserVersion', 'schemaHash', 'importOptionsHash', 'unitCount'].every(name =>
                    expected[name] == null || found[name] === expected[name]);
        });
    }
    function choiceFor(scope, version, group, metadata, role) {
        const privateWorkbook = local(group.id), prepared = matchesOriginal(metadata, group, role);
        const created = version.createdAt || group.createdAt || metadata?.createdAt;
        const date = new Date(created);
        const name = version.name || metadata?.name || metadata?.assetNames?.[role] || version.id;
        const label = [name, group.name !== name && group.name, privateWorkbook ? 'Local' : 'Team',
            Number.isFinite(date.getTime()) && date.toLocaleString(), prepared ? 'Ready' : 'Prepare'].filter(Boolean).join(' · ');
        return Object.freeze({ key: identity(scope), label, scope: Object.freeze(scope), version, group, local: privateWorkbook, prepared,
            signature: prepared ? metadata.signature : '', createdAt: date.getTime() || 0 });
    }

    // A request from a private editor must not even reveal its selected ID.
    // A contiguous stream of the team's own events lets us match locally.
    const PAGE = 100;
    function openReplay() {
        return new Promise((resolve, reject) => {
            const request = root.indexedDB.open('sdeditor-clienttext-references', 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore('sequences', { keyPath: 'key' });
                request.result.createObjectStore('accepted', { keyPath: 'key' });
            };
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => db.close();
                resolve(db);
            };
            request.onerror = () => reject(request.error);
        });
    }
    function replayStore(db, namespace, check) {
        const request = req => new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        async function transact(mode, run) {
            check();
            const tx = db.transaction(['sequences', 'accepted'], mode);
            const done = new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onabort = () => reject(tx.error || invalid());
            });
            try {
                const cursors = tx.objectStore('sequences'), rows = tx.objectStore('accepted');
                const head = await request(cursors.get(namespace));
                check();
                if (head && (head.key !== namespace || !Number.isSafeInteger(head.sequence) || head.sequence < 0)) throw invalid();
                const result = await run(head?.sequence || 0, rows, cursors);
                check();
                await done;
                check();
                return result;
            } catch (error) {
                try { tx.abort(); } catch (_) { /* Already completed or aborted. */ }
                await done.catch(() => {});
                throw error;
            }
        }
        // A single unit's history can be ahead of the replay, but tells us
        // nothing about intervening events. Keep it out of the changes cursor.
        const pointKey = id => key(namespace, 'history', id);
        async function readRow(rows, rowKey, id) {
            const row = await request(rows.get(rowKey));
            if (row && (row.key !== rowKey || !Number.isSafeInteger(row.sequence) || row.sequence < 1
                || row.unit?.unitId !== id || !Number.isSafeInteger(row.unit.revision) || row.unit.revision < 1)) throw invalid();
            return row;
        }
        async function snapshot(sequence, rows, id) {
            const value = await readRow(rows, key(namespace, id), id);
            if (value && value.sequence > sequence) throw invalid();
            const point = await readRow(rows, pointKey(id), id);
            const latest = point && (!value || point.unit.revision >= value.unit.revision) ? point : value;
            return { sequence, unit: value?.unit, latest };
        }
        return {
            read: id => transact('readonly', (sequence, rows) => snapshot(sequence, rows, id)),
            acceptHistory: (id, event, known) => transact('readwrite', async (sequence, rows) => {
                // Recheck in the write transaction in case another tab finished first.
                const { latest } = await snapshot(sequence, rows, id);
                verifyLatest(event?.after, latest?.unit, known);
                if (!event) return;
                if (event.sequence <= sequence && latest?.sequence !== event.sequence) throw invalid();
                if (latest && (event.sequence < latest.sequence
                    || (event.sequence === latest.sequence) !== (event.after.revision === latest.unit.revision))) throw invalid();
                rows.put({ key: pointKey(id), sequence: event.sequence, unit: event.after });
            }),
            append: (after, changes) => transact('readwrite', (sequence, rows, cursors) => {
                // A competing window may have already advanced this cursor.
                if (sequence !== after) return false;
                for (const change of changes) rows.put({ key: key(namespace, change.unit.unitId),
                    sequence: change.sequence, unit: change.unit });
                cursors.put({ key: namespace, sequence: changes.at(-1).sequence });
                return true;
            })
        };
    }
    function verifyPage(page, after) {
        if (!Number.isSafeInteger(page?.sequence) || page.sequence < after || !Array.isArray(page.changes)
            || page.changes.length > PAGE) throw invalid();
        let next = after;
        for (const { sequence, unit } of page.changes) {
            if (sequence !== ++next || !unit?.unitId || typeof unit.unitId !== 'string'
                || unit.id && unit.id !== unit.unitId || !Number.isSafeInteger(unit.revision) || unit.revision < 1
                || !unit.values || typeof unit.values !== 'object' || Array.isArray(unit.values)) throw invalid();
        }
        if (page.nextCursor == null ? next !== page.sequence
            : next === after || next >= page.sequence || String(next) !== page.nextCursor) throw invalid();
        return next;
    }
    function verifyLatest(row, ...known) {
        const state = State || root.ClientTextState;
        for (const prior of known) {
            if (!prior || prior === row) continue;
            if (!row || row.revision < prior.revision || row.revision === prior.revision
                && (row.saved !== prior.saved || state.stableStringify(row.values) !== state.stableStringify(prior.values))) throw invalid();
        }
    }
    function verifyHistory(data, unit) {
        if (!Array.isArray(data?.history) || data.history.length > 1) throw invalid();
        if (!data.history.length && data.nextCursor == null) return null;
        const event = data.history[0], row = event?.after;
        if (!Number.isSafeInteger(event?.sequence) || event.sequence < 1
            || row?.unitId !== unit.id || row.id !== unit.id || row.role !== unit.role
            || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision > event.sequence
            || typeof row.saved !== 'boolean' || row.syncRecovery) throw invalid();
        (State || root.ClientTextState).normalizeValues(unit, row.values);
        return event;
    }
    async function acceptedTeam(host, openDb, choice, metadata, source, unit, saved, check, signal) {
        const scope = choice.scope;
        const id = unit.id;
        const bound = saved?.remoteBase;
        const known = bound && bound.unitId === id && bound.revision === saved.serverRevision && bound.revision > 0 ? bound : null;
        const path = '/v1/content-groups/' + encodeURIComponent(scope.groupId) + '/teams/' + encodeURIComponent(scope.language);
        let db, state;
        const lastKnown = () => {
            const cached = state?.latest?.unit;
            return { unit: known && (!cached || cached.revision < known.revision) ? known : cached, cached: true };
        };
        try { db = await openDb(); }
        catch (error) {
            check();
            if (!canConnect(host) && known) return { unit: known, cached: true };
            throw error;
        }
        try {
            const cache = replayStore(db, key(identity(scope), metadata.signature), check);
            state = await cache.read(id);
            if (!canConnect(host)) return lastKnown();
            if (canReadUnitHistory(host, source, unit.role)) {
                check();
                const data = await host._cloud.request(path + '/units/' + encodeURIComponent(id) + '/history?limit=1', { signal });
                check();
                const event = verifyHistory(data, unit);
                if ((event?.after.revision || 0) < (saved?.serverRevision || 0)) throw invalid();
                await cache.acceptHistory(id, event, known);
                return { unit: event?.after, cached: false };
            }
            for (let page = 0; page < 10000; page++) {
                check();
                const data = await host._cloud.request(path + '/changes?limit=' + PAGE
                    + (state.sequence ? '&cursor=' + state.sequence : ''), { signal });
                check();
                const next = verifyPage(data, state.sequence);
                if (data.sequence < Math.max(metadata.sequence || 0,
                    choice.group.teams?.find(team => team.language === scope.language)?.sequence || 0))
                    throw invalid();
                if (data.changes.length) {
                    const applied = await cache.append(state.sequence, data.changes);
                    state = await cache.read(id);
                    if (!applied || state.sequence !== next) continue;
                }
                if (!data.nextCursor) {
                    verifyLatest(state.unit, state.latest?.unit, known);
                    return { unit: state.unit, cached: false };
                }
            }
            throw invalid();
        } catch (error) {
            check();
            if (offline(error)) return lastKnown();
            throw error;
        } finally { db.close?.(); }
    }

    function missing(status, message) {
        return { status, source: null, original: null, translation: null, saved: false, revision: null, cached: false,
            message, decision: '', savedLabel: 'Saved unavailable' };
    }
    function selectedText(unit, field, row, choice, cached) {
        const state = State || root.ClientTextState;
        const result = { ...missing('ready', ''), source: field.source, original: field.target, cached };
        if (!row && cached) return { ...result, message: 'Reconnect to verify the latest team translation.' };
        if (row) {
            if (row.unitId !== unit.id || row.role && row.role !== unit.role || row.id && row.id !== unit.id
                || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.syncRecovery
                || row.conflicts?.length || row.provenance?.conflicts?.length) throw invalid();
            const values = state.normalizeValues(unit, row.values);
            const options = { game: choice.scope.game };
            const decision = state.englishIntentFor(field, row, options) ? 'Use English'
                : state.baseVariantIntentFor(unit, field, row, options, values).length ? 'Use base translation' : '';
            if (row.saved === true) {
                return { ...result, translation: values[field.id], saved: true, revision: row.revision, decision,
                    savedLabel: (cached ? 'Last known team revision' : 'Latest saved') + ' · r' + row.revision };
            }
            // A review-only row can record a deliberate fallback without
            // establishing a saved target. Never display carried review text.
            if (row.saved !== false || !row.provenance?.sourceOnly && !decision) throw invalid();
            if (cached) return { ...result, message: 'Reconnect to verify the latest team translation.' };
            result.decision = decision;
        }
        return { ...result, translation: field.target, savedLabel: 'Original · No save yet' };
    }

    function create(host, { openDb = openReplay } = {}) {
        let catalog = null;
        async function list(context, options = {}) {
            const { scope, owner, client, check, guard } = capture(host, context, options);
            const role = context.unit.role;
            const rows = await host._ctStore.listWorkspaces({ accountId: scope.accountId, game: scope.game,
                branchId: scope.branchId, language: scope.language }, { guard });
            check();
            const ready = new Map(), choices = new Map();
            for (const row of rows) {
                if (row?.state !== 'ready' || row.localRestorePending || row.accountId !== scope.accountId
                    || row.game !== scope.game || row.branchId !== scope.branchId || row.language !== scope.language
                    || !row.groupId || !row.versionId || identity(row) === identity(scope)) continue;
                if (local(row.groupId) && local(row.versionId)) {
                    const version = row.version || { id: row.versionId, game: row.game, branchId: row.branchId, name: row.name };
                    const group = row.group || { id: row.groupId, versionId: row.versionId, contentMode: 'clienttext', language: row.language };
                    if (version.id !== row.versionId || group.id !== row.groupId || !versionMatches(version, scope)
                        || !groupMatches(group, version, scope.language, role) || !matchesOriginal(row, group, role)) continue;
                    choices.set(identity(row), choiceFor(scoped(row), version, group, row, role));
                } else ready.set(identity(row), row);
            }
            let versions = host.managedVersions || [];
            if (teamAccess(host, scope)) {
                // Managed metadata is normally already populated on startup,
                // including when an independent private workbook is active.
                if (!versions.length && canConnect(host)) {
                    try {
                        const response = await client.request('/v1/versions?' + new URLSearchParams({
                            game: scope.game, branchId: scope.branchId,
                            ...(host.cloudCanAccessAllLanguages ? { includeWithdrawn: '1' } : {})
                        }), { signal: options.signal });
                        versions = response.versions || [];
                    } catch (error) {
                        check();
                        if (!offline(error)) throw error;
                    }
                    check();
                }
                for (const version of versions) {
                    if (!versionMatches(version, scope) || version.id.startsWith('local:')
                        || version.status === 'withdrawn' && !host.cloudCanAccessAllLanguages) continue;
                    for (const group of version.contentGroups || []) {
                        if (!groupMatches(group, version, scope.language, role) || /^(local|staged):/.test(group.id)) continue;
                        const selected = { ...scope, versionId: version.id, groupId: group.id }, id = identity(selected);
                        if (id === identity(scope)) continue;
                        choices.set(id, choiceFor(selected, version, group, ready.get(id), role));
                    }
                }
            }
            check();
            catalog = { owner, choices, independent: versions !== host.managedVersions };
            return [...choices.values()].sort((a, b) => b.createdAt - a.createdAt || a.label.localeCompare(b.label));
        }
        async function read(context, choice, options = {}) {
            const captured = capture(host, context, options), list = catalog, selected = list?.choices.get(choice?.key);
            if (!selected || list.owner !== captured.owner || identity(choice.scope) !== selected.key) throw denied();
            const scope = scoped(selected.scope), localOnly = selected.local;
            const stillListed = () => {
                if (list.independent && !host.managedVersions?.length) return true;
                const current = host.managedVersions?.find(version => version.id === scope.versionId);
                return versionMatches(current, scope) && (current.status !== 'withdrawn' || host.cloudCanAccessAllLanguages)
                    && current.contentGroups?.some(group => group.id === scope.groupId
                        && groupMatches(group, current, scope.language, context.unit.role));
            };
            const guard = () => captured.guard() && catalog === list && identity(scope) === selected.key
                && (localOnly || teamAccess(host, scope) && stillListed());
            const check = () => { if (!guard()) throw stale(); };
            check();
            const { id, role, sheet, recordId } = context.unit;
            const { id: fieldId, name, form, kind } = context.field;
            if (id !== key(role, sheet, recordId) || fieldId !== key(name, form ?? null)) throw denied();
            const store = host._ctStore;
            const metadata = await store.getMetadata(scope, { guard });
            check();
            if (!metadata && !localOnly) return missing('unprepared', 'Prepare this workbook to compare this field.');
            if (!metadata || identity(metadata) !== selected.key || !matchesOriginal(metadata, selected.group, role)
                || selected.signature && metadata.signature !== selected.signature
                || metadata.version && metadata.version.id !== scope.versionId
                || metadata.group && (metadata.group.id !== scope.groupId || metadata.group.versionId !== scope.versionId))
                return missing('unavailable', 'The selected original could not be verified. Choose another version.');
            const unit = await store.getUnit(scope, id, { guard });
            check();
            if (!unit || unit.id !== id || unit.role !== role || unit.sheet !== sheet || unit.recordId !== recordId)
                return missing('absent-unit', 'No matching entry in this version.');
            const fields = unit.fields.filter(candidate => candidate.id === fieldId), field = fields[0];
            if (fields.length !== 1 || field.name !== name || (field.form ?? null) !== (form ?? null) || field.kind !== kind
                || typeof field.source !== 'string' || typeof field.target !== 'string')
                return missing('absent-field', 'No matching field or form in this version.');
            try {
                const saved = await store.getSavedUnit(scope, id, { guard });
                check();
                const result = localOnly ? { unit: saved, cached: false }
                    : await acceptedTeam(host, openDb, selected, metadata, captured.scope, unit, saved, check, options.signal);
                check();
                return selectedText(unit, field, result.unit, selected, result.cached);
            } catch (error) {
                check();
                if (error.stale || error.name === 'AbortError') throw error;
                if ([401, 403, 404].includes(error.status)) throw denied();
                return { ...missing('ready', 'Saved wording could not be verified. Select Original or retry the comparison.'),
                    source: field.source, original: field.target };
            }
        }
        return { list, read };
    }
    return { create, teamAccess, matchesOriginal };
});
