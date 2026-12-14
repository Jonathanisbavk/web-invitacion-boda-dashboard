// Prepara _site/ (página y data.json) antes de desplegar Pages.
// Públicos: solo los totales. Nombres, fechas y mensajes van cifrados con DASHBOARD_PASSWORD.
// Los correos de la hoja no se publican nunca.
import { webcrypto as crypto } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ITERATIONS = 600000;
const MIN_PASSWORD = 12;
const sheetUrl = process.env.SHEET_CSV_URL;
const password = (process.env.DASHBOARD_PASSWORD || '').trim();
if (!sheetUrl) throw new Error('Falta el secreto SHEET_CSV_URL');
if (password && password.length < MIN_PASSWORD) throw new Error(`DASHBOARD_PASSWORD debe tener al menos ${MIN_PASSWORD} caracteres`);

function parseCsv(input) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '"') { if (quoted && input[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) { if (char === '\r' && input[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  row.push(cell); rows.push(row);
  if (rows[0][0]) rows[0][0] = rows[0][0].replace(/^\uFEFF/, '');
  return rows.filter(cells => cells.some(value => value.trim()));
}

const normalize = value => String(value ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function readGuests(rows) {
  const headers = (rows[0] || []).map(normalize);
  const column = name => {
    const index = headers.findIndex(header => header.includes(name));
    // Sin columna reconocida se detiene: adivinar podría publicar el dato equivocado.
    if (index < 0) throw new Error(`La hoja no tiene la columna «${name}»`);
    return index;
  };
  const fields = { timestamp: column('marca temporal'), name: column('nombre completo'), confirmed: column('confirma su asistencia'), church: column('ceremonia religiosa'), reception: column('recepcion'), message: column('buenos deseos') };
  const text = (row, field) => String(row[fields[field]] ?? '').trim();
  return rows.slice(1).filter(row => text(row, 'name')).map(row => ({
    timestamp: text(row, 'timestamp'), name: text(row, 'name'),
    confirmed: /^si\b/.test(normalize(text(row, 'confirmed'))),
    church: /^si\b/.test(normalize(text(row, 'church'))),
    reception: /^si\b/.test(normalize(text(row, 'reception'))),
    message: text(row, 'message')
  }));
}

async function encrypt(value) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  const base64 = bytes => Buffer.from(bytes).toString('base64');
  return { iterations: ITERATIONS, salt: base64(salt), iv: base64(iv), data: base64(data) };
}

const response = await fetch(sheetUrl, { headers: { accept: 'text/csv,*/*;q=0.8' }, signal: AbortSignal.timeout(30000) });
if (!response.ok) throw new Error(`La hoja respondió ${response.status}`);
const guests = readGuests(parseCsv(await response.text()));
const count = field => guests.filter(guest => guest[field]).length;
const output = {
  totals: { total: guests.length, confirmed: count('confirmed'), church: count('church'), reception: count('reception'), messages: count('message') },
  locked: password ? await encrypt(guests) : null
};
const site = resolve(import.meta.dirname, '../_site');
await mkdir(site, { recursive: true });
await copyFile(resolve(import.meta.dirname, '../index.html'), resolve(site, 'index.html'));
await writeFile(resolve(site, 'data.json'), JSON.stringify(output));
console.log(`Panel actualizado: ${guests.length} respuestas, ${password ? 'detalle cifrado' : 'solo totales (falta DASHBOARD_PASSWORD)'}`);
