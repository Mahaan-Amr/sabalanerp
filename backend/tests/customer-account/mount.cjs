const fs = require('node:fs'),
  path = require('node:path'),
  { createRequire } = require('node:module');
const src = path.resolve(__dirname, '../../../frontend');
const fromUI = createRequire(path.join(src, 'package.json'));
const pw = require('@playwright/test');
const esbuild = fromUI('esbuild');
const read = (file) => fs.readFileSync(path.resolve(src, file), 'utf8');
async function mount({ entry, origin, cookies, previous = false }, work) {
  const plugins = [require('./styles.cjs')];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Use isolated loopback URL');
  const compile = async (plugins) =>
    (
      await esbuild.build({
        absWorkingDir: src,
        stdin: {
          contents: `import {createRoot} from 'react-dom/client'
import {AppRouterContext} from 'next/dist/shared/lib/app-router-context.shared-runtime'
import {PathnameContext,SearchParamsContext} from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
const router = {
  push: url => location.assign(url),
  replace: url => location.replace(url),
  back: () => history.back(),
  prefetch: () => Promise.resolve(),
  refresh: () => location.reload(),
}
const render = element => createRoot(document.querySelector('#root')).render(
  <AppRouterContext.Provider value={router}>
    <PathnameContext.Provider value={location.pathname}>
      <SearchParamsContext.Provider value={new URLSearchParams(location.search)}>
        {element}
      </SearchParamsContext.Provider>
    </PathnameContext.Provider>
  </AppRouterContext.Provider>
)
${entry}`,
          resolveDir: src,
          loader: 'tsx',
        },
        bundle: true,
        write: false,
        jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
        plugins,
      })
    ).outputFiles[0].text;
  const run = (...args) =>
    require('child_process').execFileSync('git', args, { cwd: src, encoding: 'utf8', maxBuffer: 4000000 });
  const base = process.env.CUSTOMER_ACCOUNT_PREDECESSOR || '317eeb26a7943b90dc588f407020a2707f3130ef';
  // Only the first navigation uses the earlier component sources. Keep dependencies and CSS current.
  const changed =
    previous &&
    new Set(
      run('diff', '--name-only', '--diff-filter=M', base + '...HEAD', '--', 'src')
        .trim()
        .split(/\r?\n/),
    );
  const prior = {
    name: 'prior',
    setup(b) {
      b.onLoad({ filter: /\.tsx?$/ }, ({ path: file }) => {
        const key = 'frontend/' + path.relative(src, file).split(path.sep).join('/');
        if (changed.has(key))
          return { loader: key.endsWith('.tsx') ? 'tsx' : 'ts', contents: run('show', base + ':' + key) };
      });
    },
  };
  const older = previous && (await compile([prior, ...plugins])),
    js = await compile(plugins);
  let first = previous;
  if (older === js) throw Error('Missing prior');
  const config = fromUI('./tailwind.config.js');
  const css = (
    await fromUI('postcss')([
      fromUI('tailwindcss')({
        ...config,
        content: config.content.map((g) => path.resolve(src, g).replaceAll('\\', '/')),
      }),
      fromUI('autoprefixer'),
    ]).process(
      ['src/styles/design-system-tokens.css', 'src/styles/print.css', 'src/app/globals.css'].map(read).join('\n'),
      { from: undefined },
    )
  ).css;
  const browser = await pw.chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
  try {
    const context = await browser.newContext({
      locale: 'fa-IR',
      timezoneId: 'Asia/Tehran',
      baseURL: origin,
      serviceWorkers: 'block',
    });
    await context.addCookies(cookies);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error(e);
    });
    await page.route('**/*', (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname === '/index.js') {
        const body = first ? older : js;
        first = false;
        return route.fulfill({ contentType: 'text/javascript', body });
      }
      if (url.pathname === '/index.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (/^\/yekan-bakh\/[\w-]+\.woff2$/.test(url.pathname))
        return route.fulfill({ path: path.join(src, 'public', url.pathname) });
      if (req.resourceType() === 'document')
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html dir="rtl" lang="fa"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/index.css"><div id="root"></div><script src="/index.js"></script></html>',
        });
      return route.abort();
    });
    try {
      await work({ page, context, expect: pw.expect });
      if (errors.length) throw errors[0];
    } catch (e) {
      console.error((await page.locator('body').innerText()).slice(0, 1200));
      throw e;
    }
  } finally {
    await browser.close();
  }
}
module.exports = { mount };
