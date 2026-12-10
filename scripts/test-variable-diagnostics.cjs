const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadEditor() {
  let config;
  const alerts = [];
  const confirmations = [];
  const window = { location: { search: '?testMode=1&lang=Thai' }, CloudUI: { mixin: {} }, OfflineStore: {},
    ClientTextState: require('../public/clientTextState.js'),
    setTimeout, clearTimeout, performance: require('node:perf_hooks').performance };
  const context = vm.createContext({
    window, URLSearchParams, console, setTimeout, clearTimeout,
    document: { activeElement: null, body: {}, querySelector: () => null,
      createElement(tag) {
        assert.equal(tag, 'textarea');
        return { set innerHTML(value) { this.value = String(value).replace(/&(lt|gt|quot|#039|amp);/g,
          (_, entity) => ({ lt: '<', gt: '>', quot: '"', '#039': "'", amp: '&' })[entity]); } };
      },
    },
    alert() { assert.fail('Native alerts must not be used'); },
    confirm() { assert.fail('Native confirmations must not be used'); },
    Vue: {
      defineComponent(value) { config = value; return value; },
      createApp() { return { component() {}, directive() {}, mount() {} }; },
      nextTick(callback) { callback?.(); return Promise.resolve(); },
    },
  });
  for (const name of ['statDescCodec.js', 'workspaceState.js', 'dictionaryScope.js', 'dictionaryMatching.js', 'dictionaryWorkerClient.js', 'dictionaryWorkerUi.js', 'helper.js', 'regexEngine.js', 'translationDiagnostics.js', 'terminologyDiagnostics.js', 'collaborationIntegration.js', 'editorSession.js', 'editorComponents.js', 'keywordPopups.js', 'clientTextUi.js', 'index.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8'), context, { filename: name });
  }
  const editor = Object.assign({}, ...config.mixins.map(mixin => mixin.data?.() || {}), config.data(),
    ...config.mixins.map(mixin => mixin.methods || {}), config.methods, {
    lang: 'Thai', gameVersion: 'poe1', dictionary: [],
    appAlert: async message => { alerts.push(message); },
    appConfirm: async message => { confirmations.push(message); return false; },
    // List rendering is unrelated to the diagnostic scan and save guard.
    filterDesc() {},
    $nextTick(callback) { callback?.(); return Promise.resolve(); },
  });
  const computed = Object.assign({}, ...config.mixins.map(mixin => mixin.computed || {}), config.computed);
  for (const [name, getter] of Object.entries(computed)) {
    Object.defineProperty(editor, name, { get: () => getter.call(editor) });
  }
  return { editor, alerts, confirmations, context };
}

function fixtureDescription(name, english, translation) {
  return {
    filepath: `test/${name}.txt`, filedir: 'test', filename: `${name}.txt`,
    translations: { English: [english], Thai: [translation] },
    hasChanges: false, isMissing: false, needsReview: false,
  };
}

function variableErrors(editor, english, translation) {
  return editor.analyzeTranslationDiagnostics(translation, english).diagnostics
    .filter(diagnostic => diagnostic.code === 'variable-tag-identity-mismatch');
}

test('SD missing keyword tags name the actual deficit without highlighting valid translated tags', () => {
  const { editor } = loadEditor();
  const english = '[Chill] or [Freeze] will [Trigger] [IceFragment|Ice Fragments]';
  const translation = '[Chill|Frigorifier] ou [Freeze|Geler] crée [IceFragment|Fragments de glace]';
  const block = { english, translation };
  editor.refreshTranslationDiagnostics(block);
  assert.equal(block.diagnosticErrorCount, 1);
  const issue = block.translationDiagnostics.find(diagnostic => diagnostic.code === 'keyword-popup-tag-name-mismatch');
  assert.equal(issue.start, undefined); assert.equal(issue.end, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(issue.missingTags)), [{ tagName: 'Trigger', count: 1 }]);
  assert.doesNotMatch(editor.buildTagHLter(translation, block.translationDiagnostics), /diagError/);
  assert.deepEqual(Array.from(editor.blockDiagnosticMissingTags(block), tag => tag.label), ['Missing tag: [Trigger]']);
  block.translation = translation.replace('crée', '[Trigger|crée]');
  editor.refreshTranslationDiagnostics(block);
  assert.equal(block.diagnosticErrorCount, 0); assert.equal(editor.blockDiagnosticMissingTags(block).length, 0);
});

test('SD saves a corrected target tag for malformed English and drops the work when English changes', async () => {
  const { editor, alerts, confirmations, context } = loadEditor();
  const source = 'Supported Skills deal {0}% less ]Lightning] damage while you have a [Lightning] [ElementalInfusion|Infusion]';
  const target = '當你有[Lightning|閃電][ElementalInfusion|灌注]時，被輔助的技能造成{0}%更少[Lightning|閃電]傷害';
  const desc = fixtureDescription('malformed-source-tag', source, '');
  editor.descs = [desc];
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [''];
  const block = editor.makeEditorBlock(source, target, true);
  editor.editorBlocks = [block];

  assert.match(editor.sdSourceTagWarning(block), /report it.*Dropped/);
  assert.doesNotMatch(block.englishHLter, /diagError/);
  assert.doesNotMatch(block.translationHLter, /diagError/);
  assert.equal(await editor.editorSave(), true);
  assert.equal(editor.localDescs.descs[0].translations.Thai[0], target);
  assert.deepEqual(alerts, []);
  assert.deepEqual(confirmations, []);
  assert.equal(editor.analyzeDescDiagnostics(editor.localDescs.descs[0]).errorCount, 0);

  const corrected = fixtureDescription('malformed-source-tag', source.replace(']Lightning]', '[Lightning]'), '');
  const decision = context.window.WorkspaceState.classifySourceCarry(desc, corrected, 'Thai', [target]);
  assert.equal(decision.action, 'drop');
});

test('SD source tag errors exempt only tag comparisons for the affected entry or column', () => {
  const { editor, context } = loadEditor();
  const source = 'Damage ]Lightning]@Damage [Cold]';
  const desc = fixtureDescription('source-table', source, '');
  editor.editorCurrentEditingDesc = desc;
  const findings = translation => {
    editor.editorBlocks = [editor.makeEditorBlock(source, translation, true)];
    return editor.editorSaveFindings([translation]);
  };
  const corrected = findings('Dégâts [Lightning]@Dégâts [Cold]');
  assert.equal(corrected.errors.length, 0);
  assert.equal(corrected.confirmations.length, 0);
  assert.match(editor.sdSourceTagWarning(editor.editorBlocks[0]), /report it/);

  const invalid = findings('Dégâts ]Lightning]@Dégâts');
  assert.ok(invalid.errors.some(item => item.columnIndex === 0 && item.code === 'extra-closing-tag'));
  assert.ok(invalid.errors.some(item => item.columnIndex === 1 && item.code === 'keyword-popup-tag-name-mismatch'));
  assert.ok(findings(' @ ').errors.some(item => item.code === 'blank-translation'));
  assert.ok(editor.editorSaveFindings([]).errors.some(item => item.code === 'translation-entry-count'));

  const warningSource = '<bold>{Damage [Cold]';
  const sourceDiagnostics = context.window.TranslationDiagnostics.analyze(warningSource);
  assert.equal(sourceDiagnostics.warningCount, 1);
  assert.equal(sourceDiagnostics.errorCount, 0);
  const warningBlock = editor.makeEditorBlock(warningSource, 'Dégâts [Lightning]', true);
  assert.equal(editor.sdSourceTagWarning(warningBlock), '');
  assert.ok(warningBlock.translationDiagnostics.some(item => item.code === 'keyword-popup-tag-name-mismatch' && item.level === 'error'));
});

test('SD keyword deficits preserve counts across multiline text and distinguish unexpected target tags', () => {
  const { editor } = loadEditor();
  for (const separator of [' ', '\r\n', '\\n']) {
    const source = ['[Attack]', '[Attack]', '[Attack]', '[Trigger]'].join(separator);
    const target = ['[Attack|Attaque]', '[Wrong]'].join(separator);
    const issue = editor.buildKeywordPopupTagNameDiagnostics(source, target)[0];
    assert.equal(target.slice(issue.start, issue.end), '[Wrong]');
    assert.deepEqual(JSON.parse(JSON.stringify(issue.missingTags)), [{ tagName: 'Attack', count: 2 }, { tagName: 'Trigger', count: 1 }]);
  }
  const extra = editor.buildKeywordPopupTagNameDiagnostics('[Chill]', '[Chill|Frigorifier] [Chill|Frigorifier]')[0];
  assert.equal(extra.start, '[Chill|Frigorifier] '.length); assert.equal(extra.missingTags.length, 0);
  assert.equal(editor.buildKeywordPopupTagNameDiagnostics('[Chill] [Trigger]', '[Trigger|Déclenche] [Chill|Frigorifier]').length, 0);
});

test('SD table keyword findings keep missing labels in their own column', () => {
  const { editor } = loadEditor();
  const columns = [{ english: '[Chill]', translation: '[Chill|Frigorifier]' },
    { english: '[Trigger] [Attack] [Attack]', translation: '[Attack|Attaque]' }];
  for (const column of columns) editor.refreshTranslationDiagnostics(column);
  const block = { isTable: true, tableColumns: columns };
  editor.syncEditorBlockDiagnosticsFromTableColumns(block);
  assert.deepEqual(Array.from(editor.blockDiagnosticMissingTags(block), tag => tag.label),
    ['Column 2 · Missing tag: [Attack]', 'Column 2 · Missing tag: [Trigger]']);
  assert.equal(block.diagnosticErrorCount, 1);
  assert.doesNotMatch(editor.buildTagHLter(columns[1].translation, columns[1].translationDiagnostics), /diagError/);
});

test('StatDescription blank entries are hard diagnostics even with every optional check disabled', () => {
  const Diagnostics = require('../public/translationDiagnostics.js');
  const checks = { whitespace: false, dash: false, tagSyntax: false };
  for (const text of ['', ' \t\r\n ', '\\n', ' @ @@ \\n ', '\u200b\u200c\u200d\u2060\ufeff', '\u200b@\\n\u200d']) {
    const result = Diagnostics.analyze(text, { checks });
    assert.equal(result.errorCount, 1, JSON.stringify(text));
    assert.equal(result.diagnostics[0].code, 'blank-translation');
    assert.equal(result.diagnostics[0].level, 'error');
    assert.equal(result.diagnostics[0].start, 0);
    assert.equal(result.diagnostics[0].end, text.length);
  }
  for (const text of ['Text', 'Text\\n', '@Text@', '\u200bภาษาไทย\u200d', ' @ Text \\n ']) {
    const result = Diagnostics.analyze(text, { checks });
    assert.equal(result.errorCount, 0, JSON.stringify(text));
    assert.equal(result.diagnostics.length, 0, 'Validation preserves authored text without rewriting it');
  }
});

test('blank table cells and optional ClientText fields do not become whole-entry SD errors', () => {
  const Diagnostics = require('../public/translationDiagnostics.js');
  const checks = { whitespace: false, dash: false, tagSyntax: false };
  for (const text of ['', '@', '\\n']) {
    assert.equal(Diagnostics.analyze(text, { checks, contentMode: 'clienttext' }).errorCount, 0);
    assert.equal(Diagnostics.analyze(text, { checks, translationFragment: true }).errorCount, 0);
  }
  assert.equal(Diagnostics.analyze('@Useful@', { checks }).errorCount, 0);
  assert.equal(Diagnostics.analyze('@@', { checks }).errorCount, 1, 'A table with no text still has a blank quoted entry');
});

