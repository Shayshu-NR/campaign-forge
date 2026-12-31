/**
 * IntelliSense for the script editor: completion, hover documentation, parameter hints and
 * checking, all from the TypeScript language service running in the browser against the same
 * typings that ship as sdk/campaign-forge.d.ts. It is loaded only when the Scripts page opens,
 * because the compiler is large.
 */
import ts from 'typescript';
import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { linter, type Diagnostic } from '@codemirror/lint';
import type { EditorState, Extension } from '@codemirror/state';
import { hoverTooltip, showTooltip, type Tooltip } from '@codemirror/view';
import sdk from '../../../sdk/campaign-forge.d.ts?raw';

// The language as the sandbox has it: no browser, no Node. Each lib file pulls in the ones before it.
const libs = import.meta.glob('../node_modules/typescript/lib/lib.es*.d.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const LIB = '/lib/';
const SCRIPT = '/script.ts';
const SDK = '/campaign-forge.d.ts';
const files = new Map<string, string>([[SDK, sdk]]);
for (const [path, text] of Object.entries(libs)) files.set(LIB + path.slice(path.lastIndexOf('/') + 1), text);

let source = '';
let version = 0;
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2020, lib: ['lib.es2020.d.ts'], strict: true, noImplicitAny: false, allowJs: false, noEmit: true, types: [],
};
const host: ts.LanguageServiceHost = {
  getCompilationSettings: () => options,
  getScriptFileNames: () => [SCRIPT, SDK],
  getScriptVersion: (name) => (name === SCRIPT ? String(version) : '0'),
  getScriptSnapshot: (name) => {
    const text = name === SCRIPT ? source : files.get(name);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => '/',
  getDefaultLibFileName: () => `${LIB}lib.es2020.d.ts`,
  fileExists: (name) => name === SCRIPT || files.has(name),
  readFile: (name) => (name === SCRIPT ? source : files.get(name)),
  directoryExists: (name) => name === '/' || name === '/lib',
  getDirectories: () => [],
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());

/** Points the service at what is in the editor now. */
function sync(state: EditorState) {
  const text = state.doc.toString();
  if (text !== source) { source = text; version++; }
}

const KINDS: Record<string, string> = {
  function: 'function', method: 'method', 'local function': 'function', property: 'property', getter: 'property', setter: 'property',
  var: 'variable', let: 'variable', const: 'constant', 'local var': 'variable', parameter: 'variable', keyword: 'keyword',
  interface: 'interface', type: 'type', alias: 'type', class: 'class', enum: 'enum', 'enum member': 'constant', module: 'namespace', string: 'text',
};
const plain = (parts?: ts.SymbolDisplayPart[]) => (parts ?? []).map((p) => p.text).join('');

/** A signature and what its author wrote about it, as a small block for a tooltip. */
function card(signature: string, docs: string, tags: ts.JSDocTagInfo[] = []): HTMLElement {
  const dom = document.createElement('div');
  dom.className = 'intel';
  if (signature) dom.appendChild(Object.assign(document.createElement('code'), { textContent: signature }));
  if (docs) dom.appendChild(Object.assign(document.createElement('p'), { textContent: docs }));
  for (const tag of tags) {
    const text = plain(tag.text);
    if (text) dom.appendChild(Object.assign(document.createElement('p'), { className: 'intel-tag', textContent: `${tag.name === 'param' ? '' : `${tag.name}: `}${text}` }));
  }
  return dom;
}

function complete(context: CompletionContext): CompletionResult | null {
  sync(context.state);
  const word = context.matchBefore(/[\w$]*/);
  const from = word ? word.from : context.pos;
  const before = context.state.sliceDoc(Math.max(0, from - 1), from);
  // Offer names after a dot, an opening quote or once something is typed; otherwise only when asked (Ctrl+Space).
  const quoted = before === "'" || before === '"' || before === '`';
  if (!context.explicit && from === context.pos && before !== '.' && !quoted) return null;
  const found = service.getCompletionsAtPosition(SCRIPT, context.pos, { includeCompletionsWithInsertText: false, triggerCharacter: before === '.' ? '.' : undefined });
  if (!found) return null;
  // After a dot only what belongs to the thing is useful; elsewhere, what this page declares comes before the language's own names.
  const entries = found.entries.filter((e) => !(found.isMemberCompletion && e.kind === 'warning'));
  const options: Completion[] = entries.slice(0, 400).map((e) => ({
    label: e.name,
    type: KINDS[e.kind] ?? 'variable',
    boost: 20 - Number(e.sortText) || 0,
    info: () => {
      const d = service.getCompletionEntryDetails(SCRIPT, context.pos, e.name, undefined, e.source, undefined, e.data);
      return d ? card(plain(d.displayParts), plain(d.documentation), d.tags) : null;
    },
  }));
  return { from, options, validFor: /^[\w$]*$/ };
}

const hover = hoverTooltip((view, pos) => {
  sync(view.state);
  const info = service.getQuickInfoAtPosition(SCRIPT, pos);
  if (!info) return null;
  return { pos: info.textSpan.start, end: info.textSpan.start + info.textSpan.length, above: true, create: () => ({ dom: card(plain(info.displayParts), plain(info.documentation), info.tags) }) };
});

/** While the cursor is inside a call's brackets: the function's parameters, with the one being typed picked out. */
const hints = showTooltip.compute(['selection', 'doc'], (state): Tooltip | null => {
  const { head, empty } = state.selection.main;
  if (!empty) return null;
  sync(state);
  const help = service.getSignatureHelpItems(SCRIPT, head, undefined);
  const item = help?.items[help.selectedItemIndex];
  if (!help || !item) return null;
  return {
    pos: help.applicableSpan.start, above: true, strictSide: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'intel intel-hint';
      const code = dom.appendChild(document.createElement('code'));
      code.append(plain(item.prefixDisplayParts));
      item.parameters.forEach((p, i) => {
        if (i) code.append(plain(item.separatorDisplayParts));
        code.appendChild(Object.assign(document.createElement(i === help.argumentIndex ? 'strong' : 'span'), { textContent: plain(p.displayParts) }));
      });
      code.append(plain(item.suffixDisplayParts));
      const about = plain(item.parameters[help.argumentIndex]?.documentation) || plain(item.documentation);
      if (about) dom.appendChild(Object.assign(document.createElement('p'), { textContent: about }));
      if (help.items.length > 1) dom.appendChild(Object.assign(document.createElement('p'), { className: 'intel-tag', textContent: `One of ${help.items.length} ways to call it` }));
      return { dom };
    },
  };
});

const check = linter((view): Diagnostic[] => {
  sync(view.state);
  const length = view.state.doc.length;
  const from = (d: ts.Diagnostic) => Math.min(d.start ?? 0, length);
  const to = (d: ts.Diagnostic) => Math.min((d.start ?? 0) + (d.length ?? 0), length);
  const say = (d: ts.Diagnostic) => ts.flattenDiagnosticMessageText(d.messageText, '\n');
  return [
    ...service.getSyntacticDiagnostics(SCRIPT).map((d) => ({ from: from(d), to: to(d), severity: 'error' as const, message: say(d) })),
    // The server runs a script whatever its types say, so a type that does not fit is a warning, not an error.
    ...service.getSemanticDiagnostics(SCRIPT).map((d) => ({ from: from(d), to: to(d), severity: 'warning' as const, message: say(d) })),
  ];
}, { delay: 400 });

/** Everything the editor needs. Completion replaces CodeMirror's own guesses from words in the file. */
export const intellisense: Extension[] = [autocompletion({ override: [complete], maxRenderedOptions: 60 }), hover, hints, check];
