// Состояние приложения
let tasks = [];
let dirHandle = null;
let currentTab = 'active';
let swRegistration = null;

// Инициализация
document.addEventListener('DOMContentLoaded', async () => {
  await initServiceWorker();
  requestNotificationPermission();
  loadFromLocalStorage(); // Загружаем кэш до выбора папки
  render();
  startTicker();
  bindEvents();
});

// Регистрация SW
async function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    swRegistration = await navigator.serviceWorker.register('./sw.js');
  }
}

// Запрос прав на уведомления
function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

// --- РАБОТА С ФАЙЛОВОЙ СИСТЕМОЙ (MARKDOWN) ---

async function selectFolder() {
  if (!('showDirectoryPicker' in window)) {
    alert('Ваш браузер не поддерживает прямой доступ к папкам. Используйте Chrome на Android 11+. Данные пока сохраняются в память браузера.');
    return;
  }
  try {
    dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    document.getElementById('btn-folder').textContent = `📁 ${dirHandle.name}`;
    await syncFromFolder();
  } catch (err) {
    console.warn('Выбор папки отменен', err);
  }
}

// Чтение всех .md файлов из выбранной папки
async function syncFromFolder() {
  if (!dirHandle) return;
  const loadedTasks = [];
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.md')) {
      const file = await entry.getFile();
      const content = await file.text();
      const parsed = parseMarkdownToTask(content, entry.name);
      if (parsed) loadedTasks.push(parsed);
    }
  }
  tasks = loadedTasks;
  saveToLocalStorage();
  render();
}

// Запись конкретной задачи в .md файл на телефон
async function saveTaskToMarkdownFile(task) {
  saveToLocalStorage();
  if (!dirHandle) return;

  const fileName = `task_${task.id}.md`;
  const mdContent = serializeTaskToMarkdown(task);

  try {
    const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(mdContent);
    await writable.close();
  } catch (err) {
    console.error('Ошибка записи MD файла:', err);
  }
}

// Формат хранения внутри .md файла (YAML Frontmatter + Markdown текст)
function serializeTaskToMarkdown(task) {
  return `---
id: ${task.id}
category: "${task.category.replace(/"/g, '\\"')}"
notifyAt: "${task.notifyAt}"
duration: ${task.duration}
completed: ${task.completed}
completedAt: ${task.completedAt ? `"${task.completedAt}"` : 'null'}
notified: ${task.notified}
---

${task.text}
`;
}

// Парсинг .md файла обратно в объект JS
function parseMarkdownToTask(mdText, fileName) {
  const match = mdText.match(/^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/);
  if (!match) return null;

  const metaLines = match[1].split('\n');
  const meta = {};
  metaLines.forEach(line => {
    const idx = line.indexOf(':');
    if (idx > -1) {
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      meta[key] = val;
    }
  });

  return {
    id: meta.id || fileName.replace('task_', '').replace('.md', ''),
    category: meta.category || 'Общее',
    notifyAt: meta.notifyAt,
    duration: parseInt(meta.duration, 10) || 30,
    completed: meta.completed === 'true',
    completedAt: meta.completedAt === 'null' ? null : meta.completedAt,
    notified: meta.notified === 'true',
    text: match[2].trim()
  };
}

function saveToLocalStorage() {
  localStorage.setItem('md_tasks_backup', JSON.stringify(tasks));
}

function loadFromLocalStorage() {
  const raw = localStorage.getItem('md_tasks_backup');
  if (raw) tasks = JSON.parse(raw);
}

// --- ТАЙМЕРЫ, УВЕДОМЛЕНИЯ И ПРОВЕРКА ПРОСРОЧКИ ---

function startTicker() {
  setInterval(() => {
    const now = new Date();
    let needRender = false;

    tasks.forEach(task => {
      if (task.completed) return;

      const startTime = new Date(task.notifyAt);
      const endTime = new Date(startTime.getTime() + task.duration * 60000);

      // 1. Проверка на отправку уведомления
      if (!task.notified && now >= startTime) {
        task.notified = true;
        sendNotification(task);
        saveTaskToMarkdownFile(task);
        needRender = true;
      }

      // 2. Проверка на переход в статус "просрочена"
      const isOverdueNow = now > endTime;
      if (task._wasOverdue !== isOverdueNow) {
        task._wasOverdue = isOverdueNow;
        needRender = true;
      }
    });

    if (needRender) render();
  }, 1000);
}

function sendNotification(task) {
  if (Notification.permission !== 'granted') return;
  const options = {
    body: `[${task.category}] ${task.text}\nВремя на задачу: ${task.duration} мин.`,
    vibrate: [200, 100, 200],
    tag: `task-${task.id}`
  };

  if (swRegistration) {
    swRegistration.showNotification('⏰ Пора приступить к задаче!', options);
  } else {
    new Notification('⏰ Пора приступить к задаче!', options);
  }
}

// --- UI И РЕНДЕРИНГ ---

function render() {
  renderTodayMotivation();
  renderCategoriesFilter();
  renderTasksList();
}

function renderTodayMotivation() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const completedToday = tasks.filter(t => t.completed && t.completedAt && t.completedAt.startsWith(todayStr));

  document.getElementById('today-count').textContent = completedToday.length;
  const listEl = document.getElementById('today-list');
  listEl.innerHTML = completedToday.length
    ? completedToday.map(t => `<li><strong>[${escapeHtml(t.category)}]</strong> ${escapeHtml(t.text)}</li>`).join('')
    : '<li style="list-style:none; opacity:0.6;">Пока нет завершенных задач за сегодня. Самое время начать!</li>';
}