test('one blank quoted entry blocks mixed-entry saves while preserving draft and completed scan results', async () => {
  const { editor, alerts, confirmations, context } = loadEditor();
  const desc = fixtureDescription('partial-save', 'First English', 'First committed');
  desc.translations.English.push('Second English');
  desc.translations.Thai.push('Second committed');
  const unrelated = fixtureDescription('unrelated-scan', 'Damage {1}%', 'Wrong {1}');
  editor.descs = [desc, unrelated];
  await editor.scanAllDiagnostics();
  const results = editor.diagnosticScanResults, unrelatedResult = results[unrelated.filepath];
  editor.diagnosticScanChecks = Object.fromEntries(Object.keys(editor.diagnosticScanChecks).map(key => [key, false]));
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [...desc.translations.Thai];
  editor.editorBlocks = [{ english: 'First English', translation: 'Useful unsaved draft' },
    { english: 'Second English', translation: '\\n\u200b' }];
  const blocks = editor.editorBlocks, originalTranslations = editor.editorOriginalTranslations;
  const focus = { selectionStart: 2, selectionEnd: 3, scrollTop: 17, focus() {} };
  context.document.activeElement = focus;
  let persisted = 0;
  editor.persistTranslationBatch = async () => { persisted++; throw new Error('Invalid save reached persistence'); };
  assert.equal(await editor.editorSave(), false);
  assert.equal(persisted, 0);
  assert.deepEqual(Array.from(desc.translations.Thai), ['First committed', 'Second committed']);
  assert.equal(editor.editorVisible, true);
  assert.equal(editor.editorBlocks, blocks);
  assert.deepEqual(blocks.map(block => block.translation), ['Useful unsaved draft', '\\n\u200b']);
  assert.equal(editor.editorOriginalTranslations, originalTranslations);
  assert.equal(context.document.activeElement, focus);
  assert.deepEqual({ start: focus.selectionStart, end: focus.selectionEnd, scroll: focus.scrollTop }, { start: 2, end: 3, scroll: 17 });
  assert.equal(editor.diagnosticScanResults, results);
  assert.equal(editor.diagnosticScanResults[unrelated.filepath], unrelatedResult);
  assert.equal(editor.diagnosticScanCompleted, true);
  assert.match(alerts.join(' '), /blank|complete.*entr/i);
  assert.deepEqual(confirmations, [], 'A blank quoted entry has no save-anyway path');
});

test('SD table diagnostics validate the whole quoted entry while permitting blank cells beside text', () => {
  const { editor } = loadEditor();
  const checks = Object.fromEntries(Object.keys(editor.diagnosticScanChecks).map(key => [key, false]));
  const desc = fixtureDescription('table-blank-policy', '@English@', '@Translated@');
  assert.equal(editor.analyzeDescDiagnostics(desc, 'Thai', null, checks).errorCount, 0);
  desc.translations.Thai = ['@@'];
  const blank = editor.analyzeDescDiagnostics(desc, 'Thai', null, checks);
  assert.equal(blank.errorCount, 1);
  assert.equal(blank.diagnostics[0].code, 'blank-translation');
});

test('a missing SD language block has no committed blank diagnostics while a present empty block does', () => {
  const { editor } = loadEditor();
  const checks = Object.fromEntries(Object.keys(editor.diagnosticScanChecks).map(key => [key, false]));
  const absent = fixtureDescription('absent-language', 'English {0}', 'unused');
  delete absent.translations.Thai;
  absent.translations.English.push('@Second English@');
  const empty = fixtureDescription('present-empty-language', 'English {0}', '');
  empty.translations.English.push('@Second English@');
  empty.translations.Thai.push('@@');
  const source = new Map([[absent.filepath, absent], [empty.filepath, empty]]);
  editor.workspaceSourceFile = filepath => source.get(filepath) || null;
  const paddedAbsent = { ...absent, translations: { ...absent.translations, Thai: ['', ''] } };
  editor.descs = [paddedAbsent, empty];
  assert.equal(editor.analyzeDescDiagnostics(absent, 'Thai', null, checks).errorCount, 0,
    'The absence of a selected language tag is Missing work, not authored blank text');
  assert.equal(editor.analyzeDescDiagnostics(paddedAbsent, 'Thai', null, checks).errorCount, 0,
    'Visible editor padding must not manufacture a selected language block in the immutable baseline');
  const errors = editor.analyzeDescDiagnostics(empty, 'Thai', null, checks);
  assert.equal(errors.errorCount, 2);
  assert.deepEqual(Array.from(errors.diagnostics, item => item.code), ['blank-translation', 'blank-translation']);
  assert.equal(editor.analyzeTranslationDiagnostics('', 'English {0}', 'Thai', checks).errorCount, 1,
    'An actual empty draft remains a destructive error even if its baseline has no language tag');
  assert.equal(editor.analyzeDescDiagnostics(paddedAbsent, 'Thai', null, checks,
    { translationCandidate: true }).errorCount, 2,
  'Explicit dropped/draft candidates cannot inherit the absent baseline exemption');
});

test('numeric keyword ID suffixes are allowed without allowing arbitrary nesting', () => {
  const { context } = loadEditor();
  const analyze = text => context.window.TranslationDiagnostics.analyze(text);
  for (const text of [
    '[TentacleSmash::{0}|Tentacle Whip]',
    '[Skill_2::{12}|Translated skill]',
    '[TentacleSmash::{0}]',
    '[TentacleSmash::10|Tentacle Whip]',
    '[Damage|Damage {0}%]',
    '<white>{{[TentacleSmash::{0}|Tentacle Whip]}}',
  ]) {
    assert.equal(analyze(text).errorCount, 0, text);
  }
  for (const text of [
    '[TentacleSmash{0}|Tentacle Whip]',
    '[TentacleSmash:{0}|Tentacle Whip]',
    '[TentacleSmash:::{0}|Tentacle Whip]',
    '[::{0}|Tentacle Whip]',
    '[TentacleSmash::{name}|Tentacle Whip]',
    '[TentacleSmash::{0:d}|Tentacle Whip]',
    '[TentacleSmash::{0}%|Tentacle Whip]',
    '[TentacleSmash::{0}suffix|Tentacle Whip]',
    '[TentacleSmash::{0}{1}|Tentacle Whip]',
    '[TentacleSmash::{{0}}|Tentacle Whip]',
    '[TentacleSmash::{0|Tentacle Whip]',
    '[TentacleSmash::{0}\n|Tentacle Whip]',
    '[TentacleSmash::{0}|[Cold]]',
    '[Fire [Cold]]',
    '{0 {1}}',
  ]) {
    assert.ok(analyze(text).diagnostics.some(diagnostic => diagnostic.code === 'nested-tags'), text);
  }
  for (const text of [
    '[TentacleSmash::{0}|Tentacle Whip',
    '[TentacleSmash::{0}|Tentacle Whip]}',
  ]) {
    assert.ok(analyze(text).errorCount > 0, `Unbalanced delimiters must remain errors: ${text}`);
  }
});

test('numeric keyword ID suffixes retain keyword identity without creating variable requirements', () => {
  const { editor } = loadEditor();
  const english = '[TentacleSmash::{0}|Tentacle Whip]';
  assert.equal(editor.analyzeTranslationDiagnostics('[TentacleSmash::{0}|หนวดอสูร]', english).errorCount, 0);
  const changedId = editor.analyzeTranslationDiagnostics('[TentacleSmash::{1}|หนวดอสูร]', english);
  assert.equal(changedId.diagnostics.some(diagnostic => diagnostic.code === 'variable-tag-identity-mismatch'), false);
  assert.ok(changedId.diagnostics.some(diagnostic => diagnostic.code === 'keyword-popup-tag-name-mismatch'));
  const changedKeyword = editor.analyzeTranslationDiagnostics('[OtherSkill::{0}|หนวดอสูร]', english);
  assert.ok(changedKeyword.diagnostics.some(diagnostic => diagnostic.code === 'keyword-popup-tag-name-mismatch'));
});

test('numeric gemlevel metadata is allowed without allowing arbitrary nested or malformed tags', () => {
  const { context } = loadEditor();
  const analyze = text => context.window.TranslationDiagnostics.analyze(text);
  for (const text of [
    '[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]',
    '[Skill_2<gemlevel={12}>|Translated skill]',
    '[BattlemagesCry<gemlevel={0}>]',
    '[BattlemagesCry<gemlevel=20>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel=0>]',
    '[BattlemagesCry<gemlevel={0}>|Level {1} skill]',
    '<white>{{[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]}}',
  ]) {
    assert.equal(analyze(text).errorCount, 0, text);
  }
  for (const text of [
    '[<gemlevel={0}>|Battlemage\'s Cry]',
    '[BattlemagesCry<other={0}>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={name}>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0:d}>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}%>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}suffix>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}{1}>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={{0}}>|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}>suffix|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}>\n|Battlemage\'s Cry]',
    '[BattlemagesCry<gemlevel={0}>|[Cold]]',
  ]) {
    assert.ok(analyze(text).diagnostics.some(diagnostic => diagnostic.code === 'nested-tags'), text);
  }
  for (const text of [
    '[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry',
    '[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]}',
  ]) {
    assert.ok(analyze(text).errorCount > 0, `Unbalanced delimiters must remain errors: ${text}`);
  }
});

test('gemlevel metadata remains part of exact keyword diagnostic identity', () => {
  const { editor } = loadEditor();
  const english = 'Grants Level {0} [BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry] Skill';
  const translation = 'ได้รับสกิล [BattlemagesCry<gemlevel={0}>|คำรามนักรบเวท (Battlemage\'s Cry)] เลเวล {0}';
  assert.equal(editor.analyzeTranslationDiagnostics(translation, english).errorCount, 0);
  for (const sourceMetadata of ['{0}', '20']) {
    const source = `[BattlemagesCry<gemlevel=${sourceMetadata}>|Battlemage\'s Cry]`;
    for (const targetMetadata of ['{1}', '21']) {
      const target = `[BattlemagesCry<gemlevel=${targetMetadata}>|คำรามนักรบเวท]`;
      const diagnostics = editor.analyzeTranslationDiagnostics(target, source).diagnostics;
      assert.equal(diagnostics.some(diagnostic => diagnostic.code === 'variable-tag-identity-mismatch'), false);
      const mismatch = diagnostics.find(diagnostic => diagnostic.code === 'keyword-popup-tag-name-mismatch');
      assert.equal(mismatch?.level, 'error', `${source} -> ${target}`);
      assert.equal(target.slice(mismatch.start, mismatch.end), target);
    }
    const missingMetadata = editor.analyzeTranslationDiagnostics('[BattlemagesCry|คำรามนักรบเวท]', source);
    assert.ok(missingMetadata.diagnostics.some(diagnostic => diagnostic.code === 'keyword-popup-tag-name-mismatch'));
  }
});

test('gemlevel placeholders are excluded from variable counts while display and external variables remain checked', () => {
  const { editor, context } = loadEditor();
  for (const [text, vars, keywords] of [
    ['[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]', 0, 1],
    ['{0} [BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]', 1, 1],
    ['[BattlemagesCry<gemlevel={12}>|Level {2} skill]', 1, 1],
    ['[BattlemagesCry<gemlevel={0}>]', 0, 1],
    ['[BattlemagesCry<gemlevel={0}>] and [OtherSkill<gemlevel={12}>|{3}]', 1, 2],
  ]) {
    assert.equal(context.countGGGVarTag(text), vars, text);
    assert.equal(editor.computeTextStats(text).vars, vars, text);
    assert.equal(editor.computeTextStats(text).kw, keywords, text);
    assert.equal(editor.extractGggVarIdentityTags(text).length, vars, text);
  }
  const keyword = '[BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry]';
  for (const [english, translation] of [
    [`{0} ${keyword}`, keyword],
    [keyword, `${keyword} {0}`],
    ['[BattlemagesCry<gemlevel={0}>|Level {2} skill]', '[BattlemagesCry<gemlevel={0}>|Skill]'],
    ['[BattlemagesCry<gemlevel={0}>|Skill]', '[BattlemagesCry<gemlevel={0}>|Level {2} skill]'],
  ]) {
    assert.equal(variableErrors(editor, english, translation).length, 1, `${english} -> ${translation}`);
  }
});

test('reported Battlemage\'s Cry translation saves without a variable count confirmation', async () => {
  const { editor, alerts, confirmations } = loadEditor();
  const english = 'Grants Level {0} [BattlemagesCry<gemlevel={0}>|Battlemage\'s Cry] Skill';
  const translation = 'ได้รับสกิล [BattlemagesCry<gemlevel={0}>|คำรามนักรบเวท (Battlemage\'s Cry)] เลเวล {0}';
  const desc = fixtureDescription('battlemages-cry', english, '[BattlemagesCry<gemlevel={0}>|เดิม] {0}');
  editor.descs = [desc];
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [...desc.translations.Thai];
  editor.editorBlocks = [{ english, translation }];
  assert.equal(editor.computeTextStats(english).vars, 1);
  assert.equal(editor.computeTextStats(translation).vars, 1);
  assert.equal(await editor.editorSave(), true);
  assert.equal(desc.translations.Thai[0], translation);
  assert.equal(editor.localDescs.descs[0].translations.Thai[0], translation);
  assert.deepEqual(alerts, []);
  assert.deepEqual(confirmations, []);
});

