// macOS integration check against an installed Typora bundle; no native UI input.
// node tests/typora-app.cjs [/Applications/Typora.app]
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { webkit } = require('playwright');

(async () => {
  const root = path.resolve(process.argv[2] || '/Applications/Typora.app', 'Contents/Resources/TypeMark');
  const script = path.resolve(__dirname, '../plume-blocks.js');
  const index = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  assert(index.includes('<!-- plume-blocks:start -->'), 'Install the plugin before running this integration check');
  // Serve the actual editor locally so its locale XHRs work in headless WebKit.
  // Only the plugin script is taken from this checkout; native bridge calls are
  // stubbed because this test never opens user files or writes through Typora.
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = url.pathname === '/plume-blocks/plume-blocks.js' ? script : path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (file !== script && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    try {
      const data = await fs.readFile(file);
      const mime = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html' };
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    } catch (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500); res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await webkit.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window._options = { userLocale: 'en', locale: 'en' };
      window.webkit = { messageHandlers: { _bridge: { postMessage() {} } } };
      window.prompt = () => null;
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => window.File?.editor && window.PlumeBlocks?.running);
    const markdown = [
      '::: tip Compatibility\n\nHello **TARGET**.\n\n> Quote\n\n:::',
      '::: window title="Example" height="120px"\n\nWindow content.\n\n:::',
      '::: center\n\nCentered text.\n\n:::',
      'Outside.',
    ].join('\n\n');
    await page.evaluate(md => File.reloadContent(md, { onInit: true, skipStore: true }), markdown);
    await page.waitForFunction(() => document.querySelectorAll('.plume-preview').length === 3);
    assert.equal(await page.locator('.plume-tip strong').textContent(), 'TARGET');
    assert.equal(await page.locator('.plume-tip blockquote').textContent(), 'Quote');
    assert.equal(await page.locator('.plume-window-title').textContent(), 'Example');
    assert.equal(await page.locator('.plume-center').textContent(), 'Centered text.');
    assert.equal(await page.evaluate(() => editor.getMarkdown()), markdown);
    console.log('PASS: installed Typora parser renders Tip, quotes, windows and alignment without changing Markdown');
    const hit = await page.locator('.plume-tip strong').evaluate(el => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.setStart(text, 2); range.setEnd(text, 3);
      const rect = range.getBoundingClientRect();
      const x = rect.left + rect.width * .25, y = rect.top + rect.height / 2;
      return { x, y, offset: document.caretRangeFromPoint(x, y).startOffset };
    });
    await page.mouse.click(hit.x, hit.y);
    const selection = await page.evaluate(() => {
      const range = File.editor.selection.getRangy();
      return { text: range.startContainer.textContent, offset: range.startOffset };
    });
    assert.deepEqual(selection, { text: 'TARGET', offset: hit.offset });
    assert.equal(await page.evaluate(() => editor.getMarkdown()), markdown);
    console.log('PASS: click-to-edit uses the installed editor’s real Rangy selection API');
    const next = '::: warning\n\nNext document.\n\n:::\n\nOutside.';
    await page.evaluate(md => File.reloadContent(md, { onInit: true, skipStore: true }), next);
    await page.waitForFunction(() => document.querySelector('.plume-warning'));
    assert.equal(await page.locator('.plume-preview').count(), 1);
    assert.equal(await page.evaluate(() => editor.getMarkdown()), next);
    await page.evaluate(() => PlumeBlocks.stop());
    assert.equal(await page.locator('#plume-layer').count(), 0);
    assert.equal(await page.evaluate(() => editor.getMarkdown()), next);
    assert.deepEqual(errors, []);
    console.log('PASS: document replacement and cleanup against the installed editor, without JavaScript errors');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
