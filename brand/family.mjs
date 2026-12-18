#!/usr/bin/env node
// The family list: VestaNabu LLC's products, published by the company at
// https://www.vestanabullc.com/products.json (site.json "family.source").
//
//   node brand/family.mjs            fetches the file and, when it is good,
//                                    saves it as brand/family.json
//
// brand/family.json is committed: it is the built-in copy and the last copy
// that worked. The stamper reads only it, so a page is never built from the
// network, and a fetch that fails (vestanabullc.com down, too slow, too big,
// a version other than 1, no entry that passes) keeps it as it is. The
// scheduled run (.github/workflows/family.yml) fetches it once a day, stamps
// the site and commits what changed.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BRAND = dirname(fileURLToPath(import.meta.url));
export const FAMILY_FILE = join(BRAND, 'family.json');
const MOST_BYTES = 100 * 1024;
const WAIT_MS = 3000;

const ID = /^[a-z0-9-]{1,40}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const text = (s, most) => typeof s === 'string' && s.trim() !== '' && [...s].length <= most && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u.test(s);
const https = (s) => { if (typeof s !== 'string' || !s.startsWith('https://')) return false; try { return new URL(s).protocol === 'https:'; } catch { return false; } };

// One entry, or null when it fails a check.
export function checkEntry(e) {
  if (!e || typeof e !== 'object') return null;
  if (typeof e.id !== 'string' || !ID.test(e.id)) return null;
  if (!text(e.name, 40) || !text(e.line, 140)) return null;
  if (!https(e.url) || !https(e.logo)) return null;
  for (const key of ['privacy', 'terms']) if (e[key] !== null && !https(e[key])) return null;
  if (typeof e.color !== 'string' || !COLOR.test(e.color) || typeof e.ink !== 'string' || !COLOR.test(e.ink)) return null;
  const { id, name, line, url, logo, color, ink, privacy, terms } = e;
  return { id, name, line, url, logo, color, ink, privacy, terms };
}

// The whole file: { updated, company, products } with only the entries that
// pass, or null when it is not to be used.
export function checkFamily(data) {
  if (!data || typeof data !== 'object' || data.version !== 1) return null;
  const company = checkEntry(data.company);
  if (!company || !Array.isArray(data.products)) return null;
  const products = data.products.map(checkEntry).filter(Boolean);
  if (!products.length) return null;
  return { updated: typeof data.updated === 'string' ? data.updated : '', company, products };
}

export const readFamily = (file = FAMILY_FILE) => {
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  return checkFamily(data);
};

// Fetches the file: its text when it is usable, else throws why not.
export async function fetchFamily(url) {
  const signal = AbortSignal.timeout(WAIT_MS);
  const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > MOST_BYTES) throw new Error('bigger than 100 KB');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MOST_BYTES) { await reader.cancel(); throw new Error('bigger than 100 KB'); }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  let data;
  try { data = JSON.parse(body); } catch { throw new Error('not JSON'); }
  if (!checkFamily(data)) throw new Error('not version 1, or no entry passes the checks');
  return body.endsWith('\n') ? body : body + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = JSON.parse(readFileSync(join(BRAND, '..', 'site.json'), 'utf8'));
  const url = site.family?.source;
  if (!https(url)) { console.error('site.json: "family.source" is the https address of products.json'); process.exit(2); }
  try {
    const body = await fetchFamily(url);
    let old = '';
    try { old = readFileSync(FAMILY_FILE, 'utf8'); } catch {}
    if (body === old) console.log(`family: ${url} is the same as brand/family.json`);
    else { writeFileSync(FAMILY_FILE, body); console.log(`family: brand/family.json updated from ${url}`); }
  } catch (e) {
    console.log(`family: could not use ${url} (${e.message}); brand/family.json kept as it is`);
  }
}