test('keyword IDs are excluded from variable counts while ordinary and display variables remain counted', () => {
  const { editor, context } = loadEditor();
  for (const [text, vars, keywords] of [
    ['[TentacleSmash::{1}|Tentacle Whip]', 0, 1],
    ['{2}% chance to use [TentacleSmash::{1}|Tentacle Whip]', 1, 1],
    ['[TentacleSmash::{12}|Tentacle Whip {2}%]', 1, 1],
    ['[TentacleSmash::{12}]', 0, 1],
    ['[TentacleSmash::{1}] and [OtherSkill::{12}|{3}]', 1, 2],
  ]) {
    assert.equal(context.countGGGVarTag(text), vars, text);
    assert.equal(editor.computeTextStats(text).vars, vars, text);
    assert.equal(editor.computeTextStats(text).kw, keywords, text);
    assert.equal(editor.extractGggVarIdentityTags(text).length, vars, text);
  }
});

test('excluding keyword IDs preserves exact external and display variable offsets and formatting', () => {
  const { editor, context } = loadEditor();
  const text = 'Start [TentacleSmash::{12}|Whip {4}%] +{2:d}% and -{3:+d}';
  const expected = ['{4}%', '+{2:d}%', '-{3:+d}'].map(full => ({
    full, start: text.indexOf(full), end: text.indexOf(full) + full.length,
  }));
  assert.deepEqual(Array.from(context.extractGGGVarTags(text), tag => ({ ...tag })), expected);
  const offset = 37;
  assert.deepEqual(Array.from(editor.extractGggVarIdentityTags(text, offset), tag => ({ ...tag })),
    expected.map((tag, index) => ({
      ...tag, key: ['{4}%', '{2:d}%', '{3:+d}'][index], start: tag.start + offset, end: tag.end + offset,
    })));

  const english = 'EN [TentacleSmash::{12}|Whip] +{2:d}% and -{3:+d}';
  const translation = 'TH [TentacleSmash::{12}|Whip] +{2:d}% and -{3:+d}%';
  const errors = variableErrors(editor, english, translation);
  assert.equal(errors.length, 1);
  assert.equal(translation.slice(errors[0].start, errors[0].end), '-{3:+d}%');
  assert.match(errors[0].message, /\{3:\+d\}%/);
  assert.doesNotMatch(errors[0].message, /\{12\}/);

  const display = '[TentacleSmash::{12}|ความเสียหาย {2}]';
  const displayErrors = variableErrors(editor, '[TentacleSmash::{12}|Damage {2}%]', display);
  assert.equal(displayErrors.length, 1);
  assert.equal(display.slice(displayErrors[0].start, displayErrors[0].end), '{2}');
});

test('keyword ID braces cannot substitute for missing ordinary variables or hide extra variables', () => {
  const { editor } = loadEditor();
  const keyword = '[TentacleSmash::{1}|Tentacle Whip]';
  for (const [english, translation] of [
    [`{1} ${keyword}`, keyword],
    [keyword, `${keyword} {1}`],
    ['[TentacleSmash::{1}|Damage {2}]', '[TentacleSmash::{1}|Damage]'],
    ['[TentacleSmash::{1}|Damage]', '[TentacleSmash::{1}|Damage {2}]'],
  ]) {
    const errors = variableErrors(editor, english, translation);
    assert.equal(errors.length, 1, `${english} -> ${translation}`);
    assert.equal(errors[0].level, 'error');
  }
});

test('autocomplete, preview and generated Regex preserve the complete numeric keyword ID', async () => {
  const { editor, context } = loadEditor();
  for (const index of [1, 12]) {
    const keyword = `[TentacleSmash::{${index}}|Tentacle Whip]`;
    const english = `Trigger ${keyword}`;
    const pack = await editor.prepareEditorDictionaryMatches([{ english }]);
    assert.equal(editor.adoptEditorDictionaryMatchPack(pack), true);
    const { HLs } = editor.buildEnglishHLter(english);
    assert.equal(HLs.length, 1);
    assert.equal(HLs[0].isKeywordPopup, true);
    assert.equal(HLs[0].tagName, `TentacleSmash::{${index}}`);
    assert.equal(HLs[0].find, keyword);
    editor.editorBlocks = [{ english, translation: '', HLs }];
    const items = editor.buildHlPopupItems(0);
    assert.equal(items.length, 1);
    assert.equal(items[0].value, keyword);
    assert.equal(items[0].kwTagName, `TentacleSmash::{${index}}`);
    assert.equal(items.some(item => item.value === `{${index}}`), false);
    assert.deepEqual(Array.from(editor.buildGamePreviewSegments(english).keysOrder), []);
    assert.deepEqual(Array.from(editor.buildGamePreviewSegments(`[TentacleSmash::{${index}}]`).keysOrder), []);
    assert.deepEqual(Array.from(editor.buildGamePreviewSegments(`{2}% ${keyword}`).keysOrder), ['2']);
    const generated = context.regexEngineCreate(english, []);
    assert.equal(generated.find, 'Trigger (.+)');
    assert.equal(generated.replace, 'Trigger $1');
    const lookedUp = context.regexEngineLookup(english, [generated]);
    assert.equal(lookedUp.failed, false);
    assert.equal(lookedUp.replace, `Trigger [TentacleSmash::{${index}}|🔖]`);
    assert.deepEqual(Array.from(lookedUp.words), ['Tentacle Whip']);
  }
});

test('editorSave accepts numeric keyword IDs without a variable count confirmation', async () => {
  for (const index of [1, 12]) {
    const { editor, alerts, confirmations } = loadEditor();
    const english = `Trigger [TentacleSmash::{${index}}|Tentacle Whip]`;
    const translation = `ทริกเกอร์ [TentacleSmash::{${index}}|หนวดอสูร]`;
    const desc = fixtureDescription(`keyword-${index}`, english, `[TentacleSmash::{${index}}|เดิม]`);
    editor.descs = [desc];
    editor.editorCurrentEditingDesc = desc;
    editor.editorVisible = true;
    editor.editorOriginalTranslations = [...desc.translations.Thai];
    editor.editorBlocks = [{ english, translation }];
    assert.equal(editor.computeTextStats(english).vars, 0);
    assert.equal(editor.computeTextStats(translation).vars, 0);
    assert.equal(await editor.editorSave(), true);
    assert.equal(desc.translations.Thai[0], translation);
    assert.equal(editor.localDescs.descs[0].translations.Thai[0], translation);
    assert.deepEqual(alerts, []);
    assert.deepEqual(confirmations, []);
  }
});

test('reported two-entry Tentacle Whip translation saves and retains unrelated scan errors', async () => {
  const { editor, alerts, confirmations } = loadEditor();
  const english = [
    '{0}% chance to Trigger Level 20 [TentacleSmash::{0}|Tentacle Whip] on Kill',
    'Trigger Level 20 [TentacleSmash::{0}|Tentacle Whip] on Kill',
  ];
  const translation = [
    'มีโอกาสทริกเกอร์ [TentacleSmash::{0}|หนวดอสูรร่ายฟาด (Tentacle Whip)] เลเวล 20 {0}% เมื่อสังหาร',
    'ทริกเกอร์ [TentacleSmash::{0}|หนวดอสูรร่ายฟาด (Tentacle Whip)] เลเวล 20 เมื่อสังหาร',
  ];
  assert.deepEqual(english.map(text => editor.computeTextStats(text).vars), [1, 0]);
  assert.deepEqual(translation.map(text => editor.computeTextStats(text).vars), [1, 0]);
  const desc = fixtureDescription('tentacle-whip', english[0], '[TentacleSmash::{0}|เดิม] {0}%');
  desc.translations.English = english;
  desc.translations.Thai.push('[TentacleSmash::{0}|เดิม]');
  const unrelated = fixtureDescription('nested', '[Fire]', '[Fire [Cold]]');
  editor.descs = [desc, unrelated];
  await editor.scanAllDiagnostics();
  const unrelatedResult = editor.diagnosticScanResults[unrelated.filepath];
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [...desc.translations.Thai];
  editor.editorBlocks = english.map((source, index) => ({ english: source, translation: translation[index] }));
  let persisted = 0;
  const persist = editor.persistTranslationBatch;
  editor.persistTranslationBatch = async (...args) => { persisted++; return persist.call(editor, ...args); };

  assert.equal(await editor.editorSave(), true);
  assert.deepEqual(Array.from(desc.translations.Thai), translation);
  assert.deepEqual(Array.from(editor.localDescs.descs.find(row => row.filepath === desc.filepath).translations.Thai), translation);
  assert.equal(persisted, 1);
  assert.equal(editor.editorVisible, false);
  assert.deepEqual(alerts, []);
  assert.deepEqual(confirmations, []);
  assert.equal(editor.diagnosticScanResults[desc.filepath].errorCount, 0);
  assert.equal(editor.diagnosticScanResults[unrelated.filepath], unrelatedResult);
  assert.equal(editor.diagnosticScanCompleted, true);
  assert.equal(editor.diagnosticScanErrorFileCount, 1);
});

test('editorSave still blocks genuine nested tags after a numeric keyword ID suffix', async () => {
  const { editor, alerts } = loadEditor();
  const english = '[TentacleSmash::{0}|Tentacle Whip]';
  const original = '[TentacleSmash::{0}|หนวดอสูร]';
  const desc = fixtureDescription('nested-save', english, original);
  editor.descs = [desc];
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [original];
  editor.editorBlocks = [{ english, translation: '[TentacleSmash::{0}|[Cold]]' }];
  editor.persistTranslationBatch = async () => assert.fail('Invalid nesting must not be persisted.');
  assert.equal(await editor.editorSave(), false);
  assert.equal(desc.translations.Thai[0], original);
  assert.equal(editor.editorVisible, true);
  assert.match(alerts[0], /Nested tag/);
});

test('missing and extra percentage suffixes are errors with readable expected and actual tags', () => {
  const { editor } = loadEditor();
  for (const [english, translation] of [['Damage {1}%', 'ความเสียหาย {1}'], ['Damage {1}', 'ความเสียหาย {1}%']]) {
    const errors = variableErrors(editor, english, translation);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].level, 'error');
    assert.match(errors[0].message, /\{1\}%/);
    assert.match(errors[0].message, /\{1\}(?!%)/);
    assert.equal(translation.slice(errors[0].start, errors[0].end), translation.match(/\{1\}%?/)[0]);
  }
});

test('percentage suffixes belong to each variable even when total percentage count matches', () => {
  const { editor } = loadEditor();
  assert.equal(variableErrors(editor, 'Damage {1}% for {2}', 'ความเสียหาย {1} เป็นเวลา {2}%').length, 1);
  assert.equal(variableErrors(editor, '{1}% and {1}', '{1}% และ {1}%').length, 1);
});

test('valid reordered and repeated variable occurrences retain their suffixes', () => {
  const { editor } = loadEditor();
  for (const [english, translation] of [
    ['{1}% damage for {2}', '{2} เป็นเวลา ความเสียหาย {1}%'],
    ['{1}% and {1} and {1}%', '{1}% และ {1}% และ {1}'],
    ['{1}% damage\nfor {2}', '{2} เป็นเวลา\nความเสียหาย {1}%'],
    ['{1:+d}% damage', '+{1:+d}% ความเสียหาย'],
  ]) {
    assert.equal(variableErrors(editor, english, translation).length, 0, `${english} -> ${translation}`);
  }
});

test('multiline and keyword display text also compare percentage suffixes', () => {
  const { editor } = loadEditor();
  for (const [english, translation] of [
    ['Damage {1}%\nDuration {2}', 'ความเสียหาย {1}\nระยะเวลา {2}'],
    ['[Damage|{1}% damage]', '[Damage|ความเสียหาย {1}]'],
    ['<white>{{Damage {1}%}}', '<white>{{ความเสียหาย {1}}}'],
  ]) {
    assert.equal(variableErrors(editor, english, translation).length, 1);
  }
});

test('scan checks table columns independently and decodes escaped multiline entries', () => {
  const { editor } = loadEditor();
  const table = fixtureDescription('table', '{1}%@{1}', '{1}@{1}%');
  const multiline = fixtureDescription('multiline', 'Damage {1}%\\nDuration {2}', 'ความเสียหาย {1}\\nระยะเวลา {2}');
  assert.equal(editor.analyzeDescDiagnostics(table).errorCount, 2, 'Moving the suffix across columns must not cancel out.');
  assert.equal(editor.analyzeDescDiagnostics(multiline).errorCount, 1);
});

