'use strict';
const fs = require('node:fs');
const path = require('node:path');
const apiBase = String(process.env.AGRI_API_BASE || '').trim().replace(/\/+$/, '');
if (!/^https:\/\//i.test(apiBase) && !/^http:\/\/(localhost|10\.0\.2\.2)(:\d+)?$/i.test(apiBase)) {
  console.error('Set AGRI_API_BASE to your HTTPS server URL before preparing the Android app.');
  process.exit(1);
}
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'public', 'index.html');
const webDir = path.join(root, 'www');
let html = fs.readFileSync(source, 'utf8');
if (!html.includes('</head>')) throw new Error('Could not find </head> in public/index.html');
html = html.replace('</head>', '<script src="capacitor-api-config.js"></script></head>');
fs.mkdirSync(webDir, { recursive: true });
fs.writeFileSync(path.join(webDir, 'index.html'), html, 'utf8');
fs.writeFileSync(path.join(webDir, 'capacitor-api-config.js'), 'window.AGRI_API_BASE = ' + JSON.stringify(apiBase) + ';\n', 'utf8');
console.log('Prepared the user app only in www/. Staff pages are not copied.');
