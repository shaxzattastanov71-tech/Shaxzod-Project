import crypto from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const siteDirectory = path.resolve(__dirname, '../site');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(__dirname, 'events.db'));
const sessionDurationMs = 7 * 24 * 60 * 60 * 1000;
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const scrypt = promisify(crypto.scrypt);

if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in the production .env file.');
}

const database = new DatabaseSync(databasePath);
database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
database.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    place TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(express.json({ limit: '10kb', strict: true }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Слишком много попыток входа. Попробуйте через 15 минут.' }
});
const createLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Лимит публикаций достигнут. Попробуйте позже.' }
});
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Слишком много регистраций. Попробуйте позже.' }
});

function sendError(response, status, message) {
  return response.status(status).json({ error: message });
}

function validateText(value, label, maxLength) {
  if (typeof value !== 'string') return `${label}: ожидается текст.`;
  const normalized = value.trim();
  if (!normalized) return `${label}: заполните это поле.`;
  if (normalized.length > maxLength) return `${label}: максимум ${maxLength} символов.`;
  return null;
}

function validateEvent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Ожидается JSON-объект.';
  const fields = [
    ['title', 'Название', 100],
    ['date', 'Дата', 30],
    ['place', 'Место', 100],
    ['description', 'Описание', 1000]
  ];
  for (const [field, label, limit] of fields) {
    const error = validateText(body[field], label, limit);
    if (error) return error;
  }
  return null;
}

function tokenDigest(token) {
  return crypto.createHmac('sha256', sessionSecret).update(token).digest('hex');
}

function authenticate(request, response, next) {
  const authorization = request.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
  if (!match) return sendError(response, 401, 'Сначала войдите в аккаунт.');

  try {
    const session = database.prepare(`
      SELECT users.id, users.name, users.email
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(tokenDigest(match[1]), Date.now());
    if (!session) return sendError(response, 401, 'Сессия истекла. Войдите снова.');
    request.user = session;
    request.tokenHash = tokenDigest(match[1]);
    return next();
  } catch (error) {
    return next(error);
  }
}

app.get('/api/health', (request, response) => response.json({ status: 'ok' }));

app.post('/api/register', registerLimiter, async (request, response, next) => {
  try {
    const { name, email, password } = request.body || {};
    const validation = validateText(name, 'Имя', 60)
      || validateText(email, 'Email', 254)
      || validateText(password, 'Пароль', 128);
    if (validation) return sendError(response, 400, validation);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return sendError(response, 400, 'Введите корректный email.');
    }
    if (password.length < 8) return sendError(response, 400, 'Пароль должен содержать минимум 8 символов.');

    const normalizedEmail = email.trim().toLowerCase();
    const existing = database.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) return sendError(response, 409, 'Аккаунт с таким email уже существует.');

    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = await scrypt(password, salt, 64);
    const result = database.prepare(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)'
    ).run(name.trim(), normalizedEmail, `${salt}:${derivedKey.toString('hex')}`);
    return response.status(201).json({ id: Number(result.lastInsertRowid), name: name.trim(), email: normalizedEmail });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return sendError(response, 409, 'Аккаунт с таким email уже существует.');
    return next(error);
  }
});

app.post('/api/login', loginLimiter, async (request, response, next) => {
  try {
    const { email, password } = request.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return sendError(response, 400, 'Введите email и пароль.');
    }
    if (email.length > 254 || password.length > 128) return sendError(response, 400, 'Email или пароль слишком длинный.');

    const user = database.prepare('SELECT id, name, email, password_hash FROM users WHERE email = ?')
      .get(email.trim().toLowerCase());
    if (!user) return sendError(response, 401, 'Неверный email или пароль.');
    const [salt, storedHash] = user.password_hash.split(':');
    const candidate = await scrypt(password, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
      return sendError(response, 401, 'Неверный email или пароль.');
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const digest = tokenDigest(token);
    const expiresAt = Date.now() + sessionDurationMs;
    database.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(digest, user.id, expiresAt);
    database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    return response.json({ token, user: { id: user.id, name: user.name, email: user.email }, expiresAt });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/me', authenticate, (request, response) => {
  response.json({ id: request.user.id, name: request.user.name, email: request.user.email });
});

app.post('/api/logout', authenticate, (request, response, next) => {
  try {
    database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(request.tokenHash);
    return response.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get('/api/events', (request, response, next) => {
  try {
    const events = database.prepare(`
      SELECT events.id, events.title, events.date, events.place, events.description,
        events.created_at AS createdAt, users.name AS author, users.id AS authorId
      FROM events JOIN users ON users.id = events.user_id
      ORDER BY events.created_at DESC, events.id DESC
    `).all();
    return response.json(events);
  } catch (error) {
    return next(error);
  }
});

app.get('/api/events/:id', (request, response, next) => {
  try {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return sendError(response, 404, 'Событие не найдено.');
    const event = database.prepare(`
      SELECT events.id, events.title, events.date, events.place, events.description,
        events.created_at AS createdAt, users.name AS author, users.id AS authorId
      FROM events JOIN users ON users.id = events.user_id WHERE events.id = ?
    `).get(id);
    if (!event) return sendError(response, 404, 'Событие не найдено.');
    return response.json(event);
  } catch (error) {
    return next(error);
  }
});

app.post('/api/events', authenticate, createLimiter, (request, response, next) => {
  try {
    const validation = validateEvent(request.body);
    if (validation) return sendError(response, 400, validation);
    const { title, date, place, description } = request.body;
    const result = database.prepare(`
      INSERT INTO events (user_id, title, date, place, description) VALUES (?, ?, ?, ?, ?)
    `).run(request.user.id, title.trim(), date.trim(), place.trim(), description.trim());
    const event = database.prepare(`
      SELECT id, title, date, place, description, created_at AS createdAt
      FROM events WHERE id = ?
    `).get(Number(result.lastInsertRowid));
    return response.status(201).json({ ...event, author: request.user.name, authorId: request.user.id });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/events/:id', authenticate, (request, response, next) => {
  try {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return sendError(response, 404, 'Событие не найдено.');
    const event = database.prepare('SELECT user_id FROM events WHERE id = ?').get(id);
    if (!event) return sendError(response, 404, 'Событие не найдено.');
    if (event.user_id !== request.user.id) return sendError(response, 403, 'Удалить событие может только его автор.');
    database.prepare('DELETE FROM events WHERE id = ?').run(id);
    return response.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.use('/api', (request, response) => sendError(response, 404, 'API-маршрут не найден.'));
app.use(express.static(siteDirectory, {
  index: 'index.html',
  fallthrough: true,
  maxAge: 0,
  setHeaders(response) {
    response.setHeader('Cache-Control', 'no-store');
  }
}));
app.use((request, response) => {
  if (request.accepts('html')) return response.status(404).sendFile(path.join(siteDirectory, '404.html'));
  return response.status(404).json({ error: 'Страница не найдена.' });
});

app.use((error, request, response, next) => {
  const errorId = crypto.randomUUID();
  console.error(JSON.stringify({ errorId, method: request.method, path: request.path, message: error.message }));
  if (response.headersSent) return next(error);
  if (error.type === 'entity.too.large') return sendError(response, 413, 'Запрос больше 10 КБ.');
  if (error.type === 'entity.parse.failed') return sendError(response, 400, 'Некорректный JSON.');
  return response.status(500).json({ error: 'Внутренняя ошибка сервера.', errorId });
});

const server = app.listen(port, host, () => {
  console.log(`Event board listening on http://${host}:${port}`);
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