test('full diagnostic scan records suffix errors and clears them after correction', async () => {
  const { editor, alerts } = loadEditor();
  editor.descs = [
    fixtureDescription('missing', 'Damage {1}%', 'ความเสียหาย {1}'),
    fixtureDescription('extra', 'Duration {1}', 'ระยะเวลา {1}%'),
    fixtureDescription('table', '{1}%@{1}', '{1}@{1}%'),
    ...Array.from({ length: 23 }, (_, index) => fixtureDescription(`valid-${index}`, `Damage ${index}: {1}%`, `ความเสียหาย ${index}: {1}%`)),
  ];
  await editor.scanAllDiagnostics();
  assert.equal(editor.diagnosticScanCompleted, true);
  assert.equal(editor.diagnosticScanRunning, false);
  assert.equal(editor.diagnosticScanProcessed, 26, 'The scan must finish after its asynchronous batch boundary.');
  assert.equal(editor.diagnosticScanErrorFileCount, 3);
  assert.equal(editor.diagnosticScanResults['test/table.txt'].errorCount, 2);
  assert.equal(editor.diagnosticScanResults['test/valid-0.txt'].hasDiagnosticError, false);
  assert.deepEqual(alerts, []);

  editor.descs[0].translations.Thai[0] += '%';
  editor.descs[1].translations.Thai[0] = 'ระยะเวลา {1}';
  editor.descs[2].translations.Thai[0] = '{1}%@{1}';
  await editor.scanAllDiagnostics();
  assert.equal(editor.diagnosticScanErrorFileCount, 0);
  assert.equal(Object.values(editor.diagnosticScanResults).some(result => result.hasDiagnosticError), false);
});

test('extra percentage is included in the diagnostic highlight and disappears after correction', () => {
  const { editor } = loadEditor();
  const block = { english: 'Damage {1}', translation: 'ความเสียหาย {1}%' };
  editor.refreshTranslationDiagnostics(block);
  assert.equal(block.diagnosticErrorCount, 1);
  const error = block.translationDiagnostics.find(diagnostic => diagnostic.code === 'variable-tag-identity-mismatch');
  assert.equal(block.translation.slice(error.start, error.end), '{1}%');
  assert.match(editor.buildTagHLter(block.translation, block.translationDiagnostics), /<span[^>]*class="[^"]*diagError[^>]*>\{1\}%<\/span>/);
  block.translation = 'ความเสียหาย {1}';
  editor.refreshTranslationDiagnostics(block);
  assert.equal(block.diagnosticErrorCount, 0);
  assert.doesNotMatch(editor.buildTagHLter(block.translation, block.translationDiagnostics), /diagError/);
});

test('editorSave blocks a suffix mismatch and refreshes the retained scan after a valid save', async () => {
  const { editor, alerts, confirmations } = loadEditor();
  const desc = fixtureDescription('save', 'Damage {1}%', 'ความเสียหายเดิม {1}');
  editor.descs = [desc];
  await editor.scanAllDiagnostics();
  editor.editorCurrentEditingDesc = desc;
  editor.editorVisible = true;
  editor.editorOriginalTranslations = [desc.translations.Thai[0]];
  editor.editorBlocks = [{ english: desc.translations.English[0], translation: 'ความเสียหายใหม่ {1}' }];
  let persisted = 0;
  // Persistence is outside this test; exercise the real save validation and model updates.
  const persist = editor.persistTranslationBatch;
  editor.persistTranslationBatch = async (...args) => { persisted++; return persist.call(editor, ...args); };
  assert.equal(await editor.editorSave(), false);
  assert.equal(desc.translations.Thai[0], 'ความเสียหายเดิม {1}');
  assert.equal(persisted, 0);
  assert.equal(editor.editorVisible, true);
  assert.match(alerts[0], /Translation errors found/);
  assert.match(alerts[0], /\{1\}%/);
  assert.deepEqual(confirmations, [], 'An error must not offer a save-anyway confirmation.');

  editor.editorBlocks[0].translation += '%';
  assert.equal(await editor.editorSave(), true);
  assert.equal(desc.translations.Thai[0], 'ความเสียหายใหม่ {1}%');
  assert.equal(editor.localDescs.descs[0].translations.Thai[0], 'ความเสียหายใหม่ {1}%');
  assert.equal(persisted, 1);
  assert.equal(editor.editorVisible, false);
  assert.equal(editor.editorBlocks[0].diagnosticErrorCount, 0);
  assert.equal(editor.diagnosticScanCompleted, true);
  const result = editor.diagnosticScanResults[desc.filepath];
  assert.equal(result.errorCount, 0);
  assert.equal(result.warningCount, 0);
  assert.deepEqual(Array.from(result.diagnostics), []);
  assert.equal(result.hasDiagnosticError, false);
  assert.equal(result.hasDiagnosticWarning, false);
  assert.equal(editor.diagnosticScanErrorFileCount, 0);
  assert.equal(editor.diagnosticScanWarningFileCount, 0);
  assert.deepEqual(confirmations, []);
});

test('preview value identity still shares the same variable across percentage formatting', () => {
  const { editor } = loadEditor();
  const preview = editor.buildGamePreviewSegments('{1} and {1}%');
  assert.deepEqual(Array.from(preview.keysOrder), ['1']);
  const variables = Array.from(preview.segments).filter(segment => segment.type === 'var');
  assert.deepEqual(variables.map(segment => segment.key), ['1', '1']);
  assert.deepEqual(variables.map(segment => segment.trailingPercent), [false, true]);
  editor.mergePreviewGggVars(preview.keysOrder);
  assert.deepEqual(Object.keys(editor.previewGggVars), ['1']);
});

test('ClientText uses shared variables and keyword display while rendering escaped newlines', () => {
  const {editor}=loadEditor(),raw='@CharacterName literal\\n actual\n{} {d} +{0:+d}% {2:0.1f} [Skill::{7}|Deal {0}% damage]';
  const preview=editor.buildGamePreviewSegments(raw,{contentMode:'clienttext'});
  assert.deepEqual(Array.from(preview.keysOrder),['','d','0:+d','2:0.1f','0']);
  assert.equal(preview.segments.filter(segment=>segment.type==='rightAlign').length,0);
  assert.equal(preview.segments.filter(segment=>segment.type==='break').length,2);
  assert.equal(preview.segments[0].text,'@CharacterName literal');
  assert.equal(preview.segments[2].text,' actual');
  assert.equal(preview.segments.find(segment=>segment.key==='0:+d').prefix,'+');
  assert.equal(preview.segments.find(segment=>segment.key==='0:+d').trailingPercent,true);
  editor.ctActive=true;editor.ctPreviewGggVars={'0':'37'};
  const keyword=preview.segments.find(segment=>segment.type==='kw');
  assert.equal(editor.gamePreviewKeywordText(keyword),'Deal 37% damage');
  assert.equal(keyword.full,'[Skill::{7}|Deal {0}% damage]');
  assert.ok(!preview.keysOrder.includes('7'),'keyword identity metadata is not a display variable');
  assert.equal(raw,'@CharacterName literal\\n actual\n{} {d} +{0:+d}% {2:0.1f} [Skill::{7}|Deal {0}% damage]');
});

test('ClientText previews render the four exact audio markers with their explanations', () => {
  const { editor, context } = loadEditor(), state = context.window.ClientTextState;
  const markers = ['[NOAUDIO]', '[NO AUDIO]', '[OLD AUDIO]', '[AUDIOTEST]'];
  for (const marker of markers) {
    for (const raw of [marker, `<italic>{<bold>{${marker}}}`]) {
      const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
      assert.deepEqual(Array.from(preview.keysOrder), [], raw);
      assert.equal(preview.segments.length, 1, raw);
      const segment = preview.segments[0];
      assert.equal(segment.type, 'audio', raw);
      assert.equal(segment.full, marker, raw);
      assert.equal(segment.tooltip, state.audioMarkerTooltip(marker), raw);
      assert.ok(segment.tooltip.includes(marker), 'The explanation identifies the exact original marker.');
      assert.match(segment.tooltip, /audio/i, marker);
      assert.match(segment.tooltip, /translation/i, 'The explanation tells translators what the marker means for their text.');
    }
  }
  assert.equal(new Set(markers.map(marker => state.audioMarkerTooltip(marker))).size, markers.length,
    'The tooltip identifies each distinct marker.');
});

test('ClientText audio preview icons preserve neighboring text, variables, line breaks and raw offsets', () => {
  const { editor, context } = loadEditor(), state = context.window.ClientTextState;
  const raw = '🦁 [NOAUDIO]{0}%\\n<italic>{[NO AUDIO] Dialogue {1}}\r\n'
    + '<bold>{[OLD AUDIO]} [Power|Power {2}] [AUDIOTEST] @{3}';
  const before = state.tokenize(raw).map(token => ({ ...token }));
  const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
  assert.deepEqual(Array.from(preview.keysOrder), ['0', '1', '2', '3']);
  assert.equal(preview.segments.filter(segment => segment.type === 'break').length, 2,
    'Escaped LF and raw CRLF remain distinct displayed line breaks.');
  assert.deepEqual(Array.from(preview.segments.filter(segment => segment.type === 'audio'), segment => segment.full),
    ['[NOAUDIO]', '[NO AUDIO]', '[OLD AUDIO]', '[AUDIOTEST]']);
  assert.equal(preview.segments.find(segment => segment.type === 'kw').full, '[Power|Power {2}]');
  assert.equal(preview.segments.find(segment => segment.key === '0').trailingPercent, true);
  assert.equal(preview.segments.find(segment => segment.key === '3').prefix, '@');
  assert.equal(preview.segments.find(segment => segment.text === ' Dialogue ').decorStyle.fontStyle, 'italic');
  assert.deepEqual(state.tokenize(raw).map(token => ({ ...token })), before, 'Rendering does not change raw token ranges.');
  for (const token of before) assert.equal(raw.slice(token.start, token.end), token.full);
  assert.equal(before.find(token => token.full === '[NOAUDIO]').start, 3, 'Offsets retain UTF-16 surrogate pairs.');
  assert.equal(before.find(token => token.full === '@{3}').start, raw.indexOf('@{3}'));
});

test('audio preview recognition is exact and does not change StatDescription rendering', () => {
  const { editor, context } = loadEditor(), state = context.window.ClientTextState;
  for (const raw of ['[noaudio]', '[audiotest]', '[AUDIOFUTURE]', '[OLD AUDIO EXTRA]',
    '[NOAUDIO|Visible]', '[AUDIOTEST|Display]', '<<[NOAUDIO]>>', '[Skill|[AUDIOTEST]]']) {
    const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
    assert.equal(preview.segments.some(segment => segment.type === 'audio'), false, raw);
    assert.equal(state.audioMarkerTooltip(raw), '', raw);
  }
  for (const marker of ['[NOAUDIO]', '[NO AUDIO]', '[OLD AUDIO]', '[AUDIOTEST]']) {
    const preview = editor.buildGamePreviewSegments(marker);
    assert.equal(preview.segments.length, 1, marker);
    assert.equal(preview.segments[0].type, 'kw', 'StatDescription keeps its original keyword renderer.');
    assert.equal(preview.segments[0].full, marker);
  }
  for (const raw of ['[NOAUDIO|Visible]', '[AUDIOTEST|Display]']) {
    const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
    assert.equal(preview.segments[0].type, 'kw', 'Pipe syntax remains an ordinary keyword reference.');
    assert.equal(preview.segments[0].full, raw);
  }
});

test('ClientText possessive controls select balanced branches with styles, variables and nested controls', () => {
  const { editor } = loadEditor();
  const raw='<b>{<if:possessive>{<fg:rgb(12,34,56)>{Yüce Küresi {1}}}<else>{Yüce Küre {0}}}';
  for (const possessive of [false,true]) {
    const preview=editor.buildGamePreviewSegments(raw,{contentMode:'clienttext',possessive});
    assert.deepEqual(Array.from(preview.keysOrder),[possessive?'1':'0']);
    assert.equal(preview.segments[0].text,possessive?'Yüce Küresi ':'Yüce Küre ');
    assert.ok(preview.segments.every(segment=>segment.decorStyle.fontWeight==='bold'));
    if(possessive)assert.ok(preview.segments.every(segment=>segment.decorStyle.color==='rgb(12, 34, 56)'));
    const nested=editor.buildGamePreviewSegments('<if:possessive>{<if:possessive>{Kılıcı}<else>{wrong}}<else>{Kılıç}',{contentMode:'clienttext',possessive});
    assert.equal(nested.segments.map(segment=>segment.text).join(''),possessive?'Kılıcı':'Kılıç');
  }
  assert.deepEqual(Array.from(editor.buildGamePreviewSegments('<if:possessive>{Hidden}',{contentMode:'clienttext',possessive:false}).segments),[]);
  for(const options of [{},{contentMode:'clienttext'}]){
    const raw='<if:possessive>{Kılıcı}<else>{Kılıç}';
    assert.equal(editor.buildGamePreviewSegments(raw,options).segments.map(segment=>segment.text).join(''),raw);
  }
  for(const raw of ['<if:other>{yes}<else>{no}','<if:possessive>{unclosed','<if:possessive>{yes}<else>{unclosed']){
    assert.equal(editor.buildGamePreviewSegments(raw,{contentMode:'clienttext',possessive:true}).segments.map(segment=>segment.text).join(''),raw);
  }
});