function renderCategoriesFilter() {
  const select = document.getElementById('category-filter');
  const datalist = document.getElementById('categories-datalist');
  const currentVal = select.value;

  const categories = [...new Set(tasks.map(t => t.category))].sort();

  select.innerHTML = '<option value="all">Все категории</option>' +
    categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (categories.includes(currentVal)) select.value = currentVal;

  datalist.innerHTML = categories.map(c => `<option value="${escapeHtml(c)}">`).join('');
}

function renderTasksList() {
  const container = document.getElementById('tasks-container');
  const filterCat = document.getElementById('category-filter').value;
  const now = new Date();

  const filtered = tasks.filter(t => {
    const tabMatch = currentTab === 'active' ? !t.completed : t.completed;
    const catMatch = filterCat === 'all' || t.category === filterCat;
    return tabMatch && catMatch;
  });

  // Сортировка: активные по времени начала, выполненные — свежие сверху
  filtered.sort((a, b) => {
    if (currentTab === 'active') return new Date(a.notifyAt) - new Date(b.notifyAt);
    return new Date(b.completedAt) - new Date(a.completedAt);
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:#777; margin-top:30px;">Список пуст</p>`;
    return;
  }

  container.innerHTML = filtered.map(task => {
    const start = new Date(task.notifyAt);
    const deadline = new Date(start.getTime() + task.duration * 60000);
    const isOverdue = !task.completed && now > deadline;

    let statusClass = '';
    let statusText = `Старт: ${formatDate(start)} (${task.duration} мин)`;

    if (task.completed) {
      statusClass = 'completed';
      statusText = `✓ Выполнено: ${formatDate(new Date(task.completedAt))}`;
    } else if (isOverdue) {
      statusClass = 'overdue';
      statusText = `🔥 ПРОСРОЧЕНА (дедлайн был ${formatDate(deadline)})`;
    }

    return `
      <div class="task-card ${statusClass}">
        <div class="task-top">
          <span class="badge-cat">${escapeHtml(task.category)}</span>
          <span class="badge-status">${statusText}</span>
        </div>
        <div class="task-body">${escapeHtml(task.text)}</div>
        <div class="task-meta">
          <span>Файл: task_${task.id}.md</span>
          <div class="task-actions">
            ${!task.completed ? `<button class="btn-sm btn-edit" onclick="openEditModal('${task.id}')">✏️ Изм.</button>` : ''}
            ${!task.completed ? `<button class="btn-sm btn-done" onclick="completeTask('${task.id}')">✓ Готово</button>` : ''}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// --- ДЕЙСТВИЯ ПОЛЬЗОВАТЕЛЯ ---

function bindEvents() {
  document.getElementById('btn-folder').addEventListener('click', selectFolder);
  document.getElementById('category-filter').addEventListener('change', renderTasksList);

  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      currentTab = e.target.dataset.tab;
      renderTasksList();
    });
  });

  document.getElementById('fab-add').addEventListener('click', () => {
    document.getElementById('modal-title').textContent = 'Новая задача';
    document.getElementById('task-id').value = '';
    document.getElementById('task-form').reset();
    // По умолчанию время +5 минут от текущего
    const defTime = new Date(Date.now() + 5 * 60000);
    defTime.setMinutes(defTime.getMinutes() - defTime.getTimezoneOffset());
    document.getElementById('task-time').value = defTime.toISOString().slice(0, 16);
    document.getElementById('modal').classList.remove('hidden');
  });

  document.getElementById('btn-cancel').addEventListener('click', () => {
    document.getElementById('modal').classList.add('hidden');
  });

  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('task-id').value;
    const category = document.getElementById('task-category').value.trim();
    const text = document.getElementById('task-text').value.trim();
    const notifyAt = document.getElementById('task-time').value;
    const duration = parseInt(document.getElementById('task-duration').value, 10);

    if (id) {
      // Редактирование
      const task = tasks.find(t => t.id === id);
      if (task) {
        task.category = category;
        task.text = text;
        task.notifyAt = notifyAt;
        task.duration = duration;
        task.notified = new Date(notifyAt) <= new Date(); // Сброс флага, если время перенесли на будущее
        await saveTaskToMarkdownFile(task);
      }
    } else {
      // Создание
      const newTask = {
        id: Date.now().toString(),
        category,
        text,
        notifyAt,
        duration,
        completed: false,
        completedAt: null,
        notified: false
      };
      tasks.push(newTask);
      await saveTaskToMarkdownFile(newTask);
    }

    document.getElementById('modal').classList.add('hidden');
    render();
  });
}

window.openEditModal = function(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  document.getElementById('modal-title').textContent = 'Редактировать задачу';
  document.getElementById('task-id').value = task.id;
  document.getElementById('task-category').value = task.category;
  document.getElementById('task-text').value = task.text;
  document.getElementById('task-time').value = task.notifyAt;
  document.getElementById('task-duration').value = task.duration;
  document.getElementById('modal').classList.remove('hidden');
};

window.completeTask = async function(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  task.completed = true;
  task.completedAt = new Date().toISOString();
  await saveTaskToMarkdownFile(task);
  render();
};

// Утилиты
function formatDate(dateObj) {
  return dateObj.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
