// Dropbox-Zugriff: Anmeldung per OAuth 2 mit PKCE (ohne App-Secret), Dateien im App-Ordner laden und speichern.
import { DROPBOX_APP_KEY } from './config.js';
import { getValue, setValue } from './photos.js';

const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
const CONTENT = 'https://content.dropboxapi.com/2/files/';
const API = 'https://api.dropboxapi.com/2/';
const TOKEN_KEY = 'dropboxToken';
const VERIFIER_KEY = 'photopairs.pkce';

let token = null; // { access, exp, refresh }
export const configured = () => Boolean(DROPBOX_APP_KEY);
export const connected = () => Boolean(token?.refresh);
// Diese Adresse muss in der Dropbox-App als „Redirect URI“ eingetragen sein.
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

async function saveToken(j) {
  token = j && { access: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000, refresh: j.refresh_token ?? token?.refresh };
  await setValue(TOKEN_KEY, token);
}

export async function init() {
  token = (await getValue(TOKEN_KEY)) || null;
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return;
  // Rückkehr von der Dropbox-Anmeldung
  const verifier = localStorage.getItem(VERIFIER_KEY);
  localStorage.removeItem(VERIFIER_KEY);
  history.replaceState(null, '', `${location.pathname}#/einstellungen`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  if (params.has('error')) throw new Error('Die Dropbox-Anmeldung wurde abgebrochen.');
  if (!verifier) return;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code: params.get('code'), client_id: DROPBOX_APP_KEY, code_verifier: verifier, redirect_uri: redirectUri() }),
  });
  if (!res.ok) throw new Error(`Die Dropbox-Anmeldung ist fehlgeschlagen (${res.status}).`);
  await saveToken(await res.json());
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function login() {
  if (!crypto.subtle) throw new Error('Die Anmeldung geht nur über eine sichere Adresse (https).');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  localStorage.setItem(VERIFIER_KEY, verifier);
  location.href = `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
    client_id: DROPBOX_APP_KEY, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
    redirect_uri: redirectUri(), token_access_type: 'offline',
  })}`;
}
export async function logout() {
  try { await call(`${API}auth/token/revoke`); } catch { /* Zugang hier trotzdem vergessen */ }
  await saveToken(null);
}

async function accessToken() {
  if (!connected()) throw new Error('Nicht mit Dropbox verbunden.');
  if (Date.now() < token.exp) return token.access;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refresh, client_id: DROPBOX_APP_KEY }),
  });
  if (res.status === 400 || res.status === 401) {
    await saveToken(null);
    throw new Error('Die Dropbox-Anmeldung ist abgelaufen. Bitte neu verbinden.');
  }
  if (!res.ok) throw new Error(`Dropbox ist nicht erreichbar (${res.status}).`);
  await saveToken(await res.json());
  return token.access;
}

// Liefert die Antwort; 409 (Datei fehlt, Konflikt) wird als Fehler mit .summary geworfen.
async function call(url, { arg, json, body } = {}) {
  const headers = { Authorization: `Bearer ${await accessToken()}` };
  if (arg) headers['Dropbox-API-Arg'] = JSON.stringify(arg);
  if (body) headers['Content-Type'] = 'application/octet-stream';
  if (json) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: 'POST', headers, body: json ? JSON.stringify(json) : body });
    if (res.ok) return res;
    if (res.status === 429 && attempt < 4) { // zu viele Anfragen: kurz warten
      await new Promise((r) => setTimeout(r, 1000 * Math.min(30, Number(res.headers.get('Retry-After')) || 2)));
      continue;
    }
    const err = new Error(`Dropbox meldet einen Fehler (${res.status}).`);
    if (res.status === 409) {
      err.summary = (await res.json().catch(() => ({}))).error_summary || '';
      if (err.summary.includes('insufficient_space')) err.message = 'In deiner Dropbox ist kein Platz mehr.';
    }
    throw err;
  }
}

const unlessMissing = (err) => { if (err.summary?.includes('not_found')) return null; throw err; };

// → { blob, rev } oder null, wenn es die Datei nicht gibt
export async function download(path) {
  const res = await call(`${CONTENT}download`, { arg: { path } }).catch(unlessMissing);
  return res && { blob: await res.blob(), rev: JSON.parse(res.headers.get('Dropbox-API-Result') || '{}').rev };
}

// rev = erwartete Version, null = Datei darf noch nicht existieren, 'overwrite' = egal.
// Liefert false, wenn ein anderes Gerät inzwischen gespeichert hat.
export async function upload(path, blob, rev) {
  const mode = rev === 'overwrite' ? 'overwrite' : rev ? { '.tag': 'update', update: rev } : 'add';
  try {
    await call(`${CONTENT}upload`, { arg: { path, mode, autorename: false, mute: true, strict_conflict: rev !== 'overwrite' }, body: blob });
    return true;
  } catch (err) {
    if (err.summary?.includes('conflict')) return false;
    throw err;
  }
}

// → Dateinamen im Ordner (leer, wenn es ihn noch nicht gibt)
export async function list(path) {
  const names = [];
  let res = await call(`${API}files/list_folder`, { json: { path } }).catch(unlessMissing);
  while (res) {
    const j = await res.json();
    names.push(...j.entries.filter((e) => e['.tag'] === 'file').map((e) => e.name));
    res = j.has_more ? await call(`${API}files/list_folder/continue`, { json: { cursor: j.cursor } }) : null;
  }
  return names;
}
export const remove = (path) => call(`${API}files/delete_v2`, { json: { path } }).catch(unlessMissing);