function turkishPreview(source='Sword',normal='Kılıç',possessive='Kılıcı') {
  const h=loadEditor(),{editor}=h;
  const fields=['Normal Translation','Possessive Translation'].map((form,index)=>({id:JSON.stringify(['Display Name',form]),name:'Display Name',kind:'form',group:'Display Name',form,source,target:index?possessive:normal}));
  const unit={id:'turkish-item',fields};
  editor.ctActive=true;editor.ctWorkspace={scope:{language:'Turkish'}};editor.ctSelection=unit.id;
  editor._ctUnitIndex=new Map([[unit.id,unit]]);editor.ctValues=Object.fromEntries(fields.map(field=>[field.id,field.target]));
  return {...h,unit,fields,texts:()=>Array.from(editor.gamePreviewTargetRows,row=>row.segments.map(segment=>segment.text || `{${segment.key}}`).join(''))};
}

test('Turkish item preview renders both team examples in normal, prefix and suffix-prefix-possessive order', () => {
  const {editor,texts,fields}=turkishPreview();
  assert.deepEqual(texts(),['Kılıç','Dayanıklı Kılıç','Alev Dayanıklı Kılıcı']);
  editor.ctFocusedField=fields[1].id;
  assert.deepEqual(texts(),['Kılıç','Dayanıklı Kılıç','Alev Dayanıklı Kılıcı'],'field focus cannot substitute possessive into the normal variants');
  editor.ctValues[fields[0].id]='Zümrüt';editor.ctValues[fields[1].id]='Zümrütü';editor.ctSetPreviewAffixExample('emerald');
  assert.deepEqual(texts(),['Zümrüt','Korkusuz Zümrüt','Ölümsüzlük Korkusuz Zümrütü']);
  editor.ctPreviewAffixes.prefix='Custom';editor.ctPreviewAffixes.suffix='Other';
  assert.equal(texts()[2],'Other Custom Zümrütü');
});

test('blank possessive preview falls back without changing the draft, baseline or literal named-form values', () => {
  const {editor,texts,unit,fields}=turkishPreview('Exalted Orb','Yüce Küresi',' \t ');
  const before=JSON.stringify({unit,values:editor.ctValues});
  assert.deepEqual(texts(),['Yüce Küresi','Dayanıklı Yüce Küresi','Alev Dayanıklı Yüce Küresi']);
  assert.equal(JSON.stringify({unit,values:editor.ctValues}),before);assert.equal(editor.ctDraftDirty,false);
  editor.ctValues[fields[1].id]='NONEXISTENT';assert.equal(texts()[2],'Alev Dayanıklı NONEXISTENT');
});

test('Turkish inline possessive controls and variables in every variant use the shared parameter inputs', () => {
  const {editor,fields,texts}=turkishPreview('Sword {0}','<if:possessive>{Kılıcı {1}}<else>{Kılıç {0}}','');
  assert.deepEqual(texts(),['Kılıç {0}','Dayanıklı Kılıç {0}','Alev Dayanıklı Kılıcı {1}']);
  assert.deepEqual(Array.from(editor.ctPreviewKeys),['0','1']);
  editor.hideSourceInPreviewPanel=true;assert.deepEqual(Array.from(editor.gamePreviewVarKeyList),['0','1']);
  editor.ctPreviewAffixes.prefix='Dayanıklı {2}';editor.ctPreviewAffixes.suffix='Alev {3}';
  assert.deepEqual(Array.from(editor.gamePreviewVarKeyList),['0','2','3','1']);
  editor.ctPreviewAffixes.prefix='';editor.ctPreviewAffixes.suffix='';assert.equal(texts()[2],'Kılıç {0}','without a suffix the base returns to Normal');
  const field={...fields[0],id:'text',kind:'text',form:null};editor.ctCurrentUnit.fields=[field];editor.ctValues={text:fields[0].target};editor.ctFocusedField='text';
  assert.equal(editor.gamePreviewTargetRows.length,3,'Turkish controls also work in a plain text column');
});

test('possessive preview is limited to Turkish named forms and the exact supported control', () => {
  const {editor,fields}=turkishPreview();
  editor.ctWorkspace.scope.language='French';assert.equal(editor.gamePreviewTargetRows.length,1);
  assert.equal(editor.gamePreviewDisplayTarget[0].text,'Kılıç');
  editor.ctWorkspace.scope.language='Turkish';editor.ctCurrentUnit.fields=[{...fields[0],id:'text',kind:'text',form:null}];editor.ctValues={text:'Ordinary text'};
  assert.equal(editor.gamePreviewTargetRows.length,1);
  editor.ctActive=false;assert.equal(editor.gamePreviewTargetRows.length,1);
});

test('ClientText preview balances formatting wrappers and preserves unsupported syntax safely',()=>{
  const {editor}=loadEditor();
  const preview=editor.buildGamePreviewSegments('<unique>{{{0}}} <smaller>{Small {1}} <fg:rgb(255,0,0)>{<glow:rgb(227,125,1)>{Nested {2}}} <<xbox_button_a>> <unknown>{literal}',{contentMode:'clienttext'});
  assert.deepEqual(Array.from(preview.keysOrder),['0','1','2']);
  assert.equal(preview.segments.find(segment=>segment.key==='0').decorTag,'unique');
  assert.equal(preview.segments.find(segment=>segment.key==='1').decorTag,'smaller');
  assert.equal(preview.segments.find(segment=>segment.key==='2').decorTag,'glow');
  assert.ok(preview.segments.some(segment=>segment.text?.includes('<<xbox_button_a>> <unknown>{literal}')));
  const incomplete=editor.buildGamePreviewSegments('<smaller>{incomplete',{contentMode:'clienttext'});
  assert.equal(incomplete.segments[0].text,'<smaller>{incomplete');
});

test('both previews compose nested typography and colors on text and variables', () => {
  const { editor } = loadEditor();
  const style = { fontStyle: 'italic', fontWeight: 'bold', textDecorationLine: 'underline', color: 'rgb(12, 34, 56)' };
  for (const contentMode of ['statdescription', 'clienttext']) {
    const wrap = (tag, text) => contentMode === 'clienttext' ? `<${tag}>{${text}}` : `<${tag}>{{${text}}}`;
    const raw = wrap('i', wrap('bold', wrap('underline', wrap('rgb(12,34,56)', 'Styled {0}%')))) + ' plain';
    const preview = editor.buildGamePreviewSegments(raw, { contentMode });
    assert.deepEqual(Array.from(preview.keysOrder), ['0'], contentMode);
    for (const segment of preview.segments.filter(segment => segment.text === 'Styled ' || segment.type === 'var')) {
      assert.deepEqual({ ...segment.decorStyle }, style, contentMode);
      assert.equal(segment.decorTag, 'rgb');
    }
    const plain = preview.segments.find(segment => segment.text === ' plain');
    assert.ok(plain && !plain.decorStyle?.fontStyle && !plain.decorStyle?.color, 'styles end at their closing braces');
    assert.equal(preview.segments.find(segment => segment.type === 'var').trailingPercent, true);
  }
  for (const tag of ['i', 'italic']) {
    const preview = editor.buildGamePreviewSegments(`<${tag}>{{Word}}`);
    assert.equal(preview.segments[0].text, 'Word');
    assert.equal(preview.segments[0].decorStyle.fontStyle, 'italic');
  }
});

test('double wrappers preserve first-position variables and nested SD keyword identity', () => {
  const { editor } = loadEditor();
  for (const contentMode of ['statdescription', 'clienttext']) {
    const raw = '<enchanted>{{{0}% [Skill::{7}|<i>{{Strike {1}}}]}}';
    const preview = editor.buildGamePreviewSegments(raw, { contentMode });
    assert.deepEqual(Array.from(preview.keysOrder), ['0', '1']);
    const variable = preview.segments.find(segment => segment.type === 'var');
    assert.equal(variable.key, '0');
    assert.equal(variable.decorStyle.color, '#c8f7ff');
    const keyword = preview.segments.find(segment => segment.type === 'kw');
    assert.equal(keyword.full, '[Skill::{7}|<i>{{Strike {1}}}]');
    assert.ok(!preview.keysOrder.includes('7'), 'identity metadata is never a display variable');
    for (const part of keyword.parts) {
      assert.equal(part.decorStyle.fontStyle, 'italic');
      assert.equal(part.decorStyle.color, '#c8f7ff');
    }
    editor.ctActive = contentMode === 'clienttext';
    editor.previewGggVars = { '1': '23' }; editor.ctPreviewGggVars = { '1': '23' };
    assert.equal(editor.gamePreviewKeywordText(keyword), 'Strike 23');
  }
});

test('known palette styles compose with typography and inner color takes precedence', () => {
  const { editor } = loadEditor();
  const preview = editor.buildGamePreviewSegments('<fg:rgb(12,34,56)>{<italic>{<unique>{{Unique {0}}}}}', { contentMode: 'clienttext' });
  const variable = preview.segments.find(segment => segment.type === 'var');
  assert.equal(variable.decorStyle.color, '#af6025');
  assert.equal(variable.decorStyle.fontStyle, 'italic');
  assert.equal(variable.decorTag, 'unique');
});

test('ClientText distinguishes a single wrapper around a variable from double delimiters', () => {
  const { editor } = loadEditor();
  for (const raw of ['<i>{{0}}', '<italic>{{Text {0}}}', '<rgb(12,34,56)>{{{0}}}']) {
    const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
    assert.deepEqual(Array.from(preview.keysOrder), ['0'], raw);
    assert.equal(preview.segments.filter(segment => segment.type === 'var').length, 1, raw);
    assert.ok(preview.segments.filter(segment => segment.type === 'text').every(segment => !/[{}]/.test(segment.text)), raw);
  }
  const nested = editor.buildGamePreviewSegments('<i>{Outer <b>{Inner} outer}', { contentMode: 'clienttext' });
  assert.equal(nested.segments.find(segment => segment.text === 'Inner').decorStyle.fontWeight, 'bold');
  const restored = nested.segments.find(segment => segment.text === ' outer');
  assert.equal(restored.decorStyle.fontStyle, 'italic');
  assert.ok(!restored.decorStyle.fontWeight, 'closing the inner wrapper restores the outer typography');
});

test('SD table delimiters before variables stay separate while ClientText keeps the @ prefix', () => {
  const { editor } = loadEditor();
  for (const raw of ['A@{0}', '<i>{{Limit@{0}}}']) {
    const preview = editor.buildGamePreviewSegments(raw);
    assert.deepEqual(Array.from(preview.segments, segment => segment.type), ['text', 'rightAlign', 'var'], raw);
    const variable = preview.segments.at(-1);
    assert.equal(variable.full, '{0}', raw); assert.equal(variable.prefix, '', raw);
    if (raw.startsWith('<i>')) {
      assert.equal(preview.segments[0].decorStyle.fontStyle, 'italic');
      assert.equal(variable.decorStyle.fontStyle, 'italic');
    }
  }
  const client = editor.buildGamePreviewSegments('A@{0}', { contentMode: 'clienttext' });
  assert.deepEqual(Array.from(client.segments, segment => segment.type), ['text', 'var']);
  assert.equal(client.segments[1].full, '@{0}'); assert.equal(client.segments[1].prefix, '@');
});

test('ClientText single and double wrappers preserve variable ranges and their typography', () => {
  const { editor } = loadEditor();
  for (const [tag, separator, property, value] of [['i', ' to ', 'fontStyle', 'italic'], ['bold', '–', 'fontWeight', 'bold']]) {
    for (const raw of [`<${tag}>{{0}${separator}{1}}`, `<${tag}>{{{0}${separator}{1}}}`]) {
      const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
      assert.deepEqual(Array.from(preview.keysOrder), ['0', '1'], raw);
      assert.equal(preview.segments.map(segment => segment.type === 'var' ? `{${segment.key}}` : segment.text).join(''), `{0}${separator}{1}`, raw);
      assert.ok(preview.segments.every(segment => segment.decorStyle[property] === value), raw);
    }
  }
});

test('ClientText single wrappers retain literal braced words and subsequent variables', () => {
  const { editor } = loadEditor();
  const preview = editor.buildGamePreviewSegments('<i>{{Fire Rune} {0}}', { contentMode: 'clienttext' });
  assert.deepEqual(Array.from(preview.keysOrder), ['0']);
  assert.equal(preview.segments[0].text, '{Fire Rune} ');
  assert.ok(preview.segments.every(segment => segment.decorStyle.fontStyle === 'italic'));
});

