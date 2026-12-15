// Builds webapp.js: your AgriGuide web page with its libraries inlined,
// so the APK can open without any internet. Run it again whenever public/index.html changes.
const fs = require('fs'), path = require('path'), os = require('os');
const src = process.argv[2] || path.join(__dirname, 'ui', 'index.html');
const cache = path.join(__dirname, 'vendor');

(async () => {
  if (!fs.existsSync(src)) { console.error('Cannot find ' + src + '\nGive the path to public/index.html, for example:\n  node build-webapp.js "C:\\path\\to\\agriguide\\public\\index.html"'); process.exit(1); }
  let html = fs.readFileSync(src, 'utf8');
  const original = html;
  // libraries can come from your own server (/vendor/...) or from the online CDN
  const re = /<script src="((?:https:\/\/cdn\.jsdelivr\.net\/|\/vendor\/)[^"]+)"><\/script>/g;
  const code = {};
  for (const m of html.matchAll(re)) {
    const u = m[1];
    if (u.startsWith('/vendor/')) {
      const f = path.join(path.dirname(src), u.slice(1));
      if (!fs.existsSync(f)) throw new Error('Missing file ' + f + ' (the public/vendor folder must contain the three library files)');
      code[u] = fs.readFileSync(f, 'utf8');
    } else {
      const f = path.join(cache, u.replace(/[^a-z0-9.]+/gi, '_'));
      if (!fs.existsSync(f)) {
        fs.mkdirSync(cache, { recursive: true });
        console.log('Downloading ' + u);
        const r = await fetch(u);
        if (!r.ok) throw new Error('Download failed (' + r.status + '): ' + u);
        fs.writeFileSync(f, await r.text());
      }
      code[u] = fs.readFileSync(f, 'utf8');
    }
  }
  const n = Object.keys(code).length;
  if (n < 3) throw new Error('Expected 3 library scripts in index.html but found ' + n + '. Check the three <script src=...> lines near the top of the page.');
  html = html.replace(re, (m, u) => '<script>' + code[u].replace(/<\/script/gi, '<\\/script') + '</script>');
  if (/<script[^>]+src=/i.test(html)) console.warn('Warning: the page still loads an outside script, so it will not fully work offline.');
  // stop here if the page itself has a code error, so a broken app is never built
  const mine = [...original.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
  if (!mine.length) throw new Error('Could not find the main <script> block in index.html');
  for (const c of mine) { try { new Function(c); } catch (e) { throw new Error('The page has a code error, so the app was NOT built: ' + e.message + '\nFix index.html first (see the line check I gave you), then run this again.'); } }
  fs.writeFileSync(path.join(__dirname, 'webapp.js'), 'export default ' + JSON.stringify(html) + ';\n');
  console.log('Done: webapp.js (' + Math.round(html.length / 1024) + ' KB) with ' + n + ' libraries inside');
})().catch(e => { console.error(e.message); process.exit(1); });
