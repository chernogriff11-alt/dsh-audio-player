/**
 * Registration test: load the browser module with a mock module loader and a
 * mock Cordis context, then assert what the plugin registers.
 *
 * It proves the module parses, the factory returns the expected inject list,
 * the document renderer claims the audio suffixes, and the body lands in the
 * keyed document slot. It does not render React — that needs the real page.
 *
 * Run: node tools/test-registration.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'client.js'), 'utf8');

let captured;
const fakeWindow = {
  __ModuleLoader__: { load: (definition) => { captured = definition; } },
  localStorage: { getItem: () => null, setItem: () => {} },
};

// The module registers itself on the global loader at top level.
new Function('window', source)(fakeWindow);

if (!captured) throw new Error('the module did not call window.__ModuleLoader__.load');
if (captured.id !== 'dsh-audio-player') throw new Error(`unexpected module id ${captured.id}`);

const React = {
  createElement: () => null,
  useMemo: (factory) => factory(),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useCallback: (fn) => fn,
};

const plugin = captured.factory((name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require(${name})`);
});

const previews = [];
const slotRegistrations = [];
const dictionaries = [];

const ctx = {
  locale: {
    bind: () => (key) => key,
    register: (namespace, dictionary) => {
      dictionaries.push({ namespace, dictionary });
      return () => {};
    },
  },
  documentPreviews: {
    register: (definition) => {
      previews.push(definition);
      return () => {};
    },
  },
  slots: {
    inject: (name, callback) => {
      callback();
      return () => {};
    },
    register: (options, component) => {
      slotRegistrations.push({ options, component });
      return () => {};
    },
  },
  remote: { workspaceFiles: { list: () => {}, readBytes: () => {} } },
  effect: (factory) => {
    factory();
    return () => {};
  },
};

plugin.apply(ctx);

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };

check(Array.isArray(plugin.inject), 'inject must be an array');
for (const service of ['slots', 'locale', 'documentPreviews', 'remote', 'remote.workspaceFiles']) {
  check(plugin.inject.includes(service), `inject must include ${service}`);
}

check(previews.length === 1, `expected one document renderer, got ${previews.length}`);
const definition = previews[0] || {};
check(definition.loading === 'bytes-complete', 'the renderer must load complete bytes');
check(definition.wrap === false, 'the renderer must not wrap');
check(typeof definition.title === 'function', 'the renderer title must be a function');
for (const suffix of ['mp3', 'wav', 'ogg', 'flac', 'm4a']) {
  check((definition.extensions || []).includes(suffix), `extensions must include ${suffix}`);
  check((definition.binaryExtensions || []).includes(suffix), `binaryExtensions must include ${suffix}`);
}

check(slotRegistrations.length === 1, `expected one slot registration, got ${slotRegistrations.length}`);
const registration = slotRegistrations[0] || {};
check(registration.options && registration.options.name === 'sidebar.right.tab.document',
  'the body must register into sidebar.right.tab.document');
check(registration.options && registration.options.key === definition.id,
  'the body key must equal the renderer id');
check(typeof registration.component === 'function', 'the body must be a component');

check(dictionaries.length === 1, `expected one dictionary, got ${dictionaries.length}`);
const dictionary = (dictionaries[0] || {}).dictionary || {};
check(Boolean(dictionary.ru && dictionary.en), 'both ru and en dictionaries must be registered');
for (const key of ['title', 'loading', 'failed', 'retry', 'play', 'pause', 'prev', 'next', 'volume', 'seek']) {
  check(Boolean(dictionary.ru[key]), `ru dictionary is missing ${key}`);
  check(Boolean(dictionary.en[key]), `en dictionary is missing ${key}`);
}

if (failures.length > 0) {
  console.error('FAILED');
  for (const failure of failures) console.error('  - ' + failure);
  process.exit(1);
}

console.log('ok   module id and inject list');
console.log('ok   renderer claims ' + definition.extensions.join(', '));
console.log('ok   body registered under ' + registration.options.key);
console.log('ok   ru and en dictionaries');
console.log('all passed');
