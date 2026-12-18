// Run: node --test brand/stamp.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refused, buildSite, difference, familyList, readFrame, readPage, siteStyle, writeSite } from './stamp.mjs';
import { checkFamily, readFamily } from './family.mjs';

const BRAND = dirname(fileURLToPath(import.meta.url));
const frameText = readFileSync(join(BRAND, 'frame.txt'), 'utf8');
const PAGE = '<title>A page</title>\n<meta name="description" content="What it is.">\n';
const page = (main) => `${PAGE}<main>${main}</main>\n`;
const refused = (fn, pattern) => assert.throws(fn, (e) => e instanceof Refused && pattern.test(e.message), `expected a refusal matching ${pattern}`);

// A site in a temporary folder: { 'site.json': {...}, 'pages/index.html': '…', 'a/picture.png': '…' }.
function site(files) {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  for (const [path, text] of Object.entries({ 'site.json': { base: 'https://one.example' }, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return dir;
}

test('the frame: ours reads', () => {
  const frame = readFrame(frameText);
  assert.equal(frame.brand.name, 'Mapstone Apps');
  assert.ok(frame.menu.length >= 1 && frame.foot.length >= 1);
  assert.deepEqual(readFrame('Brand | A | https://a.example/\nT | https://a.example/t\nFoot | P | https://a.example/p\nNote | n'), {
    brand: { name: 'A', url: 'https://a.example/' }, menu: [],
    foot: [{ name: 'T', url: 'https://a.example/t' }, { name: 'P', url: 'https://a.example/p' }],
    notes: ['n'],
  });
});

test('the frame: what is refused', () => {
  const brand = 'Brand | A | https://a.example/\n';
  for (const [text, why] of [
    ['Menu | A | https://a.example/', /no Brand line/],
    [brand + brand, /one Brand line/],
    [brand + 'Menu | <b> | https://a.example/', /< > or a double quote/],
    [brand + 'Menu | A | http://a.example/', /https address/],
    [brand + 'Menu | A | https://a.example/ x', /https address/],
    [brand + `Menu | ${'n'.repeat(41)} | https://a.example/`, /1 to 40 characters/],
    [brand + `Note | ${'n'.repeat(201)}`, /1 to 200 characters/],
    [brand + 'Link | A | https://a.example/', /not a Brand, Menu, Foot or Note line/],
    [brand + 'Note | a\nNote | b\nNote | c', /more than 2 notes/],
    [brand + 'Menu | A | https://a.example/\n'.repeat(9), /more than 8 menu/],
    [brand + `Note | ${'é'.repeat(190)}\n`.repeat(12), /longer than 4096 bytes/],
  ]) refused(() => readFrame(text), why);
});

test('a page: what the stamper reads from it', () => {
  const p = readPage(`<title>T &amp; t</title>\n<meta name="description" content="D">\n<meta property="og:type" content="article">\n<script type="application/ld+json">{"a":1}</script>\n<main class="prose" id="top"><!-- a note --><a href="#top">up</a> <a href="/x/?a=1&amp;b=2#y">x</a><form id="contact-form" data-product="P"></form></main>\n`, 'a/index.html');
  assert.equal(p.title, 'T &amp; t');
  assert.equal(p.description, 'D');
  assert.deepEqual(p.og, { type: 'article' });
  assert.equal(p.data, '{"a":1}');
  assert.deepEqual([...p.ids], ['top', 'contact-form']);
  assert.deepEqual(p.links, ['#top', '/x/?a=1&b=2#y']);
  assert.equal(p.form, true);
  assert.equal(readPage(page('<p>plain</p>'), 'b.html').form, false);
});

test('a page: content only, or it is refused', () => {
  for (const [source, why] of [
    ['<main>x</main>', /no <title>/],
    ['<title>T</title><main>x</main>', /no <meta name="description"/],
    [PAGE + '<p>x</p>', /then <main>…<\/main>, and nothing after it/],
    [page('x') + '<p>after</p>', /nothing after it/],
    [PAGE + '<main>a</main><main>b</main>', /one <main>/],
    [PAGE + PAGE + '<main>x</main>', /two titles/],
    ['<title>T</title><meta name="description" content="a"><meta name="description" content="b"><main>x</main>', /two description lines/],
    [PAGE + '<link rel="stylesheet" href="/mine.css"><main>x</main>', /before <main> a page has only/],
    [PAGE + '<link rel="canonical" href="https://one.example/"><main>x</main>', /before <main> a page has only/],
    [PAGE + '<meta property="og:url" content="https://one.example/"><main>x</main>', /before <main> a page has only/],
    [PAGE + '<meta property="og:image" content="https://other.example/a.png"><main>x</main>', /og:image is a picture of this site/],
    [PAGE + '<meta property="og:image" content="//other.example/a.png"><main>x</main>', /og:image is a picture of this site/],
    [PAGE + '<script>alert(1)</script><main>x</main>', /before <main> a page has only/],
    [PAGE + '<script type="application/ld+json">{not json}</script><main>x</main>', /not valid JSON/],
    [PAGE + '<script type="application/ld+json">{"a":"</b>"}</script><main>x</main>', /no < in it/],
    [page('<script src="https://x.example/a.js"></script>'), /<script> is not a page's to write/],
    [page('<STYLE>p{color:red}</STYLE>'), /<style> is not a page's to write/],
    [page('<link rel="stylesheet" href="/mine.css">'), /<link> is not a page's to write/],
    [page('<iframe src="https://x.example/"></iframe>'), /<iframe> is not a page's to write/],
    [page('<p style="color:red">x</p>'), /attribute style/],
    [page('<p STYLE=color:red>x</p>'), /attribute style/],
    [page('<a href="/" onclick="x()">x</a>'), /attribute onclick/],
    [page('<header data-of="the brand">x</header>'), /attribute data-of/],
    [page('<form action="https://x.example/">x</form>'), /attribute action/],
    [page('<img src="/a.png" srcset="/b.png 2x">'), /attribute srcset/],
    [page('<p class="lede homemade">x</p>'), /class "homemade" is not in the brand's stylesheet/],
    [page('<a href="http://x.example/">x</a>'), /a link is/],
    [page('<a href="//x.example/">x</a>'), /a link is/],
    [page('<a href="guide/">x</a>'), /a link is/],
    [page('<a href="javascript:x()">x</a>'), /a link is/],
    [page('<img src="data:image/png;base64,AAAA">'), /a link is/],
    [page('a < b'), /starts no tag/],
    [page('<p class="lede>x</p>'), /cannot read/],
    [page('<!-- never ends'), /cannot read|never ends/],
  ]) refused(() => readPage(source, 'p.html'), why);
});

test('a site: every page gets the same frame, stylesheet and address', () => {
  const dir = site({
    'site.json': { base: 'https://one.example', notes: ['A note of this site.'], private: ['tools'], sections: { app: { name: 'App', mark: ['M1 2h3'], pages: [['Overview', '/app/'], ['Guide', '/app/guide/']] } } },
    'pages/index.html': page('<h1 id="top">Home</h1><a href="/app/guide/#steps">guide</a> <a href="/app/media/a%20b.txt?x=1">file</a> <a href="/fonts/inter.woff2">font</a> <a href="#top">up</a>'),
    'pages/404.html': page('<h1>Not here</h1>'),
    'pages/app/index.html': page('<form id="contact-form"></form>'),
    'pages/app/guide/index.html': `<title>Guide</title>\n<meta name="description" content="How.">\n<meta property="og:type" content="article">\n<meta property="og:image" content="/app/media/a%20b.txt">\n<meta name="robots" content="noindex">\n<main><h2 id="steps">Steps</h2></main>`,
    'app/media/a b.txt': 'as it is',
    'tools/notes.html': 'not published, so not a page',
  });
  const out = buildSite(dir);
  const html = [...out].filter(([path]) => path.endsWith('.html'));
  assert.deepEqual(html.map(([path]) => path).sort(), ['404.html', 'app/guide/index.html', 'app/index.html', 'index.html']);
  const frame = readFrame(frameText);
  const menu = frame.menu.map((l) => `<a href="${l.url}">${l.name}</a>`).join('');
  const foot = frame.foot.map((l) => `<a href="${l.url}">${l.name}</a>`).join(' &middot; ');
  for (const [path, text] of html) {
    assert.ok(text.includes(`<header data-of="the brand"><nav><a class="brand" href="${frame.brand.url}">${frame.brand.name}</a>${menu}</nav></header>`), `${path}: the header`);
    assert.ok(text.includes(`<footer data-of="the brand">${foot}${frame.notes.map((n) => `<p>${n}</p>`).join('')}<p>A note of this site.</p></footer>`), `${path}: the footer`);
    for (const once of ['<header data-of=', '<footer data-of=', '<link rel="stylesheet" href="/style.css?v=', '<meta charset="utf-8">', '<main', '<script src="/site.js?v=']) {
      assert.equal(text.split(once).length, 2, `${path}: ${once} once`);
    }
    assert.ok(text.startsWith('<!doctype html><html lang="en"><head><meta charset="utf-8">'), `${path}: starts as a page`);
  }
  const home = out.get('index.html');
  assert.ok(home.includes('<link rel="canonical" href="https://one.example/">'));
  assert.ok(home.includes('<meta property="og:type" content="website"><meta property="og:title" content="A page"><meta property="og:description" content="What it is."><meta property="og:url" content="https://one.example/">'));
  assert.ok(!home.includes('contact.js') && !home.includes('subnav'));
  const app = out.get('app/index.html');
  assert.ok(app.includes('<script src="/contact.js?v='), 'the form brings its script');
  assert.ok(app.includes('<nav class="subnav" aria-label="App"><div class="subnav-in"><a class="subnav-name" href="/app/">'), 'a section page has its bar');
  assert.ok(app.includes('<a href="/app/" aria-current="page">Overview</a><a href="/app/guide/">Guide</a>'));
  assert.ok(app.includes('<path d="M1 2h3"/>') && app.includes('%3Cpath%20d%3D%22M1%202h3%22%2F%3E'), "the section's mark, in the bar and as the icon");
  const guide = out.get('app/guide/index.html');
  assert.ok(guide.includes('<a href="/app/">Overview</a><a href="/app/guide/" aria-current="page">Guide</a>'));
  assert.ok(guide.includes('<link rel="canonical" href="https://one.example/app/guide/">') && guide.includes('og:type" content="article"') && guide.includes('<meta name="robots" content="noindex">'));
  assert.ok(guide.includes('<meta property="og:image" content="https://one.example/app/media/a%20b.txt"><meta name="twitter:card" content="summary_large_image">'), 'a picture for sharing, by its full address');
  assert.ok(!home.includes('og:image') && !home.includes('twitter:card'));
  const missing = out.get('404.html');
  assert.ok(missing.includes('<meta name="robots" content="noindex">') && !missing.includes('canonical') && !missing.includes('og:url'));
  assert.equal(out.get('sitemap.xml').match(/<loc>[^<]+<\/loc>/g).join(), '<loc>https://one.example/app/</loc>,<loc>https://one.example/</loc>');
  assert.equal(out.get('robots.txt'), 'User-agent: *\nAllow: /\nSitemap: https://one.example/sitemap.xml\n');
  assert.ok(out.get('_config.yml').endsWith('\nexclude: [pages, brand, site.json, README.md, CLAUDE.md, tools]\n'), 'GitHub Pages is told what not to publish');
  assert.equal(out.get('style.css'), siteStyle());
  assert.ok(out.has('site.js') && out.has('contact.js') && out.get('fonts/inter.woff2').length > 10000);
  assert.ok(!out.has('app/media/a b.txt'), 'a file that is published as it is stays as it is');
});

test('a site: written in place, checked, and kept in step with its sources', () => {
  const dir = site({
    'pages/index.html': page('<h1>Home</h1><a href="/a/">a</a>'),
    'pages/a/index.html': page('<h1>A</h1>'),
    'picture.png': 'as it is',
  });
  const all = [...buildSite(dir).keys()].sort();
  assert.deepEqual(difference(dir), { write: [...buildSite(dir).keys()], remove: [] }, 'nothing is written yet');
  assert.deepEqual(writeSite(dir).write.sort(), all);
  assert.equal(readFileSync(join(dir, 'a/index.html'), 'utf8'), buildSite(dir).get('a/index.html'));
  assert.ok(readFileSync(join(dir, 'fonts/inter.woff2')).equals(readFileSync(join(BRAND, 'fonts/inter.woff2'))));
  assert.equal(readFileSync(join(dir, 'picture.png'), 'utf8'), 'as it is');
  assert.deepEqual(difference(dir), { write: [], remove: [] }, 'written: the check passes');
  assert.deepEqual(writeSite(dir).write, [], 'a second run writes nothing');

  // A finished page edited by hand, a page nobody stamped, a source that is gone.
  writeFileSync(join(dir, 'a/index.html'), 'edited by hand');
  writeFileSync(join(dir, 'stray.html'), '<p>not from pages/</p>');
  rmSync(join(dir, 'style.css'));
  assert.deepEqual(difference(dir), { write: ['style.css', 'a/index.html'], remove: ['stray.html'] });
  writeFileSync(join(dir, 'pages/index.html'), page('<h1>Home</h1>'));
  rmSync(join(dir, 'pages/a/index.html'));
  const second = writeSite(dir);
  assert.deepEqual([second.write.sort(), second.remove.sort()], [['index.html', 'sitemap.xml', 'style.css'], ['a/index.html', 'stray.html']]);
  assert.ok(!existsSync(join(dir, 'a/index.html')) && !existsSync(join(dir, 'stray.html')) && existsSync(join(dir, 'picture.png')));
  assert.deepEqual(difference(dir), { write: [], remove: [] });

  // The command line: what the check on every push runs.
  const run = (...args) => spawnSync(process.execPath, [join(BRAND, 'stamp.mjs'), ...args], { encoding: 'utf8' });
  assert.equal(run(dir, '--check').status, 0);
  writeFileSync(join(dir, 'stray.html'), 'x');
  assert.equal(run(dir, '--check').status, 1, 'a page nobody stamped fails the check by itself');
  writeFileSync(join(dir, 'index.html'), 'edited by hand');
  const failed = run(dir, '--check');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /to write: {2}index\.html\n {2}to remove: stray\.html/);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), 'edited by hand', '--check writes nothing');
  assert.equal(run(dir).status, 0);
  assert.equal(run(dir, '--check').status, 0);
  assert.equal(run().status, 2);
  assert.equal(run(dir, '--chek').status, 2);

  // A refusal writes nothing at all.
  writeFileSync(join(dir, 'pages/index.html'), page('<h1 class="nope">Home</h1>'));
  const before = readFileSync(join(dir, 'index.html'), 'utf8');
  refused(() => writeSite(dir), /class "nope"/);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), before);
  assert.equal(run(dir).status, 1);
  assert.match(run(dir, '--check').stderr, /Nothing written\. The stamper refuses:\npages\/index\.html: the class "nope"/);
});

test('a site: the menu item of the page and of every page under it is marked', () => {
  const frame = readFrame(frameText);
  const item = frame.menu[0];
  const path = new URL(item.url).pathname;
  const out = buildSite(site({ 'site.json': { base: new URL(item.url).origin }, 'pages/index.html': page('x'), [`pages${path}index.html`]: page('x'), [`pages${path}guide/index.html`]: page('x') }));
  const marked = `<a href="${item.url}" aria-current="true">`;
  assert.ok(out.get(`${path.slice(1)}index.html`).includes(marked) && out.get(`${path.slice(1)}guide/index.html`).includes(marked));
  assert.ok(!out.get('index.html').includes('aria-current'), 'the home page marks nothing');
});

test('a site: nothing is built when one thing is wrong, and every reason is given', () => {
  const ok = { 'pages/index.html': page('<h1 id="top">x</h1>') };
  for (const [files, why] of [
    [{ ...ok, 'pages/a.html': page('<a href="/nowhere/">x</a>') }, /pages\/a\.html: \/nowhere\/ leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/index.html">x</a>') }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/#bottom">x</a>') }, /no id="bottom" on that page/],
    [{ ...ok, 'pages/a.html': page('<a href="#bottom">x</a>') }, /no id="bottom"/],
    [{ ...ok, 'pages/a.html': page('<img src="/missing.png">') }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': PAGE + '<meta property="og:image" content="/missing.png"><main>x</main>' }, /pages\/a\.html: \/missing\.png leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/%E0%A4%A">x</a>') }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/stray.html">x</a>'), 'stray.html': 'x' }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/pages/index.html">x</a>') }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/site.json">x</a>') }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/.hidden/x.txt">x</a>'), '.hidden/x.txt': 'x' }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/_drafts/x.txt">x</a>'), '_drafts/x.txt': 'x' }, /leads nowhere/],
    [{ ...ok, 'site.json': { base: 'https://one.example', private: ['worker'] }, 'pages/a.html': page('<a href="/worker/x.js">x</a>'), 'worker/x.js': 'x' }, /leads nowhere/],
    [{ ...ok, 'pages/a.html': page('<a href="/media">x</a>'), 'media/x.txt': 'x' }, /leads nowhere/],
    [{ ...ok, 'pages/picture.png': 'x' }, /pages\/picture\.png: pages\/ holds pages only/],
    [{ ...ok, 'pages/fonts/index.html': page('x') }, /this name is the stamper's/],
    [{ ...ok, 'pages/brand/index.html': page('x') }, /not published/],
    [{ ...ok, 'pages/_x/index.html': page('x') }, /not published/],
    [{ ...ok, 'site.json': { base: 'https://one.example', private: ['worker'] }, 'pages/worker/index.html': page('x') }, /not published/],
    [{ ...ok, 'site.json': { base: 'https://one.example', private: ['../x'] } }, /"private" is a list/],
    [{ ...ok, 'pages/a.html': page('<p class="nope">x</p>'), 'pages/b.html': '<main>x</main>' }, /pages\/a\.html: the class "nope"[\s\S]*pages\/b\.html: no <title>/],
    [{ ...ok, 'site.json': { base: 'http://one.example' } }, /"base" is the site's address/],
    [{ ...ok, 'site.json': { base: 'https://one.example/' } }, /"base" is the site's address/],
    [{ ...ok, 'site.json': '{' }, /site\.json/],
    [{ ...ok, 'site.json': { base: 'https://one.example', notes: ['a', 'b', 'c'] } }, /"notes" is at most 2/],
    [{ ...ok, 'site.json': { base: 'https://one.example', sections: { app: { name: 'App', mark: ['M1 2'], pages: [['Overview', '/app/']] } } } }, /section "app": no page at \/app\//],
    [{ ...ok, 'site.json': { base: 'https://one.example', sections: { app: { name: 'App', mark: ['"><script>'], pages: [['Overview', '/app/']] } } } }, /"mark" is a list of SVG path data/],
    [{ ...ok, 'site.json': { base: 'https://one.example', sections: { app: { name: 'App', mark: ['M1 2'], pages: [['Overview', '/other/']] } } } }, /"pages" is a list/],
  ]) refused(() => buildSite(site(files)), why);
  refused(() => buildSite(site({})), /no pages\/ folder/);
});

test('the stylesheet: our own fonts, nothing from another company', () => {
  const forSites = siteStyle();
  assert.ok(forSites.includes('url(/fonts/inter.woff2)') && forSites.includes('url(/fonts/space-grotesk.woff2)') && forSites.includes('url(/fonts/jetbrains-mono.woff2)'));
  assert.ok(forSites.includes('.subnav{') && forSites.includes('header[data-of]{position:sticky'));
  assert.ok(!/@import|googleapis|gstatic/.test(forSites), 'no page asks another company for a font');
});

test('this repository\'s own site is stamped', () => {
  const out = buildSite(join(BRAND, '..'));
  assert.ok(out.get('index.html').includes('<header data-of="the brand">'));
  assert.deepEqual(difference(join(BRAND, '..')), { write: [], remove: [] }, 'run `node brand/stamp.mjs .` and commit what it writes');
});

// ---------------------------------------------------------------- the family list

const entry = (id, more = {}) => ({ id, name: id.toUpperCase(), url: `https://${id}.example/`, line: `What ${id} is`, logo: `https://${id}.example/l.svg`, color: '#112233', ink: '#FFFFFF', privacy: null, terms: `https://${id}.example/terms`, ...more });
const file = (products, more = {}) => ({ version: 1, updated: '2026-12-17', company: entry('co'), products, ...more });

test('the family list: the checks on products.json', () => {
  const f = checkFamily(file([entry('a'), entry('B'), entry('c', { name: '' }), entry('d', { line: 'x'.repeat(141) }), entry('e', { url: 'http://e.example/' }), entry('f', { color: 'red' }), entry('g', { terms: 'javascript:1' }), entry('h', { logo: null }), entry('i', { extra: 1 })]));
  assert.deepEqual(f.products.map((p) => p.id), ['a', 'i'], 'only the entries that pass, in order');
  assert.equal(f.products[1].extra, undefined, 'fields it does not use are dropped');
  assert.equal(checkFamily(file([entry('a')], { version: 2 })), null, 'another version is not used');
  assert.equal(checkFamily(file([entry('B')])), null, 'no product passes: not used');
  assert.equal(checkFamily(file([entry('a')], { company: entry('co', { ink: '#fff' }) })), null, 'the company must pass');
});

test('the family list: the company first, this site left out, the footer tag only', () => {
  const f = checkFamily(file([entry('a'), entry('me'), entry('b', { url: 'https://one.example/x' })]));
  assert.deepEqual(familyList(f, 'me', 'https://one.example'), [
    { name: 'CO', url: 'https://co.example/?utm_source=me&utm_medium=footer', line: 'What co is' },
    { name: 'A', url: 'https://a.example/?utm_source=me&utm_medium=footer', line: 'What a is' },
  ]);
});

test('the family list: ours is usable, and the footer and the home page use it', () => {
  const f = readFamily();
  assert.ok(f, 'brand/family.json passes the checks');
  const out = buildSite(join(BRAND, '..'));
  const items = familyList(f, 'mapstone', 'https://mapstoneapps.com');
  assert.ok(items.length >= 2 && items[0].name === f.company.name);
  for (const l of items) assert.ok(!l.url.includes('mapstoneapps.com'), `${l.name}: not this site`);
  for (const [path, text] of out) {
    if (!path.endsWith('.html')) continue;
    assert.ok(text.includes(`<div class="family"><h2>More from ${f.company.name}</h2><ul>`), `${path}: the family block`);
    for (const l of items) assert.ok(text.includes(`<a href="${l.url.replace(/&/g, '&amp;')}">${l.name}</a>`), `${path}: ${l.name}`);
  }
  assert.ok(out.get('index.html').includes(`"parentOrganization":{"@type":"Organization","name":"${f.company.name}","url":"${f.company.url}"}`));
});

test('the family list: a fetch that fails keeps the copy we have', async () => {
  const { fetchFamily } = await import('./family.mjs');
  const http = await import('node:http');
  const good = JSON.stringify(file([entry('a')]));
  const routes = { '/good': good, '/v2': JSON.stringify(file([entry('a')], { version: 2 })), '/big': ' '.repeat(101 * 1024) + good, '/html': '<html>' };
  const server = http.createServer((req, res) => {
    if (req.url === '/slow') return setTimeout(() => res.end(good), 4000);
    if (!(req.url in routes)) { res.writeHead(404); return res.end(); }
    res.end(routes[req.url]);
  });
  await new Promise((ok) => server.listen(0, ok));
  const at = (p) => `http://localhost:${server.address().port}${p}`;
  try {
    assert.equal(await fetchFamily(at('/good')), good + '\n');
    for (const [p, why] of [['/missing', /HTTP 404/], ['/v2', /version 1/], ['/big', /100 KB/], ['/html', /not JSON/], ['/slow', /abort|timeout/i]]) {
      await assert.rejects(fetchFamily(at(p)), why, p);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