test('SD multiline table wrappers retain styling, row order and displayed variable order', () => {
  const { editor } = loadEditor();
  const preview = editor.buildGamePreviewSegments('<i>{{left {0}\nnext {1}@right {2}\nlast}}');
  assert.deepEqual(Array.from(preview.keysOrder), ['0', '2', '1']);
  assert.deepEqual(Array.from(preview.segments, segment => segment.type === 'text' ? segment.text : segment.type === 'var' ? `{${segment.key}}` : segment.type),
    ['left ', '{0}', 'rightAlign', 'right ', '{2}', 'break', 'next ', '{1}', 'rightAlign', 'last']);
  assert.ok(preview.segments.filter(segment => ['text', 'var'].includes(segment.type)).every(segment => segment.decorStyle.fontStyle === 'italic'));
});

test('preview retains consecutive actual LF, CRLF and CR breaks inside styles and keyword labels', () => {
  const { editor } = loadEditor();
  for (const contentMode of ['statdescription', 'clienttext']) for (const newline of ['\n', '\r\n', '\r']) {
    const wrap = (tag, text) => contentMode === 'clienttext' ? `<${tag}>{${text}}` : `<${tag}>{{${text}}}`;
    const raw = wrap('i', wrap('bold', 'Start' + newline.repeat(2) + 'Double' + newline.repeat(3) + 'Triple'))
      + newline + '[Skill|KeyStart' + newline.repeat(2) + 'KeyEnd]';
    const preview = editor.buildGamePreviewSegments(raw, { contentMode });
    assert.deepEqual(Array.from(preview.segments, segment => segment.type === 'text' ? segment.text : segment.type),
      ['Start', 'break', 'break', 'Double', 'break', 'break', 'break', 'Triple', 'break', 'kw'], contentMode + ': ' + JSON.stringify(newline));
    assert.deepEqual(Array.from(preview.segments.at(-1).parts, part => part.type === 'text' ? part.text : part.type),
      ['KeyStart', 'break', 'break', 'KeyEnd']);
    const keywordNewline = contentMode === 'clienttext' ? newline : '\n';
    assert.equal(preview.segments.at(-1).full, '[Skill|KeyStart' + keywordNewline.repeat(2) + 'KeyEnd]', 'ClientText retains raw newline characters; SD normalizes display newlines');
    assert.ok(preview.segments.filter(segment => segment.type === 'text').every(segment => segment.decorStyle.fontStyle === 'italic' && segment.decorStyle.fontWeight === 'bold'));
  }
});

test('ClientText preview renders escaped line breaks across color, nested styles and keyword labels', () => {
  const { editor } = loadEditor();
  const raw = '<red>{Atlas reset.}\\n\\n<white>{Complete maps {0}.}'
    + '\\n<i>{<bold>{Start {1}\\n\\nDouble\\n\\n\\nTriple {2}}}'
    + '\r\n[Skill|KeyStart\\n\\nKeyEnd {3}]\\n\\nTail @{4}';
  const preview = editor.buildGamePreviewSegments(raw, { contentMode: 'clienttext' });
  assert.deepEqual(Array.from(preview.keysOrder), ['0', '1', '2', '3', '4']);
  assert.deepEqual(Array.from(preview.segments, segment => segment.type === 'text' ? segment.text : segment.type === 'var' ? `{${segment.key}}` : segment.type),
    ['Atlas reset.', 'break', 'break', 'Complete maps ', '{0}', '.', 'break', 'Start ', '{1}', 'break', 'break', 'Double',
      'break', 'break', 'break', 'Triple ', '{2}', 'break', 'kw', 'break', 'break', 'Tail ', '{4}']);
  const start = preview.segments.find(segment => segment.text === 'Start ');
  assert.equal(start.decorStyle.fontStyle, 'italic');
  assert.equal(start.decorStyle.fontWeight, 'bold');
  const keyword = preview.segments.find(segment => segment.type === 'kw');
  assert.equal(keyword.full, '[Skill|KeyStart\\n\\nKeyEnd {3}]', 'tooltip retains the original escaped text');
  assert.deepEqual(Array.from(keyword.parts, part => part.type === 'text' ? part.text : part.type),
    ['KeyStart', 'break', 'break', 'KeyEnd ', 'var']);
  assert.equal(preview.segments.at(-1).full, '@{4}');
  assert.equal(preview.segments.at(-1).prefix, '@');
});

test('SD preview keeps empty leading and intermediate rows when arranging table columns', () => {
  const { editor } = loadEditor();
  const preview = editor.buildGamePreviewSegments('\n\nLeft\n\nAfter@\n\nRight\n\nAfter');
  assert.deepEqual(Array.from(preview.segments, segment => segment.type === 'text' ? segment.text : segment.type),
    ['rightAlign', 'break', 'rightAlign', 'break', 'Left', 'rightAlign', 'Right', 'break', 'rightAlign', 'break', 'After', 'rightAlign', 'After']);
});

test('preview leaves unknown, malformed, control and unsafe color syntax visible', () => {
  const { editor } = loadEditor();
  for (const contentMode of ['statdescription', 'clienttext']) {
    for (const raw of ['<unknown>{literal}', '<i>{{incomplete}', '<if:unknown>{dialogue}', '<<itemvisual:CurrencyArmourQuality>>',
      '<rgb(256,0,0)>{invalid}', '<fg:rgb(1,2,3);position:absolute>{unsafe}']) {
      const preview = editor.buildGamePreviewSegments(raw, { contentMode });
      assert.equal(preview.segments.map(segment => segment.text || '').join(''), raw, `${contentMode}: ${raw}`);
      assert.ok(preview.segments.every(segment => !segment.decorStyle?.color), 'untrusted headers cannot create CSS');
    }
  }
});

test('SD preview formatting never changes the raw translation saved or UTF-16 exported', async () => {
  const { editor, alerts, confirmations } = loadEditor();
  const codec = require('../public/statDescCodec.js');
  const wrap = text => `<i>{{<bold>{{<underline>{{<rgb(12,34,56)>{{${text} {0}%}}}}}}}}`;
  const english = wrap('English'), translation = wrap('ไทย');
  assert.equal(editor.analyzeTranslationDiagnostics(translation, english).errorCount, 0);
  const desc = codec.parseText('test/decorations.txt', `description test\n1 damage\n1\n# "${english}"\nlang "Thai"\n1\n# "Original {0}%"`, 'Thai', { strict: true });
  editor.descs = [desc]; editor.editorCurrentEditingDesc = desc; editor.editorVisible = true;
  editor.editorOriginalTranslations = [...desc.translations.Thai]; editor.editorBlocks = [{ english, translation }];
  editor.editorFocusedIndex = 0;
  editor.refreshGamePreview();
  assert.deepEqual({ ...editor.gamePreviewSegments[0].decorStyle }, {
    fontStyle: 'italic', fontWeight: 'bold', textDecorationLine: 'underline', color: 'rgb(12, 34, 56)',
  });
  assert.equal(editor.editorBlocks[0].translation, translation);
  assert.equal(await editor.editorSave(), true);
  const saved = editor.localDescs.descs[0];
  assert.equal(saved.translations.Thai[0], translation);
  const exported = codec.parseText(saved.filepath, codec.decodeUTF16(codec.descEncode(saved)), 'Thai', { strict: true });
  assert.equal(exported.translations.Thai[0], translation);
  assert.equal(exported.translations.English[0], english);
  assert.deepEqual(alerts, []); assert.deepEqual(confirmations, []);
});

test('SD diagnostics balance nested wrappers and color headers without allowing ordinary nested tags', () => {
  const { context } = loadEditor(), analyze = text => context.window.TranslationDiagnostics.analyze(text);
  for (const raw of ['<rgb(12,34,56)>{{Color {0}%}}', '<fg:rgb(12,34,56)>{{<i>{{Color {0}%}}}}',
    '<colour:rare>{{<bold>{{[Skill::{7}|Display {0}%]}}}}']) {
    assert.equal(analyze(raw).errorCount, 0, raw);
    assert.equal(analyze(raw).warningCount, 0, raw);
  }
  for (const raw of ['<i>{single}', '<i>{{missing', '<i>{{<bold>{{Missing outer}}', '<rgb(12,34,56)>{{Color {0}%}']) {
    assert.ok(analyze(raw).diagnostics.some(item => item.code === 'malformed-text-decoration-tag'), raw);
  }
  for (const raw of ['<i>{{{0 {1}}}}', '<i>{{[Fire [Cold]]}}', '<rgb(12,34,56)>{{[Skill{0}|Display]}}']) {
    assert.ok(analyze(raw).diagnostics.some(item => item.code === 'nested-tags'), raw);
  }
  for (const raw of ['<bad{>{{Text}}', '<bad[>{{Text}}', '<bad{0}>{{Text}}', '[Skill<bad{0}>{{Text}}]']) {
    assert.ok(analyze(raw).errorCount > 0, 'malformed header delimiters remain visible to the ordinary scanner: ' + raw);
  }
  assert.ok(analyze('<i>{{Valid}}}').diagnostics.some(item => item.code === 'extra-closing-tag'));
});

test('nested wrappers in keyword display text support variables and exact keyword identities', () => {
  const { editor } = loadEditor();
  const english = '[Skill::{7}|<i>{{<bold>{{Damage {0}%}}}}]';
  const translation = '[Skill::{7}|<i>{{<bold>{{ความเสียหาย {0}%}}}}]';
  assert.equal(editor.analyzeTranslationDiagnostics(translation, english).errorCount, 0);
  assert.equal(editor.extractGggVarIdentityTags(translation).length, 1);
  const changed = translation.replace('{0}%', '{1}%');
  const variable = editor.analyzeTranslationDiagnostics(changed, english).diagnostics
    .find(item => item.code === 'variable-tag-identity-mismatch');
  assert.ok(variable);
  assert.equal(changed.slice(variable.start, variable.end), '{1}%');
});

test('decoration nesting cannot hide invalid tags in variable bodies or keyword identities and labels', () => {
  const { context } = loadEditor();
  for (const raw of ['{<i>{{Text}}}', '[Skill<i>{{Text}}|Display]', '[Skill|<i>{{[Other]}}]',
    '[Skill|<i>{{<bold>{{[Other]}}}}]']) {
    assert.ok(context.window.TranslationDiagnostics.analyze(raw).diagnostics
      .some(item => item.code === 'nested-tags'), raw);
  }
});

test('decoration identity diagnostics compare every nested modifier and repeated occurrence', () => {
  const { editor } = loadEditor();
  const wrap = (tag, body) => `<${tag}>{{${body}}}`;
  const english = wrap('i', wrap('bold', wrap('underline', 'Damage {0}%')));
  const faithful = wrap('i', wrap('bold', wrap('underline', 'ความเสียหาย {0}%')));
  assert.equal(editor.analyzeTranslationDiagnostics(faithful, english).errorCount, 0);
  assert.equal(editor.computeTextStats(english).decor, 3);
  assert.equal(editor.computeTextStats(faithful).decor, 3);
  editor.editorCurrentEditingDesc = fixtureDescription('nested-counts', english, faithful);
  editor.editorBlocks = [{ english, translation: faithful }];
  assert.deepEqual(Array.from(editor.editorSaveConfirmations([faithful], [])), []);
  for (const [label, source, target] of [
    ['missing inner', english, wrap('i', wrap('underline', 'ความเสียหาย {0}%'))],
    ['changed inner', english, wrap('i', wrap('b', wrap('underline', 'ความเสียหาย {0}%')))],
    ['extra inner', english, wrap('i', wrap('bold', wrap('underline', wrap('white', 'ความเสียหาย {0}%'))))],
    ['missing repeated inner', wrap('i', `${wrap('bold', 'One')} ${wrap('bold', 'Two')}`), wrap('i', wrap('bold', 'หนึ่ง'))],
    ['extra repeated inner', wrap('i', wrap('bold', 'One')), wrap('i', `${wrap('bold', 'หนึ่ง')} ${wrap('bold', 'สอง')}`)],
  ]) {
    const errors = editor.analyzeTranslationDiagnostics(target, source).diagnostics
      .filter(item => item.code === 'text-decoration-tag-name-mismatch');
    assert.equal(errors.length, 1, label);
    assert.equal(errors[0].level, 'error', label);
    assert.match(errors[0].message, /<bold>/, label);
    if (label.includes('repeated')) assert.match(errors[0].message, /<bold> x2/, label);
    editor.editorCurrentEditingDesc = fixtureDescription('nested-counts', source, target);
    editor.editorBlocks = [{ english: source, translation: target }];
    const confirmations = editor.editorSaveConfirmations([target], []);
    assert.equal(confirmations.includes('Number of text decoration tags mismatched!'), label !== 'changed inner', label);
  }
});

