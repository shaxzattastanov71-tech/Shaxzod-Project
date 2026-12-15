const apiBase = '/api';
const tokenKey = 'event-board-session';
let sessionToken = window.localStorage.getItem(tokenKey) || '';
let currentUser = null;

const eventGrid = document.getElementById('eventGrid');
const eventCount = document.getElementById('eventCount');
const notice = document.getElementById('notice');
const accountDialog = document.getElementById('accountDialog');
const accountForm = document.getElementById('accountForm');
const eventForm = document.getElementById('eventForm');
const loginTab = document.getElementById('loginTab');
const registerTab = document.getElementById('registerTab');
const nameInput = document.getElementById('accountName');
const nameLabel = document.getElementById('nameLabel');
const accountPassword = document.getElementById('accountPassword');
let accountMode = 'login';

function showNotice(message, isError = true) {
  if (isError && accountDialog.open) {
    const accountMessage = document.getElementById('accountMessage');
    accountMessage.textContent = message;
    accountMessage.hidden = !message;
    return;
  }
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('success-notice', !isError);
}

async function api(path, options = {}) {
  try {
    const headers = new Headers(options.headers || {});
    if (options.body) headers.set('Content-Type', 'application/json');
    if (sessionToken) headers.set('Authorization', `Bearer ${sessionToken}`);
    const response = await fetch(`${apiBase}${path}`, { ...options, headers });
    if (response.status === 204) {
      if (!response.ok) throw new Error('Запрос не выполнен.');
      return { ok: true };
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Сервер вернул некорректный ответ.');
    }
    if (!response.ok) throw new Error(payload.error || 'Запрос не выполнен.');
    return payload;
  } catch (error) {
    const message = error instanceof TypeError
      ? 'Не удаётся связаться с сервером. Проверьте подключение и попробуйте ещё раз.'
      : error.message;
    showNotice(message);
    return null;
  }
}

