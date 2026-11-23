const path = require('node:path');
const { createRequire } = require('node:module');

function testPackage(name) {
  const roots = [process.env.PHOTO_FUSION_TEST_NODE_MODULES,
    path.resolve(__dirname, '../work/browser-tools/node_modules'),
    path.resolve(__dirname, '../src-vite/node_modules')].filter(Boolean);
  for (const root of roots) {
    const localRequire = createRequire(path.join(path.resolve(root), '__browser_test__.cjs'));
    let resolved;
    try { resolved = localRequire.resolve(name); }
    catch (error) { if (error.code === 'MODULE_NOT_FOUND') continue; throw error; }
    return localRequire(resolved);
  }
  throw new Error(`Browser tests need ${name}. Set PHOTO_FUSION_TEST_NODE_MODULES to an existing test node_modules directory; see docs/fusion/BROWSER-TESTS.md.`);
}

function browserRuntime() {
  let runtime;
  try { runtime = testPackage('playwright-core'); }
  catch (error) {
    if (!error.message.startsWith('Browser tests need ')) throw error;
    runtime = testPackage('playwright');
  }
  const location = process.env.PHOTO_FUSION_TEST_BROWSER
    ? { executablePath: process.env.PHOTO_FUSION_TEST_BROWSER } : { channel: 'chrome' };
  return { chromium: runtime.chromium, launchOptions: { ...location, headless: true, chromiumSandbox: true } };
}

module.exports = { browserRuntime };