test('nested RGB decoration identities retain complete headers and exact diagnostic offsets', () => {
  const { editor } = loadEditor();
  const wrap = (tag, body) => `<${tag}>{{${body}}}`;
  const inner = wrap('fg:rgb(12,34,56)', wrap('bold', 'Value {0}%'));
  const outer = wrap('i', `First\n${inner}`);
  const sibling = wrap('underline', 'More {1}');
  const raw = `Prefix ${outer} tail ${sibling}`, offset = 37;
  const tags = Array.from(editor.extractTextDecorationIdentityTags(raw, offset), tag => ({ ...tag }));
  assert.deepEqual(tags.map(tag => tag.key), ['i', 'fg:rgb(12,34,56)', 'bold', 'underline']);
  assert.equal(editor.computeTextStats(raw).decor, 4, 'parameterized RGB headers and their inner modifiers count in metadata');
  assert.deepEqual(tags.map(tag => tag.full), [outer, inner, wrap('bold', 'Value {0}%'), sibling]);
  for (const tag of tags) {
    assert.equal(raw.slice(tag.start - offset, tag.end - offset), tag.full);
    assert.equal(raw.slice(tag.start - offset, tag.openerEnd - offset), `<${tag.key}>`);
  }
  for (const header of ['rgb(12,34,56)', 'fg:rgb(12,34,56)', 'color:rgb(12,34,56)', 'colour:rare']) {
    const english = wrap('italic', wrap(header, 'Damage {0}%\nnext'));
    const faithful = wrap('italic', wrap(header, 'ความเสียหาย {0}%\nถัดไป'));
    assert.equal(editor.analyzeTranslationDiagnostics(faithful, english).errorCount, 0, header);
    assert.equal(editor.computeTextStats(faithful).decor, 2, header);
    editor.editorCurrentEditingDesc = fixtureDescription('rgb-counts', english, faithful);
    editor.editorBlocks = [{ english, translation: faithful }];
    assert.deepEqual(Array.from(editor.editorSaveConfirmations([faithful], [])), [], header);
    const changed = faithful.replace(`<${header}>`, '<fg:rgb(1,2,3)>');
    const mismatch = editor.analyzeTranslationDiagnostics(changed, english).diagnostics
      .find(item => item.code === 'text-decoration-tag-name-mismatch');
    assert.ok(mismatch, header);
    assert.equal(changed.slice(mismatch.start, mismatch.end), '<fg:rgb(1,2,3)>', header);
  }
});

test('table diagnostics compare nested modifiers within each column', () => {
  const { editor } = loadEditor();
  const wrap = (tag, body) => `<${tag}>{{${body}}}`;
  const english = `${wrap('i', wrap('bold', 'Left {0}%'))}@${wrap('i', 'Right {1}')}`;
  const faithful = `${wrap('i', wrap('bold', 'ซ้าย {0}%'))}@${wrap('i', 'ขวา {1}')}`;
  assert.equal(editor.analyzeDescDiagnostics(fixtureDescription('nested-table-valid', english, faithful)).errorCount, 0);
  const moved = `${wrap('i', 'ซ้าย {0}%')}@${wrap('i', wrap('bold', 'ขวา {1}'))}`;
  const errors = editor.analyzeDescDiagnostics(fixtureDescription('nested-table-moved', english, moved)).diagnostics
    .filter(item => item.code === 'text-decoration-tag-name-mismatch');
  assert.equal(errors.length, 2, 'moving an inner modifier across columns cannot cancel out its missing/extra counts');
  assert.deepEqual(Array.from(errors, item => item.columnIndex), [0, 1]);
});

test('editorSave blocks changing an inner modifier and saves faithful nested tags verbatim', async () => {
  const { editor, alerts, confirmations } = loadEditor();
  const wrap = (tag, body) => `<${tag}>{{${body}}}`;
  const english = wrap('i', wrap('bold', 'Damage {0}%'));
  const original = wrap('i', wrap('bold', 'เดิม {0}%'));
  const changed = wrap('i', wrap('underline', 'ใหม่ {0}%'));
  const faithful = wrap('i', wrap('bold', 'ใหม่ {0}%'));
  const desc = fixtureDescription('nested-modifier-save', english, original);
  editor.descs = [desc]; editor.editorCurrentEditingDesc = desc; editor.editorVisible = true;
  editor.editorOriginalTranslations = [...desc.translations.Thai];
  editor.editorBlocks = [{ english, translation: changed }];
  let persisted = 0;
  const persist = editor.persistTranslationBatch;
  editor.persistTranslationBatch = async (...args) => { persisted++; return persist.call(editor, ...args); };
  assert.equal(await editor.editorSave(), false);
  assert.equal(persisted, 0);
  assert.equal(desc.translations.Thai[0], original);
  assert.equal(editor.editorVisible, true);
  assert.match(alerts[0], /Text decoration tagName mismatch/);
  assert.deepEqual(confirmations, []);
  editor.editorBlocks[0].translation = faithful;
  assert.equal(await editor.editorSave(), true);
  assert.equal(persisted, 1);
  assert.equal(desc.translations.Thai[0], faithful);
  assert.equal(editor.localDescs.descs[0].translations.Thai[0], faithful);
  assert.deepEqual(confirmations, []);
});

test('excessive SD decoration nesting returns a diagnostic without overflowing the call stack', () => {
  const { editor, context } = loadEditor(), raw = '<i>{{'.repeat(4000) + 'Text' + '}}'.repeat(4000);
  let result;
  assert.doesNotThrow(() => { result = context.window.TranslationDiagnostics.analyze(raw); });
  const diagnostic = result.diagnostics.find(item => item.level === 'error' && item.code === 'nested-tags');
  assert.ok(diagnostic); assert.match(diagnostic.message, /nesting.*64/);
  assert.equal(raw.slice(diagnostic.start, diagnostic.end), '<i>', 'the excessive wrapper header has an exact diagnostic range');
  let compared;
  assert.doesNotThrow(() => { compared = editor.analyzeTranslationDiagnostics(raw, raw); });
  assert.ok(compared.diagnostics.some(item => item.code === 'nested-tags'));
  assert.equal(compared.diagnostics.some(item => item.code === 'text-decoration-tag-name-mismatch'), false,
    'depth-limited identity extraction stays consistent for identical source and translation');
});

test('many unclosed wrappers skip their malformed line and retain a valid next-line decoration', () => {
  const { editor } = loadEditor();
  const full = '<b>{{Valid {0}}}', raw = '<i>{{'.repeat(10000) + `Text\n${full}`, offset = 17;
  const tags = Array.from(editor.extractTextDecorationIdentityTags(raw, offset), tag => ({ ...tag }));
  assert.deepEqual(tags.map(tag => tag.key), ['b']);
  assert.equal(tags[0].full, full);
  assert.equal(tags[0].start, offset + raw.indexOf(full));
  assert.equal(tags[0].end, offset + raw.length);
  let result;
  assert.doesNotThrow(() => { result = editor.analyzeTranslationDiagnostics(raw, raw); });
  assert.ok(result.diagnostics.some(item => item.code === 'malformed-text-decoration-tag' && item.level === 'warning'));
  assert.equal(result.diagnostics.some(item => item.code === 'text-decoration-tag-name-mismatch'), false);
});

test('ClientText shares preview hosts and settings while isolating field values from SD state',()=>{
  const {editor,context}=loadEditor();
  const text={id:'text',kind:'text',source:'English {}@literal\\n\nnext'},form={id:'MS',kind:'form',source:'Form {0}'},gender={id:'gender',kind:'gender',source:''};
  editor.ctActive=true;editor.ctEditor=true;editor.ctSelection='ID';editor.versionChooserVisible=false;
  editor._ctUnitIndex=new Map([['ID',{fields:[text,form,gender]}]]);
  editor.ctFocusedField='text';editor.ctValues={text:'French {}@literal\\n\nnext',MS:'Masculin {0}',gender:'M'};
  editor.gamePreviewSegments=[{type:'text',text:'Retained SD preview'}];editor.previewGggVars={'0':'SD'};
  assert.equal(editor.gamePreviewMounted,true);assert.equal(editor.gamePreviewTarget,'#ctFullEditorPreviewHost');
  assert.equal(editor.editorToolsMounted,false,'SD assistance must not mount into ClientText');
  assert.deepEqual(Array.from(editor.ctPreviewKeys),['']);
  const update=context.window.ClientTextUI.mixin.watch.ctPreviewKeys.handler;
  update.call(editor,editor.ctPreviewKeys);editor.gamePreviewVarValues['']='23';
  assert.equal(editor.ctPreviewGggVars[''],'23');assert.equal(editor.previewGggVars['0'],'SD');
  assert.equal(editor.gamePreviewDisplayTarget.at(-1).text,'next');
  editor.ctEditor=false;editor.inlineEditor=true;assert.equal(editor.gamePreviewTarget,'#ctInlineEditorPreviewHost');
  editor.ctFocusedField='MS';assert.deepEqual(Array.from(editor.ctPreviewKeys),['0']);
  editor.ctFocusedField='gender';assert.equal(editor.ctPreviewField,text,'enum metadata is not a text preview');
  editor.versionChooserVisible=true;assert.equal(editor.gamePreviewMounted,false);
  editor.ctActive=false;assert.equal(editor.gamePreviewDisplayTarget[0].text,'Retained SD preview');
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
  assert.ok(html.includes('preview-host-id="ctFullEditorPreviewHost"'));
  assert.equal(context.window.ClientTextUI.toolsComponent, context.window.EditorComponents.Tools);
  assert.ok(context.window.EditorComponents.Tools.template.includes('id="inlineEditorPreviewHost"'));
  assert.ok(context.window.EditorComponents.Preview.template.includes('v-model="gamePreviewVarValues[k]"'));
  assert.ok(!html.includes('aria-label="Content group"'),'group selection belongs in the Versions Assignment table');
});


test('keyword windows freeze translated or English workbook fields, nested identities and preview variables', async () => {
  const { editor } = loadEditor();
  const field = (name, source, target) => ({ id: name, name, source, target });
  const unit = (id, title, content) => ({ id, role: 'normal', sheet: 'KeywordPopups', recordId: id,
    fields: [field('Info Title', 'English ' + title, 'Thai ' + title), field('Info Content', 'English ' + content, 'Thai ' + content)] });
  editor.ctActive = true; editor.ctWorkspace = { scope: { game: 'poe2', language: 'Thai', versionId: 'old' } };
  editor.ctUnits = [unit('Physical', 'title', '[Armour|armour] {0}'), unit('Armour', 'armour title', 'armour body')];
  editor.ctSaved = { Armour: { values: { 'Info Content': 'Saved Thai armour' } } }; editor.ctPreviewGggVars = { '0': '42' };
  const anchor = () => ({ isConnected: true });
  const translated = await editor.previewKeywordEnter({ currentTarget: anchor() }, { tagName: 'Physical' }, true);
  editor.pinKeywordWindow(translated);
  const english = await editor.previewKeywordEnter({ currentTarget: anchor() }, { tagName: 'Physical' }, false);
  assert.equal(translated.title[0].text, 'Thai title'); assert.equal(english.title[0].text, 'English title');
  assert.equal(translated.context.variables['0'], '42');
  assert.equal(translated.content.find(segment => segment.type === 'kw').tagName, 'Armour');
  editor.pinKeywordWindow(translated); editor.ctUnits = []; editor.ctSaved = {}; editor.ctWorkspace.scope.versionId = 'new';
  editor.ctEditor = false; editor.ctSelection = 'other-file'; editor.ctPreviewGggVars = { '0': '99' };
  const nested = await editor.previewKeywordEnter({ currentTarget: anchor() }, { tagName: 'Armour' }, true, translated);
  assert.equal(nested.content[0].text, 'Saved Thai armour'); assert.equal(nested.context, translated.context);
  assert.equal(nested.context.scope.versionId, 'old'); assert.equal(nested.context.variables['0'], '42');
  assert.ok(editor.keywordWindows.some(item => item.id === translated.id && item.pinned));
});

