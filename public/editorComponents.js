/* Shared native Vue fields for the full editor and the focused workspace row. */
(function (global) {
  'use strict';

  // Presentation-only, per app lifetime. Root watches also see cleared/replaced
  // messages while their surface is unmounted; switching editors must not turn
  // a dismissed occurrence back on. Nothing is written to workspace storage.
  const noticeStates = new WeakMap();
  function noticeState(root, key) {
    if (!key) return null;
    let states = noticeStates.get(root);
    if (!states) {
      states = new Map();
      noticeStates.set(root, states);
      root.$watch(() => [root.ctWorkspace?.scope, root.gameVersion, root.sourceIdentity,
        root.lang, root.cloudProfileId, root.cloudUser?.id], () => {
        for (const state of states.values()) state.hidden = false;
      }, { flush: 'sync' });
    }
    if (!states.has(key)) {
      const state = Vue.reactive({ hidden: false });
      states.set(key, state);
      root.$watch(key, () => { state.hidden = false; }, { flush: 'sync' });
    }
    return states.get(key);
  }
  function revealNotice(root, key) { const state = noticeStates.get(root)?.get(key); if (state) state.hidden = false; }

  // Notices stay in their owning surface. The stack bounds the occupied space
  // and publishes it so sticky editor controls can sit below the messages.
  const Notice = {
    name: 'AppNotice',
    props: {
      tone: { type: String, default: 'error', validator: value => ['error', 'warning', 'info', 'neutral'].includes(value) },
      role: { type: String, default: null },
      dismissKey: { type: String, default: '' },
    },
    data() { return { dismissal: null }; },
    watch: {
      dismissKey: { immediate: true, handler(key) { this.dismissal = noticeState(this.$root, key); } },
    },
    computed: {
      noticeRole() { return this.role || (this.tone === 'error' || this.tone === 'warning' ? 'alert' : this.tone === 'info' ? 'status' : 'note'); },
      dismissLabel() { return this.tone === 'error' ? 'Dismiss error message' : this.tone === 'warning' ? 'Dismiss warning message' : 'Dismiss information message'; },
    },
    methods: {
      dismissKeydown(event) {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ['Enter', ' '].includes(event.key)) event.stopPropagation();
      },
      async dismiss() {
        if (!this.dismissal) return;
        const notice = this.$el, stack = notice.closest('.appNoticeStack'), owner = notice.closest('.editor, .workspace, .appRoot');
        const moveFocus = notice.contains(global.document.activeElement);
        this.dismissal.hidden = true;
        await this.$nextTick();
        if (!moveFocus) return;
        const available = element => !element.disabled && !element.closest('[inert]') && element.getClientRects().length
          && global.getComputedStyle(element).visibility !== 'hidden';
        const next = [...(stack?.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]') || [])].find(available)
          || [...(owner?.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]') || [])].find(available);
        // Native focus also reveals a control clipped by a long notice stack.
        next?.focus();
      },
    },
    template: `<div v-show="!dismissal?.hidden" class="appNotice" :class="['appNotice--' + tone, { appNoticeDismissible: !!dismissKey }]" :role="noticeRole">
      <div class="appNoticeContent"><slot></slot></div>
      <div v-if="$slots.actions" class="appNoticeActions"><slot name="actions"></slot></div>
      <button v-if="dismissKey" type="button" class="appNoticeClose" :aria-label="dismissLabel" :title="dismissLabel" @keydown="dismissKeydown" @click.stop="dismiss"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"></path></svg></button>
    </div>`,
  };
  const NoticeStack = {
    name: 'AppNoticeStack',
    props: { sticky: Boolean, label: { type: String, default: 'Workspace notices' } },
    emits: ['resize'],
    data() { return { overflowing: false }; },
    mounted() {
      this._noticeResizeObserver = new ResizeObserver(() => this.measure());
      this._noticeResizeObserver.observe(this.$el);
      this._noticeResizeObserver.observe(this.$refs.content);
      this._noticeWindowResize = () => this.measure();
      window.addEventListener('resize', this._noticeWindowResize);
      this.measure();
    },
    updated() { this.measure(); },
    beforeUnmount() {
      this._noticeResizeObserver?.disconnect();
      window.removeEventListener('resize', this._noticeWindowResize);
      this.$emit('resize', 0);
    },
    methods: {
      keydown(event) {
        // Native scrolling belongs to this focused region, including when the
        // workspace's file navigation listens for the same keys above it.
        if (['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) event.stopPropagation();
      },
      measure() {
        const element = this.$el;
        const overflowing = element.scrollHeight > element.clientHeight + 1;
        if (overflowing !== this.overflowing) this.overflowing = overflowing;
        const height = Math.ceil(element.getBoundingClientRect().height);
        if (height !== this._noticeMeasuredHeight) {
          this._noticeMeasuredHeight = height;
          this.$emit('resize', height);
        }
      },
    },
    template: `<div class="appNoticeStack" :class="{ appNoticeStackSticky: sticky }" :tabindex="overflowing ? 0 : undefined" :role="overflowing ? 'region' : undefined" :aria-label="overflowing ? label : undefined" @keydown="keydown">
      <div ref="content" class="appNoticeStackContent"><slot></slot></div>
    </div>`,
  };

  // The descriptor owns raw values and mode-specific actions. This component
  // owns only the native control and SD's highlight overlay presentation.
  const NativeField = {
    name: 'EditorNativeField',
    props: {
      controller: { type: Object, required: true },
      kind: { type: String, required: true },
      compact: Boolean,
    },
    computed: {
      field() { return this.controller.field; },
      source() { return this.kind === 'english'; },
      nativeValue() {
        const raw = this.source ? this.field.english : this.field.translation;
        return this.field.isMultiline ? String(raw ?? '').replace(/\r\n?/g, '\n') : raw;
      },
      events() {
        const control = this.controller;
        const input = event => {
          if (this.field.readonly || event.isComposing || event.target.composing) return;
          if (control.commitInput) control.commitInput(event);
          else {
            this.field.translation = event.target.value;
            control.input?.(event);
          }
        };
        const compositionend = event => {
          event.target.composing = false;
          // Match native v-model: publish only committed IME text.
          input({ target: event.target, inputType: 'insertCompositionText' });
          control.compositionend?.(event);
        };
        return {
          focus: event => control.focus?.(event),
          scroll: event => { this.syncHighlightScroll(); control.scroll?.(event); },
          ...(!this.source ? {
            input,
            keydown: event => control.keydown?.(event),
            compositionstart: event => { event.target.composing = true; },
            compositionend,
            change: event => { if (event.target.composing) compositionend(event); },
            keyup: event => { control.selection?.(event); if (event.altKey) control.altKeyup?.(event); },
            select: event => control.selection?.(event),
            selectionchange: event => control.selection?.(event),
            click: event => control.selection?.(event),
            blur: event => control.blur?.(event),
            paste: event => control.paste?.(event),
            mousemove: event => control.tooltip?.(event),
            mouseleave: () => control.hideTooltip?.(),
          } : {}),
        };
      },
    },
    mounted() {
      this._highlightResizeObserver = new ResizeObserver(() => this.syncHighlightGeometry());
      this._highlightResizeObserver.observe(this.$el);
      this._highlightStyleObserver = new MutationObserver(() => this.syncHighlightGeometry());
      this._highlightStyleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      const appRoot = this.$el.closest('.appRoot');
      if (appRoot) this._highlightStyleObserver.observe(appRoot, { attributes: true, attributeFilter: ['data-density'] });
      this.syncHighlightGeometry();
    },
    updated() { this.syncHighlightGeometry(); },
    beforeUnmount() { this._highlightResizeObserver?.disconnect(); this._highlightStyleObserver?.disconnect(); },
    methods: {
      syncHighlightScroll() {
        const input = this.$refs.nativeInput, content = this.$refs.highlightContent;
        if (input && content) content.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
      },
      syncHighlightGeometry() {
        const input = this.$refs.nativeInput, overlay = this.$refs.highlightOverlay;
        if (input !== this._highlightNativeInput) {
          if (this._highlightNativeInput) this._highlightResizeObserver?.unobserve(this._highlightNativeInput);
          this._highlightNativeInput = input;
          if (input) this._highlightResizeObserver?.observe(input);
        }
        if (!input || !overlay) return;
        const nativeStyle = getComputedStyle(input), rect = input.getBoundingClientRect();
        const borderLeft = parseFloat(nativeStyle.borderLeftWidth) || 0;
        const borderTop = parseFloat(nativeStyle.borderTopWidth) || 0;
        // clientWidth excludes borders and native scrollbars. Retain the native
        // control's fractional layout size so wrapping also agrees at odd widths.
        Object.assign(overlay.style, {
          left: input.offsetLeft + borderLeft + 'px', top: input.offsetTop + borderTop + 'px',
          width: rect.width - input.offsetWidth + input.clientWidth + 'px',
          height: rect.height - input.offsetHeight + input.clientHeight + 'px',
          padding: nativeStyle.padding, transform: '',
          font: nativeStyle.font, letterSpacing: nativeStyle.letterSpacing, wordSpacing: nativeStyle.wordSpacing,
          textIndent: nativeStyle.textIndent, textAlign: nativeStyle.textAlign, direction: nativeStyle.direction,
          tabSize: nativeStyle.tabSize,
          whiteSpace: input.tagName === 'TEXTAREA' ? nativeStyle.whiteSpace : 'pre',
          overflowWrap: nativeStyle.overflowWrap, wordBreak: nativeStyle.wordBreak,
        });
        overlay.lang = input.lang;
        this.syncHighlightScroll();
      },
    },
    template: `
      <div class="textHL editorTextField" :class="{ multiline: field.isMultiline,ctMtlGenerating:!source && !!controller.mtlProgress && controller.mtlProgress.phase!=='cancelling' }">
        <template v-if="source">
          <input ref="nativeInput" v-if="!field.isMultiline" type="text" v-bind="field.dataAttrs" :value="nativeValue" :placeholder="field.placeholder || 'English'" :lang="field.lang || 'en'" :spellcheck="field.spellcheck" readonly tabindex="-1" v-on="events">
          <textarea ref="nativeInput" v-else v-bind="field.dataAttrs" :value="nativeValue" :placeholder="field.placeholder || 'English'" :lang="field.lang || 'en'" :spellcheck="field.spellcheck" readonly tabindex="-1" :rows="compact ? 1 : 3" v-on="events"></textarea>
        </template>
        <template v-else>
          <input ref="nativeInput" v-if="!field.isMultiline" type="text" v-bind="field.dataAttrs" :value="nativeValue" :placeholder="field.placeholder || 'Translation'" :lang="field.lang" :spellcheck="field.spellcheck" :readonly="field.readonly" v-on="events">
          <textarea ref="nativeInput" v-else v-bind="field.dataAttrs" :class="{ multilineField: !compact }" :value="nativeValue" :placeholder="field.placeholder || 'Translation'" :lang="field.lang" :spellcheck="field.spellcheck" :readonly="field.readonly" :rows="compact ? 1 : 4" v-on="events"></textarea>
        </template>
        <div ref="highlightOverlay" v-if="controller.ready" class="HLter" data-editor-native-overlay :class="{ noPointer: !source }" v-bind="controller.highlightAttrs" @mousemove="source && controller.tooltip?.($event)" @mouseout="source && controller.hideTooltip?.()" @mouseleave="controller.hideTooltip?.()" @click="source && controller.sourceClick?.($event)"><div ref="highlightContent" class="editorHighlightContent" v-html="controller.highlight"></div></div>
        <ct-mtl-progress v-if="!source && controller.mtlProgress && controller.mtlProgress.phase!=='cancelling'" :state="controller.mtlProgress"></ct-mtl-progress>
      </div>
    `,
  };

  const TextField = {
    name: 'EditorTextField',
    props: {
      controller: { type: Object, required: true },
      block: { type: Object, required: true },
      blockIndex: { type: Number, required: true },
      columnIndex: { type: Number, default: null },
      kind: { type: String, required: true },
    },
    components: { 'editor-native-field': NativeField },
    computed: {
      field() { return this.columnIndex == null ? this.block : this.block.tableColumns[this.columnIndex]; },
      source() { return this.kind === 'english'; },
      refName() { return this.controller.editorRefName(this.kind, this.blockIndex, this.columnIndex); },
      highlightRefName() { return this.controller.editorRefName(this.kind + 'HLter', this.blockIndex, this.columnIndex); },
      highlight() { return this.source ? this.field.englishHLter : this.field.translationHLter; },
      column() { return this.columnIndex == null ? 0 : this.columnIndex; },
      nativeController() {
        const component = this, host = this.controller;
        return {
          field: {
            get english() { return component.field.english; },
            get translation() { return host.sdValue ? host.sdValue(host.sdField(component.blockIndex,component.columnIndex)) : component.field.translation; },
            set translation(value) { if (!component.source && !host.editorTranslationReadOnly) {if(host.sdSetValue)host.sdSetValue(host.sdField(component.blockIndex,component.columnIndex),value);else component.field.translation = value;} },
            get isMultiline() { return component.field.isMultiline; },
            get readonly() { return component.source || host.editorTranslationReadOnly || !!host.sdBusy?.(host.sdField(component.blockIndex,component.columnIndex)); },
            get lang() { return component.source ? 'en' : host.translationEditorBcp47; },
            get dataAttrs() {
              if (component.source) return { 'data-editor-ref': component.refName };
              const active = host.hlPopup?.visible && host.hlPopup.editorIndex === component.blockIndex
                && (host.hlPopup.columnIndex || 0) === component.column;
              return { 'data-editor-ref': component.refName, 'aria-autocomplete': 'list',
                'aria-controls': 'sharedEditorAutocompleteList', 'aria-expanded': !!active,
                'aria-activedescendant': active && host.hlPopup.filtered?.length
                  ? 'sharedEditorAutocompleteOption-' + host.hlPopup.selectedIndex : undefined };
            },
          },
          get ready() { return host.editorReady; },
          get mtlProgress() { return !component.source && host.sdToolbar ? host.sdToolbar(component.blockIndex,component.columnIndex,'translation').mtlProgress : null; },
          get highlight() { return !component.source && host.sdReview?.(host.sdField(component.blockIndex,component.columnIndex)) ? host.buildTagHLter(String(host.sdValue(host.sdField(component.blockIndex,component.columnIndex))),[]) : component.highlight; },
          get highlightAttrs() { return { 'data-editor-ref': component.highlightRefName }; },
          input: event => component.input(event),
          focus: () => { if (!component.source) host.setEditorFocus(component.blockIndex, component.column); },
          selection: () => {if(host.sdStyleRevision!==undefined)host.sdStyleRevision++;},
          keydown: event => {if(!host.sdKeydown?.(event,host.sdField?.(component.blockIndex,component.columnIndex),component.source))host.translationKeydown(event, component.blockIndex, component.column);},
          compositionend: event => host.translationCompositionEnd(event, component.blockIndex, component.column),
          altKeyup: event => host.hotkeyPasteHL(event, component.block, component.blockIndex, component.column),
          scroll: () => host.syncHlScroll(component.kind, component.blockIndex, component.columnIndex),
          tooltip: event => component.source ? host.htmlTooltipMouseMove(event) : host.translationTooltipMouseMove(event, component.blockIndex, component.column),
          hideTooltip: () => host.hideTooltip(),
          sourceClick: event => component.sourceClick(event),
        };
      },
    },
    methods: {
      input(event) {
        if (this.source || this.controller.editorTranslationReadOnly) return;
        if(this.controller.sdFieldInput?.(this.controller.sdField(this.blockIndex,this.columnIndex)))return;
        if (this.columnIndex != null) this.controller.tableColumnInput(this.block, this.blockIndex, this.columnIndex, event);
        else if (this.field.isMultiline) this.controller.normalizeMultilineEditorBlock(this.block, this.blockIndex, event);
        else this.controller.translationInput(this.block, this.blockIndex, event);
      },
      sourceClick(event) {
        if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) this.controller.altClickHighlight(event, this.field);
        else if (event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) this.controller.copySpanToClipboard(event);
        else if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) this.controller.copySpanToTranslation(event, this.field, this.blockIndex, this.column);
      },
    },
    template: `<component :is="controller.sdToolbar ? 'editor-field-toolbar' : 'div'" :controller="controller.sdToolbar ? controller.sdToolbar(blockIndex,columnIndex,source?'source':'translation') : undefined"><editor-native-field :controller="nativeController" :kind="kind"></editor-native-field></component><sd-mtl-review v-if="!source && controller.sdToolbar" :host="controller" :index="blockIndex" :column="columnIndex"></sd-mtl-review>`,
  };

  const DictionaryEntries = {
    name: 'EditorDictionaryEntries',
    methods: { showTooltip(event, text) { this.$root.showTooltip(event, text); }, hideTooltip() { this.$root.hideTooltip(); } },
    props: { controller: { type: Object, required: true } },
    computed: {
      ready() { return this.controller.dictionaryReady ?? this.controller.editorReady; },
      useButtons() { return this.controller.dictionaryUseButtons === true && typeof this.controller.useDictionaryTranslation === 'function'; },
    },
    template: `
      <div class="dictionaryEntries" :inert="!ready || undefined">
        <div class="editBlock" v-for="word in controller.visibleDictionary" :key="word._id" :data-dict-id="word._id" :class="{ dictFound: controller.isDictionaryEntryFound(word), dictNew: word._id === controller.dictionaryFlashId }" @focusin="controller.dictionaryEntryFocusIn" @focusout="controller.dictionaryEntryFocusOut">
          <div class="twoSided dictEntryBlock">
            <div>
              <div class="dictRow" :data-dict-id="word._id" :class="{ hlPopupDictActive: controller.isDictionaryPopupSelected?.(word) }">
                <input type="text" v-model="word.find" @input="controller.dictionaryEntryInput(word)" placeholder="Find" lang="en" :class="{ dictExactMatchFind: controller.isDictionaryEntryFindMatched(word) }">
                <input type="text" v-model="word.replace" @input="controller.dictionaryEntryInput(word)" placeholder="Replace" :lang="controller.translationEditorBcp47" @keydown.enter="controller.onDictionaryReplaceEnter($event,word)">
              </div>
              <button v-if="useButtons" type="button" class="dictUseBtn" @click="controller.useDictionaryTranslation(word)" :disabled="!controller.dictionaryCanUse" v-tooltip="'Insert into the focused translation · Ctrl+Enter from Replace'">Use translation</button>
              <div class="dictAltHeader">
                <span>Alternates</span>
                <select class="dictScopeSelect" :value="controller.dictionaryEntryScope(word)" @change="controller.setDictionaryEntryScope(word, $event.target.value)" :aria-label="'Game for ' + (word.find || 'this Dictionary entry')" title="Dictionary entry game">
                  <option value="poe1">PoE1</option><option value="poe2">PoE2</option><option value="all">All</option>
                </select>
                <span v-if="controller.dictionaryEntryScopeWarning(word)" class="dictScopeWarning" role="img" :aria-label="controller.dictionaryEntryScopeWarning(word)" :title="controller.dictionaryEntryScopeWarning(word)">⚠</span>
                <button type="button" class="dictHistoryBtn" @click="controller.cloudOpenHistory(word._id)" :disabled="!controller.cloudEntryHistoryAvailable" :aria-label="'View shared history for ' + (word.find || 'this dictionary entry')" v-tooltip="controller.cloudEntryHistoryHint"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.6 7.4M3 4v7h7M12 7v5l3 2"/></svg></button>
                <button type="button" @click="controller.addDictionaryAltRow(word)" v-tooltip="'Add an alternate translation'" :aria-label="'Add an alternate for ' + (word.find || 'this Dictionary entry')">➕</button>
              </div>
              <div class="dictAltRow" v-for="alt in (word.alts || [])" :key="alt._id" :data-dict-id="word._id" :data-dict-alt-id="alt._id" :class="{ hlPopupDictActive: controller.isDictionaryPopupSelected?.(word,alt) }">
                <input type="text" v-model="alt.find" @input="controller.dictionaryEntryInput(word)" placeholder="Find" lang="en" :class="{ dictExactMatchFind: controller.isDictionaryAltFindMatched(word, alt) }">
                <input type="text" v-model="alt.replace" @input="controller.dictionaryEntryInput(word)" placeholder="Replace" :lang="controller.translationEditorBcp47" @keydown.enter="controller.onDictionaryReplaceEnter($event,word,alt)">
                <button v-if="useButtons" type="button" class="dictUseBtn" @click="controller.useDictionaryTranslation(word,alt)" :disabled="!controller.dictionaryCanUse" v-tooltip="'Insert alternate into the focused translation · Ctrl+Enter from Replace'">Use translation</button>
                <button type="button" @click="controller.removeDictionaryAltRow(word, alt)" v-tooltip="'Remove this alternate'" :aria-label="'Remove alternate ' + (alt.find || alt.replace || 'translation')">🗑️</button>
              </div>
              <details class="dictTlnote">
                <summary>TL note</summary>
                <textarea rows="3" v-model="word.tlnote" @input="controller.dictionaryEntryInput(word)" :placeholder="controller.dictionaryTemporary ? 'Translator note (temporary)' : 'Translator note (shared)'" :lang="controller.translationEditorBcp47"></textarea>
              </details>
            </div>
            <button type="button" class="dictDeleteBtn" @click="controller.removeVocab(word)" v-tooltip="'Delete this Dictionary entry'" :aria-label="'Delete Dictionary entry ' + (word.find || 'without a Find value')">🗑️</button>
          </div>
        </div>
      </div>
    `,
  };

  // Slots retain the owning editor's refs and event scope. Each surface owns its
  // placement, while the shared assistance and preview content is mounted once.
  const portal = name => ({
    name,
    props: { target: { type: String, required: true } },
    template: '<teleport :to="target"><slot></slot></teleport>',
  });
  const Assistance = portal('EditorAssistance');
  // Both modes use these native layout containers. Slots keep mode-specific
  // fields and actions in their own adapters without adding DOM wrappers.
  const WorkspaceShell = {
    name: 'EditorWorkspaceShell',
    props: { inline: Boolean, contentClass: [String, Object, Array] },
    template: `<div class="workspace" :class="{ inlineEditorMode: inline }">
      <header class="workspaceHeader"><slot name="header"></slot></header>
      <main class="workspaceContent" :class="contentClass"><slot name="content"></slot></main>
      <footer class="workspaceFooter"><slot name="footer"></slot></footer>
      <slot></slot>
    </div>`,
  };
  const FullEditorShell = {
    name: 'EditorFullShell',
    components: { 'app-notice-stack': NoticeStack },
    props: { controller: { type: Object, required: true }, previewHostId: { type: String, required: true },
      sidebarHostId: { type: String, required: true } },
    data() { return { noticeHeight: 0, previewDragHeight: null, previewMeasuredHeight: 0, previewMinHeight: 160, previewMaxHeight: 450 }; },
    computed: {
      previewStyle() {
        const height = this.previewDragHeight ?? this.controller.fullEditorPreviewHeight;
        return {
          '--editor-notice-height': this.noticeHeight + 'px',
          '--editor-preview-requested-height': Number.isFinite(height) ? height + 'px' : '',
          '--editor-preview-default-height': this.controller.ctSkillPreviewModel ? 'min(480px, 50dvh)' : this.controller.ctCurrentUnit?.sheet === 'KeywordPopups' ? 'min(360px, 40dvh)' : this.controller.gamePreviewTargetRows?.length > 1
            ? 'calc(340px * var(--density))' : 'calc(200px * var(--density))',
        };
      },
    },
    mounted() {
      this._previewObserver = new ResizeObserver(() => this.measurePreview());
      this._previewObserver.observe(this.$refs.previewPane);
      this._previewWindowResize = () => this.measurePreview();
      window.addEventListener('resize', this._previewWindowResize);
      this.measurePreview();
    },
    beforeUnmount() {
      this._previewObserver?.disconnect();
      window.removeEventListener('resize', this._previewWindowResize);
      this.finishPreviewResize();
    },
    methods: {
      measurePreview() {
        const pane = this.$refs.previewPane;
        if (!pane) return;
        const density = parseFloat(getComputedStyle(this.$el).getPropertyValue('--density')) || 1;
        this.previewMaxHeight = window.innerHeight / 2;
        this.previewMinHeight = Math.min(160 * density, this.previewMaxHeight);
        this.previewMeasuredHeight = Math.round(pane.getBoundingClientRect().height);
      },
      clampPreviewHeight(height) { return Math.max(this.previewMinHeight, Math.min(this.previewMaxHeight, height)); },
      rememberPreviewHeight(height) { this.controller.fullEditorPreviewHeight = Math.max(100, Math.min(2000, Math.round(height))); },
      startPreviewResize(event) {
        if (event.button !== 0 || this._previewDrag) return;
        this.measurePreview();
        this._previewDrag = { pointerId: event.pointerId, startY: event.clientY,
          startHeight: this.$refs.previewPane.getBoundingClientRect().height, handle: event.currentTarget };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus({ preventScroll: true });
      },
      movePreviewResize(event) {
        const drag = this._previewDrag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        this.previewDragHeight = this.clampPreviewHeight(drag.startHeight + event.clientY - drag.startY);
      },
      finishPreviewResize(event) {
        const drag = this._previewDrag;
        if (!drag || event && event.pointerId !== drag.pointerId) return;
        this._previewDrag = null;
        if (this.previewDragHeight != null) this.rememberPreviewHeight(this.previewDragHeight);
        this.previewDragHeight = null;
        if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
      },
      previewResizeKeydown(event) {
        const steps = { ArrowUp: -10, ArrowDown: 10, PageUp: -50, PageDown: 50 };
        if (!(event.key in steps) && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault(); event.stopPropagation();
        this.measurePreview();
        const height = event.key === 'Home' ? this.previewMinHeight : event.key === 'End' ? this.previewMaxHeight
          : this.$refs.previewPane.getBoundingClientRect().height + steps[event.key];
        this.rememberPreviewHeight(this.clampPreviewHeight(height));
      },
    },
    template: `<div class="editor" :class="{ clipboardHidden: controller.hideEditorClipboard, editorPreviewResizing: previewDragHeight != null }" :style="previewStyle" aria-label="Translation editor">
      <app-notice-stack v-if="$slots.notice" class="editorNotice" sticky label="Editor notices" @resize="noticeHeight = $event"><slot name="notice"></slot></app-notice-stack>
      <div class="edit"><div ref="previewPane" class="editorPreviewPane">
        <div :id="previewHostId"></div>
        <div class="editorPreviewResizeHandle" role="separator" aria-orientation="horizontal" aria-label="Preview height" tabindex="0"
          :aria-controls="previewHostId" :aria-valuemin="Math.round(previewMinHeight)" :aria-valuemax="Math.round(previewMaxHeight)" :aria-valuenow="previewMeasuredHeight"
          :aria-valuetext="previewMeasuredHeight + ' pixels'" title="Drag to resize preview · Up/Down to adjust · Home/End for minimum/maximum"
          @pointerdown.prevent="startPreviewResize" @pointermove="movePreviewResize" @pointerup="finishPreviewResize" @pointercancel="finishPreviewResize" @lostpointercapture="finishPreviewResize" @keydown="previewResizeKeydown">
          <span class="editorPreviewResizeThumb" aria-hidden="true"></span>
        </div>
      </div><slot></slot></div>
      <div :id="sidebarHostId" class="side fixed editorSidebarHost"></div>
      <div class="fixed clipboard" v-show="!controller.hideEditorClipboard">
        <textarea placeholder="📋 Clipboard" aria-label="Editor clipboard" :value="controller.editorClipboard" @change="controller.editorClipboard = $event.target.value" :lang="controller.translationEditorBcp47"></textarea>
      </div>
    </div>`,
  };
  // Components own their DOM, while controllers retain the existing editor
  // behavior. Publishing refs keeps focus, popup placement and visible reads
  // working across component and teleport boundaries.
  const sharedSurface = (name, template, teleport = false) => ({
    name,
    components: { 'app-notice': Notice },
    props: {
      controller: { type: Object, required: true },
      ...(teleport ? { target: { type: String, required: true } } : {}),
    },
    setup(props) {
      // A mode switch can replace the popup controller while retaining the
      // component. Always resolve bindings against the current prop.
      return new Proxy({}, {
        get: (_target, name) => props.controller[name],
        set: (_target, name, value) => { props.controller[name] = value; return true; },
        has: (_target, name) => name in props.controller,
        ownKeys: () => Reflect.ownKeys(props.controller),
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
      });
    },
    mounted() { this.$props.controller.registerRefs?.(this.$refs, this); },
    updated() { this.$props.controller.registerRefs?.(this.$refs, this); },
    beforeUnmount() { this.$props.controller.unregisterRefs?.(this); },
    template: teleport ? '<teleport :to="$props.target">' + template + '</teleport>' : template,
  });
  const TranslationMemory = sharedSurface('EditorTranslationMemory', String.raw`<section v-if="sideTab === 'tm'" id="tmResultsPanel" ref="tmResultsPanel" class="tmResultsPanel" tabindex="0" @keydown.stop="tmPanelKeydown" aria-label="Translation memory suggestions">
          <div class="tmToolbar"><label>Minimum match <input type="number" v-model.number="tmThreshold" min="1" max="99" aria-label="Minimum TM match percentage">%</label><button v-if="tmManageAvailable !== false" @click="openTMManager">Manage TM</button></div>
          <details v-if="ctTmPanelActive" class="tmSelectionOptions"><summary>TM options</summary><label><input type="checkbox" v-model="ctTmSelectionOpen" aria-controls="ctTmRowSelection"> Show row selection</label></details>
          <div class="tmToolbar"><span>Entry {{ (editorFocusedIndex || 0) + 1 }} · {{ tmUnits.length.toLocaleString() }} remembered</span><button v-if="tmPrefillAvailable !== false" @click="previewTMPrefill" :disabled="tmBusy || editorTranslationReadOnly">Prefill blanks…</button></div>
          <app-notice v-if="tmLocalIssue || tmIssue" class="tmIssue" tone="warning">{{ tmLocalIssue || tmIssue }}</app-notice>
          <p v-if="!tmEditorKey" class="tmEmpty">Focus an entry to see remembered translations.</p>
          <p v-else-if="!tmMatches.length" class="tmEmpty">No matching translation. Save translated entries or build TM from existing work.</p>
          <div class="tmResultList" role="listbox" aria-label="TM matches">
            <button v-for="(match, matchIndex) in tmMatches" :key="match.id" type="button" role="option" :aria-selected="tmSelectedIndex === matchIndex" :class="{ selected: tmSelectedIndex === matchIndex }" @focus="tmSelectedIndex = matchIndex" @click="tmSelectedIndex = matchIndex" @dblclick.prevent="useTMMatch(match)" v-tooltip="'Double-click to use translation'">
              <span class="tmMatchHeading"><strong>{{ match.score }}%</strong><span>{{ tmMatchLabel(match) }}</span><small>{{ tmGameLabel(match.unit.gameScope) }}</small></span>
              <span class="tmSourceSnippet">{{ tmText(match.source) }}</span><span class="tmTargetSnippet" :lang="translationEditorBcp47">{{ tmText(match.target) }}</span>
            </button>
          </div>
          <section v-if="tmSelectedMatch" class="tmMatchDetail" aria-label="Selected TM match comparison">
            <h4>Remembered English</h4><div class="tmDiff"><template v-for="(part, partIndex) in tmSelectedMatch.diff.oldSource" :key="partIndex"><span :class="{ tmRemoved: part.changed }">{{ part.text }}</span></template></div>
            <h4>Current English</h4><div class="tmDiff"><template v-for="(part, partIndex) in tmSelectedMatch.diff.currentSource" :key="partIndex"><span :class="{ tmAdded: part.changed }">{{ part.text }}</span></template></div>
            <h4>Suggested translation</h4><div class="tmTargetPreview" :lang="translationEditorBcp47">{{ tmText(tmSelectedMatch.target) }}</div>
            <ul v-if="tmSelectedMatch.warnings.length" class="tmWarnings"><li v-for="warning in tmSelectedMatch.warnings" :key="warning.code">{{ warning.message }}</li></ul>
            <p class="tmProvenance">{{ tmMatchContext(tmSelectedMatch.unit) }}<br><span v-if="tmSelectedMatch.unit.author">{{ tmSelectedMatch.unit.author.name || tmSelectedMatch.unit.author }}</span><span v-if="tmSelectedMatch.unit.provenance?.sourceHash" :title="tmSelectedMatch.unit.provenance.sourceHash"> · Source {{ tmSelectedMatch.unit.provenance.sourceHash.slice(0, 12) }}</span></p>
            <button class="tmUseButton" @click="useTMMatch()" :disabled="editorTranslationReadOnly || editorCompareActive || tmLastMatchKey !== tmEditorKey">Use translation</button>
          </section>
        </section>`);
  const lookupFocusStates = new WeakMap();
  const Lookup = sharedSurface('EditorLookup', String.raw`<section v-show="sideTab === 'lookup' && editorReady" id="editorLookupPanel" class="editorLookupPanel" aria-label="Reference lookup" @keydown.stop="lookupPanelKeydown">
          <div class="lookupControls sideControls">
            <div class="searchField lookupSearch">
              <label class="srOnly" for="editorLookupSearch">Search reference files</label>
              <input id="editorLookupSearch" type="search" ref="lookupSearchInput" v-model="lookupQuery" @input="lookupSearchChanged" :placeholder="lookupWorkbook ? 'Text, ID, or Dictionary…' : 'Filename, stat, English, or translation…'" autocomplete="off">
              <select v-if="lookupWorkbook && lookupRecent.length" class="lookupRecent" :value="''" aria-label="Recent searches" v-tooltip="'Recent searches on this device'" @change="lookupRecallQuery">
                <option value="" disabled selected>Recent</option>
                <option v-for="term in lookupRecent" :key="term" :value="term">{{ term }}</option>
              </select>
              <button type="button" class="clearSearch" @click="lookupClearSearch" :disabled="!lookupQuery">Clear</button>
              <button type="button" class="filterToggle caseSensitiveToggle" :class="{ active: lookupCaseSensitive }" @click="lookupToggleCaseSensitive" :aria-pressed="lookupCaseSensitive" aria-label="Case sensitive search" v-tooltip="'Case sensitive (Alt + C)'"><span aria-hidden="true">Aa</span></button>
              <button type="button" ref="lookupFiltersButton" class="filterToggle" :class="{ active: lookupFiltersVisible }" @click="lookupFiltersVisible = !lookupFiltersVisible" :aria-expanded="lookupFiltersVisible" aria-controls="editorLookupFilters" aria-label="Lookup filters" v-tooltip="'Lookup filters'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h2m6 0h8M4 17h8m6 0h2"></path><circle cx="9" cy="7" r="3"></circle><circle cx="15" cy="17" r="3"></circle></svg></button>
            </div>
          </div>
          <fieldset v-show="lookupFiltersVisible" id="editorLookupFilters" class="lookupFilters fileFilters" aria-label="Reference search filters">
            <div class="lookupOptions">
              <label for="editorLookupMode">Content mode<select id="editorLookupMode" v-model="lookupModeFilter"><option value="all">All modes</option><option value="statdescription" :disabled="lookupWorkbook && !lookupGroups.some(group => group.mode === 'statdescription')">StatDescription</option><option value="clienttext">ClientText</option></select></label>
              <label for="editorLookupGroup">Content group<select id="editorLookupGroup" v-model="lookupGroupFilter">
                <option v-if="!lookupWorkbook" value="">All prepared groups</option>
                <option v-else value="" :disabled="lookupModeFilter === 'statdescription' || lookupActiveLanguage !== lookupEditorLanguage">{{ lookupModeFilter === 'statdescription' || lookupActiveLanguage !== lookupEditorLanguage ? 'Choose a group' : 'Open workbook' }}</option>
                <template v-for="group in lookupGroups" :key="group.id">
                  <option v-if="!lookupWorkbook || lookupModeFilter === 'all' || lookupModeFilter === group.mode" :value="group.id">{{ lookupWorkbook ? (group.mode === 'clienttext' ? 'ClientText · ' : 'StatDescription · ') : '' }}{{ group.label }}</option>
                </template>
              </select></label>
              <label for="editorLookupLanguage">Reference language<select id="editorLookupLanguage" v-model="lookupLanguage"><option value="">{{ lookupEditorLanguage }} (editor language)</option><option v-for="language in lookupLanguages" :key="language" :value="language">{{ language }}</option></select></label>
              <label for="editorLookupScope">Search in<select id="editorLookupScope" v-model="lookupScope"><option value="all">All text</option><option value="path">Filename / ID / metadata</option><option value="english">English</option><option value="translation">Translation</option></select></label>
            </div>
            <label class="lookupTranslationFilter"><input type="checkbox" v-model="lookupTranslatedOnly"> Only with translation</label>
            <div v-if="lookupPreparationAvailable || lookupPreparing" class="lookupPreparation" ref="lookupPreparation">
              <button v-if="!lookupPreparing" type="button" @click="lookupPrepareReferences"><template v-if="lookupWorkbook">Prepare</template><template v-else>Prepare missing references<template v-if="lookupMissingReferenceCount"> ({{ lookupMissingReferenceCount }})</template></template></button>
              <template v-else><span role="status">Preparing reference groups…</span><button type="button" @click="lookupCancelPreparation">Cancel</button></template>
            </div>
            <app-notice v-if="lookupPreparationError" class="cloudWarning" tone="error">{{ lookupPreparationError }}</app-notice>
          </fieldset>
            <div class="lookupPagination sidePagination" aria-label="Reference result pages">
              <span class="lookupRange" role="status">{{ lookupRangeLabel }}</span>
              <span v-if="lookupCopyStatus" role="status" class="lookupCopyStatus" tabindex="0" v-tooltip="lookupCopyStatus">{{ lookupCopyStatus }}</span>
              <button type="button" @click="lookupGoToPage(lookupPage - 1, $event)" :disabled="lookupPage <= 1" aria-label="Previous reference results" v-tooltip="'Previous reference results'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"></path></svg></button>
              <button type="button" @click="lookupGoToPage(lookupPage + 1, $event)" :disabled="lookupPage >= lookupPageCount" aria-label="Next reference results" v-tooltip="'Next reference results'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"></path></svg></button>
            </div>
          <div class="lookupBody">
          <div class="lookupResults" ref="lookupResultsList" tabindex="0" aria-label="Reference search results">
            <app-notice v-if="lookupWorkbook && !lookupFiltersVisible && lookupPreparationError" class="cloudWarning" tone="error">{{ lookupPreparationError }}</app-notice>
            <p v-if="lookupWorkbook && !lookupSessionAllowed" class="lookupEmpty">This workbook is unavailable to the selected account or language.</p>
            <p v-else-if="lookupWorkbook && !lookupGroupReady" class="lookupEmpty">Choose a reference group in Lookup filters. Dictionary results are still available.</p>
            <p v-else-if="lookupWorkbook && lookupMissingReferenceCount && !lookupPreparing" class="lookupEmpty">{{ lookupPreparationAvailable ? 'Select Prepare in Lookup filters to search this group.' : 'Connect to prepare this group.' }}</p>
            <p v-else-if="lookupScanning" class="lookupEmpty" role="status">Indexing the selected workbook…</p>
            <button v-for="result in lookupVisibleResults" :key="result.key || result.filepath" type="button" class="lookupResult" :class="{ active: result.active }" :aria-pressed="result.active" @click="lookupSelect(result.key || result.filepath)">
              <small v-if="result.count > 1" class="lookupPairCount">{{ result.count }} matches</small>
              <strong><template v-for="(part, pi) in result.filepathParts" :key="pi"><mark v-if="part.matched" class="lookupQueryMatch">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></strong>
              <small v-if="result.groupLabel">{{ result.mode === 'clienttext' ? 'ClientText' : 'StatDescription' }} · {{ result.groupLabel }}</small>
              <small v-else-if="result.mode === 'dictionary'">Dictionary · {{ result.language }}</small>
              <span v-if="result.metadataParts?.length" class="lookupResultStats"><template v-for="(part, pi) in result.metadataParts" :key="pi"><mark v-if="part.matched" class="lookupQueryMatch">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
              <span v-if="result.statsParts.length" class="lookupResultStats">{{ result.mode === 'clienttext' ? 'Metadata' : 'Stat' }}: <template v-for="(part, pi) in result.statsParts" :key="pi"><mark v-if="part.matched" class="lookupQueryMatch">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
              <span class="lookupResultEnglish" lang="en"><template v-for="(part, pi) in result.englishParts" :key="pi"><mark v-if="part.matched" class="lookupQueryMatch">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template><template v-if="!result.englishPreview">(No English text)</template></span>
              <span :lang="result.mode === 'dictionary' ? translationEditorBcp47 : lookupReferenceBcp47"><template v-for="(part, pi) in result.translationParts" :key="pi"><mark v-if="part.matched" class="lookupQueryMatch">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template><template v-if="!result.translationPreview">(No translation)</template></span>
            </button>
            <p v-if="!lookupHasAppliedQuery" class="lookupEmpty">{{ lookupWorkbook ? 'Search the selected group and Dictionary.' : 'Enter a query to search reference files.' }}</p>
            <p v-else-if="!lookupResultCount && !lookupScanning && !lookupPreparing && lookupGroupReady && !lookupMissingReferenceCount" class="lookupEmpty">No reference files match. Try another search or language.</p>
          </div>
          <section class="lookupReference" ref="lookupReference" tabindex="0" aria-label="Selected reference">
            <template v-if="lookupSelectedReference">
              <div v-if="lookupSelectedPair" class="lookupRecordPicker">
                <label for="editorLookupRecord">Choose a match ({{ lookupSelectedPair.count }})</label>
                <template v-if="lookupSelectedPair.pages > 1">
                  <button type="button" :disabled="lookupSelectedPair.page <= 1" @click="lookupRecordPage = lookupSelectedPair.page - 1" aria-label="Previous matching records">‹</button>
                  <span>{{ lookupSelectedPair.page }} / {{ lookupSelectedPair.pages }}</span>
                  <button type="button" :disabled="lookupSelectedPair.page >= lookupSelectedPair.pages" @click="lookupRecordPage = lookupSelectedPair.page + 1" aria-label="Next matching records">›</button>
                </template>
                <select id="editorLookupRecord" :value="lookupSelectedKey" @change="lookupSelect($event.target.value, true)">
                  <option v-if="!lookupSelectedPair.items.some(item => item.key === lookupSelectedKey)" disabled :value="lookupSelectedKey">Choose a record on this page</option>
                  <option v-for="item in lookupSelectedPair.items" :key="item.key" :value="item.key">{{ item.label }}</option>
                </select>
              </div>
              <header><h3>{{ lookupSelectedReference.filepath }}</h3><p v-if="lookupSelectedReference.isDNT">Do not translate</p><details v-if="lookupSelectedReference.stats.length"><summary>Stat identifiers</summary><pre class="lookupStats">{{ lookupSelectedReference.stats.join('\n') }}</pre></details></header>
              <ct-context :host="$props.controller" :items="lookupSelectedReference.referenceMetadata || []"></ct-context>
              <section v-if="lookupSelectedReference.developerNotes" class="lookupReferenceBlock"><div class="lookupTextLabel"><span>Developer notes</span><button type="button" @click="lookupCopyText(lookupSelectedReference.developerNotes, 'developer notes')" aria-label="Copy developer notes">Copy</button></div><pre class="lookupText">{{ lookupSelectedReference.developerNotes }}</pre></section>
              <article v-for="block in lookupSelectedReference.blocks" :key="block.index" class="lookupReferenceBlock">
                <h4 class="lookupTextLabel"><span>{{ block.label || ('Block ' + (block.index + 1)) }}<span v-if="block.form"> · {{ block.form }}</span><span v-if="block.isTable"> · Table (@ separates columns)</span></span>
                  <button v-if="lookupWorkbook && lookupSelectedReference.mode === 'clienttext'" type="button" @click="lookupCompareVersion($event)">Compare version</button>
                </h4>
                <div class="lookupTextPair">
                  <section><div class="lookupTextLabel"><span>English</span><button type="button" :disabled="!block.english" :aria-label="'Copy English text, ' + (block.label || ('Block ' + (block.index + 1)))" @click="lookupCopyText(block.english, 'English text')">Copy</button></div><pre class="lookupText" lang="en">{{ block.english || '(No English text)' }}</pre></section>
                  <section><div class="lookupTextLabel"><span>{{ lookupSelectedReference.lang }}</span><button type="button" :disabled="!block.translation" :aria-label="'Copy ' + lookupSelectedReference.lang + ' text, ' + (block.label || ('Block ' + (block.index + 1)))" @click="lookupCopyText(block.translation, lookupSelectedReference.lang + ' text')">Copy</button></div><pre class="lookupText" :lang="lookupSelectedReference.mode === 'dictionary' ? translationEditorBcp47 : lookupReferenceBcp47">{{ block.translation || '(No translation)' }}</pre></section>
                </div>
              </article>
              <p v-if="!lookupSelectedReference.blocks.length" class="lookupEmpty">This file has no text blocks.</p>
            </template>
            <p v-else class="lookupEmpty">Select a result to read its full text. You can select and copy reference text.</p>
          </section>
          </div>
        </section>`);
  Lookup.mixins = [{
    mounted() { lookupFocusStates.set(this, { scope: this.$props.controller.lookupSessionKey, pending: null }); },
    beforeUpdate() {
      const state = lookupFocusStates.get(this), host = this.$props.controller, panel = this.$el;
      if (!state) return;
      state.pending = null;
      const doc = panel?.ownerDocument, active = doc?.activeElement;
      if (state.scope !== host.lookupSessionKey || !host.lookupPanelActive || !host.editorReady
        || doc?.hasFocus?.() === false || !panel?.contains(active)) return;
      const target = active.closest('.lookupResults, .lookupPagination') ? 'lookupResultsList'
        : active.closest('.lookupReference') ? 'lookupReference' : active.closest('.lookupFilters') ? 'lookupFiltersButton' : 'lookupSearchInput';
      state.pending = { element: active, scope: state.scope, panel, doc, target };
    },
    updated() {
      const state = lookupFocusStates.get(this), host = this.$props.controller;
      if (!state) return;
      const pending = state.pending; state.pending = null; state.scope = host.lookupSessionKey;
      if (!pending || pending.scope !== state.scope || !host.lookupPanelActive || !host.editorReady
        || pending.panel !== this.$el || !pending.panel.isConnected || pending.doc.hasFocus?.() === false) return;
      const old = pending.element;
      // Restore only focus lost by this render. A user-selected external target,
      // a still-valid control, a closed tool or a replacement session owns focus.
      if (old.isConnected && !old.disabled && !old.closest('[inert]') && old.getClientRects().length) return;
      const active = pending.doc.activeElement;
      if (active && active !== old && active !== pending.doc.body && active !== pending.doc.documentElement) return;
      const target = this.$refs[pending.target] || this.$refs.lookupSearchInput;
      if (target?.isConnected && !target.disabled && !target.closest('[inert]') && target.getClientRects().length) target.focus({ preventScroll: true });
    },
    beforeUnmount() { lookupFocusStates.delete(this); },
  }];
  const Comments = sharedSurface('EditorComments', String.raw`<section v-if="sideTab === 'comments' && editorReady" class="fileCommentsPanel" aria-label="File comments" @keydown.stop>
          <header class="commentsPanelHeader"><div><h2>File comments</h2><p class="commentsFilepath">{{ commentsFileLabel || commentsFilepath }}</p></div></header>
          <p v-if="!commentsEligible && commentsUnavailableReason" class="commentsEmpty">{{ commentsUnavailableReason }}</p>
          <template v-else>
            <app-notice v-if="commentsFileError" class="commentsError" tone="error">{{ commentsFileError }}</app-notice>
            <app-notice v-if="commentsUnreadError" class="commentsError" tone="error">{{ commentsUnreadError }}</app-notice>
            <div ref="commentsFileList" class="commentsList" tabindex="0" aria-label="Comments on this file" :aria-busy="commentsFileBusy">
              <article v-for="comment in commentsFileItems" :key="comment.id" class="commentCard" :class="{ unread: comment.unread }" :data-comment-id="comment.id" data-comments-surface="file">
                <div class="commentByline"><strong>{{ comment.actorName }}</strong><span v-if="comment.language" class="commentLanguage" title="Comment language">{{ comment.language }}</span><span v-if="commentsIsGlobal(comment)" class="commentScope">All languages</span></div>
                <div class="commentMeta"><span v-if="comment.unread" class="commentUnreadLabel">Unread</span><time>{{ commentsTime(comment) }}</time><span v-if="commentsDifferentHash(comment)" class="commentVersionIcon" tabindex="0" role="img" :aria-label="'Different version. This comment was posted from another source version. Source hash: ' + comment.sourceHash" v-tooltip="'Different version. This comment was posted from another source version.\nSource hash: ' + comment.sourceHash"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><path class="commentVersionSymbol" d="M11 6h2v2h-2zM11 10h2v7h-2z"></path></svg></span></div>
                <p class="commentBody">{{ comment.body }}</p>
              </article>
              <p v-if="commentsFileFeed.loaded && !commentsFileItems.length && !commentsFileError" class="commentsEmpty">No comments yet. Share a thought about this file.</p>
              <button v-if="commentsFileHasMore" type="button" class="commentsLoadMore" @click="commentsLoadMoreFile" :disabled="commentsFileFeed.loadingMore">Load older comments</button>
            </div>
            <form class="commentsComposer" @submit.prevent="commentsSubmit">
              <textarea id="fileCommentDraft" v-model="commentsFileDraft" rows="3" maxlength="10000" aria-label="Add a comment" placeholder="Add a comment..." :disabled="!commentsCanPost" @keydown.ctrl.enter.prevent="commentsSubmit" @keydown.meta.enter.prevent="commentsSubmit"></textarea>
              <p v-if="!commentsIdentity.sourceHash" class="commentsEmpty">Load a source version to post a comment.</p>
              <app-notice v-if="commentsPostError" class="commentsError" tone="error">{{ commentsPostError }}</app-notice>
              <div class="commentsComposerActions">
                <label class="commentsScopeOption"><input type="checkbox" v-model="commentsFileAllLanguages" :disabled="!commentsCanPost || commentsPosting">Post to all languages</label>
                <button type="submit" class="btnPrimary" :disabled="!commentsCanPost || commentsPosting || !commentsFileDraft.trim()">{{ commentsPosting ? 'Posting…' : 'Post comment' }}</button>
              </div>
            </form>
          </template>
        </section>`);
  const History = sharedSurface('EditorHistory', String.raw`<div v-if="sideTab === 'history' && editorReady && !historyClientText" class="historyPanel">
          <div v-if="!editorCurrentEditingDesc" class="historyEmpty">Open a file to see history</div>
          <div v-else>
            <div class="historyMeta">
              <div class="historyTitle">{{ editorCurrentEditingDesc.filename }}</div>
              <p class="collaborationLocalHistoryLabel">Local history · saved in this browser</p>
              <label class="collaborationLocalHistoryLabel"><input type="checkbox" v-model="historyIncludeLegacy" @change="refreshHistory"> Show legacy local references</label>
              <p v-if="historyIncludeLegacy" class="collaborationLocalHistoryLabel">Older or ambiguous source records are retained for comparison. These reference copies cannot be restored directly into this version.</p>
              <button class="collaborationHistoryButton" @click="collaborationOpenHistory(editorCurrentEditingDesc.filepath)" :disabled="!collaborationAvailable" v-tooltip="collaborationAvailable ? 'View shared translation changes for this source version' : 'Sign in with language access and load a matching source version'">Shared translation history</button>
              <div class="historySubtitle">
                <button class="historyModeBtn" :class="{ active: historyMode === 'translation' }" @click="setHistoryMode('translation')">Translation</button>
                <button class="historyModeBtn" :class="{ active: historyMode === 'source' }" @click="setHistoryMode('source')">Source</button>
                <span>{{ historyMode === 'source' ? 'English' : lang }}</span>
              </div>
            </div>
            <div v-if="historyLoading" class="historyLoading">Loading…</div>
            <div v-else>
              <app-notice v-if="sdHistorySourceError" tone="error">{{ sdHistorySourceError }}</app-notice>
              <div class="historyList">
                <div v-for="rev in historyItems" :key="rev.id" class="historyItem" :class="{ selectedA: historySelectedA && historySelectedA.id === rev.id, selectedB: historySelectedB && historySelectedB.id === rev.id }">
                  <button class="historyPick" :class="{ current: String(rev.note || '').includes('(current)') }" @click="pickHistoryRevision(rev)" :disabled="!!entryAlignment">{{ formatHistoryTime(rev.savedAt) }} {{ rev.note ? (' ' + rev.note) : '' }}</button>
                  <button v-if="historyMode !== 'source' && !rev.legacyReference && !rev.incompleteRecovery" class="historyRestore" v-tooltip="'Restore this saved translation'" :aria-label="'Restore translation saved ' + formatHistoryTime(rev.savedAt)" @click="restoreHistoryRevision(rev)" :disabled="!!entryAlignment">↩</button>
                  <button v-if="historyMode !== 'source' && (rev.incompleteRecovery || String(rev.note || '').startsWith('Before entry alignment'))" type="button" @click="alignHistoryRevision(rev)" :disabled="editorSaving || !!entryAlignment">{{ rev.incompleteRecovery ? 'Recover into draft' : 'Align these blocks' }}</button>
                </div>
                <div v-if="historyItems.length === 0" class="historyEmpty">No revisions yet</div>
              </div>
              <div class="historyCompareBar" v-if="historyItems.length > 0">
                <button @click="clearHistorySelection()">Clear</button>
                <span v-if="!historySelectedB">Click a revision to compare against current</span>
                <span v-else>Comparing current → {{ formatHistoryTime(historySelectedB.savedAt) }}</span>
              </div>
              <div v-if="historyDiffHtml" class="historyDiff" v-html="historyDiffHtml"></div>
            </div>
          </div>
        </div>`);
  const Tools = sharedSurface('EditorTools', String.raw`<div class="side sharedEditorSidebar" ref="editorSide" data-inline-focus-surface @focusout="inlineRowFocusOut" :inert="!editorReady" :class="{ ctTools: historyClientText, commentsActive: sideTab === 'comments', lookupActive: sideTab === 'lookup', relatedSkillPreviewActive: !editorVisible && sideTab === 'preview' && ctActive && ctSkillChoices?.length > 1 }">
        <div class="sideHeader">
          <div class="sideTabs">
            <button class="tabBtn" :class="{ active: sideTab === 'dictionary' }" @click="sideTab = 'dictionary'">📚 Dictionary</button>
            <button type="button" class="tabBtn lookupTab" :class="{ active: sideTab === 'lookup' }" @click="openEditorLookup" :aria-pressed="sideTab === 'lookup'" aria-controls="editorLookupPanel"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"></circle><path d="m16 16 5 5"></path></svg> Lookup</button>
            <button type="button" class="tabBtn" :class="{ active: sideTab === 'tm' }" @click="sideTab = 'tm'" aria-controls="tmResultsPanel">TM<span v-if="tmConflicts.length"> ⚡ {{ tmConflicts.length }}</span></button>
            <button v-if="editorVisible && !historyClientText" class="tabBtn" :class="{ active: sideTab === 'history' }" @click="sideTab = 'history'">🕒 History</button>
            <button v-if="!editorVisible" type="button" class="tabBtn" :class="{ active: sideTab === 'preview' }" @click="sideTab = 'preview'">Preview</button>
            <button class="tabBtn commentsTab" :class="{ active: sideTab === 'comments' }" @click="sideTab = 'comments'" :aria-label="'Comments' + (commentsFileUnread ? ', ' + commentsFileUnread + ' unread' : '')"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4h16v13H8l-4 4V4Z"></path><path d="M7 8h10M7 11h10M7 14h7"></path></svg> Comments<span v-if="commentsFileUnread" class="commentsUnreadBadge" aria-hidden="true">{{ commentsBadge(commentsFileUnread) }}</span></button>
          </div>
          <div v-if="sideTab === 'dictionary'" class="dictionaryControls sideControls">
            <div class="sideSearchRow"><input class="sideFilter" type="search" v-model="dictionaryFilter" ref="dictionaryFilterInput" placeholder="Search dictionary…" aria-label="Search dictionary entries" @keydown.esc="dictionaryFilter = ''"><button type="button" @click="sideAddClicked()" :disabled="!(dictionaryReady ?? editorReady)" v-tooltip="'Add a Dictionary entry'">Add entry</button></div>
            <div class="dictionaryPagination sidePagination" aria-label="Dictionary pages">
              <span><template v-if="editorReady">{{ dictionaryRangeLabel }}<template v-if="editorCurrentEditingDesc"> · Matches in this file first</template></template><template v-else>&nbsp;</template></span>
              <button type="button" @click="setDictionaryPage(Math.min(dictionaryPage, dictionaryPageCount) - 1)" :disabled="!editorReady || dictionaryPage <= 1" aria-label="Previous dictionary page">Previous</button>
              <button type="button" @click="setDictionaryPage(dictionaryPage + 1)" :disabled="!editorReady || dictionaryPage >= dictionaryPageCount" aria-label="Next dictionary page">Next</button>
            </div>
          </div>
        </div>

        <div v-show="!editorVisible && sideTab === 'preview'" id="inlineEditorPreviewHost" class="inlinePreviewHost"></div>
        <editor-dictionary-entries v-if="sideTab === 'dictionary'" :controller="$props.controller"></editor-dictionary-entries>

        <editor-translation-memory-panel :controller="$props.controller"></editor-translation-memory-panel>
        <editor-lookup-panel :controller="$props.controller"></editor-lookup-panel>
        <editor-comments-panel :controller="$props.controller"></editor-comments-panel>
        <editor-history-panel :controller="$props.controller"></editor-history-panel>
      </div>`, true);
  Tools.components = { 'editor-translation-memory-panel': TranslationMemory, 'editor-lookup-panel': Lookup, 'editor-comments-panel': Comments, 'editor-history-panel': History };
  const PreviewAudio = {
    name: 'EditorPreviewAudio',
    props: { segment: { type: Object, required: true }, controller: { type: Object, required: true } },
    methods: {
      showTooltip(event, text) { this.controller.showTooltip?.(event, text); },
      hideTooltip() { this.controller.hideTooltip?.(); },
    },
    template: String.raw`<span class="gamePreviewAudioMarker" :data-audio-marker="segment.full" tabindex="0" role="img" :aria-label="segment.tooltip" v-tooltip="segment.tooltip"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 9h4l5-4v14l-5-4H3z"></path><path d="M19 6v7"></path><circle class="gamePreviewAudioDot" cx="19" cy="17" r="1"></circle></svg></span>`,
  };
  const SharedPreview = sharedSurface('EditorPreview', String.raw`<div class="gamePreviewStrip" :class="{ 'gamePreviewStrip--variants': gamePreviewTargetRows.length > 1, 'gamePreviewStrip--split': gamePreviewFullEditor && ctActive, 'gamePreviewStrip--source-hidden': hideSourceInPreviewPanel }">
          <div v-if="gamePreviewFullEditor && !ctActive" class="gamePreviewToolbar twoSided">
            <span class="gamePreviewLabel">Preview size</span>
            <div class="gamePreviewFrameBtns">
              <button type="button" class="gamePreviewFrameBtn" :class="{ active: gamePreviewFrame === 's' }" :aria-pressed="gamePreviewFrame === 's'" v-tooltip="'Use a small preview frame'" @click="setGamePreviewFrame('s')">Small</button>
              <button type="button" class="gamePreviewFrameBtn" :class="{ active: gamePreviewFrame === 'm' }" :aria-pressed="gamePreviewFrame === 'm'" v-tooltip="'Use a medium preview frame'" @click="setGamePreviewFrame('m')">Medium</button>
              <button type="button" class="gamePreviewFrameBtn" :class="{ active: gamePreviewFrame === 'l' }" :aria-pressed="gamePreviewFrame === 'l'" v-tooltip="'Use a large preview frame'" @click="setGamePreviewFrame('l')">Large</button>
            </div>
          </div>
          <div class="gamePreviewMainRow">
            <div class="gamePreviewFrameWrap">
              <div class="gamePreviewFramesColumn">
                <div v-if="!hideSourceInPreviewPanel" class="gamePreviewSourcePane" :tabindex="gamePreviewFullEditor ? 0 : undefined" :role="gamePreviewFullEditor ? 'region' : undefined" :aria-label="gamePreviewFullEditor ? 'English preview' : undefined">
                <div class="gamePreviewLine">
                  <div class="gamePreviewLineLabel">EN</div>
                  <keyword-sheet-preview v-if="ctActive && ctCurrentUnit?.sheet==='KeywordPopups'" :host="$root"></keyword-sheet-preview>
                  <client-text-skill-card v-else-if="ctActive && ctSkillPreviewModel" :host="$root" :model="ctSkillPreviewModel"></client-text-skill-card>
                  <div v-else class="gamePreviewWindow" :class="['gamePreviewWindow--' + gamePreviewFrame, { 'gamePreviewWindow--dialogue': gamePreviewIsDialogue }]" :style="{ fontFamily: gamePreviewSourceFontFamily, color: gamePreviewDefaultTextColor }">
                    <template v-for="(seg, si) in gamePreviewAudioSegments(gamePreviewDisplaySource)" :key="'gps-' + si + '-' + seg.type + (seg.type === 'var' ? seg.key : '')">
                      <span v-if="seg.type === 'text'" class="gamePreviewText" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle">{{ seg.text }}</span>
                      <span v-else-if="seg.type === 'kw'" class="gamePreviewKw" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle" tabindex="0" role="button" aria-haspopup="dialog"
                        @mouseenter="previewKeywordEnter?.($event,seg,false)" @mouseleave="previewKeywordLeave?.($event)"
                        @focus="previewKeywordEnter?.($event,seg,false)" @blur="previewKeywordLeave?.($event)"
                        @click.stop="previewKeywordActivate?.($event,seg,false)" @keydown.enter.prevent.stop="previewKeywordActivate?.($event,seg,false)" @keydown.space.prevent.stop="previewKeywordActivate?.($event,seg,false)">
                        <template v-if="seg.parts"><template v-for="(part, pi) in seg.parts" :key="'gps-part-' + si + '-' + pi">
                          <span v-if="part.type === 'text'" class="gamePreviewText" :class="part.decorTag ? 'gamePreviewDecor--' + part.decorTag : ''" :style="part.decorStyle">{{ part.text }}</span>
                          <span v-else-if="part.type === 'var'" class="gamePreviewVarDisplay" :class="part.decorTag ? 'gamePreviewDecor--' + part.decorTag : ''" :style="part.decorStyle">
                            <span class="gamePreviewVarValue" v-tooltip="part.full">{{ part.prefix + (gamePreviewVarValues[part.key] ?? defaultPreviewVarValue(part.key)) }}</span><span v-if="part.trailingPercent" class="gamePreviewVarPct">%</span>
                          </span>
                          <br v-else-if="part.type === 'break'" class="gamePreviewBreak">
                        </template></template><template v-else>{{ gamePreviewKeywordText(seg) }}</template>
                      </span>
                      <span v-else-if="seg.type === 'var'" class="gamePreviewVarDisplay" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle">
                        <span class="gamePreviewVarValue" v-tooltip="seg.full">{{ seg.prefix + gamePreviewVarValues[seg.key] }}</span><span v-if="seg.trailingPercent" class="gamePreviewVarPct">%</span>
                      </span>
                      <editor-preview-audio v-else-if="seg.type === 'audio'" :segment="seg" :controller="$props.controller"></editor-preview-audio>
                      <ct-audio-controls v-else-if="seg.type === 'playback'" :host="$props.controller" :indices="seg.tracks" preview></ct-audio-controls>
                      <span v-else-if="seg.type === 'continue'" class="gamePreviewContinue">Continue</span>
                      <span v-else-if="seg.type === 'rightAlign'" class="gamePreviewRightAlign"></span>
                      <span v-else-if="seg.type === 'break' && gamePreviewSourceIsTable" class="gamePreviewBreak"></span>
                      <br v-else-if="seg.type === 'break'" class="gamePreviewBreak">
                    </template>
                    <span v-if="gamePreviewDisplaySource.length === 0" class="gamePreviewEmpty">(empty)</span>
                  </div>
                </div>
                </div>
                <div class="gamePreviewTargetPane" :tabindex="gamePreviewFullEditor ? 0 : undefined" :role="gamePreviewFullEditor ? 'region' : undefined" :aria-label="gamePreviewFullEditor ? 'Translation preview' : undefined">
                <template v-for="row in gamePreviewTargetRows" :key="row.key">
                <div v-if="row.label" class="gamePreviewVariantLabel">{{ row.label }}</div>
                <div class="gamePreviewLine" :data-preview-variant="row.key">
                  <div class="gamePreviewLineLabel">{{ translationEditorBcp47 || lang || 'TL' }}</div>
                  <keyword-sheet-preview v-if="ctActive && ctCurrentUnit?.sheet==='KeywordPopups'" :host="$root" translated></keyword-sheet-preview>
                  <client-text-skill-card v-else-if="ctActive && ctSkillPreviewModel" :host="$root" :model="ctSkillPreviewModel" translated></client-text-skill-card>
                  <div v-else class="gamePreviewWindow" :class="['gamePreviewWindow--' + gamePreviewFrame, { 'gamePreviewWindow--dialogue': gamePreviewIsDialogue }]" :style="{ fontFamily: gamePreviewFontFamily, color: gamePreviewDefaultTextColor }">
                    <template v-for="(seg, si) in row.segments" :key="'gp-' + si + '-' + seg.type + (seg.type === 'var' ? seg.key : '')">
                      <span v-if="seg.type === 'text'" class="gamePreviewText" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle">{{ seg.text }}</span>
                      <span v-else-if="seg.type === 'kw'" class="gamePreviewKw" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle" tabindex="0" role="button" aria-haspopup="dialog"
                        @mouseenter="previewKeywordEnter?.($event,seg,true)" @mouseleave="previewKeywordLeave?.($event)"
                        @focus="previewKeywordEnter?.($event,seg,true)" @blur="previewKeywordLeave?.($event)"
                        @click.stop="previewKeywordActivate?.($event,seg,true)" @keydown.enter.prevent.stop="previewKeywordActivate?.($event,seg,true)" @keydown.space.prevent.stop="previewKeywordActivate?.($event,seg,true)">
                        <template v-if="seg.parts"><template v-for="(part, pi) in seg.parts" :key="'gp-part-' + si + '-' + pi">
                          <span v-if="part.type === 'text'" class="gamePreviewText" :class="part.decorTag ? 'gamePreviewDecor--' + part.decorTag : ''" :style="part.decorStyle">{{ part.text }}</span>
                          <span v-else-if="part.type === 'var'" class="gamePreviewVarDisplay" :class="part.decorTag ? 'gamePreviewDecor--' + part.decorTag : ''" :style="part.decorStyle">
                            <span class="gamePreviewVarValue" v-tooltip="part.full">{{ part.prefix + (gamePreviewVarValues[part.key] ?? defaultPreviewVarValue(part.key)) }}</span><span v-if="part.trailingPercent" class="gamePreviewVarPct">%</span>
                          </span>
                          <br v-else-if="part.type === 'break'" class="gamePreviewBreak">
                        </template></template><template v-else>{{ gamePreviewKeywordText(seg) }}</template>
                      </span>
                      <span v-else-if="seg.type === 'var'" class="gamePreviewVarDisplay" :class="seg.decorTag ? 'gamePreviewDecor--' + seg.decorTag : ''" :style="seg.decorStyle">
                        <span class="gamePreviewVarValue" v-tooltip="seg.full">{{ seg.prefix + gamePreviewVarValues[seg.key] }}</span><span v-if="seg.trailingPercent" class="gamePreviewVarPct">%</span>
                      </span>
                      <editor-preview-audio v-else-if="seg.type === 'audio'" :segment="seg" :controller="$props.controller"></editor-preview-audio>
                      <span v-else-if="seg.type === 'continue'" class="gamePreviewContinue">Continue</span>
                      <span v-else-if="seg.type === 'rightAlign'" class="gamePreviewRightAlign"></span>
                      <span v-else-if="seg.type === 'break' && gamePreviewTargetIsTable" class="gamePreviewBreak"></span>
                      <br v-else-if="seg.type === 'break'" class="gamePreviewBreak">
                    </template>
                    <span v-if="row.segments.length === 0" class="gamePreviewEmpty">(empty)</span>
                  </div>
                </div>
                </template>
                </div>
              </div>
            </div>
            <div class="gamePreviewVarsColumn" :class="{ isEmpty: gamePreviewVarKeyList.length === 0 && !(ctActive && ctPossessivePreviewForms) }">
              <div class="gamePreviewVarsPanel" :class="{ isEmpty: gamePreviewVarKeyList.length === 0 && !(ctActive && ctPossessivePreviewForms) }">
                <template v-if="ctActive && ctPossessivePreviewForms">
                  <label class="gamePreviewVarField"><span class="gamePreviewVarLabel">Example</span>
                    <select class="gamePreviewVarInput" :value="ctPreviewAffixes.example" aria-label="Affix example" @change="ctSetPreviewAffixExample($event.target.value)">
                      <option v-for="example in ctPreviewAffixExamples" :key="example.key" :value="example.key">{{ example.label }}</option>
                    </select>
                  </label>
                  <label class="gamePreviewVarField"><span class="gamePreviewVarLabel">Prefix</span>
                    <input type="text" class="gamePreviewVarInput" v-model="ctPreviewAffixes.prefix" :lang="translationEditorBcp47" aria-label="Preview prefix">
                  </label>
                  <label class="gamePreviewVarField"><span class="gamePreviewVarLabel">Suffix</span>
                    <input type="text" class="gamePreviewVarInput" v-model="ctPreviewAffixes.suffix" :lang="translationEditorBcp47" aria-label="Preview suffix">
                  </label>
                </template>
                <div v-if="gamePreviewVarKeyList.length === 0 && !(ctActive && ctPossessivePreviewForms)" class="gamePreviewVarField gamePreviewVarsPlaceholder">
                  <div class="gamePreviewVarLabel">{}</div>
                  <div class="gamePreviewVarInput gamePreviewVarInputPlaceholder">No variables</div>
                </div>
                <template v-if="gamePreviewVarKeyList.length">
                  <button v-if="ctActive && ctSkillVariableKeys?.length" type="button" class="ctSkillResetExamples" @click="ctResetSkillExamples">Reset preview examples</button>
                  <div class="gamePreviewVarField" v-for="k in gamePreviewVarKeyList" :key="'gp-var-field-' + k">
                    <label class="gamePreviewVarLabel"><skill-card-text v-if="ctActive && ctSkillVariableKeys?.includes(k)" :host="$root" :text="ctSkillExampleLabel(k).text" :translated="ctSkillExampleLabel(k).translated"></skill-card-text><template v-else>{{ '{' + k + '}' }}</template></label>
                    <input type="text" class="gamePreviewVarInput" v-model="gamePreviewVarValues[k]" :lang="translationEditorBcp47"
                      :aria-invalid="ctActive && ctSkillPreviewModel?.invalidExampleKeys.includes(k) || undefined"
                      :aria-label="ctActive && ctSkillVariableKeys?.includes(k) ? 'Preview example: '+k.split(':')[1] : 'Variable {' + k + '}'">
                  </div>
                </template>
              </div>
            </div>
          </div>
          <label v-if="ctActive && ctSkillChoices?.length > 1" class="ctSkillRelatedChoice"><span>Related skill</span><select :value="ctSkillSelectedId" @change="ctSkillRelatedId=$event.target.value"><option value="">Choose a related skill</option><option v-for="card in ctSkillChoices" :key="card.id" :value="card.id">{{card.title.source}} · {{card.itemTitle.source}}</option></select></label>
        </div>`, true);
  SharedPreview.components = { 'editor-preview-audio': PreviewAudio };
  const Autocomplete = sharedSurface('EditorAutocomplete', String.raw`<div v-if="hlPopup.visible" class="hlPopupBackdrop" data-inline-focus-surface @focusout="inlineRowFocusOut" @mousedown="closeHlPopup">
        <div class="hlPopup" ref="hlPopupPanel" :style="{ left: hlPopup.x + 'px', top: hlPopup.y + 'px', width: hlPopup.width + 'px', maxHeight: hlPopup.maxHeight ? hlPopup.maxHeight + 'px' : '' }" @mousedown.stop>
          <input class="hlPopupFilter" type="text" ref="hlPopupFilter" v-model="hlPopup.filter" placeholder="Filter highlights" aria-label="Filter highlights" aria-autocomplete="list" aria-controls="sharedEditorAutocompleteList" :aria-expanded="hlPopup.visible" :aria-activedescendant="hlPopup.filtered.length ? 'sharedEditorAutocompleteOption-' + hlPopup.selectedIndex : undefined" @keydown="hlPopupFilterKeydown" @input="applyHlPopupFilter">
          <div id="sharedEditorAutocompleteList" class="hlPopupList" role="listbox" aria-label="Highlights">
            <div v-for="(item, i) in hlPopup.filtered" :id="'sharedEditorAutocompleteOption-' + i" :key="i" class="hlPopupItem" role="option" :aria-selected="i === hlPopup.selectedIndex" :class="{ active: i === hlPopup.selectedIndex, alt: item.isAlt, exact: item.exactMatch, mustCreate: item.mustCreate }" @mouseenter="hlPopup.selectedIndex = i" @mousedown.prevent="insertHlPopupItem(item)">
              <span class="hlPopupItemLabel">{{ item.label }}</span>
              <span v-if="i === hlPopup.selectedIndex && hlPopupCtrlEnterPillText(item)" class="hlPopupHotkeyPill">{{ hlPopupCtrlEnterPillText(item) }}</span>
            </div>
            <div v-if="hlPopup.filtered.length === 0" class="hlPopupEmpty">No highlights</div>
          </div>
        </div>
        <aside v-if="hlPopupTlnote || $root.keywordAutocomplete" class="hlPopupDetails" :style="autocompleteDetailsStyle?.(hlPopup) || { left: hlPopup.noteX + 'px', top: hlPopup.noteY + 'px', width: hlPopup.noteWidth + 'px', maxHeight: hlPopup.noteMaxHeight + 'px' }" aria-label="Suggestion details" @mousedown.stop>
        <div v-if="hlPopupTlnote" class="hlPopupTlnote" :style="{ maxHeight: hlPopup.noteMaxHeight * ($root.keywordAutocomplete ? 0.4 : 1) + 'px' }" role="note" aria-label="TL note">
          <strong>TL note</strong>
          <div class="hlPopupTlnoteText" :lang="translationEditorBcp47">{{ hlPopupTlnote }}</div>
        </div>
        <keyword-autocomplete-details v-if="$root.keywordAutocomplete" :host="$root"></keyword-autocomplete-details>
        </aside>
      </div>`);
  const DiagnosticMeta = {
    name: 'EditorDiagnosticMeta',
    props: { presentation: { type: Object, required: true } },
    methods: {
      showTooltip(event, text) { this.$root.showTooltip(event, text); },
      hideTooltip() { this.$root.hideTooltip(); },
    },
    template: `<span v-if="presentation.warningCount > 0" class="metaPill diagnosticWarningPill" v-tooltip="presentation.warningTitle"><span class="metaIcon">!</span><span class="metaNum">{{ presentation.warningCount }}</span></span>
      <span v-if="presentation.errorCount > 0" class="metaPill diagnosticErrorPill" v-tooltip="presentation.errorTitle"><span class="metaIcon">x</span><span class="metaNum">{{ presentation.errorCount }}</span></span>
      <span v-for="tag in presentation.missingTags || []" :key="tag.key" class="metaPill diagnosticMissingTagPill" role="note" tabindex="0" v-tooltip="tag.title">{{ tag.label }}</span>`,
  };
  const DiagnosticScan = sharedSurface('EditorDiagnosticScan', String.raw`    <dialog ref="diagnosticScanDialog" class="diagnosticScanDialog" aria-labelledby="diagnosticScanDialogTitle" aria-describedby="diagnosticScanDialogDescription" @cancel.prevent="closeDiagnosticScanDialog" @close="diagnosticScanDialogClosed" @keydown.stop="diagnosticScanDialogKeydown">
      <form class="diagnosticScanForm" @submit.prevent="startDiagnosticScan">
        <header class="diagnosticScanHeading">
          <div>
            <h2 id="diagnosticScanDialogTitle" ref="diagnosticScanHeading" tabindex="-1">Scan diagnostics</h2>
            <p id="diagnosticScanDialogDescription">{{ diagnosticScanDescription }}</p>
          </div>
          <button type="button" class="diagnosticScanClose" @click="closeDiagnosticScanDialog" aria-label="Close diagnostic scan (Esc)">Close</button>
        </header>
        <div class="diagnosticScanBody">
          <section v-if="diagnosticScanRunning || diagnosticScanCompleted || diagnosticScanStopped || diagnosticScanError" class="diagnosticScanStatus" :class="{ diagnosticScanFailed: diagnosticScanError }" aria-label="Scan status">
            <p class="diagnosticScanStatusText" role="status" aria-live="polite" aria-atomic="true">
              <template v-if="diagnosticScanRunning">{{ diagnosticScanPhase }} {{ diagnosticScanProcessed }} of {{ diagnosticScanTotal }} {{ diagnosticScanUnitLabel(diagnosticScanTotal) }} · {{ diagnosticScanPercent }}%</template>
              <template v-else-if="diagnosticScanCompleted">Scan complete · {{ diagnosticScanTotal }} {{ diagnosticScanUnitLabel(diagnosticScanTotal) }} checked</template>
              <template v-else-if="diagnosticScanStopped">Scan stopped after {{ diagnosticScanProcessed }} of {{ diagnosticScanTotal }} {{ diagnosticScanUnitLabel(diagnosticScanTotal) }}. Start again to get complete results.</template>
              <template v-else>{{ diagnosticScanError }}</template>
            </p>
            <progress v-if="diagnosticScanRunning" :value="diagnosticScanProcessed" :max="Math.max(1, diagnosticScanTotal)" :aria-label="diagnosticScanProgressLabel"></progress>
            <div v-if="diagnosticScanRunning || diagnosticScanCompleted" class="diagnosticScanCounts">
              <span class="diagnosticScanCount diagnosticScanCountError"><strong>{{ diagnosticScanErrorFileCount }}</strong> {{ diagnosticScanUnitLabel(diagnosticScanErrorFileCount) }} with errors<span v-if="diagnosticScanCompleted"> · {{ diagnosticScanIssueCounts.errors }} {{ diagnosticScanIssueCounts.errors === 1 ? 'issue' : 'issues' }}</span></span>
              <span class="diagnosticScanCount diagnosticScanCountWarning"><strong>{{ diagnosticScanWarningFileCount }}</strong> {{ diagnosticScanUnitLabel(diagnosticScanWarningFileCount) }} with warnings<span v-if="diagnosticScanCompleted"> · {{ diagnosticScanIssueCounts.warnings }} {{ diagnosticScanIssueCounts.warnings === 1 ? 'issue' : 'issues' }}</span></span>
              <span v-if="diagnosticScanCompleted" class="diagnosticScanCount"><strong>{{ diagnosticScanTotal - diagnosticScanResultFiles.length }}</strong> {{ diagnosticScanUnitLabel(diagnosticScanTotal - diagnosticScanResultFiles.length) }} without findings</span>
            </div>
            <p v-if="diagnosticScanRunning" class="diagnosticScanBackgroundHint">You can close this window while the scan runs and reopen it from Scan diagnostics.</p>
            <p v-if="diagnosticScanCompleted && diagnosticScanDictionaryStale" class="diagnosticScanStaleHint">Dictionary changed since this scan. Terminology findings reflect the earlier Dictionary until you scan again.</p>
          </section>
          <details class="diagnosticScanChecksDisclosure" :open="!diagnosticScanRunning && !diagnosticScanCompleted">
            <summary>Diagnostic checks <span>{{ diagnosticScanTypes.filter(type => diagnosticScanChecks[type.key]).length }} selected</span></summary>
            <fieldset class="diagnosticScanOptions" :disabled="diagnosticScanRunning">
              <legend class="visuallyHidden">Diagnostic types</legend>
              <label v-for="type in diagnosticScanTypes" :key="type.key" class="diagnosticScanOption">
                <input type="checkbox" v-model="diagnosticScanChecks[type.key]" :aria-labelledby="'diagnosticScanLabel-' + type.key" :aria-describedby="'diagnosticScanHint-' + type.key">
                <span><strong :id="'diagnosticScanLabel-' + type.key">{{ type.label }}</strong><small :id="'diagnosticScanHint-' + type.key">{{ type.description }}</small></span>
              </label>
            </fieldset>
            <p class="diagnosticScanHint">{{ diagnosticScanCheckHint }}</p>
          </details>
          <section v-if="diagnosticScanCompleted" class="diagnosticScanResults" aria-label="Scan results">
            <div class="diagnosticScanResultsHeading">
              <h3>{{ diagnosticScanResultFiles.length ? diagnosticScanResultsTitle : 'No issues found' }}</h3>
              <span v-if="diagnosticScanResultFiles.length">{{ diagnosticScanResultFiles.length }} {{ diagnosticScanUnitLabel(diagnosticScanResultFiles.length) }}</span>
            </div>
            <nav v-if="diagnosticScanResultPageCount > 1" class="diagnosticScanResultPagination" aria-label="Scan result pages">
              <span class="fileRange" role="status" aria-live="polite" aria-atomic="true">{{ diagnosticScanResultRangeLabel }}</span>
              <button type="button" class="paginationArrow" :disabled="diagnosticScanResultsPage <= 1" @click="diagnosticScanResultsPage--" aria-label="Previous scan results" v-tooltip="'Previous scan results'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 7-5 5 5 5"></path></svg></button>
              <button type="button" class="paginationArrow" :disabled="diagnosticScanResultsPage >= diagnosticScanResultPageCount" @click="diagnosticScanResultsPage++" aria-label="Next scan results" v-tooltip="'Next scan results'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m10 7 5 5-5 5"></path></svg></button>
            </nav>
            <p v-if="!diagnosticScanResultFiles.length" class="diagnosticScanEmpty">The selected checks found no errors or warnings.</p>
            <article v-for="entry in diagnosticScanVisibleResults" :key="entry.filepath" class="diagnosticScanResultCard">
              <div class="diagnosticScanResultHeading">
                <div>
                  <h4><bdi>{{ entry.label || entry.filepath }}</bdi></h4>
                  <div class="diagnosticScanResultCounts">
                    <span v-if="entry.result.errorCount" class="diagnosticScanResultError">{{ entry.result.errorCount }} {{ entry.result.errorCount === 1 ? 'error' : 'errors' }}</span>
                    <span v-if="entry.result.warningCount" class="diagnosticScanResultWarning">{{ entry.result.warningCount }} {{ entry.result.warningCount === 1 ? 'warning' : 'warnings' }}</span>
                  </div>
                </div>
                <button type="button" @click="openDiagnosticResult(entry.filepath)" :aria-label="'Open ' + (entry.label || entry.filepath)">{{ openDiagnosticResultLabel }}</button>
              </div>
              <ul class="diagnosticScanIssues">
                <li v-for="(issue, index) in entry.result.diagnostics.slice(0, 3)" :key="index">
                  <span class="diagnosticScanIssueLocation">{{ diagnosticScanIssueLocation(issue) }} · {{ issue.level }}</span>
                  <span>{{ issue.message || issue.code }}</span>
                </li>
              </ul>
              <details v-if="entry.result.diagnostics.length > 3" class="diagnosticScanMoreIssues">
                <summary>{{ entry.result.diagnostics.length - 3 }} more {{ entry.result.diagnostics.length - 3 === 1 ? 'issue' : 'issues' }}</summary>
                <ul class="diagnosticScanIssues">
                  <li v-for="(issue, index) in entry.result.diagnostics.slice(3)" :key="index">
                    <span class="diagnosticScanIssueLocation">{{ diagnosticScanIssueLocation(issue) }} · {{ issue.level }}</span>
                    <span>{{ issue.message || issue.code }}</span>
                  </li>
                </ul>
              </details>
              <p v-if="entry.result.diagnosticsTruncated" class="diagnosticScanTruncated">{{ entry.result.diagnosticsTruncated }} more {{ entry.result.diagnosticsTruncated === 1 ? 'finding' : 'findings' }}. {{ diagnosticScanTruncatedHint }}</p>
            </article>
          </section>
        </div>
        <footer class="diagnosticScanActions">
          <span class="diagnosticScanEscapeHint">Esc to close</span>
          <button type="button" @click="closeDiagnosticScanDialog">Close</button>
          <button v-if="diagnosticScanRunning" type="button" class="diagnosticScanStop" @click="stopDiagnosticScan">Stop scan</button>
          <button v-else type="submit" class="diagnosticScanStart" :disabled="!hasDiagnosticScanSelection">{{ diagnosticScanCompleted ? 'Scan again' : 'Start scan' }}</button>
        </footer>
      </form>
    </dialog>`);
  const AttentionNavigation = {
    name: 'EditorAttentionNavigation',
    props: { controller: { type: Object, required: true } },
    methods: {
      showTooltip(event, text) { this.controller.showTooltip(event, text); },
      hideTooltip() { this.controller.hideTooltip(); }
    },
    template: `<span class="attentionNavigation" role="group" aria-label="Files needing attention" data-inline-focus-surface>
      <span v-for="direction in [-1, 1]" :key="direction" class="attentionNavigationTarget" :tabindex="controller.attentionNavigationBlocked || !controller.attentionNavigationTargets[direction < 0 ? 'previous' : 'next'] ? 0 : -1" :aria-label="controller.attentionNavigationTooltip(direction)" v-tooltip="controller.attentionNavigationTooltip(direction)">
        <button type="button" class="paginationArrow attentionArrow" @click="controller.navigateAttention(direction)" :disabled="controller.attentionNavigationBlocked || !controller.attentionNavigationTargets[direction < 0 ? 'previous' : 'next']" :aria-label="direction < 0 ? 'Previous file needing attention' : 'Next file needing attention'" :aria-keyshortcuts="direction < 0 ? 'Control+Shift+,' : 'Control+Shift+.'" v-tooltip="controller.attentionNavigationTooltip(direction)">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path v-if="direction < 0" d="m9 7-5 5 5 5M17 6v7m0 4v.1"></path><path v-else d="m15 7 5 5-5 5M7 6v7m0 4v.1"></path></svg>
        </button>
      </span>
    </span>`
  };
  const fieldHistoryOptionsButton = `<button ref="menuButton" type="button" class="fieldHistoryMenuButton" :class="{active:controller.menuOpen}" @click="controller.menu()" :disabled="controller.disabled" :aria-expanded="controller.menuOpen" aria-label="Comparison options and revision history" v-tooltip="'Comparison options and revision history'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7h5m5 0h8M3 17h9m5 0h4"/><circle cx="10.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/></svg></button>`;
  const FieldToolbar = {
    name: 'EditorFieldToolbar', props: { controller: { type: Object, required: true } },
    components: { 'app-notice': Notice },
    watch:{'controller.mtlBusy'(value,previous){if(!value && previous && global.document?.activeElement===this.$refs.mtlTarget)this.$nextTick(()=>this.$refs.mtlButton?.focus({preventScroll:true}));}},
    methods:{showTooltip(event,text){this.$root.showTooltip(event,text);},hideTooltip(){this.$root.hideTooltip();},closeMenu(){this.controller.closeMenu();this.$nextTick(()=>this.$refs.menuButton?.focus({preventScroll:true}));},toolbarKeydown(event){if(event.defaultPrevented)return;if(event.key==='Escape' && this.controller.menuOpen && event.target.closest('.editorFieldToolbar,.editorFieldComparisonControls,.fieldHistoryMenu')){event.preventDefault();event.stopPropagation();this.closeMenu();}},generateMtl(event){
      if(this.controller.mtlBusy){
        // Cancellation may disable the spinner. Keep keyboard focus in its
        // stable toolbar wrapper until it becomes Translate again.
        if(event.currentTarget===global.document?.activeElement)event.currentTarget.parentElement.focus({preventScroll:true});
        this.controller.cancelMtl();
      }else{
        if(event.currentTarget===global.document?.activeElement)event.currentTarget.parentElement.focus({preventScroll:true});
        this.controller.generate();
      }
    }},
    template: `<div class="editorFieldTools" :data-comparison-side="controller.side" data-inline-focus-surface @click.stop @dblclick.stop @keydown="toolbarKeydown($event)">
      <div class="editorFieldFrame" :class="controller.tone"><slot></slot>
      <div class="editorFieldToolbar" role="group" :aria-label="controller.side === 'source' ? 'English field tools' : 'Translation field tools'">
        <slot name="leading"></slot>
        <div class="editorFieldActions">
        <template v-if="controller.side==='translation' && controller.formatting"><button v-for="style in ['b','i','u']" :key="style" type="button" :class="['fieldStyleButton','fieldStyle-'+style,{active:controller.styleActive(style)}]" @pointerdown.prevent="controller.capture()" @click="controller.format(style)" :disabled="controller.formattingDisabled" :aria-pressed="controller.styleActive(style)" :aria-label="({b:'Bold',i:'Italic',u:'Underline'})[style]" :aria-keyshortcuts="'Control+'+style" v-tooltip="({b:'Bold',i:'Italic',u:'Underline'})[style]+' · Ctrl+'+style.toUpperCase()"><svg aria-hidden="true" viewBox="0 0 24 24"><path v-if="style==='b'" d="M6 12h8a4 4 0 0 1 0 8H6Zm0 0V4h7a4 4 0 0 1 0 8"/><path v-else-if="style==='i'" d="M16 4H9m6 0-6 16m5 0H7"/><path v-else d="M6 3v7a6 6 0 0 0 12 0V3M4 21h16"/></svg></button></template>
        <template v-if="controller.english"><span class="fieldToolbarSeparator fieldEnglishSeparator" role="separator" aria-orientation="vertical"></span><span class="fieldEnglishTarget" v-tooltip="controller.englishHint" :tabindex="controller.englishDisabled ? 0 : undefined" :aria-label="controller.englishDisabled ? controller.englishHint : undefined"><button type="button" class="fieldStyleButton fieldEnglishButton" :class="{active:controller.englishActive}" :disabled="controller.englishDisabled" :aria-pressed="controller.englishActive" aria-label="Use English" :aria-description="controller.englishHint" v-tooltip="controller.englishHint" @click="controller.englishToggle()"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 5v14h6a4 4 0 0 1 4 2 4 4 0 0 1 4-2h6V5h-2M2 5h6a4 4 0 0 1 4 4v12m0-12a4 4 0 0 1 4-4m4-3-4 4-2-2"/></svg></button></span></template>
        <span v-if="controller.mtl" class="ctMtlButtonTarget"><span ref="mtlTarget" class="fieldMtlTarget" v-tooltip="controller.mtlBusy ? (controller.mtlProgress?.phase==='cancelling' ? 'Stopping translation' : 'Stop translation') : controller.mtlHint" :tabindex="controller.mtlBusy || controller.mtlDisabled ? 0 : -1" :aria-label="controller.mtlBusy || controller.mtlDisabled ? (controller.mtlBusy ? (controller.mtlProgress?.phase==='cancelling' ? 'Stopping translation' : 'Stop translation') : controller.mtlHint) : undefined"><button ref="mtlButton" type="button" class="ctMtlButton" :disabled="controller.mtlBusy ? !controller.mtlProgress?.canCancel : controller.mtlDisabled" @pointerdown.prevent @click="generateMtl($event)" :aria-busy="controller.mtlBusy" :aria-label="controller.mtlBusy ? (controller.mtlProgress?.phase==='cancelling' ? 'Stopping translation' : 'Stop translation') : controller.mtlHint" :aria-keyshortcuts="controller.mtlBusy ? undefined : controller.mtlShortcut" v-tooltip="controller.mtlBusy ? (controller.mtlProgress?.phase==='cancelling' ? 'Stopping translation' : 'Stop translation') : controller.mtlHint"><span v-if="controller.mtlBusy" class="ctAudioSpinner" aria-hidden="true"></span><svg v-else aria-hidden="true" viewBox="0 0 24 24"><path d="M3 5h12M9 3v2M12 5c-1 5-4 8-9 11M5 8c1.5 3 4 5.5 7 7M13 21l5-12 5 12M15 17h6"/></svg></button></span><button v-if="controller.mtlSettings" type="button" class="ctMtlSettingsButton" v-tooltip="'Model settings · Admin'" aria-label="Model settings · Admin" :aria-expanded="!!controller.mtlSettingsState" @click="controller.toggleMtlSettings()">⚙</button><button v-if="controller.mtlDebug" type="button" class="ctMtlDebugButton" v-tooltip="'MTL request details · Admin'" aria-label="MTL request details · Admin" @click="controller.debugMtl($event)">ⓘ</button></span>
        <span v-if="controller.side==='translation' && (controller.formatting || controller.english)" class="fieldToolbarSeparator" role="separator" aria-orientation="vertical"></span>
        <button type="button" class="fieldDiffButton" :class="{active:controller.open}" @click="if(controller.open && controller.side==='translation')controller.closeMenu();controller.toggle()" :disabled="controller.disabled" :aria-expanded="controller.open" :aria-label="controller.side === 'source' ? 'Compare English source' : 'Compare translation'" v-tooltip="controller.side === 'source' ? 'Compare an earlier English source with this version' : 'Compare a revision with the current draft'"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 11a9 9 0 1 1 2.6 7.4M3 4v7h7M12 7v5l3 2"/></svg></button>
        <button v-if="controller.compareVersion" type="button" class="ctCompareVersion" aria-label="Compare workbook versions" v-tooltip="'Compare this field across workbook versions'" :disabled="controller.disabled" @click="controller.compareVersion($event)"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 3h6v18H4zM14 3h6v18h-6zM7 8v4M5 10h4M16 10h2"/></svg></button>
        <span v-if="controller.side==='source'" class="fieldToolbarSeparator" role="separator" aria-orientation="vertical"></span>
        <template v-if="controller.side==='source'">${fieldHistoryOptionsButton}</template>
      </div></div></div>
      <ct-mtl-settings-bar v-if="controller.mtl && controller.mtlSettings && controller.mtlSettingsState" :host="controller.mtlSettingsState"></ct-mtl-settings-bar>
      <div v-if="controller.open" class="editorFieldComparisonControls"><select :value="controller.reference" @change="controller.select($event.target.value)" :disabled="controller.disabled" v-tooltip="controller.choices.find(choice=>choice.key===controller.reference)?.label" :aria-label="controller.side === 'source' ? 'English version to compare' : 'Translation revision to compare'"><option v-if="!controller.choices.length" value="">Earlier original unavailable</option><optgroup v-for="group in controller.groups" :key="group" :label="group"><option v-for="choice in controller.choices.filter(value=>value.group===group)" :key="choice.key" :value="choice.key">{{ choice.label }}</option></optgroup></select><span class="fieldDiffArrow" aria-hidden="true">→</span><span class="fieldDiffLatest">Latest</span><template v-if="controller.side==='translation'">${fieldHistoryOptionsButton}</template></div>
      <app-notice v-if="controller.open && controller.error" class="ctHistoryError" tone="error">{{ controller.error }}</app-notice>
      <p v-if="controller.open && !controller.parts" class="fieldDiffUnavailable">{{ controller.busy ? 'Preparing earlier original…' : 'Earlier original unavailable. Open the menu to load previous versions.' }}</p>
      <pre v-if="controller.open && (controller.side === 'translation' || controller.sourceDiffBelow) && controller.parts" class="ctInlineDiff ctTranslationDiff" :aria-label="controller.side === 'source' ? 'English differences' : 'Translation differences'"><span v-for="(part,index) in controller.parts" :key="index" :class="{diffInlineAdd:part.added,diffInlineDel:part.removed}">{{ controller.display(part.value) }}</span></pre>
      <section v-if="controller.menuOpen" class="fieldHistoryMenu" aria-label="Revision history and comparison options">
        <div class="fieldHistoryOptions"><label><input type="checkbox" :checked="controller.whitespace" @change="controller.options('whitespace',$event.target.checked)"> Show whitespace</label><label><input type="checkbox" :checked="controller.characters" @change="controller.options('characters',$event.target.checked)"> Character differences</label><button type="button" @click="closeMenu()" aria-label="Close revision menu">Close</button></div>
        <app-notice v-if="controller.error" class="ctHistoryError" tone="error">{{ controller.error }}</app-notice>
        <button v-if="controller.moreVersions" type="button" @click="controller.olderVersions()" :disabled="controller.busy">{{ controller.busy ? 'Preparing earlier original…' : controller.needsPrepare ? 'Prepare earlier workbook' : 'Load earlier version' }}</button>
        <button v-if="controller.needsPrepare && controller.busy" type="button" @click="controller.cancelPreparation()">Cancel</button>
        <button v-if="controller.moreHistory" type="button" @click="controller.olderHistory()" :disabled="controller.busy">Load older history</button>
        <p>{{ controller.restoreLabel || 'Restoring creates a saved revision of the whole record.' }}</p>
        <div class="fieldHistoryEntries"><article v-for="entry in controller.entries" :key="entry.key" class="ctHistoryEvent"><p>{{ controller.label(entry) }}</p><small>{{ entry.action }}</small><details v-for="(change,fieldId) in entry.intentChanges" :key="fieldId" v-show="change.previousValue !== undefined"><summary>Previous editor translation · {{ change.label }}</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:16rem;overflow:auto">{{ change.previousValue }}</pre></details><details v-if="entry.syncRecoveryText"><summary>Shared command recovery · {{ entry.syncRecovery.resolution }}</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:16rem;overflow:auto">{{ entry.syncRecoveryText }}</pre></details><div class="ctHistoryActions"><template v-for="part in ['before','after']" :key="part"><span v-if="!entry[part].available" class="fieldDiffUnavailable">{{ part }} revision unavailable</span><button type="button" @click="controller.details(entry,part)" :disabled="!entry[part].available">Details {{ part }}</button><button type="button" @click="controller.restore(entry,part)" :disabled="controller.restoreDisabled || controller.disabled || !entry[part].available">Restore {{ part }}</button></template></div></article><p v-if="!controller.entries.length">No saved history for this record.</p></div>
        <div class="fieldHistoryDetails"><article v-for="row in controller.detailRows" :key="row.id"><strong>{{ row.name }}{{ row.removed ? ' · Removed field' : '' }}</strong><label>English changes</label><pre class="ctInlineDiff"><span v-for="(part,index) in row.source" :key="index" :class="{diffInlineAdd:part.added,diffInlineDel:part.removed}">{{ controller.display(part.value) }}</span></pre><label>Translation changes</label><pre class="ctInlineDiff"><span v-for="(part,index) in row.target" :key="index" :class="{diffInlineAdd:part.added,diffInlineDel:part.removed}">{{ controller.display(part.value) }}</span></pre></article><template v-if="controller.detailNotes"><strong>Developer notes</strong><pre class="ctInlineDiff"><span v-for="(part,index) in controller.detailNotes" :key="index" :class="{diffInlineAdd:part.added,diffInlineDel:part.removed}">{{ controller.display(part.value) }}</span></pre></template></div>
      </section>
    </div>`
  };
  const CandidateReview = {
    props: { controller: {type:Object,required:true} },
    template: `<section class="ctMtlReview ctCandidateReview" :class="{ctTmReview:controller.sourceLabel==='TM'}" data-inline-focus-surface :aria-label="controller.sourceLabel+' suggestion review'" @click.capture="controller.focus?.($event)">
      <span class="ctMtlDot" aria-hidden="true"></span><strong>{{ controller.sourceLabel }}<template v-if="controller.score != null"> · {{ controller.score }}%</template></strong><span>{{ controller.status }}</span>
      <template v-if="controller.accepted"><button type="button" @click="controller.undo()" :disabled="controller.busy">Undo accept</button></template>
      <template v-else-if="controller.opened"><button type="button" @click="controller.accept()" :disabled="controller.busy || controller.needsChoice || controller.stale || controller.validation?.valid===false" title="Use as a reviewed draft. Save applies this text.">Accept</button><button type="button" @click="controller.dismiss()" :disabled="controller.busy">Dismiss</button><small>Save and export use the underlying translation until you accept this text.</small></template>
      <template v-else><button type="button" @click="controller.show()" :disabled="controller.busy">Review {{ controller.sourceLabel }}</button><button type="button" @click="controller.dismiss()" :disabled="controller.busy">Dismiss</button></template>
      <button v-if="controller.recover" type="button" @click="controller.recover()" :disabled="controller.busy">Recover my review</button>
      <div v-if="controller.sourceLabel==='TM' && !controller.accepted" class="ctTmEvidence">
        <label v-if="controller.matches?.length>1">Choose translation<select :value="controller.selectedMatchId || ''" @change="controller.choose($event.target.value)" :disabled="controller.busy"><option disabled value="">Choose a tied TM translation…</option><option v-for="match in controller.matches" :key="match.id" :value="match.id">{{ match.target }}</option></select></label>
        <small v-if="controller.needsChoice">Several equally ranked translations match. Choose one before accepting.</small>
        <small v-if="controller.overflow" role="alert">Too many translations share the top score. Narrow the TM matches or translate this field manually.</small>
        <template v-if="controller.rememberedSource"><strong>TM English · {{ controller.kind === 'context' ? 'Context match' : controller.kind === 'exact' ? 'Exact match' : 'Fuzzy match' }}</strong><pre lang="en"><template v-if="controller.diff?.oldSource?.length"><span v-for="(part,index) in controller.diff.oldSource" :key="index" :class="{diffInlineDel:part.changed}">{{ part.text }}</span></template><template v-else>{{ controller.rememberedSource }}</template></pre></template>
        <strong>Current English</strong><pre lang="en"><template v-if="controller.diff?.currentSource?.length"><span v-for="(part,index) in controller.diff.currentSource" :key="index" :class="{diffInlineAdd:part.changed}">{{ part.text }}</span></template><template v-else>{{ controller.currentSource }}</template></pre>
        <small v-if="controller.contextText">{{ controller.contextText }}</small>
        <small v-if="controller.stale" role="alert">This suggestion or its field changed. Your review text is retained.<button type="button" v-if="controller.revalidate" @click="controller.revalidate()" :disabled="controller.busy">Review current match</button></small>
        <small v-if="controller.error" role="alert">{{ controller.error }}</small>
        <small v-for="(issue,index) in controller.validation?.errors || []" :key="index" role="alert">{{ issue.message || issue }}</small>
      </div>
    </section>`
  };
  global.EditorComponents = { Notice, NoticeStack, revealNotice, FieldToolbar, NativeField, TextField, WorkspaceShell, FullEditorShell, Preview: SharedPreview, Assistance, DictionaryEntries, TranslationMemory, Lookup, Comments, History, Tools, Autocomplete, DiagnosticMeta, DiagnosticScan, AttentionNavigation, CandidateReview };
})(typeof window !== 'undefined' ? window : globalThis);
