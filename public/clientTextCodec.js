/* ClientText OOXML adapter. Originals stay immutable; exports patch targets and status colors. */
(function (root, factory) {
    const node = typeof module === 'object' && module.exports;
    const api = factory(root, node ? require('./vendor/fast-xml-parser-5.11.2.min.js').default : root.XMLParser?.default || root.XMLParser,
        node ? require('./clientTextState.js') : root.ClientTextState,
        node ? require('../../SDEditor-API/node_modules/jszip') : root.JSZip);
    if (node) module.exports = api;
    else root.ClientTextCodec = api;
})(typeof globalThis === 'object' ? globalThis : self, function (root, XMLParser, State, JSZip) {
    'use strict';
    const VERSION = 1, RED = 'FA8072', ORANGE = 'FF9966';
    const PARSER_VERSION = 'clienttext-v4', PARSER_VERSIONS = Object.freeze(['clienttext-v1', 'clienttext-v2', 'clienttext-v3', PARSER_VERSION]);
    const FILLS = State.FILLS;
    // Stronger worksheet tabs are display-only; cell fills remain the status contract.
    const TAB_COLORS = Object.freeze({ ...FILLS, revised: '793BB6', filled: '2F75B5' });
    const FORMS = ['MS', 'FS', 'NS', 'MP', 'FP', 'NP'];
    const CLASS_FORMS = Object.freeze(['StrFour', 'IntFour', 'DexFour', 'StrDexFour', 'DexIntFour', 'StrIntFour',
        'StrFourb', 'IntFourb', 'DexFourb', 'StrDexFourb', 'DexIntFourb', 'StrIntFourb']);
    const NOTES = new Set(['Notes', 'Translation Note']);
    const METADATA = new Set(['Tags', 'ModType', 'StatMagnitude1 Stat', 'ModDomain', 'Generation Type', 'Character', 'Character Class']);
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const enabled = value => !['0', 'false', 'off'].includes(String(value).toLowerCase());
    const modernLayout = version => version === 'clienttext-v3' || version === 'clienttext-v4';
    const array = value => value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
    const error = (message, code = 'CLIENTTEXT_INVALID_WORKBOOK') => Object.assign(new Error(message), { code });
    function detectGame(workbook) {
        // Use internal identities, never a translated name or a filename. Gender
        // and partial exports may contain no game evidence; their chosen release
        // remains authoritative. Do not guess from overlapping sheet names.
        const games = new Set(), sheets = new Set((workbook.sheets || []).map(sheet => sheet.name));
        for (const unit of workbook.units || []) {
            sheets.add(unit.sheet);
            if (unit.sheet !== 'Characters') continue;
            if (/^Metadata\/Characters\/(Str|Int|Dex|StrDex|DexInt|StrInt|StrDexInt)\/\1$/.test(unit.recordId)) games.add('poe1');
            if (/^Metadata\/Characters\/(Str|Int|Dex|StrDex|DexInt|StrInt)\/\1Fourb?$/.test(unit.recordId)) games.add('poe2');
        }
        // Corroborated full-export table signatures also cover retained caches
        // whose parsed metadata omits the unit array.
        if (sheets.has('GrantedEffects') && sheets.has('IndexableSkillGems')) games.add('poe1');
        if (sheets.has('NPCTalkDialogueTextAudio') && sheets.has('SupportGemFamily')) games.add('poe2');
        if (games.size > 1) throw error('The workbook contains conflicting PoE1 and PoE2 game markers.', 'CLIENTTEXT_GAME_CONFLICT');
        return games.values().next().value || null;
    }
    function assertGame(workbook, expected) {
        if (expected !== undefined && !['poe1', 'poe2'].includes(expected)) throw error('Select PoE1 or PoE2 for the workbook.', 'CLIENTTEXT_GAME_MISMATCH');
        const game = detectGame(workbook);
        if (game && expected && game !== expected) throw error('This is a ' + (game === 'poe1' ? 'PoE1' : 'PoE2')
            + ' workbook. Select that game before preparing or opening it.', 'CLIENTTEXT_GAME_MISMATCH');
        return game;
    }
    function parserVersion(value) {
        if (!PARSER_VERSIONS.includes(value)) throw error('Unsupported ClientText parser version: ' + value + '.', 'CLIENTTEXT_UNSUPPORTED_PARSER');
        return value;
    }
    function local(node, name) {
        if (!node || typeof node !== 'object') return undefined;
        const keys = Object.keys(node).filter(key => key === name || !key.startsWith('@_') && key.split(':').pop() === name);
        if (keys.length > 1) throw error('Ambiguous XML element: ' + name + '.');
        return keys.length ? node[keys[0]] : undefined;
    }
    function attr(node, name) {
        if (!node || typeof node !== 'object') return undefined;
        if (own(node, '@_' + name)) return node['@_' + name];
        const keys = Object.keys(node).filter(key => key.startsWith('@_') && key.slice(2).split(':').pop() === name);
        if (keys.length > 1) throw error('Ambiguous XML attribute: ' + name + '.');
        return keys.length ? node[keys[0]] : undefined;
    }
    function xml(text, part) {
        if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw error('XML entities or document types are unsupported: ' + part + '.');
        try { return new XMLParser({ ignoreAttributes: false, parseTagValue: false, parseAttributeValue: false,
            trimValues: false, processEntities: true, htmlEntities: true, alwaysCreateTextNode: true }).parse(text, true); }
        catch (cause) { throw error('Cannot parse workbook XML in ' + part + ': ' + cause.message); }
    }
    const scalar = value => typeof value === 'string' || typeof value === 'number' ? String(value) : String(value?.['#text'] ?? '');
    function textRuns(node) {
        if (node === undefined || node === null) return '';
        const direct = local(node, 't');
        if (direct !== undefined) return scalar(direct);
        return array(local(node, 'r')).map(run => scalar(local(run, 't'))).join('');
    }
    function decodeExcel(value) { return String(value).replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))); }
    function encodeText(value) {
        return String(value).replace(/_x[0-9a-f]{4}_/gi, token => '_x005F_' + token.slice(1))
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ch => '_x' + ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase() + '_')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
    }
    function column(address) {
        const match = /^([A-Z]+)([1-9]\d*)$/.exec(address || '');
        if (!match) throw error('Invalid worksheet cell coordinate: ' + address + '.');
        let result = 0;
        for (const ch of match[1]) result = result * 26 + ch.charCodeAt(0) - 64;
        if (result > 16384 || Number(match[2]) > 1048576) throw error('Worksheet cell is outside Excel limits: ' + address + '.');
        return result;
    }
    function letters(value) {
        let result = '';
        for (let number = value; number > 0; number = Math.floor((number - 1) / 26)) result = String.fromCharCode(65 + (number - 1) % 26) + result;
        return result;
    }
    function path(value, relative = '') {
        if (typeof value !== 'string' || !value || /[\\\u0000-\u001f]/.test(value)) throw error('Unsafe workbook part path.');
        const parts = (value.startsWith('/') ? value.slice(1) : relative + value).split('/'), output = [];
        for (const item of parts) {
            if (!item || item === '.') continue;
            if (item === '..') { if (!output.length) throw error('Workbook relationship leaves its package.'); output.pop(); }
            else output.push(item);
        }
        return output.join('/');
    }
    async function bytesOf(value) {
        if (value?.arrayBuffer && !(value instanceof Uint8Array)) value = await value.arrayBuffer();
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        throw new TypeError('ClientText requires workbook bytes.');
    }
    async function rawHash(bytes) {
        if (root.crypto?.subtle) return Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
        return State.sha256(bytes);
    }
    async function open(bytes, reference = false) {
        if (!JSZip || typeof XMLParser !== 'function') throw error('ClientText workbook dependencies are unavailable.');
        let zip;
        // Inspect declared expanded sizes before asking JSZip to inflate/check every package part.
        try { zip = await JSZip.loadAsync(bytes); }
        catch (cause) { throw error('Cannot open workbook ZIP: ' + cause.message); }
        let expanded = 0;
        for (const entry of Object.values(zip.files)) {
            if (entry.dir) continue;
            if (path(entry.name) !== entry.name || entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) throw error('The workbook contains an unsafe ZIP path.');
            const size = entry._data?.uncompressedSize || 0;
            expanded += size;
            if (reference) {
                if (size > 64 * MiB || expanded > 384 * MiB) referenceLimit('expanded workbook');
                if (entry.name.startsWith('xl/worksheets/') && size > 32 * MiB) referenceLimit(entry.name);
            }
            if (size > 128 * 1024 * 1024 || expanded > 768 * 1024 * 1024) throw error('The workbook exceeds the supported expanded size.');
        }
        try { return await JSZip.loadAsync(bytes, { checkCRC32: true }); }
        catch (cause) { throw error('The workbook ZIP failed its integrity check: ' + cause.message); }
    }
    async function part(zip, name, optional = false) {
        const entry = zip.file(name);
        if (!entry) { if (optional) return null; throw error('Missing workbook part: ' + name + '.'); }
        return entry.async('string');
    }
    // Preparation runs alongside an open editor. Bound each inflated ZIP part
    // before reading it and build XML nodes for only a small window of rows.
    // Normal import/export retain their existing size limits and parser.
    const MiB = 1024 * 1024;
    function referenceLimit(partName) {
        throw error('This workbook is too large to prepare as a reference (' + partName + ').', 'CLIENTTEXT_REFERENCE_LIMIT');
    }
    function checkReference(options) {
        if (options.signal?.aborted || options.guard && !options.guard())
            throw Object.assign(new Error('ClientText reference preparation cancelled.'), { name: 'AbortError', stale: true });
    }
    async function referencePart(zip, name, optional, limit = 2 * MiB) {
        if (zip.file(name)?._data?.uncompressedSize > limit) referenceLimit(name);
        return part(zip, name, optional);
    }
    // Locate whole, direct children of sst / worksheet.sheetData. Never split
    // on markup in a comment, quoted attribute or CDATA. The regular validating
    // XML parser still handles both the envelope and each complete fragment.
    function referenceTable(source, name, table, child) {
        const depth = table === 'sst' ? 1 : 2, stack = [], ranges = [];
        const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w.:-]+)(?:[^<>"']|"[^"]*"|'[^']*')*>/g;
        let start, end, offset, itemName, elements = 0, outside = 0;
        if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw error('XML entities or document types are unsupported: ' + name + '.');
        for (let tag; (tag = tags.exec(source));) {
            if (!tag[2]) continue;
            const closing = tag[1], qualified = tag[2], single = tag[0].endsWith('/>');
            if (!closing) {
                stack.push(qualified);
                if (stack.length > 128) referenceLimit(name);
                if (stack.length === depth && qualified.split(':').pop() === table && (depth === 1 || stack[0].split(':').pop() === 'worksheet')) {
                    if (start !== undefined) throw error('Duplicate ' + table + ' in ' + name + '.');
                    offset = start = tags.lastIndex;
                }
                if (start !== undefined && end === undefined && stack.length === depth + 1 && qualified.split(':').pop() === child) {
                    if (itemName && itemName !== qualified) throw error('Ambiguous XML element: ' + child + '.');
                    itemName = qualified;
                }
                if (start === undefined || end !== undefined) {
                    if (++outside > 32768) referenceLimit(name);
                } else if (++elements > 16384) referenceLimit(name);
            }
            if (!closing && !single) continue;
            if (stack.pop() !== qualified) throw error('Unmatched XML element in ' + name + '.');
            if (start === undefined || end !== undefined) continue;
            if (stack.length === depth - 1) {
                end = single ? start : tag.index;
                if (end > offset) ranges.push([offset, end]);
            } else if (stack.length === depth && (tags.lastIndex - offset >= 128 * 1024 || elements >= 4096)) {
                ranges.push([offset, tags.lastIndex]);
                offset = tags.lastIndex; elements = 0;
            }
        }
        if (stack.length || end === undefined) throw error('Incomplete or missing ' + table + ' in ' + name + '.');
        if (start + source.length - end > 2 * MiB) referenceLimit(name);
        const envelope = xml(source.slice(0, start) + source.slice(end), name);
        const items = {
            *[Symbol.iterator]() {
                for (const [from, to] of ranges) {
                    if (to - from > MiB) referenceLimit(name);
                    const batch = xml('<batch>' + source.slice(from, to) + '</batch>', name);
                    yield* array(local(batch.batch, child));
                }
            }
        };
        return { envelope, items };
    }
    async function sharedTable(zip, reference, options) {
        if (!reference) {
            const source = await part(zip, 'xl/sharedStrings.xml', true);
            const nodes = source === null ? [] : array(local(local(xml(source, 'shared strings'), 'sst'), 'si'));
            return { shared: nodes.map(item => decodeExcel(textRuns(item))), rich: i => runStyles(nodes[i]) };
        }
        const source = await referencePart(zip, 'xl/sharedStrings.xml', true, 64 * MiB);
        const shared = [], rich = [];
        if (source !== null) {
            const items = referenceTable(source, 'shared strings', 'sst', 'si').items;
            let characters = 0;
            for (const item of items) {
                const text = decodeExcel(textRuns(item));
                if (shared.length >= 1000000 || text.length > 65536 || (characters += text.length) > 32 * MiB) referenceLimit('shared strings');
                if (shared.length && shared.length % 16384 === 0) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    checkReference(options);
                }
                // Only the italic flags of rich header runs are needed later.
                if (local(item, 'r') !== undefined) rich[shared.length] = runStyles(item);
                shared.push(text);
            }
        }
        return { shared, rich: i => rich[i] || [] };
    }
    function styleData(document) {
        const sheet = local(document, 'styleSheet') || {}, fills = array(local(local(sheet, 'fills'), 'fill')),
            styles = array(local(local(sheet, 'cellXfs'), 'xf')), bases = array(local(local(sheet, 'cellStyleXfs'), 'xf')),
            fonts = array(local(local(sheet, 'fonts'), 'font'));
        return { styles, fills, italic(styleId, location) {
            const invalid = () => error('Invalid header font or style in ' + location + '.');
            if (!/^\d+$/.test(String(styleId))) throw invalid();
            if (!styles.length && Number(styleId) === 0) return false;
            const style = styles[Number(styleId)];
            if (!style) throw invalid();
            const baseId = attr(style, 'xfId'), base = baseId === undefined ? undefined : bases[Number(baseId)];
            if (baseId !== undefined && (!/^\d+$/.test(baseId) || !base)) throw invalid();
            const fontId = (attr(style, 'applyFont') !== undefined && !enabled(attr(style, 'applyFont')) ? undefined : attr(style, 'fontId'))
                ?? attr(base, 'fontId') ?? '0';
            if (!/^\d+$/.test(fontId) || !fonts[Number(fontId)]) throw invalid();
            const italic = local(fonts[Number(fontId)], 'i');
            return italic !== undefined && enabled(attr(italic, 'val'));
        }, color(styleId) {
            const style = styles[Number(styleId || 0)], fill = fills[Number(attr(style, 'fillId') || 0)];
            const pattern = local(fill, 'patternFill');
            if (attr(pattern, 'patternType') !== 'solid') return null;
            const rgb = attr(local(pattern, 'fgColor'), 'rgb');
            return typeof rgb === 'string' && /^(?:[a-f0-9]{8}|[a-f0-9]{6})$/i.test(rgb) ? rgb.slice(-6).toUpperCase() : null;
        } };
    }
    function cellValue(cell, shared, location, forbidFormula = false, version = 'clienttext-v1') {
        if (!cell) return '';
        if (forbidFormula && local(cell, 'f') !== undefined) throw error('Formula in an editable or identifying cell: ' + location + '.', 'CLIENTTEXT_EDITABLE_FORMULA');
        const type = attr(cell, 't'), value = local(cell, 'v'), raw = scalar(value);
        if (type === 's') {
            // Current exports write styled blank shared-string cells without
            // a value element. Present references still require a valid index.
            if (modernLayout(version) && value === undefined) return '';
            if (!/^\d+$/.test(raw) || Number(raw) >= shared.length) throw error('Invalid shared-string reference: ' + location + '.');
            return shared[Number(raw)];
        }
        if (type === 'inlineStr') return decodeExcel(textRuns(local(cell, 'is')));
        if (type === 'e' && forbidFormula) throw error('Excel error in an editable or identifying cell: ' + location + '.');
        if (type && !['n', 'str', 'b', 'e', 'd'].includes(type)) throw error('Unsupported worksheet cell type: ' + location + '.');
        return decodeExcel(raw);
    }
    function runStyles(node) {
        return [...new Set(array(local(node, 'r')).filter(run => textRuns(run).trim()).map(run => {
            const italic = local(local(run, 'rPr'), 'i');
            return italic === undefined ? undefined : enabled(attr(italic, 'val'));
        }))];
    }
    function headerItalic(cell, row, columns, styles, rich, location) {
        const number = column(attr(cell, 'r'));
        let styleId = '0';
        for (const item of columns) if (number >= Number(attr(item, 'min')) && number <= Number(attr(item, 'max')))
            styleId = attr(item, 'style') ?? '0';
        if (attr(row, 's') !== undefined && attr(row, 'customFormat') !== undefined && enabled(attr(row, 'customFormat'))) styleId = attr(row, 's');
        styleId = attr(cell, 's') ?? styleId;
        const inherited = styles.italic(styleId, location);
        const runs = attr(cell, 't') === 's' ? rich(Number(scalar(local(cell, 'v')))) : runStyles(local(cell, 'is'));
        const values = new Set(runs.map(italic => italic ?? inherited));
        if (values.size > 1) throw error('Mixed italic formatting in header ' + location + '.', 'CLIENTTEXT_LAYOUT_CHANGED');
        return values.size ? values.values().next().value : inherited;
    }
    function layout(headers, sheet, warnings, version) {
        // Older accepted originals replay their original name-based schema.
        // New exports mark reference-only columns with italic header fonts.
        const styleAware = version === 'clienttext-v4', reference = item => styleAware && item.italic,
            editable = headers.filter(item => !reference(item)), id = editable.filter(item => item.name === 'ID');
        if (id.length !== 1) throw error('Sheet ' + sheet + ' must contain exactly one ID column.');
        const used = new Set([id[0].column]), definitions = [], fieldIds = new Set(), gender = editable.filter(item => item.name === 'Gender');
        if (gender.length > 1) throw error('Duplicate Gender columns in sheet ' + sheet + '.');
        const at = new Map(editable.map(item => [item.column, item.name]));
        const classForms = version !== 'clienttext-v1';
        function add(sourceColumn, targetColumn, kind, form = null) {
            const heading = kind === 'gender' ? 'Gender' : at.get(sourceColumn);
            if (!heading || heading === 'ID' || heading === 'Translation' || heading === 'Gender' || FORMS.includes(heading) || (classForms && CLASS_FORMS.includes(heading)) || !styleAware && (NOTES.has(heading) || METADATA.has(heading))) {
                throw error('Cannot identify the English source for ' + sheet + '!' + letters(targetColumn) + '1.');
            }
            const fieldId = JSON.stringify([heading, form]);
            if (fieldIds.has(fieldId)) throw error('Duplicate source field ' + heading + ' in sheet ' + sheet + '.');
            fieldIds.add(fieldId); used.add(sourceColumn); used.add(targetColumn);
            definitions.push({ id: fieldId, name: heading, kind, sourceColumn, targetColumn, ...(form ? { form, group: heading } : {}) });
        }
        if (modernLayout(version)) {
            const named = editable.filter(item => ['Normal Translation', 'Possessive Translation'].includes(item.name));
            if (named.length) {
                const normal = named.filter(item => item.name === 'Normal Translation'), possessive = named.filter(item => item.name === 'Possessive Translation');
                if (sheet !== 'BaseItemTypes' || normal.length !== 1 || possessive.length !== 1
                    || at.get(normal[0].column - 1) !== 'Display Name' || possessive[0].column !== normal[0].column + 1) {
                    throw error('Unsupported named-form columns in sheet ' + sheet + '. Expected Display Name/Normal Translation/Possessive Translation.', 'CLIENTTEXT_LAYOUT_CHANGED');
                }
                add(normal[0].column - 1, normal[0].column, 'form', 'Normal Translation');
                add(normal[0].column - 1, possessive[0].column, 'form', 'Possessive Translation');
            }
        }
        for (let index = 0; index < editable.length; index++) {
            const header = editable[index];
            if (header.name === 'Translation') add(header.column - 1, header.column, 'text');
            else if (FORMS.includes(header.name) && !used.has(header.column)) {
                const cluster = [];
                for (let offset = 0; FORMS.includes(at.get(header.column + offset)); offset++) cluster.push(at.get(header.column + offset));
                if (JSON.stringify(cluster) !== JSON.stringify(FORMS) && JSON.stringify(cluster) !== JSON.stringify(['MS', 'FS'])) {
                    throw error('Unsupported gender-form columns in sheet ' + sheet + ': ' + cluster.join(', ') + '. Expected MS/FS or MS/FS/NS/MP/FP/NP.', 'CLIENTTEXT_LAYOUT_CHANGED');
                }
                for (let offset = 0; offset < cluster.length; offset++) add(header.column - 1, header.column + offset, 'form', cluster[offset]);
            } else if (classForms && CLASS_FORMS.includes(header.name)) {
                // A class variant shares the nearest already identified English
                // field. Unknown intervening headings could be another source;
                // retain no guessed mapping when the source cluster is unclear.
                const sources = definitions.filter(field => field.sourceColumn < header.column);
                const sourceColumn = Math.max(0, ...sources.map(field => field.sourceColumn));
                const unknown = editable.filter(item => item.column > sourceColumn && item.column < header.column && !used.has(item.column)
                    && !CLASS_FORMS.includes(item.name) && !NOTES.has(item.name) && (styleAware || !METADATA.has(item.name)) && item.name !== 'Gender');
                if (!sourceColumn || unknown.length) throw error('Cannot unambiguously identify the English source for class variant ' + sheet + '!' + letters(header.column) + '1.', 'CLIENTTEXT_LAYOUT_CHANGED');
                add(sourceColumn, header.column, 'form', header.name);
            }
        }
        if (!definitions.length) throw error('Sheet ' + sheet + ' has no recognized translation fields.', 'CLIENTTEXT_LAYOUT_CHANGED');
        if (gender.length) {
            definitions.push({ id: JSON.stringify(['Gender', null]), name: 'Gender', kind: 'gender', sourceColumn: 0, targetColumn: gender[0].column });
            used.add(gender[0].column);
        }
        const metadata = headers.filter(item => !used.has(item.column));
        if (new Set(metadata.map(item => item.name)).size !== metadata.length) throw error('Duplicate metadata column headings in sheet ' + sheet + '.', 'CLIENTTEXT_LAYOUT_CHANGED');
        // Context is known reference metadata. Keep its existing layout
        // interpretation so accepted v1/v2 sources and identities stay intact.
        for (const item of metadata) if (!reference(item) && !NOTES.has(item.name) && !METADATA.has(item.name) && item.name !== 'Context') warnings.push({ code: 'CLIENTTEXT_METADATA_COLUMN', sheet, cell: letters(item.column) + '1', message: 'Unrecognized metadata column retained: ' + item.name + '.' });
        return { idColumn: id[0].column, definitions, metadata };
    }
    function parseWorkbook(input, options = {}) { return parse(input, options, false); }
    function parseReference(input, options = {}) { return parse(input, options, true); }
    async function parse(input, options, reference) {
        if (reference) {
            if (typeof options.onBatch !== 'function') throw new TypeError('A reference storage callback is required.');
            checkReference(options);
            if ((input?.size ?? input?.byteLength) > 64 * MiB) referenceLimit('download');
        }
        const bytes = await bytesOf(input), filename = String(options.filename || 'ClientText.xlsx'), role = options.role || (/gender/i.test(filename) ? 'gender' : 'normal'), language = String(options.language || '');
        const version = parserVersion(options.parserVersion === undefined ? PARSER_VERSION : options.parserVersion);
        if (!/\.(xlsx|xlsm)$/i.test(filename) || !['normal', 'gender'].includes(role)) throw error('ClientText requires an .xlsx/.xlsm filename and normal/gender role.');
        const progress = options.onProgress || (() => {}), warnings = [], sheets = [], markers = [];
        let units = [], unitCount = 0, batchSize = 0, headerSize = 0;
        async function flush() {
            checkReference(options);
            await options.onBatch(units);
            checkReference(options);
            units = []; batchSize = 0;
        }
        progress({ phase: 'opening', processed: 0, total: 1, percent: 0, sheet: '' });
        const hash = reference ? await rawHash(bytes) : undefined;
        if (reference && options.expectedHash && options.expectedHash !== hash)
            throw error('The original workbook hash differs from its published descriptor.', 'CLIENTTEXT_REFERENCE_HASH');
        const zip = await open(bytes, reference);
        const read = reference ? referencePart : part;
        const types = xml(await read(zip, '[Content_Types].xml'), '[Content_Types].xml');
        const overrides = array(local(local(types, 'Types'), 'Override'));
        const workbookType = overrides.find(item => attr(item, 'PartName') === '/xl/workbook.xml');
        const macroEnabled = /macroEnabled/.test(attr(workbookType, 'ContentType') || '');
        if (!!/\.xlsm$/i.test(filename) !== macroEnabled) throw error('The workbook filename does not match its XLSX/XLSM content type.');
        const document = xml(await read(zip, 'xl/workbook.xml'), 'xl/workbook.xml'), relations = xml(await read(zip, 'xl/_rels/workbook.xml.rels'), 'workbook relationships');
        const relationMap = new Map();
        for (const relation of array(local(local(relations, 'Relationships'), 'Relationship'))) {
            const id = attr(relation, 'Id');
            if (relationMap.has(id)) throw error('Duplicate workbook relationship.');
            relationMap.set(id, relation);
        }
        const { shared, rich } = await sharedTable(zip, reference, options);
        const stylesPart = await read(zip, 'xl/styles.xml', true), styles = styleData(stylesPart ? xml(stylesPart, 'styles') : {});
        const sheetItems = array(local(local(local(document, 'workbook'), 'sheets'), 'sheet')), names = new Set(), partPaths = new Set();
        if (!sheetItems.length || sheetItems.length > 1024) throw error('The workbook has an unsupported sheet count.');
        for (let index = 0; index < sheetItems.length; index++) {
            const item = sheetItems[index], name = attr(item, 'name'), relation = relationMap.get(attr(item, 'id'));
            if (!name || names.has(name.toLowerCase()) || !relation || attr(relation, 'TargetMode') === 'External' || !/\/worksheet$/.test(attr(relation, 'Type') || '')) throw error('Invalid, duplicated, or unsupported workbook sheet.');
            names.add(name.toLowerCase());
            const sheetPath = path(attr(relation, 'Target'), 'xl/');
            if (partPaths.has(sheetPath)) throw error('Multiple sheets point to the same worksheet.');
            partPaths.add(sheetPath);
            progress({ phase: 'parsing', processed: index, total: sheetItems.length, percent: index / sheetItems.length * 100, sheet: name });
            if (reference) checkReference(options);
            const sheetText = await read(zip, sheetPath, false, 32 * MiB);
            const table = reference && referenceTable(sheetText, sheetPath, 'sheetData', 'row');
            const sheet = local(table ? table.envelope : xml(sheetText, sheetPath), 'worksheet');
            if (!sheet) throw error('Missing worksheet root in ' + name + '.');
            const rows = table ? table.items : array(local(local(sheet, 'sheetData'), 'row'));
            const rowIds = new Set(), records = new Set();
            let first;
            for (const row of rows) {
                if (Number(attr(row, 'r')) === 1) { first = row; break; }
            }
            if (!first) throw error('Sheet ' + name + ' has no header row.');
            function cellsFor(row) {
                const cells = new Map();
                for (const cell of array(local(row, 'c'))) {
                    const address = attr(cell, 'r'), number = column(address);
                    if (Number(/\d+$/.exec(address)[0]) !== Number(attr(row, 'r')) || cells.has(number)) throw error('Invalid or duplicate cell in sheet ' + name + '.');
                    cells.set(number, cell);
                }
                return cells;
            }
            const headerCells = cellsFor(first), headers = [], columns = array(local(local(sheet, 'cols'), 'col'));
            for (const [number, cell] of headerCells) {
                const value = cellValue(cell, shared, name + '!' + attr(cell, 'r'), true, version);
                if (reference && value && (headers.length >= 256 || value.length > 1024 || (headerSize += value.length + 64) > 512 * 1024)) referenceLimit('column headers');
                if (value) headers.push({ column: number, name: value, ...(version === 'clienttext-v4'
                    ? { italic: headerItalic(cell, first, columns, styles, rich, name + '!' + attr(cell, 'r')) } : {}) });
            }
            headers.sort((a, b) => a.column - b.column);
            const schema = layout(headers, name, warnings, version), start = unitCount, counts = State.emptyColorCounts();
            if (local(sheet, 'conditionalFormatting') !== undefined) warnings.push({ code: 'CLIENTTEXT_CONDITIONAL_FORMATTING', sheet: name, message: 'Conditional formatting is preserved. Workload status uses direct cell fills; check any conditional Missing or Outdated colors before publishing.' });
            for (const merged of array(local(local(sheet, 'mergeCells'), 'mergeCell'))) {
                const ref = attr(merged, 'ref'), match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref || '');
                if (!match) throw error('Unsupported merged cell reference in ' + name + '.');
                const low = column(match[1] + match[2]), high = column(match[3] + match[4]);
                if (schema.definitions.some(field => field.targetColumn >= low && field.targetColumn <= high || field.sourceColumn >= low && field.sourceColumn <= high) || schema.idColumn >= low && schema.idColumn <= high) throw error('Merged editable or identifying cells in ' + name + ': ' + ref + '.');
            }
            for (const row of rows) {
                const number = Number(attr(row, 'r'));
                if (!Number.isSafeInteger(number) || number < 1 || number > 1048576 || rowIds.has(number)) throw error('Invalid or duplicate row in sheet ' + name + '.');
                rowIds.add(number);
                if (number === 1) continue;
                const cells = cellsFor(row), read = (col, strict = false) => cellValue(cells.get(col), shared, name + '!' + letters(col) + number, strict, version), recordId = read(schema.idColumn, true);
                if (!recordId.trim()) {
                    if (Array.from(cells.values()).some(cell => cellValue(cell, shared, name + '!' + attr(cell, 'r'), false, version).trim())) throw error('Nonempty row has no ID: ' + name + '!' + number + '.');
                    continue;
                }
                if (records.has(recordId)) throw error('Duplicate ID in ' + name + ': ' + recordId + '.', 'CLIENTTEXT_DUPLICATE_ID');
                records.add(recordId);
                const fields = schema.definitions.map(definition => {
                    const targetCell = cells.get(definition.targetColumn), source = definition.sourceColumn ? read(definition.sourceColumn, true) : '', target = read(definition.targetColumn, true), originalStyleId = attr(targetCell, 's') || '0', originalFill = styles.color(originalStyleId);
                    if (styles.styles.length && (!/^\d+$/.test(originalStyleId) || Number(originalStyleId) >= styles.styles.length)) throw error('Invalid cell style in ' + name + '.');
                    const markedMissing = originalFill === RED, sourceActive = !!source.trim() && !State.audioOnly(source);
                    const required = definition.kind === 'text' ? sourceActive : definition.kind === 'form'
                        ? sourceActive && (State.isNamedForm(definition) && definition.form === 'Normal Translation' || markedMissing || !!target.trim())
                        : markedMissing || !!target.trim();
                    const field = { id: definition.id, name: definition.name, kind: definition.kind, source, target, required,
                        originalMissing: required && !target.trim(), outdated: originalFill === ORANGE && !State.audioOnly(source),
                        sourceCell: definition.sourceColumn ? letters(definition.sourceColumn) + number : '', targetCell: letters(definition.targetColumn) + number,
                        originalFill, originalStyleId, ...(definition.form ? { form: definition.form, group: definition.group } : {}) };
                    if (field.kind === 'text' && target.trim() === 'NONEXISTENT') warnings.push({ code: 'CLIENTTEXT_NONEXISTENT_FIELD', sheet: name, cell: field.targetCell, message: 'NONEXISTENT is only supported in a gender-form field.' });
                    return field;
                });
                const metadata = Object.fromEntries(schema.metadata.filter(item => !NOTES.has(item.name)).map(item => [item.name, read(item.column)])), developerNotes = schema.metadata.filter(item => NOTES.has(item.name)).map(item => read(item.column)).filter(Boolean).join('\n');
                const unit = { id: JSON.stringify([role, name, recordId]), role, sheet: name, recordId, fields, developerNotes, metadata };
                if (++unitCount > 1000000) throw error('ClientText exceeds the supported record count.');
                if (reference) {
                    if (warnings.length > 4096) referenceLimit('worksheet warnings');
                    if (name === 'Characters' && detectGame({ units: [unit] })) markers.push({ sheet: name, recordId });
                    // Repeated references to the same shared string can make a
                    // compact XML row expand to an enormous structured clone.
                    const size = unit.id.length + recordId.length + developerNotes.length
                        + Object.keys(metadata).reduce((sum, key) => sum + key.length + metadata[key].length + 32, 0)
                        + fields.reduce((sum, field) => sum + field.source.length + field.target.length + field.id.length * 2 + field.originalStyleId.length + 384, 0);
                    if (size > 512 * 1024) referenceLimit('single record');
                    const colors = State.colorCountsFor(unit);
                    for (const key of Object.keys(counts)) counts[key] += colors[key];
                    if (units.length && (units.length >= 128 || batchSize + size > 512 * 1024)) await flush();
                    batchSize += size;
                }
                units.push(unit);
                if (records.size % 1024 === 0) progress({ phase: 'parsing', processed: index, total: sheetItems.length, percent: index / sheetItems.length * 100, sheet: name, rows: records.size });
            }
            sheets.push({ name, path: sheetPath, index, state: attr(item, 'state') || 'visible', headers, unitCount: unitCount - start,
                originalStatusCounts: reference ? counts : workloadCounts(units.slice(start)) });
        }
        const artifactHash = hash ?? await rawHash(bytes);
        const result = { version: VERSION, parserVersion: version, filename, role, language, artifactHash, assetHash: artifactHash, format: macroEnabled ? 'xlsm' : 'xlsx', sheets,
            ...(reference ? { unitCount } : { units }), warnings };
        result.game = assertGame(reference ? { sheets, units: markers } : result, options.game);
        if (reference && units.length) await flush();
        progress({ phase: 'complete', processed: sheets.length, total: sheets.length, percent: 100, sheet: sheets[sheets.length - 1]?.name || '' });
        return result;
    }
    function savedRecords(saved) {
        if (saved instanceof Map) return saved;
        if (Array.isArray(saved)) return new Map(saved.map(value => [value.id || value.unitId, value]));
        return new Map(Object.entries(saved || {}));
    }
    function workloadCounts(units) {
        const counts = State.emptyColorCounts();
        for (const unit of units) {
            const colors = State.colorCountsFor(unit);
            for (const key of Object.keys(counts)) counts[key] += colors[key];
        }
        return counts;
    }
    function startTagAttrs(tag) {
        const output = {};
        for (const match of tag.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) output[match[1]] = match[2] ?? match[3];
        return output;
    }
    function setAttr(tag, name, value) {
        const pattern = new RegExp('\\s+' + name + '\\s*=\\s*(?:"[^\"]*"|\'[^\']*\')');
        const updated = tag.replace(pattern, '');
        return value === null ? updated : updated.replace(/\s*\/?\s*>$/, ' ' + name + '="' + value + '"' + (/\/\s*>$/.test(updated) ? '/>' : '>'));
    }
    function stylePatcher(original) {
        if (!original) throw error('Workbook styles are required when exporting status colors.');
        let output = original;
        const cache = new Map();
        function section(name) {
            const pattern = new RegExp('<((?:[\\w.-]+:)?' + name + ')\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>');
            const match = pattern.exec(output);
            if (!match) throw error('Workbook has no editable ' + name + ' style section.');
            return match;
        }
        function append(name, child, childrenPattern) {
            const match = section(name), raw = match[0], opening = /^<[^>]+>/.exec(raw)[0], count = Array.from(raw.matchAll(childrenPattern)).length;
            const updated = setAttr(opening, 'count', count + 1) + raw.slice(opening.length).replace(new RegExp('<\\/' + match[1] + '\\s*>$'), child + '</' + match[1] + '>');
            output = output.slice(0, match.index) + updated + output.slice(match.index + raw.length);
            return count;
        }
        return { get text() { return output; }, clone(styleId, fill) {
            const key = styleId + '/' + fill;
            if (cache.has(key)) return cache.get(key);
            const sectionMatch = section('cellXfs'), xfPattern = /<((?:[\w.-]+:)?xf)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g, entries = Array.from(sectionMatch[0].matchAll(xfPattern));
            const entry = entries[Number(styleId || 0)];
            if (!entry) throw error('Cannot clone the original translation style.');
            const fillsName = section('fills')[1], prefix = fillsName.includes(':') ? fillsName.split(':')[0] + ':' : '';
            const fillId = append('fills', '<' + prefix + 'fill><' + prefix + 'patternFill patternType="solid"><' + prefix + 'fgColor rgb="FF' + fill + '"/><' + prefix + 'bgColor rgb="FF' + fill + '"/></' + prefix + 'patternFill></' + prefix + 'fill>', /<(?:[\w.-]+:)?fill\b/g);
            const old = entry[0], opening = /^<[^>]+>/.exec(old)[0], changed = setAttr(setAttr(opening, 'fillId', fillId), 'applyFill', '1') + old.slice(opening.length);
            const id = append('cellXfs', changed, /<(?:[\w.-]+:)?xf\b/g);
            cache.set(key, String(id)); return String(id);
        } };
    }
    function patchSheet(original, edits) {
        const found = new Set(), rowEdits = new Map();
        for (const [coordinate, edit] of edits) {
            column(coordinate); const number = Number(/\d+$/.exec(coordinate)[0]);
            if (!rowEdits.has(number)) rowEdits.set(number, new Map());
            rowEdits.get(number).set(coordinate, edit);
        }
        const sheetDataPattern = /<((?:[\w.-]+:)?sheetData)\b[^>]*>[\s\S]*?<\/\1\s*>/g;
        const regions = Array.from(original.matchAll(sheetDataPattern));
        if (regions.length !== 1) throw error('Worksheet has no unambiguous sheetData region.');
        const region = regions[0];
        const patched = region[0].replace(/<((?:[\w.-]+:)?row)\b[^>]*(?:\/>|>[\s\S]*?<\/\1\s*>)/g, rowXml => {
            const opening = /^<[^>]+>/.exec(rowXml)[0], rowAttrs = startTagAttrs(opening), editsForRow = rowEdits.get(Number(rowAttrs.r));
            if (!editsForRow) return rowXml;
            const prefix = /^<([\w.-]+:)?row/.exec(opening)[1] || '', replacements = [];
            const cellPattern = /<((?:[\w.-]+:)?c)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g;
            for (const match of rowXml.matchAll(cellPattern)) {
                const raw = match[0], start = /^<[^>]+>/.exec(raw)[0], cellAttrs = startTagAttrs(start), edit = editsForRow.get(cellAttrs.r);
                if (edit) {
                    if (found.has(cellAttrs.r)) throw error('Duplicate XML target coordinate during export.');
                    let changed = setAttr(start, 's', edit.styleId);
                    if (edit.value !== undefined) {
                        changed = setAttr(changed, 't', 'inlineStr').replace(/\/>$/, '>');
                        replacements.push({ at: match.index, size: raw.length, value: changed + '<' + prefix + 'is><' + prefix + 't xml:space="preserve">' + encodeText(edit.value) + '</' + prefix + 't></' + prefix + 'is></' + prefix + 'c>' });
                    } else replacements.push({ at: match.index, size: raw.length, value: changed + raw.slice(start.length) });
                    found.add(cellAttrs.r);
                }
            }
            let changed = rowXml;
            for (const replacement of replacements.reverse()) changed = changed.slice(0, replacement.at) + replacement.value + changed.slice(replacement.at + replacement.size);
            for (const [coordinate, edit] of editsForRow) if (!found.has(coordinate)) {
                const value = '<' + prefix + 'c r="' + coordinate + '" s="' + edit.styleId + '" t="inlineStr"><' + prefix + 'is><' + prefix + 't xml:space="preserve">' + encodeText(edit.value ?? '') + '</' + prefix + 't></' + prefix + 'is></' + prefix + 'c>';
                const next = Array.from(changed.matchAll(cellPattern)).find(match => column(startTagAttrs(/^<[^>]+>/.exec(match[0])[0]).r) > column(coordinate));
                if (next) changed = changed.slice(0, next.index) + value + changed.slice(next.index);
                else if (/\/>$/.test(changed)) changed = changed.replace(/\/>$/, '>') + value + '</' + prefix + 'row>';
                else {
                    const extension = new RegExp('<' + prefix + 'extLst\\b').exec(changed);
                    if (extension) changed = changed.slice(0, extension.index) + value + changed.slice(extension.index);
                    else changed = changed.replace(new RegExp('<\\/' + prefix + 'row\\s*>$'), value + '</' + prefix + 'row>');
                }
                found.add(coordinate);
            }
            return changed;
        });
        if (found.size !== edits.size) throw error('A saved translation points to a missing workbook row.');
        return original.slice(0, region.index) + patched + original.slice(region.index + region[0].length);
    }
    function patchTabColor(original, color) {
        const root = /<((?:[\w.-]+:)?worksheet)\b[^>]*>/.exec(original);
        if (!root) throw error('Worksheet has no editable root.');
        const at = root.index + root[0].length, rest = original.slice(at), prefix = root[1].replace(/worksheet$/, '');
        // sheetPr is the first worksheet child. Scope the patch to that region
        // so extension XML and every unrelated worksheet property stay exact.
        const properties = /^(?:\s|<!--[\s\S]*?-->)*<((?:[\w.-]+:)?sheetPr)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/.exec(rest);
        if (!properties) return color ? original.slice(0, at) + '<' + prefix + 'sheetPr><' + prefix + 'tabColor rgb="FF' + color + '"/></' + prefix + 'sheetPr>' + rest : original;
        const raw = properties[0], tab = /<((?:[\w.-]+:)?tabColor)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/.exec(raw);
        let changed;
        if (tab) {
            const opening = /^<[^>]+>/.exec(tab[0])[0], attrs = startTagAttrs(opening);
            if (color && String(attrs.rgb || '').toUpperCase() === 'FF' + color && !['theme','indexed','auto','tint'].some(key => own(attrs, key))) return original;
            if (!color && ![...Object.values(FILLS), ...Object.values(TAB_COLORS), 'D9D9D9', '626B7A'].includes(String(attrs.rgb || '').slice(-6).toUpperCase())) return original;
            let replacement = '';
            if (color) {
                let updated = opening;
                for (const key of ['rgb','theme','indexed','auto','tint']) updated = setAttr(updated, key, null);
                replacement = setAttr(updated, 'rgb', 'FF' + color) + tab[0].slice(opening.length);
            }
            changed = raw.slice(0, tab.index) + replacement + raw.slice(tab.index + tab[0].length);
        } else if (color) {
            const opening = /<(?:[\w.-]+:)?sheetPr\b[^>]*>/.exec(raw), tag = '<' + properties[1].replace(/sheetPr$/, '') + 'tabColor rgb="FF' + color + '"/>';
            changed = raw.slice(0, opening.index) + opening[0].replace(/\/>$/, '>') + tag
                + (/\/>$/.test(opening[0]) ? '</' + properties[1] + '>' : raw.slice(opening.index + opening[0].length));
        } else return original;
        return original.slice(0, at) + changed + rest.slice(raw.length);
    }
    async function exportWorkbook(input, parsed, savedInput, options = {}) {
        const bytes = await bytesOf(input);
        const progress = options.onProgress || (() => {});
        progress({ phase: 'verifying original', processed: 0, total: 1, percent: 0, sheet: '' });
        if (parsed?.version !== VERSION || await rawHash(bytes) !== parsed.artifactHash) throw error('The workbook original does not match its parsed baseline.');
        // Older cached snapshots have no parserVersion and retain their exact
        // v1 fields/metadata. An export must never promote their interpretation.
        const version = parserVersion(parsed.parserVersion ?? parsed.descriptor?.parserVersion ?? 'clienttext-v1');
        for (const declared of [parsed.parserVersion, parsed.descriptor?.parserVersion, options.parserVersion, options.descriptor?.parserVersion]) {
            if (declared !== undefined && parserVersion(declared) !== version) throw error('The export parser version does not match its parsed baseline.', 'CLIENTTEXT_PARSER_MISMATCH');
        }
        const zip = await open(bytes), saved = savedRecords(savedInput), units = new Map(parsed.units.map(unit => [unit.id, unit])), editsBySheet = new Map(), sheetChanges = new Map();
        progress({ phase: 'patching', processed: 0, total: parsed.sheets.length, sheet: '' });
        let styles = null;
        for (const [unitId, record] of saved) {
            const unit = units.get(unitId);
            if (!unit || !record?.values || typeof record.values !== 'object') throw error('Saved ClientText unit is absent from its original: ' + unitId + '.');
            const valid = new Set(unit.fields.map(field => field.id));
            if (Object.keys(record.values).some(id => !valid.has(id)) || Object.keys(record.reviewed || {}).some(id => !valid.has(id))) throw error('Saved ClientText contains an unknown field.');
            if (record.outdated !== undefined && (!Array.isArray(record.outdated) || record.outdated.some(id => !valid.has(id)))) throw error('Saved ClientText contains an unknown outdated field.');
            try { State.normalizeReviewed(unit, record.reviewed || {}); } catch (cause) { throw error(cause.message); }
            const originalColors = State.colorCountsFor(unit), status = State.statusFor(unit, record,{game:parsed.game}), colors = State.colorCountsFor(unit, record, status);
            if (!sheetChanges.has(unit.sheet)) sheetChanges.set(unit.sheet, State.emptyColorCounts());
            const change = sheetChanges.get(unit.sheet);
            for (const key of Object.keys(change)) change[key] += colors[key] - originalColors[key];
            for (const field of unit.fields) {
                if (!own(record.values, field.id) && !own(record.reviewed, field.id) && !(record.outdated || []).includes(field.id)) continue;
                const value = own(record.values, field.id) ? record.values[field.id] : field.target;
                if (typeof value !== 'string') throw error('Saved ClientText field is not text.');
                if (field.kind === 'text' && value.trim() === 'NONEXISTENT') throw error('NONEXISTENT is only valid in a gender-form field.');
                const chosen = State.fillFor(field, value, record, status.fields[field.id]), fill = chosen === field.originalFill ? null : chosen;
                if (chosen || value !== field.target) {
                    if (!editsBySheet.has(unit.sheet)) editsBySheet.set(unit.sheet, new Map());
                }
                if (value === field.target && !fill) continue;
                if (fill && !styles) styles = stylePatcher(await part(zip, 'xl/styles.xml', true));
                const styleId = fill ? styles.clone(field.originalStyleId, fill) : String(field.originalStyleId || '0');
                if (!editsBySheet.has(unit.sheet)) editsBySheet.set(unit.sheet, new Map());
                const edits = editsBySheet.get(unit.sheet);
                if (edits.has(field.targetCell)) throw error('Multiple saved fields point to one target cell.');
                edits.set(field.targetCell, { styleId, ...(value !== field.target ? { value } : {}) });
            }
        }
        let legacySheets = null, modified = false;
        for (let index = 0; index < parsed.sheets.length; index++) {
            const sheet = parsed.sheets[index];
            progress({ phase: 'exporting', processed: index, total: parsed.sheets.length, percent: index / parsed.sheets.length * 80, sheet: sheet.name });
            const edits = editsBySheet.get(sheet.name);
            if (!edits) continue;
            let counts = sheet.originalStatusCounts;
            const keys = Object.keys(State.emptyColorCounts());
            if (!counts || keys.some(key => !own(counts, key))) {
                const supplied = parsed.units.filter(unit => unit.sheet === sheet.name);
                if (supplied.length === sheet.unitCount) counts = workloadCounts(supplied);
                else {
                    // Older cached headers predate the immutable sheet summary.
                    // Re-derive it using the accepted parser, never a newer layout.
                    legacySheets ||= (await parseWorkbook(bytes, { filename: parsed.filename, role: parsed.role, language: parsed.language, parserVersion: version })).sheets;
                    counts = legacySheets.find(item => item.name === sheet.name)?.originalStatusCounts;
                }
            }
            if (!counts || !keys.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) throw error('Workbook sheet workload is unavailable.');
            const change = sheetChanges.get(sheet.name), current = Object.fromEntries(keys.map(key => [key, counts[key] + change[key]]));
            if (keys.some(key => current[key] < 0)) throw error('Workbook sheet workload differs from its original.');
            const color = TAB_COLORS[State.sheetColorFor(current)] || null;
            const original = await part(zip, sheet.path), patched = patchTabColor(edits.size ? patchSheet(original, edits) : original, color);
            if (patched !== original) {
                if (Object.keys(zip.files).some(name => name.startsWith('_xmlsignatures/'))) throw error('A signed workbook cannot be edited without invalidating its document signature.');
                modified = true;
                zip.file(sheet.path, patched, { date: zip.file(sheet.path).date, createFolders: false });
            }
        }
        if (styles) zip.file('xl/styles.xml', styles.text, { date: zip.file('xl/styles.xml').date, createFolders: false });
        if (!modified) { progress({ phase: 'complete', processed: parsed.sheets.length, total: parsed.sheets.length, percent: 100, sheet: '' }); return bytes.slice(); }
        const result = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 5 } }, value => progress({ phase: 'packing', processed: parsed.sheets.length, total: parsed.sheets.length, percent: 80 + value.percent * 0.2, sheet: value.currentFile || '' }));
        progress({ phase: 'complete', processed: parsed.sheets.length, total: parsed.sheets.length, percent: 100, sheet: '' });
        return result;
    }
    return { VERSION, PARSER_VERSION, PARSER_VERSIONS, FORMS, CLASS_FORMS, FILLS, TAB_COLORS, detectGame, assertGame, parseWorkbook, parseReference, exportWorkbook };
});