test('missing keyword translations stay empty and untrusted workbook markup stays text', async () => {
  const { editor } = loadEditor(); editor.ctActive = true; editor.ctSaved = {};
  editor.ctUnits = [{ id: 'Unsafe', role: 'normal', sheet: 'KeywordPopups', recordId: 'Unsafe', fields: [
    { id: 'title', name: 'Info Title', source: 'English secret', target: '' },
    { id: 'body', name: 'Info Content', source: 'English body', target: '<img src=x onerror=alert(1)>' },
  ] }];
  const item = await editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Unsafe' }, true);
  assert.equal(item.title[0].text, '(empty)'); assert.match(item.notice, /Missing Thai translation/);
  assert.equal(item.content[0].text, '<img src=x onerror=alert(1)>');
  editor.ctUnits = [];
  const absent = await editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Missing' }, false);
  assert.match(absent.notice, /data unavailable/); assert.equal(absent.title[0].text, 'Missing');
});

test('keyword popup focus raising and explicit close preserve independently pinned children', async () => {
  const { editor } = loadEditor(); editor.ctActive = true; editor.ctUnits = []; editor.ctSaved = {};
  const open = (parent = null) => editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Tag' }, true, parent);
  const first = await open(); editor.pinKeywordWindow(first);
  const second = await open(first); editor.pinKeywordWindow(second);
  const third = await open(first); editor.raiseKeywordWindow(first);
  assert.equal(editor.keywordWindows.at(-1).id, first.id);
  editor.closeKeywordWindow(first.id);
  assert.deepEqual(Array.from(editor.keywordWindows, item => item.id), [second.id]);
  assert.ok(!editor.keywordWindows.includes(third));
});

test('a reused preview anchor opens a new window for a new file without retargeting its pinned predecessor', async () => {
  const { editor } = loadEditor(); editor.ctActive = true; editor.ctUnits = []; editor.ctSaved = {};
  const anchor = { isConnected: true }; editor.ctSelection = 'first';
  const first = await editor.previewKeywordEnter({ currentTarget: anchor }, { tagName: 'Tag' }, true);
  editor.pinKeywordWindow(first); editor.ctSelection = 'second';
  const second = await editor.previewKeywordEnter({ currentTarget: anchor }, { tagName: 'Tag' }, true);
  assert.notEqual(first.id, second.id); assert.notEqual(first.origin, second.origin); assert.ok(first.pinned);
});

test('late reference lookup cannot publish a popup after the selected file changes', async () => {
  const { editor, context } = loadEditor(); let resolve;
  context.window.EditorReferenceCatalog = { sessionFor: () => ({}), contextKey: () => '', create: () => ({ load: () => new Promise(done => { resolve = done; }) }) };
  editor.editorCurrentEditingDesc = { filepath: 'first.txt' };
  const pending = editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Tag' }, false);
  editor.editorCurrentEditingDesc = { filepath: 'second.txt' }; resolve({ sources: [] });
  assert.equal(await pending, undefined); assert.equal(editor.keywordWindows.length, 0);
});

test('only the triggering keyword retains an unpinned popup; hovering its card does not', async () => {
  const { editor } = loadEditor(); editor.ctActive = true; editor.ctUnits = []; editor.ctSaved = {};
  const anchor = { isConnected: true };
  const parent = await editor.previewKeywordEnter({ currentTarget: anchor }, { tagName: 'Parent' }, false);
  const card = { closest: () => ({ dataset: { keywordWindow: String(parent.id) } }) };
  editor.dismissKeywordWindows(anchor); assert.equal(editor.keywordWindows.length, 1);
  editor.dismissKeywordWindows(card); assert.equal(editor.keywordWindows.length, 0);
  editor.raiseKeywordWindow(parent); assert.equal(editor.keywordWindows.length, 0, 'a dismissed card cannot be resurrected by a late event');
  const pinned = await editor.previewKeywordEnter({ currentTarget: anchor }, { tagName: 'Parent' }, false); editor.pinKeywordWindow(pinned);
  const child = await editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Child' }, false, pinned);
  editor.pinKeywordWindow(child); editor.dismissKeywordWindows(null);
  assert.equal(editor.keywordWindows.length, 2); editor.closeKeywordWindow(pinned.id);
  assert.deepEqual(Array.from(editor.keywordWindows, item => item.id), [child.id]);
});

test('keyword placement touches its trigger on a fitting edge and stays within the viewport', () => {
  const { context } = loadEditor(), place = context.window.KeywordPopups.adjacentPosition;
  const size = { width: 150, height: 120 }, viewport = { width: 500, height: 400 };
  for (const [anchor, nested, side] of [
    [{ left: 220, right: 260, top: 40, bottom: 60 }, false, 'bottom'],
    [{ left: 220, right: 260, top: 360, bottom: 380 }, false, 'top'],
    [{ left: 10, right: 40, top: 160, bottom: 180 }, true, 'right'],
    [{ left: 450, right: 490, top: 160, bottom: 180 }, true, 'left'],
  ]) {
    const result = place(anchor, size, viewport, nested); assert.equal(result.side, side);
    assert.ok(result.x >= 8 && result.y >= 8 && result.x + size.width <= 492 && result.y + size.height <= 392);
    if (side === 'bottom') assert.equal(result.y, anchor.bottom);
    if (side === 'top') assert.equal(result.y + size.height, anchor.top);
    if (side === 'right') assert.equal(result.x, anchor.right);
    if (side === 'left') assert.equal(result.x + size.width, anchor.left);
  }
});

test('oversize keyword cards use available adjacent space instead of covering their trigger', () => {
  const { context } = loadEditor(), place = context.window.KeywordPopups.adjacentPosition;
  const anchor = { left: 220, right: 260, top: 180, bottom: 200 };
  const result = place(anchor, { width: 380, height: 380 }, { width: 500, height: 400 });
  assert.ok(result.maxWidth < 380 || result.maxHeight < 380);
  const w = Math.min(380, result.maxWidth), h = Math.min(380, result.maxHeight);
  assert.ok(result.x + w <= anchor.left || result.x >= anchor.right || result.y + h <= anchor.top || result.y >= anchor.bottom);
});


test('autocomplete keyword details use translated fields and track keyboard or pointer selection without touching pins', async () => {
  const { editor } = loadEditor(); editor.ctActive = true; editor.ctSaved = {};
  const unit = (recordId, target) => ({ id: recordId, recordId, sheet: 'KeywordPopups', role: 'normal', fields: [
    { id: 'title', name: 'Info Title', source: 'English ' + recordId, target },
    { id: 'body', name: 'Info Content', source: 'English body', target: 'Translated [Other]' },
  ] });
  editor.ctUnits = [unit('Physical', 'Thai Physical'), unit('Other', 'Thai Other')];
  const items = [{ kwTagName: 'Physical' }, { value: '[Other|Shown]' }, { value: '{0}' }];
  editor.ctCompletion = { fieldId: 'Text', selectedIndex: 0, items };
  await editor.updateKeywordAutocomplete(); assert.equal(editor.keywordAutocomplete.title[0].text, 'Thai Physical');
  const detail = editor.keywordAutocomplete;
  const child = await editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'Other' }, true, detail); editor.pinKeywordWindow(child);
  editor.ctCompletion.selectedIndex = 1; await editor.updateKeywordAutocomplete();
  assert.equal(editor.keywordAutocomplete.title[0].text, 'Thai Other'); assert.ok(editor.keywordWindows.includes(child));
  editor.ctCompletion.selectedIndex = 2; await editor.updateKeywordAutocomplete(); assert.equal(editor.keywordAutocomplete, null);
  editor.ctCompletion = null; await editor.updateKeywordAutocomplete(); assert.equal(editor.keywordAutocomplete, null);
  assert.equal(child.context.entries.get('Physical').title, 'Thai Physical'); assert.ok(child.pinned);
});

test('autocomplete details reject missing records, keep missing translations empty and ignore stale resolution', async () => {
  const { editor, context } = loadEditor(); editor.ctActive = true; editor.ctSaved = {};
  editor.ctUnits = [{ id: 'Blank', recordId: 'Blank', role: 'normal', sheet: 'KeywordPopups', fields: [
    { id: 'title', name: 'Info Title', source: 'Never English fallback', target: '' },
    { id: 'body', name: 'Info Content', source: 'English body', target: '' },
  ] }];
  editor.ctCompletion = { selectedIndex: 0, items: [{ kwTagName: 'Unknown' }, { kwTagName: 'Blank' }] };
  await editor.updateKeywordAutocomplete(); assert.equal(editor.keywordAutocomplete, null);
  editor.ctCompletion.selectedIndex = 1; await editor.updateKeywordAutocomplete();
  assert.equal(editor.keywordAutocomplete.title[0].text, '(empty)'); assert.match(editor.keywordAutocomplete.notice, /Missing Thai/);
  const units = editor.ctUnits; editor.ctUnits = []; editor.ctRevision++; await editor.updateKeywordAutocomplete();
  assert.equal(editor.keywordAutocomplete, null, 'partial workbooks without KeywordPopups have no detail card');
  editor.ctUnits = units; editor.ctRevision++; await editor.updateKeywordAutocomplete();
  let resolve; const frozen = context.window.KeywordPopups.snapshot(editor, [{ units: editor.ctUnits }], true);
  editor._keywordAutocompleteCache = null; editor.keywordContext = () => new Promise(done => { resolve = done; });
  const pending = editor.updateKeywordAutocomplete(); editor.ctCompletion = null; await editor.updateKeywordAutocomplete();
  resolve(frozen); await pending; assert.equal(editor.keywordAutocomplete, null);
});

test('SD autocomplete uses the common resolver once per scope and clears unpinned detail descendants on selection changes', async () => {
  const { editor } = loadEditor(); let loads = 0;
  editor.keywordContext = async () => { loads++; return { entries: new Map([['A', { title: 'Thai A', content: '[B]' }], ['B', { title: 'Thai B', content: 'B body' }]]), translated: true, language: 'Thai', variables: {} }; };
  editor.hlPopup.visible = true; editor.hlPopup.filtered = [{ kwTagName: 'A' }, { kwTagName: 'B' }];
  await editor.updateKeywordAutocomplete(); const detail = editor.keywordAutocomplete;
  await editor.previewKeywordEnter({ currentTarget: { isConnected: true } }, { tagName: 'B' }, true, detail);
  assert.equal(editor.keywordWindows.length, 1);
  editor.hlPopup.selectedIndex = 1; await editor.updateKeywordAutocomplete();
  assert.equal(editor.keywordAutocomplete.title[0].text, 'Thai B'); assert.equal(editor.keywordWindows.length, 0); assert.equal(loads, 1);
  editor.hlPopup.visible = false; await editor.updateKeywordAutocomplete(); assert.equal(editor.keywordAutocomplete, null);
});

test('popup activation tracks one active card, outside clearing preserves order and inactive closure preserves focus', async () => {
  const { editor } = loadEditor(); editor.ctActive=true;editor.ctUnits=[];editor.ctSaved={};
  const open=()=>editor.previewKeywordEnter({currentTarget:{isConnected:true}},{tagName:'Tag'},true);
  const first=await open();editor.pinKeywordWindow(first);const second=await open();editor.pinKeywordWindow(second);
  assert.equal(editor.keywordActiveId,second.id);editor.focusKeywordWindow(first,false);
  assert.equal(editor.keywordActiveId,first.id);assert.equal(editor.keywordWindows.at(-1).id,first.id);
  const order=Array.from(editor.keywordWindows,item=>item.id);editor.clearKeywordFocus();
  assert.equal(editor.keywordActiveId,null);assert.deepEqual(Array.from(editor.keywordWindows,item=>item.id),order);
  editor.focusKeywordWindow(first,false);editor.closeKeywordWindow(second.id);assert.equal(editor.keywordActiveId,first.id);
  editor.closeKeywordWindow(first.id);assert.equal(editor.keywordActiveId,null);
});

test('Escape ignores pinned cards after focus is cleared and closes only the active targeted card', async () => {
  const {editor,context}=loadEditor();editor.ctActive=true;editor.ctUnits=[];editor.ctSaved={};
  context.document.addEventListener=()=>{};context.window.KeywordPopups.mixin.mounted.call(editor);
  const item=await editor.previewKeywordEnter({currentTarget:{isConnected:true}},{tagName:'Tag'},true);editor.pinKeywordWindow(item);
  let handled=0;const event={key:'Escape',target:{closest:()=>({dataset:{keywordWindow:String(item.id)}})},preventDefault(){handled++;},stopImmediatePropagation(){}};
  editor.clearKeywordFocus();editor._keywordEscape(event);assert.equal(editor.keywordWindows.length,1);assert.equal(handled,0);
  editor.focusKeywordWindow(item,false);editor._keywordEscape(event);assert.equal(editor.keywordWindows.length,0);assert.equal(handled,1);
});
