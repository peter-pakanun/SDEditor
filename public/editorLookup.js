/* Read-only references inside the editor. The index reads saved/source descriptions,
 * never the open translation draft, and is built only for a nonempty search
 * while Lookup is visible. Saves mark the snapshot stale; another search or
 * reopening Lookup refreshes it without interrupting translation work. */
(() => {
  const PAGE_SIZE = 20;
  const SEARCH_DELAY = 250;
  const caches = new WeakMap();
  const languageCaches = new WeakMap();
  const dirtyIndexes = new WeakSet();
  const mark = value => typeof Vue !== 'undefined' && Vue.markRaw ? Vue.markRaw(value) : value;
  const raw = value => typeof Vue !== 'undefined' && Vue.toRaw ? Vue.toRaw(value) : value;
  const dataFor = model => raw(model.$data || model);
  const sessionFor = model => window.EditorReferenceCatalog?.sessionFor(model) || (typeof model.editorLookupSession === 'function'
    ? model.editorLookupSession() : { mode: 'statdescription', language: model.lang, scope: {},
      toolsVisible: !!(model.editorToolsVisible ?? model.editorSessionActive ?? model.editorVisible), tool: model.sideTab });
  const sessionKey = model => window.EditorReferenceCatalog?.contextKey(model) || JSON.stringify([sessionFor(model).mode, sessionFor(model).scope, sessionFor(model).language]);
  const lookupActive = model => { const session = sessionFor(model); return !!session.toolsVisible && session.tool === 'lookup'; };
  const componentRef = (model, name) => model.getEditorComponentRef?.(name) || model.$refs?.[name];
  const asLines = value => Array.isArray(value) ? value.map(line => String(line ?? '')) : [];
  const readableText = value => String(value ?? '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n');
  const compactText = (value, literal = false) => (literal ? String(value ?? '') : readableText(value)).replace(/\s+/gu, ' ').trim();
  const foldText = (value, literal = false, caseSensitive = false) => {
    const text = compactText(value, literal).normalize('NFC');
    return caseSensitive ? text : text.toLocaleLowerCase();
  };
  const hasQuery = (model, value) => !!foldText(value, sessionFor(model).mode === 'clienttext' || !!model.lookupCatalogSources?.some(source => source.mode === 'clienttext'));
  // Use the editor's immutable-English detector for CT references too. Saved
  // targets never control visibility; SD Lookup keeps its existing behavior.
  const clientTextFieldVisible = (field, hideDNT) => !hideDNT
    || !!window.ClientTextUI?.isDNTSource && !window.ClientTextUI.isDNTSource(field?.source);
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  function queryRanges(text, query, literal = false, caseSensitive = false) {
    const needle = foldText(query, literal, caseSensitive);
    if (!needle) return [];
    // Keep original offsets when normalization, case folding or whitespace
    // changes the length of the searchable text. Reference text stays literal.
    const chunks = [];
    for (const { segment, index } of graphemes.segment(text)) {
      let offset = index;
      for (const piece of segment.split(/(\s+)/u)) {
        if (!piece) continue;
        const end = offset + piece.length;
        if (/^\s+$/u.test(piece)) {
          if (chunks.at(-1)?.text === ' ') chunks.at(-1).end = end;
          else chunks.push({ text: ' ', start: offset, end });
        } else chunks.push({ text: piece.normalize('NFC'), start: offset, end });
        offset = end;
      }
    }
    if (chunks[0]?.text === ' ') chunks.shift();
    if (chunks.at(-1)?.text === ' ') chunks.pop();
    const folded = chunks.map(chunk => caseSensitive ? chunk.text : chunk.text.toLocaleLowerCase()).join('');
    const starts = [], ends = [];
    for (const chunk of chunks) {
      const foldedChunk = caseSensitive ? chunk.text : chunk.text.toLocaleLowerCase();
      for (let i = 0; i < foldedChunk.length; i++) {
        starts.push(chunk.start); ends.push(chunk.end);
      }
    }
    const ranges = [];
    let from = 0, match;
    while ((match = folded.indexOf(needle, from)) !== -1) {
      const start = starts[match], end = ends[match + needle.length - 1];
      const previous = ranges.at(-1);
      if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
      else ranges.push({ start, end });
      from = match + needle.length;
    }
    return ranges;
  }

  function textParts(text, ranges, start = 0, end = text.length) {
    const parts = [];
    let cursor = start;
    for (const range of ranges) {
      const first = Math.max(start, range.start), last = Math.min(end, range.end);
      if (first >= last) continue;
      if (first > cursor) parts.push({ text: text.slice(cursor, first), matched: false });
      parts.push({ text: text.slice(first, last), matched: true });
      cursor = last;
    }
    if (cursor < end) parts.push({ text: text.slice(cursor, end), matched: false });
    return parts;
  }

  function highlightParts(value, query, caseSensitive = false) {
    const text = String(value ?? '');
    return textParts(text, queryRanges(text, query, false, caseSensitive));
  }

  function excerptParts(value, query, limit = 150, matches = null, literal = false, caseSensitive = false) {
    const text = compactText(value, literal);
    const ranges = matches || queryRanges(text, query, literal, caseSensitive);
    const wantedStart = Math.max(0, (ranges[0]?.start || 0) - 35);
    const wantedEnd = Math.min(text.length, wantedStart + limit);
    let start = wantedStart, end = wantedEnd;
    // Excerpt edges must not split emoji, accents or other grapheme clusters.
    for (const { segment, index } of graphemes.segment(text)) {
      const next = index + segment.length;
      if (index <= wantedStart && next > wantedStart) start = index;
      if (index < wantedEnd && next >= wantedEnd) { end = next; break; }
    }
    const parts = textParts(text, ranges, start, end);
    if (start) parts.unshift({ text: '…', matched: false });
    if (end < text.length) parts.push({ text: '…', matched: false });
    return parts;
  }

  function buildIndex(descs, lang, workspace = null) {
    const saved = new Map((Array.isArray(workspace?.descs) ? workspace.descs : [])
      .filter(desc => desc && typeof desc.filepath === 'string').map(desc => [desc.filepath, desc]));
    const entries = [];
    for (const desc of Array.isArray(descs) ? descs : []) {
      if (!desc || typeof desc.filepath !== 'string' || !desc.filepath) continue;
      const english = asLines(desc.translations?.English).map(readableText).join('\n');
      const local = saved.get(desc.filepath);
      const savedLines = local?.translations?.[lang];
      const translationLines = asLines(Array.isArray(savedLines) ? savedLines : desc.translations?.[lang]);
      const translation = translationLines.map(readableText).join('\n');
      const stats = asLines(desc.stats);
      entries.push({
        // Keep the selected reference consistent with the search snapshot,
        // including when the live saved row is mutated in place.
        desc, local: { translations: { [lang]: translationLines } }, filepath: desc.filepath,
        filename: String(desc.filename || desc.filepath.split('/').pop()),
        pathText: foldText([desc.filepath, ...stats].join('\n')),
        pathExactText: foldText([desc.filepath, ...stats].join('\n'), false, true),
        englishText: foldText(english), englishExactText: foldText(english, false, true),
        translationText: foldText(translation), translationExactText: foldText(translation, false, true),
        english, translation,
      });
    }
    return entries;
  }

  function searchIndex(index, query, scope = 'all', translatedOnly = false, mixed = false, caseSensitive = false) {
    const needle = foldText(query, false, caseSensitive);
    const literalNeedle = foldText(query, true, caseSensitive);
    if (!needle && (!mixed || !literalNeedle)) return [];
    return index.filter(entry => {
      const wanted = entry.literal ? literalNeedle : needle;
      if (!wanted) return false;
      if (translatedOnly && !entry.translationText) return false;
      const pathText = caseSensitive ? entry.pathExactText : entry.pathText;
      const englishText = caseSensitive ? entry.englishExactText : entry.englishText;
      const translationText = caseSensitive ? entry.translationExactText : entry.translationText;
      if (scope === 'path' || scope === 'metadata') return pathText.includes(wanted);
      if (scope === 'english') return englishText.includes(wanted);
      if (scope === 'translation') return translationText.includes(wanted);
      return pathText.includes(wanted) || englishText.includes(wanted) || translationText.includes(wanted);
    });
  }

  function buildReference(desc, lang, local = null) {
    if (!desc) return null;
    const english = asLines(desc.translations?.English);
    const savedLines = local?.translations?.[lang];
    const translation = asLines(Array.isArray(savedLines) ? savedLines : desc.translations?.[lang]);
    const blocks = Array.from({ length: Math.max(english.length, translation.length) }, (_, index) => {
      const source = readableText(english[index]);
      const target = readableText(translation[index]);
      return {
        index, english: source, translation: target,
        isTable: source.includes('@'),
        englishColumns: source.split('@'), translationColumns: target.split('@'),
        variables: String(desc.variables?.[index] ?? ''),
        remark: String(desc.remarks?.[index] ?? ''),
      };
    });
    return {
      filepath: desc.filepath, filename: String(desc.filename || desc.filepath.split('/').pop()),
      lang, stats: asLines(desc.stats), isDNT: !!desc.isDNT, blocks,
    };
  }

  const sourceScope = source => window.EditorReferenceCatalog?.scopeKey(source.scope) || JSON.stringify(source.scope || {});

  // A fresh catalog array on tab activation need not mean a different workbook.
  // Compare the actual inputs used to build the snapshot, including the active
  // Saved overlay, which may already have been refreshed before load completed.
  function sameWorkbookSources(previous, sources) {
    return !!sources?.length && sources.length === previous?.length && sources.every((source, index) => {
      const old = previous[index];
      return old === source || source.mode === 'clienttext' && old.mode === source.mode && sourceScope(old) === sourceScope(source)
        && old.language === source.language && old.groupId === source.groupId && old.groupLabel === source.groupLabel
        && old.units === source.units && old.saved === source.saved && old.contextReferences === source.contextReferences
        && old.entries === source.entries && old.revision === source.revision;
    });
  }

  // One workbook can contain nearly a million fields. Share group information
  // and retain the search strings and committed target per field. Defer scoped
  // keys to display and selection, and full context to the selected reference.
  class WorkbookEntry {
    constructor(group, unit, field, translation) {
      this.group = group;
      this.unit = unit;
      this.field = field;
      this.translation = translation;
      this.pathText = foldText(this.filepath + ' ' + this.metadata, true);
      this.englishText = foldText(this.english, true);
      this.translationText = foldText(translation, true);
    }
    get mode() { return 'clienttext'; }
    get literal() { return true; }
    get language() { return this.group.common.language; }
    get groupId() { return this.group.common.groupId; }
    get groupLabel() { return this.group.common.groupLabel; }
    get key() { return JSON.stringify(['clienttext', this.group.scope, this.unit.id, this.field.id]); }
    get english() { return String(this.field.source ?? ''); }
    // Case-sensitive searches are optional. Don't retain three additional
    // normalized strings for every field in a large workbook.
    get pathExactText() { return foldText(this.filepath + ' ' + this.metadata, true, true); }
    get englishExactText() { return foldText(this.english, true, true); }
    get translationExactText() { return foldText(this.translation, true, true); }
    get filename() { return String(this.unit.recordId); }
    get filepath() {
      const { unit, field } = this;
      return [unit.role, unit.sheet, unit.recordId, field.name || field.id, field.form]
        .filter(value => value != null && value !== '').join(' · ');
    }
    get metadata() {
      const { unit, field } = this;
      return [unit.id, field.id, field.kind,
        ...Object.entries(unit.metadata || {}).flatMap(([name, value]) => [name, String(value ?? '')]),
        unit.developerNotes].filter(Boolean).join(' ');
    }
    get reference() {
      const { group, unit, field, english, translation } = this;
      return { ...group.common, filepath: this.filepath, filename: this.filename, lang: this.language, stats: [], isDNT: false,
        referenceMetadata: window.ContentAdapters?.clienttext?.referenceMetadata(unit, group.contextReferences, { game: group.game }) || [],
        developerNotes: String(unit.developerNotes ?? ''), blocks: [{ index: 0, fieldId: field.id,
          label: field.name || field.id, kind: field.kind, form: field.form,
          english, translation, isTable: false, englishColumns: [english], translationColumns: [translation] }] };
    }
  }

  // Avoid a second workbook-sized map of serialized keys. Only serialize a
  // candidate with matching IDs, then verify the complete scoped key.
  function findEntry(entries, key) {
    if (!entries?.length || !key) return null;
    let ids;
    if (key.startsWith('["clienttext",')) {
      try { ids = JSON.parse(key); } catch { /* A standalone SD path may be arbitrary text. */ }
    }
    return entries.find(entry => entry.mode === 'clienttext'
      ? ids && entry.unit.id === ids[2] && entry.field.id === ids[3] && entry.key === key
      : (entry.key || entry.filepath) === key);
  }

  function buildCatalogIndex(sources, lang, options = {}) {
    const output = options.output || [];
    for (const source of sources || []) {
      const scope = sourceScope(source);
      const common = { mode: source.mode, groupId: source.groupId || '', groupLabel: source.groupLabel || '', language: source.language || lang };
      if (source.mode !== 'clienttext') {
        for (const entry of buildIndex(source.descs, lang, source.workspace)) output.push({ ...entry, ...common,
          key: JSON.stringify(['statdescription', scope, entry.filepath]), metadata: asLines(entry.desc.stats).join(' ') });
        continue;
      }
      if (source.language !== lang) continue;
      if (source.scan && !source.units) return source.entries || [];
      const contextReferences = source.contextReferences
        ?? window.ContentAdapters?.clienttext?.cachedContextReferenceIndex?.(source.units);
      const group = { common, scope, contextReferences, game: source.scope?.game, sourceScope: source.scope, scan: source.scan };
      for (const unit of source.units || []) {
        const saved = source.saved?.get?.(unit.id) || source.saved?.[unit.id];
        const values = window.ContentAdapters?.clienttext?.values(unit, saved)
          || window.ClientTextState?.valuesFor(unit, saved) || { ...Object.fromEntries((unit.fields || []).map(field => [field.id, field.target])), ...saved?.values };
        // A streamed reference must not retain whole original units, cells,
        // Saved rows or batch arrays. Read the real unit by ID for comparison.
        const record = source.scan ? { id: unit.id, role: unit.role, sheet: unit.sheet, recordId: unit.recordId,
          metadata: unit.metadata, developerNotes: unit.developerNotes } : unit;
        for (const field of unit.fields || []) {
          if (!clientTextFieldVisible(field, options.hideDNT)) continue;
          const column = source.scan ? { id: field.id, name: field.name, kind: field.kind, form: field.form, source: field.source } : field;
          output.push(new WorkbookEntry(group, record, column, String(values[field.id] ?? '')));
        }
      }
    }
    return output;
  }

  function dictionaryIndex(entries, language) {
    const output = [];
    for (let index = 0; index < entries.length; index++) {
      const word = entries[index];
      if (!word) continue;
      const append = (row, alternate) => {
        const english = String(row?.find || ''), translation = String(row?.replace || '');
        if (!english && !translation) return;
        const label = alternate ? 'Alternate · ' + word.find : 'Dictionary';
        const metadata = String(word.tlnote || '');
        output.push({ mode: 'dictionary', literal: true, language, english, translation, metadata,
          key: JSON.stringify(['dictionary', word._id ?? index, alternate]), filepath: label, filename: label,
          pathText: foldText(metadata, true), englishText: foldText(english, true), translationText: foldText(translation, true),
          pathExactText: foldText(metadata, true, true), englishExactText: foldText(english, true, true),
          translationExactText: foldText(translation, true, true) });
      };
      append(word, 0);
      if (Array.isArray(word.alts)) word.alts.forEach((alt, i) => append(alt, i + 1));
    }
    return output;
  }

  function rankedMatches(model, cache, words) {
    const { lookupAppliedQuery: query, lookupScope: scope, lookupCaseSensitive: sensitive,
      lookupTranslatedOnly: translated, lookupModeFilter: mode, lookupGroupFilter: group, hideDNT } = model;
    const literal = foldText(query, true, sensitive), sd = foldText(query, false, sensitive);
    const exact = [], text = [], metadata = [];
    function include(entry) {
      const needle = entry.literal ? literal : sd;
      if (!needle || translated && !entry.translationText) return;
      if (entry.mode !== 'dictionary' && (mode && mode !== 'all' && entry.mode !== mode || group && entry.groupId !== group)) return;
      if (hideDNT && entry.group?.scan && !clientTextFieldVisible(entry.field, true)) return;
      const english = scope === 'all' || scope === 'english' ? sensitive ? entry.englishExactText : entry.englishText : '';
      const translation = scope === 'all' || scope === 'translation' ? sensitive ? entry.translationExactText : entry.translationText : '';
      if (english === needle || translation === needle) exact.push(entry);
      else if (english.includes(needle) || translation.includes(needle)) text.push(entry);
      else if ((scope === 'all' || scope === 'path' || scope === 'metadata')
        && (sensitive ? entry.pathExactText : entry.pathText).includes(needle)) metadata.push(entry);
    }
    for (const entry of words) include(entry);
    for (const entry of cache.entries) include(entry);
    return exact.concat(text, metadata);
  }

  // Keys here are only buckets. Compare raw strings (including whitespace,
  // case, forms' text and literal escapes) before treating two hits as equal.
  // Retain integer positions, never a workbook-sized set of concatenated text.
  function pairHash(entry) {
    let hash = 2166136261;
    for (const text of [entry.english, entry.translation]) {
      hash = Math.imul(hash ^ text.length, 16777619);
      for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    }
    return hash;
  }
  function samePair(a, b) {
    return a.mode !== 'statdescription' && b.mode !== 'statdescription'
      && a.language === b.language && a.english === b.english && a.translation === b.translation;
  }
  function groupMatches(rows) {
    const buckets = new Map(), first = new Uint32Array(rows.length), sizes = new Uint32Array(rows.length);
    const next = new Uint32Array(rows.length), labels = new Uint8Array(rows.length);
    let count = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      // A StatDescription result is a file with potentially many blocks.
      // Do not collapse its block boundaries into a single workbook field.
      if (row.mode === 'statdescription') { sizes[i] = 1; continue; }
      let hash = pairHash(row), other = buckets.get(hash);
      while (other !== undefined && !samePair(row, rows[other])) other = buckets.get(++hash);
      sizes[i] = 1;
      labels[i] = row.mode === 'dictionary' ? 1 : 2;
      if (other !== undefined) {
        next[i] = other;
        sizes[i] += sizes[other]; sizes[other] = 0;
        labels[i] |= labels[other];
      }
      buckets.set(hash, i);
    }
    for (let i = 0; i < sizes.length; i++) if (sizes[i]) first[count++] = i;
    return { first: first.subarray(0, count), sizes, next, labels };
  }

  function recentKey(model) {
    const session = sessionFor(model);
    return 'sdeditor.lookup.recent.v1:' + JSON.stringify([model.cloudUser?.id || '', sourceScope(session),
      model.lookupGroupFilter || session.group?.id || session.scope?.groupId || '', model.lookupActiveLanguage]);
  }
  function recentQueries(key) {
    try {
      const values = JSON.parse(window.localStorage?.getItem(key) || '[]');
      return Array.isArray(values) ? values.filter(value => typeof value === 'string' && value.trim() && value.length <= 256).slice(0, 8) : [];
    } catch { return []; }
  }

  const mixin = {
    data() {
      return {
        lookupQuery: '', lookupAppliedQuery: '', lookupLanguage: '', lookupScope: 'all', lookupTranslatedOnly: false,
        lookupCaseSensitive: false,
        lookupPage: 1, lookupPageSize: PAGE_SIZE, lookupSelectedFilepath: '', lookupRevision: 0,
        lookupModeFilter: 'all', lookupGroupFilter: '', lookupCatalogSources: [], lookupCatalogGroups: [],
        lookupMissingReferences: [], lookupPreparing: false, lookupPreparationError: '', lookupCatalogKey: '',
        lookupFiltersVisible: false, lookupCopyStatus: '', lookupRecentRevision: 0,
        lookupRecordPage: 1, lookupScanning: false,
      };
    },
    computed: {
      lookupSessionKey() { return sessionKey(this); },
      lookupPanelActive() { return lookupActive(this); },
      lookupSelectedKey() { return this.lookupSelectedFilepath; },
      lookupWorkbook() { return sessionFor(this).mode === 'clienttext'; },
      lookupSessionAllowed() {
        return !this.lookupWorkbook || !!window.EditorReferenceCatalog?.canBrowse(this, sessionFor(this), this.lookupActiveLanguage);
      },
      lookupRecent() {
        if (!this.lookupWorkbook || !lookupActive(this) || !this.lookupSessionAllowed) return [];
        void this.lookupRecentRevision;
        return recentQueries(recentKey(this));
      },
      lookupGroups() {
        if (!this.lookupWorkbook) return this.lookupCatalogGroups;
        if (!this.lookupSessionAllowed) return [];
        const session = sessionFor(this), api = window.EditorReferenceCatalog;
        const active = session.group?.id || session.scope.groupId;
        const groups = api?.groupsFor(this, session) || [];
        return groups.filter(group => group.id !== active && api.allowsLanguage(this, group, this.lookupActiveLanguage))
          .map(group => ({ id: group.id, label: api.label(group), mode: group.contentMode === 'clienttext' ? 'clienttext' : 'statdescription' }));
      },
      lookupGroupReady() {
        if (!this.lookupWorkbook) return true;
        if (!this.lookupSessionAllowed) return false;
        if (!this.lookupGroupFilter) return this.lookupActiveLanguage === sessionFor(this).language && this.lookupModeFilter !== 'statdescription';
        return this.lookupGroups.some(item => item.id === this.lookupGroupFilter && (this.lookupModeFilter === 'all' || this.lookupModeFilter === item.mode));
      },
      lookupPreparationAvailable() { return this.lookupMissingReferences.length > 0 && !!this.managedOnlineAvailable; },
      lookupMissingReferenceCount() { return this.lookupMissingReferences.length; },
      lookupEditorLanguage() { return sessionFor(this).language || this.lang || ''; },
      lookupActiveLanguage() { return this.lookupLanguage || this.lookupEditorLanguage; },
      lookupHasAppliedQuery() { return hasQuery(this, this.lookupAppliedQuery); },
      lookupLanguages() {
        const data = dataFor(this), source = raw(data.descs), workspace = raw(data.localDescs), lang = this.lookupEditorLanguage;
        let cache = languageCaches.get(this);
        const sameSource = cache && cache.source === source && cache.workspace === workspace && cache.lang === lang;
        if (cache && !sameSource) languageCaches.delete(this);
        // Vue evaluates watched computeds even when the v-show panel is hidden.
        // Keep its last complete choices without reading the reactive corpus.
        if (!lookupActive(this)) return sameSource ? cache.languages : lang && lang !== 'English' ? [lang] : [];
        const revision = this.lookupRevision;
        const languages = new Set(lang && lang !== 'English' ? [lang] : []);
        for (const item of this.lookupCatalogSources || []) if (item.language && item.language !== 'English') languages.add(item.language);
        for (const group of window.EditorReferenceCatalog?.groupsFor(this, sessionFor(this)) || []) {
          if (group.language && group.language !== 'English') languages.add(group.language);
          for (const team of group.teams || []) if (team.language && team.language !== 'English'
            && (!this.cloudSignedIn || this.cloudCanAccessAllLanguages || team.language === this.cloudUser?.language)) languages.add(team.language);
        }
        const catalogLanguages = [...languages];
        if (sameSource && cache.revision === revision && cache.catalogLanguages.length === languages.size
          && cache.catalogLanguages.every(language => languages.has(language))) return cache.languages;
        const saved = new Map();
        const localDescs = raw(raw(workspace)?.descs);
        for (const value of Array.isArray(localDescs) ? localDescs : []) {
          const desc = raw(value);
          if (desc?.filepath) saved.set(desc.filepath, desc);
        }
        // Explicit searches/activation consume committed invalidations.
        // Read raw rows here so hidden typing cannot register thousands of
        // deep dependencies or copy every translation object's values.
        for (const value of sessionFor(this).mode === 'clienttext' ? [] : Array.isArray(source) ? raw(source) : []) {
          const desc = raw(value);
          const original = raw(desc?.translations) || {};
          const overlay = raw(saved.get(desc?.filepath)?.translations) || {};
          for (const language of new Set([...Object.keys(original), ...Object.keys(overlay)])) {
            if (language === 'English') continue;
            const lines = raw(Object.prototype.hasOwnProperty.call(overlay, language) ? overlay[language] : original[language]);
            if (Array.isArray(lines) && lines.length) languages.add(language);
          }
        }
        cache = { source, workspace, lang, revision, catalogLanguages,
          languages: [...languages].sort((a, b) => a === lang ? -1 : b === lang ? 1 : a.localeCompare(b)) };
        languageCaches.set(this, cache);
        return cache.languages;
      },
      lookupResults() {
        // Wait for an applied nonempty query before indexing the corpus.
        if (!lookupActive(this) || !this.lookupHasAppliedQuery || !this.lookupSessionAllowed) return [];
        const revision = this.lookupRevision;
        const lang = this.lookupActiveLanguage;
        const catalog = this.lookupCatalogSources, key = sessionKey(this), hideDNT = !!this.hideDNT;
        const workbook = this.lookupWorkbook, selectedGroup = workbook && this.lookupGroupFilter, ready = this.lookupGroupReady;
        let cache = caches.get(this);
        const current = cache && cache.lang === lang && cache.revision === revision && cache.key === key && cache.hideDNT === hideDNT
          && cache.selectedGroup === selectedGroup && cache.ready === ready;
        if (!current || cache.catalog !== catalog) {
          // Read raw committed data only when building a requested snapshot.
          // Subscribing to ctSaved/localDescs here would rerun the search on Save.
          const data = dataFor(this), source = raw(data.descs), workspace = raw(data.localDescs);
          const active = ready && !selectedGroup && window.EditorReferenceCatalog?.activeSource(data, sessionFor(this), lang);
          // A missing or still-loading sibling must not fall back to the open
          // workbook. The SD editor keeps its mixed catalog and active overlay.
          const loaded = catalog?.length && this.lookupCatalogKey === key;
          const sources = workbook ? !ready ? [] : selectedGroup
            ? loaded ? catalog.filter(item => item.groupId === selectedGroup && item.language === lang) : []
            : active ? [active] : [] : loaded
            ? catalog.map(item => active && item.groupId === active.groupId && item.mode === active.mode ? active : item)
            : active ? [active] : null;
          if (current && sameWorkbookSources(cache.sources, sources)) {
            cache.catalog = catalog;
          } else {
            // Release the old index before allocating a replacement, even on
            // catalog-only changes that didn't increment lookupRevision.
            caches.delete(this);
            cache = { source, workspace, lang, revision, catalog, sources, key, hideDNT, selectedGroup, ready };
            cache.entries = sources ? buildCatalogIndex(sources, lang, {hideDNT})
              : sessionFor(this).mode === 'clienttext' ? [] : buildIndex(source, lang, workspace);
            caches.set(this, cache);
          }
        }
        const searchKey = JSON.stringify([this.lookupAppliedQuery, this.lookupScope, this.lookupTranslatedOnly,
          this.lookupCaseSensitive, this.lookupModeFilter, this.lookupGroupFilter]);
        if (workbook) {
          const session = sessionFor(this);
          const words = (!this.gameVersion || this.gameVersion === session.scope.game) && (!this.lang || this.lang === session.language)
            ? this.getActiveDictionaryEntries?.() : null;
          const dictionaryRevision = this.editorDictionaryRevision;
          if (cache.words !== words || cache.dictionaryRevision !== dictionaryRevision || !cache.dictionary) {
            cache.words = words; cache.dictionaryRevision = dictionaryRevision;
            cache.dictionary = dictionaryIndex(words || [], session.language);
            cache.searchKey = null;
          }
          if (cache.searchKey !== searchKey) {
            cache.searchKey = searchKey;
            cache.pairs = null;
            cache.results = rankedMatches(this, cache, cache.dictionary);
            cache.pairs = groupMatches(cache.results);
          }
          return cache.results;
        }
        if (cache.searchKey !== searchKey) {
          cache.searchKey = searchKey;
          cache.results = searchIndex(cache.entries, this.lookupAppliedQuery, this.lookupScope, this.lookupTranslatedOnly, true, this.lookupCaseSensitive)
            .filter(entry => (!this.lookupModeFilter || this.lookupModeFilter === 'all' || (entry.mode || 'statdescription') === this.lookupModeFilter)
              && (!this.lookupGroupFilter || entry.groupId === this.lookupGroupFilter));
        }
        return cache.results;
      },
      lookupResultCount() {
        const results = this.lookupResults;
        return this.lookupWorkbook && results.length ? caches.get(this).pairs.first.length : results.length;
      },
      lookupPageCount() { return Math.max(1, Math.ceil(this.lookupResultCount / this.lookupPageSize)); },
      lookupCurrentPage() { return Math.max(1, Math.min(this.lookupPage, this.lookupPageCount)); },
      lookupRangeLabel() {
        const total = this.lookupResultCount;
        const start = total ? (this.lookupCurrentPage - 1) * this.lookupPageSize + 1 : 0;
        const end = Math.min(this.lookupCurrentPage * this.lookupPageSize, total);
        return `${start.toLocaleString('en-US')}–${end.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
      },
      lookupVisibleResults() {
        const start = (this.lookupCurrentPage - 1) * this.lookupPageSize;
        const queryFor = scope => this.lookupScope === 'all' || this.lookupScope === scope ? this.lookupAppliedQuery : '';
        const results = this.lookupResults;
        const pairs = this.lookupWorkbook && results.length && caches.get(this).pairs;
        const selected = pairs && findEntry(results, this.lookupSelectedFilepath);
        const page = pairs ? Array.from(pairs.first.subarray(start, start + this.lookupPageSize), pos => results[pos])
          : results.slice(start, start + this.lookupPageSize);
        return page.map((entry, index) => {
          const pos = pairs && pairs.first[start + index], count = pairs ? pairs.sizes[pos] : 1;
          const englishParts = excerptParts(entry.english, queryFor('english'), 150, null, entry.literal, this.lookupCaseSensitive);
          const translationParts = excerptParts(entry.translation, queryFor('translation'), 150, null, entry.literal, this.lookupCaseSensitive);
          const statsText = compactText(entry.metadata || asLines(entry.desc?.stats).join(' '), entry.literal);
          const filepath = entry.mode === 'dictionary' && pairs.labels[pos] === 3 ? 'Dictionary + ClientText' : entry.filepath;
          const pathText = filepath + ' ' + statsText;
          const pathRanges = queryRanges(pathText, queryFor('path') || queryFor('metadata'), entry.literal, this.lookupCaseSensitive);
          const statsOffset = filepath.length + 1;
          const statRanges = pathRanges.filter(range => range.end > statsOffset)
            .map(range => ({ start: Math.max(0, range.start - statsOffset), end: range.end - statsOffset }));
          const statsParts = excerptParts(statsText, '', 150, statRanges, entry.literal, this.lookupCaseSensitive);
          return {
            key: entry.key || entry.filepath, mode: entry.mode || 'statdescription', groupId: entry.groupId || '', groupLabel: entry.groupLabel || '',
            filepath: entry.filepath, filename: entry.filename, isDNT: !!entry.desc?.isDNT,
            count, active: selected && count > 1 ? samePair(entry, selected) : this.lookupSelectedFilepath === (entry.key || entry.filepath),
            language: entry.language,
            filepathParts: textParts(pathText, pathRanges, 0, filepath.length),
            englishPreview: englishParts.map(part => part.text).join(''), englishParts,
            translationPreview: translationParts.map(part => part.text).join(''), translationParts,
            statsParts: statsParts.some(part => part.matched) ? statsParts : [],
          };
        });
      },
      lookupSelectedPair() {
        if (!this.lookupWorkbook || !this.lookupSelectedFilepath) return null;
        const results = this.lookupResults, selected = findEntry(results, this.lookupSelectedFilepath);
        if (!selected || selected.mode === 'statdescription') return null;
        const { first, sizes, next } = caches.get(this).pairs;
        const pos = first.find(index => samePair(results[index], selected));
        if (pos === undefined || sizes[pos] < 2) return null;
        const count = sizes[pos], pages = Math.ceil(count / PAGE_SIZE);
        const page = Math.min(pages, this.lookupRecordPage), start = (page - 1) * PAGE_SIZE, items = [];
        let i = pos;
        for (let n = 0; n < Math.min(count, start + PAGE_SIZE); n++, i = next[i]) {
          if (n >= start) {
            const entry = results[i];
            items.push({ key: entry.key, label: entry.mode === 'dictionary' ? 'Dictionary · ' + entry.english : entry.filepath });
          }
        }
        return { count, page, pages, items };
      },
      lookupSelectedReference() {
        if (!lookupActive(this) || !this.lookupSelectedFilepath) return null;
        // Depend on the active index as well as the live text, so refreshed saved
        // translations update both matching results and the selected reference.
        const entry = findEntry(this.lookupResults, this.lookupSelectedFilepath);
        if (!entry) return null;
        if (entry.mode === 'dictionary') return { mode: entry.mode, filepath: entry.filepath, lang: entry.language, stats: [],
          developerNotes: entry.metadata, blocks: [{ index: 0, english: entry.english, translation: entry.translation, label: 'Dictionary' }] };
        if (entry.mode === 'clienttext') {
          if (!clientTextFieldVisible(entry.field, this.hideDNT)) return null;
          const cache = caches.get(this);
          if (cache.selected?.entry !== entry) cache.selected = { entry, reference: entry.reference };
          return cache.selected.reference;
        }
        return { ...buildReference(entry.desc, this.lookupActiveLanguage, entry.local),
          mode: entry.mode || 'statdescription', groupId: entry.groupId || '', groupLabel: entry.groupLabel || '' };
      },
    },
    watch: {
      descs() { this.invalidateEditorLookupIndex(); },
      localDescs() { this.invalidateEditorLookupIndex(); },
      lang() { this.invalidateEditorLookupIndex(); },
      hideDNT: {flush:'sync',handler() {
        const selected = findEntry(caches.get(this)?.results, this.lookupSelectedFilepath);
        if (selected?.mode === 'clienttext' && !clientTextFieldVisible(selected.field, this.hideDNT)) this.lookupSelectedFilepath = '';
        this.invalidateEditorLookupIndex(true);
        if (lookupActive(this) && this.lookupSelectedFilepath
          && !findEntry(this.lookupResults, this.lookupSelectedFilepath)) this.lookupSelectedFilepath = '';
      }},
      lookupLanguage() {
        this.lookupCopyStatus = '';
        if (this.lookupWorkbook) {
          if (this.lookupGroupFilter && !this.lookupGroupReady) this.lookupGroupFilter = '';
          else this.lookupSwitchGroup();
        } else { this.lookupCancelPreparation(); this.lookupApplySearch(); this.lookupLoadCatalog(); }
      },
      lookupSelectedFilepath() { this.lookupCopyStatus = ''; },
      lookupModeFilter() {
        if (this.lookupWorkbook && !this.lookupGroupReady && this.lookupGroupFilter) this.lookupGroupFilter = '';
        else this.lookupApplySearch(false);
      },
      lookupGroupFilter() { if (this.lookupWorkbook) return this.lookupSwitchGroup(); this.lookupApplySearch(); },
      lookupGroupReady(ready) {
        if (!ready && this.lookupWorkbook && this.lookupGroupFilter) this.lookupGroupFilter = '';
      },
      lookupSessionKey(_key, old) {
        this.lookupCloseFilters(false); this.lookupCopyStatus = '';
        if (this.lookupWorkbook || old && JSON.parse(old)[1] === 'clienttext') {
          this.lookupQuery = this.lookupAppliedQuery = '';
          this.lookupModeFilter = 'all'; this.lookupLanguage = '';
        }
        this.lookupResetCatalog(); if (lookupActive(this)) this.lookupLoadCatalog();
      },
      lookupPanelActive(active) {
        if (active) {
          this.lookupRefreshIndex();
          if (!this.lookupWorkbook || !this._lookupCatalogRun) this.lookupLoadCatalog();
        } else this.lookupCloseFilters(false);
      },
      ctRevision() { this.invalidateEditorLookupIndex(); },
      lookupScope() { this.lookupApplySearch(false); },
      lookupTranslatedOnly() { this.lookupApplySearch(false); },
      lookupPageCount(count) {
        if (lookupActive(this)) this.lookupPage = Math.max(1, Math.min(this.lookupPage, count));
      },
      lookupLanguages(languages) {
        if (lookupActive(this) && this.lookupLanguage && !languages.includes(this.lookupLanguage)) this.lookupLanguage = '';
      },
      lookupResults(results) {
        if (lookupActive(this) && this.lookupSelectedFilepath
          && !findEntry(results, this.lookupSelectedFilepath)) this.lookupSelectedFilepath = '';
      },
    },
    beforeUnmount() { clearTimeout(this._editorLookupSearchTimer); this.lookupCancelPreparation(); this._lookupCatalogRun = null; this._editorReferenceCatalog?.dispose(); caches.delete(this); languageCaches.delete(this); dirtyIndexes.delete(this); },
    methods: {
      lookupRetainFocus(event, name = 'lookupFiltersButton') {
        if (lookupActive(this) && event?.currentTarget?.matches?.(':focus')) componentRef(this, name)?.focus({ preventScroll: true });
      },
      lookupCloseFilters(restoreFocus = true) {
        this.lookupFiltersVisible = false;
        if (restoreFocus && lookupActive(this)) componentRef(this, 'lookupFiltersButton')?.focus();
      },
      async lookupCopyText(text, label) {
        const scope = sessionKey(this), selected = this.lookupSelectedFilepath, language = this.lookupActiveLanguage;
        const current = () => lookupActive(this) && scope === sessionKey(this)
          && selected === this.lookupSelectedFilepath && language === this.lookupActiveLanguage;
        this.lookupCopyStatus = '';
        try {
          await window.navigator.clipboard.writeText(String(text ?? ''));
          if (current()) this.lookupCopyStatus = 'Copied ' + label + '.';
        } catch (error) {
          if (current()) this.lookupCopyStatus = 'Copy unavailable. Select the text and use your copy shortcut.';
        }
      },
      invalidateEditorLookupIndex(immediate = false) {
        dirtyIndexes.add(this);
        if (immediate) this.lookupRefreshIndex();
      },
      lookupRefreshIndex() {
        const cache = caches.get(this), data = dataFor(this);
        if (!dirtyIndexes.has(this) && (!cache || cache.source === raw(data.descs) && cache.workspace === raw(data.localDescs))) return;
        dirtyIndexes.delete(this);
        caches.delete(this);
        languageCaches.delete(this);
        this.lookupRevision++;
      },
      lookupResetCatalog(keepGroup = false) {
        clearTimeout(this._editorLookupSearchTimer); this._editorLookupSearchTimer = null;
        this.lookupCancelPreparation(); this._lookupCatalogRun = null; this._editorReferenceCatalog?.dispose();
        this.lookupCatalogSources = []; this.lookupCatalogGroups = []; this.lookupMissingReferences = [];
        this.lookupCatalogKey = ''; this.lookupSelectedFilepath = ''; this.lookupPreparationError = '';
        this.lookupRecordPage = 1; this.lookupScanning = false;
        if (!keepGroup) this.lookupGroupFilter = '';
        this.invalidateEditorLookupIndex(true); languageCaches.delete(this);
      },
      lookupSwitchGroup() {
        this.ctCloseVersionCompare?.(false);
        this.lookupResetCatalog(true);
        this.lookupApplySearch(false);
        return this.lookupLoadCatalog();
      },
      async lookupScanGroup(source, current) {
        if (this.lookupCatalogSources[0]?.entries && this.lookupCatalogSources[0].revision === source.revision
          && sourceScope(this.lookupCatalogSources[0]) === sourceScope(source)) return this.lookupCatalogSources[0].entries;
        if (!this.lookupHasAppliedQuery) return null;
        if (!this._ctStore?.scanReference) throw new Error('Workbook search needs an updated editor. Reload and try again.');
        if (this.lookupCatalogSources[0]?.entries) {
          this.lookupCatalogSources = [];
          caches.delete(this);
        }
        this.lookupScanning = true;
        const output = [], sheets = new Set();
        await this._ctStore.scanReference(source.scope, (units, saved) => {
          if (!current()) throw Object.assign(new Error('Reference group changed.'), { stale: true });
          window.ClientTextCodec.assertGame({ units }, source.scope.game);
          for (const unit of units) sheets.add(unit.sheet);
          buildCatalogIndex([{ ...source, units, saved }], source.language, { output });
        }, { guard: current });
        window.ClientTextCodec.assertGame({ sheets: Array.from(sheets, name => ({ name })) }, source.scope.game);
        return output;
      },
      async lookupLoadCatalog(options = {}) {
        if (!window.EditorReferenceCatalog || !lookupActive(this)) return false;
        const session = sessionFor(this), key = sessionKey(this), language = this.lookupActiveLanguage;
        const workbook = this.lookupWorkbook, group = this.lookupGroupFilter;
        if (workbook && !this.lookupGroupReady) return false;
        const run = this._lookupCatalogRun = {}, signal = options.signal;
        const current = () => this._lookupCatalogRun === run && sessionKey(this) === key && this.lookupActiveLanguage === language
          && (!workbook || group === this.lookupGroupFilter && this.lookupGroupReady) && !signal?.aborted;
        this._editorReferenceCatalog ||= window.EditorReferenceCatalog.create(this);
        try {
          const result = await this._editorReferenceCatalog.load(session, language, { ...options, current, singleGroup: workbook ? group : undefined });
          if (!current()) return false;
          const source = result.sources[0];
          if (workbook && source?.scan) source.entries = await this.lookupScanGroup(source, current);
          if (!current()) return false;
          this.lookupCatalogSources = mark(result.sources); this.lookupCatalogGroups = result.groups;
          this.lookupMissingReferences = result.missing; this.lookupCatalogKey = key;
          if (options.prepare || result.errors.length || workbook && result.sources.length) this.lookupPreparationError = result.errors.join('\n');
          // Consume pending edits. lookupResults checks the loaded sources
          // against any snapshot built while the catalog was loading.
          this.lookupRefreshIndex();
          return !result.errors.length;
        } catch (error) {
          if (current() && !error.stale && error.name !== 'AbortError') this.lookupPreparationError = error.message;
          return false;
        } finally {
          if (this._lookupCatalogRun === run) { this.lookupScanning = false; this._lookupCatalogRun = null; }
        }
      },
      async lookupPrepareReferences(event) {
        if (this.lookupPreparing || !this.lookupPreparationAvailable) return false;
        this.lookupRetainFocus(event);
        const aborter = this._lookupPreparationAbort = new AbortController(), key = sessionKey(this);
        this.lookupPreparing = true;
        const work = String(this._lookupPreparationSequence = (this._lookupPreparationSequence || 0) + 1);
        this.setBrowserWork?.('references', { key: work, label: 'Preparing reference originals', active: true, immediate: true });
        try { return await this.lookupLoadCatalog({ prepare: true, signal: aborter.signal }); }
        finally {
          this.setBrowserWork?.('references', { key: work, active: false });
          if (this._lookupPreparationAbort === aborter) {
            this._lookupPreparationAbort = null;
            if (key === sessionKey(this)) {
              const active = window.document?.activeElement;
              if (componentRef(this, 'lookupPreparation')?.contains(active)) this.lookupRetainFocus({ currentTarget: active });
              this.lookupPreparing = false;
            }
          }
        }
      },
      lookupCancelPreparation(event) {
        this.lookupRetainFocus(event);
        this._lookupPreparationAbort?.abort(); this._lookupPreparationAbort = null; this.lookupPreparing = false;
      },
      lookupSearchChanged() {
        clearTimeout(this._editorLookupSearchTimer);
        if (!hasQuery(this, this.lookupQuery)) {
          this.lookupApplySearch();
          return;
        }
        const key = sessionKey(this);
        this._editorLookupSearchTimer = setTimeout(() => { if (sessionKey(this) === key) this.lookupApplySearch(); }, SEARCH_DELAY);
      },
      lookupToggleCaseSensitive() {
        this.lookupCaseSensitive = !this.lookupCaseSensitive;
        this.lookupApplySearch();
      },
      lookupApplySearch(remember = true) {
        clearTimeout(this._editorLookupSearchTimer);
        this._editorLookupSearchTimer = null;
        this.lookupRefreshIndex();
        this.lookupAppliedQuery = this.lookupQuery;
        this.lookupPage = 1; this.lookupRecordPage = 1;
        if (this.lookupWorkbook && lookupActive(this) && this.lookupSessionAllowed && this.lookupHasAppliedQuery) {
          if (remember && this.lookupQuery.length <= 256) {
            const key = recentKey(this);
            const queries = [this.lookupQuery, ...recentQueries(key).filter(value => value !== this.lookupQuery)].slice(0, 8);
            try { window.localStorage?.setItem(key, JSON.stringify(queries)); this.lookupRecentRevision++; }
            catch { /* Private browsing or unavailable storage must not block search. */ }
          }
          const source = this.lookupCatalogSources[0];
          if (source?.scan && !source.entries && !this._lookupCatalogRun) this.lookupLoadCatalog();
        }
        if (lookupActive(this) && this.lookupSelectedFilepath
          && !findEntry(this.lookupResults, this.lookupSelectedFilepath)) this.lookupSelectedFilepath = '';
        const key = sessionKey(this);
        this.$nextTick(() => { const list = componentRef(this, 'lookupResultsList'); if (sessionKey(this) === key && list) list.scrollTop = 0; });
      },
      lookupRecallQuery(event) {
        const query = event.target.value;
        event.target.value = '';
        if (!this.lookupRecent.includes(query)) return;
        this.lookupQuery = query;
        this.lookupApplySearch();
        this.lookupFocusSearch();
      },
      async lookupCompareVersion(event) {
        const entry = findEntry(this.lookupResults, this.lookupSelectedFilepath);
        if (!this.lookupWorkbook || entry?.mode !== 'clienttext' || !this.ctOpenVersionCompare) return;
        const scope = entry.group.sourceScope, key = sessionKey(this), trigger = event.currentTarget;
        const current = () => lookupActive(this) && sessionKey(this) === key
          && entry === findEntry(this.lookupResults, this.lookupSelectedFilepath);
        try {
          const unit = entry.group.scan ? await this._ctStore.getUnit(scope, entry.unit.id, { guard: current }) : entry.unit;
          if (!current()) return;
          const fields = unit?.fields.filter(field => field.id === entry.field.id);
          if (unit?.id !== entry.unit.id || fields?.length !== 1 || fields[0].source !== entry.field.source
            || fields[0].form !== entry.field.form) throw new Error('The selected record or field is unavailable.');
          return this.ctOpenVersionCompare({ unit, field: fields[0], value: entry.translation, scope, language: entry.language },
            entry.group.scan ? { currentTarget: trigger } : event);
        } catch (error) { if (current()) this.lookupCopyStatus = error.message; }
      },
      lookupSelect(filepath, fromPair = false) {
        if (filepath === this.lookupSelectedFilepath || !findEntry(this.lookupResults, filepath)) return;
        if (!fromPair) this.lookupRecordPage = 1;
        this.lookupSelectedFilepath = filepath;
        const key = sessionKey(this);
        this.$nextTick(() => {
          const reference = componentRef(this, 'lookupReference');
          if (sessionKey(this) === key && this.lookupSelectedFilepath === filepath && reference) reference.scrollTop = 0;
        });
      },
      lookupGoToPage(value, event) {
        const page = Number(value);
        const next = Math.max(1, Math.min(this.lookupPageCount, Number.isFinite(page) ? Math.trunc(page) : 1));
        if (next === this.lookupPage) return;
        // A boundary arrow becomes disabled on this render. Move its focus
        // before that happens, so inline focusout cannot promote the draft.
        if (next === 1 || next === this.lookupPageCount) this.lookupRetainFocus(event, 'lookupResultsList');
        this.lookupPage = next;
        const key = sessionKey(this);
        this.$nextTick(() => { const list = componentRef(this, 'lookupResultsList'); if (sessionKey(this) === key && list) list.scrollTop = 0; });
      },
      lookupClearSearch() {
        this.lookupQuery = '';
        this.lookupApplySearch();
        this.lookupFocusSearch();
      },
      lookupFocusSearch() {
        const key = sessionKey(this);
        this.$nextTick(() => { if (sessionKey(this) === key) componentRef(this, 'lookupSearchInput')?.focus(); });
      },
    },
  };

  window.EditorLookup = { mixin, buildIndex, buildCatalogIndex, searchIndex, buildReference, highlightParts, excerptParts };
})();
