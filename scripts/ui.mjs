#!/usr/bin/env node
import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'ui', 'dist');

const HOST = process.env.REVERTDB_UI_HOST || '127.0.0.1';
const PORT = Number(process.env.REVERTDB_UI_PORT || process.env.PORT || 3000);

const { RevertDB, ValidationError } = await import(
  pathToFileURL(path.join(ROOT, 'dist', 'index.js')).href
);

const revert = new RevertDB({
  driver: 'mysql',
  connection: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'application',
  },
});

const STATUS_BY_CODE = {
  E_CONFLICT: 409,
  E_UNDO_NOT_FOUND: 404,
  E_TABLE_NOT_FOUND: 404,
  E_VALIDATION: 400,
  E_CONFIG: 400,
  E_CONNECTION: 503,
  E_QUERY: 500,
  E_TRACKING: 500,
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

let connecting = null;

async function ensureConnected() {
  if (revert.isConnected()) return;
  if (connecting) return connecting;
  connecting = (async () => {
    try {
      await revert.disconnect();
      await revert.connect();
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function errorPayload(err) {
  const code = typeof err?.code === 'string' ? err.code : undefined;
  const status = STATUS_BY_CODE[code] ?? 500;
  const body = { error: err?.message || 'Erro interno do servidor', code };
  if (err?.conflict) body.conflict = err.conflict;
  return { status, body };
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(new ValidationError('Corpo da requisição muito grande'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ValidationError('JSON inválido no corpo da requisição'));
      }
    });
    req.on('error', reject);
  });
}

function parseInteger(value, name) {
  if (!/^\d+$/.test(value)) {
    throw new ValidationError(`"${name}" deve ser um inteiro não negativo`);
  }
  return Number(value);
}

function parseHistoryQuery(params) {
  const query = {};

  const table = params.get('table');
  if (table) query.table = table;

  const recordId = params.get('recordId');
  if (recordId) {
    query.recordId = /^-?\d+$/.test(recordId) ? Number(recordId) : recordId;
  }

  for (const key of ['from', 'to']) {
    const raw = params.get(key);
    if (!raw) continue;
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) {
      throw new ValidationError(`"${key}" não é uma data/hora válida: ${raw}`);
    }
    query[key] = date;
  }

  const userId = params.get('userId');
  if (userId) query.userId = userId;

  const changesetId = params.get('changesetId');
  if (changesetId) query.changesetId = changesetId;

  const id = params.get('id');
  if (id) query.id = id;

  const activeOnly = params.get('activeOnly');
  if (activeOnly === 'true' || activeOnly === '1') query.activeOnly = true;
  if (activeOnly === 'false' || activeOnly === '0') query.activeOnly = false;

  const limit = params.get('limit');
  if (limit) query.limit = parseInteger(limit, 'limit');

  const offset = params.get('offset');
  if (offset) query.offset = parseInteger(offset, 'offset');

  return query;
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    let error = null;
    try {
      await ensureConnected();
    } catch (err) {
      error = err?.message || String(err);
    }
    const connected = revert.isConnected();
    let tracked = 0;
    if (connected) {
      try {
        tracked = (await revert.listTracked()).length;
      } catch (err) {
        error = err?.message || String(err);
      }
    }
    return sendJson(res, connected ? 200 : 503, {
      ok: connected,
      connected,
      database: connected ? (process.env.DB_NAME ?? null) : null,
      tracked,
      error,
    });
  }

  if (method === 'GET' && pathname === '/api/tables') {
    await ensureConnected();
    return sendJson(res, 200, await revert.listTracked());
  }

  if (method === 'POST' && pathname === '/api/tables') {
    const body = await readJson(req);
    const tables = Array.isArray(body?.tables)
      ? body.tables.filter((t) => typeof t === 'string' && t.trim().length > 0)
      : [];
    const schema =
      typeof body?.schema === 'string' && body.schema.trim().length > 0
        ? body.schema.trim()
        : undefined;
    await ensureConnected();
    await revert.track({ tables, schema });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'DELETE' && pathname === '/api/tables') {
    const body = await readJson(req);
    const tables = Array.isArray(body?.tables)
      ? body.tables.filter((t) => typeof t === 'string' && t.trim().length > 0)
      : [];
    const schema =
      typeof body?.schema === 'string' && body.schema.trim().length > 0
        ? body.schema.trim()
        : undefined;
    await ensureConnected();
    await revert.untrack(tables, schema);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/changes') {
    await ensureConnected();
    return sendJson(res, 200, await revert.history(parseHistoryQuery(url.searchParams)));
  }

  const undoMatch = pathname.match(/^\/api\/changes\/([^/]+)\/undo$/);
  if (undoMatch) {
    if (method !== 'POST') {
      return sendJson(res, 405, { error: 'Método não permitido', code: 'E_VALIDATION' });
    }
    const id = decodeURIComponent(undoMatch[1]);
    const body = await readJson(req);
    const strategy = body?.strategy === 'force' ? 'force' : 'abort';
    await ensureConnected();
    return sendJson(res, 200, await revert.undo(id, { strategy }));
  }

  const changeMatch = pathname.match(/^\/api\/changes\/([^/]+)$/);
  if (changeMatch) {
    if (method !== 'GET') {
      return sendJson(res, 405, { error: 'Método não permitido', code: 'E_VALIDATION' });
    }
    const id = decodeURIComponent(changeMatch[1]);
    await ensureConnected();
    const change = await revert.getChange(id);
    if (!change) {
      return sendJson(res, 404, { error: 'Mudança não encontrada', code: 'E_UNDO_NOT_FOUND' });
    }
    const preview = await revert.preview(id);
    return sendJson(res, 200, { change, preview });
  }

  if (pathname.startsWith('/api/')) {
    return sendJson(res, 404, { error: 'Rota não encontrada', code: 'E_UNDO_NOT_FOUND' });
  }

  return null;
}

