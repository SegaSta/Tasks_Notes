let tasks = [];
let customCategories = ['Default', 'Личное', 'Покупки', 'Работа'];
let activeView = 'all';
let durationMode = 'duration';
let dirHandle = null;
let savedDirHandle = null;
let swRegistration = null;
let pendingImportTasks = [];

document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();
  loadState();
  renderAll();
  await initServiceWorker();
  requestNotificationPermission();
  await checkSavedDirectoryHandle();
  startTicker();
});

async function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js');
    } catch (e) {
      console.warn('SW registration failed:', e);
    }
  }
}

function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

// --- INDEXEDDB ДЛЯ ЗАПОМИНАНИЯ ВЫБРАННОЙ ПАПКИ ---

function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('md_tasker_fs_db', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeDirectoryHandle(handle) {
  const db = await openHandleDB();
  const tx = db.transaction('handles', 'readwrite');
  tx.objectStore('handles').put(handle, 'tasksDir');
}

async function getStoredDirectoryHandle() {
  try {
    const db = await openHandleDB();
    return await new Promise((resolve) => {
      const tx = db.transaction('handles', 'readonly');
      const req = tx.objectStore('handles').get('tasksDir');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

async function checkSavedDirectoryHandle() {
  if (!('showDirectoryPicker' in window)) return;
  savedDirHandle = await getStoredDirectoryHandle();
  if (savedDirHandle) {
    const perm = await savedDirHandle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      dirHandle = savedDirHandle;
      updateFolderUI(dirHandle.name);
      await syncFromFolder();
    } else {
      document.getElementById('reconnect-folder-name').textContent = savedDirHandle.name;
      document.getElementById('reconnect-bar').classList.remove('hidden');
    }
  }
}

async function reconnectSavedFolder() {
  if (!savedDirHandle) return;
  try {
    const perm = await savedDirHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      dirHandle = savedDirHandle;
      document.getElementById('reconnect-bar').classList.add('hidden');
      updateFolderUI(dirHandle.name);
      await syncFromFolder();
    }
  } catch (e) {
    console.warn('Не удалось переподключить папку:', e);
  }
}

function updateFolderUI(folderName) {
  document.getElementById('drawer-folder-badge').textContent = `Папка .md: ${folderName}`;
  document.getElementById('settings-folder-status').textContent = `Статус: подключена папка «${folderName}»`;
}

// --- ХРАНЕНИЕ ДАННЫХ И MARKDOWN ---

function loadState() {
  try {
    const savedTasks = localStorage.getItem('md_tasks_v2');
    const savedCats = localStorage.getItem('md_cats_v2');
    if (savedTasks) tasks = JSON.parse(savedTasks);
    if (savedCats) customCategories = JSON.parse(savedCats);
  } catch (e) {
    tasks = [];
  }
  if (!customCategories.includes('Default')) customCategories.unshift('Default');
}

function saveState() {
  localStorage.setItem('md_tasks_v2', JSON.stringify(tasks));
  localStorage.setItem('md_cats_v2', JSON.stringify(customCategories));
}

async function selectFolder() {
  if (!('showDirectoryPicker' in window)) {
    alert('Прямой доступ к папкам поддерживается в Google Chrome на Android 11+. Вы можете использовать единый файл бэкапа ниже.');
    return;
  }
  try {
    dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await storeDirectoryHandle(dirHandle);
    document.getElementById('reconnect-bar').classList.add('hidden');
    updateFolderUI(dirHandle.name);
    await syncFromFolder();
    // Сразу записываем текущие задачи из памяти в выбранную папку
    for (const t of tasks) {
      await writeTaskFile(t);
    }
    alert(`Папка «${dirHandle.name}» успешно привязана!`);
  } catch (e) {
    console.warn('Выбор папки отменен', e);
  }
}

async function syncFromFolder() {
  if (!dirHandle) return;
  const loaded = [];
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.md') && entry.name.startsWith('task_')) {
      const file = await entry.getFile();
      const parsed = parseSingleMarkdown(await file.text(), entry.name);
      if (parsed) {
        loaded.push(parsed);
        if (!customCategories.includes(parsed.category)) customCategories.push(parsed.category);
      }
    }
  }
  if (loaded.length > 0) {
    tasks = loaded;
    saveState();
    renderAll();
  }
}

async function writeTaskFile(task) {
  if (!dirHandle) return;
  try {
    const fileHandle = await dirHandle.getFileHandle(`task_${task.id}.md`, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(serializeTaskToMarkdown(task));
    await writable.close();
  } catch (e) {
    console.error('Ошибка записи MD:', e);
  }
}

async function saveTask(task) {
  if (!customCategories.includes(task.category)) {
    customCategories.push(task.category);
  }
  saveState();
  await writeTaskFile(task);
  scheduleTriggerNotification(task);
}

function serializeTaskToMarkdown(task) {
  return `---
id: ${task.id}
category: "${task.category.replace(/"/g, '\\"')}"
notifyAt: ${task.notifyAt ? `"${task.notifyAt}"` : 'null'}
endAt: ${task.endAt ? `"${task.endAt}"` : 'null'}
completed: ${task.completed}
completedAt: ${task.completedAt ? `"${task.completedAt}"` : 'null'}
notified: ${task.notified}
---

${task.text}
`;
}

function parseSingleMarkdown(mdText, fileName = '') {
  const match = mdText.match(/^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/);
  if (!match) return null;
  const meta = {};
  match[1].split('\n').forEach(line => {
    const idx = line.indexOf(':');
    if (idx > -1) {
      const k = line.slice(0, idx).trim();
      let v = line.slice(idx + 1).trim();
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      meta[k] = v;
    }
  });
  return {
    id: meta.id || fileName.replace('task_', '').replace('.md', '') || Date.now().toString(),
    category: meta.category || 'Default',
    notifyAt: meta.notifyAt === 'null' || !meta.notifyAt ? null : meta.notifyAt,
    endAt: meta.endAt === 'null' || !meta.endAt ? null : meta.endAt,
    completed: meta.completed === 'true',
    completedAt: meta.completedAt === 'null' || !meta.completedAt ? null : meta.completedAt,
    notified: meta.notified === 'true',
    text: match[2].trim()
  };
}

// --- БЭКАП (ЭКСПОРТ / ИМПОРТ В ОДИН ФАЙЛ) ---

function exportBackup() {
  if (tasks.length === 0) {
    alert('Нет задач для экспорта.');
    return;
  }
  const bundle = tasks.map(t => serializeTaskToMarkdown(t)).join('\n===TASK_SEPARATOR===\n');
  const blob = new Blob([bundle], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `md-tasker-backup-${dateStr}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

function handleImportFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const raw = ev.target.result;
    const chunks = raw.split('\n===TASK_SEPARATOR===\n');
    const parsedList = chunks.map(c => parseSingleMarkdown(c.trim())).filter(Boolean);

    if (parsedList.length === 0) {
      alert('Не удалось распознать задачи в выбранном файле.');
      return;
    }
    pendingImportTasks = parsedList;
    document.getElementById('import-count').textContent = parsedList.length;
    document.getElementById('import-modal').classList.remove('hidden');
  };
  reader.readAsText(file);
  e.target.value = '';
}

async function applyImport(mode) {
  if (mode === 'replace') {
    tasks = [...pendingImportTasks];
  } else {
    const existingIds = new Set(tasks.map(t => t.id));
    pendingImportTasks.forEach(imp => {
      if (!existingIds.has(imp.id)) {
        tasks.push(imp);
      } else {
        imp.id = `${imp.id}_${Math.floor(Math.random() * 1000)}`;
        tasks.push(imp);
      }
    });
  }
  pendingImportTasks.forEach(t => {
    if (!customCategories.includes(t.category)) customCategories.push(t.category);
  });
  saveState();
  for (const t of tasks) await writeTaskFile(t);
  document.getElementById('import-modal').classList.add('hidden');
  document.getElementById('settings-screen').classList.add('hidden');
  renderAll();
  alert('Задачи успешно импортированы!');
}

// --- УВЕДОМЛЕНИЯ И ПРОВЕРКА ПРОСРОЧКИ ---

function startTicker() {
  setInterval(() => {
    const now = new Date();
    let needRender = false;

    tasks.forEach(task => {
      if (task.completed) return;

      if (task.notifyAt && !task.notified && now >= new Date(task.notifyAt)) {
        task.notified = true;
        sendNotification(task);
        saveTask(task);
        needRender = true;
      }

      const isOverdueNow = task.endAt ? now > new Date(task.endAt) : false;
      if (task._wasOverdue !== isOverdueNow) {
        task._wasOverdue = isOverdueNow;
        needRender = true;
      }
    });

    if (needRender) renderTasksList();
  }, 1000);
}

// Планирование через Notification Triggers API (если поддерживается браузером)
async function scheduleTriggerNotification(task) {
  if (!swRegistration || !task.notifyAt || task.completed) return;
  const triggerTime = new Date(task.notifyAt).getTime();
  if (triggerTime <= Date.now()) return;

  if ('showTrigger' in Notification.prototype && typeof TimestampTrigger !== 'undefined') {
    try {
      await swRegistration.showNotification(`⏰ [${task.category}] Напоминание`, {
        body: task.text,
        tag: `task-${task.id}`,
        vibrate: [200, 100, 200],
        showTrigger: new TimestampTrigger(triggerTime)
      });
    } catch (e) {
      console.warn('TimestampTrigger error:', e);
    }
  }
}

function sendNotification(task) {
  if (Notification.permission !== 'granted') return;
  const opts = {
    body: `[${task.category}] ${task.text}`,
    vibrate: [200, 100, 200],
    tag: `task-${task.id}`
  };
  if (swRegistration) swRegistration.showNotification('⏰ Напоминание о задаче', opts);
  else new Notification('⏰ Напоминание о задаче', opts);
}

window.addToAndroidCalendar = function(id) {
  const task = tasks.find(t => t.id === id);
  if (!task || !task.notifyAt) return;
  const start = new Date(task.notifyAt);
  const end = task.endAt ? new Date(task.endAt) : new Date(start.getTime() + 30 * 60000);
  const fmt = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const url = `https://google.com{encodeURIComponent(task.text)}&dates=${fmt(start)}/${fmt(end)}&details=${encodeURIComponent('Категория: ' + task.category)}`;
  window.open(url, '_blank');
};

// --- РЕНДЕРИНГ ---

function renderAll() {
  renderDrawer();
  renderTodayBanner();
  renderTasksList();
}

function renderDrawer() {
  const listEl = document.getElementById('drawer-lists');
  const activeTasks = tasks.filter(t => !t.completed);
  const completedCount = tasks.filter(t => t.completed).length;

  let html = `
    <li class="drawer-item ${activeView === 'all' ? 'active' : ''}" data-view="all">
      <span>🏠 Все списки</span>
      ${activeTasks.length ? `<span class="drawer-badge">${activeTasks.length}</span>` : ''}
    </li>
  `;

  customCategories.forEach(cat => {
    const count = activeTasks.filter(t => t.category === cat).length;
    html += `
      <li class="drawer-item ${activeView === cat ? 'active' : ''}" data-view="${escapeAttr(cat)}">
        <span>📋 ${escapeHtml(cat)}</span>
        ${count ? `<span class="drawer-badge">${count}</span>` : ''}
      </li>
    `;
  });

  html += `
    <div class="drawer-divider"></div>
    <li class="drawer-item ${activeView === 'completed' ? 'active' : ''}" data-view="completed">
      <span>✅ Завершенные</span>
      ${completedCount ? `<span class="drawer-badge">${completedCount}</span>` : ''}
    </li>
  `;

  listEl.innerHTML = html;

  // Навешиваем клики на пункты меню
  listEl.querySelectorAll('.drawer-item').forEach(item => {
    item.addEventListener('click', () => {
      activeView = item.getAttribute('data-view');
      closeDrawer();
      renderAll();
    });
  });
}

function renderTodayBanner() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const doneToday = tasks.filter(t => t.completed && t.completedAt && t.completedAt.startsWith(todayStr));
  document.getElementById('today-count').textContent = doneToday.length;
  document.getElementById('today-count-text').textContent = doneToday.length;
  document.getElementById('today-list').innerHTML = doneToday.length
    ? doneToday.map(t => `<li><strong>[${escapeHtml(t.category)}]</strong> ${escapeHtml(t.text)}</li>`).join('')
    : '<li style="list-style:none; opacity:0.6;">Сегодня пока нет завершенных задач.</li>';
}

function renderTasksList() {
  const container = document.getElementById('tasks-container');
  const titleEl = document.getElementById('current-view-title');
  const now = new Date();

  if (activeView === 'all') titleEl.textContent = 'Все списки';
  else if (activeView === 'completed') titleEl.textContent = 'Завершенные';
  else titleEl.textContent = activeView;

  const filtered = tasks.filter(t => {
    if (activeView === 'completed') return t.completed;
    if (t.completed) return false;
    return activeView === 'all' || t.category === activeView;
  });

  filtered.sort((a, b) => {
    if (activeView === 'completed') return new Date(b.completedAt) - new Date(a.completedAt);
    const timeA = a.notifyAt || a.endAt;
    const timeB = b.notifyAt || b.endAt;
    if (timeA && timeB) return new Date(timeA) - new Date(timeB);
    if (timeA && !timeB) return -1;
    if (!timeA && timeB) return 1;
    return Number(a.id) - Number(b.id);
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:var(--text-muted); margin-top:40px;">В этом списке пока пусто</p>`;
    return;
  }

  container.innerHTML = filtered.map(task => {
    const isOverdue = !task.completed && task.endAt && now > new Date(task.endAt);
    let statusClass = task.completed ? 'completed' : (isOverdue ? 'overdue' : '');
    let statusText = '';

    if (task.completed) {
      statusText = `✓ Выполнено ${formatDate(new Date(task.completedAt))}`;
    } else if (isOverdue) {
      statusText = `🔥 ПРОСРОЧЕНА (до ${formatDate(new Date(task.endAt))})`;
    } else if (task.notifyAt && task.endAt) {
      statusText = `⏰ ${formatDate(new Date(task.notifyAt))} → ${formatDate(new Date(task.endAt))}`;
    } else if (task.notifyAt) {
      statusText = `⏰ ${formatDate(new Date(task.notifyAt))}`;
    } else if (task.endAt) {
      statusText = `⏳ Срок до ${formatDate(new Date(task.endAt))}`;
    } else {
      statusText = 'Без срока';
    }

    return `
      <div class="task-card ${statusClass}">
        <div class="task-top">
          <span class="badge-cat">${escapeHtml(task.category)}</span>
          <span class="badge-status">${statusText}</span>
        </div>
        <div class="task-body">${escapeHtml(task.text)}</div>
        <div class="task-actions">
          ${!task.completed && task.notifyAt ? `<button type="button" class="btn-sm btn-cal" onclick="addToAndroidCalendar('${task.id}')">📅 В календарь</button>` : ''}
          ${!task.completed ? `<button type="button" class="btn-sm btn-edit" onclick="openTaskScreen('${task.id}')">✏️ Изм.</button>` : ''}
          ${!task.completed ? `<button type="button" class="btn-sm btn-done" onclick="completeTask('${task.id}')">✓ Готово</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

// --- НАВИГАЦИЯ И ФОРМА ---

function openDrawer() {
  document.getElementById('drawer').classList.add('open');
  document.getElementById('drawer-overlay').classList.remove('hidden');
}

function closeDrawer() {
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('drawer-overlay').classList.add('hidden');
}

function populateCategorySelect(selectedCat = 'Default') {
  const select = document.getElementById('task-category-select');
  select.innerHTML = customCategories.map(c =>
    `<option value="${escapeAttr(c)}" ${c === selectedCat ? 'selected' : ''}>${escapeHtml(c)}</option>`
  ).join('');
}

window.openTaskScreen = function(editId = null) {
  const form = document.getElementById('task-form');
  form.reset();
  document.getElementById('task-id').value = '';
  setDurationMode('duration');

  if (editId) {
    const task = tasks.find(t => t.id === editId);
    if (!task) return;
    document.getElementById('screen-title').textContent = 'Редактировать задачу';
    document.getElementById('task-id').value = task.id;
    document.getElementById('task-text').value = task.text;
    populateCategorySelect(task.category);

    if (task.notifyAt) {
      const [d, t] = task.notifyAt.split('T');
      document.getElementById('task-date').value = d;
      document.getElementById('task-time').value = t.slice(0, 5);
    }
    if (task.endAt) {
      setDurationMode('deadline');
      const [ed, et] = task.endAt.split('T');
      document.getElementById('task-end-date').value = ed;
      document.getElementById('task-end-time').value = et.slice(0, 5);
    }
  } else {
    document.getElementById('screen-title').textContent = 'Новая задача';
    const defaultCat = (activeView !== 'all' && activeView !== 'completed') ? activeView : 'Default';
    populateCategorySelect(defaultCat);
  }

  document.getElementById('task-screen').classList.remove('hidden');
};

function setDurationMode(mode) {
  durationMode = mode;
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('duration-input-wrap').classList.toggle('hidden', mode !== 'duration');
  document.getElementById('deadline-input-wrap').classList.toggle('hidden', mode !== 'deadline');
}

function bindEvents() {
  // Меню и шторка
  document.getElementById('btn-menu').addEventListener('click', openDrawer);
  document.getElementById('drawer-overlay').addEventListener('click', closeDrawer);
  document.getElementById('btn-reconnect-folder').addEventListener('click', reconnectSavedFolder);

  // Экран настроек и бэкапа
  document.getElementById('btn-open-settings').addEventListener('click', () => {
    closeDrawer();
    document.getElementById('settings-screen').classList.remove('hidden');
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-screen').classList.add('hidden');
  });
  document.getElementById('btn-select-folder').addEventListener('click', selectFolder);

  document.getElementById('btn-test-notif').addEventListener('click', () => {
    Notification.requestPermission().then(perm => {
      if (perm === 'granted') {
        sendNotification({ id: 'test', category: 'Тест', text: 'Уведомления работают!' });
      } else {
        alert('Разрешение на уведомления отклонено в настройках браузера.');
      }
    });
  });

  // Экран создания задачи
  document.getElementById('fab-add').addEventListener('click', () => openTaskScreen());
  document.getElementById('btn-close-screen').addEventListener('click', () => {
    document.getElementById('task-screen').classList.add('hidden');
  });

  document.getElementById('btn-clear-time').addEventListener('click', () => {
    document.getElementById('task-date').value = '';
    document.getElementById('task-time').value = '';
  });

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setDurationMode(btn.dataset.mode));
  });

  // Добавление категории
  const addCategoryFlow = () => {
    const name = prompt('Введите название новой категории:');
    if (name && name.trim()) {
      const clean = name.trim();
      if (!customCategories.includes(clean)) customCategories.push(clean);
      saveState();
      renderDrawer();
      populateCategorySelect(clean);
    }
  };
  document.getElementById('btn-new-cat').addEventListener('click', addCategoryFlow);
  document.getElementById('btn-inline-add-cat').addEventListener('click', addCategoryFlow);

  // Бэкапы
  document.getElementById('btn-export').addEventListener('click', exportBackup);
  document.getElementById('btn-import').addEventListener('click', () => document.getElementById('import-file-input').click());
  document.getElementById('import-file-input').addEventListener('change', handleImportFile);
  document.getElementById('btn-import-merge').addEventListener('click', () => applyImport('merge'));
  document.getElementById('btn-import-replace').addEventListener('click', () => applyImport('replace'));
  document.getElementById('btn-import-cancel').addEventListener('click', () => document.getElementById('import-modal').classList.add('hidden'));

  // Сохранение задачи
  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('task-id').value;
    const text = document.getElementById('task-text').value.trim();
    const category = document.getElementById('task-category-select').value || 'Default';

    const dVal = document.getElementById('task-date').value;
    const tVal = document.getElementById('task-time').value;
    let notifyAt = null;
    if (dVal && tVal) notifyAt = `${dVal}T${tVal}`;
    else if (dVal) notifyAt = `${dVal}T09:00`;
    else if (tVal) notifyAt = `${new Date().toISOString().slice(0, 10)}T${tVal}`;

    let endAt = null;
    if (durationMode === 'duration') {
      const mins = parseInt(document.getElementById('task-duration').value, 10);
      if (mins > 0) {
        const baseTime = notifyAt ? new Date(notifyAt) : new Date();
        const endObj = new Date(baseTime.getTime() + mins * 60000);
        endObj.setMinutes(endObj.getMinutes() - endObj.getTimezoneOffset());
        endAt = endObj.toISOString().slice(0, 16);
      }
    } else {
      const ed = document.getElementById('task-end-date').value;
      const et = document.getElementById('task-end-time').value;
      if (ed && et) endAt = `${ed}T${et}`;
      else if (ed) endAt = `${ed}T23:59`;
      else if (et) endAt = `${(dVal || new Date().toISOString().slice(0, 10))}T${et}`;
    }

    if (id) {
      const task = tasks.find(t => t.id === id);
      if (task) {
        task.text = text;
        task.category = category;
        task.notifyAt = notifyAt;
        task.endAt = endAt;
        task.notified = notifyAt ? new Date(notifyAt) <= new Date() : false;
        await saveTask(task);
      }
    } else {
      const newTask = {
        id: Date.now().toString(),
        text,
        category,
        notifyAt,
        endAt,
        completed: false,
        completedAt: null,
        notified: false
      };
      tasks.push(newTask);
      await saveTask(newTask);
    }

    document.getElementById('task-screen').classList.add('hidden');
    renderAll();
  });
}

window.completeTask = async function(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  task.completed = true;
  task.completedAt = new Date().toISOString();
  await saveTask(task);
  renderAll();
};

function formatDate(d) {
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function escapeAttr(str) {
  return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
}
