// Renderer modules are TypeScript, and the Node test runner cannot import them.
// Transpiling with the project's own TypeScript keeps the pure functions in the
// renderer testable without adding a bundler step to the suite: only type names
// and module specifiers are involved, no JSX is evaluated.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
// Anything imported only for its types or its icons resolves to this stub, so a
// module can be loaded without React, lucide or the editor runtime.
const stub = new Proxy(function stub() {}, {
  get: (_target, key) => (key === 'jsx' || key === 'jsxs' || key === 'Fragment' ? () => null : stub),
  apply: () => stub,
});

function load(relative) {
  const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} };
  const requireStub = (name) => (name === 'react/jsx-runtime' ? { jsx: () => null, jsxs: () => null, Fragment: null } : stub);
  new Function('exports', 'require', 'module', output)(module.exports, requireStub, module);
  return module.exports;
}

module.exports = { load };