function resolveStatic(pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;

  const target = path.resolve(DIST, `.${rel}`);
  const relative = path.relative(DIST, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;

  try {
    if (fs.statSync(target).isFile()) return target;
  } catch {
    /* not a file */
  }
  return null;
}

function serveStatic(res, pathname) {
  if (!fs.existsSync(DIST)) {
    return sendJson(res, 500, {
      error: 'Interface não construída. Execute: npm run ui:build',
      code: 'E_CONFIG',
    });
  }

  const file = resolveStatic(pathname) ?? resolveStatic('/index.html');
  if (!file) {
    return sendJson(res, 404, { error: 'Arquivo não encontrado', code: 'E_TABLE_NOT_FOUND' });
  }

  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  Promise.resolve()
    .then(() => handleApi(req, res, url))
    .then((handled) => {
      if (handled === null || handled === undefined) {
        if (url.pathname.startsWith('/api/')) {
          if (!res.headersSent) sendJson(res, 404, { error: 'Rota não encontrada' });
          return;
        }
        serveStatic(res, url.pathname);
      }
    })
    .catch((err) => {
      const { status, body } = errorPayload(err);
      if (!res.headersSent) {
        sendJson(res, status, body);
      } else {
        res.end();
      }
    });
});

server.listen(PORT, HOST, async () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`RevertDB UI  →  ${url}`);
  console.log(
    `Banco        →  ${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306}` +
      `/${process.env.DB_NAME || 'application'} (${process.env.DB_USER || 'root'})`,
  );
  try {
    await ensureConnected();
    const tracked = await revert.listTracked();
    console.log(`Conectado. ${tracked.length} tabela(s) monitorada(s).`);
  } catch (err) {
    console.warn(`Sem conexão com o banco: ${err?.message || err}`);
    console.warn('A interface abre mesmo assim — ajuste o .env e reinicie.');
  }
});

function shutdown() {
  server.close(() => process.exit(0));
  revert.disconnect().catch(() => {});
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