function element(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderEvents(events) {
  eventGrid.replaceChildren();
  eventGrid.setAttribute('aria-busy', 'false');
  eventCount.textContent = `${events.length} ${events.length === 1 ? 'событие' : 'событий'}`;
  if (events.length === 0) {
    eventGrid.append(document.getElementById('emptyTemplate').content.cloneNode(true));
    return;
  }

  for (const event of events) {
    const card = element('article', 'event-card');
    const topline = element('div', 'card-topline');
    const mark = element('span', 'event-mark', '✳');
    mark.setAttribute('aria-hidden', 'true');
    topline.append(element('span', 'event-date', event.date), mark);
    const title = element('h3', '', event.title);
    const place = element('p', 'event-place', `⌖  ${event.place}`);
    const description = element('p', 'event-description', event.description);
    const footer = element('div', 'event-footer');
    footer.append(element('span', 'event-author', `Организатор: ${event.author}`));
    if (currentUser && event.authorId === currentUser.id) {
      const deleteButton = element('button', 'delete-button', 'Удалить');
      deleteButton.type = 'button';
      deleteButton.setAttribute('aria-label', `Удалить событие: ${event.title}`);
      deleteButton.addEventListener('click', () => deleteEvent(event.id));
      footer.append(deleteButton);
    }
    card.append(topline, title, place, description, footer);
    eventGrid.append(card);
  }
}

async function loadEvents() {
  eventGrid.setAttribute('aria-busy', 'true');
  const events = await api('/events');
  if (!events) {
    eventGrid.setAttribute('aria-busy', 'false');
    eventCount.textContent = 'Не удалось загрузить';
    return;
  }
  renderEvents(events);
}

function setAccountMode(mode) {
  accountMode = mode;
  document.getElementById('accountMessage').hidden = true;
  document.getElementById('accountMessage').textContent = '';
  const isRegister = mode === 'register';
  loginTab.classList.toggle('active', !isRegister);
  registerTab.classList.toggle('active', isRegister);
  nameInput.classList.toggle('hidden', !isRegister);
  nameLabel.classList.toggle('hidden', !isRegister);
  nameInput.required = isRegister;
  accountPassword.autocomplete = isRegister ? 'new-password' : 'current-password';
  document.getElementById('accountTitle').textContent = isRegister ? 'Создай аккаунт' : 'С возвращением';
  document.getElementById('accountDescription').textContent = isRegister
    ? 'Регистрация бесплатная. Пароль хранится только в виде криптографического хеша.'
    : 'Войди, чтобы публиковать события от своего имени.';
  document.getElementById('accountSubmit').textContent = isRegister ? 'Создать аккаунт' : 'Войти';
}

function openAccountDialog() {
  setAccountMode('login');
  if (currentUser) {
    document.getElementById('accountTitle').textContent = `Привет, ${currentUser.name}`;
    document.getElementById('accountDescription').textContent = currentUser.email;
    document.getElementById('accountForm').classList.add('hidden');
    document.querySelector('.account-tabs').classList.add('hidden');
    document.getElementById('logoutButton').classList.remove('hidden');
  } else {
    document.getElementById('accountForm').classList.remove('hidden');
    document.querySelector('.account-tabs').classList.remove('hidden');
    document.getElementById('logoutButton').classList.add('hidden');
  }
  if (!accountDialog.open) accountDialog.showModal();
}

function refreshAccountDisplay() {
  const button = document.getElementById('accountButton');
  const signedInLabel = document.getElementById('signedInLabel');
  if (currentUser) {
    button.textContent = currentUser.name;
    signedInLabel.textContent = `Вы вошли как ${currentUser.name}. Ваши события можно удалить только из этого аккаунта.`;
    signedInLabel.classList.remove('hidden');
  } else {
    button.textContent = 'Войти';
    signedInLabel.classList.add('hidden');
  }
}

async function verifySession() {
  if (!sessionToken) return;
  const user = await api('/me');
  if (!user) {
    sessionToken = '';
    window.localStorage.removeItem(tokenKey);
    return;
  }
  currentUser = user;
}

async function deleteEvent(id) {
  const confirmed = window.confirm('Удалить это событие? Действие нельзя отменить.');
  if (!confirmed) return;
  const result = await api(`/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (result !== null) return;
  if (notice.hidden) {
    showNotice('Событие удалено.', false);
    await loadEvents();
  }
}

accountForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  document.getElementById('accountMessage').hidden = true;
  const formData = new FormData(accountForm);
  const email = String(formData.get('email') || '').trim();
  const password = String(formData.get('password') || '');
  let signedIn;
  if (accountMode === 'register') {
    const created = await api('/register', {
      method: 'POST',
      body: JSON.stringify({ name: String(formData.get('name') || ''), email, password })
    });
    if (!created) return;
    setAccountMode('login');
  }

  signedIn = await api('/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (!signedIn) return;
  sessionToken = signedIn.token;
  currentUser = signedIn.user;
  window.localStorage.setItem(tokenKey, sessionToken);
  accountDialog.close();
  accountForm.reset();
  refreshAccountDisplay();
  showNotice('Вы вошли. Теперь можно опубликовать событие.', false);
  await loadEvents();
});

eventForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser) {
    showNotice('Войдите или создайте аккаунт, чтобы опубликовать событие.');
    openAccountDialog();
    return;
  }
  const formData = new FormData(eventForm);
  const created = await api('/events', {
    method: 'POST',
    body: JSON.stringify({
      title: String(formData.get('title') || ''),
      date: String(formData.get('date') || ''),
      place: String(formData.get('place') || ''),
      description: String(formData.get('description') || '')
    })
  });
  if (!created) return;
  eventForm.reset();
  showNotice('Событие опубликовано. Спасибо!', false);
  await loadEvents();
  document.getElementById('events').scrollIntoView({ behavior: 'smooth' });
});

document.getElementById('accountButton').addEventListener('click', openAccountDialog);
document.getElementById('closeDialog').addEventListener('click', () => accountDialog.close());
accountDialog.addEventListener('click', (event) => {
  if (event.target === accountDialog) accountDialog.close();
});
loginTab.addEventListener('click', () => setAccountMode('login'));
registerTab.addEventListener('click', () => setAccountMode('register'));
document.getElementById('logoutButton').addEventListener('click', async () => {
  const loggedOut = await api('/logout', { method: 'POST' });
  if (!loggedOut) return;
  sessionToken = '';
  currentUser = null;
  window.localStorage.removeItem(tokenKey);
  accountDialog.close();
  refreshAccountDisplay();
  showNotice('Вы вышли из аккаунта.', false);
  await loadEvents();
});

async function startApp() {
  await verifySession();
  refreshAccountDisplay();
  await loadEvents();
}

startApp();
